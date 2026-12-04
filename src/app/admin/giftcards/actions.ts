"use server"

import { revalidatePath } from "next/cache"
import { createClient as createAdminClient } from "@supabase/supabase-js"
import { createClient as createSsrClient } from "@/lib/supabase/server"
import { getStaffProfile } from "@/lib/staff"
import { cambioProhibido, generarCodigo, itemsBloqueados, validarGiftcard } from "@/lib/servicios/giftcards"

/**
 * Las acciones del panel de Giftcards. Es el ÚNICO lugar de la app que escribe
 * las tablas `giftcards` y `giftcard_items`.
 *
 * Se llegan por POST directo, sin pasar por la pantalla, así que cada una
 * vuelve a preguntar quién es el que llama: esconder un botón no es un portero.
 */

export type RenglonInput = {
  id: string | null // null = renglón nuevo
  serviceId: string | null // null = texto libre
  serviceName: string
  detail: string | null
}

export type GiftcardInput = {
  recipientName: string | null
  fromName: string | null
  priceCents: number
  discountPct: number | null // cómo se armó el precio: null = un monto a secas. priceCents manda siempre.
  notes: string | null
  dedication: string | null // el mensaje de quien regala: se imprime en la página de la clienta
  items: RenglonInput[]
}

const NO_AUTORIZADO = { ok: false, error: "No autorizado." } as const

/**
 * Cuando un guardado falla y tampoco se pudo deshacer del todo. No promete nada
 * (ni que quedó lo nuevo ni que volvió lo viejo): manda a mirar la ficha, que es
 * lo único que dice de verdad cómo quedó la giftcard.
 */
const MEDIAS_TINTAS =
  "Hubo un error de guardado y la giftcard puede haber quedado mal. Abrí la ficha y revisala."

function db() {
  return createAdminClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } }
  )
}

/**
 * Devuelve el perfil si puede operar el panel (admin o recepción).
 *
 * Es copia de `quienLlama()` (y de `db()`) de src/app/admin/adviento/actions.ts:
 * un cambio en una va en las dos.
 */
async function quienLlama() {
  const ssr = await createSsrClient()
  const {
    data: { user },
  } = await ssr.auth.getUser()
  if (!user) return null
  const perfil = await getStaffProfile(user.id)
  if (!perfil || perfil.isProfessionalOnly) return null
  return perfil
}

/**
 * Sólo un admin. Anular una giftcard destruye algo que una clienta ya pagó y
 * que a lo mejor tiene en la mano: eso no lo decide recepción.
 */
async function soloAdmin() {
  const perfil = await quienLlama()
  if (!perfil || perfil.role !== "admin") return null
  return perfil
}

/** Texto libre → recortado, y vacío pasa a null (así se guarda y así se compara). */
function limpio(texto: string | null | undefined): string | null {
  return texto?.trim() || null
}

function revalidar(id?: string) {
  revalidatePath("/admin/giftcards")
  if (id) revalidatePath("/admin/giftcards/" + id)
}

/**
 * Crea la giftcard y sus renglones TODO O NADA: si los renglones fallan se
 * borra la giftcard, para no dejar un link que no muestra nada.
 */
export async function crearGiftcard(
  input: GiftcardInput
): Promise<{ ok: boolean; error?: string; id?: string; code?: string }> {
  const perfil = await quienLlama()
  if (!perfil) return NO_AUTORIZADO

  const valida = validarGiftcard({
    recipientName: input.recipientName,
    items: input.items,
    priceCents: input.priceCents,
    discountPct: input.discountPct,
  })
  if (!valida.ok) return { ok: false, error: valida.error }

  const admin = db()

  // El unique de la base es el que manda: si el código ya existe, otro y a
  // reintentar. Hasta tres intentos; no se queda en un bucle.
  let giftcard: { id: string; code: string } | null = null
  for (let intento = 0; intento < 3 && !giftcard; intento++) {
    const code = generarCodigo()
    const { data, error } = await admin
      .from("giftcards")
      .insert({
        code,
        recipient_name: limpio(input.recipientName),
        from_name: limpio(input.fromName),
        price_cents: input.priceCents,
        discount_pct: input.discountPct ?? null,
        notes: limpio(input.notes),
        dedication: limpio(input.dedication),
        created_by: perfil.id,
      })
      .select("id, code")
      .single()
    if (!error && data) {
      giftcard = data
    } else if (error?.code !== "23505") {
      console.error("[giftcards/admin] crear:", error?.message)
      return { ok: false, error: "No se pudo guardar la giftcard." }
    }
  }
  if (!giftcard) return { ok: false, error: "No se pudo generar un código. Probá de nuevo." }

  const { error: itemsErr } = await admin.from("giftcard_items").insert(
    input.items.map((it, i) => ({
      giftcard_id: giftcard.id,
      service_id: it.serviceId,
      service_name: it.serviceName.trim(),
      detail: limpio(it.detail),
      sort_order: i,
    }))
  )
  if (itemsErr) {
    console.error("[giftcards/admin] crear renglones:", itemsErr.message)
    // No dejar la giftcard huérfana: su link no mostraría nada. Si tampoco se
    // pudo borrar, la giftcard QUEDÓ creada y vacía, así que el mensaje no puede
    // decir que no se creó: ahí hay que ir a buscarla.
    const { error: borrarErr } = await admin.from("giftcards").delete().eq("id", giftcard.id)
    if (borrarErr) {
      console.error("[giftcards/admin] crear borrar la huérfana:", borrarErr.message)
      return {
        ok: false,
        error:
          "No se pudo guardar los tratamientos. Antes de crear otra, buscala en la lista de giftcards: puede haber quedado creada y vacía.",
      }
    }
    return { ok: false, error: "No se pudo guardar los tratamientos. No se creó la giftcard." }
  }

  revalidar()
  return { ok: true, id: giftcard.id, code: giftcard.code }
}

/**
 * Edita la giftcard. Lo que ya se tachó NO se puede tocar: se lee de la base
 * (nunca de lo que mandó el formulario) y cada renglón tachado tiene que seguir
 * ahí, igual. Nunca toca `code` ni `created_at`: el link ya está grabado en la
 * tarjeta.
 */
export async function editarGiftcard(id: string, input: GiftcardInput): Promise<{ ok: boolean; error?: string }> {
  const perfil = await quienLlama()
  if (!perfil) return NO_AUTORIZADO

  const valida = validarGiftcard({
    recipientName: input.recipientName,
    items: input.items,
    priceCents: input.priceCents,
    discountPct: input.discountPct,
  })
  if (!valida.ok) return { ok: false, error: valida.error }

  const admin = db()

  const { data: actuales, error: leerErr } = await admin
    .from("giftcard_items")
    .select("id, redeemed_at, service_name, detail, service_id, sort_order")
    .eq("giftcard_id", id)
  if (leerErr || !actuales) {
    console.error("[giftcards/admin] editar leer:", leerErr?.message)
    return { ok: false, error: "No se pudo leer la giftcard." }
  }

  // La base habla snake_case y el módulo camelCase: si no se mapea, redeemedAt
  // queda undefined, se lee "sin tachar" y el candado deja pasar todo.
  const paraElCandado = actuales.map((a) => ({
    id: a.id as string,
    serviceName: String(a.service_name),
    detail: (a.detail as string | null) ?? null,
    redeemedAt: (a.redeemed_at as string | null) ?? null,
  }))

  // La regla de qué se puede cambiar y qué no vive en el módulo puro, donde está
  // probada: acá sólo se le pasan las filas de la base y lo que mandó la pantalla.
  const prohibido = cambioProhibido(paraElCandado, input.items)
  if (prohibido) return { ok: false, error: prohibido }

  const bloqueados = itemsBloqueados(paraElCandado)

  // Los valores de la cabecera de antes, para devolverlos si algo falla más
  // abajo: la giftcard se guarda todo o nada, y el nombre es lo que la persona
  // lee en su tarjeta.
  const { data: previa, error: previaErr } = await admin
    .from("giftcards")
    .select("recipient_name, from_name, price_cents, discount_pct, notes, dedication")
    .eq("id", id)
    .maybeSingle()
  if (previaErr) {
    console.error("[giftcards/admin] editar leer cabecera:", previaErr.message)
    return { ok: false, error: "No se pudo leer la giftcard." }
  }
  if (!previa) return { ok: false, error: "No se encontró la giftcard." }

  const { error: updErr } = await admin
    .from("giftcards")
    .update({
      recipient_name: limpio(input.recipientName),
      from_name: limpio(input.fromName),
      price_cents: input.priceCents,
      discount_pct: input.discountPct ?? null,
      notes: limpio(input.notes),
      dedication: limpio(input.dedication),
    })
    .eq("id", id)
  if (updErr) {
    console.error("[giftcards/admin] editar cabecera:", updErr.message)
    return { ok: false, error: "No se pudo guardar los cambios." }
  }
  // Devuelve si la pudo devolver: un "quedaron los anteriores" con el nombre ya
  // cambiado es mentira justo en el campo que la persona lee en su tarjeta.
  const restaurarCabecera = async (): Promise<boolean> => {
    const { error } = await admin.from("giftcards").update(previa).eq("id", id)
    if (error) {
      console.error("[giftcards/admin] restaurar cabecera:", error.message)
      return false
    }
    return true
  }

  // Rehacer los renglones sin dejar la giftcard vacía ni un instante: primero
  // los nuevos, después se borran los viejos que no están tachados. Los tachados
  // se quedan (sólo se les actualiza el orden).
  const esBloqueado = (itemId: string | null) => itemId != null && bloqueados.includes(itemId)
  const nuevos = input.items
    .map((it, i) => ({ it, i }))
    .filter(({ it }) => !esBloqueado(it.id))
    .map(({ it, i }) => ({
      giftcard_id: id,
      service_id: it.serviceId,
      service_name: it.serviceName.trim(),
      detail: limpio(it.detail),
      sort_order: i,
    }))

  let idsNuevos: string[] = []
  if (nuevos.length > 0) {
    const { data: insertados, error: insErr } = await admin.from("giftcard_items").insert(nuevos).select("id")
    if (insErr || !insertados) {
      console.error("[giftcards/admin] editar renglones:", insErr?.message)
      const cabeceraOk = await restaurarCabecera()
      return {
        ok: false,
        error: cabeceraOk
          ? "No se pudo guardar los tratamientos. Quedaron los anteriores."
          : MEDIAS_TINTAS,
      }
    }
    idsNuevos = insertados.map((r: { id: string }) => r.id)
  }

  const viejosSinTachar = actuales.filter((a) => !esBloqueado(a.id as string)).map((a) => a.id as string)
  if (viejosSinTachar.length > 0) {
    // `redeemed_at is null` además del id: si alguien tachó uno justo ahora, no se borra.
    const { data: borrados, error: delErr } = await admin
      .from("giftcard_items")
      .delete()
      .eq("giftcard_id", id)
      .in("id", viejosSinTachar)
      .is("redeemed_at", null)
      .select("id")
    const borradosIds = (borrados ?? []).map((r: { id: string }) => r.id)
    if (delErr || borradosIds.length !== viejosSinTachar.length) {
      if (delErr) console.error("[giftcards/admin] editar borrar viejos:", delErr.message)
      // Deshacer todo: volver a poner los viejos que sí se borraron, sacar los
      // nuevos y devolver la cabecera. Si un viejo se salvó porque alguien lo
      // tachó justo ahora, sigue en su lugar y no hace falta tocarlo.
      const reponer = actuales
        .filter((a) => borradosIds.includes(a.id as string))
        .map((a) => ({
          id: a.id,
          giftcard_id: id,
          service_id: a.service_id,
          service_name: a.service_name,
          detail: a.detail,
          sort_order: a.sort_order,
        }))
      let fallo = false
      let reposicionFallo = false
      if (reponer.length > 0) {
        const { error } = await admin.from("giftcard_items").insert(reponer)
        if (error) {
          console.error("[giftcards/admin] editar reponer viejos:", error.message)
          fallo = true
          reposicionFallo = true
        }
      }
      // Si no se pudieron reponer los viejos, los nuevos son todo lo que queda:
      // no se borran, y la giftcard queda con los renglones NUEVOS (se arregla
      // mirando la ficha); borrarlos la dejaría vacía y eso no se arregla. La
      // giftcard duplicada es la otra rama: los viejos volvieron pero los nuevos
      // no se pudieron sacar.
      if (idsNuevos.length > 0 && !reposicionFallo) {
        const { error } = await admin.from("giftcard_items").delete().in("id", idsNuevos)
        if (error) {
          console.error("[giftcards/admin] editar sacar nuevos:", error.message)
          fallo = true
        }
      }
      if (!(await restaurarCabecera())) fallo = true
      if (fallo) return { ok: false, error: MEDIAS_TINTAS }
      if (!delErr)
        return { ok: false, error: "Alguien tachó un tratamiento mientras guardabas. Abrí la ficha de nuevo." }
      return { ok: false, error: "No se pudo reemplazar los tratamientos. Quedaron los anteriores." }
    }
  }

  // Los tachados siguen igual; sólo puede haber cambiado su lugar en la lista.
  let ordenFallo = false
  for (let i = 0; i < input.items.length; i++) {
    const itemId = input.items[i].id
    if (!esBloqueado(itemId)) continue
    const { error: ordenErr } = await admin
      .from("giftcard_items")
      .update({ sort_order: i })
      .eq("id", itemId!)
      .eq("giftcard_id", id)
    if (ordenErr) {
      console.error("[giftcards/admin] editar orden:", ordenErr.message)
      ordenFallo = true
    }
  }

  revalidar(id)
  // CONTRATO de estas acciones: `ok` y `error` pueden venir JUNTOS. `ok: true`
  // dice que se guardó lo importante; `error`, que igual hay algo que contarle
  // (acá: se guardó, pero quedó en otro orden). Quien llame a cualquiera de
  // estas acciones tiene que mostrar `error` SIEMPRE que venga, sin mirar `ok`:
  // si sólo lo muestra cuando `ok` es false, este aviso se pierde en silencio.
  if (ordenFallo) return { ok: true, error: "Se guardó, pero no se pudo reordenar la lista." }
  return { ok: true }
}

/** Tacha (o destacha) un tratamiento. Queda quién y cuándo. */
export async function marcarItemUsado(itemId: string, usado: boolean): Promise<{ ok: boolean; error?: string }> {
  const perfil = await quienLlama()
  if (!perfil) return NO_AUTORIZADO

  const { data, error } = await db()
    .from("giftcard_items")
    .update(
      usado
        ? { redeemed_at: new Date().toISOString(), redeemed_by: perfil.id }
        : { redeemed_at: null, redeemed_by: null }
    )
    .eq("id", itemId)
    .select("giftcard_id")
    .maybeSingle()

  if (error) {
    console.error("[giftcards/admin] marcarItemUsado:", error.message)
    return { ok: false, error: "No se pudo guardar." }
  }
  if (!data) return { ok: false, error: "No se encontró ese tratamiento." }
  revalidar(data.giftcard_id as string)
  return { ok: true }
}

/** Anula la giftcard (la página pública deja de mostrarla). Sólo admin. */
export async function anularGiftcard(id: string): Promise<{ ok: boolean; error?: string }> {
  const perfil = await soloAdmin()
  if (!perfil) return NO_AUTORIZADO

  const { data, error } = await db()
    .from("giftcards")
    .update({ status: "void", voided_at: new Date().toISOString(), voided_by: perfil.id })
    .eq("id", id)
    .select("id")
    .maybeSingle()
  if (error) {
    console.error("[giftcards/admin] anular:", error.message)
    return { ok: false, error: "No se pudo anular." }
  }
  if (!data) return { ok: false, error: "No se encontró la giftcard." }
  revalidar(id)
  return { ok: true }
}

/** Deshace la anulación. Sólo admin. */
export async function reactivarGiftcard(id: string): Promise<{ ok: boolean; error?: string }> {
  const perfil = await soloAdmin()
  if (!perfil) return NO_AUTORIZADO

  const { data, error } = await db()
    .from("giftcards")
    .update({ status: "active", voided_at: null, voided_by: null })
    .eq("id", id)
    .select("id")
    .maybeSingle()
  if (error) {
    console.error("[giftcards/admin] reactivar:", error.message)
    return { ok: false, error: "No se pudo reactivar." }
  }
  if (!data) return { ok: false, error: "No se encontró la giftcard." }
  revalidar(id)
  return { ok: true }
}
