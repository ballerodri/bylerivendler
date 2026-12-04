# Giftcards — Diseño

**Fecha:** 3 de diciembre de 2026
**Estado:** aprobado por Balle, listo para plan de implementación
**Urgencia:** lo necesita ya. No es un producto de Navidad con fecha de corte; es que lo quiere
andando. Primero el panel y la página funcionando; el confeti y el pulido fino, después.

---

## 1. Para qué existe esto

Leri vende una giftcard como vende cualquier otra cosa: en persona o por WhatsApp, cobrando
por transferencia. Lo que hoy no tiene es **dónde anotarla** ni **qué entregarle a la clienta**.

La idea es que el regalo sea un objeto: una tarjeta NFC. Leri carga la giftcard en el panel,
le sale un link, graba ese link en la tarjeta y se la da a quien la compró. La madre le
regala la tarjeta a la hija; la hija la apoya en el celular y se le abre una página linda con
su nombre y lo que le regalaron, y un botón para pedir el turno. Cuando viene al salón,
Leri tacha el tratamiento en el panel.

El caso que lo motivó, con las palabras de Balle: *"una madre le regala una giftcard a su hija
para un tratamiento en bylerivendler… eso me genera un link que yo puedo grabar en la tarjeta
NFC y cuando la clienta Delfi escanea el NFC se le muestra una página para clientas… de modo
muy sutil como la app y alegre."*

---

## 2. Objetivos

- Que quede **registro de cada giftcard**: para quién es, qué tratamientos tiene, cuánto se
  pagó, qué se usó y qué falta.
- Una **página de regalo** que se vea bien en el celular de quien la recibe, festiva pero
  dentro de la marca.
- Que Leri pueda **crear una giftcard y copiar el link en menos de un minuto**.
- Que quien la recibe pueda **pedir turno sin tener cuenta ni registrarse**.
- Que Leri pueda **encontrar la giftcard por su código** cuando le llega un WhatsApp.

## 3. No-objetivos (esta versión)

Ninguno de estos está descartado para siempre; están afuera de esta entrega a propósito.

- **Vender giftcards online.** La app no tiene pasarela de pago. La giftcard la carga Leri
  después de cobrar.
- **Giftcards por monto de plata**, con saldo que se descuenta. Decisión de Balle: *"por
  tratamientos para empezar y después vemos el tema de montos."*
- **Vencimiento.** Decisión de Balle: *"sin vencimiento de momento."* Agregarlo más adelante
  es una migración de una columna y un campo en el formulario.
- **Que la reserva online sepa de la giftcard** (que no le pida seña, que se canjee sola al
  terminar el turno). Es lo que toca el motor de reservas; ver el enfoque descartado.
- **Cualquier cosa que toque la facturación.** La giftcard no emite ni dispara facturas; ver
  "Cuando la clienta viene" en §10.
- **Mostrar giftcards en Estadísticas.**

## 4. Anti-objetivos

Cosas que harían fracasar esto aunque el código funcione.

- **Que la página le pida algo a quien recibe el regalo.** Ni registrarse, ni el teléfono, ni
  el mail. Abre el link y ve su regalo. La tarjeta es la llave.
- **Que la página parezca una promo del salón.** Tiene que parecer un regalo.
- **Que tocar la tarjeta dos veces consuma algo.** La página se puede abrir infinitas veces y
  no cambia nunca.
- **Tocar el motor de reservas.** Si esta entrega rompe una reserva real, salió mal aunque las
  giftcards anden.

---

## 5. Restricciones

- **Next.js 16.2.4, App Router.** `AGENTS.md` manda leer la guía correspondiente en
  `node_modules/next/dist/docs/` **antes** de escribir código. No es la versión de Next que
  cualquiera recuerda.
- **No hay pasarela de pago** en toda la app. Se cobra por transferencia, por fuera.
- **Supabase**: el servidor entra con la service role key. Las tablas nuevas llevan RLS
  prendida y **sin política pública**, igual que `advent_picks`.
- **Las Server Actions son alcanzables con un POST directo.** Todo lo que valida la pantalla
  se vuelve a validar en el servidor.
- **Módulos puros** en `src/lib/servicios/` con su `.test.ts` al lado. `vitest.config.ts`
  **no tiene alias `@/`**: dentro de los módulos puros los imports son relativos.
- **Deploy en dos pushes**: primero la migración sola (esperar que el workflow `db-migrate`
  termine en verde), después el código. Nunca juntos.
- **La usuaria no es desarrolladora.** Toda la UI en español rioplatense, sin jerga.

---

## 6. Enfoques considerados

### A · Simple, calcado del Calendario de Adviento — **ELEGIDO**

Página pública por código, sección propia en el panel, canje a mano. La giftcard no sabe nada
del motor de reservas; quien la recibe pide turno como cualquier otra clienta.

*A favor:* es exactamente la forma del adviento, que está en producción desde hace diez días y
funciona. Riesgo cero sobre lo que ya anda. Se entrega rápido.
*En contra:* Leri tiene que acordarse de tachar el tratamiento cuando la clienta viene.

### B · Integrado con el motor de reservas — descartado

Quien recibe la giftcard reserva *desde* la giftcard; el sistema sabe que ese turno ya está
pago, no le pide seña, y marca el tratamiento como usado solo.

*Descartado por Balle.* Toca `createBooking`, que es la parte más delicada de la app —maneja
packs, señas, pagos parciales y facturas— y **no tiene ningún test**. Es un proyecto aparte y
el riesgo no se justifica para la primera versión. Queda como fase 2 si Leri vende giftcards.

### C · Giftcard por monto de plata — descartado antes de presentarlo en detalle

*"$80.000 para usar en lo que quiera."* Obliga a llevar saldo, descontar parcial y mostrar
cuánto queda. Más trabajo y más cosas que pueden salir mal. Balle eligió empezar por
tratamientos.

---

## 7. El modelo de datos

Dos tablas. Migración nueva en `supabase/migrations/`, nombre con el formato de las que ya
están (`AAAAMMDDHHMMSS_giftcards.sql`).

```sql
-- La giftcard: a quién es, de parte de quién, y cuánto se pagó.
create table if not exists public.giftcards (
  id uuid primary key default gen_random_uuid(),

  code text not null,                 -- lo que va en el link y en la tarjeta NFC
  recipient_name text,                -- "Delfi". Texto libre, y puede estar vacío: ver abajo.
  from_name text,                     -- "Mamá". Opcional.
  price_cents int not null default 0 check (price_cents >= 0),
  notes text,                         -- nota interna de Leri. No la ve nadie más que el panel.

  status text not null default 'active'
    check (status in ('active', 'void')),
  voided_at timestamptz,
  voided_by uuid references public.staff(id) on delete set null,

  created_at timestamptz not null default now(),
  created_by uuid references public.staff(id) on delete set null
);

-- El código es lo que viaja en el link: no se puede repetir.
create unique index if not exists giftcards_code_idx on public.giftcards (code);
create index if not exists giftcards_created_idx on public.giftcards (created_at desc);

-- Cada tratamiento de la giftcard, que se tacha por separado.
create table if not exists public.giftcard_items (
  id uuid primary key default gen_random_uuid(),
  giftcard_id uuid not null references public.giftcards(id) on delete cascade,

  service_id uuid references public.services(id) on delete set null,
  service_name text not null,         -- foto del nombre al momento de crearla
  detail text,                        -- "abdomen", "60 min". Opcional, texto libre.
  sort_order int not null default 0,

  redeemed_at timestamptz,
  redeemed_by uuid references public.staff(id) on delete set null
);

create index if not exists giftcard_items_card_idx
  on public.giftcard_items (giftcard_id, sort_order);

-- Sin acceso público: la página y el panel entran por el servidor con la clave
-- de servicio, igual que el resto del proyecto.
alter table public.giftcards enable row level security;
alter table public.giftcard_items enable row level security;
```

**Por qué dos tablas y no un `jsonb` con la lista de tratamientos.** Cada tratamiento se tacha
por separado y guarda **quién** lo tachó y **cuándo**: eso es estado por fila. Con un `jsonb`,
tachar un tratamiento sería leer el array entero, modificarlo y volver a escribirlo, y dos
personas del salón haciéndolo a la vez se pisarían. Además es el mismo camino que ya tomó
`pack_purchases` para las sesiones.

**Por qué `service_name` repetido además de `service_id`.** Si Leri después renombra o borra un
servicio, la giftcard que ya está en la mano de alguien tiene que seguir diciendo lo que decía
cuando se regaló. Es la misma foto que guardan `pack_purchases.service_name` y las facturas.

**Por qué el mismo tratamiento puede estar dos veces.** Son dos filas. Si el regalo son dos
masajes, Leri agrega el masaje dos veces y los tacha de a uno. No hace falta una columna de
cantidad.

**Por qué el nombre es texto libre y no un `client_id`.** Quien recibe el regalo muchas veces
todavía no es clienta del salón — ese es justamente el punto de regalar una giftcard.

**Por qué el nombre puede quedar vacío.** Pasa que alguien compre "una giftcard para regalar"
sin haber decidido todavía a quién. Leri igual tiene que poder crearla en ese momento, porque
es cuando graba la tarjeta y la entrega. Después le pone el nombre desde la pantalla de
edición. Sin nombre, la tarjeta dice **"Para vos"**.

**Por qué `notes`.** `from_name` es la frase que se imprime en la tarjeta ("de parte de Mamá"):
es sentimental y la ve quien recibe el regalo. Lo que Leri necesita aparte es anotar lo suyo —
quién la compró de verdad, cómo pagó, el número de la transferencia— para poder cruzarlo con el
banco y para hacer la factura a mano. Eso va en `notes`, que **no sale nunca de la ficha del
panel**.

**`service_id` es nullable a propósito.** Además de servicios del catálogo, un renglón puede ser
**texto libre** sin servicio asociado: "Un pack de 6 sesiones de Vela Slim", "Un kit de regalo".
Son cosas que Leri va a querer regalar y que no entran como seis renglones del mismo servicio.
En ese caso `service_id` queda en `null` y `service_name` guarda lo que escribió Leri.

---

## 8. El módulo puro: `src/lib/servicios/giftcards.ts`

Con su `giftcards.test.ts` al lado. Imports relativos (vitest no resuelve `@/`).

```ts
export type EstadoGiftcard = "sin-usar" | "a-medias" | "usada" | "anulada"

export type ItemGiftcard = {
  serviceName: string
  detail: string | null
  redeemedAt: string | null
}

/** En qué anda la giftcard, mirando sus tratamientos. */
export function estadoGiftcard(items: ItemGiftcard[], status: "active" | "void"): EstadoGiftcard

/** "Vela Slim · abdomen", o "Masaje descontracturante" si no hay detalle. */
export function textoTratamiento(item: ItemGiftcard): string

/** Suma de los precios de los servicios elegidos, para proponerla en el formulario. */
export function precioSugerido(preciosCents: number[]): number

/** El mensaje que va pre-escrito en el WhatsApp. */
export function mensajeWhatsapp(args: {
  recipientName: string | null
  items: ItemGiftcard[]
  code: string
}): string

/** El nombre que va en la tarjeta: el de la giftcard, o "Para vos" si no hay. */
export function nombreParaLaTarjeta(recipientName: string | null): string

/** Un código corto, para el link y para dictarlo por teléfono. */
export function generarCodigo(azar?: () => number): string

/** Revalidación del servidor: lo mismo que pide la pantalla, otra vez. */
export function validarGiftcard(args: {
  recipientName: string
  items: { serviceId: string | null; serviceName: string }[]
  priceCents: number
}): { ok: true } | { ok: false; error: string }
```

**Reglas que tienen que quedar en los tests:**

- `estadoGiftcard`: `void` gana siempre y devuelve `"anulada"`, aunque todos los tratamientos
  estén tachados. Sin ninguno tachado → `"sin-usar"`. Todos tachados → `"usada"`. Algunos →
  `"a-medias"`. Una giftcard sin tratamientos no debería existir (lo impide la validación),
  pero si aparece una, `"sin-usar"`.
- `generarCodigo`: prefijo `GC-` y seis caracteres del alfabeto **sin I, O, 0 ni 1** — el
  mismo criterio y por la misma razón que `generarCodigo` del adviento: el código se dicta por
  teléfono y se lee de una captura de pantalla. El alfabeto se repite en este módulo en vez de
  compartirlo: el adviento es una campaña de un mes que en algún momento se borra entera, y no
  conviene que las giftcards dependan de él.
- `mensajeWhatsapp`: con un tratamiento dice el tratamiento; con varios los enumera separados
  por coma y la última con "y". Siempre lleva el código. Lleva el nombre si lo hay; si no,
  arranca directo ("¡Hola! Tengo una giftcard de By Leri Vendler para…").
- `nombreParaLaTarjeta`: devuelve `"Para vos"` con `null`, con `""` y con espacios en blanco.
- `validarGiftcard`: **el nombre puede faltar**; al menos un tratamiento; precio entero y no
  negativo. Cada renglón tiene que tener **o** un `serviceId` del catálogo
  **o** un `serviceName` escrito a mano que no esté vacío; un renglón sin ninguna de las dos
  cosas es un error.
- `precioSugerido`: suma sólo los renglones que son servicios del catálogo; los de texto libre
  no suman nada. Y es apenas una propuesta: para un servicio **por zona** el precio del catálogo
  es el de una zona, así que la suma va a estar visiblemente corta. No importa —Leri la pisa
  siempre con lo que cobró de verdad— pero el campo tiene que dejarse editar sin pelear.

---

## 9. La página de quien recibe el regalo

**Ruta:** `src/app/giftcard/[codigo]/page.tsx`, con su `giftcard.css` al lado (CSS propio de la
ruta, igual que `adviento.css` y `admin.css`).

```
export const dynamic = "force-dynamic"
metadata: robots { index: false, follow: false }   // se entra por la tarjeta, no por Google
```

### Lo que se ve

Diseño aprobado por Balle mirando mockups (opción "B · La tarjeta", con el logo arriba en
dorado parejo). De arriba a abajo, en una sola columna pensada para el celular:

```
┌──────────────────────────┐
│   ·  ·      ·     ·      │  ← confeti dorado/nude cayendo despacio
│                          │
│         [ LV ]           │  ← el logo, en dorado #b68a5f, ~96px de alto
│                          │
│  ┌────────────────────┐  │
│  │ GIFTCARD           │  │  ← la tarjeta dorada
│  │ Delfi              │  │
│  │ ✦ Masaje descontr. │  │
│  │ ✦ Limpieza facial  │  │
│  │ de parte de Mamá   │  │
│  └────────────────────┘  │
│                          │
│  [ Pedí tu turno por WA ]│  ← único botón, dorado
└──────────────────────────┘
```

**Detalles del diseño, ya decididos:**

- Fondo de la pantalla `#231f1c`. La tarjeta es un degradé `#3a332e → #231f1c → #2f2823` con
  borde `rgba(182,138,95,.75)`, esquinas de 12px, y un brillo diagonal por encima.
- **El logo va en dorado parejo `#b68a5f`.** El archivo `public/assets/logo-crop.png` es gris
  oscuro sobre fondo transparente (300×282, RGBA), así que **no se filtra: se usa como molde**
  (`mask: url(...) center / contain no-repeat` más `background: #b68a5f`, con el prefijo
  `-webkit-` para Safari). Así el dorado es exacto y no una aproximación. La caja respeta la
  proporción casi cuadrada del archivo: con 96px de alto, 102px de ancho.
- Nombre de quien recibe en Italiana (`--font-script`), 33px; si la giftcard no tiene nombre,
  ese renglón dice **"Para vos"** y la tarjeta se ve igual de bien. Tratamientos en Cormorant
  Garamond (`--font-serif`), 14px, con una estrellita dorada por renglón. "De parte de" en
  Cormorant itálica, chiquito.
- Un solo tratamiento se muestra como una línea suelta, sin estrellita; dos o más, como lista.
  La tarjeta tiene alto mínimo y crece hacia abajo en vez de apretar el texto.
- **Confeti**: tiritas de 4×9px en dorado, nude y nude-soft, cayendo con `animation` de CSS,
  cada una con su duración y su retraso. Apagado bajo `prefers-reduced-motion`.
- **El precio no se muestra nunca.**

### El único botón: WhatsApp

**No hay botón de reservar online, a propósito.** Lo había, y la revisión del documento mostró
que llevaba a `/reserva`, que le muestra el precio de cada tratamiento, el total y
*"Seña (30%) hoy"* con el aviso de que no se devuelve (`src/app/reserva/screens.tsx`). Es
exactamente el anti-objetivo №1: cotizarle un precio a alguien que acaba de recibir un regalo,
y pedirle plata por algo que ya está pago. Decisión de Balle: *"saquemos el botón de reservar
turno, dejemos el WhatsApp porque no hay que cobrar nada."*

El botón es un `wa.me` al número del salón, armado con `whatsappLink()` de
`src/lib/whatsapp.ts` (el mismo `11 3364-3359` que usa el reservador), con el texto ya escrito:

  > ¡Hola! Soy **Delfi**. Tengo una giftcard de By Leri Vendler para **Masaje descontracturante
  > y Limpieza facial profunda** (código **GC-K7M2X9**) y quería sacar un turno.

  Lleva el código para que Leri la encuentre en el panel sin tener que preguntar nada.
  WhatsApp deja editar el texto antes de mandarlo.

### Los tres estados de la página

| Situación | Qué ve |
|---|---|
| Giftcard activa (tachada o no) | **Siempre lo mismo**, la página completa. Decisión de Balle: *"la clienta sigue viendo lo mismo cada vez que escanea pero Leri ya sabe que ya se canjeó."* Los tratamientos usados **no** se muestran tachados. |
| El código no existe | Pantalla sobria, misma marca: "No encontramos esta giftcard", con el link de WhatsApp para preguntar. No un 404 pelado. |
| Giftcard anulada | **La misma pantalla de "no encontramos esta giftcard".** *(Decisión mía, no de Balle — ver §13.)* |

---

## 10. El panel

Tres pantallas bajo `/admin/giftcards`, con el CSS y los componentes que ya usa el resto del
panel (`adm-card`, `adm-btn`, `adm-label`, `adm-eyebrow`…).

**Quién entra:** admin y recepción. Las profesionales puras, no. Es el mismo portero que usan
Packs y Clientas: `requireAdmin(userId)` al principio de cada página (redirige sólo a
`role === "professional"`), y la misma comprobación **repetida dentro de cada Server Action**.

**Con una excepción: anular y reactivar son sólo de admin.** Anular destruye algo que alguien
pagó y que ya está en la mano de otra persona. Recepción crea giftcards y tacha tratamientos;
anular lo hace Leri. Es el mismo criterio que ya tiene el adviento, donde marcar una jugada la
hace recepción pero borrar una ya canjeada pide `role === "admin"`
(`src/app/admin/adviento/actions.ts`). En la ficha, el botón directamente no se muestra si
quien mira no es admin — y la acción lo vuelve a comprobar igual.

**El menú:** una entrada "Giftcards" en `src/app/admin/layout.tsx`, en el bloque de
admin/recepción, al lado de Packs.

### `/admin/giftcards` — la lista

Las más nuevas primero. Por fila: nombre de quien la recibe, los tratamientos (los ya tachados
en gris y con una rayita encima), un cartelito de estado (Sin usar / A medias / Usada /
Anulada), el precio, la fecha y el código. Un botón **"Copiar link"** en cada fila, que copia
`https://bylerivendler.com/giftcard/GC-XXXXXX` entero.

**Buscador por código o por nombre**, arriba de todo: es lo primero que hace Leri cuando le
llega el WhatsApp con el código.

### `/admin/giftcards/nueva` — crearla

```
Para (nombre)      [ Delfi Rodríguez                  ]
De parte de        [ Mamá                             ]  (opcional)

Tratamientos
  [ Masaje descontracturante  ▾ ] [ detalle: 60 min      ] [ quitar ]
  [ Limpieza facial profunda  ▾ ] [ detalle:             ] [ quitar ]
  + Agregar tratamiento    + Agregar texto libre

Precio cobrado     [ $ 95.000 ]   ← propuesto sumando los servicios, se puede pisar
Nota interna       [ Pagó la mamá, Silvia Rodríguez. Transferencia 2/12.   ]
                     Sólo la ve el panel.

                 [ Crear giftcard ]
```

- El selector de tratamientos lista los servicios **activos**, agrupados por categoría, igual
  que el resto del panel.
- **"Agregar texto libre"** suma un renglón sin servicio, donde Leri escribe lo que quiera:
  "Un pack de 6 sesiones de Vela Slim", "Un kit de regalo". Se tacha igual que los demás y no
  suma al precio propuesto.
- El **detalle** es texto libre y opcional. Existe para los servicios por zona (Vela Slim →
  "abdomen") sin tener que construir el selector de zonas acá: Leri escribe la zona y listo.
- El **precio propuesto** se recalcula al agregar o quitar tratamientos, pero una vez que Leri
  lo toca a mano deja de recalcularse solo: lo que importa es lo que pagó la madre, que casi
  nunca es la suma de lista.
- Al guardar, la pantalla muestra el link con un botón de copiar bien grande. Ese es el
  momento en que Leri graba la tarjeta NFC.

### `/admin/giftcards/[id]` — la ficha

Todo lo de la giftcard, el link con "Copiar link", la nota interna, y por cada tratamiento un
botón **"Marcar usado"** / **"Deshacer"** con la fecha y quién lo tachó. Abajo, **"Anular
giftcard"** (con confirmación, sólo admin) y, si ya está anulada, **"Reactivar"**.

Hay deshacer en las dos cosas a propósito: tachar el tratamiento equivocado o anular sin
querer tiene que poder arreglarse sin tocar la base.

### `/admin/giftcards/[id]/editar` — corregirla

**El código nunca cambia.** Es la única razón por la que esta pantalla existe: si la giftcard
no se pudiera corregir, un nombre mal escrito o un tratamiento equivocado obligaría a anularla
y crear otra — código nuevo, y una tarjeta NFC que a lo mejor ya está envuelta para regalo.
Arreglar un error de tipeo no puede costar una tarjeta.

Se puede cambiar el nombre, el "de parte de", el precio y la nota interna **siempre**. Los
tratamientos, **sólo los que todavía no están tachados**: se pueden quitar, agregar o editar.
Un tratamiento ya usado queda fijo (para moverlo, primero se destacha), porque es el registro de
algo que realmente pasó en el salón.

Reusa el mismo formulario que el alta, con los datos cargados.

### Las Server Actions — `src/app/admin/giftcards/actions.ts`

`crearGiftcard`, `editarGiftcard`, `marcarItemUsado`, `desmarcarItemUsado`, `anularGiftcard`,
`reactivarGiftcard`. Todas: portero de rol primero (admin+recepción, salvo anular y reactivar
que son sólo admin), después `validarGiftcard` (o la comprobación que corresponda), después
escribir, después `revalidatePath`.

`editarGiftcard` **no toca `code` ni `created_at`**, y rechaza cualquier intento de modificar o
borrar un renglón que tenga `redeemed_at`. Eso se comprueba en el servidor leyendo las filas
actuales, no confiando en lo que mandó la pantalla.

### Cuando la clienta viene: cómo se cobra y cómo se factura

**Nada de esto es código. Es cómo trabaja el salón, y está acá para que nadie invente otra
cosa.** Decisión de Balle: *"cuando Delfi venga, Leri debería poder cargar el turno como
cualquier otro y lo factura ahí y listo, para no hacer tanto lío."*

- El turno se carga **como cualquier otro**, con su precio normal, y **se factura ahí**.
- **La venta de la giftcard no se factura por separado.** Si se facturaran las dos cosas, la
  misma plata saldría dos veces y habría dos Facturas C por un solo servicio.
- `giftcards.price_cents` es **sólo un registro interno** de cuánto entró. No alimenta
  Estadísticas, no genera asientos, no habla con Facturación. Existe para que Leri sepa qué
  cobró por esa giftcard.
- Tachar el tratamiento en la ficha de la giftcard y cargar el turno son **dos cosas
  separadas**: la app no las conecta. Eso es lo que distingue esta versión del enfoque B.

**`crearGiftcard` escribe las dos tablas, y tiene que ser todo o nada.** Si fallan los
tratamientos después de crear la giftcard, queda una giftcard vacía con un link que no muestra
nada. El camino ya recorrido en este proyecto para esto está en `createCombo`
(`src/app/admin/actions.ts`, fase 1 de Programas): si el segundo insert falla, se borra lo
primero antes de devolver el error. Lo mismo vale para `editarGiftcard`.

**Choque de códigos:** el `unique` de la base es el que manda. Si el insert vuelve con `23505`,
se genera otro código y se reintenta (hasta tres veces). Es el mismo patrón que el adviento.

---

## 11. Seguridad y privacidad

- **El link es la llave, y no hay otra.** Quien tenga la tarjeta ve la giftcard. Es un regalo
  físico: funciona igual que un voucher de papel. Por eso el código es al azar y no corre
  (`GC-` + 6 caracteres de un alfabeto de 32 ≈ mil millones de combinaciones).
- **La página no pide ni guarda ningún dato** de quien la abre. No hay formulario, no hay
  cookie, no hay registro de visitas.
- **No se indexa**: `robots: { index: false, follow: false }` en la página, **y** `/giftcard`
  agregado al `disallow` de `src/app/robots.ts`, al lado de `/adviento`. Las dos cosas: el
  `disallow` evita que un buscador siquiera pida la URL.
- **Las dos tablas con RLS prendida y sin política pública.** Todo entra por el servidor con la
  service role key, como el resto del proyecto.
- El nombre de quien recibe el regalo es un dato personal y aparece en una URL que cualquiera
  con la tarjeta puede abrir. Es inevitable —es el punto del regalo— pero **no se agrega nada
  más**: ni teléfono, ni mail, ni el precio.

---

## 12. Qué queda a criterio de quien construye

- El reparto exacto entre componente de servidor y componente de cliente en la página pública.
  Lo único que pide el diseño es que el confeti y el "Copiar link" sean de cliente.
- Cómo se arma el selector de tratamientos repetibles en el formulario (estado local con una
  lista de filas, o campos con nombre indexado y `FormData`). Las dos están bien.
- Los nombres exactos de las clases CSS, siguiendo la convención de bloque de la ruta
  (`adv__door`, `adm-card` → algo como `gc__tarjeta`).
- Si la lista del panel pagina o no. Hoy no hay volumen; cuando lo haya, se agrega.
- El texto exacto de los carteles de error del formulario, mientras estén en español y digan
  qué hacer.

---

## 12 bis. La tarjeta física

Las tarjetas NFC **ya están compradas y son todas iguales: no tienen nada impreso**, ni nombre
ni número. Dos consecuencias para el diseño:

- **El link grabado es la única identidad de una tarjeta.** Mirándola no se sabe de quién es.
  Lo práctico es que Leri grabe la tarjeta en el momento de entregarla, no antes; si se mezcla,
  se resuelve apoyándola en el celular y viendo qué link tiene.
- **No hay QR.** Decisión de Balle: *"no quiero QR, asumamos que todos pueden leer NFC."* Si
  alguna vez un celular no lee la tarjeta, la salida es que Leri le pase el link por WhatsApp;
  siempre lo tiene a mano en el panel.

---

## 13. Decisiones que tomé yo y conviene que Balle mire

1. **Una giftcard anulada muestra "no encontramos esta giftcard"**, no su página linda. Balle
   dijo que la página no cambia cuando se *canjea*, y eso se respeta. Pero *anulada* es otra
   cosa: es una giftcard que no se debe honrar (se cargó mal, la madre se arrepintió). Seguir
   mostrándola como válida haría venir a alguien al salón por algo que no existe. Si Balle
   prefiere que también se vea igual, es cambiar una condición.
2. **Cada tratamiento se tacha por separado**, en vez de un solo interruptor para toda la
   giftcard. Con dos tratamientos, lo normal es que se usen en visitas distintas; con un solo
   interruptor Leri tendría que acordarse de marcarla recién en la última. Aprobado por Balle
   en la conversación.
3. **El código va dentro del mensaje de WhatsApp.** Le saca una pregunta a Leri. Balle no
   objetó; si molesta, se saca.
4. **El detalle por tratamiento es texto libre** en vez de un selector de zonas de verdad. Para
   el 95% de los casos alcanza y evita arrastrar toda la maquinaria de zonas acá.
5. **Hay pantalla de edición, y el código no cambia nunca.** Sin ella, un nombre mal escrito
   obliga a anular y rehacer la tarjeta NFC. Agregada después de la revisión del documento.
6. **Anular y reactivar son sólo de admin**; crear y tachar también los hace recepción.
7. **Hay una nota interna** en la giftcard, para que Leri anote quién la compró y cómo pagó.
   No la ve quien recibe el regalo.
8. **Un renglón puede ser texto libre**, sin servicio del catálogo, para regalar un pack o un
   kit sin tener que cargarlo como seis renglones iguales.
9. **Sin nombre, la tarjeta dice "Para vos".** Balle confirmó que puede no saberse el nombre
   al vender; esto es lo que se ve hasta que lo edita.

---

## 13 bis. Cómo se cargó el precio (agregado el 3 de diciembre, después del primer deploy)

Leri cobra de dos maneras y las dos tienen que poder anotarse:

- **"30% off"** — un descuento sobre el total de lista de los tratamientos elegidos.
- **Un número a secas** — el monto que cobró, sin porcentaje de por medio.

Palabras de Balle: *"a veces cobra no sé 30% off y a veces pone ella un número sin calcular
porcentaje."*

**Lo que se guarda:** una columna nueva `discount_pct int` en `giftcards`, nullable, con
`check (discount_pct >= 0 and discount_pct <= 100)`. `null` = se cargó un monto a secas.
`price_cents` sigue siendo siempre **lo que efectivamente cobró**, se haya calculado como
se haya calculado.

**El formulario** ofrece las dos maneras de llenar el precio. Con porcentaje, muestra la cuenta
a la vista: total de lista, descuento y resultado. Con monto, el campo de siempre.

**La ficha** dice cómo se cargó: "30% off sobre $100.000 → $70.000", o sólo el monto.

**Dos decisiones, mías:**

1. **El monto queda congelado.** Si después se le agrega o se le saca un tratamiento a la
   giftcard, `price_cents` **no** se recalcula. Lo que la clienta pagó ya pasó; el porcentaje
   queda como registro de cómo se armó el precio, no como una fórmula viva. Recalcular
   silenciosamente el precio de algo ya cobrado es la clase de error que nadie nota hasta que
   las cuentas no cierran.
2. **El porcentaje necesita precios de lista.** Los renglones de texto libre no tienen precio
   (`precioSugerido` los cuenta como 0), así que una giftcard hecha sólo de texto libre no tiene
   sobre qué calcular: en ese caso la pantalla pide el monto directo en vez de dejar un 0.

**Despliegue:** la migración del 3 de diciembre ya está aplicada en producción, así que esto va
en una migración NUEVA (`20261203100000_giftcard_descuento.sql`) y vuelve a ser el despliegue en
dos pushes.

---

## 14. Fuera de alcance, anotado para después

- Giftcards por monto de plata, con saldo.
- Vencimiento.
- Integración con el motor de reservas (el enfoque B).
- Vender giftcards desde la web.
- Presencia en Estadísticas.
- Un QR impreso como respaldo: **descartado explícitamente**, no pendiente.
