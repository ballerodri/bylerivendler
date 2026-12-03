# Giftcards — Plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Que Leri cargue una giftcard en el panel, copie el link, lo grabe en una tarjeta NFC, y que quien la recibe vea su regalo en una página linda con un botón de WhatsApp para pedir el turno.

**Architecture:** Calcado del Calendario de Adviento, que ya está en producción. Dos tablas nuevas (`giftcards` + `giftcard_items`), un módulo puro con toda la lógica testeable, una página pública que entra por el código del link, y una sección del panel con sus Server Actions. La giftcard **no habla** con el motor de reservas ni con facturación.

**Tech Stack:** Next.js 16.2.4 (App Router), Supabase (service role desde el servidor), vitest, CSS propio por ruta.

**Spec:** [`docs/superpowers/specs/2026-12-03-giftcards-design.md`](../specs/2026-12-03-giftcards-design.md) — leerla entera antes de empezar. Este plan decide el cómo; la spec decide el qué y el porqué.

## Global Constraints

- **Leer la guía de Next que corresponda en `node_modules/next/dist/docs/` antes de escribir código.** Lo manda `AGENTS.md`: esta versión de Next tiene cambios que rompen con lo que cualquiera recuerda.
- **`vitest.config.ts` no tiene alias `@/`.** Dentro de `src/lib/servicios/` los imports son relativos (`../whatsapp`, `./pack-sessions`).
- **Toda la UI en español rioplatense**, sin jerga. La usuaria no es desarrolladora.
- **Las Server Actions se alcanzan con un POST directo.** Cada una vuelve a preguntar quién llama y vuelve a validar todo, aunque la pantalla ya lo haya hecho.
- **Las dos tablas con RLS prendida y sin política pública.** Todo entra por el servidor con la service role key.
- **El código de la giftcard nunca cambia después de creada.**
- **Anular y reactivar son sólo de admin**; crear, editar y tachar los hace también recepción.
- **El precio nunca se muestra en la página pública.**
- Colores exactos: fondo `#231f1c`, dorado `#b68a5f`, nude `#c9a78e`, nude-soft `#e3cdb8`, sheet `#fbf8f4`. Tipografías por variable: `--font-script` (Italiana), `--font-serif` (Cormorant Garamond), `--font-sans` (Inter Tight).
- **Despliegue en DOS pushes**: la migración sola primero, esperar que el workflow `db-migrate` termine en verde, después el código. Ver "Despliegue" al final.
- Cada tarea cierra con: `npx tsc --noEmit`, `npm run lint`, `npm test`, `npm run build` — los cuatro en verde antes del commit.

## Review Focus

Lo que la spec implica y hay que probar aunque ninguna pantalla lo pida:

1. **Un código con otra capitalización, con espacios, o que no existe** → la página dice "No encontramos esta giftcard", nunca un error del servidor. *(test de `normalizarCodigo`, Tarea 2; búsqueda normalizada, Tarea 3)*
2. **Un servicio borrado del catálogo después de regalada** (`service_id` queda en `null` por el `on delete set null`) → la giftcard sigue mostrando el nombre que tenía el día que se regaló. *(test de `textoTratamiento`, Tarea 2)*
3. **Una giftcard sin renglones** — no debería existir, pero si aparece la página no puede romperse y el estado es "Sin usar". *(test de `estadoGiftcard([], "active")`, Tarea 2)*
4. **Un nombre largo** ("María de los Ángeles Fernández") en 33px Italiana → tiene que envolver dentro de la tarjeta, no desbordarla. *(paso de verificación visual, Tarea 3)*
5. **Una edición que intenta borrar o cambiar un tratamiento ya tachado** → el servidor la rechaza leyendo la base, sin confiar en lo que mandó el formulario. *(test de `itemsBloqueados`, Tarea 2; comprobación en `editarGiftcard`, Tarea 4)*

---

## Estructura de archivos

| Archivo | Responsabilidad |
|---|---|
| `supabase/migrations/20261203000000_giftcards.sql` | Las dos tablas, sus índices y RLS. |
| `src/lib/servicios/giftcards.ts` | Toda la lógica pura: estado, códigos, textos, validación. Sin servidor, sin Supabase. |
| `src/lib/servicios/giftcards.test.ts` | Sus tests. |
| `src/app/giftcard/[codigo]/page.tsx` | La página de quien recibe el regalo. Busca por código y arma la pantalla. |
| `src/app/giftcard/[codigo]/giftcard.css` | Su CSS, con el prefijo `gc`. |
| `src/app/robots.ts` | Agregar `/giftcard` al `disallow`. |
| `src/app/admin/giftcards/actions.ts` | Las seis Server Actions. Único lugar que escribe las tablas. |
| `src/app/admin/giftcards/page.tsx` | La lista con buscador. |
| `src/app/admin/giftcards/giftcard-form.tsx` | El formulario, compartido entre alta y edición. |
| `src/app/admin/giftcards/copiar-link.tsx` | Botón "Copiar link" (cliente). Se usa en la lista, en el alta y en la ficha. |
| `src/app/admin/giftcards/nueva/page.tsx` | El alta. |
| `src/app/admin/giftcards/[id]/page.tsx` | La ficha: tachar, anular, link. |
| `src/app/admin/giftcards/[id]/editar/page.tsx` | La edición. |
| `src/app/admin/layout.tsx` | Una entrada "Giftcards" en el menú. |

---

## Task 1: La migración

Se despliega **sola y primero**. Es la única tarea que toca la base.

**Files:**
- Create: `supabase/migrations/20261203000000_giftcards.sql`

**Interfaces:**
- Consumes: nada.
- Produces: las tablas `public.giftcards` y `public.giftcard_items` con las columnas de la §7 de la spec.

- [ ] **Step 1: Escribir la migración**

Copiar **tal cual** el SQL de la §7 de la spec, con una sola diferencia a verificar: `recipient_name` es **nullable** (`recipient_name text,`), porque Leri puede vender una giftcard sin saber todavía a quién va.

Tiene que incluir, sin falta:
- `giftcards`: `id`, `code`, `recipient_name` (nullable), `from_name`, `price_cents` (`not null default 0 check (price_cents >= 0)`), `notes`, `status` (`not null default 'active' check (status in ('active','void'))`), `voided_at`, `voided_by`, `created_at`, `created_by`.
- `giftcard_items`: `id`, `giftcard_id` (`on delete cascade`), `service_id` (nullable, `on delete set null`), `service_name` (`not null`), `detail`, `sort_order` (`not null default 0`), `redeemed_at`, `redeemed_by`.
- `create unique index if not exists giftcards_code_idx on public.giftcards (code);`
- `create index if not exists giftcards_created_idx on public.giftcards (created_at desc);`
- `create index if not exists giftcard_items_card_idx on public.giftcard_items (giftcard_id, sort_order);`
- `alter table ... enable row level security;` en **las dos**, y **ninguna** `create policy`.
- Todo con `if not exists`, como el resto de las migraciones del proyecto.

- [ ] **Step 2: Verificar que no rompe nada**

Run: `grep -c "if not exists" supabase/migrations/20261203000000_giftcards.sql`
Expected: al menos 5.

Run: `grep -i "drop\|alter table public.appointments\|create policy" supabase/migrations/20261203000000_giftcards.sql`
Expected: sin resultados. La migración es **puramente aditiva** y no crea políticas.

- [ ] **Step 3: Commit (solo)**

Este commit **no lleva nada más**: es el que se pushea primero.

```bash
git add supabase/migrations/20261203000000_giftcards.sql
git commit -m "chore(db): tablas de giftcards (migracion sola, antes del codigo)"
```

---

## Task 2: El módulo puro

Todo lo que se puede probar vive acá. Las pantallas y las acciones no repiten ninguna de estas reglas.

**Files:**
- Create: `src/lib/servicios/giftcards.ts`
- Test: `src/lib/servicios/giftcards.test.ts`

**Interfaces:**
- Consumes: nada. Es puro, sin imports del proyecto.
- Produces:

```ts
export type EstadoGiftcard = "sin-usar" | "a-medias" | "usada" | "anulada"

export const PREFIJO_CODIGO = "GC-"
export const ETIQUETA_ESTADO: Record<EstadoGiftcard, string>

export function generarCodigo(azar?: () => number): string
export function normalizarCodigo(raw: string): string
export function estadoGiftcard(
  items: { redeemedAt: string | null }[],
  status: "active" | "void"
): EstadoGiftcard
export function textoTratamiento(item: { serviceName: string; detail: string | null }): string
export function nombreParaLaTarjeta(recipientName: string | null): string
export function precioSugerido(preciosCents: (number | null)[]): number
export function mensajeWhatsapp(args: {
  recipientName: string | null
  items: { serviceName: string; detail: string | null }[]
  code: string
}): string
export function validarGiftcard(args: {
  recipientName: string | null
  items: { serviceId: string | null; serviceName: string }[]
  priceCents: number
}): { ok: true } | { ok: false; error: string }
export function itemsBloqueados(items: { id: string; redeemedAt: string | null }[]): string[]
```

- [ ] **Step 1: Escribir los tests que fallan**

En `src/lib/servicios/giftcards.test.ts`. Imports **relativos** (`import { ... } from "./giftcards"`).

```ts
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
```

- [ ] **Step 2: Correr los tests para verificar que fallan**

Run: `npx vitest run src/lib/servicios/giftcards.test.ts`
Expected: FAIL, no resuelve `./giftcards`.

- [ ] **Step 3: Escribir `src/lib/servicios/giftcards.ts`**

Las firmas están arriba, en **Interfaces**. Reglas que los tests no terminan de fijar:

- **El alfabeto de `generarCodigo` es `"ABCDEFGHJKLMNPQRSTUVWXYZ23456789"`** — sin I, O, 0 ni 1. Es el mismo criterio que `generarCodigo` del adviento y por la misma razón: el código se dicta por teléfono y se lee de una captura. **Se repite acá a propósito en vez de importarlo**: el adviento es una campaña de un mes que en algún momento se borra entera, y las giftcards no pueden depender de ella. Dejar esa razón en un comentario.
- `mensajeWhatsapp` devuelve **sólo el texto**. Quien lo use lo envuelve con `whatsappLink()` de `src/lib/whatsapp.ts`. Así el texto exacto se puede testear sin el encoding de la URL en el medio.
- Cada tratamiento del mensaje pasa por `textoTratamiento`, así que lleva el detalle.
- `ETIQUETA_ESTADO`: `{ "sin-usar": "Sin usar", "a-medias": "A medias", usada: "Usada", anulada: "Anulada" }`.
- **El módulo habla camelCase** (`redeemedAt`, `serviceName`). La base devuelve snake_case (`redeemed_at`, `service_name`): mapear es responsabilidad de quien llama, no del módulo. Vale para las Tareas 3, 5 y 7.
- Encabezado del archivo: un comentario que explique qué es una giftcard en este salón, que el link es la única llave, y que el canje lo marca Leri a mano — al estilo del encabezado de `adviento.ts`.

- [ ] **Step 4: Correr los tests para verificar que pasan**

Run: `npx vitest run src/lib/servicios/giftcards.test.ts`
Expected: PASS, todos.

- [ ] **Step 5: Puertas y commit**

Run: `npx tsc --noEmit && npm run lint && npm test && npm run build`
Expected: los cuatro en verde.

```bash
git add src/lib/servicios/giftcards.ts src/lib/servicios/giftcards.test.ts
git commit -m "feat(giftcards): modulo puro con estado, codigo, textos y validacion"
```

---

## Task 3: La página de quien recibe el regalo

**Files:**
- Create: `src/app/giftcard/[codigo]/page.tsx`
- Create: `src/app/giftcard/[codigo]/giftcard.css`
- Modify: `src/app/robots.ts`

**Interfaces:**
- Consumes: de la Tarea 2 — `normalizarCodigo`, `estadoGiftcard`, `textoTratamiento`, `nombreParaLaTarjeta`, `mensajeWhatsapp`. De `src/lib/whatsapp.ts` — `whatsappLink(message?: string): string`.
- Produces: la ruta pública `/giftcard/<codigo>`. Nadie más la consume.

**Antes de empezar:** leer `node_modules/next/dist/docs/01-app/` en lo que toca a rutas dinámicas y `generateMetadata` — en esta versión de Next los `params` de una página son asíncronos. Mirar `src/app/adviento/page.tsx` como modelo de página pública con CSS propio, y `src/app/adviento/adviento.css` como modelo de hoja con prefijo.

- [ ] **Step 1: La página**

`src/app/giftcard/[codigo]/page.tsx`, componente de servidor.

```tsx
export const dynamic = "force-dynamic"
export const metadata: Metadata = {
  title: "Tu giftcard",
  description: "Un regalo de By Leri Vendler.",
  robots: { index: false, follow: false },
}
```

Qué hace, en orden:
1. Toma `codigo` de los params y lo pasa por `normalizarCodigo`.
2. Busca con el cliente de service role: la giftcard por `code`, y sus `giftcard_items` ordenados por `sort_order`.
3. **Si no existe, o si `status === "void"`** → la pantalla "No encontramos esta giftcard" (abajo). Las dos situaciones muestran exactamente lo mismo: una giftcard anulada es una que no hay que honrar, y decirlo de otra forma sería darle una explicación a alguien que no puede hacer nada con ella.
4. Si existe y está activa → la tarjeta.

**Nunca** consulta ni muestra `price_cents` ni `notes`.

- [ ] **Step 2: La pantalla de la tarjeta**

De arriba a abajo, una sola columna centrada, pensada para celular (`max-width: 460px`):

1. **El logo**, `public/assets/logo-crop.png` (300×282, gris oscuro sobre transparente), **en dorado parejo `#b68a5f`**. No se filtra: se usa como **molde**.

```css
.gc__logo {
  width: 102px;
  height: 96px;              /* el archivo es casi cuadrado: 300x282 */
  background: #b68a5f;
  -webkit-mask: url(/assets/logo-crop.png) center / contain no-repeat;
  mask: url(/assets/logo-crop.png) center / contain no-repeat;
}
```

2. **La tarjeta dorada**: fondo `linear-gradient(145deg, #3a332e 0%, #231f1c 55%, #2f2823 100%)`, borde `1px solid rgba(182,138,95,.75)`, `border-radius: 12px`, `min-height: 165px`, y un brillo diagonal con `::after` (`linear-gradient(115deg, transparent 42%, rgba(227,205,184,.16) 50%, transparent 58%)`). Adentro:
   - un `GIFTCARD` chiquito, 8.5px, `letter-spacing: .3em`, mayúsculas, color `#c9a78e`;
   - el nombre, `nombreParaLaTarjeta(...)`, en `--font-script` a 33px, color `#fbf8f4`;
   - **un solo tratamiento** → una línea suelta en `--font-serif` 15px, sin viñeta. **Dos o más** → una lista con una `✦` dorada de 8px por renglón, 14px;
   - el "de parte de X" al pie, `--font-serif` itálica 11px, sólo si hay `from_name`.
3. **Un único botón**, dorado, ancho completo, `border-radius: 999px`: **"Pedí tu turno por WhatsApp"**, apuntando a `whatsappLink(mensajeWhatsapp({ ... }))`. **No hay botón de reservar online** — ver §9 de la spec.
4. **Confeti**: 6 tiritas de 4×9px en `#b68a5f`, `#c9a78e` y `#e3cdb8`, posición absoluta, cada una con su `left`, su `animation-duration` (7–10s) y su `animation-delay`, cayendo con un `@keyframes` que las traslada y las rota. Apagado bajo `@media (prefers-reduced-motion: reduce)`.

El fondo de toda la pantalla es `#231f1c`.

- [ ] **Step 3: La pantalla de "no encontramos"**

Mismo fondo, mismo logo dorado, y en `--font-serif`: **"No encontramos esta giftcard."** Debajo, en chico: **"Fijate que el link esté completo, o escribinos y lo vemos."** y el botón de WhatsApp sin mensaje prearmado (`whatsappLink()`).

Nada de 404 pelado ni de stack traces.

- [ ] **Step 4: Sacarla de los buscadores**

En `src/app/robots.ts`, agregar `"/giftcard"` al array `disallow`, al lado de `"/adviento"`.

- [ ] **Step 5: Verificar a ojo, que es lo único que prueba un diseño**

Levantar `npm run dev`, crear una fila a mano en la base (o con un script en el scratchpad) y abrir `/giftcard/<codigo>` en el navegador, angosto como un celular. Confirmar, uno por uno:

- con un tratamiento, con dos y con tres: la tarjeta crece y no se aprieta el texto;
- sin `recipient_name`: dice **"Para vos"** y la tarjeta no queda con un hueco;
- con un nombre largo (**"María de los Ángeles Fernández"**): envuelve adentro de la tarjeta y no la desborda;
- el logo se ve **dorado**, no negro ni blanco (si se ve negro, falta el prefijo `-webkit-mask`);
- un código que no existe, uno en minúsculas y uno con espacios al final: los tres caen bien (los dos últimos **encuentran** la giftcard);
- una giftcard con `status = 'void'`: muestra "No encontramos esta giftcard";
- el botón de WhatsApp abre el chat con el texto puesto y los acentos bien.

- [ ] **Step 6: Puertas y commit**

Run: `npx tsc --noEmit && npm run lint && npm test && npm run build`
Expected: los cuatro en verde.

```bash
git add src/app/giftcard src/app/robots.ts
git commit -m "feat(giftcards): la pagina de quien recibe el regalo"
```

---

## Task 4: Las Server Actions

El único lugar de la app que escribe estas dos tablas.

**Files:**
- Create: `src/app/admin/giftcards/actions.ts`

**Interfaces:**
- Consumes: de la Tarea 2 — `validarGiftcard`, `generarCodigo`, `itemsBloqueados`. De `src/lib/staff.ts` — `getStaffProfile(userId)`, que devuelve `{ id, full_name, role, isProfessionalOnly }`.
- Produces:

```ts
export type RenglonInput = {
  id: string | null          // null = renglon nuevo
  serviceId: string | null   // null = texto libre
  serviceName: string
  detail: string | null
}
export type GiftcardInput = {
  recipientName: string | null
  fromName: string | null
  priceCents: number
  notes: string | null
  items: RenglonInput[]
}

export async function crearGiftcard(input: GiftcardInput): Promise<{ ok: boolean; error?: string; id?: string; code?: string }>
export async function editarGiftcard(id: string, input: GiftcardInput): Promise<{ ok: boolean; error?: string }>
export async function marcarItemUsado(itemId: string, usado: boolean): Promise<{ ok: boolean; error?: string }>
export async function anularGiftcard(id: string): Promise<{ ok: boolean; error?: string }>
export async function reactivarGiftcard(id: string): Promise<{ ok: boolean; error?: string }>
```

(`marcarItemUsado(itemId, false)` es el "deshacer": una sola acción para las dos direcciones, como `marcarUsado` del adviento.)

**El modelo a seguir es `src/app/admin/adviento/actions.ts`**: el helper `db()` con el cliente de service role, el helper `quienLlama()` que devuelve el perfil o `null`, y cada acción empezando por preguntarlo. Copiar esa forma.

- [ ] **Step 1: Los dos porteros**

- `quienLlama()` → el perfil si es staff activo y **no** `isProfessionalOnly`; si no, `null`. Idéntico al del adviento.
- `soloAdmin()` → el perfil sólo si `perfil.role === "admin"`; si no, `null`. Lo usan `anularGiftcard` y `reactivarGiftcard`, y nada más.

Toda acción sin perfil devuelve `{ ok: false, error: "No autorizado." }`.

- [ ] **Step 2: `crearGiftcard`**

Portero `quienLlama` → `validarGiftcard` → escribir.

Las dos tablas se escriben **todo o nada**, con el patrón de `createCombo` (`src/app/admin/actions.ts`): insertar la giftcard, insertar los renglones, y si los renglones fallan **borrar la giftcard** antes de devolver el error, para no dejar un link que no muestra nada.

El código se genera con `generarCodigo()`. **El unique de la base es el que manda**: si el insert vuelve con el código de error `23505`, generar otro y reintentar, **hasta tres veces**; a la cuarta devolver un error. Es el mismo patrón que el adviento.

`sort_order` de cada renglón es su posición en el array. `created_by` es `perfil.id`: queda quién la cargó.

Al final: `revalidatePath("/admin/giftcards")` y devolver `{ ok: true, id, code }` — el alta necesita el código para mostrar el link.

- [ ] **Step 3: `editarGiftcard`**

Portero `quienLlama` → `validarGiftcard` → **comprobar lo que no se puede tocar** → escribir.

La comprobación, que es la razón de ser de esta acción:

1. Leer de la base los renglones actuales de esa giftcard (`id`, `redeemed_at`).
2. `const bloqueados = itemsBloqueados(actuales)`.
3. Cada id bloqueado **tiene que seguir estando** en `input.items`, y con el mismo `serviceName` y el mismo `detail`. Si falta uno, o cambió, devolver `{ ok: false, error: "No se puede cambiar un tratamiento que ya se usó. Primero destachalo." }`.

Se comprueba **leyendo la base**, nunca confiando en lo que mandó el formulario.

Después actualiza `recipient_name`, `from_name`, `price_cents` y `notes`, y rehace los renglones **sin** tocar `code` ni `created_at`. Para rehacerlos, el camino de `updateCombo`: insertar los nuevos primero y **después** borrar los que no son nuevos, así la giftcard nunca queda un instante sin renglones.

`revalidatePath("/admin/giftcards")` y `revalidatePath("/admin/giftcards/" + id)`.

- [ ] **Step 4: `marcarItemUsado`, `anularGiftcard`, `reactivarGiftcard`**

- `marcarItemUsado(itemId, usado)`: portero `quienLlama`. Con `usado === true` escribe `redeemed_at = new Date().toISOString()` y `redeemed_by = perfil.id`; con `false` los pone en `null`.
- `anularGiftcard(id)`: portero **`soloAdmin`**. Escribe `status = 'void'`, `voided_at`, `voided_by = perfil.id`.
- `reactivarGiftcard(id)`: portero **`soloAdmin`**. Vuelve `status = 'active'` y pone `voided_at` y `voided_by` en `null`.

Las tres revalidan la lista y la ficha.

- [ ] **Step 5: Verificar los porteros, que es lo que no se ve**

Run: `grep -c "quienLlama\|soloAdmin" src/app/admin/giftcards/actions.ts`
Expected: al menos 8 (los 2 helpers + 6 llamadas, una por acción).

Run: `grep -n "soloAdmin()" src/app/admin/giftcards/actions.ts`
Expected: exactamente 2 — `anularGiftcard` y `reactivarGiftcard`, y ninguna otra.

- [ ] **Step 6: Puertas y commit**

Run: `npx tsc --noEmit && npm run lint && npm test && npm run build`
Expected: los cuatro en verde.

```bash
git add src/app/admin/giftcards/actions.ts
git commit -m "feat(giftcards): las acciones del panel, con portero por accion"
```

---

## Task 5: La lista y el menú

**Files:**
- Create: `src/app/admin/giftcards/page.tsx`
- Create: `src/app/admin/giftcards/copiar-link.tsx`
- Modify: `src/app/admin/layout.tsx`

**Interfaces:**
- Consumes: de la Tarea 2 — `estadoGiftcard`, `ETIQUETA_ESTADO`, `textoTratamiento`.
- Produces: `<CopiarLink url={string} />`, componente de cliente, reutilizado por las Tareas 6 y 7.

**Modelo a seguir:** `src/app/admin/packs/page.tsx` (estructura de lista) y `src/app/admin/adviento/page.tsx` (lista con filas y acciones). Las clases son las de `admin.css` que ya existen: `adm-card`, `adm-btn`, `adm-eyebrow`, `adm-sub`.

- [ ] **Step 1: El portero de la página**

`requireAdmin(userId)` de `src/lib/staff.ts` al principio, como hacen Packs y Clientas. Redirige sólo a las profesionales puras; admin y recepción pasan.

- [ ] **Step 2: La lista**

Las más nuevas primero (`created_at desc`). Por fila:

- el nombre, o **"Para vos"** si no tiene;
- los tratamientos, con los ya tachados en gris y con una rayita encima (`text-decoration: line-through`);
- un cartelito con `ETIQUETA_ESTADO[estado]`;
- el precio, la fecha y el código;
- `<CopiarLink url={"https://bylerivendler.com/giftcard/" + code} />`;
- la fila entera linkea a `/admin/giftcards/<id>`.

Arriba de todo, **"+ Nueva giftcard"** a `/admin/giftcards/nueva`.

- [ ] **Step 3: El buscador**

Un campo arriba de la lista que filtra **por código o por nombre**, sin distinguir mayúsculas. Es lo primero que hace Leri cuando le llega el WhatsApp con el código.

Vía `searchParams` (un `<form method="get">`, sin JavaScript), filtrando en la consulta con `ilike`. Dejar el campo con el valor buscado para que se vea qué está filtrado, y un "Ver todas" cuando hay filtro.

- [ ] **Step 4: `copiar-link.tsx`**

`"use client"`. Un botón que hace `navigator.clipboard.writeText(url)` y cambia el texto a **"¡Copiado!"** por dos segundos.

Si `navigator.clipboard` no está (pasa fuera de HTTPS), que **muestre el link como texto seleccionable** en vez de fallar en silencio: Leri tiene que poder llevarse el link igual.

- [ ] **Step 5: El menú**

En `src/app/admin/layout.tsx`, una entrada `<Link href="/admin/giftcards" className="adm-nav__item">Giftcards</Link>` dentro del bloque de admin/recepción, **justo después de Packs**.

- [ ] **Step 6: Verificar a ojo**

Con `npm run dev`: la lista carga vacía sin romperse, el menú muestra "Giftcards", el buscador filtra por código y por nombre, y "Copiar link" copia la URL completa.

- [ ] **Step 7: Puertas y commit**

Run: `npx tsc --noEmit && npm run lint && npm test && npm run build`
Expected: los cuatro en verde.

```bash
git add src/app/admin/giftcards/page.tsx src/app/admin/giftcards/copiar-link.tsx src/app/admin/layout.tsx
git commit -m "feat(giftcards): lista con buscador y entrada en el menu"
```

---

## Task 6: El alta

**Files:**
- Create: `src/app/admin/giftcards/giftcard-form.tsx`
- Create: `src/app/admin/giftcards/nueva/page.tsx`

**Interfaces:**
- Consumes: de la Tarea 2 — `precioSugerido`. De la Tarea 4 — `crearGiftcard(input: GiftcardInput)` y `editarGiftcard(id, input)`. De la Tarea 5 — `<CopiarLink url={...} />`.
- Produces:

```tsx
type GiftcardFormProps = {
  servicios: { id: string; name: string; priceCents: number; categoria: string }[]
  inicial?: { id: string; input: GiftcardInput; bloqueados: string[] }  // ausente = alta
}
export default function GiftcardForm(props: GiftcardFormProps)
```

El mismo componente sirve para alta y para edición: con `inicial` llama a `editarGiftcard`, sin él a `crearGiftcard`. La Tarea 7 lo reusa.

**Modelo a seguir:** `src/app/admin/packs/pack-form.tsx` y `src/app/admin/combos/combo-form.tsx` (filas de servicios que se agregan y se quitan).

- [ ] **Step 1: El formulario**

```
Para (nombre)      [ Delfi Rodríguez             ]  (opcional)
De parte de        [ Mamá                        ]  (opcional)

Tratamientos
  [ Masaje descontracturante ▾ ] [ detalle: 60 min ] [ quitar ]
  [ Limpieza facial profunda ▾ ] [ detalle:        ] [ quitar ]
  + Agregar tratamiento    + Agregar texto libre

Precio cobrado     [ $ 95.000 ]
Nota interna       [ Pagó la mamá, Silvia. Transferencia 2/12. ]
                     Sólo la ve el panel.

                 [ Crear giftcard ]
```

- El selector lista los servicios **activos**, agrupados por categoría.
- **"Agregar texto libre"** suma una fila sin selector: sólo un campo de texto donde Leri escribe lo que quiera ("Un pack de 6 sesiones de Vela Slim", "Un kit de regalo"). Esa fila va con `serviceId: null`.
- Debajo del nombre, cuando está vacío, una ayuda: **"Si todavía no sabés para quién es, dejalo vacío: la tarjeta va a decir «Para vos» y después se lo ponés."**
- **El precio** arranca en `precioSugerido(...)` de los servicios elegidos y se recalcula al agregar o quitar **hasta que Leri lo toca a mano**; desde ese momento no se mueve más. Lo que importa es lo que pagó la clienta, que casi nunca es la suma de lista. Guardar una bandera local de "ya lo tocó".
- Los errores que devuelve la acción se muestran arriba del botón, en español, sin códigos.

- [ ] **Step 2: La pantalla del alta**

`src/app/admin/giftcards/nueva/page.tsx`: portero `requireAdmin(userId)`, trae los servicios activos con su categoría y su `price_cents`, y renderiza `<GiftcardForm servicios={...} />`.

- [ ] **Step 3: Lo que se ve después de guardar**

Cuando `crearGiftcard` vuelve con `ok`, **no** rebotar callado a la lista. Mostrar una pantalla de confirmación con:

- **"Listo. Ya podés grabar la tarjeta."**
- el link completo, grande y legible: `https://bylerivendler.com/giftcard/GC-K7M2X9`
- `<CopiarLink />` bien visible;
- un link "Ver la giftcard" a `/admin/giftcards/<id>`.

Es el momento exacto en que Leri agarra la tarjeta NFC y la graba: el link tiene que estar ahí, no a dos clics.

- [ ] **Step 4: Verificar a ojo**

Con `npm run dev`: crear una con un tratamiento, otra con tres, otra con una fila de texto libre, y otra sin nombre. Confirmar que el precio se propone y deja de recalcular al tocarlo, que el link aparece al guardar, y que abrir ese link en otra pestaña muestra la página de la Tarea 3.

- [ ] **Step 5: Puertas y commit**

Run: `npx tsc --noEmit && npm run lint && npm test && npm run build`
Expected: los cuatro en verde.

```bash
git add src/app/admin/giftcards/giftcard-form.tsx src/app/admin/giftcards/nueva
git commit -m "feat(giftcards): alta con tratamientos, texto libre y el link para grabar"
```

---

## Task 7: La ficha y la edición

**Files:**
- Create: `src/app/admin/giftcards/[id]/page.tsx`
- Create: `src/app/admin/giftcards/[id]/acciones.tsx`
- Create: `src/app/admin/giftcards/[id]/editar/page.tsx`

**Interfaces:**
- Consumes: de la Tarea 2 — `estadoGiftcard`, `ETIQUETA_ESTADO`, `textoTratamiento`, `nombreParaLaTarjeta`, `itemsBloqueados`. De la Tarea 4 — `marcarItemUsado`, `anularGiftcard`, `reactivarGiftcard`. De la Tarea 5 — `<CopiarLink />`. De la Tarea 6 — `<GiftcardForm />`.
- Produces: nada que consuma otra tarea.

- [ ] **Step 1: La ficha**

Portero `requireAdmin(userId)`. Muestra: el nombre (o "Para vos"), el "de parte de", el estado, el precio, **la nota interna**, la fecha, el código y `<CopiarLink />`.

Por cada tratamiento: su texto, y **"Marcar usado"** o **"Deshacer"** según esté. En los ya tachados, la fecha y el nombre de quien lo tachó.

Arriba, un botón **"Editar"** a `/admin/giftcards/<id>/editar`.

- [ ] **Step 2: Anular y reactivar**

Al pie, **"Anular giftcard"** con confirmación (`¿Seguro? La clienta va a dejar de ver su giftcard.`) y, si ya está anulada, **"Reactivar"**.

**Los dos botones sólo se muestran si quien mira es admin** (`perfil.role === "admin"`; `getStaffProfile` lo devuelve). Que no se muestren no alcanza: las acciones lo vuelven a comprobar por su cuenta — eso ya está hecho en la Tarea 4.

Cuando está anulada, un cartel arriba de todo: **"Esta giftcard está anulada. Quien tenga la tarjeta ve «no encontramos esta giftcard»."**

- [ ] **Step 3: La edición**

`src/app/admin/giftcards/[id]/editar/page.tsx`: portero `requireAdmin(userId)`, trae la giftcard con sus renglones y los servicios activos, y renderiza el mismo `<GiftcardForm />` con `inicial={{ id, input, bloqueados: itemsBloqueados(items) }}`.

En el formulario, **los renglones bloqueados se ven pero no se pueden ni editar ni quitar**, con una nota al lado: **"Ya usado. Para cambiarlo, destachalo primero desde la ficha."**

Arriba, bien visible: **"El link de la tarjeta no cambia."** Es la duda que va a tener Leri cada vez que entre acá.

- [ ] **Step 4: Verificar a ojo lo que importa**

Con `npm run dev`, sobre una giftcard de tres tratamientos:

- tachar uno → el estado pasa a "A medias"; tachar los tres → "Usada"; deshacer uno → vuelve a "A medias";
- **editar el nombre y confirmar que el código y el link son los mismos de antes**;
- intentar quitar un tratamiento ya tachado: el formulario no deja;
- anular → la página pública pasa a "No encontramos esta giftcard"; reactivar → vuelve;
- **entrar con un usuario de recepción**: no ve los botones de anular ni reactivar, y sí puede crear, editar y tachar.

- [ ] **Step 5: Puertas y commit**

Run: `npx tsc --noEmit && npm run lint && npm test && npm run build`
Expected: los cuatro en verde.

```bash
git add src/app/admin/giftcards
git commit -m "feat(giftcards): ficha con tachado por tratamiento, anular y edicion"
```

---

## Revisión final

Antes de desplegar, una revisión adversarial del branch entero con el modelo más capaz (opus), apuntada a:

- que ninguna acción quede sin portero, y que anular/reactivar sean **sólo** de admin;
- que `editarGiftcard` no pueda tocar `code`, ni modificar o borrar un renglón ya tachado, comprobándolo **contra la base**;
- que la página pública no filtre nunca `price_cents` ni `notes`;
- que una giftcard anulada o inexistente no devuelva un error del servidor;
- que la escritura de las dos tablas sea todo o nada, en alta y en edición;
- que la migración sea puramente aditiva y no cree políticas de RLS.

Los hallazgos Críticos e Importantes se arreglan antes de desplegar.

## Despliegue

**Dos pushes, en este orden. Nunca juntos.**

1. **Push de la migración sola** — el commit de la Tarea 1 y nada más. Esperar a que el workflow `db-migrate` (se dispara con cualquier push que toque `supabase/migrations/**`) termine **en verde**. Si falla, se arregla antes de seguir: el código de abajo no funciona sin las tablas.
2. **Push del código** — las Tareas 2 a 7. Esperar a que Vercel deje la producción en `READY`.

Después, la prueba de verdad en producción: crear una giftcard, copiar el link, abrirlo desde un celular, grabar una tarjeta NFC y apoyarla. Lo que tiene que andar es la tarjeta, no el build.
