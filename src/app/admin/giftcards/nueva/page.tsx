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

/**
 * Los tratamientos del catálogo para el selector. Si la consulta falla devuelve
 * `fallo: true` y la pantalla lo dice: un selector vacío sin explicación parece
 * que el salón no tuviera tratamientos, y en el mostrador se sale del paso con
 * "+ Agregar texto libre" escribiéndolos a mano sin saber que algo se rompió.
 */
async function traerServicios(): Promise<{ servicios: ServicioOpcion[]; fallo: boolean }> {
  const admin = createAdminClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } }
  )
  const { data, error } = await admin
    .from("services")
    .select("id, name, price_cents, category:service_categories(name)")
    .eq("active", true)
    .order("name", { ascending: true })
  if (error) console.error("[giftcards/admin] nueva, servicios:", error.message)
  return {
    servicios: ((data ?? []) as unknown as DbService[]).map((s) => ({
      id: s.id,
      name: s.name,
      priceCents: s.price_cents,
      categoria: s.category?.name ?? "Sin categoría",
    })),
    fallo: !!error,
  }
}

export default async function NuevaGiftcardPage() {
  const ssr = await createSsrClient()
  const {
    data: { user },
  } = await ssr.auth.getUser()
  if (user) await requireAdmin(user.id)

  const { servicios, fallo } = await traerServicios()

  return (
    <>
      <p className="adm-eyebrow">Regalos</p>
      <h1 className="adm-h1">Nueva <em>giftcard</em></h1>
      <p className="adm-lede">Cargá lo que se vendió. Al guardar vas a ver el link para grabar en la tarjeta.</p>
      {fallo && (
        <div className="adm-alert" role="alert">
          <strong>No se pudo cargar la lista de tratamientos.</strong> Recargá la página. Si la
          cargás igual con «+ Agregar texto libre», los tratamientos quedan escritos a mano y no
          quedan atados a los del salón.
        </div>
      )}
      <GiftcardForm servicios={servicios} />
    </>
  )
}
