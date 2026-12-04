import { describe, it, expect } from "vitest"
import {
  generarCodigo,
  normalizarCodigo,
  estadoGiftcard,
  textoTratamiento,
  nombreParaLaTarjeta,
  precioSugerido,
  mensajeWhatsapp,
  validarGiftcard,
  itemsBloqueados,
  cambioProhibido,
  precioConDescuento,
  textoPrecio,
  listaQueCuadra,
  ETIQUETA_ESTADO,
} from "./giftcards"

describe("generarCodigo", () => {
  it("arranca con GC- y tiene seis caracteres atras", () => {
    expect(generarCodigo(() => 0)).toMatch(/^GC-[A-Z2-9]{6}$/)
  })
  it("no usa I, O, 0 ni 1: el codigo se dicta por telefono", () => {
    for (let i = 0; i < 200; i++) expect(generarCodigo()).not.toMatch(/[IO01]/)
  })
  it("con azar distinto da codigos distintos", () => {
    expect(generarCodigo(() => 0)).not.toBe(generarCodigo(() => 0.99))
  })
})

describe("normalizarCodigo", () => {
  it("pasa a mayusculas y recorta espacios", () => {
    expect(normalizarCodigo("  gc-k7m2x9 ")).toBe("GC-K7M2X9")
  })
  it("deja en paz un codigo ya bien escrito", () => {
    expect(normalizarCodigo("GC-K7M2X9")).toBe("GC-K7M2X9")
  })
  it("con basura devuelve basura en mayusculas, no explota", () => {
    expect(normalizarCodigo("../../etc")).toBe("../../ETC")
  })
})

describe("estadoGiftcard", () => {
  const sinUsar = { redeemedAt: null }
  const usado = { redeemedAt: "2026-12-10T14:00:00Z" }

  it("anulada gana siempre, aunque este todo tachado", () => {
    expect(estadoGiftcard([usado, usado], "void")).toBe("anulada")
  })
  it("ninguno tachado es sin-usar", () => {
    expect(estadoGiftcard([sinUsar, sinUsar], "active")).toBe("sin-usar")
  })
  it("algunos tachados es a-medias", () => {
    expect(estadoGiftcard([usado, sinUsar], "active")).toBe("a-medias")
  })
  it("todos tachados es usada", () => {
    expect(estadoGiftcard([usado, usado], "active")).toBe("usada")
  })
  it("sin renglones no rompe: sin-usar", () => {
    expect(estadoGiftcard([], "active")).toBe("sin-usar")
  })
})

describe("textoTratamiento", () => {
  it("sin detalle es solo el nombre", () => {
    expect(textoTratamiento({ serviceName: "Masaje descontracturante", detail: null })).toBe(
      "Masaje descontracturante"
    )
  })
  it("con detalle lo pega con un punto medio", () => {
    expect(textoTratamiento({ serviceName: "Vela Slim", detail: "abdomen" })).toBe("Vela Slim · abdomen")
  })
  it("un detalle en blanco cuenta como sin detalle", () => {
    expect(textoTratamiento({ serviceName: "Vela Slim", detail: "   " })).toBe("Vela Slim")
  })
  it("usa el nombre guardado aunque el servicio ya no exista en el catalogo", () => {
    // service_id quedo en null por el on delete set null: el nombre es la foto.
    expect(textoTratamiento({ serviceName: "Bronceado sin sol", detail: null })).toBe("Bronceado sin sol")
  })
})

describe("nombreParaLaTarjeta", () => {
  it("devuelve el nombre si lo hay", () => {
    expect(nombreParaLaTarjeta("Delfi")).toBe("Delfi")
  })
  it("sin nombre dice Para vos", () => {
    expect(nombreParaLaTarjeta(null)).toBe("Para vos")
    expect(nombreParaLaTarjeta("")).toBe("Para vos")
    expect(nombreParaLaTarjeta("   ")).toBe("Para vos")
  })
})

describe("precioSugerido", () => {
  it("suma los precios del catalogo", () => {
    expect(precioSugerido([4500000, 3000000])).toBe(7500000)
  })
  it("los renglones de texto libre no suman", () => {
    expect(precioSugerido([4500000, null])).toBe(4500000)
  })
  it("sin renglones es cero", () => {
    expect(precioSugerido([])).toBe(0)
  })
})

describe("mensajeWhatsapp", () => {
  const masaje = { serviceName: "Masaje descontracturante", detail: null }
  const facial = { serviceName: "Limpieza facial profunda", detail: null }
  const vela = { serviceName: "Vela Slim", detail: "abdomen" }

  it("con nombre y un tratamiento", () => {
    expect(mensajeWhatsapp({ recipientName: "Delfi", items: [masaje], code: "GC-K7M2X9" })).toBe(
      "¡Hola! Soy Delfi. Tengo una giftcard de By Leri Vendler para Masaje descontracturante (código GC-K7M2X9) y quería sacar un turno."
    )
  })
  it("dos tratamientos van con y", () => {
    expect(mensajeWhatsapp({ recipientName: "Delfi", items: [masaje, facial], code: "GC-K7M2X9" })).toContain(
      "para Masaje descontracturante y Limpieza facial profunda (código GC-K7M2X9)"
    )
  })
  it("tres van con comas y la ultima con y, e incluyen el detalle", () => {
    expect(mensajeWhatsapp({ recipientName: "Delfi", items: [masaje, facial, vela], code: "GC-K7M2X9" })).toContain(
      "para Masaje descontracturante, Limpieza facial profunda y Vela Slim · abdomen (código GC-K7M2X9)"
    )
  })
  it("sin ningun tratamiento no dice 'para ' en el aire", () => {
    const m = mensajeWhatsapp({ recipientName: "Delfi", items: [], code: "GC-K7M2X9" })
    expect(m).toBe("¡Hola! Soy Delfi. Tengo una giftcard de By Leri Vendler (código GC-K7M2X9) y quería sacar un turno.")
    expect(m).not.toContain("para  ")
  })
  it("sin nombre arranca directo, sin el Soy", () => {
    expect(mensajeWhatsapp({ recipientName: null, items: [masaje], code: "GC-K7M2X9" })).toBe(
      "¡Hola! Tengo una giftcard de By Leri Vendler para Masaje descontracturante (código GC-K7M2X9) y quería sacar un turno."
    )
  })
})

describe("validarGiftcard", () => {
  const unItem = [{ serviceId: "uuid-1", serviceName: "Masaje descontracturante" }]

  it("una giftcard normal pasa", () => {
    expect(validarGiftcard({ recipientName: "Delfi", items: unItem, priceCents: 4500000 })).toEqual({ ok: true })
  })
  it("sin nombre tambien pasa: puede no saberse al vender", () => {
    expect(validarGiftcard({ recipientName: null, items: unItem, priceCents: 4500000 })).toEqual({ ok: true })
  })
  it("sin ningun tratamiento no pasa", () => {
    const r = validarGiftcard({ recipientName: "Delfi", items: [], priceCents: 0 })
    expect(r.ok).toBe(false)
  })
  it("un renglon de texto libre sin servicio pasa", () => {
    const items = [{ serviceId: null, serviceName: "Un pack de 6 sesiones de Vela Slim" }]
    expect(validarGiftcard({ recipientName: "Delfi", items, priceCents: 9000000 })).toEqual({ ok: true })
  })
  it("un renglon vacio del todo no pasa", () => {
    const items = [{ serviceId: null, serviceName: "   " }]
    expect(validarGiftcard({ recipientName: "Delfi", items, priceCents: 0 }).ok).toBe(false)
  })
  it("precio negativo o con decimales no pasa", () => {
    expect(validarGiftcard({ recipientName: "Delfi", items: unItem, priceCents: -1 }).ok).toBe(false)
    expect(validarGiftcard({ recipientName: "Delfi", items: unItem, priceCents: 10.5 }).ok).toBe(false)
  })
})

describe("itemsBloqueados", () => {
  it("devuelve los ids de los renglones ya tachados", () => {
    const items = [
      { id: "a", redeemedAt: "2026-12-10T14:00:00Z" },
      { id: "b", redeemedAt: null },
    ]
    expect(itemsBloqueados(items)).toEqual(["a"])
  })
  it("sin ninguno tachado devuelve lista vacia", () => {
    expect(itemsBloqueados([{ id: "a", redeemedAt: null }])).toEqual([])
  })
})

describe("cambioProhibido", () => {
  // El candado de la edicion: lo que ya se tacho (se uso en el salon) tiene que
  // seguir en la lista, con el mismo nombre y el mismo detalle.
  const USADO = "2026-12-10T14:00:00Z"
  const MOTIVO = "No se puede cambiar un tratamiento que ya se usó. Primero destachalo."
  // "a" ya se uso; "b" todavia no.
  const actuales = [
    { id: "a", serviceName: "Vela Slim", detail: "abdomen", redeemedAt: USADO },
    { id: "b", serviceName: "Masaje", detail: null, redeemedAt: null },
  ]
  const igualA = { id: "a", serviceName: "Vela Slim", detail: "abdomen" }

  it("mandar todo igual es legal", () => {
    expect(cambioProhibido(actuales, [igualA, { id: "b", serviceName: "Masaje", detail: null }])).toBeNull()
  })

  it("el renglon sin tachar se puede cambiar, quitar o reemplazar", () => {
    expect(cambioProhibido(actuales, [igualA, { id: null, serviceName: "Limpieza de cutis", detail: null }])).toBeNull()
    expect(cambioProhibido(actuales, [igualA])).toBeNull()
  })

  it("sin ningun renglon tachado, cualquier cambio es legal", () => {
    const sinTachar = [{ id: "a", serviceName: "Vela Slim", detail: "abdomen", redeemedAt: null }]
    expect(cambioProhibido(sinTachar, [])).toBeNull()
  })

  it("si el renglon ya usado no viene, no se guarda", () => {
    expect(cambioProhibido(actuales, [{ id: "b", serviceName: "Masaje", detail: null }])).toBe(MOTIVO)
    expect(cambioProhibido(actuales, [])).toBe(MOTIVO)
  })

  it("si el renglon ya usado viene renombrado, no se guarda", () => {
    expect(cambioProhibido(actuales, [{ id: "a", serviceName: "Otra cosa", detail: "abdomen" }])).toBe(MOTIVO)
  })

  it("si al renglon ya usado le cambiaron el detalle, no se guarda", () => {
    expect(cambioProhibido(actuales, [{ id: "a", serviceName: "Vela Slim", detail: "piernas" }])).toBe(MOTIVO)
    expect(cambioProhibido(actuales, [{ id: "a", serviceName: "Vela Slim", detail: null }])).toBe(MOTIVO)
  })

  it("una diferencia de SOLO espacios si pasa: no es un cambio", () => {
    expect(cambioProhibido(actuales, [{ id: "a", serviceName: "  Vela Slim ", detail: " abdomen  " }])).toBeNull()
    // Y el detalle vacio es lo mismo que sin detalle, como se guarda.
    const sinDetalle = [{ id: "a", serviceName: "Masaje", detail: null, redeemedAt: USADO }]
    expect(cambioProhibido(sinDetalle, [{ id: "a", serviceName: "Masaje", detail: "" }])).toBeNull()
    expect(cambioProhibido(sinDetalle, [{ id: "a", serviceName: "Masaje", detail: "   " }])).toBeNull()
  })

  it("el renglon ya usado mandado dos veces: manda la primera copia", () => {
    // Repetido identico: legal, y no duplica nada (a un tachado solo se le
    // reacomoda el lugar en la lista; su nombre y su detalle no se reescriben).
    expect(cambioProhibido(actuales, [igualA, igualA])).toBeNull()
    // Con la segunda copia cambiada tambien pasa, y es inofensivo por lo mismo:
    // ese texto no llega nunca a la base.
    expect(cambioProhibido(actuales, [igualA, { id: "a", serviceName: "Otra cosa", detail: null }])).toBeNull()
    // Pero si la primera es la cambiada, no se guarda.
    expect(cambioProhibido(actuales, [{ id: "a", serviceName: "Otra cosa", detail: null }, igualA])).toBe(MOTIVO)
  })
})

describe("ETIQUETA_ESTADO", () => {
  it("tiene el texto de cada estado", () => {
    expect(ETIQUETA_ESTADO).toEqual({
      "sin-usar": "Sin usar",
      "a-medias": "A medias",
      usada: "Usada",
      anulada: "Anulada",
    })
  })
})

describe("redeemedAt ausente (undefined)", () => {
  // Una fila mal mapeada (redeemed_at sin pasar a camelCase) llega sin el campo:
  // tiene que leerse como "sin tachar", igual que null.
  const sinCampo = {} as { redeemedAt: string | null }

  it("estadoGiftcard lo trata como sin tachar", () => {
    expect(estadoGiftcard([sinCampo, sinCampo], "active")).toBe("sin-usar")
    expect(estadoGiftcard([sinCampo, { redeemedAt: "2026-12-10T14:00:00Z" }], "active")).toBe("a-medias")
  })
  it("itemsBloqueados no bloquea un renglon sin el campo", () => {
    const items = [{ id: "a" } as { id: string; redeemedAt: string | null }]
    expect(itemsBloqueados(items)).toEqual([])
  })
})

describe("precioConDescuento", () => {
  it("0% no descuenta nada", () => {
    expect(precioConDescuento(10000000, 0)).toBe(10000000)
  })
  it("100% es gratis (un regalo legitimo)", () => {
    expect(precioConDescuento(10000000, 100)).toBe(0)
  })
  it("30% de $100.000 deja $70.000", () => {
    expect(precioConDescuento(10000000, 30)).toBe(7000000)
  })
  it("una lista de 0 da 0", () => {
    expect(precioConDescuento(0, 30)).toBe(0)
  })
  it("redondea a centavos enteros, hacia arriba en la mitad", () => {
    // 33% de 1001 centavos: 1001 * 67 / 100 = 670,67 -> 671
    expect(precioConDescuento(1001, 33)).toBe(671)
    // mitad exacta: 1005 * 50 / 100 = 502,5 -> 503
    expect(precioConDescuento(1005, 50)).toBe(503)
    // 1 centavo al 50% = 0,5 -> 1
    expect(precioConDescuento(1, 50)).toBe(1)
  })
  it("siempre devuelve un entero no negativo, para todo porcentaje", () => {
    for (const lista of [0, 1, 7, 999, 1234567]) {
      for (let pct = 0; pct <= 100; pct++) {
        const r = precioConDescuento(lista, pct)
        expect(Number.isInteger(r)).toBe(true)
        expect(r).toBeGreaterThanOrEqual(0)
        expect(r).toBeLessThanOrEqual(lista)
      }
    }
  })
  it("un porcentaje fuera de rango se acota en vez de dar negativo", () => {
    expect(precioConDescuento(5000, 150)).toBe(0)
    expect(precioConDescuento(5000, -10)).toBe(5000)
  })
})

describe("textoPrecio", () => {
  it("con porcentaje y lista: el descuento, sobre cuanto y lo que quedo", () => {
    expect(textoPrecio({ priceCents: 7000000, discountPct: 30, listaCents: 10000000 })).toBe(
      "30% off sobre $100.000 → $70.000"
    )
  })
  it("con porcentaje pero sin lista confiable: no inventa el total", () => {
    expect(textoPrecio({ priceCents: 7000000, discountPct: 30, listaCents: null })).toBe("30% off → $70.000")
  })
  it("sin porcentaje: solo el monto", () => {
    expect(textoPrecio({ priceCents: 7000000, discountPct: null, listaCents: 10000000 })).toBe("$70.000")
    expect(textoPrecio({ priceCents: 7000000, discountPct: null, listaCents: null })).toBe("$70.000")
  })
  it("muestra los centavos solo si los hay", () => {
    expect(textoPrecio({ priceCents: 1550050, discountPct: null, listaCents: null })).toBe("$15.500,50")
  })
  it("gratis", () => {
    expect(textoPrecio({ priceCents: 0, discountPct: 100, listaCents: null })).toBe("100% off → $0")
  })
})

describe("listaQueCuadra", () => {
  it("devuelve la lista si reproduce lo cobrado", () => {
    expect(listaQueCuadra({ priceCents: 7000000, discountPct: 30, listaCents: 10000000 })).toBe(10000000)
  })
  it("null si los precios cambiaron y ya no cuadra", () => {
    expect(listaQueCuadra({ priceCents: 7000000, discountPct: 30, listaCents: 12000000 })).toBeNull()
  })
  it("null si la lista es 0 o no se pudo calcular", () => {
    expect(listaQueCuadra({ priceCents: 0, discountPct: 30, listaCents: 0 })).toBeNull()
    expect(listaQueCuadra({ priceCents: 7000000, discountPct: 30, listaCents: null })).toBeNull()
  })
  it("null con 0% o 100%: cualquier lista cuadraria, no prueba nada", () => {
    expect(listaQueCuadra({ priceCents: 10000000, discountPct: 0, listaCents: 10000000 })).toBeNull()
    expect(listaQueCuadra({ priceCents: 0, discountPct: 100, listaCents: 10000000 })).toBeNull()
  })
  it("null si no hubo porcentaje", () => {
    expect(listaQueCuadra({ priceCents: 7000000, discountPct: null, listaCents: 10000000 })).toBeNull()
  })
})

describe("validarGiftcard con porcentaje", () => {
  const base = { recipientName: null, items: [{ serviceId: null, serviceName: "x" }], priceCents: 100 }
  it("acepta null y enteros de 0 a 100", () => {
    for (const d of [null, 0, 30, 100]) expect(validarGiftcard({ ...base, discountPct: d }).ok).toBe(true)
  })
  it("rechaza fuera de rango o con decimales", () => {
    for (const d of [-1, 101, 30.5, NaN]) expect(validarGiftcard({ ...base, discountPct: d }).ok).toBe(false)
  })
  it("sin el campo sigue andando", () => {
    expect(validarGiftcard(base).ok).toBe(true)
  })
})
