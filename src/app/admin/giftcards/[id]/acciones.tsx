"use client"

import { useState, useTransition } from "react"
import { marcarItemUsado, anularGiftcard, reactivarGiftcard } from "../actions"

const ROJO = "#a2454f"

type Resultado = { ok: boolean; error?: string }

/** El error se muestra siempre que venga, aunque `ok` sea true. */
function mensaje(r: Resultado): string | null {
  return r.error ?? (r.ok ? null : "No se pudo.")
}

/** "Marcar usado" / "Deshacer" de un tratamiento. */
export function BotonUsado({ itemId, usado }: { itemId: string; usado: boolean }) {
  const [pendiente, empezar] = useTransition()
  const [error, setError] = useState<string | null>(null)

  return (
    <span style={{ display: "inline-flex", flexDirection: "column", gap: 4, alignItems: "flex-end" }}>
      <button
        type="button"
        className={`adm-btn ${usado ? "adm-btn--ghost" : "adm-btn--primary"}`}
        disabled={pendiente}
        onClick={() =>
          empezar(async () => {
            setError(null)
            try {
              setError(mensaje(await marcarItemUsado(itemId, !usado)))
            } catch {
              setError("No se pudo. Probá de nuevo.")
            }
          })
        }
      >
        {pendiente ? "Guardando…" : usado ? "Deshacer" : "Marcar usado"}
      </button>
      {error && <span style={{ fontSize: 12, color: ROJO, maxWidth: 240, textAlign: "right" }}>{error}</span>}
    </span>
  )
}

/** "Anular giftcard" (con confirmación) o "Reactivar". Sólo se renderiza para admin. */
export function AnularReactivar({ id, anulada }: { id: string; anulada: boolean }) {
  const [pendiente, empezar] = useTransition()
  const [error, setError] = useState<string | null>(null)
  const [confirmando, setConfirmando] = useState(false)

  function correr(accion: (id: string) => Promise<Resultado>) {
    empezar(async () => {
      setError(null)
      try {
        const r = await accion(id)
        setError(mensaje(r))
      } catch {
        setError("No se pudo. Probá de nuevo.")
      }
      setConfirmando(false)
    })
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8, alignItems: "flex-start" }}>
      {anulada ? (
        <button type="button" className="adm-btn" disabled={pendiente} onClick={() => correr(reactivarGiftcard)}>
          {pendiente ? "Reactivando…" : "Reactivar"}
        </button>
      ) : confirmando ? (
        <>
          <p className="adm-sub" style={{ margin: 0, color: ROJO }}>
            ¿Seguro? La clienta va a dejar de ver su giftcard.
          </p>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button type="button" className="adm-btn adm-btn--danger" disabled={pendiente} onClick={() => correr(anularGiftcard)}>
              {pendiente ? "Anulando…" : "Sí, anular"}
            </button>
            <button type="button" className="adm-btn adm-btn--ghost" disabled={pendiente} onClick={() => setConfirmando(false)}>
              No
            </button>
          </div>
        </>
      ) : (
        <button type="button" className="adm-btn adm-btn--ghost" onClick={() => setConfirmando(true)}>
          Anular giftcard
        </button>
      )}
      {error && <span style={{ fontSize: 12, color: ROJO }}>{error}</span>}
    </div>
  )
}
