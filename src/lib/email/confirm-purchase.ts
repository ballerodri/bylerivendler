import "server-only"
import { Resend } from "resend"
import type { SupabaseClient } from "@supabase/supabase-js"
import { ADDRESS_FULL, MAPS_LINK } from "@/lib/location"
import { buildItinerary } from "@/lib/servicios/purchase-itinerary"
import { textoDescuentoClienta } from "@/lib/servicios/descuento-turno"
import { pesosTexto } from "@/lib/servicios/descuentos"
import {
  FROM,
  SITE,
  shell,
  fmtDateAR,
  escape,
  ctaButtons,
  calChip,
  gcalLink,
  sendStaffConfirmationAlert,
} from "./booking-emails"

const resend = process.env.RESEND_API_KEY
  ? new Resend(process.env.RESEND_API_KEY)
  : null

/** Sólo el día ("viernes, 17 de julio"), en hora argentina — la hora de cada
 *  fila la pone el itinerario. */
function fmtDayAR(d: Date): string {
  return d.toLocaleString("es-AR", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "America/Argentina/Buenos_Aires",
  })
}

type GroupApptRow = {
  id: string
  starts_at: string
  status: string
  duration_min: number | null
  /** Lo que vale el turno de verdad (ya con descuento, si tiene). */
  total_cents: number
  /** Lo que valía a precio de lista. null = este turno no tiene descuento. */
  list_cents: number | null
  discount_pct: number | null
  pack_purchase_id: string | null
  combo_purchase_id: string | null
  combo_session_no: number | null
  client_id: string
  appointment_services: {
    starts_at: string | null
    duration_min: number | null
    service: { name: string } | null
    staff: { id: string; full_name: string; email: string | null; active: boolean } | null
  }[]
}

/**
 * Mail ÚNICO a la clienta cuando queda confirmado el ÚLTIMO turno pendiente de
 * su compra (todos los turnos que comparten `booking_group_id`). Lee todo de
 * la base, así los distintos caminos que confirman (admin turno por turno,
 * sesiones de pack en lote, canje con puntos) mandan exactamente lo mismo.
 *
 * Anti-duplicado por RECLAMO: marca `confirmation_email_sent_at` ANTES de
 * mandar; el primero que reclama manda, cualquier llamado repetido/concurrente
 * ve 0 filas y se va. Si el envío falla después de reclamar, se des-reclama
 * (best-effort) para que un re-toque del estado pueda reintentar.
 *
 * Best-effort integral: nunca lanza; un mail que falla no rompe la
 * confirmación del turno.
 */
export async function sendGroupConfirmationEmail(
  admin: SupabaseClient,
  bookingGroupId: string,
  // `skipStaffAlerts`: no manda los avisos a las profesionales, sólo el mail a
  // la clienta. Lo usa el turno suelto cargado por el salón, donde a la
  // profesional YA se le avisa por `notifyNewBooking` — sin esto le llegaría
  // duplicado. En la web / los packs va en false y se avisa a todas como siempre.
  opts?: { skipStaffAlerts?: boolean }
): Promise<void> {
  // Sin Resend configurado no reclamamos nada: un deploy sin la key no debe
  // "quemar" el anti-duplicado del grupo para siempre.
  if (!resend) return

  // 1) Los turnos del grupo (la compra entera, con sus patas).
  const { data } = await admin
    .from("appointments")
    .select(
      `id, starts_at, status, duration_min, total_cents, list_cents, discount_pct,
       pack_purchase_id, combo_purchase_id, combo_session_no, client_id,
       appointment_services(starts_at, duration_min, service:services(name), staff:staff(id, full_name, email, active))`
    )
    .eq("booking_group_id", bookingGroupId)
  const appts = (data ?? []) as unknown as GroupApptRow[]
  if (!appts.length) return

  // 2) Con alguno todavía pendiente no es el último: el mail sale recién
  //    cuando el salón confirma el último turno de la compra.
  if (appts.some((a) => a.status === "pending")) return

  // 3) RECLAMO anti-duplicado.
  const { data: claimed } = await admin
    .from("appointments")
    .update({ confirmation_email_sent_at: new Date().toISOString() })
    .eq("booking_group_id", bookingGroupId)
    .is("confirmation_email_sent_at", null)
    .select("id")
  if (!claimed?.length) return

  // Suelta el reclamo (sólo las filas que ESTE llamado reclamó) para que un
  // re-toque del estado pueda reintentar el envío. Best-effort: si tampoco se
  // puede soltar, el grupo queda como "mandado" y no se duplica nada.
  const unclaim = async () => {
    try {
      await admin
        .from("appointments")
        .update({ confirmation_email_sent_at: null })
        .in(
          "id",
          (claimed as { id: string }[]).map((c) => c.id)
        )
    } catch {
      // best-effort
    }
  }

  try {
    // 4) La clienta: sin email no hay a quién mandarle.
    const { data: clientRow } = await admin
      .from("clients")
      .select("email, first_name, last_name, phone")
      .eq("id", appts[0].client_id)
      .single()
    const client = clientRow as { email: string | null; first_name: string | null; last_name: string | null; phone: string | null } | null
    // `@noemail.local` es el placeholder de las clientas cargadas A MANO por el
    // salón, que no dejaron un mail real (`admin_created_…@noemail.local`):
    // cuenta como "sin email", mismo camino que el email vacío. Mandar ahí sólo
    // genera un rebote.
    const clientEmail = (client?.email ?? "").trim()
    if (!clientEmail || clientEmail.toLowerCase().endsWith("@noemail.local")) {
      await unclaim()
      return
    }

    // 5) Datos del pack (si la compra incluía uno): el nombre para etiquetar
    //    las sesiones y cuántas quedan por agendar.
    const packId = appts.find((a) => a.pack_purchase_id)?.pack_purchase_id ?? null
    let packName = ""
    let packRemaining = 0
    if (packId) {
      const { data: packRow } = await admin
        .from("pack_purchases")
        .select("pack_name, sessions_total")
        .eq("id", packId)
        .single()
      const pack = packRow as { pack_name: string; sessions_total: number } | null
      const sessions = appts.filter((a) => a.pack_purchase_id === packId).length
      packName = pack?.pack_name ?? "Pack"
      packRemaining = Math.max(0, (pack?.sessions_total ?? sessions) - sessions)
    }

    // 5.b) Datos del COMBO, si la compra incluía uno: el nombre para etiquetar
    //     la sesión y cuántas VISITAS quedan por agendar. Con plan (session_no
    //     congelado): total = sesiones del plan (máx session_no), agendadas por
    //     sesión del plan; legacy: Σ cantidades por tratamiento.
    const comboId = appts.find((a) => a.combo_purchase_id)?.combo_purchase_id ?? null
    let comboName = ""
    let comboRemaining = 0
    if (comboId) {
      const { data: comboRow } = await admin
        .from("combo_purchases")
        .select("combo_name, combo_purchase_services(sessions, session_no)")
        .eq("id", comboId)
        .single()
      const combo = comboRow as { combo_name: string; combo_purchase_services: { sessions: number; session_no: number | null }[] } | null
      const comboRows = combo?.combo_purchase_services ?? []
      const comboIsPlan = comboRows.some((s) => s.session_no !== null)
      const comboTotal = comboIsPlan
        ? Math.max(0, ...comboRows.map((s) => s.session_no ?? 0))
        : comboRows.reduce((acc, s) => acc + (s.sessions ?? 0), 0)
      const scheduled = comboIsPlan
        ? new Set(appts.filter((a) => a.combo_purchase_id === comboId && a.combo_session_no !== null).map((a) => a.combo_session_no)).size
        : appts.filter((a) => a.combo_purchase_id === comboId).length
      comboName = combo?.combo_name ?? "Combo"
      comboRemaining = Math.max(0, comboTotal - scheduled)
    }

    // 6) El mail muestra SOLO los turnos vivos: uno cancelado/no_show no
    //    viaja. Si no quedó ninguno vivo no hay nada que mandar; soltamos el
    //    reclamo por si más adelante reactivan y re-confirman alguno.
    const live = appts
      .filter((a) => a.status !== "cancelled" && a.status !== "no_show")
      .sort((a, b) => new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime())
    if (!live.length) {
      await unclaim()
      return
    }

    // El ITINERARIO UNIFICADO de la compra (módulo puro compartido con la
    // pantalla de éxito y el portal): todas las filas cronológicas juntas,
    // SIN separar el pack de los tratamientos — la usuaria no quiere esa
    // división. Encabezado de día una sola vez (o uno por día en "separados").
    // SIN plata, con UNA excepción: un turno con descuento suma su renglón de
    // ahorro (14-dic). La compra ya está saldada/señada, así que acá no se
    // cobra nada; ese renglón está para que la clienta vea el regalo.
    const rows = buildItinerary(
      live.map((a) => ({
        id: a.id,
        startsAt: a.starts_at,
        durationMin: a.duration_min,
        packPurchaseId: a.pack_purchase_id,
        comboPurchaseId: a.combo_purchase_id,
        legs: (a.appointment_services ?? []).map((l) => ({
          startsAt: l.starts_at,
          durationMin: l.duration_min,
          serviceName: l.service?.name ?? null,
          staffName: l.staff?.full_name ?? null,
        })),
      })),
      packName || null,
      comboName || null
    )

    // Con UN solo turno vivo en total, chip de Google Calendar (con varios no:
    // un solo botón no puede agregar varios eventos). La duración del evento
    // es la ventana real del turno: desde el inicio hasta el fin de la última
    // pata (la grilla puede dejar huecos en el medio).
    let chipHtml = ""
    if (live.length === 1) {
      const only = live[0]
      const startsAt = new Date(only.starts_at)
      let endMs = startsAt.getTime()
      for (const l of only.appointment_services ?? []) {
        const legStart = l.starts_at ? new Date(l.starts_at).getTime() : startsAt.getTime()
        endMs = Math.max(endMs, legStart + (l.duration_min ?? 0) * 60_000)
      }
      const durationMin =
        endMs > startsAt.getTime() ? Math.round((endMs - startsAt.getTime()) / 60_000) : 60
      chipHtml = calChip(
        gcalLink({ servicesNames: rows.map((r) => r.label), startsAt, durationMin })
      )
    }

    // El renglón del descuento, por TURNO y no por fila: un turno "juntos"
    // produce una fila por pata, y repetir "Precio de lista…" debajo de cada
    // una sería gritarle el descuento tres veces a la misma persona.
    const porAppt = new Map(live.map((a) => [a.id, a]))
    const descuentoYaDicho = new Set<string>()

    let lastDate = ""
    const turnoBlocks = rows
      .map((r) => {
        // Encabezado de día: una vez por día (la primera vez que aparece).
        const header =
          r.dateStr !== lastDate
            ? `<p style="font-family:Georgia,serif;font-size:18px;font-weight:500;margin:${lastDate ? "16px" : "0"} 0 6px;">${fmtDayAR(new Date(r.ms))}</p>`
            : ""
        lastDate = r.dateStr
        const min = r.durationMin ? ` · ${r.durationMin} min` : ""
        const prof = r.staffName ? ` · ${escape(r.staffName)}` : ""

        // Sólo si el turno tiene descuento: el mail sigue sin hablar de plata
        // para todas las demás. El MOTIVO no sale nunca — es del salón.
        const a = porAppt.get(r.apptId)
        const descuento =
          a && !descuentoYaDicho.has(r.apptId)
            ? textoDescuentoClienta(
                { totalCents: a.total_cents, listCents: a.list_cents, discountPct: a.discount_pct },
                pesosTexto
              )
            : null
        if (descuento) descuentoYaDicho.add(r.apptId)
        const descuentoHtml = descuento
          ? `<p style="font-size:13px;color:#b68a5f;margin:0 0 4px;">${escape(descuento)}</p>`
          : ""

        return `${header}<p style="font-family:Georgia,serif;font-size:15px;margin:0 0 4px;"><span style="color:#b68a5f;">${r.hm}</span> ${escape(r.label)}<span style="font-size:13px;color:#7a6e64;">${min}${prof}</span></p>${descuentoHtml}`
      })
      .join("")

    const packNote =
      packRemaining > 0
        ? `<p style="font-size:13px;color:#7a6e64;margin:12px 0 0;">Te quedan <strong>${packRemaining}</strong> sesión(es) del pack por agendar. Coordinamos con vos para fijarlas.</p>`
        : ""

    const comboNote =
      comboRemaining > 0
        ? `<p style="font-size:13px;color:#7a6e64;margin:12px 0 0;">Te quedan <strong>${comboRemaining}</strong> sesión(es) del combo por agendar. Coordinamos con vos para fijarlas.</p>`
        : ""

    const firstName = (client?.first_name ?? "").trim()
    const subject =
      live.length === 1
        ? `Tu turno está confirmado · ${fmtDateAR(new Date(live[0].starts_at))}`
        : `Tus turnos están confirmados (${live.length})`

    const body = `
    <p style="font-size:11px;letter-spacing:0.22em;text-transform:uppercase;color:#7a6e64;margin:0 0 8px;">Reserva confirmada</p>
    <h1 style="font-family:Georgia,serif;font-size:32px;font-weight:400;line-height:1.1;letter-spacing:-0.01em;margin:0 0 16px;">
      Te <em style="color:#b68a5f;">esperamos</em>${firstName ? `, ${escape(firstName)}` : ""}.
    </h1>
    <p style="font-size:15px;line-height:1.6;color:#4a423d;margin:0 0 24px;">
      ${live.length === 1 ? "Tu turno quedó confirmado" : "Tus turnos quedaron confirmados"}. Acá están los detalles:
    </p>
    <div style="background:#fff;border:1px solid rgba(43,38,35,0.1);border-radius:14px;padding:24px;margin-bottom:24px;">
      ${turnoBlocks}
      ${live.length === 1 ? chipHtml : ""}
      ${packNote}
      ${comboNote}
      <div style="height:16px;"></div>

      <p style="font-size:11px;letter-spacing:0.14em;text-transform:uppercase;color:#7a6e64;margin:0 0 4px;">Dónde</p>
      <p style="font-family:Georgia,serif;font-size:15px;margin:0;">
        By Leri Vendler<br>
        <a href="${MAPS_LINK}" style="font-size:13px;color:#b68a5f;font-family:Helvetica,Arial,sans-serif;text-decoration:underline;">${ADDRESS_FULL}</a>
      </p>
    </div>

    <div style="background:#eae2d7;border-radius:10px;padding:16px;margin-bottom:24px;">
      <p style="font-size:11px;letter-spacing:0.14em;text-transform:uppercase;color:#b68a5f;margin:0 0 6px;font-family:Helvetica,Arial,sans-serif;">Recordá</p>
      <p style="font-size:13px;line-height:1.5;color:#4a423d;margin:0;font-family:Helvetica,Arial,sans-serif;">
        Te mandamos un <strong>recordatorio por email 24 horas antes</strong> de cada turno.
        Podés <strong>reprogramar o cancelar sin cargo</strong> hasta 24 horas antes desde tu portal.
      </p>
    </div>

    ${ctaButtons(SITE + "/portal", "Ver mis turnos")}
  `

    // 7) EL MAIL DE LA CLIENTA VA PRIMERO. Es el más importante del sistema y
    //    corre dentro de la ventana que protege el reclamo: si se metieran
    //    antes los avisos internos y el proceso muriera a mitad, el reclamo
    //    quedaría puesto y la clienta se quedaría sin confirmación PARA
    //    SIEMPRE (el botón de reintentar ve el reclamo y se va).
    //    Resend (v6) no lanza ante un error de API: devuelve { error }.
    const { error } = await resend.emails.send({
      from: FROM,
      to: clientEmail,
      subject,
      html: shell(subject, body),
    })
    if (error) {
      await unclaim()
      return
    }

    // 8) Recién ahora, los avisos a las profesionales: los turnos SUYOS de
    //    esta compra. Es el único aviso que reciben (al comprarse no se les
    //    manda nada: hasta que no está confirmado, el turno puede no existir).
    //    Acá abajo nada des-reclama: si uno falla se pierde un aviso interno,
    //    que es mucho menos grave que re-mandarle el mail a la clienta. Y al
    //    correr DESPUÉS del envío exitoso, un reintento por fallo de la
    //    clienta no puede duplicarlos.
    //    Se saltea cuando quien llama ya avisó a las profesionales por otro
    //    lado (el turno suelto del admin, vía `notifyNewBooking`).
    if (opts?.skipStaffAlerts) return
    const porProfesional = new Map<string, { nombre: string; email: string; filas: { startsAt: Date; label: string; durationMin: number }[] }>()
    for (const a of live) {
      for (const l of a.appointment_services ?? []) {
        const st = l.staff
        if (!st?.email || !st.active) continue
        const entry = porProfesional.get(st.id) ?? {
          nombre: st.full_name,
          email: st.email,
          filas: [] as { startsAt: Date; label: string; durationMin: number }[],
        }
        entry.filas.push({
          startsAt: new Date(l.starts_at ?? a.starts_at),
          // `||` y no `??`: `packName` arranca en "" y un `??` dejaría la
          // etiqueta vacía en vez de caer al texto genérico.
          label: l.service?.name || packName || "Turno",
          durationMin: l.duration_min ?? a.duration_min ?? 0,
        })
        porProfesional.set(st.id, entry)
      }
    }
    const nombreClienta = `${client?.first_name ?? ""} ${client?.last_name ?? ""}`.trim() || "una clienta"
    for (const prof of porProfesional.values()) {
      try {
        await sendStaffConfirmationAlert({
          to: prof.email,
          staffName: prof.nombre,
          clientName: nombreClienta,
          clientPhone: client?.phone ?? null,
          rows: prof.filas,
        })
      } catch {
        // best-effort: el turno ya está confirmado igual
      }
    }
  } catch {
    await unclaim()
  }
}
