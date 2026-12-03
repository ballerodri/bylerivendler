import { createClient as createAdminClient } from "@supabase/supabase-js"
import { createClient as createSsrClient } from "@/lib/supabase/server"
import { requireAdmin } from "@/lib/staff"
import GiftcardForm, { type ServicioOpcion } from "../giftcard-form"

export const dynamic = "force-dynamic"

type DbService = {
  id: string
  name: string
  price_cents: number
  category: { name: string } | null
}

async function traerServicios(): Promise<ServicioOpcion[]> {
  const admin = createAdminClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } }
  )
  const { data } = await admin
    .from("services")
    .select("id, name, price_cents, category:service_categories(name)")
    .eq("active", true)
    .order("name", { ascending: true })
  return ((data ?? []) as unknown as DbService[]).map((s) => ({
    id: s.id,
    name: s.name,
    priceCents: s.price_cents,
    categoria: s.category?.name ?? "Sin categoría",
  }))
}

export default async function NuevaGiftcardPage() {
  const ssr = await createSsrClient()
  const {
    data: { user },
  } = await ssr.auth.getUser()
  if (user) await requireAdmin(user.id)

  const servicios = await traerServicios()

  return (
    <>
      <p className="adm-eyebrow">Regalos</p>
      <h1 className="adm-h1">Nueva <em>giftcard</em></h1>
      <p className="adm-lede">Cargá lo que se vendió. Al guardar vas a ver el link para grabar en la tarjeta.</p>
      <GiftcardForm servicios={servicios} />
    </>
  )
}
