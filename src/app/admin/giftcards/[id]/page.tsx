import Link from "next/link"
import { notFound } from "next/navigation"
import { createClient as createAdminClient } from "@supabase/supabase-js"
import { createClient as createSsrClient } from "@/lib/supabase/server"
import { getStaffProfile, requireAdmin } from "@/lib/staff"
import {
  estadoGiftcard,
  ETIQUETA_ESTADO,
  textoTratamiento,
  nombreParaLaTarjeta,
  precioSugerido,
  textoPrecio,
  listaQueCuadra,
} from "@/lib/servicios/giftcards"
import CopiarLink from "../copiar-link"
import { BotonUsado, AnularReactivar } from "./acciones"

export const dynamic = "force-dynamic"

type ItemRow = {
  id: string
  service_id: string | null
  service_name: string
  detail: string | null
  sort_order: number
  redeemed_at: string | null
  redeemed_by: string | null
}

type Fila = {
  id: string
  code: string
  recipient_name: string | null
  from_name: string | null
  price_cents: number
  discount_pct: number | null
  notes: string | null
  dedication: string | null
  status: "active" | "void"
  created_at: string
  items: ItemRow[] | null
}

const PILL: Record<string, string> = {
  "sin-usar": "adm-pill--confirmed",
  "a-medias": "adm-pill--in_progress",
  usada: "adm-pill--completed",
  anulada: "adm-pill--cancelled",
}

const fechaHora = (iso: string) =>
  new Date(iso).toLocaleString("es-AR", {
    day: "2-digit",
    month: "2-digit",
    year: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "America/Argentina/Buenos_Aires",
  })

const fechaCorta = (iso: string) =>
  new Date(iso).toLocaleDateString("es-AR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    timeZone: "America/Argentina/Buenos_Aires",
  })

export default async function GiftcardFichaPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const ssr = await createSsrClient()
  const {
    data: { user },
  } = await ssr.auth.getUser()
  if (user) await requireAdmin(user.id)
  const perfil = user ? await getStaffProfile(user.id) : null
  const esAdmin = perfil?.role === "admin"

  const admin = createAdminClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } }
  )

  const { data, error } = await admin
    .from("giftcards")
    .select(
      "id, code, recipient_name, from_name, price_cents, discount_pct, notes, dedication, status, created_at, items:giftcard_items(id, service_id, service_name, detail, sort_order, redeemed_at, redeemed_by)"
    )
    .eq("id", id)
    .maybeSingle()

  if (error) {
    console.error("[giftcards/admin] ficha:", error.message)
    // Un id que no es un uuid también cae acá: para quien mira es "no existe".
    notFound()
  }
  if (!data) notFound()
  const g = data as unknown as Fila

  const renglones = [...(g.items ?? [])].sort((a, b) => a.sort_order - b.sort_order)

  // redeemed_by es un staff.id: se resuelve a nombre.
  const quienIds = [...new Set(renglones.map((r) => r.redeemed_by).filter((x): x is string => !!x))]
  const nombres = new Map<string, string>()
  if (quienIds.length > 0) {
    const { data: staff } = await admin.from("staff").select("id, full_name").in("id", quienIds)
    for (const s of staff ?? []) nombres.set(s.id as string, s.full_name as string)
  }

  // Cómo se cargó el precio. La lista se arma con los precios de HOY del
  // catálogo (los renglones sólo guardan el nombre, no el precio) y un servicio
  // borrado deja service_id en null: `listaQueCuadra` sólo la deja pasar si el
  // porcentaje sobre esa lista da exactamente lo cobrado; si no, se omite.
  let listaCents: number | null = null
  if (g.discount_pct != null) {
    const serviceIds = [...new Set(renglones.map((r) => r.service_id).filter((x): x is string => !!x))]
    if (serviceIds.length > 0) {
      const { data: svcs, error: svcErr } = await admin.from("services").select("id, price_cents").in("id", serviceIds)
      if (svcErr) console.error("[giftcards/admin] ficha, precios:", svcErr.message)
      else {
        const precio = new Map((svcs ?? []).map((s) => [s.id as string, s.price_cents as number]))
        listaCents = precioSugerido(renglones.map((r) => (r.service_id ? (precio.get(r.service_id) ?? null) : null)))
      }
    }
  }
  const precioDicho = textoPrecio({
    priceCents: g.price_cents,
    discountPct: g.discount_pct,
    listaCents: listaQueCuadra({ priceCents: g.price_cents, discountPct: g.discount_pct, listaCents }),
  })

  // La base habla snake_case y el módulo camelCase: sin este mapeo todo sale "Sin usar".
  const paraModulo = renglones.map((r) => ({
    serviceName: r.service_name,
    detail: r.detail,
    redeemedAt: r.redeemed_at ?? null,
  }))
  const estado = estadoGiftcard(paraModulo, g.status)
  const anulada = g.status === "void"
  const link = `https://bylerivendler.com/giftcard/${g.code}`

  return (
    <>
      {anulada && (
        <div
          className="adm-alert"
          role="alert"
          style={{ fontSize: 17, fontWeight: 600, padding: "18px 20px", borderWidth: 2, borderColor: "#a2454f" }}
        >
          Esta giftcard está anulada. Quien tenga la tarjeta ve «no encontramos esta giftcard».
        </div>
      )}

      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 4, gap: 8 }}>
        <Link href="/admin/giftcards" className="adm-eyebrow" style={{ marginBottom: 0, textDecoration: "none" }}>
          ← Giftcards
        </Link>
        <Link href={`/admin/giftcards/${g.id}/editar`} className="adm-btn" style={{ fontSize: 12 }}>
          Editar
        </Link>
      </div>
      <h1 className="adm-h1">{nombreParaLaTarjeta(g.recipient_name)}</h1>

      <div className="adm-card">
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 8 }}>
          <span className={`adm-pill ${PILL[estado]}`}>{ETIQUETA_ESTADO[estado]}</span>
        </div>
        {g.from_name && <p className="adm-sub" style={{ margin: "0 0 4px" }}>De parte de {g.from_name}</p>}
        <p className="adm-sub" style={{ margin: "0 0 4px" }}>
          {precioDicho} · {fechaCorta(g.created_at)}
        </p>
        <p className="adm-sub" style={{ margin: "0 0 12px", fontFamily: "var(--font-mono), monospace" }}>
          {g.code}
        </p>
        {g.notes && (
          <p className="adm-sub" style={{ margin: "0 0 12px" }}>
            <strong>Nota interna (sólo el panel):</strong> {g.notes}
          </p>
        )}
        {g.dedication && (
          <div style={{ margin: "0 0 12px" }}>
            <p className="adm-sub" style={{ margin: "0 0 4px" }}>
              <strong>Dedicatoria (la lee quien recibe el regalo):</strong>
            </p>
            <p
              style={{
                margin: 0,
                padding: "10px 12px",
                whiteSpace: "pre-line",
                fontFamily: "var(--serif)",
                fontStyle: "italic",
                fontSize: 15,
                borderLeft: "3px solid var(--gold, #b68a5f)",
                background: "rgba(182,138,95,0.08)",
              }}
            >
              {g.dedication}
            </p>
          </div>
        )}
        <div style={{ display: "flex", justifyContent: "flex-start", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
          <CopiarLink url={link} />
          {/* Para verla como la va a ver la clienta: después de editarla, el modo
              de comprobar que el nombre y los tratamientos salen bien. */}
          <a href={link} target="_blank" rel="noopener noreferrer" style={{ fontSize: 13 }}>
            Ver cómo lo ve la clienta
          </a>
        </div>
      </div>

      <div className="adm-card">
        <p className="adm-eyebrow">Tratamientos</p>
        {renglones.length === 0 ? (
          <p className="adm-empty">Esta giftcard no tiene tratamientos.</p>
        ) : (
          renglones.map((r) => {
            const usado = !!r.redeemed_at
            const quien = r.redeemed_by ? nombres.get(r.redeemed_by) : null
            return (
              <div
                key={r.id}
                style={{
                  display: "flex",
                  gap: 12,
                  alignItems: "flex-start",
                  justifyContent: "space-between",
                  flexWrap: "wrap",
                  padding: "12px 0",
                  borderTop: "1px solid var(--adm-line, rgba(43,38,35,0.1))",
                }}
              >
                <div style={{ flex: "1 1 220px", minWidth: 0 }}>
                  <span
                    className="adm-name"
                    style={usado ? { color: "var(--ink-mute)", textDecoration: "line-through" } : undefined}
                  >
                    {textoTratamiento({ serviceName: r.service_name, detail: r.detail })}
                  </span>
                  {usado && r.redeemed_at && (
                    <div className="adm-sub">
                      Usado el {fechaHora(r.redeemed_at)}
                      {quien ? ` · lo tachó ${quien}` : ""}
                    </div>
                  )}
                </div>
                <BotonUsado itemId={r.id} usado={usado} />
              </div>
            )
          })
        )}
      </div>

      {esAdmin && (
        <div className="adm-card">
          <AnularReactivar id={g.id} anulada={anulada} />
        </div>
      )}
    </>
  )
}
