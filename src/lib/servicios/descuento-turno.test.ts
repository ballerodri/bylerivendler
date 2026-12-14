import { describe, it, expect } from "vitest"
import {
  validarDescuento,
  textoDescuento,
  textoDescuentoClienta,
  baseDeLaCuenta,
  type ContextoDescuento,
} from "./descuento-turno"
import { pesosTexto } from "./descuentos"

const base: ContextoDescuento = {
  listaCents: 9_000_000,
  paidCents: 0,
  esDePackOPrograma: false,
  tieneFacturaViva: false,
}

describe("validarDescuento", () => {
  it("un porcentaje baja el total y guarda la lista", () => {
    const r = validarDescuento({ modo: "porcentaje", pct: 30, motivo: "Premio adviento #7" }, base)
    expect(r).toEqual({ ok: true, valor: { totalCents: 6_300_000, listCents: 9_000_000, discountPct: 30, discountReason: "Premio adviento #7" } })
  })

  it("un precio final se guarda tal cual, sin porcentaje", () => {
    const r = validarDescuento({ modo: "precio-final", finalCents: 3_000_000 }, base)
    expect(r).toEqual({ ok: true, valor: { totalCents: 3_000_000, listCents: 9_000_000, discountPct: null, discountReason: null } })
  })

  it("otro porcentaje sobre la misma lista da el total de ese porcentaje", () => {
    const r = validarDescuento({ modo: "porcentaje", pct: 50 }, base)
    expect(r.ok && r.valor.totalCents).toBe(4_500_000)
  })

  it("un modo que no existe se rechaza", () => {
    for (const modo of ["porcentage", "precio_final", ""]) {
      const r = validarDescuento({ modo: modo as never, finalCents: 3_000_000, pct: 30 }, base)
      expect(r.ok).toBe(false)
    }
  })

  // Review Focus 4
  it("quitar el descuento devuelve el total a la lista y limpia las tres columnas", () => {
    const r = validarDescuento({ modo: "ninguno" }, base)
    expect(r).toEqual({ ok: true, valor: { totalCents: 9_000_000, listCents: null, discountPct: null, discountReason: null } })
  })

  // Review Focus 2
  it("rechaza un precio final por debajo de lo ya cobrado, diciendo cuánto hay cobrado", () => {
    const r = validarDescuento({ modo: "precio-final", finalCents: 1_000_000 }, { ...base, paidCents: 5_000_000 })
    expect(r.ok).toBe(false)
    expect(!r.ok && r.error).toContain("50.000")
  })

  // Review Focus 3
  it("rechaza un precio final por encima de la lista", () => {
    expect(validarDescuento({ modo: "precio-final", finalCents: 9_000_001 }, base).ok).toBe(false)
  })

  it("rechaza un porcentaje fuera de 0 a 100", () => {
    expect(validarDescuento({ modo: "porcentaje", pct: 101 }, base).ok).toBe(false)
    expect(validarDescuento({ modo: "porcentaje", pct: -1 }, base).ok).toBe(false)
    expect(validarDescuento({ modo: "porcentaje", pct: 12.5 }, base).ok).toBe(false)
    expect(validarDescuento({ modo: "porcentaje", pct: null }, base).ok).toBe(false)
  })

  // Review Focus 5
  it("sobre una lista de $0 no explota: queda en $0", () => {
    const r = validarDescuento({ modo: "porcentaje", pct: 30 }, { ...base, listaCents: 0 })
    expect(r.ok && r.valor.totalCents).toBe(0)
  })

  it("100% deja el turno en $0, y es válido", () => {
    expect(validarDescuento({ modo: "porcentaje", pct: 100 }, base)).toMatchObject({ ok: true, valor: { totalCents: 0 } })
  })

  it("un turno con factura viva no acepta NI poner NI quitar", () => {
    const ctx = { ...base, tieneFacturaViva: true }
    expect(validarDescuento({ modo: "porcentaje", pct: 30 }, ctx).ok).toBe(false)
    expect(validarDescuento({ modo: "ninguno" }, ctx).ok).toBe(false)
  })

  // Spec §10.4: la regla del pack vale para poner y editar, NO para quitar.
  it("una sesión de pack no acepta un descuento, pero sí que se lo quiten", () => {
    const ctx = { ...base, esDePackOPrograma: true }
    expect(validarDescuento({ modo: "porcentaje", pct: 30 }, ctx).ok).toBe(false)
    expect(validarDescuento({ modo: "ninguno" }, ctx).ok).toBe(true)
  })

  it("el motivo se recorta y vacío pasa a null", () => {
    const r = validarDescuento({ modo: "porcentaje", pct: 30, motivo: "   " }, base)
    expect(r.ok && r.valor.discountReason).toBeNull()
  })
})

describe("textoDescuento", () => {
  const fmt = (c: number) => `$${c / 100}`
  it("con porcentaje dice la lista y el porcentaje", () => {
    expect(textoDescuento({ listCents: 9_000_000, discountPct: 30 }, fmt)).toBe("lista $90000 · 30% off")
  })
  it("sin porcentaje dice sólo la lista", () => {
    expect(textoDescuento({ listCents: 9_000_000, discountPct: null }, fmt)).toBe("lista $90000")
  })
  it("sin descuento no dice nada", () => {
    expect(textoDescuento({ listCents: null, discountPct: null }, fmt)).toBeNull()
  })
})

describe("baseDeLaCuenta", () => {
  it("un turno sin descuento parte de su total", () => {
    expect(baseDeLaCuenta({ listCents: null, totalCents: 9_000_000 })).toBe(9_000_000)
  })
  // El anti-objetivo 1: nunca aplicar un descuento sobre un total ya rebajado.
  it("un turno ya descontado parte de su lista, NO de su total rebajado", () => {
    const base = baseDeLaCuenta({ listCents: 9_000_000, totalCents: 6_300_000 })
    expect(base).toBe(9_000_000)
    expect(base).not.toBe(6_300_000)
  })
  it("una lista de 0 es un valor, no una ausencia", () => {
    expect(baseDeLaCuenta({ listCents: 0, totalCents: 500 })).toBe(0)
  })
})

describe("textoDescuentoClienta", () => {
  const fmt = (c: number) => `$${c / 100}`

  it("con porcentaje dice la lista, el porcentaje y en cuánto le queda", () => {
    expect(
      textoDescuentoClienta({ totalCents: 3_400_000, listCents: 4_000_000, discountPct: 15 }, fmt)
    ).toBe("Este turno: precio de lista $40000 · 15% off · precio final $34000")
  })

  it("sin porcentaje (precio final a mano) omite el '% off'", () => {
    expect(
      textoDescuentoClienta({ totalCents: 3_000_000, listCents: 4_000_000, discountPct: null }, fmt)
    ).toBe("Este turno: precio de lista $40000 · precio final $30000")
  })

  it("un turno sin descuento no dice nada", () => {
    expect(
      textoDescuentoClienta({ totalCents: 4_000_000, listCents: null, discountPct: null }, fmt)
    ).toBeNull()
  })

  // Un renglón que dice "te queda en" el mismo número que la lista no ayuda.
  it("un descuento que no descuenta nada no dice nada", () => {
    expect(
      textoDescuentoClienta({ totalCents: 4_000_000, listCents: 4_000_000, discountPct: 0 }, fmt)
    ).toBeNull()
  })

  // Un turno regalado del todo: el 100% es un valor legítimo.
  it("un turno regalado dice que le queda en $0", () => {
    expect(
      textoDescuentoClienta({ totalCents: 0, listCents: 4_000_000, discountPct: 100 }, fmt)
    ).toBe("Este turno: precio de lista $40000 · 100% off · precio final $0")
  })
})

describe("textoDescuentoClienta, con el formateador de verdad", () => {
  // Los tests de arriba usan un fmt de juguete, así que ninguno fija la FRASE
  // que la clienta recibe de verdad ni atraparía un `pesosTexto(cents / 100)`
  // mal puesto en el mail.
  it("arma la frase tal cual le llega a la clienta", () => {
    expect(
      textoDescuentoClienta(
        { totalCents: 3_400_000, listCents: 4_000_000, discountPct: 15 },
        pesosTexto
      )
    ).toBe("Este turno: precio de lista $40.000 · 15% off · precio final $34.000")
  })

  // Datos dados vuelta (no deberían existir): hoy los tapa el `<=`, y este test
  // existe para que un futuro `===` no empiece a mandar frases absurdas.
  it("con la lista POR DEBAJO del total no dice nada", () => {
    expect(
      textoDescuentoClienta({ totalCents: 4_000_000, listCents: 1_000, discountPct: null }, pesosTexto)
    ).toBeNull()
  })
})
