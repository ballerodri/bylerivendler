import { arPartsFromUtc } from "./pack-sessions"
import { whatsappLink } from "../whatsapp"

/**
 * El Calendario de Adviento: 24 casilleros cerrados, una sorpresa por día.
 *
 * La regla que manda: el número que elige la persona es la PUERTA, no el
 * premio. La sorpresa se sortea, así que a dos personas que elijan el 7 les
 * puede tocar distinto — y por eso no sirve de nada que se cuenten entre ellas
 * qué les salió.
 *
 * De ahí que las esferas NO se gasten entre personas: como no deciden nada,
 * tacharlas a medida que se eligen sólo pondría un techo de 24 clientas en todo
 * diciembre, justo en la acción hecha para traer gente nueva.
 *
 * El límite es UNA POR DÍA: la clienta vuelve cada día y abre otra, y nunca dos
 * veces la misma. La cuenta la lleva el celular. "Hoy" es el día argentino, no
 * el del reloj del visitante.
 *
 * Todo lo que se puede probar vive acá: el sorteo, el código, la ventana de
 * fechas y el teléfono. El sorteo ocurre en el SERVIDOR (ver
 * `src/app/adviento/actions.ts`): si se hiciera en el teléfono, recargar la
 * página sería volver a tirar hasta que salga el premio más caro.
 */

/** Esta edición. Queda guardado en cada jugada para poder repetirlo en 2027. */
export const CAMPANA = "adviento-2026"

/** Se elige del 1 al 24; el premio se canjea hasta el 31. Todo en diciembre. */
export const PRIMER_DIA = "2026-12-01"
export const ULTIMO_DIA_ELECCION = "2026-12-24"
export const ULTIMO_DIA_CANJE = "2026-12-31"

/** Cuántos casilleros tiene el calendario. */
export const CASILLEROS = 24

/**
 * El instante en que empezó el día de HOY en Argentina.
 *
 * Es la línea de "una por día": las jugadas de esa clienta desde acá en
 * adelante son las de hoy. Y es lo que hace que los días NO se acumulen — si no
 * entró ayer, ayer no dejó fila y hoy igual abre una sola; no hay manera de
 * recuperar el día perdido, que es como funciona un calendario de adviento.
 *
 * El día es el argentino, no el del reloj del visitante: si no, bastaría con
 * adelantarle la fecha al teléfono para abrir una esfera atrás de otra.
 */
export function inicioDelDiaAR(ahora: Date = new Date()): string {
  return diaAR(ahora) + "T03:00:00.000Z"
}

/**
 * Qué día es hoy en Argentina, "2026-12-02".
 *
 * Se guarda con cada jugada para que la base pueda garantizar la regla de una
 * por día. No alcanza con chequearlo en el código: dos pestañas tocando a la
 * vez pasan las dos, porque ninguna llegó a ver la jugada de la otra.
 */
export function diaAR(ahora: Date = new Date()): string {
  return arPartsFromUtc(ahora).dateStr
}

/** El arranque de verdad: medianoche del 1 de diciembre en Argentina. */
export const ARRANQUE_ISO = PRIMER_DIA + "T03:00:00.000Z"

/**
 * Premios con stock limitado: `{ número de premio: cuántas veces puede salir }`.
 *
 * El kit de regalo son 4 kits de verdad, que se acaban. Cuando se repartieron
 * los 4, ese premio sale del bolillero y el sorteo sigue con los otros 23.
 */
export const CUPOS: Readonly<Record<number, number>> = {
  3: 4, // "Reservá un tratamiento y llevate un kit de regalo"
}

export type Premio = { id: number; texto: string }

/**
 * Las 24 promociones, como las escribió Leri (30 de noviembre de 2026).
 *
 * Se corrigieron sólo tildes y puntuación; ni una palabra más. El número es un
 * identificador interno: NO es el día en que sale ni el orden en que se
 * reparten — la sorpresa se sortea.
 */
export const PREMIOS: readonly Premio[] = [
  { id: 1, texto: "Un facial a $30.000." },
  { id: 2, texto: "Traé a una amiga nueva y pagan $30.000 cada una por su facial." },
  { id: 3, texto: "Reservá un tratamiento y llevate un kit de regalo." },
  { id: 4, texto: "Con tu facial, tenés una sesión de presoterapia de regalo." },
  { id: 5, texto: "Tenés un 2x1 en Recovery (recuperación y relajación muscular)." },
  { id: 6, texto: "2x1 en Radiofrecuencia facial." },
  { id: 7, texto: "25% de descuento en Radiofrecuencia." },
  { id: 8, texto: "15% de descuento en Vela Slim + Vela Up (paquete)." },
  { id: 9, texto: "15% de descuento en un pack de Depi definitiva." },
  { id: 10, texto: "Limpieza de espalda + peeling: $40.000." },
  { id: 11, texto: "25% de descuento en Oxígeno + radiofrecuencia." },
  {
    id: 12,
    texto: "Con tu facial, tenés de regalo la aplicación de exosomas nacionales con Dermapen.",
  },
  { id: 13, texto: "Tenés la zona de Vela Up a $10.000." },
  { id: 14, texto: "15% de descuento en Bronceado sin sol." },
  { id: 15, texto: "15% de descuento en Masajes corporales." },
  { id: 16, texto: "Dermapen hidratante a $35.000." },
  { id: 17, texto: "Con tu facial, tenés de regalo una sesión de Vela Up." },
  { id: 18, texto: "15% de descuento en un pack de dos faciales." },
  { id: 19, texto: "15% de descuento en Vela Slim por una zona." },
  { id: 20, texto: "25% de descuento en un pack corporal." },
  { id: 21, texto: "20% de descuento en una sesión de presoterapia." },
  { id: 22, texto: "15% de descuento en un pack de electrodos." },
  { id: 23, texto: "30% de descuento en Masajes + presoterapia." },
  { id: 24, texto: "15% de descuento en un pack de Vela Up." },
] as const

export function premioPorId(id: number): Premio | null {
  return PREMIOS.find((p) => p.id === id) ?? null
}

export type EstadoCalendario =
  | "antes" // todavía no arrancó
  | "abierto" // se puede elegir
  | "solo-canje" // ya no se elige, pero el premio sigue valiendo
  | "terminado" // se acabó

/** En qué momento del calendario estamos, en hora argentina. */
export function estadoCalendario(ahora: Date = new Date()): EstadoCalendario {
  const hoy = arPartsFromUtc(ahora).dateStr
  if (hoy < PRIMER_DIA) return "antes"
  if (hoy <= ULTIMO_DIA_ELECCION) return "abierto"
  if (hoy <= ULTIMO_DIA_CANJE) return "solo-canje"
  return "terminado"
}

/**
 * El árbol: en qué orden se dibujan las esferas (filas de 1, 2, 3, 4, 5 y 6)
 * y los tres regalos del pie.
 *
 * Van EN ORDEN, de la 1 a la 24, leyendo como se lee: de arriba abajo y de
 * izquierda a derecha. Primero estaban salteadas, para que pareciera un árbol
 * decorado y no una tabla, y la usuaria lo leyó como un error — tenía razón:
 * un calendario de adviento con los números desordenados parece roto, y la
 * clienta que busca "su" número se pierde. La regla de qué se puede abrir no
 * mira esto para nada.
 */
export const FILAS_DEL_ARBOL: readonly (readonly number[])[] = [
  [1],
  [2, 3],
  [4, 5, 6],
  [7, 8, 9, 10],
  [11, 12, 13, 14, 15],
  [16, 17, 18, 19, 20, 21],
]
export const REGALOS_DEL_ARBOL: readonly number[] = [22, 23, 24]

/**
 * Sortea una sorpresa. Todas las que están en el bolillero tienen la misma
 * chance.
 *
 * `agotados` son los premios con cupo que ya se repartieron del todo: el kit
 * de regalo, que son 4 kits de verdad.
 *
 * `yaTiene` son los premios que esa clienta ya ganó otros días. Desde que abre
 * una esfera por día puede juntar varias, y repetirle una no le sirve: el
 * código vale una sola vez igual.
 */
export function sortearPremio(
  azar: () => number = Math.random,
  agotados: ReadonlySet<number> = new Set(),
  yaTiene: ReadonlySet<number> = new Set()
): Premio {
  const disponibles = PREMIOS.filter((p) => !agotados.has(p.id))
  const nuevos = disponibles.filter((p) => !yaTiene.has(p.id))
  // Tres escalones, en este orden:
  //
  //  1. Lo que esa clienta todavía no tiene. Un código repetido no le sirve
  //     —lo usa una vez— y encima parece que el juego falla.
  //  2. Si ya los juntó todos, repite. Es inevitable: con el kit agotado
  //     quedan 23 promos distintas, así que la que viene los 24 días no puede
  //     recibir 24 cosas diferentes. Mejor repetir que dejarla sin nada.
  //  3. Lo que nunca se cruza es un premio AGOTADO: los 4 kits son 4 kits.
  //     Sólo se tocarían los 24 si se agotara todo, que hoy no puede pasar.
  const lista = nuevos.length ? nuevos : disponibles.length ? disponibles : PREMIOS
  const i = Math.floor(azar() * lista.length)
  // Math.random() nunca devuelve 1, pero si alguien pasa su propio azar no se
  // va a caer por un borde.
  return lista[Math.min(Math.max(i, 0), lista.length - 1)]
}

// Sin I, O, 0 ni 1: el código se dicta por teléfono y se lee de una captura.
const LETRAS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"

/** Un código corto para que la clienta lo muestre y Leri lo busque. */
export function generarCodigo(casillero: number, azar: () => number = Math.random): string {
  let cola = ""
  for (let i = 0; i < 4; i++) cola += LETRAS[Math.floor(azar() * LETRAS.length) % LETRAS.length]
  return "ADV-" + casillero + cola
}

export type TelefonoOk = { ok: true; clave: string; lindo: string }
export type TelefonoMal = { ok: false; motivo: string }

/**
 * El teléfono es la llave de "una sorpresa por día", así que acá la cuenta
 * se hace bien y se exige un celular argentino completo.
 *
 * No se usa `normalizeArPhone` (la de las reservas): es a propósito permisiva y
 * se equivoca con dos formas que la gente escribe todo el tiempo — "011
 * 2345-6789" le borra la característica y "15 1234-5678" arma un número que no
 * existe. En una reserva eso se nota enseguida (hay alguien del otro lado); acá
 * el contacto se perdería en silencio, que es justo lo contrario de lo que
 * busca esta acción. Tampoco se la corrige: de ella dependen las reservas y los
 * mails de todo el sitio.
 */
export function telefonoParaAdviento(raw: string): TelefonoOk | TelefonoMal {
  const d = soloDigitos(raw)
  if (!d) return { ok: false, motivo: "Escribí tu celular." }
  // Ninguna característica argentina empieza con 15: eso es el viejo prefijo de
  // celular y, solo, no dice de qué ciudad es.
  if (d.length === 10 && d.startsWith("15"))
    return { ok: false, motivo: "Falta la característica: en vez del 15, poné 11 (o la de tu ciudad)." }
  if (d.length !== 10)
    return {
      ok: false,
      motivo: "Fijate el número: va la característica sin el 0 y el celular sin el 15 (son 10 dígitos).",
    }
  return { ok: true, clave: "+549" + d, lindo: telefonoLindo(d) }
}

/**
 * Los 10 dígitos de un celular argentino, o "" si no se puede. Es la cuenta que
 * convierte todas las formas de escribir el mismo número en una sola.
 */
function soloDigitos(raw: string): string {
  let d = (raw ?? "").replace(/\D/g, "")
  if (!d) return ""
  if (d.startsWith("00")) d = d.slice(2) // salió marcado como del exterior
  if (d.startsWith("54")) d = d.slice(2) // país
  if (d.length === 11 && d.startsWith("9")) d = d.slice(1) // el 9 de celular
  if (d.startsWith("0")) d = d.slice(1) // el 0 de larga distancia
  // El viejo 15 metido entre la característica y el número: "11 15 2345-6789".
  if (d.length === 12) {
    for (const car of [2, 3, 4]) {
      if (d.slice(car, car + 2) === "15") {
        d = d.slice(0, car) + d.slice(car + 2)
        break
      }
    }
  }
  return d
}

/**
 * La llave con la que se compara un celular contra otro, venga de donde venga
 * (del calendario o de la ficha de una clienta). UNA sola cuenta: si hubiera
 * dos copias, el día que alguien toque una, el panel empezaría a decir "nueva"
 * de clientas de siempre y nadie se daría cuenta.
 */
export function clavePorTelefono(raw: string | null | undefined): string | null {
  const d = soloDigitos(raw ?? "")
  return d.length === 10 ? "+549" + d : null
}

/**
 * Para mostrar. SÓLO se separa la característica cuando es segura (11, el AMBA):
 * adivinarla con los demás sale mal — un número de Zárate (3487) se veía como
 * "+54 9 348 7654-321", y en la pantalla que pregunta "¿te escribimos acá?" eso
 * hace que la persona conteste que no.
 */
export function telefonoLindo(nacional: string): string {
  if (nacional.length !== 10) return "+54 9 " + nacional
  if (nacional.startsWith("11"))
    return `+54 9 11 ${nacional.slice(2, 6)}-${nacional.slice(6)}`
  return `+54 9 ${nacional.slice(0, 4)} ${nacional.slice(4, 7)} ${nacional.slice(7)}`
}

/**
 * Un solo campo "Nombre y apellido" (en el celular, dos campos es un campo de
 * más): la primera palabra es el nombre y el resto el apellido.
 */
export function partirNombre(raw: string): { nombre: string; apellido: string } | null {
  const partes = (raw ?? "").trim().split(/\s+/).filter(Boolean)
  if (partes.length < 2) return null
  if (partes.some((p) => p.length > 40)) return null
  const nombre = partes[0]
  const apellido = partes.slice(1).join(" ")
  if (nombre.length < 2 || apellido.length < 2) return null
  return { nombre, apellido: apellido.slice(0, 80) }
}

/** El mensaje que la clienta le manda a Leri, ya escrito. */
export function mensajeParaLeri(args: {
  nombre: string
  apellido: string
  casillero: number
  premio: string
  codigo: string
}): string {
  const quien = `${args.nombre} ${args.apellido}`.trim()
  return (
    `¡Hola Leri! Soy ${quien}. En el Calendario de Adviento me tocó el número ` +
    `${args.casillero}: "${args.premio}". Mi código es ${args.codigo}. Quiero reservar.`
  )
}

/** El link que abre el chat del salón con ese mensaje adentro. */
export function linkParaLeri(args: {
  nombre: string
  apellido: string
  casillero: number
  premio: string
  codigo: string
}): string {
  return whatsappLink(mensajeParaLeri(args))
}
