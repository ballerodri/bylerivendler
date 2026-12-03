import type { Metadata } from "next"
import { createClient } from "@supabase/supabase-js"
import { whatsappLink } from "@/lib/whatsapp"
import {
  mensajeWhatsapp,
  nombreParaLaTarjeta,
  normalizarCodigo,
  textoTratamiento,
} from "@/lib/servicios/giftcards"
import "./giftcard.css"

/**
 * La página de quien recibe el regalo: `bylerivendler.com/giftcard/<codigo>`.
 *
 * Se llega tocando la tarjeta NFC con el celular, y el link es la única llave:
 * por eso no se indexa en Google. Es lo único de las giftcards que ve una
 * clienta, así que tiene que parecer un regalo y no un comprobante.
 */

export const dynamic = "force-dynamic" // el estado manda: nunca una copia guardada

export const metadata: Metadata = {
  title: "Tu giftcard",
  description: "Un regalo de By Leri Vendler.",
  robots: { index: false, follow: false },
}

const CONFETI = [0, 1, 2, 3, 4, 5]

export default async function GiftcardPage({
  params,
}: {
  params: Promise<{ codigo: string }>
}) {
  const { codigo } = await params
  // Sin normalizar, "gc-k7m2x9" y "GC-K7M2X9" serían dos giftcards: la base
  // no unifica mayúsculas y la segunda parecería no existir. El segmento puede
  // llegar sin decodificar, con un %20 en vez de un espacio (depende de la
  // ruta), así que se decodifica acá; el try es por un "%" suelto, que no tiene
  // que dar error.
  let crudo = codigo
  try {
    crudo = decodeURIComponent(codigo)
  } catch {}
  const code = normalizarCodigo(crudo)

  const tarjeta = await buscar(code)
  if (!tarjeta) return <NoEncontrada />
  // Una giftcard sin ningún tratamiento quedó a medio crear: mostrarle el nombre
  // y una lista vacía es peor que decirle que no la encontramos, que además la
  // manda a escribirnos. Se trata igual que una que no existe o está anulada.
  if (tarjeta.items.length === 0) return <NoEncontrada />

  const nombre = nombreParaLaTarjeta(tarjeta.recipientName)
  const textos = tarjeta.items.map(textoTratamiento)
  const wa = whatsappLink(
    mensajeWhatsapp({
      recipientName: tarjeta.recipientName,
      items: tarjeta.items,
      code: tarjeta.code,
    })
  )

  return (
    <div className="gc">
      {/* Tiritas que caen despacio; decorativas, no cuentan para lectores de pantalla. */}
      <div className="gc__confeti" aria-hidden="true">
        {CONFETI.map((i) => (
          <span key={i} />
        ))}
      </div>

      <div className="gc__wrap">
        <div className="gc__logo" role="img" aria-label="By Leri Vendler" />

        <p className="gc__lead">
          Te espera un regalo
          <br />
          muy especial
        </p>

        <div className="gc__card">
          <span className="gc__tag">Giftcard</span>
          <h1 className="gc__name">{nombre}</h1>

          {textos.length === 1 ? (
            <p className="gc__one">{textos[0]}</p>
          ) : (
            <ul className="gc__list">
              {textos.map((t, i) => (
                <li key={i}>{t}</li>
              ))}
            </ul>
          )}

          {tarjeta.fromName && <p className="gc__from">de parte de {tarjeta.fromName}</p>}
        </div>

        {tarjeta.dedication && <p className="gc__dedic">{tarjeta.dedication}</p>}

        <a className="gc__btn" href={wa}>
          Coordinemos tu día especial
        </a>
      </div>
    </div>
  )
}

function NoEncontrada() {
  return (
    <div className="gc">
      <div className="gc__wrap">
        <div className="gc__logo" role="img" aria-label="By Leri Vendler" />
        <h1 className="gc__miss">No encontramos esta giftcard.</h1>
        <p className="gc__miss-sub">Fijate que el link esté completo, o escribinos y lo vemos.</p>
        <a className="gc__btn" href={whatsappLink()}>
          Escribinos por WhatsApp
        </a>
      </div>
    </div>
  )
}

/**
 * Busca la giftcard y mapea la base (snake_case) al módulo (camelCase).
 *
 * Se piden columnas a mano y NUNCA `*`: `price_cents` y `notes` son del salón y
 * no tienen que salir de acá ni por error. Una anulada se trata igual que una
 * que no existe: no hay que honrarla, y explicarle por qué a quien no puede
 * hacer nada con ella no ayuda a nadie.
 */
async function buscar(code: string) {
  if (!code) return null
  const db = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } }
  )

  const { data: gc, error } = await db
    .from("giftcards")
    .select("id, code, recipient_name, from_name, dedication, status")
    .eq("code", code)
    .maybeSingle()
  if (error) {
    console.error("[giftcard] buscando " + code + ":", error.message)
    return null
  }
  if (!gc || gc.status === "void") return null

  const { data: items, error: errItems } = await db
    .from("giftcard_items")
    .select("service_name, detail")
    .eq("giftcard_id", gc.id)
    .order("sort_order", { ascending: true })
  if (errItems) {
    console.error("[giftcard] renglones de " + code + ":", errItems.message)
    return null
  }

  return {
    code: gc.code as string,
    recipientName: (gc.recipient_name as string | null) ?? null,
    fromName: (gc.from_name as string | null)?.trim() || null,
    dedication: (gc.dedication as string | null)?.trim() || null,
    items: (items ?? []).map((i) => ({
      serviceName: i.service_name as string,
      detail: (i.detail as string | null) ?? null,
    })),
  }
}
