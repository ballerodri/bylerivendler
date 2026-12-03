"use client"

import { useEffect, useRef, useState } from "react"

/**
 * Botón "Copiar link". Si el portapapeles no está (fuera de HTTPS, algunos
 * navegadores embebidos) o falla, muestra el link como texto seleccionable:
 * sin el link Leri no puede grabar la tarjeta NFC, así que nunca falla en silencio.
 */
export default function CopiarLink({ url }: { url: string }) {
  const [estado, setEstado] = useState<"quieto" | "copiado" | "manual">("quieto")
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    return () => {
      if (timer.current) clearTimeout(timer.current)
    }
  }, [])

  async function copiar() {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("sin portapapeles")
      await navigator.clipboard.writeText(url)
      setEstado("copiado")
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(() => setEstado("quieto"), 2000)
    } catch {
      setEstado("manual")
    }
  }

  return (
    <span style={{ display: "inline-flex", flexDirection: "column", gap: 6, alignItems: "flex-end" }}>
      <button type="button" className="adm-btn adm-btn--ghost" onClick={copiar}>
        {estado === "copiado" ? "¡Copiado!" : "Copiar link"}
      </button>
      {estado === "manual" && (
        <span style={{ fontSize: 12, maxWidth: 280 }}>
          <span className="adm-sub" style={{ display: "block" }}>
            No se pudo copiar solo. Seleccioná el link y copialo:
          </span>
          <input
            readOnly
            value={url}
            aria-label="Link de la giftcard"
            autoFocus
            onFocus={(e) => e.currentTarget.select()}
            className="adm-input"
            style={{ width: "100%", fontSize: 12 }}
          />
        </span>
      )}
    </span>
  )
}
