"use server"

import { headers } from "next/headers"
import { createClient } from "@supabase/supabase-js"
import { isActiveStaffSession } from "@/lib/staff"
import { flagPrendido, ADVIENTO_PRUEBA } from "@/lib/app-settings"
import {
  CAMPANA,
  CASILLEROS,
  ARRANQUE_ISO,
  inicioDelDiaAR,
  diaAR,
  CUPOS,
  estadoCalendario,
  generarCodigo,
  linkParaLeri,
  partirNombre,
  premioPorId,
  sortearPremio,
  telefonoParaAdviento,
} from "@/lib/servicios/adviento"

/**
 * El servidor del Calendario de Adviento.
 *
 * Estas funciones son PÚBLICAS: se llegan por POST directo, sin pasar por la
 * página (lo avisa la documentación de Next). Así que todo se vuelve a validar
 * acá —la fecha, el teléfono, el casillero— y el sorteo ocurre acá: si se
 * hiciera en el navegador, recargar sería volver a tirar hasta que salga el
 * premio más caro.
 */

function db() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } }
  )
}

/** ¿Se puede jugar fuera de diciembre? Sólo en prueba. */
async function enPrueba(): Promise<boolean> {
  if (await flagPrendido(ADVIENTO_PRUEBA)) return true
  return isActiveStaffSession()
}

export type Sorpresa = {
  nombre: string
  apellido: string
  casillero: number
  premio: string
  codigo: string
  link: string
}

export type Entrada =
  | {
      ok: true
      nombre: string
      apellido: string
      telefono: string
      /** Las que ya abrió, de la más nueva a la más vieja. Puede estar vacío. */
      sorpresas: Sorpresa[]
      /** Los números que ya abrió, para tacharlos en el árbol. */
      abiertas: number[]
      /** Si ya abrió una hoy, hoy no abre otra: vuelve mañana. */
      yaJugoHoy: boolean
    }
  | { ok: false; error: string }

export type Jugada = { ok: true; sorpresa: Sorpresa; yaLaTenia: boolean } | { ok: false; error: string }

/**
 * Un freno de mano para robots. Dos topes distintos, a propósito.
 *
 * En el salón (o en el wifi de un café, o detrás del CGNAT de una operadora
 * móvil) MUCHAS personas comparten una sola IP. Con un tope chico, la sexta
 * clienta que prueba el calendario en la misma sala se come un "probaste
 * muchas veces": le estaríamos diciendo tramposa a alguien que entró por
 * primera vez, en la página hecha para atraerla. Por eso mirar es casi libre y
 * lo acotado es guardar. La muralla de verdad no es esta: es que el celular es
 * único en la base.
 *
 * Vive en memoria, así que cada instancia del servidor lleva su propia cuenta.
 * Es un amortiguador, no una muralla.
 */
const TOPE_MIRAR = 60 // por IP, en 10 minutos
const TOPE_GUARDAR = 25
const VENTANA_MS = 10 * 60_000
const intentos = new Map<string, { mirar: number; guardar: number; desde: number }>()

async function demasiados(tipo: "mirar" | "guardar"): Promise<boolean> {
  const h = await headers()
  const ip = (h.get("x-forwarded-for") ?? "").split(",")[0].trim() || "sin-ip"
  const ahora = Date.now()
  let actual = intentos.get(ip)
  if (!actual || ahora - actual.desde > VENTANA_MS) {
    actual = { mirar: 0, guardar: 0, desde: ahora }
    intentos.set(ip, actual)
  }
  actual[tipo]++
  if (intentos.size > 5_000) intentos.clear()
  return actual[tipo] > (tipo === "mirar" ? TOPE_MIRAR : TOPE_GUARDAR)
}

type Fila = {
  door: number
  prize_id: number
  code: string
  created_at: string
}

/**
 * Arma la pantalla de la sorpresa.
 *
 * El nombre que sale es el que escribió QUIEN ESTÁ PREGUNTANDO, nunca el que
 * quedó guardado. Si se devolviera el guardado, cualquiera podría escribir un
 * nombre inventado con el celular de otra persona y la página le contestaría
 * con el nombre real de esa clienta: un directorio de nombres y teléfonos.
 */
function aSorpresa(f: Fila, nombre: string, apellido: string): Sorpresa {
  const premio = premioPorId(f.prize_id)
  const texto = premio?.texto ?? "Tu sorpresa (preguntale a Leri)."
  return {
    nombre,
    apellido,
    casillero: f.door,
    premio: texto,
    codigo: f.code,
    link: linkParaLeri({
      nombre,
      apellido,
      casillero: f.door,
      premio: texto,
      codigo: f.code,
    }),
  }
}

/**
 * Todas las esferas que abrió ese celular, de la más nueva a la más vieja.
 *
 * Son como mucho 24, así que entran de una: no hace falta paginar.
 */
async function jugadasDe(clave: string): Promise<Fila[]> {
  const { data, error } = await db()
    .from("advent_picks")
    .select("door, prize_id, code, created_at")
    .eq("campaign", CAMPANA)
    .eq("phone_key", clave)
    .order("created_at", { ascending: false })
    .limit(CASILLEROS)
  if (error) {
    console.error("[adviento] buscar:", error.message)
    throw new Error("No pude consultar en este momento. Probá de nuevo en un rato.")
  }
  return data ?? []
}

/** ¿Alguna de esas jugadas es de hoy? Esa es la regla de una por día. */
function jugoHoy(filas: Fila[], ahora: Date = new Date()): boolean {
  const linea = new Date(inicioDelDiaAR(ahora)).getTime()
  // Se compara como fecha, no como texto: la base devuelve "+00:00" y la línea
  // termina en "Z", así que comparar las cadenas daría cualquier cosa.
  return filas.some((f) => new Date(f.created_at).getTime() >= linea)
}

/**
 * Paso 1: los datos. Todavía no elige casillero ni se guarda nada. Devuelve en
 * qué anda ese celular: qué esferas ya abrió y si hoy ya jugó.
 */
export async function entrar(input: { nombre: string; telefono: string }): Promise<Entrada> {
  // Fuera de diciembre se juega sólo en prueba: con el interruptor del panel
  // prendido, o con sesión del panel.
  const real = estadoCalendario()
  const estado = real === "abierto" || (await enPrueba()) ? "abierto" : real
  if (estado === "antes") return { ok: false, error: "El calendario arranca el 1 de diciembre." }
  if (estado === "terminado") return { ok: false, error: "El calendario terminó el 31 de diciembre." }

  const quien = partirNombre(String(input?.nombre ?? ""))
  if (!quien) return { ok: false, error: "Poné tu nombre y tu apellido." }

  const tel = telefonoParaAdviento(String(input?.telefono ?? ""))
  if (!tel.ok) return { ok: false, error: tel.motivo }

  if (await demasiados("mirar"))
    return { ok: false, error: "Estamos recibiendo muchas consultas desde tu conexión. Probá en unos minutos." }

  const filas = await jugadasDe(tel.clave)

  if (estado === "solo-canje" && filas.length === 0)
    return {
      ok: false,
      error: "La elección cerró el 24 de diciembre. Si jugaste, poné el mismo celular para ver tus sorpresas.",
    }

  return {
    ok: true,
    nombre: quien.nombre,
    apellido: quien.apellido,
    telefono: tel.lindo,
    sorpresas: filas.map((f) => aSorpresa(f, quien.nombre, quien.apellido)),
    abiertas: filas.map((f) => f.door),
    // Después del 24 ya no se elige: se trata como "hoy no abre ninguna".
    yaJugoHoy: estado !== "abierto" || jugoHoy(filas),
  }
}

/** Paso 2: eligió un casillero. Acá se sortea y se guarda, todo de una. */
export async function jugar(input: {
  nombre: string
  telefono: string
  casillero: number
  novedades: boolean
}): Promise<Jugada> {
  if (estadoCalendario() !== "abierto" && !(await enPrueba()))
    return { ok: false, error: "El calendario no está abierto en este momento." }

  const quien = partirNombre(String(input?.nombre ?? ""))
  if (!quien) return { ok: false, error: "Poné tu nombre y tu apellido." }

  const tel = telefonoParaAdviento(String(input?.telefono ?? ""))
  if (!tel.ok) return { ok: false, error: tel.motivo }

  const casillero = Math.trunc(Number(input?.casillero))
  if (!Number.isFinite(casillero) || casillero < 1 || casillero > CASILLEROS)
    return { ok: false, error: "Ese casillero no existe." }

  // Cualquier esfera de las que le quedan, una por día. Las esferas no se
  // reservan ENTRE personas (no deciden el premio, así que tacharlas sólo
  // limitaría a 24 las clientas de todo diciembre), pero sí por persona: cada
  // una abre cada esfera una sola vez. Los dos límites se chequean abajo, y el
  // de la esfera lo garantiza además el índice único de la base — ése es el que
  // no se esquiva ni con dos pestañas a la vez.
  if (await demasiados("guardar"))
    return { ok: false, error: "Estamos recibiendo muchas jugadas desde tu conexión. Probá en unos minutos." }

  const filas = await jugadasDe(tel.clave)

  // Esa esfera ya la abrió: se le muestra la misma, sin sortear de nuevo. Pasa
  // con el doble toque y con el "atrás" del teléfono, y no tiene que castigar.
  const misma = filas.find((f) => f.door === casillero)
  if (misma) return { ok: true, sorpresa: aSorpresa(misma, quien.nombre, quien.apellido), yaLaTenia: true }

  // Una por día. Los días NO se acumulan: la que no entró ayer no abre dos hoy,
  // ayer lo perdió. Es la regla de un calendario de adviento.
  if (jugoHoy(filas))
    return { ok: false, error: "Hoy ya abriste tu esfera. Volvé mañana y abrí otra." }

  // El sorteo: acá, en el servidor, una sola vez, y sin los premios que ya se
  // agotaron. Sólo cuentan las jugadas de diciembre: las pruebas del salón no
  // tienen que gastar los 4 kits antes de que empiece.
  const agotados = new Set<number>()
  for (const [idTexto, cupo] of Object.entries(CUPOS)) {
    const id = Number(idTexto)
    const { count, error: errCupo } = await db()
      .from("advent_picks")
      .select("id", { count: "exact", head: true })
      .eq("campaign", CAMPANA)
      .eq("prize_id", id)
      .gte("created_at", ARRANQUE_ISO)
    // Si no se puede contar, se saca del bolillero: mejor no entregarlo que
    // entregar de más algo que es un stock real.
    if (errCupo || (count ?? 0) >= cupo) agotados.add(id)
  }
  // Y sin repetirle lo que ya ganó otros días: un código repetido lo usa una
  // sola vez igual, así que no le suma nada. Si ya los juntó todos, el sorteo
  // repite (es inevitable: con el kit agotado hay 23 promos distintas y hasta
  // 24 días para jugar), pero nunca entrega un agotado.
  const premio = sortearPremio(Math.random, agotados, new Set(filas.map((f) => f.prize_id)))

  // El código podría chocar con uno ya dado (la base no deja repetirlo):
  // se reintenta con otro.
  for (let intento = 0; intento < 5; intento++) {
    const codigo = generarCodigo(casillero)
    const { data, error } = await db()
      .from("advent_picks")
      .insert({
        campaign: CAMPANA,
        first_name: quien.nombre,
        last_name: quien.apellido,
        phone: String(input?.telefono ?? "").trim().slice(0, 40),
        phone_key: tel.clave,
        marketing_consent: !!input?.novedades,
        door: casillero,
        prize_id: premio.id,
        code: codigo,
        // El día argentino, para que el candado de "una por día" lo tenga la
        // base y no sólo el chequeo de más arriba.
        ar_day: diaAR(),
      })
      .select("door, prize_id, code, created_at")
      .single<Fila>()

    if (!error && data)
      return { ok: true, sorpresa: aSorpresa(data, quien.nombre, quien.apellido), yaLaTenia: false }

    // 23505 = algo único se repitió. Puede ser la esfera, el día o el código, y
    // cada uno se contesta distinto. Pasa cuando tocó dos veces en el mismo
    // instante desde dos pestañas: ninguna de las dos alcanzó a ver la jugada
    // de la otra, así que el candado de la base es el que decide.
    if (error?.code === "23505") {
      const ahora = await jugadasDe(tel.clave)
      const esaEsfera = ahora.find((f) => f.door === casillero)
      if (esaEsfera)
        return { ok: true, sorpresa: aSorpresa(esaEsfera, quien.nombre, quien.apellido), yaLaTenia: true }
      if (jugoHoy(ahora))
        return { ok: false, error: "Hoy ya abriste tu esfera. Volvé mañana y abrí otra." }
      continue // fue el código: otro intento
    }

    console.error("[adviento] insert:", error?.message)
    return { ok: false, error: "No pude guardar tu jugada. Probá de nuevo en un rato." }
  }

  return { ok: false, error: "No pude guardar tu jugada. Probá de nuevo en un rato." }
}
