import Link from "next/link"
import { createClient as createAdminClient } from "@supabase/supabase-js"
import { createClient as createSsrClient } from "@/lib/supabase/server"
import { requireAdmin } from "@/lib/staff"
import { fmtPrice } from "../../reserva/data"
import {
  estadoGiftcard,
  ETIQUETA_ESTADO,
  textoTratamiento,
  nombreParaLaTarjeta,
} from "@/lib/servicios/giftcards"
import CopiarLink from "./copiar-link"

export const dynamic = "force-dynamic"

type ItemRow = {
  id: string
  service_name: string
  detail: string | null
  sort_order: number
  redeemed_at: string | null
}

type Fila = {
  id: string
  code: string
  recipient_name: string | null
  price_cents: number
  status: "active" | "void"
  created_at: string
  items: ItemRow[] | null
}

const fechaCorta = (iso: string) =>
  new Date(iso).toLocaleDateString("es-AR", {
    day: "2-digit",
    month: "2-digit",
    year: "2-digit",
    timeZone: "America/Argentina/Buenos_Aires",
  })

const PILL: Record<string, string> = {
  "sin-usar": "adm-pill--confirmed",
  "a-medias": "adm-pill--in_progress",
  usada: "adm-pill--completed",
  anulada: "adm-pill--cancelled",
}

export default async function AdminGiftcardsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string | string[] }>
}) {
  const ssr = await createSsrClient()
  const {
    data: { user },
  } = await ssr.auth.getUser()
  if (user) await requireAdmin(user.id)

  const sp = await searchParams
  const crudo = Array.isArray(sp.q) ? sp.q[0] : sp.q
  const busqueda = (crudo ?? "").trim()

  const admin = createAdminClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } }
  )

  let q = admin
    .from("giftcards")
    .select(
      "id, code, recipient_name, price_cents, status, created_at, items:giftcard_items(id, service_name, detail, sort_order, redeemed_at)"
    )
    .order("created_at", { ascending: false })
    .limit(300)

  if (busqueda) {
    // ilike no distingue mayúsculas: el código llega por WhatsApp como lo
    // tipeó la clienta. Se sacan los caracteres que rompen el filtro `or`.
    const limpio = busqueda.replace(/[%,()\\*_]/g, " ").trim()
    if (limpio) q = q.or(`code.ilike.%${limpio}%,recipient_name.ilike.%${limpio}%`)
  }

  const { data, error } = await q
  if (error) console.error("[giftcards/admin] listado:", error.message)
  const filas = (data ?? []) as unknown as Fila[]

  return (
    <>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 4 }}>
        <p className="adm-eyebrow" style={{ marginBottom: 0 }}>Regalos</p>
        <Link href="/admin/giftcards/nueva" className="adm-btn" style={{ fontSize: 12 }}>+ Nueva giftcard</Link>
      </div>
      <h1 className="adm-h1">Gift<em>cards</em></h1>
      <p className="adm-lede">Las tarjetas de regalo que vendió el salón. Buscá por el código que te mandó la clienta o por el nombre.</p>

      <form className="adm-card" method="get" style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
        <input
          className="adm-input"
          type="search"
          name="q"
          defaultValue={busqueda}
          placeholder="Buscar por código o por nombre"
          style={{ flex: "1 1 220px" }}
        />
        <button className="adm-btn adm-btn--ghost" type="submit">Buscar</button>
        {busqueda && (
          <Link href="/admin/giftcards" className="adm-btn adm-btn--ghost">Ver todas</Link>
        )}
      </form>

      {error ? (
        <p className="adm-empty">No se pudo cargar la lista. Probá de nuevo en un momento.</p>
      ) : filas.length === 0 ? (
        <p className="adm-empty">
          {busqueda
            ? "Ninguna giftcard coincide con eso."
            : "Todavía no hay giftcards. Armá la primera con “+ Nueva giftcard”."}
        </p>
      ) : (
        <div className="adm-card">
          {filas.map((g) => {
            // La base habla snake_case y el módulo camelCase: sin este mapeo
            // todas saldrían "Sin usar".
            const items = [...(g.items ?? [])]
              .sort((a, b) => a.sort_order - b.sort_order)
              .map((i) => ({
                serviceName: i.service_name,
                detail: i.detail,
                redeemedAt: i.redeemed_at ?? null,
              }))
            const estado = estadoGiftcard(items, g.status)
            const link = `https://bylerivendler.com/giftcard/${g.code}`
            return (
              <div
                key={g.id}
                className="adm-list-row"
                style={{ gridTemplateColumns: "1fr auto", alignItems: "start", gap: 12 }}
              >
                <Link
                  href={`/admin/giftcards/${g.id}`}
                  style={{ color: "inherit", textDecoration: "none", display: "block" }}
                >
                  <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                    <span className="adm-name">{nombreParaLaTarjeta(g.recipient_name)}</span>
                    <span className={`adm-pill ${PILL[estado]}`}>{ETIQUETA_ESTADO[estado]}</span>
                  </div>
                  <div className="adm-sub">
                    {items.length === 0
                      ? "Sin tratamientos"
                      : items.map((it, n) => (
                          <span
                            key={n}
                            style={
                              it.redeemedAt
                                ? { color: "var(--ink-mute)", textDecoration: "line-through" }
                                : undefined
                            }
                          >
                            {n > 0 ? " · " : ""}
                            {textoTratamiento(it)}
                          </span>
                        ))}
                  </div>
                  <div className="adm-sub">
                    {fmtPrice(g.price_cents / 100)} · {fechaCorta(g.created_at)} · {g.code}
                  </div>
                </Link>
                <div style={{ display: "flex", flexDirection: "column", gap: 6, alignItems: "flex-end" }}>
                  <CopiarLink url={link} />
                  {/* Para verla como la va a ver la clienta, antes de entregar la tarjeta. */}
                  <a
                    href={link}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{ fontSize: 12 }}
                    aria-label={`Ver cómo lo ve la clienta: giftcard de ${nombreParaLaTarjeta(g.recipient_name)}`}
                  >
                    Ver cómo lo ve la clienta
                  </a>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </>
  )
}
