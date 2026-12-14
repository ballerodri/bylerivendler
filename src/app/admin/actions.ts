"use server"

import { revalidatePath } from "next/cache"
import { z } from "zod"
import { createClient as createAdminClient } from "@supabase/supabase-js"
import { createClient as createSsrClient } from "@/lib/supabase/server"
import { isStaffUser, requireAdmin } from "@/lib/staff"
import { validarDescuento, baseDeLaCuenta, type EntradaDescuento } from "@/lib/servicios/descuento-turno"
import { validatePayment, distributePayment } from "@/lib/servicios/payments"
import { parseDob } from "@/lib/servicios/dob"
import { createCalendarEvent, deleteCalendarEvent, updateCalendarEvent } from "@/lib/google-calendar"
import { pickCalendarColorId, firstServiceIdOfVisit } from "@/lib/servicios/calendar-color"
import { sendBookingReschedule } from "@/lib/email/booking-emails"
import { computeZonePricing, resolveSelectedZones, type Zone, type ZoneSnapshot } from "@/lib/servicios/zones"
import { validateComboPlan, planDistinctServices } from "@/lib/servicios/combo-plan"
import { fmtPrice } from "@/app/reserva/data"
import { notifyNewBooking } from "@/lib/email/notify-booking"
import { sendGroupConfirmationEmail } from "@/lib/email/confirm-purchase"
import { minStartForNextSession, arPartsFromUtc } from "@/lib/servicios/pack-sessions"
import { convertBlockedSlots, needsBlockedConversion } from "@/lib/servicios/blocked-slots-convert"
import { fetchDayAvailability, chooseStaffForSlot } from "@/app/reserva/actions"

const StatusSchema = z.enum([
  "pending",
  "confirmed",
  "in_progress",
  "completed",
  "cancelled",
  "no_show",
])

async function requireStaff() {
  const supabase = await createSsrClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) throw new Error("Sin sesión")
  const ok = await isStaffUser(user.id)
  if (!ok) throw new Error("Acceso denegado")
  return user
}

function adminClient() {
  return createAdminClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } }
  )
}

/**
 * Como `requireStaff`, pero además exige que NO sea una profesional pura: el
 * consentimiento firmado es ficha médica y sólo lo ven (y lo tocan)
 * admin/recepción, igual que la ficha de la clienta.
 *
 * Lanza en vez de redirigir (`requireAdmin` de lib/staff redirige, que sirve
 * para páginas): esto corre en server actions.
 *
 * FAIL-CLOSED de verdad: si la consulta del rol falla o no devuelve fila, se
 * bloquea. Mirar sólo `data?.role === "professional"` dejaría pasar el caso
 * "no pude leer el rol", que es justo cuando no hay que arriesgar. `requireStaff`
 * ya probó que hay una fila de staff activa, así que quedarse sin fila acá es
 * una anomalía, no el caso normal.
 */
async function requireAdminStaff() {
  const user = await requireStaff()
  const { data, error } = await adminClient()
    .from("staff")
    .select("role")
    .eq("user_id", user.id)
    .maybeSingle()
  if (error || !data || data.role === "professional") throw new Error("Acceso denegado")
  return user
}

// "Vivo" = no cancelado ni no_show. Un turno cancelado/no_show no cuenta
// como sesión ocupada del pack a efectos de plata (estadísticas ya los
// excluye de la facturación) ni de superposición de horarios.
function isAliveStatus(status: string): boolean {
  return status !== "cancelled" && status !== "no_show"
}

export async function updateAppointmentStatus(
  appointmentId: string,
  status: string,
  packPurchaseId?: string
): Promise<{ ok: boolean; error?: string }> {
  await requireStaff()
  const parsed = StatusSchema.safeParse(status)
  if (!parsed.success) return { ok: false, error: "Estado inválido" }

  const admin = adminClient()

  // Estado anterior, para detectar transición a "completed" y sumar puntos
  // exactamente una vez.
  const { data: prev } = await admin
    .from("appointments")
    .select("status, client_id, google_event_id, pack_purchase_id, booking_group_id")
    .eq("id", appointmentId)
    .maybeSingle()

  // Reactivar (mover de cancelled/no_show hacia cualquier otro estado) un
  // turno de un pack: si el pack ya tiene sessions_total turnos VIVOS sin
  // contar este, reactivarlo le regalaría una sesión de más a la clienta
  // (ya pagó por sessions_total nomás). Se rechaza acá, ANTES de tocar nada.
  const wasDead = prev?.status === "cancelled" || prev?.status === "no_show"
  const reactivating = wasDead && isAliveStatus(parsed.data)
  if (reactivating && prev?.pack_purchase_id) {
    const { data: pp } = await admin
      .from("pack_purchases")
      .select("sessions_total")
      .eq("id", prev.pack_purchase_id)
      .maybeSingle()
    if (pp) {
      const { count, error: countErr } = await admin
        .from("appointments")
        .select("id", { count: "exact", head: true })
        .eq("pack_purchase_id", prev.pack_purchase_id)
        .neq("id", appointmentId)
        .not("status", "in", "(cancelled,no_show)")
      // Fail closed: si no podemos leer cuántas sesiones vivas tiene el pack,
      // no arriesgamos regalar una sesión de más — se rechaza la reactivación.
      if (countErr) {
        return {
          ok: false,
          error: "No pudimos verificar las sesiones de este pack. Probá de nuevo en un momento.",
        }
      }
      if ((count ?? 0) >= pp.sessions_total) {
        return {
          ok: false,
          error: "Este pack ya tiene agendadas todas sus sesiones pagas: no podés reactivar esta sin cancelar otra primero.",
        }
      }
    }
  }

  const { error } = await admin
    .from("appointments")
    .update({ status: parsed.data })
    .eq("id", appointmentId)

  if (error) return { ok: false, error: error.message }

  // Al confirmar un turno de una compra web: si era el ÚLTIMO pendiente del
  // grupo, sale el mail único a la clienta. Toda la lógica (chequear que no
  // quede nada pendiente, anti-duplicado) vive en sendGroupConfirmationEmail;
  // acá sólo se avisa. Fire-and-forget: el estado YA cambió en la base y un
  // mail que falla no puede des-confirmar el turno ni romper esta acción.
  if (parsed.data === "confirmed" && prev?.booking_group_id) {
    try {
      await sendGroupConfirmationEmail(admin, prev.booking_group_id)
    } catch {
      // best-effort: la confirmación vale igual sin mail
    }
  }

  // Al cancelar: borrar el evento de Google Calendar (no bloqueante)
  if (parsed.data === "cancelled" && prev?.google_event_id) {
    deleteCalendarEvent(prev.google_event_id).catch(() => {})
  }

  // Si pasó a `completed` (y antes no lo estaba), sumar puntos del Programa Cerca.
  if (
    parsed.data === "completed" &&
    prev &&
    prev.status !== "completed" &&
    prev.client_id
  ) {
    type EarnedRow = { service: { points_earned: number; loyalty_enabled: boolean } | null }
    const { data: rows } = await admin
      .from("appointment_services")
      .select("service:services(points_earned, loyalty_enabled)")
      .eq("appointment_id", appointmentId)
    const earned = ((rows as unknown as EarnedRow[] | null) ?? []).reduce(
      (sum, r) => sum + (r.service?.loyalty_enabled ? (r.service.points_earned ?? 0) : 0),
      0
    )
    if (earned > 0) {
      // increment via RPC-style: select current and update.
      const { data: client } = await admin
        .from("clients")
        .select("loyalty_points")
        .eq("id", prev.client_id)
        .maybeSingle()
      const currentPoints = (client?.loyalty_points as number | null) ?? 0
      await admin
        .from("clients")
        .update({ loyalty_points: currentPoints + earned })
        .eq("id", prev.client_id)
    }
  }

  // ── Packs: descontar al entrar a completed; devolver al salir ──
  const enteringCompleted = parsed.data === "completed" && prev?.status !== "completed"
  const leavingCompleted = prev?.status === "completed" && parsed.data !== "completed"

  if (enteringCompleted) {
    // Un turno que YA nace de un pack (sesión pre-agendada) descuenta SOLO.
    // Un turno suelto descuenta sólo si quien llama eligió un pack a mano.
    const linkedId = prev?.pack_purchase_id ?? packPurchaseId ?? null
    if (linkedId) {
      const { data: pp } = await admin
        .from("pack_purchases")
        .select("sessions_total, sessions_used")
        .eq("id", linkedId)
        .maybeSingle()
      if (pp && pp.sessions_used < pp.sessions_total) {
        await admin
          .from("pack_purchases")
          .update({ sessions_used: pp.sessions_used + 1 })
          .eq("id", linkedId)
        if (!prev?.pack_purchase_id) {
          await admin
            .from("appointments")
            .update({ pack_purchase_id: linkedId })
            .eq("id", appointmentId)
        }
      }
    }
  }

  if (leavingCompleted && prev?.pack_purchase_id) {
    const { data: pp } = await admin
      .from("pack_purchases")
      .select("sessions_used")
      .eq("id", prev.pack_purchase_id)
      .maybeSingle()
    if (pp && pp.sessions_used > 0) {
      await admin
        .from("pack_purchases")
        .update({ sessions_used: pp.sessions_used - 1 })
        .eq("id", prev.pack_purchase_id)
    }
    // NO se limpia pack_purchase_id: las sesiones de un pack nacen ligadas
    // (se pre-crean al comprar el pack) y el vínculo es intrínseco al turno,
    // esté completado o no. Si lo borráramos, la sesión desaparecería de la
    // lista del pack y "sesiones por agendar" (total − ligadas) subiría,
    // permitiendo agendar de más sobre lo pagado.
  }

  revalidatePath("/admin")
  revalidatePath("/admin/turnos")
  revalidatePath("/admin/clientas")
  revalidatePath("/portal")
  return { ok: true }
}

export async function deleteAppointment(
  appointmentId: string
): Promise<{ ok: boolean; error?: string }> {
  await requireStaff()
  const admin = adminClient()

  // Borrar evento de Google Calendar si existe
  const { data: appt } = await admin
    .from("appointments")
    .select("google_event_id, pack_purchase_id, status")
    .eq("id", appointmentId)
    .maybeSingle()
  if (appt?.google_event_id) {
    deleteCalendarEvent(appt.google_event_id).catch(() => {})
  }

  const { error } = await admin
    .from("appointments")
    .delete()
    .eq("id", appointmentId)

  if (error) return { ok: false, error: error.message }

  // Devolver la sesión al pack SOLO si el turno llegó a consumirla (status
  // "completed"). Las sesiones de un pack se pre-crean al comprar el pack,
  // ya ligadas (pack_purchase_id) pero SIN haber descontado sessions_used
  // todavía — eso pasa recién al completarse. Si devolviéramos la sesión
  // por cualquier turno ligado sin importar su estado, borrar una sesión
  // "pending" (nunca completada) le regalaría a la clienta una sesión que
  // nunca gastó.
  if (appt?.pack_purchase_id && appt.status === "completed") {
    const { data: pp } = await admin
      .from("pack_purchases")
      .select("sessions_used")
      .eq("id", appt.pack_purchase_id)
      .maybeSingle()
    if (pp && pp.sessions_used > 0) {
      await admin
        .from("pack_purchases")
        .update({ sessions_used: pp.sessions_used - 1 })
        .eq("id", appt.pack_purchase_id)
    }
  }

  revalidatePath("/admin")
  revalidatePath("/admin/turnos")
  revalidatePath("/admin/clientas")
  revalidatePath("/portal")
  return { ok: true }
}

/**
 * Elimina una compra de pack de la ficha de la clienta (incidente real: un
 * pack vendido mal configurado quedó pegado para siempre porque no había
 * forma de borrarlo). Con dos frenos que no se saltean:
 *  - si alguna sesión del pack ya está "completed" (ya se prestó, ya cuenta
 *    en estadísticas), no se borra: se corrompería el historial.
 *  - si el pack ya tiene una Factura C emitida (`invoice_id`), no se borra:
 *    es un documento legal, no puede quedar huérfano — hay que manejarlo
 *    desde Facturación.
 * Si pasa ambos frenos, las sesiones que tenga (pending/confirmed/cancelled/
 * no_show) se DESVINCULAN (pack_purchase_id = null) en vez de borrarse: la
 * clienta no pierde esos turnos, sólo dejan de contar como sesión de pack.
 */
export async function deletePackPurchase(
  packPurchaseId: string
): Promise<{ ok: boolean; error?: string; unlinked?: number }> {
  await requireStaff()
  const admin = adminClient()

  const { data: pp } = await admin
    .from("pack_purchases")
    .select("id, client_id, invoice_id")
    .eq("id", packPurchaseId)
    .maybeSingle()
  if (!pp) return { ok: false, error: "No encontramos ese pack." }

  if (pp.invoice_id) {
    return {
      ok: false,
      error:
        "Este pack tiene una Factura C emitida: es un documento legal y no se puede borrar desde acá. Manejalo desde Facturación.",
    }
  }

  const { data: linkedData } = await admin
    .from("appointments")
    .select("id, status")
    .eq("pack_purchase_id", packPurchaseId)
  const linked = (linkedData ?? []) as { id: string; status: string }[]

  if (linked.some((a) => a.status === "completed")) {
    return {
      ok: false,
      error:
        "Este pack tiene sesiones ya completadas: borrarlo corrompería el historial y las estadísticas. No se puede eliminar.",
    }
  }

  if (linked.length) {
    const { error: unlinkErr } = await admin
      .from("appointments")
      .update({ pack_purchase_id: null })
      .in("id", linked.map((a) => a.id))
    if (unlinkErr) return { ok: false, error: `No pudimos desvincular los turnos: ${unlinkErr.message}` }
  }

  const { error: delErr } = await admin.from("pack_purchases").delete().eq("id", packPurchaseId)
  if (delErr) return { ok: false, error: delErr.message }

  revalidatePath(`/admin/clientas/${pp.client_id}`)
  revalidatePath("/admin/turnos")
  revalidatePath("/admin")
  return { ok: true, unlinked: linked.length }
}

/**
 * Registra UN cobro sobre una COMPRA entera (varios turnos), repartiéndolo en
 * orden cronológico: llena el primer turno hasta su total, sigue con el
 * segundo, etc. Lo usa el asistente de Nueva reserva para poder anotar en el
 * momento lo que la clienta ya pagó, sin tener que ir turno por turno.
 *
 * La plata por turno sigue siendo la verdad (cada turno factura lo suyo):
 * esto sólo evita la carga manual repetida.
 *
 * La CUENTA vive en `distributePayment` (módulo puro, testeado). Acá queda lo
 * que necesita la base: leer, escribir con la misma guarda optimista que
 * `registrarPago`, y —si una escritura falla a mitad de camino— decir la
 * VERDAD sobre lo que quedó aplicado. No hay transacción: el rechazo por
 * monto ocurre ANTES de escribir, pero un choque de concurrencia en medio del
 * reparto puede dejarlo incompleto, y eso hay que informarlo tal cual.
 */
export async function registrarPagoCompra(
  appointmentIds: string[],
  montoCents: number
): Promise<{ ok: boolean; error?: string; aplicadoCents?: number }> {
  await requireStaff()
  const ids = [...new Set(appointmentIds.filter(Boolean))]
  if (!ids.length) return { ok: false, error: "No hay turnos a los que aplicar el cobro." }

  const admin = adminClient()
  const { data, error: selErr } = await admin
    .from("appointments")
    .select("id, total_cents, paid_cents")
    .in("id", ids)
    .order("starts_at", { ascending: true })
  if (selErr) return { ok: false, error: selErr.message }
  const rows = (data ?? []) as { id: string; total_cents: number; paid_cents: number }[]
  if (rows.length !== ids.length) return { ok: false, error: "Algún turno de la compra no existe." }

  const plan = distributePayment(
    rows.map((r) => ({ id: r.id, totalCents: r.total_cents, paidCents: r.paid_cents })),
    montoCents
  )
  if (!plan.ok)
    return {
      ok: false,
      error:
        plan.faltaCents > 0
          ? `Te pasás: a esta compra le falta cobrar ${fmtPrice(plan.faltaCents / 100)}.`
          : plan.error,
    }

  let aplicado = 0
  for (const a of plan.aplicaciones) {
    const { data: upd, error } = await admin
      .from("appointments")
      .update({ paid_cents: a.aCents })
      .eq("id", a.id)
      .eq("paid_cents", a.deCents)
      .select("id")
    if (error || !upd?.length) {
      // Si ya se escribió algo, hay que refrescar SÍ O SÍ: la agenda no puede
      // seguir mostrando $0 en un turno que ya tiene plata registrada.
      if (aplicado > 0) {
        revalidatePath("/admin")
        revalidatePath("/admin/turnos")
      }
      const detalle = error
        ? error.message
        : "el cobro cambió en otra pantalla"
      return {
        ok: false,
        aplicadoCents: aplicado,
        error:
          aplicado > 0
            ? `Se registraron ${fmtPrice(aplicado / 100)} de ${fmtPrice(montoCents / 100)} y el resto no (${detalle}). Revisá los turnos en la agenda antes de volver a cargarlo.`
            : `No pudimos registrar el cobro (${detalle}).`,
      }
    }
    aplicado += a.aCents - a.deCents
  }

  revalidatePath("/admin")
  revalidatePath("/admin/turnos")
  return { ok: true, aplicadoCents: aplicado }
}

/**
 * Registra cuánto se cobró de un turno. NO toca `total_cents` (la plata no se
 * mueve): sólo anota lo efectivamente recibido.
 *
 * `expectedPaidCents` es lo que la pantalla que llama creía que ya estaba
 * registrado. El update sólo aplica si la base de datos todavía está de
 * acuerdo — si otra pantalla (otra pestaña, otro celular) ya cambió el
 * cobro entre medio, se rechaza en vez de pisarlo. Un reintento de red del
 * MISMO guardado (mismo `paidCents`) sigue siendo un éxito, no un error.
 */
export async function registrarPago(
  appointmentId: string,
  paidCents: number,
  expectedPaidCents: number
): Promise<{ ok: boolean; error?: string }> {
  await requireStaff()
  const admin = adminClient()

  const { data: appt } = await admin
    .from("appointments")
    .select("total_cents")
    .eq("id", appointmentId)
    .maybeSingle()
  if (!appt) return { ok: false, error: "Turno no encontrado." }

  const v = validatePayment(paidCents, appt.total_cents as number)
  if (!v.ok) return { ok: false, error: v.error }

  const { data: updated, error } = await admin
    .from("appointments")
    .update({ paid_cents: paidCents })
    .eq("id", appointmentId)
    .eq("paid_cents", expectedPaidCents)
    .select("id")
  if (error) return { ok: false, error: error.message }

  if (!updated?.length) {
    // ¿Reintento de red del MISMO cobro? Entonces ya quedó guardado: es un éxito.
    const { data: now } = await admin
      .from("appointments")
      .select("paid_cents")
      .eq("id", appointmentId)
      .maybeSingle()
    if (now?.paid_cents !== paidCents)
      return { ok: false, error: "El cobro cambió en otra pantalla. Refrescá y volvé a intentar." }
  }

  // También tras un reintento: la pantalla tiene que ver el monto real, o
  // seguiría mostrando el viejo y un "Deshacer" desde ahí sería rechazado.
  revalidatePath("/admin")
  revalidatePath("/admin/turnos")
  revalidatePath("/admin/clientas")
  return { ok: true }
}

/**
 * ¿Quien llama puede hacer descuentos? Admin y recepción sí; una profesional
 * sola, no. Mismo criterio que `quienLlama()` de giftcards/actions.ts.
 *
 * Reusa `requireAdminStaff()` (una sola regla, fail-closed). Es un solo lugar a propósito: `createAdminBooking` necesita el mismo chequeo
 * y dos copias del mismo candado de permisos es un defecto.
 */
async function puedeDescontar(): Promise<boolean> {
  try {
    await requireAdminStaff()
    return true
  } catch {
    return false
  }
}

/**
 * Pone, edita o quita el descuento de un turno ya cargado. Quitar es
 * `{ modo: "ninguno" }`. Las reglas viven en `validarDescuento`; acá sólo se
 * arma un contexto honesto y se escribe.
 *
 * NO toca `appointment_services.price_cents` (la comisión sigue sobre la
 * lista) ni `deposit_cents`.
 */
export async function aplicarDescuento(
  appointmentId: string,
  entrada: EntradaDescuento,
  expectedTotalCents: number
): Promise<{ ok: boolean; error?: string }> {
  if (!(await puedeDescontar())) return { ok: false, error: "No tenés permiso para hacer descuentos." }
  const admin = adminClient()

  const { data: appt } = await admin
    .from("appointments")
    .select("total_cents, paid_cents, list_cents, pack_purchase_id, combo_purchase_id")
    .eq("id", appointmentId)
    .maybeSingle()
  if (!appt) return { ok: false, error: "Turno no encontrado." }

  // Factura viva: `limit(1)` + largo, NO `maybeSingle()` (tras anular hay dos
  // filas y `maybeSingle` devolvería null, abriendo la guarda).
  const { data: vivas, error: errVivas } = await admin
    .from("invoices")
    .select("id")
    .eq("appointment_id", appointmentId)
    .eq("cbte_tipo", 11)
    .eq("estado", "emitida")
    .eq("anulada", false)
    .limit(1)
  // Fail-closed: si no pude mirar las facturas, no se toca el monto.
  if (errVivas) return { ok: false, error: "No pude verificar si el turno ya tiene factura. Probá de nuevo." }

  const v = validarDescuento(entrada, {
    // Nunca el total ya rebajado como base: si hay descuento, la base es la lista.
    listaCents: baseDeLaCuenta({
      listCents: appt.list_cents as number | null,
      totalCents: appt.total_cents as number,
    }),
    paidCents: (appt.paid_cents as number | null) ?? 0,
    esDePackOPrograma: !!appt.pack_purchase_id || !!appt.combo_purchase_id,
    tieneFacturaViva: !!vivas && vivas.length > 0,
  })
  if (!v.ok) return { ok: false, error: v.error }

  const { data: updated, error } = await admin
    .from("appointments")
    .update({
      total_cents: v.valor.totalCents,
      list_cents: v.valor.listCents,
      discount_pct: v.valor.discountPct,
      discount_reason: v.valor.discountReason,
    })
    .eq("id", appointmentId)
    .eq("total_cents", expectedTotalCents)
    .select("id")
  if (error) return { ok: false, error: error.message }
  if (!updated?.length)
    return { ok: false, error: "El turno cambió mientras lo editabas. Volvé a intentar." }

  revalidatePath("/admin")
  revalidatePath("/admin/turnos")
  return { ok: true }
}

export async function rescheduleAppointment(
  appointmentId: string,
  newStartsAt: string
): Promise<{ ok: boolean; error?: string }> {
  await requireStaff()

  const newDate = new Date(newStartsAt)
  if (isNaN(newDate.getTime())) return { ok: false, error: "Fecha inválida" }

  const admin = adminClient()

  const { data: appt, error: apptErr } = await admin
    .from("appointments")
    .select(
      `id, status, starts_at, ends_at, duration_min, total_cents, google_event_id, staff_id,
       client:clients(email, first_name, last_name),
       staff:staff(full_name, email),
       appointment_services(service_id, starts_at, duration_min, service:services(name, category:service_categories(calendar_color_id)))`
    )
    .eq("id", appointmentId)
    .maybeSingle()

  if (apptErr) return { ok: false, error: apptErr.message }
  if (!appt) return { ok: false, error: "Turno no encontrado" }

  type SvcShape = { service_id: string; starts_at: string | null; duration_min: number; service: { name: string; category: { calendar_color_id: string | null } | null } | null }
  type ApptShape = {
    id: string
    status: string
    starts_at: string
    ends_at: string
    duration_min: number
    total_cents: number
    google_event_id: string | null
    staff_id: string | null
    client: { email: string; first_name: string | null; last_name: string | null } | null
    staff: { full_name: string; email: string | null } | null
    appointment_services: SvcShape[]
  }
  const a = appt as unknown as ApptShape

  const endsAt = new Date(newDate.getTime() + a.duration_min * 60_000)

  const prevStartsAt = a.starts_at
  const prevEndsAt = a.ends_at

  const { error } = await admin
    .from("appointments")
    .update({ starts_at: newDate.toISOString(), ends_at: endsAt.toISOString() })
    .eq("id", appointmentId)
  if (error) return { ok: false, error: error.message }

  // Update per-service starts_at sequentially (preserve existing order by their current starts_at).
  // Si ALGUNA pata falla a mitad de camino, el turno queda con el header en
  // el horario NUEVO pero alguna pata en el VIEJO — exactamente lo que lee el
  // solver de disponibilidad, así que la profesional parecería libre en el
  // horario nuevo. Se revierte el header al horario anterior en vez de dejar
  // la agenda inconsistente.
  const orderedSvcs = a.appointment_services
    .slice()
    .sort((x, y) => {
      if (!x.starts_at || !y.starts_at) return 0
      return new Date(x.starts_at).getTime() - new Date(y.starts_at).getTime()
    })
  let svcMs = newDate.getTime()
  const newLegStartsAt: string[] = []
  for (const svc of orderedSvcs) {
    newLegStartsAt.push(new Date(svcMs).toISOString())
    svcMs += svc.duration_min * 60_000
  }
  for (let i = 0; i < orderedSvcs.length; i++) {
    const svc = orderedSvcs[i]
    const { error: legErr } = await admin
      .from("appointment_services")
      .update({ starts_at: newLegStartsAt[i] })
      .eq("appointment_id", appointmentId)
      .eq("service_id", svc.service_id)
    if (legErr) {
      // Deshacer TODAS las patas ya escritas en iteraciones anteriores (no
      // sólo el header): si no, el solver (`buildBusyLegs`) leería a esa
      // profesional libre en el horario VIEJO — el que la clienta todavía
      // tiene — y otro turno podría reservarse encima.
      for (let j = 0; j < i; j++) {
        await admin
          .from("appointment_services")
          .update({ starts_at: orderedSvcs[j].starts_at })
          .eq("appointment_id", appointmentId)
          .eq("service_id", orderedSvcs[j].service_id)
      }
      await admin
        .from("appointments")
        .update({ starts_at: prevStartsAt, ends_at: prevEndsAt })
        .eq("id", appointmentId)
      return { ok: false, error: "No pudimos reagendar. Probá de nuevo." }
    }
  }

  if (a.client) {
    try {
      const services = a.appointment_services
        .map((as) => as.service?.name)
        .filter((n): n is string => Boolean(n))
      await sendBookingReschedule({
        to: a.client.email,
        firstName: a.client.first_name ?? "",
        servicesNames: services,
        startsAt: newDate,
        durationMin: a.duration_min,
        totalCents: a.total_cents,
        appointmentId: a.id,
      })
    } catch {
      // ignore — el turno ya fue movido
    }
  }

  // Actualizar evento en Google Calendar (no bloqueante)
  if (a.google_event_id) {
    const serviceNames = a.appointment_services
      .map((s) => s.service?.name)
      .filter((n): n is string => Boolean(n))
    updateCalendarEvent(a.google_event_id, {
      appointmentId,
      clientName: `${a.client?.first_name ?? ""} ${a.client?.last_name ?? ""}`.trim(),
      serviceNames,
      staffName: a.staff?.full_name ?? null,
      staffEmail: a.staff?.email ?? null,
      // MISMA regla que al crear el evento: manda el color del tratamiento que
      // arranca la visita. Si acá se mandara sólo el de la profesional, un turno
      // creado con color de servicio lo perdería al reprogramarlo.
      colorId: pickCalendarColorId(
        (() => {
          const firstId = firstServiceIdOfVisit(
            a.appointment_services.map((x) => ({
              serviceId: x.service_id,
              // Sin `starts_at` (filas viejas) va al FINAL, no al principio: si no,
              // una pata sin hora le ganaría a todas y elegiría el color equivocado.
              startsAtMs: x.starts_at ? new Date(x.starts_at).getTime() : Number.POSITIVE_INFINITY,
            }))
          )
          return a.appointment_services.find((x) => x.service_id === firstId)?.service?.category?.calendar_color_id ?? null
        })(),
        a.staff_id
          ? ((await admin.from("staff").select("calendar_color_id").eq("id", a.staff_id).maybeSingle()).data as { calendar_color_id: string | null } | null)?.calendar_color_id ?? null
          : null
      ),
      startsAt: newDate,
      endsAt,
      notes: null,
    }).catch(() => {})
  }

  revalidatePath("/admin/turnos")
  revalidatePath("/portal")
  return { ok: true }
}

const StaffInput = z.object({
  email: z.string().email(),
  full_name: z.string().min(1),
  role: z.enum(["admin", "professional", "reception"]),
})

export async function inviteStaff(
  raw: { email: string; full_name: string; role: string }
): Promise<{ ok: boolean; error?: string }> {
  await requireStaff()
  const parsed = StaffInput.safeParse(raw)
  if (!parsed.success) return { ok: false, error: "Datos inválidos" }

  const admin = adminClient()
  const lower = parsed.data.email.toLowerCase()

  const { data: existing } = await admin
    .from("staff")
    .select("id")
    .ilike("email", lower)
    .maybeSingle()
  if (existing) return { ok: false, error: "Ya existe un staff con ese email" }

  const { error } = await admin.from("staff").insert({
    email: lower,
    full_name: parsed.data.full_name,
    role: parsed.data.role,
    active: true,
  })
  if (error) return { ok: false, error: error.message }

  revalidatePath("/admin/staff")
  return { ok: true }
}

export async function setStaffActive(
  staffId: string,
  active: boolean
): Promise<{ ok: boolean; error?: string }> {
  const user = await requireStaff()
  const admin = adminClient()

  // No te dejes desactivar a vos misma sin querer.
  const { data: row } = await admin
    .from("staff")
    .select("user_id")
    .eq("id", staffId)
    .maybeSingle()
  if (row?.user_id === user.id && !active) {
    return { ok: false, error: "No podés desactivar tu propia cuenta" }
  }

  const { error } = await admin
    .from("staff")
    .update({ active })
    .eq("id", staffId)
  if (error) return { ok: false, error: error.message }

  revalidatePath("/admin/staff")
  return { ok: true }
}

const ZoneInput = z.object({
  name: z.string().trim().min(1),
  duration_min: z.number().int().positive(),
  price_cents: z.number().int().nonnegative().nullable(),
})

const ServicePatch = z.object({
  name: z.string().min(1),
  description: z.string().nullable(),
  pricing_mode: z.enum(["fixed", "per_zone"]),
  zone_selection: z.enum(["multiple", "single"]).default("multiple"),
  duration_min: z.number().int().nonnegative(),
  price_cents: z.number().int().nonnegative(),
  points_earned: z.number().int().nonnegative().optional(),
  points_cost: z.number().int().nonnegative().optional(),
  active: z.boolean(),
  visible_public: z.boolean(),
  order_last: z.boolean(),
  zones: z.array(ZoneInput).default([]),
})

export async function updateService(
  serviceId: string,
  patch: z.infer<typeof ServicePatch>
): Promise<{ ok: boolean; error?: string }> {
  await requireStaff()
  const parsed = ServicePatch.safeParse(patch)
  if (!parsed.success) return { ok: false, error: "Datos inválidos" }
  const v = parsed.data
  if (v.pricing_mode === "per_zone" && v.zones.length === 0)
    return { ok: false, error: "Un servicio por zona necesita al menos una zona." }
  if (v.pricing_mode === "fixed" && v.duration_min < 1)
    return { ok: false, error: "La duración debe ser mayor a 0" }

  const admin = adminClient()
  const { zones, ...serviceFields } = v
  const { error } = await admin
    .from("services")
    .update({ ...serviceFields, duration_min: v.pricing_mode === "per_zone" ? 0 : v.duration_min })
    .eq("id", serviceId)
  if (error) return { ok: false, error: error.message }

  const syncErr = await syncServiceZones(admin, serviceId, v.pricing_mode, zones)
  if (syncErr) return { ok: false, error: syncErr }

  revalidatePath("/admin/servicios")
  revalidatePath(`/admin/servicios/${serviceId}`)
  return { ok: true }
}

// Reemplaza todas las zonas del servicio por la lista dada (delete-all + insert).
// Para servicios 'fixed' deja la tabla sin zonas.
async function syncServiceZones(
  admin: ReturnType<typeof adminClient>,
  serviceId: string,
  pricingMode: "fixed" | "per_zone",
  zones: { name: string; duration_min: number; price_cents: number | null }[]
): Promise<string | null> {
  const { error: delErr } = await admin.from("service_zones").delete().eq("service_id", serviceId)
  if (delErr) return delErr.message
  if (pricingMode !== "per_zone" || zones.length === 0) return null
  const rows = zones.map((z, i) => ({
    service_id: serviceId,
    name: z.name.trim(),
    duration_min: z.duration_min,
    price_cents: z.price_cents,
    order_index: i,
  }))
  const { error: insErr } = await admin.from("service_zones").insert(rows)
  return insErr ? insErr.message : null
}

export async function uploadClientPhoto(
  clientId: string,
  formData: FormData
): Promise<{ ok: boolean; error?: string }> {
  await requireStaff()

  const file = formData.get("file")
  const type = formData.get("type")

  if (!(file instanceof File) || !file.size) return { ok: false, error: "Archivo requerido" }
  // 'consent' = una hoja del consentimiento en papel (misma tabla y mismo
  // bucket privado que las fotos; se muestra en su propia sección y NUNCA se
  // le muestra a la clienta).
  if (type !== "before" && type !== "after" && type !== "consent") {
    return { ok: false, error: "Tipo inválido" }
  }
  // El consentimiento es sólo de admin/recepción, igual que la ficha.
  if (type === "consent") await requireAdminStaff()

  const ext = file.name.split(".").pop()?.toLowerCase() ?? "jpg"
  const path = `${clientId}/${crypto.randomUUID()}.${ext}`
  const buffer = await file.arrayBuffer()

  const admin = adminClient()

  const { error: storageErr } = await admin.storage
    .from("client-photos")
    .upload(path, buffer, { contentType: file.type, upsert: false })

  if (storageErr) return { ok: false, error: storageErr.message }

  const { error: dbErr } = await admin.from("client_photos").insert({
    client_id: clientId,
    storage_path: path,
    type,
    visible_to_client: false,
  })

  if (dbErr) {
    await admin.storage.from("client-photos").remove([path])
    return { ok: false, error: dbErr.message }
  }

  revalidatePath(`/admin/clientas/${clientId}`)
  return { ok: true }
}

export async function deleteClientPhoto(
  photoId: string,
  clientId: string
): Promise<{ ok: boolean; error?: string }> {
  await requireStaff()

  const admin = adminClient()
  const { data: photo } = await admin
    .from("client_photos")
    .select("storage_path, type")
    .eq("id", photoId)
    .maybeSingle()

  if (!photo) return { ok: false, error: "Foto no encontrada" }
  // Una hoja del consentimiento sólo la puede borrar admin/recepción.
  if (photo.type === "consent") await requireAdminStaff()

  // Primero el archivo: si falla, se corta y la fila queda: con la fila todavía
  // ahí se puede reintentar desde la pantalla. Al revés (borrar la fila y que
  // el archivo quede) la imagen se vuelve inborrable.
  const { error: rmErr } = await admin.storage.from("client-photos").remove([photo.storage_path])
  if (rmErr) return { ok: false, error: `No se pudo borrar la imagen: ${rmErr.message}` }

  const { error: delErr } = await admin.from("client_photos").delete().eq("id", photoId)
  if (delErr) return { ok: false, error: delErr.message }

  revalidatePath(`/admin/clientas/${clientId}`)
  return { ok: true }
}

/**
 * Nota opcional de una hoja (ej. "firmado el 12/07"). Vacía => se guarda NULL,
 * así "sin nota" es un solo valor y no queda "" dando vueltas.
 */
export async function updateClientPhotoNote(
  photoId: string,
  clientId: string,
  note: string
): Promise<{ ok: boolean; error?: string }> {
  // Hoy la nota se usa sólo en el consentimiento, que es de admin/recepción.
  await requireAdminStaff()

  const limpia = note.trim().slice(0, 300)

  const { error } = await adminClient()
    .from("client_photos")
    .update({ note: limpia || null })
    .eq("id", photoId)

  if (error) return { ok: false, error: error.message }

  revalidatePath(`/admin/clientas/${clientId}`)
  return { ok: true }
}

export async function togglePhotoVisibility(
  photoId: string,
  clientId: string,
  visible: boolean
): Promise<{ ok: boolean; error?: string }> {
  await requireStaff()

  const admin = adminClient()
  const { error } = await admin
    .from("client_photos")
    .update({ visible_to_client: visible })
    .eq("id", photoId)
    // Las hojas del consentimiento NUNCA se le muestran a la clienta. El portal
    // ya las filtra por tipo, pero la regla se cierra también acá, del lado de
    // la ESCRITURA: así el invariante no depende de que ese filtro sobreviva.
    .neq("type", "consent")

  if (error) return { ok: false, error: error.message }

  revalidatePath(`/admin/clientas/${clientId}`)
  revalidatePath("/portal")
  return { ok: true }
}

// Elimina una clienta y todo su historial (turnos, fichas, fotos, packs).
// Los turnos tienen FK "restrict", así que se borran primero (cascadea
// appointment_services). El resto cae por cascada; las facturas se conservan
// (invoices.client_id → null).
export async function deleteClient(
  clientId: string
): Promise<{ ok: boolean; error?: string }> {
  await requireStaff()
  const admin = adminClient()

  const { error: apptErr } = await admin.from("appointments").delete().eq("client_id", clientId)
  if (apptErr) return { ok: false, error: `No se pudieron borrar los turnos: ${apptErr.message}` }

  // Las FILAS de client_photos caen por cascada, pero los ARCHIVOS del bucket
  // no: hay que borrarlos a mano ANTES, o quedan huérfanos para siempre (sin
  // fila, ninguna pantalla puede volver a borrarlos). Con el consentimiento en
  // papel eso sería creer que se borró una ficha médica firmada y que siga ahí.
  const { data: archivos } = await admin
    .from("client_photos")
    .select("storage_path")
    .eq("client_id", clientId)
  const paths = (archivos ?? []).map((f) => f.storage_path as string)
  if (paths.length) {
    const { error: rmErr } = await admin.storage.from("client-photos").remove(paths)
    // Fail closed: si los archivos no se pudieron borrar, NO se borra la
    // clienta. Mejor reintentar que dejar las imágenes sueltas y sin dueño.
    if (rmErr) {
      return { ok: false, error: `No se pudieron borrar las imágenes: ${rmErr.message}` }
    }
  }

  const { error } = await admin.from("clients").delete().eq("id", clientId)
  if (error) return { ok: false, error: error.message }

  revalidatePath("/admin/clientas")
  return { ok: true }
}


// ─── Categorías ───────────────────────────────────────────────────────────────

function toSlug(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
}

export async function createCategory(
  name: string,
  tagline: string
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  await requireStaff()
  if (!name.trim()) return { ok: false, error: "El nombre es obligatorio" }

  const admin = adminClient()
  const { data: last } = await admin
    .from("service_categories")
    .select("sort_order")
    .order("sort_order", { ascending: false })
    .limit(1)
    .maybeSingle()

  const slug = toSlug(name)
  const { data, error } = await admin
    .from("service_categories")
    .insert({
      slug,
      name: name.trim(),
      tagline: tagline.trim() || null,
      sort_order: (last?.sort_order ?? 0) + 10,
    })
    .select("id")
    .single()

  if (error) return { ok: false, error: error.message }
  revalidatePath("/admin/servicios")
  return { ok: true, id: data.id }
}

export async function deleteCategory(
  categoryId: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  await requireStaff()
  const admin = adminClient()

  const { count } = await admin
    .from("services")
    .select("id", { count: "exact", head: true })
    .eq("category_id", categoryId)

  if ((count ?? 0) > 0)
    return { ok: false, error: "La categoría tiene servicios. Eliminá los servicios primero." }

  const { error } = await admin
    .from("service_categories")
    .delete()
    .eq("id", categoryId)

  if (error) return { ok: false, error: error.message }
  revalidatePath("/admin/servicios")
  return { ok: true }
}

// ─── Servicios ────────────────────────────────────────────────────────────────

export async function createService(
  categoryId: string,
  data: {
    name: string
    description: string
    pricing_mode: "fixed" | "per_zone"
    zone_selection?: "multiple" | "single"
    duration_min: number
    price_cents: number
    points_earned?: number
    points_cost?: number
    zones: { name: string; duration_min: number; price_cents: number | null }[]
  }
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  await requireStaff()
  if (!data.name.trim()) return { ok: false, error: "El nombre es obligatorio" }
  if (data.pricing_mode === "fixed" && data.duration_min < 1)
    return { ok: false, error: "La duración debe ser mayor a 0" }
  if (data.pricing_mode === "per_zone" && data.zones.length === 0)
    return { ok: false, error: "Un servicio por zona necesita al menos una zona." }

  const admin = adminClient()
  const slug = toSlug(data.name) + "-" + Date.now()
  const { data: created, error } = await admin
    .from("services")
    .insert({
      category_id: categoryId,
      slug,
      name: data.name.trim(),
      description: data.description.trim() || null,
      pricing_mode: data.pricing_mode,
      zone_selection: data.zone_selection ?? "multiple",
      duration_min: data.pricing_mode === "per_zone" ? 0 : data.duration_min,
      price_cents: data.price_cents,
      points_earned: data.points_earned ?? 0,
      points_cost: data.points_cost ?? 0,
      active: true,
      visible_public: true,
    })
    .select("id")
    .single()

  if (error) return { ok: false, error: error.message }

  const syncErr = await syncServiceZones(admin, created.id, data.pricing_mode, data.zones)
  if (syncErr) return { ok: false, error: syncErr }

  revalidatePath("/admin/servicios")
  return { ok: true, id: created.id }
}

export async function deleteService(
  serviceId: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  await requireStaff()
  const admin = adminClient()
  const { error } = await admin.from("services").delete().eq("id", serviceId)
  if (error) return { ok: false, error: error.message }
  revalidatePath("/admin/servicios")
  return { ok: true }
}

// ─── Staff ────────────────────────────────────────────────────────────────────

export async function updateStaffProfessional(
  staffId: string,
  isProfessional: boolean
): Promise<{ ok: boolean; error?: string }> {
  await requireStaff()
  const admin = adminClient()
  const { error } = await admin
    .from("staff")
    .update({ is_professional: isProfessional })
    .eq("id", staffId)
  if (error) return { ok: false, error: error.message }
  revalidatePath("/admin/staff")
  return { ok: true }
}

/**
 * Si esta persona recibe por email los avisos de reserva (los que salen
 * cuando una clienta compra por la web). Antes los recibía TODO el que
 * tuviera rol admin o recepción, sin forma de optar.
 *
 * No afecta el mail de confirmación de la profesional: ese va a quien tiene
 * el turno asignado, que es información de su propio trabajo.
 */
export async function updateStaffNotifyBookings(
  staffId: string,
  notify: boolean
): Promise<{ ok: boolean; error?: string }> {
  await requireStaff()
  const admin = adminClient()
  const { error } = await admin
    .from("staff")
    .update({ notify_bookings: notify })
    .eq("id", staffId)
  if (error) return { ok: false, error: error.message }
  revalidatePath("/admin/staff")
  return { ok: true }
}

// ─── Profesionales por servicio ───────────────────────────────────────────────

// Programa Cerca: participación + puntos (suma/canje) de todos los servicios de una.
export async function updateLoyaltyConfig(
  rows: { id: string; loyalty_enabled: boolean; points_earned: number; points_cost: number }[]
): Promise<{ ok: boolean; error?: string }> {
  await requireStaff()
  const admin = adminClient()
  const results = await Promise.all(
    rows.map((r) =>
      admin
        .from("services")
        .update({
          loyalty_enabled: r.loyalty_enabled,
          points_earned: Math.max(0, r.points_earned),
          points_cost: Math.max(0, r.points_cost),
        })
        .eq("id", r.id)
    )
  )
  const failed = results.find((res) => res.error)
  if (failed?.error) return { ok: false, error: failed.error.message }
  revalidatePath("/admin/programa-cerca")
  revalidatePath("/admin/servicios")
  return { ok: true }
}

export async function updateServiceStaff(
  serviceId: string,
  staffIds: string[]
): Promise<{ ok: boolean; error?: string }> {
  await requireStaff()
  const admin = adminClient()

  // Reemplazamos la asignación completa: borramos y volvemos a insertar.
  const { error: delErr } = await admin
    .from("staff_services")
    .delete()
    .eq("service_id", serviceId)
  if (delErr) return { ok: false, error: delErr.message }

  if (staffIds.length > 0) {
    const rows = staffIds.map((sid) => ({ staff_id: sid, service_id: serviceId }))
    const { error: insErr } = await admin.from("staff_services").insert(rows)
    if (insErr) return { ok: false, error: insErr.message }
  }

  revalidatePath(`/admin/servicios/${serviceId}`)
  return { ok: true }
}

// ─── Horarios ─────────────────────────────────────────────────────────────────

/**
 * Guarda la grilla de horarios Y, si a algún día le cambió el PASO (ej. de 1
 * hora a 30 min), reacomoda en la MISMA operación las horas bloqueadas del
 * personal de ese día.
 *
 * Por qué: cada fila de `staff_blocked_slots` significa "no disponible durante
 * UN PASO desde ese horario", y el paso sale de la grilla del día. Si la grilla
 * cambia y las filas no, la disponibilidad pasa a mentir (alguien figura libre
 * sin estarlo → doble reserva, o al revés → se pierden turnos).
 *
 * TODO O NADA sin transacciones (supabase-js no las expone), así que se
 * compensa a mano: primero leemos las filas viejas y las guardamos en memoria;
 * después borramos/insertamos los bloqueos; y RECIÉN AL FINAL el upsert de
 * `business_hours`, que es el que "activa" la grilla nueva. Si algo falla en el
 * medio, restauramos las filas viejas y no guardamos los horarios: mejor no
 * cambiar nada que dejar la agenda mintiendo.
 */
export async function updateBusinessHours(
  hours: { day_of_week: number; is_open: boolean; slots: string[] }[]
): Promise<{ ok: boolean; error?: string; droppedBlockedSlots?: number }> {
  await requireStaff()
  const admin = adminClient()

  // 1. La grilla ACTUAL: de acá sale el paso VIEJO de cada día, o sea cuánto
  //    duraba hasta ahora cada casilla bloqueada.
  const { data: currentRows, error: curErr } = await admin
    .from("business_hours")
    .select("day_of_week, slots")
  if (curErr) return { ok: false, error: curErr.message }
  const oldSlotsByDay = new Map<number, string[]>(
    (currentRows ?? []).map((r: { day_of_week: number; slots: string[] | null }) => [
      r.day_of_week,
      r.slots ?? [],
    ])
  )

  // 2. Sólo los días cuyo paso cambió. Al resto no se le toca NINGUNA fila.
  const daysToConvert = hours.filter((h) =>
    needsBlockedConversion(oldSlotsByDay.get(h.day_of_week) ?? [], h.slots)
  )

  // Las filas viejas quedan acá para poder restaurarlas si algo sale mal.
  let previousBlocked: { staff_id: string; day_of_week: number; slot: string }[] = []
  const converted: { staff_id: string; day_of_week: number; slot: string }[] = []
  let dropped = 0
  let blockedTouched = false

  if (daysToConvert.length > 0) {
    const dows = daysToConvert.map((d) => d.day_of_week)

    const { data: blockedRows, error: blkErr } = await admin
      .from("staff_blocked_slots")
      .select("staff_id, day_of_week, slot")
      .in("day_of_week", dows)
    if (blkErr) return { ok: false, error: blkErr.message }
    previousBlocked = blockedRows ?? []

    for (const day of daysToConvert) {
      const rowsOfDay = previousBlocked
        .filter((r) => r.day_of_week === day.day_of_week)
        .map((r) => ({ staff_id: r.staff_id, slot: r.slot }))
      const res = convertBlockedSlots(
        oldSlotsByDay.get(day.day_of_week) ?? [],
        day.slots,
        rowsOfDay
      )
      dropped += res.dropped
      for (const r of res.rows) {
        converted.push({ staff_id: r.staff_id, day_of_week: day.day_of_week, slot: r.slot })
      }
    }

    if (dropped > 0) {
      console.warn(
        `[updateBusinessHours] ${dropped} hora(s) bloqueada(s) del personal no entran en la grilla nueva y se descartaron (días ${dows.join(", ")}).`
      )
    }

    // 3. Parte destructiva: reemplazamos las filas de ESOS días.
    const { error: delErr } = await admin
      .from("staff_blocked_slots")
      .delete()
      .in("day_of_week", dows)
    if (delErr) return { ok: false, error: delErr.message }
    blockedTouched = true

    if (converted.length > 0) {
      const { error: insErr } = await admin.from("staff_blocked_slots").insert(converted)
      if (insErr) return { ok: false, error: await restoreBlocked(admin, dows, previousBlocked, insErr.message) }
    }
  }

  // 4. Recién ahora la grilla nueva. Un solo upsert con todos los días: si
  //    falla, no queda ningún día a medio guardar.
  const { error } = await admin.from("business_hours").upsert(
    hours.map((h) => ({ day_of_week: h.day_of_week, is_open: h.is_open, slots: h.slots }))
  )
  if (error) {
    if (blockedTouched) {
      const dows = daysToConvert.map((d) => d.day_of_week)
      return { ok: false, error: await restoreBlocked(admin, dows, previousBlocked, error.message) }
    }
    return { ok: false, error: error.message }
  }

  revalidatePath("/admin/horarios")
  revalidatePath("/reserva")
  if (blockedTouched) {
    revalidatePath("/admin/staff")
    revalidatePath("/admin")
  }
  return { ok: true, ...(dropped > 0 ? { droppedBlockedSlots: dropped } : {}) }
}

/**
 * Compensación del "todo o nada": vuelve a dejar los bloqueos de esos días como
 * estaban antes. Devuelve el mensaje de error a mostrar (si la restauración
 * también falla, avisa que hay que revisar Admin → Personal a mano).
 */
async function restoreBlocked(
  admin: ReturnType<typeof adminClient>,
  dows: number[],
  previous: { staff_id: string; day_of_week: number; slot: string }[],
  originalError: string
): Promise<string> {
  const { error: delErr } = await admin
    .from("staff_blocked_slots")
    .delete()
    .in("day_of_week", dows)
  const insErr =
    !delErr && previous.length > 0
      ? (await admin.from("staff_blocked_slots").insert(previous)).error
      : null

  if (delErr || insErr) {
    console.error("[updateBusinessHours] no se pudieron restaurar los bloqueos:", delErr ?? insErr)
    return `${originalError}. Además no se pudieron restaurar las horas bloqueadas del personal: revisá Admin → Personal antes de tomar turnos.`
  }
  return `${originalError}. No se guardó nada: los horarios y las horas bloqueadas quedaron como estaban.`
}

// ─── Reglas de orden entre servicios ──────────────────────────────────────────

/**
 * Reemplaza todas las reglas donde serviceId es el PRIMERO
 * (i.e. "serviceId debe ir antes que X").
 */
export async function updateServiceOrderRules(
  serviceId: string,
  mustBeforeIds: string[]
): Promise<{ ok: boolean; error?: string }> {
  await requireStaff()
  const admin = adminClient()

  // Borrar reglas existentes donde este servicio es el primero
  const { error: delErr } = await admin
    .from("service_order_rules")
    .delete()
    .eq("service_first_id", serviceId)

  if (delErr) return { ok: false, error: delErr.message }

  if (mustBeforeIds.length > 0) {
    const rows = mustBeforeIds.map((id) => ({
      service_first_id: serviceId,
      service_second_id: id,
    }))
    const { error: insErr } = await admin.from("service_order_rules").insert(rows)
    if (insErr) return { ok: false, error: insErr.message }
  }

  revalidatePath("/admin/servicios")
  return { ok: true }
}

// ─── Disponibilidad por profesional ───────────────────────────────────────────

export type StaffBlockedSlotInput = {
  day_of_week: number
  slot: string
}

// Reemplaza las horas bloqueadas del profesional (delete-all + insert).
// Sin filas = disponible en todos los horarios del negocio.
export async function updateStaffBlockedSlots(
  staffId: string,
  blockedRows: StaffBlockedSlotInput[]
): Promise<{ ok: boolean; error?: string }> {
  await requireStaff()
  const admin = adminClient()

  const { error: delErr } = await admin
    .from("staff_blocked_slots")
    .delete()
    .eq("staff_id", staffId)
  if (delErr) return { ok: false, error: delErr.message }

  if (blockedRows.length > 0) {
    const { error: insErr } = await admin
      .from("staff_blocked_slots")
      .insert(blockedRows.map((r) => ({ staff_id: staffId, ...r })))
    if (insErr) return { ok: false, error: insErr.message }
  }

  revalidatePath("/admin/staff")
  revalidatePath("/admin")
  return { ok: true }
}

export type StaffDateExceptionInput = {
  date: string   // "YYYY-MM-DD" (hora argentina)
  slot: string   // "14:00"
}

// Reemplaza las excepciones por fecha puntual FUTURAS del profesional (las de
// hoy en adelante): delete + insert, igual que la disponibilidad semanal. Las
// fechas pasadas no se tocan ni molestan (nunca se reservan). Sin filas para una
// (profesional, fecha) = usa su horario semanal normal ese día.
export async function updateStaffDateExceptions(
  staffId: string,
  rows: StaffDateExceptionInput[]
): Promise<{ ok: boolean; error?: string }> {
  await requireStaff()
  const admin = adminClient()

  // Sólo hoy en adelante: una excepción pasada no cambia ninguna disponibilidad.
  const today = arPartsFromUtc(new Date()).dateStr
  const dateOk = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d)
  const slotOk = (s: string) => /^\d{2}:\d{2}$/.test(s)
  const future = rows.filter((r) => dateOk(r.date) && slotOk(r.slot) && r.date >= today)

  const { error: delErr } = await admin
    .from("staff_date_exceptions")
    .delete()
    .eq("staff_id", staffId)
    .gte("date", today)
  if (delErr) return { ok: false, error: delErr.message }

  if (future.length > 0) {
    const { error: insErr } = await admin
      .from("staff_date_exceptions")
      .insert(future.map((r) => ({ staff_id: staffId, date: r.date, slot: r.slot })))
    if (insErr) return { ok: false, error: insErr.message }
  }

  revalidatePath("/admin/staff")
  revalidatePath("/admin")
  return { ok: true }
}

// ─── Color de calendario ──────────────────────────────────────────────────────

export async function updateStaffCalendarColor(
  staffId: string,
  colorId: string | null
): Promise<{ ok: boolean; error?: string }> {
  await requireStaff()
  const admin = adminClient()
  const { error } = await admin
    .from("staff")
    .update({ calendar_color_id: colorId })
    .eq("id", staffId)
  if (error) return { ok: false, error: error.message }
  revalidatePath(`/admin/staff/${staffId}`)
  return { ok: true }
}

/**
 * Guarda de una sola vez el color de Calendar de VARIAS categorías (la pantalla
 * "Colores del calendario"). Todos los servicios de una categoría usan su color.
 *
 * Fila por fila a propósito: son pocas, y así una categoría borrada no voltea el
 * guardado de las demás; se informa cuántas fallaron en vez de mentir un "listo".
 */
export async function updateCategoryCalendarColors(
  rows: { categoryId: string; colorId: string | null }[]
): Promise<{ ok: boolean; error?: string }> {
  await requireStaff()
  const admin = adminClient()

  let failed = 0
  for (const r of rows) {
    const { error } = await admin
      .from("service_categories")
      .update({ calendar_color_id: r.colorId })
      .eq("id", r.categoryId)
    if (error) failed++
  }
  if (failed > 0)
    return { ok: false, error: `No se pudieron guardar ${failed} de ${rows.length} colores. Probá de nuevo.` }

  revalidatePath("/admin/servicios")
  revalidatePath("/admin/servicios/colores")
  return { ok: true }
}

// ─── Comisiones por servicio ──────────────────────────────────────────────────

export type CommissionInput = {
  service_id: string
  commission_type: "percentage" | "fixed"
  commission_value: number
}

export async function updateStaffCommissions(
  staffId: string,
  rows: CommissionInput[]
): Promise<{ ok: boolean; error?: string }> {
  await requireStaff()
  const admin = adminClient()

  const { error: delErr } = await admin
    .from("staff_service_commissions")
    .delete()
    .eq("staff_id", staffId)
  if (delErr) return { ok: false, error: delErr.message }

  if (rows.length > 0) {
    const { error: insErr } = await admin
      .from("staff_service_commissions")
      .insert(rows.map((r) => ({ staff_id: staffId, ...r })))
    if (insErr) return { ok: false, error: insErr.message }
  }

  revalidatePath(`/admin/staff/${staffId}`)
  return { ok: true }
}

// ─── Búsqueda de clientas ─────────────────────────────────────────────────────

export type ClientSearchResult = {
  id: string
  first_name: string
  last_name: string
  email: string
  phone: string | null
  /** DNI o CUIT ya cargado (lo usa la factura manual para no volver a pedirlo). */
  dni: string | null
}

export async function searchClients(q: string): Promise<ClientSearchResult[]> {
  await requireStaff()
  if (!q.trim()) return []
  const admin = adminClient()
  const term = `%${q.trim()}%`
  const { data } = await admin
    .from("clients")
    .select("id, first_name, last_name, email, phone, dni")
    .or(`first_name.ilike.${term},last_name.ilike.${term},email.ilike.${term},phone.ilike.${term}`)
    .order("last_name")
    .limit(10)
  return (data ?? []) as ClientSearchResult[]
}

// ─── Crear turno desde admin ──────────────────────────────────────────────────

// Formato de email mínimo: algo@algo.algo. No pretende validar RFC completo,
// sólo atajar tipeos obvios antes de guardar.
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/

export type ClientFormInput = {
  firstName: string
  lastName: string
  email?: string
  phone?: string
  dob?: string
  notes?: string
  marketingConsent?: boolean
}

/**
 * Carga una clienta NUEVA desde el panel (Clientas → Nueva), sin pasar por una
 * reserva. Sólo admin/recepción (misma regla que la ficha). El email es
 * OPCIONAL: si no viene, se guarda un placeholder `@noemail.local` —igual que
 * la reserva del salón— porque la columna es NOT NULL y así una clienta sin
 * mail no bloquea la carga.
 */
export async function createClientManual(
  input: ClientFormInput
): Promise<{ ok: boolean; error?: string; clientId?: string }> {
  await requireAdminStaff()
  const admin = adminClient()

  const firstName = (input.firstName ?? "").trim()
  const lastName = (input.lastName ?? "").trim()
  if (!firstName || !lastName) return { ok: false, error: "El nombre y el apellido son obligatorios." }

  const emailRaw = (input.email ?? "").trim().toLowerCase()
  if (emailRaw && !EMAIL_RE.test(emailRaw)) return { ok: false, error: "El email no tiene un formato válido." }

  // Cumpleaños: vacío → null; con algo cargado que no se entiende → error (no
  // se traga en silencio una fecha mal escrita).
  if ((input.dob ?? "").trim() && !parseDob(input.dob ?? "")) {
    return { ok: false, error: "La fecha de nacimiento no es válida." }
  }
  const dob = parseDob(input.dob ?? "")

  if (emailRaw) {
    const { data: existing } = await admin.from("clients").select("id").eq("email", emailRaw).maybeSingle()
    if (existing) return { ok: false, error: "Ya existe una clienta con ese email." }
  }
  const email = emailRaw || `admin_created_${Date.now()}@noemail.local`

  const { data: created, error } = await admin
    .from("clients")
    .insert({
      first_name: firstName,
      last_name: lastName,
      email,
      phone: (input.phone ?? "").trim() || null,
      date_of_birth: dob,
      notes: (input.notes ?? "").trim() || null,
      marketing_consent: !!input.marketingConsent,
      source: "admin",
    })
    .select("id")
    .single()
  if (error || !created) {
    // 23505 = unique violation: alguien creó ese email entre el chequeo y el insert.
    if (error?.code === "23505") return { ok: false, error: "Ya existe una clienta con ese email." }
    return { ok: false, error: `No se pudo crear la clienta: ${error?.message}` }
  }

  revalidatePath("/admin/clientas")
  return { ok: true, clientId: created.id }
}

/**
 * Edita los datos de una clienta (nombre, contacto, cumpleaños, notas). El DNI
 * se maneja aparte con el buscador de ARCA de la ficha. Sólo admin/recepción.
 *
 * El email vacío NO borra el existente (la columna es NOT NULL y borrarlo no
 * tiene sentido): si el campo llega vacío, el email queda como estaba. Para
 * cargarle o corregirle el mail, se escribe el nuevo.
 */
export async function updateClient(
  clientId: string,
  input: ClientFormInput
): Promise<{ ok: boolean; error?: string }> {
  await requireAdminStaff()
  const id = z.string().uuid().safeParse(clientId)
  if (!id.success) return { ok: false, error: "Clienta inválida" }
  const admin = adminClient()

  const firstName = (input.firstName ?? "").trim()
  const lastName = (input.lastName ?? "").trim()
  if (!firstName || !lastName) return { ok: false, error: "El nombre y el apellido son obligatorios." }

  if ((input.dob ?? "").trim() && !parseDob(input.dob ?? "")) {
    return { ok: false, error: "La fecha de nacimiento no es válida." }
  }
  const dob = parseDob(input.dob ?? "")

  const updateData: Record<string, unknown> = {
    first_name: firstName,
    last_name: lastName,
    phone: (input.phone ?? "").trim() || null,
    date_of_birth: dob,
    notes: (input.notes ?? "").trim() || null,
    marketing_consent: !!input.marketingConsent,
    updated_at: new Date().toISOString(),
  }

  const emailRaw = (input.email ?? "").trim().toLowerCase()
  if (emailRaw) {
    if (!EMAIL_RE.test(emailRaw)) return { ok: false, error: "El email no tiene un formato válido." }
    // Único, sin contarse a sí misma.
    const { data: dup } = await admin
      .from("clients")
      .select("id")
      .eq("email", emailRaw)
      .neq("id", id.data)
      .maybeSingle()
    if (dup) return { ok: false, error: "Otra clienta ya tiene ese email." }
    updateData.email = emailRaw
  }

  const { error } = await admin.from("clients").update(updateData).eq("id", id.data)
  if (error) {
    if (error.code === "23505") return { ok: false, error: "Otra clienta ya tiene ese email." }
    return { ok: false, error: `No se pudo guardar: ${error.message}` }
  }

  revalidatePath(`/admin/clientas/${id.data}`)
  revalidatePath("/admin/clientas")
  return { ok: true }
}

export type AdminBookingInput = {
  clientId?: string
  newClient?: { firstName: string; lastName: string; phone: string; email?: string; dob?: string }
  serviceIds: string[]
  serviceOrder: string[]
  resolvedStaff: Record<string, string>
  startsAt: string
  notes?: string
  zoneSelections?: Record<string, string[]>
  /** Descuento sobre el total de lista. Se valida acá: el tipo no garantiza nada en runtime. */
  discount?: EntradaDescuento
}

export async function createAdminBooking(
  input: AdminBookingInput
): Promise<{ ok: boolean; error?: string; appointmentId?: string }> {
  const creator = await requireStaff()
  const admin = adminClient()

  // 1) Resolve services
  const { data: services, error: svcErr } = await admin
    .from("services")
    .select("id, name, duration_min, price_cents, pricing_mode, zone_selection")
    .in("id", input.serviceIds)
  if (svcErr || !services?.length) return { ok: false, error: "Servicios no encontrados." }

  const perZoneIds = services.filter((s) => s.pricing_mode === "per_zone").map((s) => s.id)
  const zonesByService: Record<string, Zone[]> = {}
  if (perZoneIds.length) {
    const { data: zoneRows } = await admin
      .from("service_zones")
      .select("id, service_id, name, duration_min, price_cents")
      .in("service_id", perZoneIds)
      .eq("active", true)
    for (const z of zoneRows ?? []) {
      ;(zonesByService[z.service_id] ??= []).push({ id: z.id, name: z.name, durationMin: z.duration_min, priceCents: z.price_cents ?? null })
    }
  }

  const computed: Record<string, { durationMin: number; priceCents: number; zones: ZoneSnapshot[] | null }> = {}
  for (const s of services) {
    if (s.pricing_mode === "per_zone") {
      const selected = resolveSelectedZones(input.zoneSelections?.[s.id] ?? [], zonesByService[s.id] ?? [])
      if (!selected) return { ok: false, error: "Elegí al menos una opción válida para el servicio." }
      if (s.zone_selection === "single" && selected.length !== 1)
        return { ok: false, error: `El servicio "${s.name}" admite un solo producto.` }
      const p = computeZonePricing(selected, s.price_cents)
      computed[s.id] = { durationMin: p.durationMin, priceCents: p.priceCents, zones: p.zones }
    } else {
      computed[s.id] = { durationMin: s.duration_min, priceCents: s.price_cents, zones: null }
    }
  }

  const totalDuration = services.reduce((a, s) => a + computed[s.id].durationMin, 0)
  const totalCents = services.reduce((a, s) => a + computed[s.id].priceCents, 0)
  const startsAt = new Date(input.startsAt)
  const endsAt = new Date(startsAt.getTime() + totalDuration * 60_000)

  // El descuento se resuelve ACÁ, antes del insert: el mail de confirmación a la
  // clienta sale desde esta misma función y tiene que mostrar el precio final.
  // Las patas (`appointment_services`) siguen con el precio de lista.
  const entradaDescuento: EntradaDescuento = input.discount ?? { modo: "ninguno" }
  if (entradaDescuento.modo !== "ninguno" && !(await puedeDescontar()))
    return { ok: false, error: "No tenés permiso para hacer descuentos." }
  const desc = validarDescuento(entradaDescuento, {
    listaCents: totalCents,
    paidCents: 0,
    esDePackOPrograma: false,
    tieneFacturaViva: false,
  })
  if (!desc.ok) return { ok: false, error: desc.error }
  const totalFinalCents = desc.valor.totalCents

  // 2) Find or create client
  let clientId: string
  if (input.clientId) {
    clientId = input.clientId
  } else if (input.newClient) {
    const nc = input.newClient
    const email = nc.email?.trim().toLowerCase() || null

    // Check if client already exists by email
    let existing = null
    if (email) {
      const { data } = await admin.from("clients").select("id").eq("email", email).maybeSingle()
      existing = data
    }

    if (existing) {
      clientId = existing.id
    } else {
      const { data: created, error: insErr } = await admin
        .from("clients")
        .insert({
          first_name: nc.firstName.trim(),
          last_name: nc.lastName.trim(),
          email: email ?? `admin_created_${Date.now()}@noemail.local`,
          phone: nc.phone.trim(),
          date_of_birth: parseDob(nc.dob ?? ""),
          source: "admin",
        })
        .select("id")
        .single()
      if (insErr || !created) return { ok: false, error: `No se pudo crear la clienta: ${insErr?.message}` }
      clientId = created.id
    }
  } else {
    return { ok: false, error: "Falta clienta." }
  }

  // 3) Room
  const { data: room } = await admin
    .from("rooms")
    .select("id")
    .eq("active", true)
    .limit(1)
    .maybeSingle()

  // 4) Main staff (first service in order)
  const mainStaffId = input.serviceOrder[0]
    ? (input.resolvedStaff[input.serviceOrder[0]] ?? null)
    : Object.values(input.resolvedStaff)[0] ?? null

  // 5) Create appointment
  // `booking_group_id`: el mail de confirmación a la clienta se manda por grupo
  // (mismo motor que la web y los packs). Un turno suelto es un grupo de uno.
  const bookingGroupId = crypto.randomUUID()
  const { data: appt, error: apptErr } = await admin
    .from("appointments")
    .insert({
      client_id: clientId,
      staff_id: mainStaffId,
      room_id: room?.id ?? null,
      starts_at: startsAt.toISOString(),
      ends_at: endsAt.toISOString(),
      duration_min: totalDuration,
      total_cents: totalFinalCents,
      list_cents: desc.valor.listCents,
      discount_pct: desc.valor.discountPct,
      discount_reason: desc.valor.discountReason,
      deposit_cents: Math.round(totalFinalCents * 0.3),
      deposit_paid: true,
      status: "confirmed",
      source: "admin",
      booking_group_id: bookingGroupId,
      notes_internal: input.notes?.trim() || null,
    })
    .select("id")
    .single()
  if (apptErr || !appt) return { ok: false, error: `Turno: ${apptErr?.message}` }

  // 6) Link services sequentially
  const orderedServices = input.serviceOrder
    .map((id) => services.find((s) => s.id === id))
    .filter((s): s is NonNullable<typeof s> => Boolean(s))

  let ms = startsAt.getTime()
  const apptServices = orderedServices.map((s) => {
    const c = computed[s.id]
    const sStartsAt = new Date(ms)
    ms += c.durationMin * 60_000
    return {
      appointment_id: appt.id,
      service_id: s.id,
      duration_min: c.durationMin,
      price_cents: c.priceCents,
      zones: c.zones,
      staff_id: input.resolvedStaff[s.id] ?? mainStaffId,
      starts_at: sStartsAt.toISOString(),
    }
  })

  const { error: linkErr } = await admin.from("appointment_services").insert(apptServices)
  if (linkErr) {
    // Un turno sin ninguna pata en `appointment_services` es invisible para
    // el solver de disponibilidad (`buildBusyLegs` no puede resolver a quién
    // bloquea): se borra en vez de dejarlo huérfano bloqueando a nadie.
    // Mismo criterio "todo o nada" que los caminos públicos
    // (`rollbackAll` en reserva/actions.ts).
    const { error: delErr } = await admin.from("appointments").delete().eq("id", appt.id)
    if (delErr) {
      return {
        ok: false,
        error: "No pudimos crear el turno y no pudimos deshacerlo por completo. Revisá la agenda antes de reintentar.",
      }
    }
    return { ok: false, error: `Servicios del turno: ${linkErr.message}` }
  }

  // Google Calendar event (no bloqueante)
  try {
    const { data: clientRow } = await admin
      .from("clients")
      .select("first_name, last_name")
      .eq("id", clientId)
      .maybeSingle()
    const { data: staffRow } = mainStaffId
      ? await admin.from("staff").select("full_name, email, calendar_color_id").eq("id", mainStaffId).maybeSingle()
      : { data: null }
    // El color sale de la CATEGORÍA del tratamiento que ARRANCA la visita
    // (`serviceOrder[0]`, que por construcción es el primero en el tiempo); sin
    // color en la categoría, el de la profesional. Va acá adentro a propósito: este bloque es no-bloqueante,
    // así que un problema con el color nunca puede impedir crear el turno.
    const firstSvcIdAdmin = input.serviceOrder[0] ?? input.serviceIds[0]
    const { data: firstSvcRow } = firstSvcIdAdmin
      ? await admin.from("services").select("category:service_categories(calendar_color_id)").eq("id", firstSvcIdAdmin).maybeSingle()
      : { data: null }
    const firstSvcColor = (firstSvcRow as unknown as { category: { calendar_color_id: string | null } | null } | null)?.category?.calendar_color_id ?? null
    const eventId = await createCalendarEvent({
      appointmentId: appt.id,
      clientName: `${clientRow?.first_name ?? ""} ${clientRow?.last_name ?? ""}`.trim(),
      serviceNames: services.map((s) => s.name),
      staffName: staffRow?.full_name ?? null,
      staffEmail: staffRow?.email ?? null,
      colorId: pickCalendarColorId(firstSvcColor, (staffRow as { calendar_color_id?: string | null } | null)?.calendar_color_id ?? null),
      startsAt,
      endsAt,
      notes: input.notes || null,
    })
    if (eventId) {
      await admin
        .from("appointments")
        .update({ google_event_id: eventId })
        .eq("id", appt.id)
    }
  } catch {
    // Non-fatal
  }

  // Mail de confirmación a la CLIENTA (el mismo que recibe por la web o al
  // comprar un pack): día, hora y detalle del turno. Best-effort, nunca lanza,
  // y sólo sale si la clienta tiene un email real cargado. `skipStaffAlerts`
  // porque a la profesional se le avisa abajo con `notifyNewBooking` — sin eso
  // le llegaría duplicado.
  await sendGroupConfirmationEmail(admin, bookingGroupId, { skipStaffAlerts: true })

  // Aviso a Leri + profesional(es) asignado(s) — no a quien la cargó (best-effort).
  const { data: notifClient } = await admin
    .from("clients")
    .select("first_name, last_name, phone")
    .eq("id", clientId)
    .maybeSingle()
  await notifyNewBooking(admin, {
    clientName: `${notifClient?.first_name ?? ""} ${notifClient?.last_name ?? ""}`.trim() || "Clienta",
    clientPhone: notifClient?.phone ?? null,
    servicesNames: services.map((s) => s.name),
    startsAt,
    durationMin: totalDuration,
    totalCents: totalFinalCents,
    assignedStaffIds: [mainStaffId, ...Object.values(input.resolvedStaff ?? {})],
    excludeEmail: creator.email,
  })

  revalidatePath("/admin")
  revalidatePath("/admin/turnos")
  return { ok: true, appointmentId: appt.id }
}

/**
 * Manda (o re-manda) el mail de confirmación de UN turno a la clienta. Lo usa
 * el botón "Enviar confirmación" que aparece en los turnos firmes que quedaron
 * SIN MAIL (ej. uno cargado antes de que esto existiera, o un envío que falló).
 *
 * Reutiliza el mismo motor por grupo. Si el turno no tiene `booking_group_id`
 * (turnos viejos, de antes de este cambio), se le asigna uno al vuelo. El
 * anti-duplicado sigue intacto: `sendGroupConfirmationEmail` sólo manda si
 * `confirmation_email_sent_at` está en null, así que dos clics no lo duplican.
 * `skipStaffAlerts`: sólo se le manda a la clienta (a la profesional ya se le
 * avisó al crear el turno).
 */
export async function reenviarConfirmacion(
  appointmentId: string
): Promise<{ ok: boolean; error?: string }> {
  // Mandar mails a la clienta es tarea de admin/recepción, no de las
  // profesionales (mismo criterio que el resto de la comunicación con la
  // clienta). El botón ya se les esconde; esto lo cierra del lado del servidor.
  await requireAdminStaff()
  const admin = adminClient()

  const { data: appt } = await admin
    .from("appointments")
    .select("id, status, booking_group_id, confirmation_email_sent_at, client_id")
    .eq("id", appointmentId)
    .maybeSingle()
  if (!appt) return { ok: false, error: "Turno no encontrado" }

  // Sólo tiene sentido para un turno firme: uno pendiente todavía no se
  // confirma, y uno cancelado/no vino no se anuncia.
  if (!["confirmed", "in_progress", "completed"].includes(appt.status)) {
    return { ok: false, error: "El turno no está confirmado." }
  }
  if (appt.confirmation_email_sent_at) {
    return { ok: false, error: "El mail de confirmación ya se había enviado." }
  }

  // Sin email real no hay a quién mandarle: se avisa claro en vez de "fallar".
  const { data: client } = await admin
    .from("clients")
    .select("email")
    .eq("id", appt.client_id)
    .maybeSingle()
  const email = (client?.email ?? "").trim().toLowerCase()
  if (!email || email.endsWith("@noemail.local")) {
    return { ok: false, error: "La clienta no tiene un email cargado en su ficha." }
  }

  // Turnos viejos no tienen grupo: se les asigna uno (de uno) para poder usar
  // el motor por grupo.
  let groupId = appt.booking_group_id as string | null
  if (!groupId) {
    groupId = crypto.randomUUID()
    const { error: gErr } = await admin
      .from("appointments")
      .update({ booking_group_id: groupId })
      .eq("id", appointmentId)
    if (gErr) return { ok: false, error: "No se pudo preparar el envío. Probá de nuevo." }
  }

  await sendGroupConfirmationEmail(admin, groupId, { skipStaffAlerts: true })

  // ¿Salió? El motor pone `confirmation_email_sent_at` al reclamar y lo suelta
  // si el envío falla, así que releer esa marca es la señal de éxito.
  const { data: after } = await admin
    .from("appointments")
    .select("confirmation_email_sent_at")
    .eq("id", appointmentId)
    .maybeSingle()

  revalidatePath("/admin/turnos")
  revalidatePath("/admin")
  if (after?.confirmation_email_sent_at) return { ok: true }
  return { ok: false, error: "No se pudo enviar el mail. Probá de nuevo en un momento." }
}

// ─── Eliminar miembro del personal ───────────────────────────────────────────

export async function deleteStaff(
  staffId: string
): Promise<{ ok: boolean; error?: string }> {
  await requireStaff()
  const admin = adminClient()

  // Verificar si tiene turnos futuros asignados
  const { count } = await admin
    .from("appointments")
    .select("id", { count: "exact", head: true })
    .eq("staff_id", staffId)
    .gte("starts_at", new Date().toISOString())
    .in("status", ["pending", "confirmed"])

  if (count && count > 0) {
    return {
      ok: false,
      error: `Tiene ${count} turno${count === 1 ? "" : "s"} futuro${count === 1 ? "" : "s"} asignado${count === 1 ? "" : "s"}. Reasigná o cancelá los turnos antes de eliminar.`,
    }
  }

  const { error } = await admin.from("staff").delete().eq("id", staffId)
  if (error) return { ok: false, error: error.message }

  revalidatePath("/admin/staff")
  return { ok: true }
}

// ─── Reset de fábrica ─────────────────────────────────────────────────────────

export async function factoryReset(): Promise<{ ok: boolean; error?: string }> {
  const supabase = await createSsrClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { ok: false, error: "Sin sesión." }

  const admin = adminClient()

  // Solo el admin principal puede hacer esto
  const { data: staffRow } = await admin
    .from("staff")
    .select("role")
    .eq("user_id", user.id)
    .maybeSingle()
  if (staffRow?.role !== "admin") return { ok: false, error: "Solo el admin puede hacer esto." }

  // 1. Borrar appointment_services primero (FK a appointments)
  await admin.from("appointment_services").delete().gte("created_at", "2000-01-01")

  // 2. Borrar turnos
  await admin.from("appointments").delete().gte("created_at", "2000-01-01")

  // 3. Borrar fichas médicas
  await admin.from("client_records").delete().gte("created_at", "2000-01-01")

  // 4. Borrar clientas
  await admin.from("clients").delete().gte("created_at", "2000-01-01")

  // 5. Borrar lista de espera
  await admin.from("waitlist_entries").delete().gte("created_at", "2000-01-01")

  // 6. Borrar staff excepto Leri Vendler
  await admin.from("staff").delete().neq("email", "bylerivendler@gmail.com")

  // 7. Asegurar que Leri queda como admin + profesional activa
  await admin
    .from("staff")
    .update({ role: "admin", is_professional: true, active: true })
    .ilike("email", "bylerivendler@gmail.com")

  revalidatePath("/admin")
  revalidatePath("/admin/turnos")
  revalidatePath("/admin/clientas")
  return { ok: true }
}

// ─── Combos ───────────────────────────────────────────────────────────────────

export type ComboInput = {
  name: string
  description?: string
  totalPriceCents: number
  // El PLAN DE SESIONES: `sessions[s][i]` = el serviceId en la posición `i`
  // (orden del día) de la sesión `s+1`. El mismo servicio puede ir en varias
  // sesiones.
  sessions: string[][]
  // Zonas elegidas por servicio POR-ZONA (una vez por servicio; el snapshot se
  // repite en cada aparición del plan).
  zonesByService?: Record<string, string[]>
}

/**
 * Arma las filas de `combo_services` desde el PLAN: una fila por APARICIÓN
 * (tratamiento × sesión), con `session_no` (1..K) y `order_index` = orden
 * DENTRO de la sesión. Resuelve el snapshot de zona una vez por servicio
 * por-zona y lo repite en cada aparición. Devuelve las filas o un error.
 */
async function buildComboServiceRows(
  admin: ReturnType<typeof adminClient>,
  comboId: string,
  input: ComboInput
): Promise<{ rows: Record<string, unknown>[] } | { error: string }> {
  const distinctIds = planDistinctServices(input.sessions)
  const { data: svcRows, error: svcErr } = await admin
    .from("services")
    .select("id, pricing_mode, zone_selection, price_cents")
    .in("id", distinctIds)
  if (svcErr) return { error: svcErr.message }
  const svcById = new Map(
    ((svcRows ?? []) as { id: string; pricing_mode: string; zone_selection: string | null; price_cents: number }[]).map((s) => [s.id, s])
  )

  // Zonas disponibles de los servicios por-zona involucrados.
  const perZoneIds = Array.from(svcById.values()).filter((s) => s.pricing_mode === "per_zone").map((s) => s.id)
  const zonesByService: Record<string, Zone[]> = {}
  if (perZoneIds.length) {
    const { data: zoneRows, error: zErr } = await admin
      .from("service_zones")
      .select("id, service_id, name, duration_min, price_cents")
      .in("service_id", perZoneIds)
      .eq("active", true)
    if (zErr) return { error: zErr.message }
    for (const z of (zoneRows ?? []) as { id: string; service_id: string; name: string; duration_min: number; price_cents: number | null }[]) {
      ;(zonesByService[z.service_id] ??= []).push({
        id: z.id, name: z.name, durationMin: z.duration_min, priceCents: z.price_cents ?? null,
      })
    }
  }

  // El snapshot de zona se resuelve UNA vez por servicio y se repite por aparición.
  const snapshotByService = new Map<string, ZoneSnapshot[] | null>()
  for (const id of distinctIds) {
    const svc = svcById.get(id)
    if (!svc) return { error: "Uno de los servicios ya no existe." }
    if (svc.pricing_mode === "per_zone") {
      const selected = resolveSelectedZones(input.zonesByService?.[id] ?? [], zonesByService[id] ?? [])
      if (!selected) return { error: "Elegí la(s) zona(s) de cada servicio por zona." }
      if (svc.zone_selection === "single" && selected.length !== 1)
        return { error: "Un servicio por zona de selección única admite una sola zona." }
      snapshotByService.set(id, computeZonePricing(selected, svc.price_cents).zones)
    } else {
      snapshotByService.set(id, null)
    }
  }

  const rows: Record<string, unknown>[] = []
  for (let s = 0; s < input.sessions.length; s++) {
    for (let i = 0; i < input.sessions[s].length; i++) {
      const serviceId = input.sessions[s][i]
      rows.push({
        combo_id: comboId,
        service_id: serviceId,
        // Modelo nuevo: la "cantidad" de un tratamiento se deriva contando sus
        // apariciones; cada fila vale 1.
        sessions: 1,
        zones: snapshotByService.get(serviceId),
        session_no: s + 1,
        order_index: i,
      })
    }
  }
  return { rows }
}

export async function createCombo(input: ComboInput): Promise<{ ok: boolean; error?: string; id?: string }> {
  await requireAdmin_action()
  const err = validateComboPlan(input)
  if (err) return { ok: false, error: err }
  const admin = adminClient()

  const { data: combo, error: comboErr } = await admin
    .from("combos")
    .insert({ name: input.name.trim(), description: input.description?.trim() || null, total_price_cents: input.totalPriceCents, active: false })
    .select("id")
    .single()
  if (comboErr || !combo) return { ok: false, error: comboErr?.message }

  const built = await buildComboServiceRows(admin, combo.id, input)
  if ("error" in built) {
    await admin.from("combos").delete().eq("id", combo.id) // no dejar el combo huérfano
    return { ok: false, error: built.error }
  }
  const { error: linkErr } = await admin.from("combo_services").insert(built.rows)
  if (linkErr) {
    await admin.from("combos").delete().eq("id", combo.id)
    return { ok: false, error: linkErr.message }
  }

  revalidatePath("/admin/combos")
  return { ok: true, id: combo.id }
}

export async function updateCombo(id: string, input: ComboInput): Promise<{ ok: boolean; error?: string }> {
  await requireAdmin_action()
  const err = validateComboPlan(input)
  if (err) return { ok: false, error: err }
  const admin = adminClient()

  const { error: updateErr } = await admin
    .from("combos")
    .update({ name: input.name.trim(), description: input.description?.trim() || null, total_price_cents: input.totalPriceCents })
    .eq("id", id)
  if (updateErr) return { ok: false, error: updateErr.message }

  const built = await buildComboServiceRows(admin, id, input)
  if ("error" in built) return { ok: false, error: built.error }

  // Insertar las filas NUEVAS primero (sin el unique viejo pueden convivir con
  // las viejas; si falla, el plan anterior queda intacto → nunca queda el combo
  // sin servicios), y sólo DESPUÉS borrar las filas que no son las nuevas.
  const { data: inserted, error: insErr } = await admin
    .from("combo_services")
    .insert(built.rows)
    .select("id")
  if (insErr || !inserted) return { ok: false, error: insErr?.message ?? "No se pudo guardar el plan." }
  const newIds = inserted.map((r: { id: string }) => r.id)
  const { error: delErr } = await admin
    .from("combo_services").delete().eq("combo_id", id).not("id", "in", `(${newIds.join(",")})`)
  if (delErr) {
    // Sin el borrado, el combo queda con el plan viejo Y el nuevo (duplicado):
    // precio individual doblado y sesiones con patas repetidas. Deshacer lo
    // insertado deja el plan ANTERIOR intacto; si ni eso se puede, avisar que
    // vuelva a guardar (re-guardar borra todo lo que no sea lo nuevo y se cura).
    const { error: undoErr } = await admin.from("combo_services").delete().in("id", newIds)
    if (undoErr)
      return { ok: false, error: "El plan quedó duplicado por un error de guardado. Volvé a apretar Guardar para arreglarlo." }
    return { ok: false, error: `No se pudo reemplazar el plan (quedó el anterior). Probá de nuevo: ${delErr.message}` }
  }

  revalidatePath("/admin/combos")
  revalidatePath(`/admin/combos/${id}`)
  return { ok: true }
}

export async function toggleComboActive(id: string, active: boolean): Promise<{ ok: boolean; error?: string }> {
  await requireAdmin_action()
  const admin = adminClient()
  const { error } = await admin.from("combos").update({ active }).eq("id", id)
  if (error) return { ok: false, error: error.message }
  revalidatePath("/admin/combos")
  return { ok: true }
}

export async function deleteCombo(id: string): Promise<{ ok: boolean; error?: string }> {
  await requireAdmin_action()
  const admin = adminClient()
  const { error } = await admin.from("combos").delete().eq("id", id)
  if (error) return { ok: false, error: error.message }
  revalidatePath("/admin/combos")
  return { ok: true }
}

async function requireAdmin_action() {
  const ssr = await createSsrClient()
  const { data: { user } } = await ssr.auth.getUser()
  if (!user) throw new Error("Sin sesión")
  await requireAdmin(user.id)
}

// ─── Sesiones de un pack ──────────────────────────────────────────────────────

/**
 * Agenda UNA sesión pendiente de un pack ya comprado. El turno va en 0 (el pack
 * ya está pagado). El intervalo del pack se respeta salvo que se pida saltearlo.
 */
export async function schedulePackSession(
  packPurchaseId: string,
  startsAtIso: string,
  opts?: { allowIntervalOverride?: boolean }
): Promise<{ ok: boolean; error?: string }> {
  await requireStaff()
  const admin = adminClient()

  const { data: pp } = await admin
    .from("pack_purchases")
    .select("id, client_id, pack_id, service_id, sessions_total")
    .eq("id", packPurchaseId)
    .maybeSingle()
  if (!pp) return { ok: false, error: "No encontramos ese pack." }

  const { data: pack } = await admin
    .from("packs")
    .select("interval_days, service:services(duration_min, pricing_mode)")
    .eq("id", pp.pack_id)
    .maybeSingle()
  const intervalDays = (pack?.interval_days as number | null) ?? null
  const svc = pack?.service as unknown as { duration_min: number; pricing_mode: "fixed" | "per_zone" } | null
  const svcDuration = svc?.duration_min ?? 0
  const pricingMode = svc?.pricing_mode ?? "fixed"

  // Turnos de este pack en CUALQUIER estado (incluidos cancelados), con su
  // instantánea de zonas. De acá salen dos cosas:
  //  - la duración real de una sesión: una sesión cancelada igual registró
  //    bien cuánto dura, así que sirve como referencia;
  //  - la instantánea de zonas a repetir en la nueva sesión.
  const { data: allExisting } = await admin
    .from("appointments")
    .select("id, starts_at, duration_min, status, appointment_services(zones)")
    .eq("pack_purchase_id", packPurchaseId)
    .order("starts_at", { ascending: true })
  type ExistingRow = {
    id: string
    starts_at: string
    duration_min: number
    status: string
    appointment_services: { zones: ZoneSnapshot[] | null }[]
  }
  const allRows = (allExisting ?? []) as unknown as ExistingRow[]
  const rows = allRows.filter((r) => r.status !== "cancelled")

  if (rows.length >= pp.sessions_total)
    return { ok: false, error: "Este pack ya tiene todas sus sesiones agendadas." }

  const startsAt = new Date(startsAtIso)
  if (isNaN(startsAt.getTime())) return { ok: false, error: "Fecha inválida." }
  if (startsAt.getTime() <= Date.now())
    return { ok: false, error: "La sesión tiene que ser en una fecha futura." }

  // Duración: la de CUALQUIER sesión ya creada de este pack (ver arriba). Si
  // no hay ninguna, sólo podemos confiar en la duración del servicio cuando
  // es 'fixed' — un servicio 'per_zone' no tiene duración propia (depende de
  // las zonas elegidas, y una venta en persona nunca las registra). Nunca
  // hay que adivinar: hay que pedir que la primera sesión se cree desde
  // "Nueva reserva", donde sí se eligen las zonas.
  const reference = allRows[0]
  let durationMin: number
  if (reference) {
    durationMin = reference.duration_min
  } else if (pricingMode === "fixed") {
    durationMin = svcDuration
  } else {
    return {
      ok: false,
      error:
        "Este pack no se puede agendar desde acá todavía: es un servicio por zona y sus zonas nunca quedaron registradas (se vendió sin crear ninguna sesión). Comunicate con soporte, o agendalo como un turno común.",
    }
  }
  if (durationMin <= 0) return { ok: false, error: "No pudimos calcular la duración de la sesión." }

  // Que esta sesión NO se superponga con ninguna otra sesión VIVA (no
  // cancelada/no_show) de este MISMO pack. Independiente del chequeo de
  // intervalo de abajo: aplica AUNQUE se tilde "Saltear el mínimo", que sólo
  // excusa la regla de los N días entre sesiones, no el doble turno.
  const aliveRows = allRows.filter((r) => isAliveStatus(r.status))
  const newStartMs = startsAt.getTime()
  const newEndMs = newStartMs + durationMin * 60_000
  const conflict = aliveRows.find((r) => {
    const rStart = new Date(r.starts_at).getTime()
    const rEnd = rStart + r.duration_min * 60_000
    return newStartMs < rEnd && newEndMs > rStart
  })
  if (conflict) {
    const when = new Date(conflict.starts_at).toLocaleString("es-AR", {
      timeZone: "America/Argentina/Buenos_Aires",
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    })
    return {
      ok: false,
      error: `Ese horario se superpone con otra sesión de este mismo pack (${when}hs). Elegí otro horario.`,
    }
  }

  // Intervalo contra la sesión inmediatamente anterior (salvo override).
  if (!opts?.allowIntervalOverride && intervalDays && rows.length) {
    const previous = rows
      .map((r) => new Date(r.starts_at))
      .filter((d) => d.getTime() < startsAt.getTime())
      .sort((a, b) => b.getTime() - a.getTime())[0]
    if (previous && startsAt.getTime() < minStartForNextSession(previous, intervalDays).getTime())
      return { ok: false, error: `Entre sesiones tienen que pasar al menos ${intervalDays} días.` }
  }

  // Horario del negocio (mismo criterio que la compra online): la fecha
  // elegida tiene que caer en un slot que el salón realmente atiende.
  const { dateStr, timeStr, dayOfWeek } = arPartsFromUtc(startsAt)
  const { data: bh } = await admin
    .from("business_hours")
    .select("is_open, slots")
    .eq("day_of_week", dayOfWeek)
    .maybeSingle()
  if (!bh?.is_open || !bh.slots.includes(timeStr))
    return { ok: false, error: "Ese horario está fuera del horario de atención." }

  // Disponibilidad real (turnos ya existentes).
  const free = await fetchDayAvailability(dateStr, durationMin, "auto", [timeStr])
  if (!free.includes(timeStr)) return { ok: false, error: "Ese horario no está disponible." }

  // Resolver una profesional concreta para la sesión (antes quedaba en NULL).
  const chosenStaffId = await chooseStaffForSlot(admin, {
    dateStr,
    timeStr,
    durationMin,
    serviceId: pp.service_id,
  })

  // Esta sesión es SIEMPRE $0: el pack ya está pagado por completo desde el
  // momento de la compra (online, en el primer turno que crea `createBooking`
  // vía `packSessionPrices`; en persona, en la Factura C que emite
  // `venderPack`, sin turno asociado). Una sesión agendada después de la
  // compra NUNCA es la portadora del precio: si lo fuera, completarla
  // mostraría el botón "Facturar" y generaría una segunda Factura C
  // irreversible para el mismo pack.
  const zonesSnapshot = reference?.appointment_services?.[0]?.zones ?? null

  const { data: room } = await admin.from("rooms").select("id").eq("active", true).limit(1).maybeSingle()
  const endsAt = new Date(startsAt.getTime() + durationMin * 60_000)

  const { data: appt, error: apptErr } = await admin
    .from("appointments")
    .insert({
      client_id: pp.client_id,
      staff_id: chosenStaffId,
      room_id: room?.id ?? null,
      starts_at: startsAt.toISOString(),
      ends_at: endsAt.toISOString(),
      duration_min: durationMin,
      total_cents: 0,
      deposit_cents: 0,
      deposit_paid: true,     // el pack ya está pagado (online o en persona)
      status: "pending",
      source: "admin",
      pack_purchase_id: packPurchaseId,
      notes_internal: `Pack: sesión ${rows.length + 1} de ${pp.sessions_total}`,
    })
    .select("id")
    .single()
  if (apptErr || !appt) return { ok: false, error: `No pudimos crear la sesión: ${apptErr?.message}` }

  const { error: linkErr } = await admin.from("appointment_services").insert({
    appointment_id: appt.id,
    service_id: pp.service_id,
    duration_min: durationMin,
    price_cents: 0,
    zones: zonesSnapshot,
    staff_id: chosenStaffId,
    starts_at: startsAt.toISOString(),
  })
  if (linkErr) {
    await admin.from("appointments").delete().eq("id", appt.id)
    return { ok: false, error: `Servicio de la sesión: ${linkErr.message}` }
  }

  revalidatePath(`/admin/clientas/${pp.client_id}`)
  revalidatePath("/admin/turnos")
  return { ok: true }
}

// ─── Sesiones de un PROGRAMA (combo multi-sesión) ─────────────────────────────

/**
 * Agenda UNA sesión de UN servicio de un programa ya vendido. El turno va en $0
 * (el programa ya está pagado — la Factura C se emitió al vender). A diferencia
 * de los packs, la duración/zona salen del snapshot CONGELADO en la compra
 * (`combo_purchase_services.zones`), así que no hay que adivinarla. Cada sesión
 * es UN turno de UN servicio (una pata). Sin intervalo mínimo (decisión v1).
 */
export async function scheduleProgramaSession(
  comboPurchaseId: string,
  serviceId: string,
  startsAtIso: string
): Promise<{ ok: boolean; error?: string }> {
  await requireStaff()
  const admin = adminClient()

  // Un servicio borrado del sistema deja `combo_purchase_services.service_id` en
  // null (ON DELETE SET NULL): no se puede agendar sin servicio.
  if (!serviceId) return { ok: false, error: "Ese servicio ya no existe en el sistema. Agendalo como un turno común." }

  const { data: purchase } = await admin
    .from("combo_purchases")
    .select("id, client_id, combo_name, combo_purchase_services(service_id, service_name, sessions, zones)")
    .eq("id", comboPurchaseId)
    .maybeSingle()
  if (!purchase) return { ok: false, error: "No encontramos ese combo." }
  type CPS = { service_id: string; service_name: string; sessions: number; zones: ZoneSnapshot[] | null }
  const cps = (purchase.combo_purchase_services ?? []) as unknown as CPS[]
  const target = cps.find((s) => s.service_id === serviceId)
  if (!target) return { ok: false, error: "Ese servicio no es parte del combo." }

  const startsAt = new Date(startsAtIso)
  if (isNaN(startsAt.getTime())) return { ok: false, error: "Fecha inválida." }
  if (startsAt.getTime() <= Date.now()) return { ok: false, error: "La sesión tiene que ser en una fecha futura." }

  // Duración: del snapshot de zonas congelado (por-zona) o del servicio (fijo).
  let durationMin: number
  if (target.zones && target.zones.length) {
    durationMin = target.zones.reduce((a, z) => a + (z.duration_min ?? 0), 0)
  } else {
    const { data: svc } = await admin.from("services").select("duration_min, pricing_mode").eq("id", serviceId).maybeSingle()
    if (svc?.pricing_mode === "per_zone")
      return { ok: false, error: `"${target.service_name}" es por zona y no tiene zonas cargadas en el combo: agendalo como un turno común.` }
    durationMin = (svc?.duration_min as number | null) ?? 0
  }
  if (durationMin <= 0) return { ok: false, error: "No pudimos calcular la duración de la sesión." }

  // Sesiones ya agendadas de este combo (con su servicio), para el tope por
  // servicio y para no pisar otra sesión del mismo programa.
  const { data: existing } = await admin
    .from("appointments")
    .select("id, starts_at, duration_min, status, appointment_services(service_id)")
    .eq("combo_purchase_id", comboPurchaseId)
  type ExRow = { id: string; starts_at: string; duration_min: number; status: string; appointment_services: { service_id: string }[] }
  const aliveAll = ((existing ?? []) as unknown as ExRow[]).filter((a) => isAliveStatus(a.status))

  const usedForService = aliveAll.filter((a) => a.appointment_services?.some((l) => l.service_id === serviceId)).length
  if (usedForService >= target.sessions)
    return { ok: false, error: `Ya agendaste las ${target.sessions} sesión(es) de "${target.service_name}" de este combo.` }

  const newStartMs = startsAt.getTime()
  const newEndMs = newStartMs + durationMin * 60_000
  const conflict = aliveAll.find((a) => {
    const s = new Date(a.starts_at).getTime()
    return newStartMs < s + a.duration_min * 60_000 && newEndMs > s
  })
  if (conflict) {
    const when = new Date(conflict.starts_at).toLocaleString("es-AR", { timeZone: "America/Argentina/Buenos_Aires", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })
    return { ok: false, error: `Ese horario se superpone con otra sesión de este combo (${when}hs). Elegí otro horario.` }
  }

  // Horario del negocio + disponibilidad real (mismo criterio que los packs).
  const { dateStr, timeStr, dayOfWeek } = arPartsFromUtc(startsAt)
  const { data: bh } = await admin.from("business_hours").select("is_open, slots").eq("day_of_week", dayOfWeek).maybeSingle()
  if (!bh?.is_open || !bh.slots.includes(timeStr))
    return { ok: false, error: "Ese horario está fuera del horario de atención." }
  const free = await fetchDayAvailability(dateStr, durationMin, "auto", [timeStr])
  if (!free.includes(timeStr)) return { ok: false, error: "Ese horario no está disponible." }

  const chosenStaffId = await chooseStaffForSlot(admin, { dateStr, timeStr, durationMin, serviceId })

  const { data: room } = await admin.from("rooms").select("id").eq("active", true).limit(1).maybeSingle()
  const endsAt = new Date(startsAt.getTime() + durationMin * 60_000)

  // SIEMPRE $0: el programa ya está pagado (Factura C al vender). Si esta sesión
  // llevara el precio, completarla ofrecería "Facturar" y saldría una 2ª factura.
  const { data: appt, error: apptErr } = await admin
    .from("appointments")
    .insert({
      client_id: purchase.client_id,
      staff_id: chosenStaffId,
      room_id: room?.id ?? null,
      starts_at: startsAt.toISOString(),
      ends_at: endsAt.toISOString(),
      duration_min: durationMin,
      total_cents: 0,
      deposit_cents: 0,
      deposit_paid: true,
      status: "pending",
      source: "admin",
      combo_purchase_id: comboPurchaseId,
      notes_internal: `Combo ${purchase.combo_name}: ${target.service_name}`,
    })
    .select("id")
    .single()
  if (apptErr || !appt) return { ok: false, error: `No pudimos crear la sesión: ${apptErr?.message}` }

  const { error: linkErr } = await admin.from("appointment_services").insert({
    appointment_id: appt.id,
    service_id: serviceId,
    duration_min: durationMin,
    price_cents: 0,
    zones: target.zones ?? null,
    staff_id: chosenStaffId,
    starts_at: startsAt.toISOString(),
  })
  if (linkErr) {
    await admin.from("appointments").delete().eq("id", appt.id)
    return { ok: false, error: `Servicio de la sesión: ${linkErr.message}` }
  }

  revalidatePath(`/admin/clientas/${purchase.client_id}`)
  revalidatePath("/admin/turnos")
  return { ok: true }
}

/**
 * Agenda la SESIÓN N del PLAN de un combo vendido: UNA visita en $0 con los
 * tratamientos de esa sesión encadenados en el orden del plan. Es la versión
 * multi-pata de `scheduleProgramaSession` (que queda para compras legacy sin
 * plan): la disponibilidad se valida por la duración TOTAL de la visita, y la
 * profesional se resuelve POR TRATAMIENTO en su tramo (prefiriendo la de la
 * pata anterior — continuidad). El turno guarda `combo_session_no`: cada
 * sesión del plan se agenda UNA sola vez (turnos vivos).
 */
export async function scheduleComboPlanSession(
  comboPurchaseId: string,
  sessionNo: number,
  startsAtIso: string
): Promise<{ ok: boolean; error?: string }> {
  await requireStaff()
  const admin = adminClient()

  const startsAt = new Date(startsAtIso)
  if (isNaN(startsAt.getTime())) return { ok: false, error: "La fecha no es válida." }
  if (startsAt.getTime() <= Date.now())
    return { ok: false, error: "La fecha tiene que ser futura." }

  const { data: purchase } = await admin
    .from("combo_purchases")
    .select("id, client_id, combo_name, combo_purchase_services(service_id, service_name, sessions, session_no, order_index, zones)")
    .eq("id", comboPurchaseId)
    .maybeSingle()
  if (!purchase) return { ok: false, error: "No encontramos ese combo." }

  type CPS = {
    service_id: string | null
    service_name: string
    session_no: number | null
    order_index: number
    zones: { name: string; duration_min: number; price_cents: number }[] | null
  }
  const legsRows = ((purchase.combo_purchase_services ?? []) as unknown as CPS[])
    .filter((r) => r.session_no === sessionNo)
    .sort((a, b) => a.order_index - b.order_index)
  if (!legsRows.length) return { ok: false, error: "Esa sesión no es parte del plan del combo." }

  // Duración por pata: el snapshot congelado (por-zona) o la del servicio (fijo).
  // Un servicio borrado (service_id null) o por-zona sin zonas no se agenda desde acá.
  const svcIds = legsRows.map((r) => r.service_id).filter((id): id is string => !!id)
  if (svcIds.length !== legsRows.length)
    return { ok: false, error: "Un tratamiento de esa sesión ya no existe en el sistema. Agendala como un turno común." }
  const { data: svcRows } = await admin.from("services").select("id, duration_min, pricing_mode").in("id", svcIds)
  const svcById = new Map(
    ((svcRows ?? []) as { id: string; duration_min: number; pricing_mode: string }[]).map((s) => [s.id, s])
  )
  const legs: { serviceId: string; serviceName: string; durationMin: number; zones: CPS["zones"] }[] = []
  for (const r of legsRows) {
    let d: number
    if (r.zones && r.zones.length) {
      d = r.zones.reduce((a, z) => a + (z.duration_min ?? 0), 0)
    } else {
      const svc = svcById.get(r.service_id!)
      if (!svc) return { ok: false, error: `"${r.service_name}" ya no existe en el sistema. Agendala como un turno común.` }
      if (svc.pricing_mode === "per_zone")
        return { ok: false, error: `"${r.service_name}" es por zona y no tiene zonas cargadas en el combo: agendala como un turno común.` }
      d = svc.duration_min ?? 0
    }
    if (d <= 0) return { ok: false, error: `No pudimos calcular la duración de "${r.service_name}".` }
    legs.push({ serviceId: r.service_id!, serviceName: r.service_name, durationMin: d, zones: r.zones ?? null })
  }
  const totalMin = legs.reduce((a, l) => a + l.durationMin, 0)

  // Las sesiones vivas ya agendadas de este combo.
  const { data: existing } = await admin
    .from("appointments")
    .select("id, starts_at, duration_min, status, combo_session_no")
    .eq("combo_purchase_id", comboPurchaseId)
  type ExRow = { id: string; starts_at: string; duration_min: number; status: string; combo_session_no: number | null }
  const aliveAll = ((existing ?? []) as ExRow[]).filter((a) => isAliveStatus(a.status))

  if (aliveAll.some((a) => a.combo_session_no === sessionNo))
    return { ok: false, error: `La sesión ${sessionNo} ya está agendada.` }

  const newStartMs = startsAt.getTime()
  const newEndMs = newStartMs + totalMin * 60_000
  const conflict = aliveAll.find((a) => {
    const s = new Date(a.starts_at).getTime()
    return newStartMs < s + a.duration_min * 60_000 && newEndMs > s
  })
  if (conflict) {
    const when = new Date(conflict.starts_at).toLocaleString("es-AR", { timeZone: "America/Argentina/Buenos_Aires", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })
    return { ok: false, error: `Ese horario se superpone con otra sesión de este combo (${when}hs). Elegí otro horario.` }
  }

  // Horario del negocio + disponibilidad real por la duración TOTAL de la visita.
  const { dateStr, timeStr, dayOfWeek } = arPartsFromUtc(startsAt)
  const { data: bh } = await admin.from("business_hours").select("is_open, slots").eq("day_of_week", dayOfWeek).maybeSingle()
  if (!bh?.is_open || !(bh.slots as string[] | null)?.includes(timeStr))
    return { ok: false, error: "Ese horario está fuera del horario de atención." }
  const free = await fetchDayAvailability(dateStr, totalMin, "auto", [timeStr])
  if (!free.includes(timeStr)) return { ok: false, error: "Ese horario no está disponible." }

  // Profesional POR PATA, cada una en SU tramo de la visita (continuidad:
  // preferir la de la pata anterior). Sin candidata → queda sin asignar (igual
  // que el agendador de packs: el salón la resuelve a mano si hace falta).
  let cursorMs = newStartMs
  let prevStaff: string | null = null
  const legStaff: (string | null)[] = []
  const legStarts: number[] = []
  for (const l of legs) {
    const parts = arPartsFromUtc(new Date(cursorMs))
    const chosen = await chooseStaffForSlot(admin, {
      dateStr: parts.dateStr,
      timeStr: parts.timeStr,
      durationMin: l.durationMin,
      serviceId: l.serviceId,
      preferredStaffId: prevStaff,
    })
    legStaff.push(chosen)
    if (chosen) prevStaff = chosen
    legStarts.push(cursorMs)
    cursorMs += l.durationMin * 60_000
  }

  const { data: room } = await admin.from("rooms").select("id").eq("active", true).limit(1).maybeSingle()

  // SIEMPRE $0: el combo ya está pagado. Si la sesión llevara precio, completarla
  // ofrecería "Facturar" y saldría una 2ª factura.
  const { data: appt, error: apptErr } = await admin
    .from("appointments")
    .insert({
      client_id: purchase.client_id,
      staff_id: legStaff[0],
      room_id: room?.id ?? null,
      starts_at: startsAt.toISOString(),
      ends_at: new Date(newEndMs).toISOString(),
      duration_min: totalMin,
      total_cents: 0,
      deposit_cents: 0,
      deposit_paid: true,
      status: "pending",
      source: "admin",
      combo_purchase_id: comboPurchaseId,
      combo_session_no: sessionNo,
      // Una pata sin profesional resuelta queda a la vista en las notas del
      // turno — el salón la asigna a mano antes del día.
      notes_internal:
        `Combo ${purchase.combo_name}: Sesión ${sessionNo}` +
        (legStaff.some((s) => !s)
          ? ` · SIN PROFESIONAL: ${legs.filter((_, i) => !legStaff[i]).map((l) => l.serviceName).join(", ")}`
          : ""),
    })
    .select("id")
    .single()
  if (apptErr || !appt) return { ok: false, error: `No pudimos crear la sesión: ${apptErr?.message}` }

  const { error: linkErr } = await admin.from("appointment_services").insert(
    legs.map((l, i) => ({
      appointment_id: appt.id,
      service_id: l.serviceId,
      duration_min: l.durationMin,
      price_cents: 0,
      zones: l.zones,
      staff_id: legStaff[i],
      starts_at: new Date(legStarts[i]).toISOString(),
    }))
  )
  if (linkErr) {
    await admin.from("appointments").delete().eq("id", appt.id)
    return { ok: false, error: `Servicios de la sesión: ${linkErr.message}` }
  }

  revalidatePath(`/admin/clientas/${purchase.client_id}`)
  revalidatePath("/admin/turnos")
  return { ok: true }
}

/**
 * Registra la SESIÓN N del PLAN de un combo QUE YA SE HIZO (fecha pasada).
 *
 * Es el gemelo de `registrarSesionPasada` (packs) para los combos con plan:
 * un combo vendido tarde (la clienta ya venía haciéndose las sesiones) se
 * carga desde la ficha, pero `scheduleComboPlanSession` exige fecha futura,
 * así que sin esto el plan miente — muestra como pendientes sesiones que en
 * realidad ya se hicieron.
 *
 * Igual que en los packs: NO chequea horario de atención ni disponibilidad ni
 * asigna profesional (no hay nada que reservar — sólo se deja constancia de
 * algo que pasó), y no le manda ningún mail a la clienta. SÍ conserva que la
 * sesión no esté ya agendada y que no se pise con otra sesión viva del mismo
 * combo (eso sería un error de carga).
 *
 * Queda COMPLETADA pasando por `updateAppointmentStatus`, el mismo camino de
 * siempre — así los puntos del Programa Cerca se suman una sola vez y sin una
 * segunda copia de esa lógica.
 */
export async function registrarSesionComboPasada(
  comboPurchaseId: string,
  sessionNo: number,
  startsAtIso: string
): Promise<{ ok: boolean; error?: string }> {
  await requireStaff()
  const admin = adminClient()

  const startsAt = new Date(startsAtIso)
  if (isNaN(startsAt.getTime())) return { ok: false, error: "La fecha no es válida." }
  // Al revés que agendar: acá EXIGIMOS que ya haya pasado. Una sesión futura
  // se agenda con "+ Agendar", que sí chequea disponibilidad.
  if (startsAt.getTime() >= Date.now())
    return { ok: false, error: "Esto es para sesiones que YA se hicieron: elegí una fecha pasada." }
  // Piso contra un error de tipeo (un año mal escrito): sin esto la sesión
  // quedaría registrada en una fecha absurda. Mismo criterio que los packs.
  if (startsAt.getTime() < Date.now() - 365 * 24 * 3600 * 1000)
    return { ok: false, error: "Esa fecha es de hace más de un año: revisá que esté bien escrita." }

  const { data: purchase } = await admin
    .from("combo_purchases")
    .select("id, client_id, combo_name, combo_purchase_services(service_id, service_name, sessions, session_no, order_index, zones)")
    .eq("id", comboPurchaseId)
    .maybeSingle()
  if (!purchase) return { ok: false, error: "No encontramos ese combo." }

  // Las patas de la sesión N y su duración: idéntico a `scheduleComboPlanSession`
  // (snapshot congelado por-zona, o la duración del servicio cuando es fijo).
  type CPS = {
    service_id: string | null
    service_name: string
    session_no: number | null
    order_index: number
    zones: { name: string; duration_min: number; price_cents: number }[] | null
  }
  const legsRows = ((purchase.combo_purchase_services ?? []) as unknown as CPS[])
    .filter((r) => r.session_no === sessionNo)
    .sort((a, b) => a.order_index - b.order_index)
  if (!legsRows.length) return { ok: false, error: "Esa sesión no es parte del plan del combo." }

  const svcIds = legsRows.map((r) => r.service_id).filter((id): id is string => !!id)
  if (svcIds.length !== legsRows.length)
    return { ok: false, error: "Un tratamiento de esa sesión ya no existe en el sistema. Registrala como un turno común." }
  const { data: svcRows } = await admin.from("services").select("id, duration_min, pricing_mode").in("id", svcIds)
  const svcById = new Map(
    ((svcRows ?? []) as { id: string; duration_min: number; pricing_mode: string }[]).map((s) => [s.id, s])
  )
  const legs: { serviceId: string; serviceName: string; durationMin: number; zones: CPS["zones"] }[] = []
  for (const r of legsRows) {
    let d: number
    if (r.zones && r.zones.length) {
      d = r.zones.reduce((a, z) => a + (z.duration_min ?? 0), 0)
    } else {
      const svc = svcById.get(r.service_id!)
      if (!svc) return { ok: false, error: `"${r.service_name}" ya no existe en el sistema. Registrala como un turno común.` }
      if (svc.pricing_mode === "per_zone")
        return { ok: false, error: `"${r.service_name}" es por zona y no tiene zonas cargadas en el combo: registrala como un turno común.` }
      d = svc.duration_min ?? 0
    }
    if (d <= 0) return { ok: false, error: `No pudimos calcular la duración de "${r.service_name}".` }
    legs.push({ serviceId: r.service_id!, serviceName: r.service_name, durationMin: d, zones: r.zones ?? null })
  }
  const totalMin = legs.reduce((a, l) => a + l.durationMin, 0)

  // Las sesiones vivas ya agendadas/registradas de este combo.
  const { data: existing } = await admin
    .from("appointments")
    .select("id, starts_at, duration_min, status, combo_session_no")
    .eq("combo_purchase_id", comboPurchaseId)
  type ExRow = { id: string; starts_at: string; duration_min: number; status: string; combo_session_no: number | null }
  const aliveAll = ((existing ?? []) as ExRow[]).filter((a) => isAliveStatus(a.status))

  if (aliveAll.some((a) => a.combo_session_no === sessionNo))
    return { ok: false, error: `La sesión ${sessionNo} ya está agendada.` }

  const newStartMs = startsAt.getTime()
  const newEndMs = newStartMs + totalMin * 60_000
  const conflict = aliveAll.find((a) => {
    const s = new Date(a.starts_at).getTime()
    return newStartMs < s + a.duration_min * 60_000 && newEndMs > s
  })
  if (conflict) {
    const when = new Date(conflict.starts_at).toLocaleString("es-AR", { timeZone: "America/Argentina/Buenos_Aires", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })
    return { ok: false, error: `Se superpone con otra sesión de este combo (${when}hs).` }
  }

  const { data: room } = await admin.from("rooms").select("id").eq("active", true).limit(1).maybeSingle()

  // SIEMPRE $0: el combo ya está pagado (Factura C al vender). Sin profesional:
  // ya pasó, no hay agenda que resolver — igual que la sesión pasada de un pack.
  const { data: appt, error: apptErr } = await admin
    .from("appointments")
    .insert({
      client_id: purchase.client_id,
      staff_id: null,
      room_id: room?.id ?? null,
      starts_at: startsAt.toISOString(),
      ends_at: new Date(newEndMs).toISOString(),
      duration_min: totalMin,
      total_cents: 0,
      deposit_cents: 0,
      deposit_paid: true,
      status: "pending",
      source: "admin",
      combo_purchase_id: comboPurchaseId,
      combo_session_no: sessionNo,
      notes_internal: `Combo ${purchase.combo_name}: Sesión ${sessionNo} · ya realizada, registrada a mano`,
    })
    .select("id")
    .single()
  if (apptErr || !appt) return { ok: false, error: `No pudimos registrarla: ${apptErr?.message}` }

  let cursorMs = newStartMs
  const { error: linkErr } = await admin.from("appointment_services").insert(
    legs.map((l) => {
      const row = {
        appointment_id: appt.id,
        service_id: l.serviceId,
        duration_min: l.durationMin,
        price_cents: 0,
        zones: l.zones,
        staff_id: null,
        starts_at: new Date(cursorMs).toISOString(),
      }
      cursorMs += l.durationMin * 60_000
      return row
    })
  )
  if (linkErr) {
    await admin.from("appointments").delete().eq("id", appt.id)
    return { ok: false, error: `Servicios de la sesión: ${linkErr.message}` }
  }

  // Completarla por el camino de siempre (suma los puntos una sola vez). Si
  // fallara, la sesión queda creada como pendiente y se completa desde la agenda.
  const done = await updateAppointmentStatus(appt.id, "completed")
  if (!done.ok) {
    revalidatePath(`/admin/clientas/${purchase.client_id}`)
    revalidatePath("/admin/turnos")
    return {
      ok: false,
      error: `Se registró la sesión pero quedó pendiente (${done.error ?? "error"}). Completala desde la agenda, con el filtro "Pasados".`,
    }
  }

  revalidatePath(`/admin/clientas/${purchase.client_id}`)
  revalidatePath("/admin/turnos")
  return { ok: true }
}

/**
 * Registra UNA sesión de UN servicio de un programa LEGACY (compra sin plan)
 * QUE YA SE HIZO (fecha pasada). El gemelo sin-plan de
 * `registrarSesionComboPasada`, igual que `scheduleProgramaSession` lo es de
 * `scheduleComboPlanSession`: mismas reglas (fecha pasada obligatoria, sin
 * disponibilidad ni profesional ni mail, tope de sesiones por servicio, sin
 * pisarse con otra sesión viva del combo) y también queda COMPLETADA vía
 * `updateAppointmentStatus`.
 */
export async function registrarSesionProgramaPasada(
  comboPurchaseId: string,
  serviceId: string,
  startsAtIso: string
): Promise<{ ok: boolean; error?: string }> {
  await requireStaff()
  const admin = adminClient()

  if (!serviceId) return { ok: false, error: "Ese servicio ya no existe en el sistema. Registralo como un turno común." }

  const startsAt = new Date(startsAtIso)
  if (isNaN(startsAt.getTime())) return { ok: false, error: "La fecha no es válida." }
  if (startsAt.getTime() >= Date.now())
    return { ok: false, error: "Esto es para sesiones que YA se hicieron: elegí una fecha pasada." }
  if (startsAt.getTime() < Date.now() - 365 * 24 * 3600 * 1000)
    return { ok: false, error: "Esa fecha es de hace más de un año: revisá que esté bien escrita." }

  const { data: purchase } = await admin
    .from("combo_purchases")
    .select("id, client_id, combo_name, combo_purchase_services(service_id, service_name, sessions, zones)")
    .eq("id", comboPurchaseId)
    .maybeSingle()
  if (!purchase) return { ok: false, error: "No encontramos ese combo." }
  type CPS = { service_id: string; service_name: string; sessions: number; zones: ZoneSnapshot[] | null }
  const cps = (purchase.combo_purchase_services ?? []) as unknown as CPS[]
  const target = cps.find((s) => s.service_id === serviceId)
  if (!target) return { ok: false, error: "Ese servicio no es parte del combo." }

  // Duración: del snapshot de zonas congelado (por-zona) o del servicio (fijo).
  let durationMin: number
  if (target.zones && target.zones.length) {
    durationMin = target.zones.reduce((a, z) => a + (z.duration_min ?? 0), 0)
  } else {
    const { data: svc } = await admin.from("services").select("duration_min, pricing_mode").eq("id", serviceId).maybeSingle()
    if (svc?.pricing_mode === "per_zone")
      return { ok: false, error: `"${target.service_name}" es por zona y no tiene zonas cargadas en el combo: registralo como un turno común.` }
    durationMin = (svc?.duration_min as number | null) ?? 0
  }
  if (durationMin <= 0) return { ok: false, error: "No pudimos calcular la duración de la sesión." }

  const { data: existing } = await admin
    .from("appointments")
    .select("id, starts_at, duration_min, status, appointment_services(service_id)")
    .eq("combo_purchase_id", comboPurchaseId)
  type ExRow = { id: string; starts_at: string; duration_min: number; status: string; appointment_services: { service_id: string }[] }
  const aliveAll = ((existing ?? []) as unknown as ExRow[]).filter((a) => isAliveStatus(a.status))

  const usedForService = aliveAll.filter((a) => a.appointment_services?.some((l) => l.service_id === serviceId)).length
  if (usedForService >= target.sessions)
    return { ok: false, error: `Ya agendaste las ${target.sessions} sesión(es) de "${target.service_name}" de este combo.` }

  const newStartMs = startsAt.getTime()
  const newEndMs = newStartMs + durationMin * 60_000
  const conflict = aliveAll.find((a) => {
    const s = new Date(a.starts_at).getTime()
    return newStartMs < s + a.duration_min * 60_000 && newEndMs > s
  })
  if (conflict) {
    const when = new Date(conflict.starts_at).toLocaleString("es-AR", { timeZone: "America/Argentina/Buenos_Aires", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })
    return { ok: false, error: `Se superpone con otra sesión de este combo (${when}hs).` }
  }

  const { data: room } = await admin.from("rooms").select("id").eq("active", true).limit(1).maybeSingle()
  const endsAt = new Date(startsAt.getTime() + durationMin * 60_000)

  // SIEMPRE $0 y sin profesional, igual que `registrarSesionComboPasada`.
  const { data: appt, error: apptErr } = await admin
    .from("appointments")
    .insert({
      client_id: purchase.client_id,
      staff_id: null,
      room_id: room?.id ?? null,
      starts_at: startsAt.toISOString(),
      ends_at: endsAt.toISOString(),
      duration_min: durationMin,
      total_cents: 0,
      deposit_cents: 0,
      deposit_paid: true,
      status: "pending",
      source: "admin",
      combo_purchase_id: comboPurchaseId,
      notes_internal: `Combo ${purchase.combo_name}: ${target.service_name} · ya realizada, registrada a mano`,
    })
    .select("id")
    .single()
  if (apptErr || !appt) return { ok: false, error: `No pudimos registrarla: ${apptErr?.message}` }

  const { error: linkErr } = await admin.from("appointment_services").insert({
    appointment_id: appt.id,
    service_id: serviceId,
    duration_min: durationMin,
    price_cents: 0,
    zones: target.zones ?? null,
    staff_id: null,
    starts_at: startsAt.toISOString(),
  })
  if (linkErr) {
    await admin.from("appointments").delete().eq("id", appt.id)
    return { ok: false, error: `Servicio de la sesión: ${linkErr.message}` }
  }

  const done = await updateAppointmentStatus(appt.id, "completed")
  if (!done.ok) {
    revalidatePath(`/admin/clientas/${purchase.client_id}`)
    revalidatePath("/admin/turnos")
    return {
      ok: false,
      error: `Se registró la sesión pero quedó pendiente (${done.error ?? "error"}). Completala desde la agenda, con el filtro "Pasados".`,
    }
  }

  revalidatePath(`/admin/clientas/${purchase.client_id}`)
  revalidatePath("/admin/turnos")
  return { ok: true }
}

/**
 * Registra una sesión de pack QUE YA SE HIZO (fecha pasada).
 *
 * Para packs vendidos fuera del sistema o cargados tarde: la sesión ocurrió,
 * y si no queda registrada el pack miente (dice que le quedan sesiones por
 * agendar que en realidad ya usó).
 *
 * A diferencia de `schedulePackSession` NO chequea horario de atención ni
 * disponibilidad: no hay nada que reservar, sólo se está dejando constancia de
 * algo que pasó. Tampoco exige el intervalo entre sesiones (el espaciado real
 * es un hecho, no una elección) ni le manda ningún mail a la clienta.
 *
 * SÍ conserva: que el pack no tenga más sesiones que las compradas, y que no
 * se pise con otra sesión viva del mismo pack (eso sería un error de carga).
 *
 * Queda COMPLETADA, y el descuento del pack (y los puntos) se hacen pasando
 * por `updateAppointmentStatus`, el mismo camino de siempre — así el contador
 * de sesiones usadas no depende de una segunda copia de esa lógica.
 */
export async function registrarSesionPasada(
  packPurchaseId: string,
  startsAtIso: string
): Promise<{ ok: boolean; error?: string }> {
  await requireStaff()
  const admin = adminClient()

  const { data: pp } = await admin
    .from("pack_purchases")
    .select("id, client_id, pack_id, service_id, sessions_total")
    .eq("id", packPurchaseId)
    .maybeSingle()
  if (!pp) return { ok: false, error: "No encontramos ese pack." }

  const { data: pack } = await admin
    .from("packs")
    .select("service:services(duration_min, pricing_mode)")
    .eq("id", pp.pack_id)
    .maybeSingle()
  const svc = pack?.service as unknown as { duration_min: number; pricing_mode: "fixed" | "per_zone" } | null

  const { data: allExisting } = await admin
    .from("appointments")
    .select("id, starts_at, duration_min, status, appointment_services(zones)")
    .eq("pack_purchase_id", packPurchaseId)
    .order("starts_at", { ascending: true })
  type ExistingRow = {
    id: string
    starts_at: string
    duration_min: number
    status: string
    appointment_services: { zones: ZoneSnapshot[] | null }[]
  }
  const allRows = (allExisting ?? []) as unknown as ExistingRow[]
  // "No canceladas" — a propósito NO es `isAliveStatus`, que además excluye
  // no_show: una sesión a la que la clienta no vino igual consumió su lugar.
  // Mismo criterio que `schedulePackSession`.
  const noCanceladas = allRows.filter((r) => r.status !== "cancelled")
  if (noCanceladas.length >= pp.sessions_total)
    return { ok: false, error: "Este pack ya tiene todas sus sesiones registradas." }

  const startsAt = new Date(startsAtIso)
  if (isNaN(startsAt.getTime())) return { ok: false, error: "Fecha inválida." }
  // Al revés que agendar: acá EXIGIMOS que ya haya pasado. Una sesión futura
  // se agenda con "Elegir fecha", que sí chequea disponibilidad.
  if (startsAt.getTime() >= Date.now())
    return { ok: false, error: "Esto es para sesiones que YA se hicieron: elegí una fecha pasada." }
  // Piso contra un error de tipeo (un año mal escrito): sin esto la sesión
  // quedaría registrada en una fecha absurda y el pack igual se descontaría.
  if (startsAt.getTime() < Date.now() - 365 * 24 * 3600 * 1000)
    return { ok: false, error: "Esa fecha es de hace más de un año: revisá que esté bien escrita." }

  // Duración: la de otra sesión de este pack o, si no hay ninguna, la del
  // servicio cuando es 'fixed'. Un servicio por zona sin ninguna sesión de
  // referencia no tiene duración deducible (mismo límite que agendar).
  const reference = allRows[0]
  const pricingMode = svc?.pricing_mode ?? "fixed"
  let durationMin: number
  if (reference) durationMin = reference.duration_min
  else if (pricingMode === "fixed") durationMin = svc?.duration_min ?? 0
  else
    // OJO con lo que se sugiere acá: "Nueva reserva" NO agrega una sesión a un
    // pack ya vendido — al elegir un pack ahí se crea una compra NUEVA, o sea
    // se le cobraría el pack dos veces.
    return {
      ok: false,
      error:
        "Este pack es de un servicio por zona y sus zonas nunca quedaron registradas (se vendió sin crear ninguna sesión), así que no sabemos cuánto dura. Agendá una sesión como turno común y, al completarla en la agenda, elegí este pack para descontarla: eso registra las zonas. Después vas a poder registrar ésta.",
    }
  if (durationMin <= 0) return { ok: false, error: "No pudimos calcular la duración de la sesión." }

  const newStartMs = startsAt.getTime()
  const newEndMs = newStartMs + durationMin * 60_000
  const conflict = allRows
    .filter((r) => isAliveStatus(r.status))
    .find((r) => {
      const rStart = new Date(r.starts_at).getTime()
      return newStartMs < rStart + r.duration_min * 60_000 && newEndMs > rStart
    })
  if (conflict) {
    const when = new Date(conflict.starts_at).toLocaleString("es-AR", {
      timeZone: "America/Argentina/Buenos_Aires",
      day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit",
    })
    return { ok: false, error: `Se superpone con otra sesión de este pack (${when}hs).` }
  }

  const zonesSnapshot = reference?.appointment_services?.[0]?.zones ?? null
  const { data: room } = await admin.from("rooms").select("id").eq("active", true).limit(1).maybeSingle()

  // Igual que agendar: la sesión vale $0 (el pack ya está pagado) y nunca es
  // la portadora del precio — si lo fuera, generaría una segunda Factura C.
  const { data: appt, error: apptErr } = await admin
    .from("appointments")
    .insert({
      client_id: pp.client_id,
      staff_id: null,
      room_id: room?.id ?? null,
      starts_at: startsAt.toISOString(),
      ends_at: new Date(newEndMs).toISOString(),
      duration_min: durationMin,
      total_cents: 0,
      deposit_cents: 0,
      deposit_paid: true,
      status: "pending",
      source: "admin",
      pack_purchase_id: packPurchaseId,
      notes_internal: "Pack: sesión ya realizada, registrada a mano",
    })
    .select("id")
    .single()
  if (apptErr || !appt) return { ok: false, error: `No pudimos registrarla: ${apptErr?.message}` }

  const { error: linkErr } = await admin.from("appointment_services").insert({
    appointment_id: appt.id,
    service_id: pp.service_id,
    duration_min: durationMin,
    price_cents: 0,
    zones: zonesSnapshot,
    staff_id: null,
    starts_at: startsAt.toISOString(),
  })
  if (linkErr) {
    await admin.from("appointments").delete().eq("id", appt.id)
    return { ok: false, error: `Servicio de la sesión: ${linkErr.message}` }
  }

  // Completarla por el camino de siempre: descuenta la sesión del pack y suma
  // los puntos, sin duplicar esa lógica acá. Si fallara, la sesión queda
  // creada como pendiente y se puede completar a mano desde la agenda.
  const done = await updateAppointmentStatus(appt.id, "completed")
  if (!done.ok) {
    // La sesión SÍ quedó creada (pendiente): hay que refrescar la ficha para
    // que se vea, o el salón no encuentra lo que tiene que arreglar.
    revalidatePath(`/admin/clientas/${pp.client_id}`)
    revalidatePath("/admin/turnos")
    return {
      ok: false,
      error: `Se registró la sesión pero quedó pendiente (${done.error ?? "error"}). Completala desde la agenda, con el filtro "Pasados", para que descuente del pack.`,
    }
  }

  revalidatePath(`/admin/clientas/${pp.client_id}`)
  revalidatePath("/admin/turnos")
  return { ok: true }
}

/**
 * Confirma de una vez TODAS las sesiones pendientes de un pack (se usa después
 * de verificar que la seña está pagada). No toca canceladas ni completadas.
 */
export async function confirmPackSessions(
  packPurchaseId: string
): Promise<{ ok: boolean; error?: string; confirmed?: number }> {
  await requireStaff()
  const admin = adminClient()

  const { data: pending } = await admin
    .from("appointments")
    .select("id, client_id, booking_group_id")
    .eq("pack_purchase_id", packPurchaseId)
    .eq("status", "pending")
  const rows = (pending ?? []) as {
    id: string
    client_id: string
    booking_group_id: string | null
  }[]
  if (!rows.length) return { ok: true, confirmed: 0 }

  const { error } = await admin
    .from("appointments")
    .update({ status: "confirmed" })
    .in("id", rows.map((r) => r.id))
  if (error) return { ok: false, error: error.message }

  // Con las sesiones ya confirmadas, avisar a la clienta si su compra quedó
  // completa. Las sesiones de un mismo pack comparten booking_group_id
  // (normalmente uno solo), pero se dedupe por las dudas para no llamar de
  // más. Fire-and-forget: sendGroupConfirmationEmail ya decide si corresponde
  // mandar (sin pendientes + anti-duplicado) y un mail que falla no puede
  // deshacer la confirmación que ya está escrita.
  const groupIds = [...new Set(rows.map((r) => r.booking_group_id).filter(Boolean))] as string[]
  for (const gid of groupIds) {
    try {
      await sendGroupConfirmationEmail(admin, gid)
    } catch {
      // best-effort: la confirmación vale igual sin mail
    }
  }

  revalidatePath(`/admin/clientas/${rows[0].client_id}`)
  revalidatePath("/admin/turnos")
  revalidatePath("/admin")
  return { ok: true, confirmed: rows.length }
}

/**
 * Confirma de una vez TODOS los turnos pendientes de una COMPRA (los que
 * comparten `booking_group_id`) — el botón "Confirmar compra" de la agenda.
 * Así la seña se verifica UNA vez y no hace falta ir confirmando turno por
 * turno para que a la clienta le llegue su mail.
 */
export async function confirmPurchase(
  bookingGroupId: string
): Promise<{ ok: boolean; error?: string; confirmed?: number }> {
  await requireStaff()
  const admin = adminClient()

  const { data: pending, error: selErr } = await admin
    .from("appointments")
    .select("id")
    .eq("booking_group_id", bookingGroupId)
    .eq("status", "pending")
  if (selErr) return { ok: false, error: selErr.message }
  const ids = ((pending ?? []) as { id: string }[]).map((r) => r.id)

  if (ids.length) {
    // pending → confirmed nunca pisa la guarda de reactivación de packs:
    // esa aplica sólo al SALIR de cancelled/no_show (ver updateAppointmentStatus),
    // y acá sólo se tocan pendientes. El `.eq("status","pending")` re-chequea
    // en el UPDATE mismo: si la clienta canceló uno de estos turnos entre el
    // select de arriba y este write, no se lo resucita a "confirmed".
    const { error } = await admin
      .from("appointments")
      .update({ status: "confirmed" })
      .in("id", ids)
      .eq("status", "pending")
    if (error) return { ok: false, error: error.message }
  }

  // SIEMPRE se avisa (aun con 0 pendientes): el chequeo "no queda nada
  // pendiente" y el anti-duplicado viven en sendGroupConfirmationEmail, no
  // acá. Llamar con 0 pendientes cubre el caso "el último se confirmó turno
  // por turno pero el mail falló y quedó sin reclamar" — este botón lo
  // reintenta. Fire-and-forget: la confirmación YA está escrita en la base
  // y un mail que falla no puede deshacerla ni romper esta acción.
  try {
    await sendGroupConfirmationEmail(admin, bookingGroupId)
  } catch {
    // best-effort: la confirmación vale igual sin mail
  }

  revalidatePath("/admin/turnos")
  revalidatePath("/admin")
  return { ok: true, confirmed: ids.length }
}

// ─── Reasignar profesional (por servicio) ─────────────────────────────────────

/**
 * Cambia la profesional de UN servicio de un turno. Se niega si la profesional
 * nueva ya está ocupada en esa ventana (sus turnos, sus horas bloqueadas),
 * excluyendo este mismo turno — o sea, el botón NUNCA puede pisar un turno.
 *
 * NO exige `staff_services` (el admin es el escape del salón), pero la pantalla
 * marca cuáles sí lo hacen.
 */
export async function reasignarProfesional(
  appointmentId: string,
  serviceId: string,
  staffId: string
): Promise<{ ok: boolean; error?: string }> {
  await requireStaff()
  const admin = adminClient()

  // La profesional nueva tiene que estar activa y ser profesional.
  const { data: staff } = await admin
    .from("staff")
    .select("full_name, active, is_professional")
    .eq("id", staffId)
    .maybeSingle()
  if (!staff || !staff.active || !staff.is_professional)
    return { ok: false, error: "Esa profesional no está activa." }

  // La pata (servicio) que se está cambiando, para saber su ventana.
  const { data: leg } = await admin
    .from("appointment_services")
    .select("starts_at, duration_min, appointment:appointments(starts_at, duration_min)")
    .eq("appointment_id", appointmentId)
    .eq("service_id", serviceId)
    .maybeSingle()
  if (!leg) return { ok: false, error: "No encontramos ese servicio en el turno." }

  // La ventana de la pata (si la pata no tiene starts_at propio, la del turno).
  const legStartIso = (leg.starts_at as string | null)
    ?? (leg.appointment as unknown as { starts_at: string }).starts_at
  const legDuration = (leg.duration_min as number | null)
    ?? (leg.appointment as unknown as { duration_min: number }).duration_min
  const { dateStr, timeStr } = arPartsFromUtc(new Date(legStartIso))

  // ¿Trabaja a esa hora? ¿Está libre? Se reusa el buscador con esa profesional
  // como hint explícito, saltando la puerta `staff_services` (escape del admin)
  // y EXCLUYENDO este turno (no puede bloquearse a sí mismo).
  const free = await fetchDayAvailability(dateStr, legDuration, staffId, [timeStr], {
    serviceId,
    excludeAppointmentId: appointmentId,
    skipStaffServiceCheck: true,
  })
  if (!free.includes(timeStr))
    return { ok: false, error: `${staff.full_name} ya tiene un turno a esa hora (o no atiende).` }

  // Cambiar la pata.
  const { error: legErr } = await admin
    .from("appointment_services")
    .update({ staff_id: staffId })
    .eq("appointment_id", appointmentId)
    .eq("service_id", serviceId)
  if (legErr) return { ok: false, error: legErr.message }

  // `appointments.staff_id` = la profesional de la PRIMERA pata en el tiempo
  // (la convención de `createBooking`/`mainStaffId`). Se recalcula.
  const { data: legs } = await admin
    .from("appointment_services")
    .select("staff_id, starts_at")
    .eq("appointment_id", appointmentId)
  const firstLeg = (legs ?? [])
    .filter((l) => l.staff_id)
    .sort((a, b) => new Date(a.starts_at as string).getTime() - new Date(b.starts_at as string).getTime())[0]
  // Si esta escritura falla, la pata (que es la fuente autoritativa por
  // servicio) ya quedó bien, pero la cabecera denormalizada quedaría vieja.
  // Se avisa para no dejar una inconsistencia silenciosa.
  const { error: headErr } = await admin
    .from("appointments")
    .update({ staff_id: firstLeg?.staff_id ?? staffId })
    .eq("id", appointmentId)
  if (headErr)
    return { ok: false, error: "Se cambió el servicio pero no pudimos actualizar el turno. Refrescá para ver el estado." }

  revalidatePath("/admin")
  revalidatePath("/admin/turnos")
  revalidatePath("/admin/clientas")
  return { ok: true }
}
