# Descuento en el turno — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Que el salón pueda cobrar menos que el precio de lista en un turno, al cargarlo y sobre uno ya cargado, dejando registrado cuánto y por qué.

**Architecture:** `appointments.total_cents` pasa a ser el precio real y `list_cents` guarda el de lista — la misma forma que ya usa en producción el canje con puntos del Programa Cerca. Las patas del turno (`appointment_services.price_cents`) **no se tocan nunca**, así que la comisión de la profesional sigue corriendo sobre el precio de lista y ni Estadísticas ni el asistente de ChatGPT cambian una línea. Toda la cuenta y todas las reglas viven en un módulo puro con tests; las acciones del servidor sólo validan el rol, leen el turno y escriben.

**Tech Stack:** Next.js 16.2.4 (App Router), Supabase (service-role), TypeScript, vitest.

**Spec:** `docs/superpowers/specs/2026-12-13-descuento-en-el-turno-design.md` — leerla antes de la Tarea 1. El plan discute el cómo; el qué y el porqué están en la spec.

## Global Constraints

- **`AGENTS.md`: esta no es la Next.js que conocés.** Antes de escribir código, leer la guía que corresponda en `node_modules/next/dist/docs/`. Hacer caso a los avisos de deprecación.
- **`appointment_services.price_cents` NO SE TOCA NUNCA.** Es la decisión central de la spec (§3): el descuento lo absorbe el salón, la comisión sigue sobre el precio de lista. Cualquier tarea que escriba esa columna está mal.
- **No se tocan los mails, el portal ni el itinerario.** Ya leen `total_cents`: el precio con descuento les sale solo (spec §11). ⚠️ **Corrección del 14-dic, un día después de desplegar esto:** el usuario pidió que el **mail de confirmación** sí muestre el ahorro, y se hizo (ver la corrección en spec §11). Sólo ese mail y sólo en los turnos con descuento; el portal y el resto de los mails siguen igual.
- **Los tests se corren en PowerShell**, nunca en Git Bash: `npx vitest run` explota ahí con "Cannot read properties of undefined (reading 'config')" en *todos* los archivos, incluso los que no se tocaron.
- **`vitest.config.ts` no tiene el alias `@/`.** Dentro de `src/lib/servicios/` los imports entre módulos van relativos (`./descuentos`), y un módulo puro **no puede importar nada de `@/app/...`**.
- **`npm run lint` ya falla** con 12 errores de `react-hooks/set-state-in-effect` en `src/app/reserva/screens.tsx`, que no se tocan. El portón es `npx eslint <solo los archivos tocados>`.
- **La migración, una vez escrita en la Tarea 1, NO se modifica.** `supabase db push` marca las migraciones como aplicadas por número de versión: un archivo ya aplicado nunca se vuelve a leer. Si una tarea posterior necesita otra columna, va en un archivo de migración **nuevo**.
- **`.claude/settings.json` no se toca, no se agrega al stage y no se commitea.** Es un cambio del usuario.
- Textos de interfaz en **castellano rioplatense**; comentarios del código en castellano, como el resto del proyecto.
- Cada tarea termina con: `npx tsc --noEmit`, `npx vitest run` (PowerShell), `npx next build` y `npx eslint` sobre los archivos tocados.

## Review Focus

Los cinco casos que la spec implica y que más caro salen si nadie los prueba. Cada uno tiene su test en la tarea que lo contiene:

1. **Editar un descuento que ya existe** — tiene que recalcular desde `list_cents`, no desde el total ya rebajado. Si no, el precio se va a la mitad en silencio y la factura detrás (anti-objetivo 1). → Tarea 2.
2. **Precio final por debajo de lo ya cobrado** — tiene que rechazarse con el monto en el mensaje, no dejar un turno que debe plata negativa. → Tarea 2.
3. **Precio final por encima del precio de lista** — un "descuento" que sube el precio no es un descuento: se rechaza. → Tarea 2.
4. **Quitar un descuento de un turno que nunca tuvo uno** — tiene que ser inofensivo (el total queda igual), no romper ni poner el total en null. → Tarea 2.
5. **Un turno cuyo precio de lista es $0** — un porcentaje sobre $0 da $0 y el turno sigue siendo de $0; no puede devolver `NaN` ni un negativo. → Tarea 2.

---

### Task 1: La migración, sola

**Files:**
- Create: `supabase/migrations/20261213000000_descuento_turno.sql`

**Interfaces:**
- Consumes: nada.
- Produces: en `public.appointments`, tres columnas nullables: `list_cents int`, `discount_pct int` (0–100), `discount_reason text`.

- [ ] **Step 1: Escribir la migración**

Aditiva, con el mismo estilo de comentario que `20261203100000_giftcard_descuento.sql`: explicar *por qué* `list_cents` y no "monto descontado" (spec §8), y que `null` en `list_cents` significa "este turno no tiene descuento".

```sql
alter table public.appointments
  add column if not exists list_cents int
  check (list_cents is null or list_cents >= 0);

alter table public.appointments
  add column if not exists discount_pct int
  check (discount_pct is null or (discount_pct >= 0 and discount_pct <= 100));

alter table public.appointments
  add column if not exists discount_reason text;
```

- [ ] **Step 2: Verificar que el proyecto sigue compilando**

Run (PowerShell): `npx tsc --noEmit`
Expected: sin errores. (La migración no la corre nadie acá: la aplica el workflow `db-migrate` en el despliegue.)

- [ ] **Step 3: Commit — la migración va SOLA en su commit**

```bash
git add supabase/migrations/20261213000000_descuento_turno.sql
git commit -m "chore(db): list_cents, discount_pct y discount_reason en appointments (migracion sola, antes del codigo)"
```

---

### Task 2: El módulo puro — la cuenta y todas las reglas

**Files:**
- Create: `src/lib/servicios/descuentos.ts` (la regla de redondeo, compartida)
- Create: `src/lib/servicios/descuento-turno.ts`
- Create: `src/lib/servicios/descuento-turno.test.ts`
- Modify: `src/lib/servicios/giftcards.ts:113-117` (saca `precioConDescuento` y lo re-exporta desde `./descuentos`)

**Interfaces:**
- Consumes: `precioConDescuento(listaCents: number, descuentoPct: number): number`, hoy en `giftcards.ts:113`. Su regla es `Math.floor((lista * (100 - pct) + 50) / 100)`, con `pct` acotado a 0–100 y `lista` a ≥ 0. Y la función privada `dinero(cents)` de `giftcards.ts:120-125`, que ya pasa centavos a "$90.000".
- Produces:

```ts
// src/lib/servicios/descuentos.ts
export function precioConDescuento(listaCents: number, descuentoPct: number): number
/** Centavos a pesos como se dicen: "$90.000", con coma sólo si hay centavos. */
export function pesos(cents: number): string

// src/lib/servicios/descuento-turno.ts
export type ModoDescuento = "ninguno" | "porcentaje" | "precio-final"

export type EntradaDescuento = {
  modo: ModoDescuento
  /** Sólo en modo "porcentaje". Tal como lo escribió la usuaria, sin validar. */
  pct?: number | null
  /** Sólo en modo "precio-final", EN CENTAVOS. */
  finalCents?: number | null
  motivo?: string | null
}

export type ContextoDescuento = {
  /** El precio de LISTA del turno: `list_cents` si ya tiene descuento, si no `total_cents`. */
  listaCents: number
  /** Lo ya registrado como cobrado (`paid_cents`). */
  paidCents: number
  /** Es una sesión de un pack o de un programa. */
  esDePackOPrograma: boolean
  /** Tiene una Factura C emitida y no anulada. */
  tieneFacturaViva: boolean
}

/** Los cuatro valores que se escriben en `appointments`. `listCents: null` = el turno queda sin descuento. */
export type DescuentoResuelto = {
  totalCents: number
  listCents: number | null
  discountPct: number | null
  discountReason: string | null
}

export function validarDescuento(
  entrada: EntradaDescuento,
  ctx: ContextoDescuento
): { ok: true; valor: DescuentoResuelto } | { ok: false; error: string }

/** "lista $90.000 · 30% off", o "lista $90.000" sin porcentaje, o null si no hay descuento. */
export function textoDescuento(
  args: { listCents: number | null; discountPct: number | null },
  fmt: (cents: number) => string
): string | null
```

`modo: "ninguno"` **es** quitar el descuento: devuelve `{ totalCents: ctx.listaCents, listCents: null, discountPct: null, discountReason: null }`. Un solo camino de código para poner, editar y quitar — y por eso la regla del pack se chequea contra el resultado, no contra la entrada.

- [ ] **Step 1: Escribir los tests que fallan**

En `descuento-turno.test.ts`. El contexto base de los tests: `{ listaCents: 9_000_000, paidCents: 0, esDePackOPrograma: false, tieneFacturaViva: false }`.

```ts
describe("validarDescuento", () => {
  it("un porcentaje baja el total y guarda la lista", () => {
    const r = validarDescuento({ modo: "porcentaje", pct: 30, motivo: "Premio adviento #7" }, base)
    expect(r).toEqual({ ok: true, valor: { totalCents: 6_300_000, listCents: 9_000_000, discountPct: 30, discountReason: "Premio adviento #7" } })
  })

  it("un precio final se guarda tal cual, sin porcentaje", () => {
    const r = validarDescuento({ modo: "precio-final", finalCents: 3_000_000 }, base)
    expect(r).toEqual({ ok: true, valor: { totalCents: 3_000_000, listCents: 9_000_000, discountPct: null, discountReason: null } })
  })

  // Review Focus 1: el anti-objetivo 1. La lista que entra es SIEMPRE la de lista.
  it("editar un descuento que ya existe recalcula desde la lista, no desde el total rebajado", () => {
    // El turno ya está en 6.300.000 con lista 9.000.000; ahora se le pone 50%.
    const r = validarDescuento({ modo: "porcentaje", pct: 50 }, { ...base, listaCents: 9_000_000 })
    expect(r.ok && r.valor.totalCents).toBe(4_500_000) // no 3.150.000
  })

  // Review Focus 4
  it("quitar el descuento devuelve el total a la lista y limpia las tres columnas", () => {
    const r = validarDescuento({ modo: "ninguno" }, base)
    expect(r).toEqual({ ok: true, valor: { totalCents: 9_000_000, listCents: null, discountPct: null, discountReason: null } })
  })

  // Review Focus 2
  it("rechaza un precio final por debajo de lo ya cobrado, diciendo cuánto hay cobrado", () => {
    const r = validarDescuento({ modo: "precio-final", finalCents: 1_000_000 }, { ...base, paidCents: 5_000_000 })
    expect(r.ok).toBe(false)
    expect(!r.ok && r.error).toContain("50.000")
  })

  // Review Focus 3
  it("rechaza un precio final por encima de la lista", () => {
    expect(validarDescuento({ modo: "precio-final", finalCents: 9_000_001 }, base).ok).toBe(false)
  })

  it("rechaza un porcentaje fuera de 0 a 100", () => {
    expect(validarDescuento({ modo: "porcentaje", pct: 101 }, base).ok).toBe(false)
    expect(validarDescuento({ modo: "porcentaje", pct: -1 }, base).ok).toBe(false)
    expect(validarDescuento({ modo: "porcentaje", pct: 12.5 }, base).ok).toBe(false)
    expect(validarDescuento({ modo: "porcentaje", pct: null }, base).ok).toBe(false)
  })

  // Review Focus 5
  it("sobre una lista de $0 no explota: queda en $0", () => {
    const r = validarDescuento({ modo: "porcentaje", pct: 30 }, { ...base, listaCents: 0 })
    expect(r.ok && r.valor.totalCents).toBe(0)
  })

  it("100% deja el turno en $0, y es válido", () => {
    expect(validarDescuento({ modo: "porcentaje", pct: 100 }, base)).toMatchObject({ ok: true, valor: { totalCents: 0 } })
  })

  it("un turno con factura viva no acepta NI poner NI quitar", () => {
    const ctx = { ...base, tieneFacturaViva: true }
    expect(validarDescuento({ modo: "porcentaje", pct: 30 }, ctx).ok).toBe(false)
    expect(validarDescuento({ modo: "ninguno" }, ctx).ok).toBe(false)
  })

  // Spec §10.4: la regla del pack vale para poner y editar, NO para quitar.
  it("una sesión de pack no acepta un descuento, pero sí que se lo quiten", () => {
    const ctx = { ...base, esDePackOPrograma: true }
    expect(validarDescuento({ modo: "porcentaje", pct: 30 }, ctx).ok).toBe(false)
    expect(validarDescuento({ modo: "ninguno" }, ctx).ok).toBe(true)
  })

  it("el motivo se recorta y vacío pasa a null", () => {
    const r = validarDescuento({ modo: "porcentaje", pct: 30, motivo: "   " }, base)
    expect(r.ok && r.valor.discountReason).toBeNull()
  })
})

describe("textoDescuento", () => {
  const fmt = (c: number) => `$${c / 100}`
  it("con porcentaje dice la lista y el porcentaje", () => {
    expect(textoDescuento({ listCents: 9_000_000, discountPct: 30 }, fmt)).toBe("lista $90000 · 30% off")
  })
  it("sin porcentaje dice sólo la lista", () => {
    expect(textoDescuento({ listCents: 9_000_000, discountPct: null }, fmt)).toBe("lista $90000")
  })
  it("sin descuento no dice nada", () => {
    expect(textoDescuento({ listCents: null, discountPct: null }, fmt)).toBeNull()
  })
})
```

- [ ] **Step 2: Correr los tests para verificar que fallan**

Run (PowerShell): `npx vitest run src/lib/servicios/descuento-turno.test.ts`
Expected: FAIL, "Cannot find module './descuento-turno'".

- [ ] **Step 3: Crear `descuentos.ts` y hacer que `giftcards.ts` lo use**

Mover a `src/lib/servicios/descuentos.ts`, con sus comentarios:
- `precioConDescuento` de `giftcards.ts:113-117`. En `giftcards.ts`, importarlo de `./descuentos` y **re-exportarlo** (`export { precioConDescuento } from "./descuentos"`), para que su API pública y sus 64 tests sigan igual.
- la función privada `dinero(cents)` de `giftcards.ts:120-125`, renombrada a `pesos` y exportada. `giftcards.ts` la importa de `./descuentos` para su `textoPrecio`.

**Una sola copia de la regla de redondeo y una sola del formato de plata en toda la capa pura.** `validarDescuento` usa `pesos()` para poner el monto en sus mensajes de error; en pantalla el número lo sigue formateando `fmtPrice`, que es lo que usa el resto del panel (de ahí que `textoDescuento` reciba el formateador en vez de elegirlo).

- [ ] **Step 4: Implementar `descuento-turno.ts`**

`validarDescuento` resuelve primero el `DescuentoResuelto` del modo y después aplica los candados sobre el resultado (así la regla del pack puede distinguir poner de quitar). Mensajes en castellano, con el monto adentro cuando el error es sobre plata. El porcentaje tiene que ser un entero (`Number.isInteger`): "12,5 %" no es un caso real del salón y un decimal acá es un error de tipeo.

- [ ] **Step 5: Correr los tests para verificar que pasan**

Run (PowerShell): `npx vitest run`
Expected: PASS, todos los archivos — incluidos los 64 tests de `giftcards.test.ts`, que no deben haberse movido ni roto.

- [ ] **Step 6: Los portones**

Run (PowerShell): `npx tsc --noEmit`, después `npx eslint src/lib/servicios/descuentos.ts src/lib/servicios/descuento-turno.ts src/lib/servicios/descuento-turno.test.ts src/lib/servicios/giftcards.ts`
Expected: sin errores.

- [ ] **Step 7: Commit**

```bash
git add src/lib/servicios/descuentos.ts src/lib/servicios/descuento-turno.ts src/lib/servicios/descuento-turno.test.ts src/lib/servicios/giftcards.ts
git commit -m "feat(descuento): la cuenta y las reglas del descuento, en un modulo puro"
```

---

### Task 3: La acción del servidor sobre un turno ya cargado

**Files:**
- Modify: `src/app/admin/actions.ts` (agregar al final de la zona de turnos, cerca de `registrarPago` en `:456`)

**Interfaces:**
- Consumes: `validarDescuento`, `EntradaDescuento`, `DescuentoResuelto` de la Tarea 2 (acá sí con el alias: `@/lib/servicios/descuento-turno`).
- Produces:

```ts
export async function aplicarDescuento(
  appointmentId: string,
  entrada: EntradaDescuento
): Promise<{ ok: boolean; error?: string }>
```

Una sola acción para poner, editar y quitar: quitar es `{ modo: "ninguno" }`.

- [ ] **Step 1: Implementar `aplicarDescuento`**

En orden:

1. **El rol.** Admin y recepción, no una profesional sola (spec §10.1). `requireStaff()` no alcanza: usar el mismo criterio que `quienLlama()` en `src/app/admin/giftcards/actions.ts:58` — `getStaffProfile(user.id)` (de `@/lib/staff`) y rechazar si `!perfil || perfil.isProfessionalOnly`. Mensaje: "No tenés permiso para hacer descuentos."

   **Esto va en una función auxiliar de este mismo archivo** (`async function puedeDescontar(): Promise<boolean>`), porque la Tarea 5 necesita el mismo chequeo en `createAdminBooking` y dos copias del mismo candado de permisos es un defecto.
2. **Leer el turno:** `total_cents, paid_cents, list_cents, pack_purchase_id, combo_purchase_id`. Sin turno → "Turno no encontrado."
3. **Factura viva:** mismo chequeo que `facturacion/actions.ts:120-132` — `invoices` con `appointment_id` = este, `cbte_tipo = 11`, `estado = "emitida"`, `anulada = false`, con `.limit(1)` y mirando el largo del array (**no** `maybeSingle()`: tras anular hay dos filas y `maybeSingle` devolvería null, abriendo la guarda).
4. **Armar el contexto:** `listaCents: appt.list_cents ?? appt.total_cents` — **esto es la defensa del anti-objetivo 1**, el turno ya rebajado nunca es la base de la cuenta.
5. **Llamar a `validarDescuento`** y devolver su `error` tal cual si no pasa.
6. **Escribir** `total_cents`, `list_cents`, `discount_pct` y `discount_reason` en un solo `update`, condicionado a que `total_cents` siga siendo el que se leyó (`.eq("total_cents", appt.total_cents)`), igual que `registrarPago` hace con `expectedPaidCents`: si otra pantalla lo cambió en el medio, se rechaza en vez de pisarlo. Cero filas afectadas → "El turno cambió mientras lo editabas. Volvé a intentar."
7. `revalidatePath("/admin")` y `revalidatePath("/admin/turnos")`.

**No se toca `appointment_services`.** Tampoco `deposit_cents`: en los turnos del salón nace `deposit_paid: true` y nadie del panel lo lee.

- [ ] **Step 2: Verificar que compila y que no se rompió nada**

Run (PowerShell): `npx tsc --noEmit`, después `npx vitest run`
Expected: tsc sin errores; los tests siguen todos en verde (esta tarea no agrega tests: las reglas viven en el módulo puro de la Tarea 2, que ya las prueba).

- [ ] **Step 3: Los portones**

Run (PowerShell): `npx next build`, después `npx eslint src/app/admin/actions.ts`
Expected: sin errores.

- [ ] **Step 4: Commit**

```bash
git add src/app/admin/actions.ts
git commit -m "feat(descuento): aplicar, editar y quitar el descuento de un turno"
```

---

### Task 4: El descuento en el turno ya cargado, en pantalla

**Files:**
- Modify: `src/app/admin/_components/status-actions.tsx` (props en `:136-155`, estado en `:157-165`, el menú ⋯ y el panel de cobro)

**Interfaces:**
- Consumes: `aplicarDescuento` (Tarea 3). El precio de lista en el panel se formatea con `fmtPrice`, que este archivo ya importa — `textoDescuento` es de la Tarea 6, acá no se usa.
- Produces: tres props nuevas en `StatusActions`, que las dos pantallas de la Tarea 6 le pasan:

```ts
listCents?: number | null
discountPct?: number | null
comboLinked?: boolean
```

- [ ] **Step 1: Agregar la entrada "Descuento" al menú ⋯ y su panel**

Mismo patrón que el panel de cobro que ya está ahí (`payingOpen` / `savePago` / `clearPago`): un estado `descuentoOpen`, el modo (`"ninguno" | "porcentaje" | "precio-final"`), el número y el motivo. El panel muestra el precio de lista, lo que va a quedar, y dos botones: "Guardar" y, si el turno ya tiene descuento, "Quitar descuento" (que llama a `aplicarDescuento(id, { modo: "ninguno" })`).

Los pesos que escribe la usuaria se pasan a centavos con `parsePesosToCents`, el helper que ya usa `savePago` en este mismo archivo.

La entrada **no aparece** si `packLinked` o `comboLinked` (es una sesión de pack o de programa). El servidor igual lo rechaza; esconderlo es para no ofrecer algo que va a fallar.

- [ ] **Step 2: Distinguir un turno regalado de una sesión de pack**

En `:387-391`, el cartel de los turnos en $0 hoy dice "Cubierta por la factura del pack" o "Turno en $0 — no se factura". Agregar un tercer caso **antes** de esos dos: si `listCents != null` (o sea, está en $0 porque se lo regalaron), decir **"Regalado — no se factura"**.

- [ ] **Step 3: Verificar**

Run (PowerShell): `npx tsc --noEmit`, `npx vitest run`, `npx next build`, `npx eslint src/app/admin/_components/status-actions.tsx`
Expected: sin errores; los tests en verde.

- [ ] **Step 4: Commit**

```bash
git add src/app/admin/_components/status-actions.tsx
git commit -m "feat(descuento): el descuento y el quitar, en la fila del turno"
```

---

### Task 5: El descuento al cargar el turno

**Files:**
- Modify: `src/app/admin/actions.ts:1669-1678` (`AdminBookingInput`) y `:1780-1795` (el insert de `appointments`)
- Modify: `src/app/admin/nueva-reserva/nueva-reserva-form.tsx` (paso 3, junto al campo "Cobrado" en `:176`)

**Interfaces:**
- Consumes: `validarDescuento` (Tarea 2).
- Produces: en `AdminBookingInput`, `discount?: EntradaDescuento`.

- [ ] **Step 1: Aceptar el descuento en `createAdminBooking`**

El descuento se resuelve **adentro** de `createAdminBooking`, antes del insert (spec §10.8): el mail de confirmación a la clienta sale desde adentro de esa misma función, así que si se aplicara después, el mail saldría con el precio de lista.

Después de calcular `totalCents` (`:1721`) y antes del insert (`:1780`):

1. Si `input.discount` viene y su modo no es `"ninguno"`, chequear el rol con la función auxiliar `puedeDescontar()` que dejó la Tarea 3 en este mismo archivo — **no escribir el chequeo de nuevo**. Si no pasa, cortar con el mismo mensaje. (`createAdminBooking` usa `requireStaff()`, que deja pasar a cualquiera del equipo.)
2. Llamar a `validarDescuento(input.discount, { listaCents: totalCents, paidCents: 0, esDePackOPrograma: false, tieneFacturaViva: false })`.
3. Escribir en el insert `total_cents: valor.totalCents`, `list_cents: valor.listCents`, `discount_pct: valor.discountPct`, `discount_reason: valor.discountReason`, y calcular `deposit_cents` sobre el total **ya rebajado**.

Las patas se siguen insertando con `c.priceCents`, el precio de lista. No cambia.

- [ ] **Step 2: El bloque "Descuento" en el paso 3**

Al lado de "Cobrado". Tres opciones (sin descuento / un porcentaje / un precio final), el campo del número, el motivo, y el total resultante a la vista:

```
  Precio de lista              $90.000

  Descuento
  ( ) Sin descuento
  (•) Un porcentaje      [ 30 ] %      → queda $63.000
  ( ) Un precio final    [      ]

  Motivo  [ Premio adviento #7 — código ABC123        ]

  Total                        $63.000
```

La base del descuento es `grandTotalCents` (`:499`). El bloque **sólo se muestra si no hay pack ni programa elegido** (`!selectedPack && !selectedCombo`): con un pack adentro, ese total mezcla el pack con los tratamientos y un porcentaje sobre ese número no querría decir nada (spec §11).

El "Total" que ya muestra la pantalla y la validación del campo "Cobrado" (`:1406`) pasan a usar el total **con** descuento: si no, no la dejaría registrar el cobro de lo que efectivamente cobró.

- [ ] **Step 3: Verificar**

Run (PowerShell): `npx tsc --noEmit`, `npx vitest run`, `npx next build`, `npx eslint src/app/admin/actions.ts src/app/admin/nueva-reserva/nueva-reserva-form.tsx`
Expected: sin errores; los tests en verde.

- [ ] **Step 4: Commit**

```bash
git add src/app/admin/actions.ts src/app/admin/nueva-reserva/nueva-reserva-form.tsx
git commit -m "feat(descuento): elegir el descuento al cargar el turno"
```

---

### Task 6: Que el descuento se vea donde se ve el precio

**Files:**
- Modify: `src/app/admin/turnos/page.tsx` (tipo `:23-36`, select `:135-145`, el renglón del precio `:305-308`, y los dos `<StatusActions>` de `:353` y `:486`)
- Modify: `src/app/admin/page.tsx` (tipo `:24-25`, select `:65`, el renglón `:186-187`, el `<StatusActions>` de `:208`)

**Interfaces:**
- Consumes: `textoDescuento` (Tarea 2); las props `listCents`, `discountPct` y `comboLinked` de `StatusActions` (Tarea 4).
- Produces: nada que otra tarea use.

- [ ] **Step 1: Traer las columnas nuevas en las dos pantallas**

Agregar `list_cents, discount_pct, discount_reason, combo_purchase_id` a los dos `select` y a los dos tipos de fila. (La agenda hoy no trae `combo_purchase_id`; el panel de inicio tampoco.)

- [ ] **Step 2: Mostrar la lista debajo del precio**

Donde hoy dice `{a.duration_min} min · {fmtPrice(a.total_cents / 100)}` más el `<PaidBadge>`, agregar debajo el renglón que devuelve
`textoDescuento({ listCents: a.list_cents, discountPct: a.discount_pct }, (c) => fmtPrice(c / 100))`
cuando no es null, en 12px y `var(--ink-mute)`, igual que los otros subtítulos de esas filas:

```
  Vela Slim · 60 min · $63.000 · Pagado ✓
  lista $90.000 · 30% off
```

El **motivo** (`discount_reason`) se muestra en la misma zona, en la agenda, con el prefijo "Motivo: ". Es información del salón: ninguna de estas dos pantallas la ve una clienta.

- [ ] **Step 3: Pasarle las props nuevas a `StatusActions`**

En los tres llamados (`turnos/page.tsx:353` y `:486`, `admin/page.tsx:208`): `listCents={a.list_cents}`, `discountPct={a.discount_pct}`, `comboLinked={!!a.combo_purchase_id}`.

- [ ] **Step 4: Verificar**

Run (PowerShell): `npx tsc --noEmit`, `npx vitest run`, `npx next build`, `npx eslint src/app/admin/turnos/page.tsx src/app/admin/page.tsx`
Expected: sin errores; los tests en verde.

- [ ] **Step 5: Commit**

```bash
git add src/app/admin/turnos/page.tsx src/app/admin/page.tsx
git commit -m "feat(descuento): el precio de lista y el motivo, en la agenda y en el panel"
```

---

## Después de las seis tareas

1. **Revisión adversarial** de toda la rama, en el modelo más capaz, antes de desplegar.
2. **Despliegue en DOS pushes**, no uno:
   - El commit de la Tarea 1 (la migración) **solo**, primero. Esperar el verde del workflow `db-migrate` en GitHub Actions.
   - Después el resto del código. El código lee `list_cents` en cuatro pantallas: si sale antes que la columna, las rompe.
3. **Prueba a mano contra producción** antes de avisarle a la usuaria: cargar un turno con 30 %, confirmar que la agenda dice "lista $X · 30% off", que la Factura C sale por el precio con descuento, y que quitar el descuento devuelve el número exacto de antes. Borrar lo que se haya creado para probar.
