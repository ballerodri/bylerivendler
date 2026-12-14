/**
 * El descuento en un turno: el salón cobra menos que el precio de lista.
 *
 * Un solo camino para poner, editar y quitar: quitar es `modo: "ninguno"`. Así
 * los candados protegen los tres casos y no hay una rama sin probar.
 *
 * El descuento lo absorbe el salón: `appointment_services.price_cents` no se
 * toca y la comisión de la profesional sigue corriendo sobre la lista. Este
 * módulo sólo calcula los cuatro valores de `appointments`; no escribe nada.
 */

import { precioConDescuento, pesosTexto } from "./descuentos"

export type ModoDescuento = "ninguno" | "porcentaje" | "precio-final"

export type EntradaDescuento = {
  modo: ModoDescuento
  /** Sólo en modo "porcentaje". Tal como lo escribió la usuaria, sin validar. */
  pct?: number | null
  /** Sólo en modo "precio-final", EN CENTAVOS. */
  finalCents?: number | null
  motivo?: string | null
}

export type ContextoDescuento = {
  /** El precio de LISTA del turno: `list_cents` si ya tiene descuento, si no `total_cents`. */
  listaCents: number
  /** Lo ya registrado como cobrado (`paid_cents`). */
  paidCents: number
  /** Es una sesión de un pack o de un programa. */
  esDePackOPrograma: boolean
  /** Tiene una Factura C emitida y no anulada. */
  tieneFacturaViva: boolean
}

/** Los cuatro valores que se escriben en `appointments`. `listCents: null` = el turno queda sin descuento. */
export type DescuentoResuelto = {
  totalCents: number
  listCents: number | null
  discountPct: number | null
  discountReason: string | null
}

/**
 * La base de la cuenta: el precio de LISTA del turno. Un turno que ya tiene
 * descuento guarda su lista en `list_cents`; uno sin descuento vale su total.
 * Existe para que el anti-objetivo 1 (aplicar un descuento sobre un total YA
 * rebajado, que partiría el precio a la mitad en silencio y la factura detrás)
 * esté probado acá y no dependa de que cada llamador se acuerde.
 */
export function baseDeLaCuenta(appt: { listCents: number | null; totalCents: number }): number {
  return appt.listCents ?? appt.totalCents
}

type Resultado = { ok: true; valor: DescuentoResuelto } | { ok: false; error: string }

/**
 * Resuelve primero qué quedaría escrito según el modo y recién después aplica
 * los candados sobre ese resultado: así la regla del pack distingue poner un
 * descuento (se rechaza) de quitarlo (se permite).
 */
export function validarDescuento(entrada: EntradaDescuento, ctx: ContextoDescuento): Resultado {
  // Una factura emitida ya dice un monto: cambiarlo en cualquier sentido la deja mal.
  if (ctx.tieneFacturaViva)
    return {
      ok: false,
      error: "Este turno ya tiene una factura emitida. Anulala primero para cambiar el precio.",
    }

  const motivo = entrada.motivo?.trim() || null
  let valor: DescuentoResuelto

  if (entrada.modo === "ninguno") {
    valor = { totalCents: ctx.listaCents, listCents: null, discountPct: null, discountReason: null }
  } else if (entrada.modo === "porcentaje") {
    const pct = entrada.pct
    if (pct == null || !Number.isInteger(pct) || pct < 0 || pct > 100)
      return { ok: false, error: "El porcentaje tiene que ser un número entero de 0 a 100." }
    valor = {
      totalCents: precioConDescuento(ctx.listaCents, pct),
      listCents: ctx.listaCents,
      discountPct: pct,
      discountReason: motivo,
    }
  } else if (entrada.modo === "precio-final") {
    const final = entrada.finalCents
    if (final == null || !Number.isInteger(final) || final < 0)
      return { ok: false, error: "El precio final no es válido." }
    if (final > ctx.listaCents)
      return {
        ok: false,
        error: `El precio final no puede ser mayor al de lista (${pesosTexto(ctx.listaCents)}).`,
      }
    valor = {
      totalCents: final,
      listCents: ctx.listaCents,
      discountPct: null,
      discountReason: motivo,
    }
  } else {
    // `modo` viene de un formulario: el tipo no garantiza nada en runtime.
    return { ok: false, error: "No entendí qué tipo de descuento es." }
  }

  // Sólo se rechaza PONER un descuento en una sesión de pack: el precio del pack
  // no se mueve entre turnos. Quitarlo (listCents null) siempre se deja.
  if (ctx.esDePackOPrograma && valor.listCents !== null)
    return {
      ok: false,
      error: "Las sesiones de un pack o programa no admiten descuento: el precio va por el pack.",
    }

  // El total nunca puede quedar por debajo de lo ya cobrado.
  if (valor.totalCents < ctx.paidCents)
    return {
      ok: false,
      error: `Ya hay ${pesosTexto(ctx.paidCents)} cobrados, y el nuevo precio (${pesosTexto(valor.totalCents)}) queda por debajo.`,
    }

  return { ok: true, valor }
}

/** "lista $90.000 · 30% off", o "lista $90.000" sin porcentaje, o null si no hay descuento. */
export function textoDescuento(
  args: { listCents: number | null; discountPct: number | null },
  fmt: (cents: number) => string
): string | null {
  if (args.listCents == null) return null
  const lista = `lista ${fmt(args.listCents)}`
  return args.discountPct == null ? lista : `${lista} · ${args.discountPct}% off`
}

/**
 * El mismo dato, pero dicho para la CLIENTA, en el mail de confirmación:
 * "Este turno: precio de lista $40.000 · 15% off · precio final $34.000".
 *
 * Es otra función y no un parámetro de `textoDescuento` porque son dos
 * públicos distintos: el panel escribe corto para una fila de agenda, y acá se
 * le está contando a alguien que le hicieron un precio. El motivo NUNCA entra
 * acá — es del salón (anti-objetivo 3 de la spec).
 *
 * Arranca con "Este turno:" a propósito. Una compra puede tener dos turnos, uno
 * con descuento y otro sin, y entonces este renglón es el ÚNICO número del mail:
 * sin esas dos palabras la clienta lo lee como el total de la compra y le falta
 * la plata del otro turno. Lo mismo con un turno de varios tratamientos juntos,
 * donde el renglón cuelga del primero.
 *
 * Y dice "precio final" y no "te queda en": en la reserva web la clienta ya
 * transfirió una seña, así que "te queda" se puede leer como "te falta pagar".
 *
 * Devuelve null si el turno no tiene descuento, y también si el descuento no
 * descuenta nada: un renglón donde los dos números son iguales confunde en vez
 * de ayudar.
 */
export function textoDescuentoClienta(
  args: { totalCents: number; listCents: number | null; discountPct: number | null },
  fmt: (cents: number) => string
): string | null {
  if (args.listCents == null) return null
  if (args.listCents <= args.totalCents) return null
  const off = args.discountPct == null ? "" : ` · ${args.discountPct}% off`
  return `Este turno: precio de lista ${fmt(args.listCents)}${off} · precio final ${fmt(args.totalCents)}`
}
