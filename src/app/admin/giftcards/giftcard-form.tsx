"use client"

import { useState, useTransition } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { crearGiftcard, editarGiftcard, type GiftcardInput } from "./actions"
import { fmtPrice } from "../../reserva/data"
import { precioSugerido, precioConDescuento } from "@/lib/servicios/giftcards"
import CopiarLink from "./copiar-link"

export type ServicioOpcion = { id: string; name: string; priceCents: number; categoria: string }

type Props = {
  servicios: ServicioOpcion[]
  inicial?: { id: string; input: GiftcardInput; bloqueados: string[] } // ausente = alta
}

/**
 * Un renglón del formulario. `id` es el de la base si el renglón ya existía
 * (null si lo agregó ella ahora) y viaja SIEMPRE tal cual: la acción de editar
 * reconoce por ese id qué tratamientos ya se usaron.
 * `key` es sólo para React; no se manda.
 */
type Renglon = {
  key: string
  id: string | null
  serviceId: string | null
  serviceName: string
  detail: string
}

const ROJO = "#8c463c"

let contador = 0
const nuevaKey = () => `r${contador++}`

export default function GiftcardForm({ servicios, inicial }: Props) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)
  const [creada, setCreada] = useState<{ id: string; code: string } | null>(null)

  const [recipientName, setRecipientName] = useState(inicial?.input.recipientName ?? "")
  const [fromName, setFromName] = useState(inicial?.input.fromName ?? "")
  const [notes, setNotes] = useState(inicial?.input.notes ?? "")
  const [dedication, setDedication] = useState(inicial?.input.dedication ?? "")
  const [renglones, setRenglones] = useState<Renglon[]>(() =>
    inicial
      ? inicial.input.items.map((it) => ({
          key: nuevaKey(),
          id: it.id,
          serviceId: it.serviceId,
          serviceName: it.serviceName,
          detail: it.detail ?? "",
        }))
      : // Dando de alta, el primer renglón ya está puesto: toda giftcard lleva al
        // menos un tratamiento, y arrancar en blanco obliga a un clic de más.
        [{ key: nuevaKey(), id: null, serviceId: "", serviceName: "", detail: "" }]
  )

  // El precio se propone hasta que ella lo toca. Editando una existente ya
  // viene con lo que se cobró: nunca se pisa.
  const [precioTocado, setPrecioTocado] = useState(!!inicial)
  // Sin redondear: si se cobró $15.500,50 y ella no toca el precio, un redondeo
  // acá le reescribiría los centavos al guardar.
  const [precioManual, setPrecioManual] = useState(
    inicial ? String(inicial.input.priceCents / 100) : ""
  )

  // Dos maneras de llenar el precio. Una giftcard guardada con porcentaje se
  // abre en "% de descuento", una guardada con monto en "Un monto".
  const [modo, setModo] = useState<"monto" | "pct">(inicial?.input.discountPct != null ? "pct" : "monto")
  const [pctTexto, setPctTexto] = useState(inicial?.input.discountPct != null ? String(inicial.input.discountPct) : "")
  const [pctTocado, setPctTocado] = useState(false)

  const bloqueados = new Set(inicial?.bloqueados ?? [])
  const esBloqueado = (r: Renglon) => r.id != null && bloqueados.has(r.id)

  const sugeridoCents = precioSugerido(
    renglones.map((r) =>
      r.serviceId ? (servicios.find((s) => s.id === r.serviceId)?.priceCents ?? null) : null
    )
  )
  const precioTexto = precioTocado ? precioManual : sugeridoCents > 0 ? String(Math.round(sugeridoCents / 100)) : ""

  // Sin precios de lista (todo texto libre) un porcentaje no tiene sobre qué
  // calcular: ahí sólo queda el monto. Excepción: una giftcard ya guardada con
  // porcentaje, que se muestra tal cual se cobró.
  const congelado = !!inicial && inicial.input.discountPct != null && !pctTocado
  const usaPct = modo === "pct" && (sugeridoCents > 0 || congelado)
  const sinLista = modo === "pct" && !usaPct
  const pctNum = pctTexto.trim() === "" ? NaN : Number(pctTexto)
  const pctValido = Number.isInteger(pctNum) && pctNum >= 0 && pctNum <= 100
  // Editando, mientras no toque el porcentaje el precio sigue siendo el que se
  // cobró: agregar o sacar un tratamiento NO lo recalcula (ya está pagado).
  const pctCents = congelado ? inicial!.input.priceCents : pctValido ? precioConDescuento(sugeridoCents, pctNum) : 0
  const priceCents = usaPct ? pctCents : Math.round((parseFloat(precioTexto) || 0) * 100)

  const porCategoria = new Map<string, ServicioOpcion[]>()
  for (const s of servicios) {
    const lista = porCategoria.get(s.categoria) ?? []
    lista.push(s)
    porCategoria.set(s.categoria, lista)
  }

  const cambiar = (key: string, cambio: Partial<Renglon>) =>
    setRenglones((rs) => rs.map((r) => (r.key === key ? { ...r, ...cambio } : r)))

  const elegirServicio = (key: string, serviceId: string) => {
    const s = servicios.find((x) => x.id === serviceId)
    cambiar(key, { serviceId: s ? s.id : "", serviceName: s ? s.name : "" })
  }

  const agregarTratamiento = () =>
    setRenglones((rs) => [...rs, { key: nuevaKey(), id: null, serviceId: "", serviceName: "", detail: "" }])
  const agregarTextoLibre = () =>
    setRenglones((rs) => [...rs, { key: nuevaKey(), id: null, serviceId: null, serviceName: "", detail: "" }])
  const quitar = (key: string) => setRenglones((rs) => rs.filter((r) => r.key !== key))

  const guardar = () => {
    // El renglón de tratamiento que arranca puesto y nunca se tocó no cuenta si
    // hay otros con contenido: si no, quien sólo carga texto libre se topa con
    // «sin elegir» por un renglón que nunca vio.
    const sinTocar = (r: Renglon) => r.id === null && r.serviceId === "" && !r.detail.trim()
    const conContenido = renglones.filter((r) => !sinTocar(r))
    const usados = conContenido.length > 0 ? conContenido : renglones

    if (usados.length === 0) { setError("Agregá al menos un tratamiento."); return }
    if (usados.some((r) => r.serviceId === "")) { setError("Hay un tratamiento sin elegir."); return }
    if (usados.some((r) => !r.serviceName.trim())) { setError("Hay un renglón de texto libre vacío."); return }

    if (usaPct && !congelado && !pctValido) { setError("Escribí el descuento como un número entero de 0 a 100."); return }

    setError(null)
    const input: GiftcardInput = {
      recipientName: recipientName.trim() || null,
      fromName: fromName.trim() || null,
      priceCents,
      discountPct: usaPct ? (congelado ? inicial!.input.discountPct : pctNum) : null,
      notes: notes.trim() || null,
      dedication: dedication.trim() || null,
      items: usados.map((r) => ({
        id: r.id,
        serviceId: r.serviceId || null,
        serviceName: r.serviceName.trim(),
        detail: r.detail.trim() || null,
      })),
    }

    startTransition(async () => {
      // Si se corta el wifi o el servidor tarda de más, la llamada no vuelve con
      // `ok: false`: revienta. Sin este try no se ve NADA y el formulario queda
      // en la nada. Al crear eso es caro: si el corte fue después de guardar,
      // volver a apretar hace una SEGUNDA giftcard con otro código.
      let volver = false
      try {
        if (inicial) {
          const res = await editarGiftcard(inicial.id, input)
          // `ok` dice si se guardó; `error`, si hay algo que contarle. Pueden venir
          // juntos (se guardó, pero el orden no): el mensaje se muestra siempre.
          if (res.error) setError(res.error)
          volver = res.ok && !res.error
        } else {
          const res = await crearGiftcard(input)
          if (res.error) setError(res.error)
          if (res.ok && res.id && res.code) setCreada({ id: res.id, code: res.code })
          else if (res.ok && !res.error) setError("Se guardó, pero no se pudo mostrar el link. Buscala en la lista de giftcards.")
        }
      } catch {
        setError(
          inicial
            ? "No se pudo guardar. Probá de nuevo."
            : "No se pudo confirmar si se guardó. Antes de crear otra, buscala en la lista de giftcards."
        )
      }
      // Fuera del try: si navegar fallara, no tiene que decir que no se guardó.
      if (volver && inicial) {
        router.push(`/admin/giftcards/${inicial.id}`)
        router.refresh()
      }
    })
  }

  if (creada) {
    const link = `https://bylerivendler.com/giftcard/${creada.code}`
    return (
      <div className="adm-card" style={{ padding: 28, display: "flex", flexDirection: "column", gap: 18 }}>
        <p className="adm-eyebrow" style={{ marginBottom: 0 }}>Giftcard creada</p>
        <h2 style={{ fontFamily: "var(--serif)", fontSize: 28, fontWeight: 400, margin: 0 }}>
          Listo. Ya podés grabar la tarjeta.
        </h2>
        <div>
          <label className="adm-label">Este es el link para grabar</label>
          <p
            style={{
              fontFamily: "var(--serif)",
              fontSize: 26,
              lineHeight: 1.3,
              wordBreak: "break-all",
              userSelect: "all",
              margin: "6px 0 0",
              padding: "16px 18px",
              border: "1px solid var(--line, #ddd)",
              borderRadius: 8,
            }}
          >
            {link}
          </p>
        </div>
        <div style={{ display: "flex", gap: 16, alignItems: "center", flexWrap: "wrap" }}>
          <CopiarLink url={link} />
          {/* Para verla como la va a ver la clienta, antes de entregar la tarjeta. */}
          <a href={link} target="_blank" rel="noopener noreferrer">
            Ver cómo lo ve la clienta
          </a>
          <Link href={`/admin/giftcards/${creada.id}`}>Ver la giftcard</Link>
          <button type="button" className="adm-btn adm-btn--ghost" onClick={() => window.location.assign("/admin/giftcards/nueva")}>
            Crear otra
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="adm-card" style={{ padding: 24, display: "flex", flexDirection: "column", gap: 16 }}>
      <div>
        <label className="adm-label">Para (nombre, opcional)</label>
        <input className="adm-input" value={recipientName} onChange={(e) => setRecipientName(e.target.value)} placeholder="Ej: Delfi Rodríguez" />
        {!recipientName.trim() && (
          <p style={{ fontSize: 12, color: "var(--ink-mute)", marginTop: 6 }}>
            Si todavía no sabés para quién es, dejalo vacío: la tarjeta va a decir «Para vos» y después se lo ponés.
          </p>
        )}
      </div>

      <div>
        <label className="adm-label">De parte de (opcional)</label>
        <input className="adm-input" value={fromName} onChange={(e) => setFromName(e.target.value)} placeholder="Ej: Mamá" />
      </div>

      <div>
        <label className="adm-label">Tratamientos *</label>
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {renglones.map((r) => {
            const bloqueado = esBloqueado(r)
            const libre = r.serviceId === null
            const fueraDelCatalogo = !!r.serviceId && !servicios.some((s) => s.id === r.serviceId)
            return (
              <div key={r.key}>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                  {libre ? (
                    <input
                      className="adm-input"
                      style={{ flex: "2 1 240px" }}
                      value={r.serviceName}
                      disabled={bloqueado}
                      onChange={(e) => cambiar(r.key, { serviceName: e.target.value })}
                      placeholder="Ej: Un pack de 6 sesiones de Vela Slim"
                      aria-label="Texto libre"
                    />
                  ) : (
                    <select
                      className="adm-input"
                      style={{ flex: "2 1 240px" }}
                      value={r.serviceId ?? ""}
                      disabled={bloqueado}
                      onChange={(e) => elegirServicio(r.key, e.target.value)}
                      aria-label="Tratamiento"
                    >
                      <option value="">Elegí un tratamiento…</option>
                      {fueraDelCatalogo && <option value={r.serviceId!}>{r.serviceName}</option>}
                      {[...porCategoria.entries()].map(([cat, lista]) => (
                        <optgroup key={cat} label={cat}>
                          {lista.map((s) => (
                            <option key={s.id} value={s.id}>{s.name}</option>
                          ))}
                        </optgroup>
                      ))}
                    </select>
                  )}
                  <input
                    className="adm-input"
                    style={{ flex: "1 1 160px" }}
                    value={r.detail}
                    disabled={bloqueado}
                    onChange={(e) => cambiar(r.key, { detail: e.target.value })}
                    placeholder="Detalle (ej: 60 min, piernas)"
                    aria-label="Detalle"
                  />
                  <button type="button" className="adm-btn adm-btn--ghost" disabled={bloqueado || pending} onClick={() => quitar(r.key)}>
                    Quitar
                  </button>
                </div>
                {bloqueado && (
                  <p style={{ fontSize: 12, color: "var(--ink-mute)", marginTop: 4 }}>
                    Ya se usó: no se puede cambiar ni quitar. Para tocarlo, primero destachalo en la giftcard.
                  </p>
                )}
              </div>
            )
          })}
        </div>
        <div style={{ display: "flex", gap: 10, marginTop: 10, flexWrap: "wrap" }}>
          <button type="button" className="adm-btn" onClick={agregarTratamiento} disabled={pending}>+ Agregar tratamiento</button>
          <button type="button" className="adm-btn" onClick={agregarTextoLibre} disabled={pending}>+ Agregar texto libre</button>
        </div>
      </div>

      <div>
        <label className="adm-label">Precio cobrado</label>
        <div style={{ display: "flex", gap: 8, marginBottom: 10, flexWrap: "wrap" }}>
          <button
            type="button"
            className={modo === "monto" ? "adm-btn adm-btn--primary" : "adm-btn"}
            aria-pressed={modo === "monto"}
            onClick={() => setModo("monto")}
          >
            Un monto
          </button>
          <button
            type="button"
            className={modo === "pct" ? "adm-btn adm-btn--primary" : "adm-btn"}
            aria-pressed={modo === "pct"}
            onClick={() => setModo("pct")}
          >
            % de descuento
          </button>
        </div>

        {usaPct ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
              <input
                className="adm-input"
                type="number"
                min="0"
                max="100"
                step="1"
                inputMode="numeric"
                value={pctTexto}
                onChange={(e) => { setPctTocado(true); setPctTexto(e.target.value) }}
                style={{ width: 100 }}
                placeholder="30"
                aria-label="Porcentaje de descuento"
              />
              <span>% de descuento</span>
            </div>
            {congelado ? (
              <p style={{ fontSize: 13, margin: 0 }}>
                Se cobró <strong>{fmtPrice(priceCents / 100)}</strong> con {inicial!.input.discountPct}% de descuento.
                {" "}Ese precio no cambia aunque agregues o saques tratamientos. Si cambiás el porcentaje, se vuelve a calcular.
              </p>
            ) : pctValido ? (
              <div style={{ fontSize: 14, lineHeight: 1.6 }}>
                <div>Total de lista: {fmtPrice(sugeridoCents / 100)}</div>
                <div>Descuento de {pctNum}%: −{fmtPrice((sugeridoCents - priceCents) / 100)}</div>
                <div><strong>Queda: {fmtPrice(priceCents / 100)}</strong></div>
              </div>
            ) : (
              <p style={{ fontSize: 12, color: "var(--ink-mute)", margin: 0 }}>
                Escribí qué porcentaje de descuento le hiciste y te muestro cuánto queda. El total de lista es {fmtPrice(sugeridoCents / 100)}.
              </p>
            )}
          </div>
        ) : (
          <>
            <div style={{ position: "relative", display: "inline-flex", alignItems: "center" }}>
              <span style={{ position: "absolute", left: 12, fontFamily: "var(--serif)", fontSize: 16, color: "var(--ink-soft)" }}>$</span>
              <input
                className="adm-input"
                type="number"
                min="0"
                step="0.01"
                value={precioTexto}
                onChange={(e) => { setPrecioTocado(true); setPrecioManual(e.target.value) }}
                style={{ paddingLeft: 28, width: 160 }}
                placeholder="0"
              />
            </div>
            <p style={{ fontSize: 12, color: "var(--ink-mute)", marginTop: 6 }}>
              {sinLista
                ? "Para dar un porcentaje hace falta que los tratamientos tengan precio. Con texto libre no se puede calcular, escribí el monto."
                : precioTocado
                  ? "Lo que pagó la persona."
                  : sugeridoCents > 0
                    ? `Sugerido: ${fmtPrice(sugeridoCents / 100)}, la suma de los precios de lista. Cambialo por lo que pagó.`
                    : "Escribí lo que pagó la persona."}
            </p>
          </>
        )}
      </div>

      <div>
        <label className="adm-label">Nota interna</label>
        <textarea
          className="adm-input"
          rows={3}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="Ej: Pagó la mamá, Silvia. Transferencia 2/12."
        />
        <p style={{ fontSize: 12, color: "var(--ink-mute)", marginTop: 6 }}>Sólo la ve el panel. La clienta no la ve.</p>
      </div>

      <div>
        <label className="adm-label">Dedicatoria (opcional)</label>
        <textarea
          className="adm-input"
          rows={5}
          value={dedication}
          onChange={(e) => setDedication(e.target.value)}
          placeholder="Ej: Un mimo para vos. Para que disfrutes y te relajes. Te queremos."
        />
        <p style={{ fontSize: 12, color: "var(--ink-mute)", marginTop: 6 }}>
          La escribe quien regala. Se ve en la página de la clienta, tal cual la escribas (con los saltos de línea).
        </p>
      </div>

      {error && <p role="alert" style={{ fontSize: 13, color: ROJO }}>{error}</p>}

      <div style={{ display: "flex", gap: 12 }}>
        <button type="button" onClick={guardar} disabled={pending} className="adm-btn adm-btn--primary" style={{ padding: "10px 24px", justifyContent: "center" }}>
          {pending ? "Guardando…" : inicial ? "Guardar cambios" : "Crear giftcard"}
        </button>
        <button
          type="button"
          onClick={() => router.push(inicial ? `/admin/giftcards/${inicial.id}` : "/admin/giftcards")}
          disabled={pending}
          className="adm-btn"
          style={{ padding: "10px 24px" }}
        >
          Cancelar
        </button>
      </div>
    </div>
  )
}
