"use client"

import { useEffect, useRef, useState } from "react"
import { FILAS_DEL_ARBOL, REGALOS_DEL_ARBOL, ULTIMO_DIA_CANJE } from "@/lib/servicios/adviento"
import { entrar, jugar, type Sorpresa } from "./actions"

/**
 * El recorrido: primero los datos, después la esfera, después la sorpresa.
 *
 * Los datos van ANTES de elegir a propósito: con el celular el servidor sabe
 * qué esferas ya abrió esa clienta (para tacharlas) y si hoy ya jugó. También
 * es el camino para volver a ver los códigos después del 24.
 */

type Paso =
  | { tipo: "datos" }
  | { tipo: "confirmar" }
  | { tipo: "elegir" }
  | { tipo: "sorpresa"; sorpresa: Sorpresa; yaLaTenia: boolean }

/** Lo que el servidor sabe de ese celular. Se arma al entrar. */
type Datos = {
  nombre: string
  apellido: string
  telefonoLindo: string
  sorpresas: Sorpresa[]
  abiertas: number[]
  yaJugoHoy: boolean
}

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
  const [datos, setDatos] = useState<Datos | null>(null)
  // El "atrás" del teléfono tiene que retroceder UN paso, no sacarte de la
  // página (mismo criterio que el asistente de reserva). Cada paso deja una
  // marca en el historial y la flecha vuelve al anterior. `datos` no viaja en
  // el historial: vive en memoria y sobrevive a la flecha.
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
  const [copiado, setCopiado] = useState<string | null>(null)

  async function copiar(texto: string) {
    try {
      await navigator.clipboard.writeText(texto)
      setCopiado(texto)
      setTimeout(() => setCopiado(null), 2000)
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
      if (!r.ok) {
        setError(r.error)
        return
      }
      const d: Datos = {
        nombre: r.nombre,
        apellido: r.apellido,
        telefonoLindo: r.telefono,
        sorpresas: r.sorpresas,
        abiertas: r.abiertas,
        yaJugoHoy: r.yaJugoHoy,
      }
      setDatos(d)
      // La primera vez se confirma el número (después ya no: si llegó hasta acá
      // con esferas abiertas, el número está bien). Si hoy ya jugó, va derecho a
      // la última, que es la de hoy.
      if (d.yaJugoHoy && d.sorpresas.length > 0)
        setPaso({ tipo: "sorpresa", sorpresa: d.sorpresas[0], yaLaTenia: true })
      else if (d.sorpresas.length > 0) setPaso({ tipo: "elegir" })
      else setPaso({ tipo: "confirmar" })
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
      if (!r.ok) {
        setError(r.error)
        return
      }
      // Lo que acaba de pasar cambia lo que el árbol puede ofrecer: esa esfera
      // queda abierta y, si fue nueva, hoy ya no abre otra.
      setDatos((d) =>
        d === null
          ? d
          : {
              ...d,
              sorpresas: r.yaLaTenia ? d.sorpresas : [r.sorpresa, ...d.sorpresas],
              abiertas: d.abiertas.includes(r.sorpresa.casillero)
                ? d.abiertas
                : [...d.abiertas, r.sorpresa.casillero],
              yaJugoHoy: d.yaJugoHoy || !r.yaLaTenia,
            }
      )
      setPaso({ tipo: "sorpresa", sorpresa: r.sorpresa, yaLaTenia: r.yaLaTenia })
    } catch {
      setError("No pude conectarme. Probá de nuevo en un ratito.")
    } finally {
      setCargando(false)
    }
  }

  /** Las otras que ya tiene guardadas, para que no se le pierdan los códigos. */
  function listaDeSorpresas(menos?: number) {
    const otras = (datos?.sorpresas ?? []).filter((s) => s.casillero !== menos)
    if (otras.length === 0) return null
    return (
      <div className="adv__lista">
        <span className="adv__kicker">
          {otras.length === 1 ? "Tu otra sorpresa" : `Tus otras ${otras.length} sorpresas`}
        </span>
        <ul>
          {otras.map((s) => (
            <li key={s.casillero}>
              <strong>{s.casillero}</strong>
              <span>
                {s.premio}
                <br />
                <button className="adv__copiar" type="button" onClick={() => copiar(s.codigo)}>
                  {copiado === s.codigo ? "¡Copiado!" : s.codigo}
                </button>
              </span>
            </li>
          ))}
        </ul>
      </div>
    )
  }

  // ── Paso 3: la sorpresa ────────────────────────────────────────────────
  if (paso.tipo === "sorpresa") {
    const s = paso.sorpresa
    const puedeSeguir = puedeElegir && datos !== null && !datos.yaJugoHoy
    return (
      <div className="adv__card">
        <div className="adv__prize">
          <span className="adv__kicker">{paso.yaLaTenia ? "Tu sorpresa" : "Abriste la esfera"}</span>
          <span className="adv__prize-num">{s.casillero}</span>
          <p className="adv__prize-text">{s.premio}</p>
        </div>

        {/* Si la sorpresa ya estaba guardada, hay que DECIRLO. Si no, parece
            que el sorteo está trucado: la persona vuelve a entrar, le sale lo
            mismo y concluye que el número manda. Y lo que pasó es lo
            contrario — la reconocimos por el celular. */}
        {paso.yaLaTenia && (
          <p className="adv__nota">
            Esta esfera ya la habías abierto, así que es la misma sorpresa: cada esfera se abre una
            sola vez.{" "}
            {puedeSeguir
              ? "Hoy todavía te queda una por abrir."
              : puedeElegir
                ? "Mañana podés abrir otra."
                : ""}
          </p>
        )}

        <div className="adv__code">
          <span>{s.codigo}</span>
          <button className="adv__copiar" type="button" onClick={() => copiar(s.codigo)}>
            {copiado === s.codigo ? "¡Copiado!" : "Copiar"}
          </button>
        </div>

        <a className="adv__btn adv__btn--wa" href={s.link} target="_blank" rel="noopener noreferrer">
          Contarle a Leri por WhatsApp
        </a>

        {puedeSeguir ? (
          <button className="adv__btn adv__btn--ghost" type="button" onClick={() => setPaso({ tipo: "elegir" })}>
            Elegir otra esfera
          </button>
        ) : (
          <a className="adv__btn adv__btn--ghost" href="/reserva" target="_blank" rel="noopener">
            Ver turnos disponibles
          </a>
        )}

        {!paso.yaLaTenia && puedeElegir && (
          <p className="adv__nota">Volvé mañana y abrí otra esfera. Una por día, hasta el 24.</p>
        )}

        <p className="adv__fine">
          {s.nombre}, mostrale este código a Leri. Lo podés usar hasta el {ULTIMO_DIA_CANJE.slice(8)} de
          diciembre.
        </p>

        {listaDeSorpresas(s.casillero)}
      </div>
    )
  }

  // ── Paso 2b: elegir la esfera ──────────────────────────────────────────
  if (paso.tipo === "elegir") {
    // Las 24 están abiertas para todas: ninguna se reserva entre personas, la
    // esfera no decide el premio. Lo único tachado son LAS SUYAS, las que esta
    // clienta ya abrió otros días.
    const abiertas = new Set(datos?.abiertas ?? [])
    const esferas = (n: number, regalo: boolean) => {
      const mia = abiertas.has(n)
      return (
        <button
          key={n}
          type="button"
          className={
            (regalo ? "adv__gift" : `adv__door ${TONOS[TONO_DE[n - 1] ?? 0]}`) +
            (mia ? " adv__door--mia" : "")
          }
          onClick={() => elegir(n)}
          disabled={cargando}
          aria-label={mia ? `La esfera ${n}, que ya abriste` : `Abrir la esfera ${n}`}
          title={mia ? "Ya la abriste" : undefined}
        >
          <span>{n}</span>
        </button>
      )
    }

    return (
      <>
        <p className="adv__sub" style={{ textAlign: "center" }}>
          {cargando
            ? "Abriendo tu sorpresa…"
            : abiertas.size > 0
              ? "Tocá una de las que todavía no abriste. Las tuyas están marcadas."
              : "Tocá la esfera que más te guste. Hoy abrís una."}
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

        {listaDeSorpresas()}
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
            {datos?.nombre}, ¿te escribimos al <strong>{datos?.telefonoLindo}</strong>?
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
          La elección cerró el 24 de diciembre. Si jugaste, poné tu celular y te muestro tus
          sorpresas: las podés usar hasta el {ULTIMO_DIA_CANJE.slice(8)} de diciembre.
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
        {cargando ? "Un segundo…" : puedeElegir ? "Elegir mi esfera" : "Ver mis sorpresas"}
      </button>

      <p className="adv__fine">
        Al jugar aceptás que By Leri Vendler te escriba por este premio. Mirá cómo cuidamos tus datos
        en <a href="/privacidad">privacidad</a>.
      </p>
    </form>
  )
}
