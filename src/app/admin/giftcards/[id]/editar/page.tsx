import Link from "next/link"
import { notFound } from "next/navigation"
import { createClient as createAdminClient } from "@supabase/supabase-js"
import { createClient as createSsrClient } from "@/lib/supabase/server"
import { requireAdmin } from "@/lib/staff"
import { itemsBloqueados } from "@/lib/servicios/giftcards"
import GiftcardForm, { type ServicioOpcion } from "../../giftcard-form"

export const dynamic = "force-dynamic"

type DbService = {
  id: string
  name: string
  price_cents: number
  category: { name: string } | null
}

type ItemRow = {
  id: string
  service_id: string | null
  service_name: string
  detail: string | null
  sort_order: number
  redeemed_at: string | null
}

type Fila = {
  id: string
  recipient_name: string | null
  from_name: string | null
  price_cents: number
  discount_pct: number | null
  notes: string | null
  dedication: string | null
  items: ItemRow[] | null
}

export default async function EditarGiftcardPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const ssr = await createSsrClient()
  const {
    data: { user },
  } = await ssr.auth.getUser()
  if (user) await requireAdmin(user.id)

  const admin = createAdminClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } }
  )

  const [{ data, error }, { data: svcData, error: svcError }] = await Promise.all([
    admin
      .from("giftcards")
      .select(
        "id, recipient_name, from_name, price_cents, discount_pct, notes, dedication, items:giftcard_items(id, service_id, service_name, detail, sort_order, redeemed_at)"
      )
      .eq("id", id)
      .maybeSingle(),
    admin
      .from("services")
      .select("id, name, price_cents, category:service_categories(name)")
      .eq("active", true)
      .order("name", { ascending: true }),
  ])

  if (error) console.error("[giftcards/admin] editar:", error.message)
  if (error || !data) notFound()
  const g = data as unknown as Fila

  // Si el catálogo no se pudo leer, el selector sale vacío. Eso se avisa: en el
  // mostrador se sale del paso con "+ Agregar texto libre" y los tratamientos
  // quedarían escritos a mano sin que nadie sepa que algo se rompió.
  if (svcError) console.error("[giftcards/admin] editar, servicios:", svcError.message)

  const servicios: ServicioOpcion[] = ((svcData ?? []) as unknown as DbService[]).map((s) => ({
    id: s.id,
    name: s.name,
    priceCents: s.price_cents,
    categoria: s.category?.name ?? "Sin categoría",
  }))

  const renglones = [...(g.items ?? [])].sort((a, b) => a.sort_order - b.sort_order)

  // La base habla snake_case y el módulo camelCase: si no se mapea, redeemedAt
  // queda undefined, todo se lee "sin tachar" y el candado no protege nada.
  const bloqueados = itemsBloqueados(
    renglones.map((r) => ({ id: r.id, redeemedAt: r.redeemed_at ?? null }))
  )

  return (
    <>
      <Link href={`/admin/giftcards/${g.id}`} className="adm-eyebrow" style={{ textDecoration: "none" }}>
        ← Volver a la ficha
      </Link>
      <h1 className="adm-h1">Editar <em>giftcard</em></h1>
      <div className="adm-alert" style={{ background: "#e6f0e7", borderColor: "#b5cdb8", color: "#2f4a33", fontSize: 15 }}>
        <strong>El link de la tarjeta no cambia.</strong> Aunque cambies el nombre o los tratamientos, la tarjeta que ya
        se entregó sigue funcionando con el mismo link.
      </div>
      {svcError && (
        <div className="adm-alert" role="alert">
          <strong>No se pudo cargar la lista de tratamientos.</strong> Recargá la página. Si la
          cargás igual con «+ Agregar texto libre», los tratamientos quedan escritos a mano y no
          quedan atados a los del salón.
        </div>
      )}
      <GiftcardForm
        servicios={servicios}
        inicial={{
          id: g.id,
          input: {
            recipientName: g.recipient_name,
            fromName: g.from_name,
            priceCents: g.price_cents,
            discountPct: g.discount_pct,
            notes: g.notes,
            dedication: g.dedication,
            items: renglones.map((r) => ({
              id: r.id,
              serviceId: r.service_id,
              serviceName: r.service_name,
              detail: r.detail,
            })),
          },
          bloqueados,
        }}
      />
    </>
  )
}
