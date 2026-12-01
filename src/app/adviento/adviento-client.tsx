"use client"

import { useEffect, useRef, useState } from "react"
import { FILAS_DEL_ARBOL, REGALOS_DEL_ARBOL, ULTIMO_DIA_CANJE } from "@/lib/servicios/adviento"
import { entrar, jugar, type Sorpresa } from "./actions"

/**
 * El recorrido: primero los datos, después el casillero, después la sorpresa.
 *
 * Los datos van ANTES de elegir a propósito: así, si esa persona ya jugó, se le
 * muestra su sorpresa de una en vez de dejarla elegir un número que no va a
 * poder usar. También es el camino para volver a ver el premio después del 24.
 */

type Paso =
  | { tipo: "datos" }
  | { tipo: "confirmar"; nombre: string; apellido: string; telefonoLindo: string }
  | { tipo: "elegir" }
  | { tipo: "sorpresa"; sorpresa: Sorpresa; yaLaTenia: boolean; tocado?: number }

const TONOS = ["adv__door--a", "adv__door--b", "adv__door--c", "adv__door--d"]

/**
 * Qué tono lleva cada esfera, de la 1 a la 21 (las 22, 23 y 24 son los
 * regalos del pie y tienen el suyo).
 *
 * Elegidos a mano. Calcularlo con `n % 4` es más corto, pero con los números
 * en orden pinta diagonales perfectas y el árbol se ve como una tabla. Acá no
 * hay dos vecinas del mismo color y las repeticiones caen salteadas.
 */
const TONO_DE = [
  1, // 1
  3, 0, // 2-3
  2, 1, 3, // 4-6
  0, 3, 2, 1, // 7-10
  1, 2, 0, 3, 2, // 11-15
  3, 0, 1, 2, 0, 3, // 16-21
]

export default function AdvientoClient({ puedeElegir }: { puedeElegir: boolean }) {
  const [paso, setPaso] = useState<Paso>({ tipo: "datos" })
  // El "atrás" del teléfono tiene que retroceder UN paso, no sacarte de la
  // página (mismo criterio que el asistente de reserva). Cada paso deja una
  // marca en el historial y la flecha vuelve al anterior.
  const volviendo = useRef(false)
  useEffect(() => {
    const alVolver = (e: PopStateEvent) => {
      const previo = (e.state as { advPaso?: Paso } | null)?.advPaso
      volviendo.current = true
      setPaso(previo ?? { tipo: "datos" })
    }
    window.addEventListener("popstate", alVolver)
    return () => window.removeEventListener("popstate", alVolver)
  }, [])
  useEffect(() => {
    if (volviendo.current) {
      volviendo.current = false
      return
    }
    if (paso.tipo === "datos") window.history.replaceState({ advPaso: paso }, "")
    else window.history.pushState({ advPaso: paso }, "")
  }, [paso])
  const [nombre, setNombre] = useState("")
  const [telefono, setTelefono] = useState("")
  const [novedades, setNovedades] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [cargando, setCargando] = useState(false)
  const [copiado, setCopiado] = useState(false)

  async function copiar(texto: string) {
    try {
      await navigator.clipboard.writeText(texto)
      setCopiado(true)
      setTimeout(() => setCopiado(false), 2000)
    } catch {
      // Sin permiso de portapapeles no pasa nada: el código está a la vista.
    }
  }

  async function mandarDatos(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    setCargando(true)
    try {
      const r = await entrar({ nombre, telefono })
      if (!r.ok) setError(r.error)
      else if (r.estado === "ya-jugo") setPaso({ tipo: "sorpresa", sorpresa: r.sorpresa, yaLaTenia: true })
      else setPaso({ tipo: "confirmar", nombre: r.nombre, apellido: r.apellido, telefonoLindo: r.telefono })
    } catch {
      setError("No pude conectarme. Probá de nuevo en un ratito.")
    } finally {
      setCargando(false)
    }
  }

  async function elegir(casillero: number) {
    setError(null)
    setCargando(true)
    try {
      const r = await jugar({ nombre, telefono, casillero, novedades })
      if (!r.ok) setError(r.error)
      else setPaso({ tipo: "sorpresa", sorpresa: r.sorpresa, yaLaTenia: r.yaLaTenia, tocado: casillero })
    } catch {
      setError("No pude conectarme. Probá de nuevo en un ratito.")
    } finally {
      setCargando(false)
    }
  }

  // ── Paso 3: la sorpresa ────────────────────────────────────────────────
  if (paso.tipo === "sorpresa") {
    const s = paso.sorpresa
    const otroNumero = paso.tocado !== undefined && paso.tocado !== s.casillero
    return (
      <div className="adv__card">
        <div className="adv__prize">
          <span className="adv__kicker">{paso.yaLaTenia ? "Tu sorpresa" : "Abriste la esfera"}</span>
          <span className="adv__prize-num">{s.casillero}</span>
          <p className="adv__prize-text">{s.premio}</p>
        </div>

        {/* Si la sorpresa ya estaba guardada, hay que DECIRLO. Si no, parece
            que el sorteo está trucado: la persona vuelve a entrar con otro
            nombre, le sale lo mismo y concluye que el número manda. Y lo que
            pasó es lo contrario — la reconocimos por el celular. */}
        {paso.yaLaTenia && (
          <p className="adv__nota">
            {otroNumero
              ? `Tocaste la ${paso.tocado}, pero con este celular ya se había abierto la ${s.casillero}.`
              : `Con este celular ya se había abierto la esfera ${s.casillero}.`}{" "}
            Es <strong>una sorpresa por persona</strong>, así que esta sigue siendo la tuya. No se
            vuelve a sortear.
          </p>
        )}

        <div className="adv__code">
          <span>{s.codigo}</span>
          <button className="adv__copiar" type="button" onClick={() => copiar(s.codigo)}>
            {copiado ? "¡Copiado!" : "Copiar"}
          </button>
        </div>

        <a className="adv__btn adv__btn--wa" href={s.link} target="_blank" rel="noopener noreferrer">
          Contarle a Leri por WhatsApp
        </a>
        <a className="adv__btn adv__btn--ghost" href="/reserva" target="_blank" rel="noopener">
          Ver turnos disponibles
        </a>

        <p className="adv__fine">
          {s.nombre}, mostrale este código a Leri. Lo podés usar hasta el 31 de diciembre, y es una
          sorpresa por persona.
        </p>
      </div>
    )
  }

  // ── Paso 2b: elegir el casillero ───────────────────────────────────────
  if (paso.tipo === "elegir") {
    // Las 24 están abiertas siempre. Ninguna se reserva: la esfera no decide
    // el premio (se sortea), así que tacharlas no repartiría mejor nada — sólo
    // dejaría afuera a la clienta número 25.
    const esferas = (n: number, regalo: boolean) => (
      <button
        key={n}
        type="button"
        className={regalo ? "adv__gift" : `adv__door ${TONOS[TONO_DE[n - 1] ?? 0]}`}
        onClick={() => elegir(n)}
        disabled={cargando}
        aria-label={`Abrir la esfera ${n}`}
      >
        <span>{n}</span>
      </button>
    )

    return (
      <>
        <p className="adv__sub" style={{ textAlign: "center" }}>
          {cargando ? "Abriendo tu sorpresa…" : "Tocá la esfera que más te guste. Abrís una sola."}
        </p>
        {error && (
          <p className="adv__error" role="alert">
            {error}
          </p>
        )}

        <div className="adv__arbol">
          <svg className="adv__estrella" viewBox="0 0 24 24" aria-hidden="true">
            <path
              fill="currentColor"
              d="M12 2.5l2.7 6.1 6.6.6-5 4.4 1.5 6.5L12 16.7l-5.8 3.4 1.5-6.5-5-4.4 6.6-.6z"
            />
          </svg>
          {FILAS_DEL_ARBOL.map((fila, i) => (
            <div className="adv__fila" key={i}>
              {fila.map((n) => esferas(n, false))}
            </div>
          ))}
          <div className="adv__regalos">{REGALOS_DEL_ARBOL.map((n) => esferas(n, true))}</div>
        </div>
      </>
    )
  }

  // ── Paso 2a: confirmar el teléfono ─────────────────────────────────────
  if (paso.tipo === "confirmar") {
    return (
      <div className="adv__card">
        <div className="adv__prize">
          <span className="adv__kicker">Antes de abrir</span>
          <p className="adv__prize-text">
            {paso.nombre}, ¿te escribimos al <strong>{paso.telefonoLindo}</strong>?
          </p>
        </div>
        <p className="adv__fine">
          Si está mal, Leri no te va a poder contactar y la sorpresa queda tomada igual.
        </p>
        {error && (
          <p className="adv__error" role="alert">
            {error}
          </p>
        )}
        <button className="adv__btn" type="button" onClick={() => setPaso({ tipo: "elegir" })}>
          Sí, es mi número
        </button>
        <button
          className="adv__btn adv__btn--ghost"
          type="button"
          onClick={() => setPaso({ tipo: "datos" })}
        >
          Corregirlo
        </button>
      </div>
    )
  }

  // ── Paso 1: los datos ──────────────────────────────────────────────────
  return (
    <form className="adv__card" onSubmit={mandarDatos}>
      {!puedeElegir && (
        <p className="adv__fine">
          La elección cerró el 24 de diciembre. Si ya jugaste, poné tu celular y te muestro tu
          sorpresa: la podés usar hasta el {ULTIMO_DIA_CANJE.slice(8)} de diciembre.
        </p>
      )}

      <div className="adv__field">
        <label htmlFor="adv-nombre">Nombre y apellido</label>
        <input
          id="adv-nombre"
          type="text"
          autoComplete="name"
          value={nombre}
          onChange={(e) => setNombre(e.target.value)}
          placeholder="María Pérez"
          required
        />
      </div>

      <div className="adv__field">
        <label htmlFor="adv-tel">Celular</label>
        <input
          id="adv-tel"
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          value={telefono}
          onChange={(e) => setTelefono(e.target.value)}
          placeholder="11 2345-6789"
          required
        />
      </div>

      {puedeElegir && (
        <label className="adv__check">
          <input type="checkbox" checked={novedades} onChange={(e) => setNovedades(e.target.checked)} />
          <span>Quiero recibir novedades y promos de By Leri Vendler.</span>
        </label>
      )}

      {error && (
        <p className="adv__error" role="alert">
          {error}
        </p>
      )}

      <button className="adv__btn" type="submit" disabled={cargando}>
        {cargando ? "Un segundo…" : puedeElegir ? "Elegir mi esfera" : "Ver mi sorpresa"}
      </button>

      <p className="adv__fine">
        Al jugar aceptás que By Leri Vendler te escriba por este premio. Mirá cómo cuidamos tus datos
        en <a href="/privacidad">privacidad</a>.
      </p>
    </form>
  )
}
