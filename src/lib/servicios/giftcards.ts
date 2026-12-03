/**
 * Las giftcards: un regalo de tratamientos que el salón vende y entrega en una
 * tarjeta NFC.
 *
 * Una giftcard es una lista de tratamientos pensada para UNA persona (a veces
 * con nombre, a veces todavía sin saberse). El link de la tarjeta es la única
 * llave: no hay cuenta ni clave, y quien lo abre ve el nombre, los tratamientos
 * y un botón de WhatsApp. Por eso el código es largo para adivinarlo y la página
 * responde 404 igual ante un código que no existe que ante uno mal escrito.
 *
 * El canje lo marca Leri a mano, renglón por renglón, cuando el tratamiento se
 * hace. Nada se tacha solo ni se descuenta de ningún lado: la clienta reserva
 * por WhatsApp como siempre, y el estado de la tarjeta es sólo un reflejo de
 * cuántos renglones ya están tachados.
 *
 * Todo lo que se puede probar vive acá: el estado, el código, los textos y la
 * validación. Las pantallas y las acciones no repiten ninguna de estas reglas.
 *
 * Este módulo habla camelCase (`redeemedAt`, `serviceName`). La base devuelve
 * snake_case; mapearlo es cosa de quien llama. Si le llegan filas crudas con
 * `redeemed_at`, el campo `redeemedAt` queda `undefined` y se lee como "sin
 * tachar" (se compara con `!= null`, que cubre null y undefined): la tarjeta
 * saldría "Sin usar" y `itemsBloqueados` no trabaría ningún renglón, aunque ya
 * estén tachados en la base. Por eso mapear bien no es opcional: el error no
 * avisa, sólo muestra de más.
 */

export type EstadoGiftcard = "sin-usar" | "a-medias" | "usada" | "anulada"

export const ETIQUETA_ESTADO: Record<EstadoGiftcard, string> = {
  "sin-usar": "Sin usar",
  "a-medias": "A medias",
  usada: "Usada",
  anulada: "Anulada",
}

// Sin I, O, 0 ni 1: el código se dicta por teléfono y se lee de una captura.
//
// Es la misma lista que usa el código del adviento, y está repetida a propósito
// en vez de importarla: el adviento es una campaña de un mes que en algún
// momento se borra entera, y las giftcards no pueden depender de ella. Si se
// borrara y esto la importara, se rompería el build de algo que no tiene nada
// que ver.
const LETRAS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"

/**
 * Un código como "GC-K7M2X9". Va en MAYÚSCULAS y `normalizarCodigo` también las
 * fuerza al leer: la base no normaliza mayúsculas, así que sin ese par "abc" y
 * "ABC" serían dos giftcards distintas.
 */
export function generarCodigo(azar: () => number = Math.random): string {
  let cola = ""
  for (let i = 0; i < 6; i++) cola += LETRAS[Math.floor(azar() * LETRAS.length) % LETRAS.length]
  return "GC-" + cola
}

/**
 * Deja el código como se guardó: sin espacios de los costados y en mayúsculas.
 * Con basura no falla, devuelve basura en mayúsculas: que no exista se resuelve
 * después, en la búsqueda, con un 404.
 */
export function normalizarCodigo(raw: string): string {
  return (raw ?? "").trim().toUpperCase()
}

/**
 * En qué punto está la tarjeta. "Anulada" gana siempre, aunque esté toda
 * tachada: una tarjeta anulada no se puede canjear, y mostrarla como "usada"
 * escondería que se canceló.
 */
export function estadoGiftcard(
  items: { redeemedAt: string | null }[],
  status: "active" | "void"
): EstadoGiftcard {
  if (status === "void") return "anulada"
  const tachados = items.filter((i) => i.redeemedAt != null).length
  if (tachados === 0) return "sin-usar"
  if (tachados === items.length) return "usada"
  return "a-medias"
}

/**
 * El renglón como se lee: "Vela Slim · abdomen". Usa el NOMBRE guardado en el
 * renglón, no el del catálogo: si el servicio se borra o se renombra, la
 * tarjeta ya entregada tiene que seguir diciendo lo que se regaló.
 */
export function textoTratamiento(item: { serviceName: string; detail: string | null }): string {
  const detalle = item.detail?.trim()
  return detalle ? `${item.serviceName} · ${detalle}` : item.serviceName
}

/** Lo que dice arriba de la tarjeta; sin nombre todavía, queda genérico. */
export function nombreParaLaTarjeta(recipientName: string | null): string {
  return recipientName?.trim() || "Para vos"
}

/**
 * El precio que se le propone a Leri al armar la tarjeta, en centavos. Es sólo
 * una sugerencia: los renglones de texto libre no tienen precio de catálogo y
 * no suman, y ella puede cobrar otra cosa (un descuento, un pack).
 */
export function precioSugerido(preciosCents: (number | null)[]): number {
  return preciosCents.reduce<number>((suma, p) => suma + (p ?? 0), 0)
}

/**
 * Lo que queda después de aplicar un descuento, en centavos ENTEROS (la columna
 * `price_cents` es un int). La mitad exacta sube: 0,5 centavo pasa a 1. Todo
 * es aritmética de enteros, sin decimales intermedios que redondeen distinto.
 * Un porcentaje fuera de 0 a 100 se acota: nunca devuelve más que la lista ni
 * menos que 0.
 */
export function precioConDescuento(listaCents: number, descuentoPct: number): number {
  const pct = Math.min(100, Math.max(0, descuentoPct))
  const lista = Math.max(0, Math.round(listaCents))
  return Math.floor((lista * (100 - pct) + 50) / 100)
}

/** Centavos como se dicen: "$70.000", y con coma sólo si hay centavos: "$15.500,50". */
function dinero(cents: number): string {
  const pesos = Math.floor(cents / 100)
  const resto = cents % 100
  const miles = String(pesos).replace(/\B(?=(\d{3})+(?!\d))/g, ".")
  return "$" + miles + (resto ? "," + String(resto).padStart(2, "0") : "")
}

/**
 * Cómo se cargó el precio, para la ficha. Con porcentaje: "30% off sobre
 * $100.000 → $70.000"; si no hay una lista confiable se omite el "sobre", en
 * vez de inventarla. Sin porcentaje: sólo el monto.
 */
export function textoPrecio(args: {
  priceCents: number
  discountPct: number | null
  listaCents: number | null
}): string {
  const final = dinero(args.priceCents)
  if (args.discountPct == null) return final
  const sobre = args.listaCents != null ? ` sobre ${dinero(args.listaCents)}` : ""
  return `${args.discountPct}% off${sobre} → ${final}`
}

/**
 * La lista que se le puede mostrar a la ficha, o null. La lista se calcula con
 * los precios de HOY del catálogo, y esos pueden haber cambiado, o un servicio
 * haberse borrado, desde que se cobró. Sólo se confía en ella si el porcentaje
 * aplicado a esa lista reproduce exactamente lo cobrado. Con 0% y 100% cualquier
 * lista "cuadra", así que ahí no prueba nada y no se muestra.
 */
export function listaQueCuadra(args: {
  priceCents: number
  discountPct: number | null
  listaCents: number | null
}): number | null {
  const { priceCents, discountPct, listaCents } = args
  if (discountPct == null || discountPct <= 0 || discountPct >= 100) return null
  if (listaCents == null || listaCents <= 0) return null
  return precioConDescuento(listaCents, discountPct) === priceCents ? listaCents : null
}

/** "a", "a y b", "a, b y c". */
function unirConY(partes: string[]): string {
  if (partes.length <= 1) return partes.join("")
  return partes.slice(0, -1).join(", ") + " y " + partes[partes.length - 1]
}

/**
 * El mensaje que la persona le manda al salón, ya escrito. Devuelve SÓLO el
 * texto: quien lo use lo envuelve con `whatsappLink()`. Así el texto exacto se
 * puede probar sin el encoding de la URL de por medio.
 *
 * Lleva el código para que Leri encuentre la tarjeta al instante, y cada
 * tratamiento con su detalle, porque "Vela Slim" solo no dice qué zona.
 */
export function mensajeWhatsapp(args: {
  recipientName: string | null
  items: { serviceName: string; detail: string | null }[]
  code: string
}): string {
  const nombre = args.recipientName?.trim()
  const quien = nombre ? `¡Hola! Soy ${nombre}.` : "¡Hola!"
  const tratamientos = unirConY(args.items.map(textoTratamiento))
  // Una giftcard sin renglones es un error de carga, pero el mensaje tiene que
  // ser una oración igual: sin esto decía "para  (código …)".
  const para = tratamientos ? ` para ${tratamientos}` : ""
  return `${quien} Tengo una giftcard de By Leri Vendler${para} (código ${args.code}) y quería sacar un turno.`
}

/**
 * Lo mínimo para que una tarjeta tenga sentido. El nombre es opcional: puede no
 * saberse al vender. Un renglón sin servicio del catálogo pasa (es texto libre,
 * por ejemplo un pack), pero no uno con el nombre en blanco: la persona abriría
 * su tarjeta y vería un renglón vacío.
 */
export function validarGiftcard(args: {
  recipientName: string | null
  items: { serviceId: string | null; serviceName: string }[]
  priceCents: number
  /** Opcional: null/ausente = monto a secas. Si viene, entero de 0 a 100. */
  discountPct?: number | null
}): { ok: true } | { ok: false; error: string } {
  if (args.items.length === 0) return { ok: false, error: "Agregá al menos un tratamiento." }
  if (args.items.some((i) => !i.serviceName.trim()))
    return { ok: false, error: "Hay un tratamiento sin nombre." }
  if (!Number.isInteger(args.priceCents) || args.priceCents < 0)
    return { ok: false, error: "El precio no es válido." }
  const d = args.discountPct
  if (d != null && (!Number.isInteger(d) || d < 0 || d > 100))
    return { ok: false, error: "El descuento tiene que ser un número entero de 0 a 100." }
  return { ok: true }
}

/**
 * Los renglones que ya se tacharon. Esos no se pueden tocar al editar la
 * tarjeta: borrarlos o cambiarlos reescribiría un tratamiento que ya se hizo.
 */
export function itemsBloqueados(items: { id: string; redeemedAt: string | null }[]): string[] {
  return items.filter((i) => i.redeemedAt != null).map((i) => i.id)
}

/** El detalle recortado, y el vacío pasa a null: así se guarda y así se compara. */
function detalleLimpio(detalle: string | null | undefined): string | null {
  return detalle?.trim() || null
}

/**
 * El motivo por el que una edición no se puede guardar, para mostrarlo tal cual.
 * Es el texto que lee Leri, no un código de error.
 */
const MOTIVO_YA_USADO = "No se puede cambiar un tratamiento que ya se usó. Primero destachalo."

/**
 * ¿La edición toca algo que ya se usó?
 * null = la edición es legal; si no, el motivo. Lo que ya se usó no se toca.
 *
 * Es LA razón por la que editar una giftcard no es un UPDATE pelado: un
 * tratamiento tachado es el registro de algo que pasó de verdad en el salón, así
 * que tiene que seguir en la lista, con el mismo nombre y el mismo detalle. Para
 * moverlo o cambiarlo hay que destacharlo primero.
 *
 * `actuales` son las filas de la BASE y `enviados` lo que mandó la pantalla. El
 * orden importa: quién está tachado se decide SIEMPRE por `actuales`, porque si
 * se mirara `enviados` bastaría con mandar el renglón sin su `redeemedAt` para
 * borrar un tratamiento ya hecho.
 *
 * Los espacios de más no son un cambio: se compara recortado a los dos lados (el
 * formulario devuelve el texto tal cual se tipeó, y el detalle vacío se guarda
 * como null).
 */
export function cambioProhibido(
  actuales: { id: string; serviceName: string; detail: string | null; redeemedAt: string | null }[],
  enviados: { id: string | null; serviceName: string; detail: string | null }[]
): string | null {
  for (const id of itemsBloqueados(actuales)) {
    const viejo = actuales.find((a) => a.id === id)!
    // El primero con ese id: si viene repetido, manda la primera copia. Las
    // demás no hacen nada, porque a un renglón tachado sólo se le reacomoda el
    // lugar en la lista; su nombre y su detalle no se reescriben nunca.
    const nuevo = enviados.find((e) => e.id === id)
    if (
      !nuevo ||
      nuevo.serviceName.trim() !== viejo.serviceName.trim() ||
      detalleLimpio(nuevo.detail) !== detalleLimpio(viejo.detail)
    )
      return MOTIVO_YA_USADO
  }
  return null
}
