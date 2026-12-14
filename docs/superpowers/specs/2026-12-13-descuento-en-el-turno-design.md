# Descuento en el turno

Diseño · 13 de diciembre de 2026

## 1. Qué es y por qué

Hoy el salón no puede cobrar menos que el precio de lista. El precio del turno
sale siempre del precio del servicio, y no hay ningún lugar donde decir "a esta
clienta le cobré menos, y por esto".

El disparador son los 24 premios del Calendario de Adviento 2026, que ya está
vivo y repartiendo: porcentajes (15, 20, 25, 30 %), precios fijos ("un facial a
$30.000", "limpieza de espalda + peeling: $40.000"), 2x1 ("2x1 en
Radiofrecuencia facial") y regalos ("con tu facial, tenés de regalo una sesión
de Vela Up"). Leri está cargando esos turnos y no puede aplicar el premio.

Pero el problema es más viejo y más ancho que el adviento: cada vez que le hace
precio a una amiga, corrige un error o inventa una promo, hoy tiene que elegir
entre mentirle a la app o mentirle a la AFIP. Sin un descuento de verdad:

- **La factura sale mal.** La Factura C desde el turno se emite por
  `appointments.total_cents`, o sea por el precio de lista, no por lo que
  cobró.
- **Las estadísticas le mienten.** El ingreso del mes suma `total_cents` de los
  turnos completados: cada turno con descuento le infla el mes por la
  diferencia.
- **El turno queda "debiendo".** Como `total_cents` sigue siendo el de lista y
  lo cobrado es menos, la app lo muestra como pago parcial para siempre.

## 2. Esto no es un mecanismo nuevo

Cuando una clienta canjea un tratamiento con puntos del Programa Cerca, el
turno se guarda con `total_cents: 0`, las patas del turno
(`appointment_services.price_cents`) conservan el precio de lista, y el motivo
queda en las notas internas (`"Canjeado con N pts del Programa Cerca"`).

O sea que en este proyecto ya existe, y en producción, la forma exacta que
hace falta: **`total_cents` es el precio real, el precio de lista queda en las
patas, y el motivo se escribe aparte.** El descuento es ese mismo canje,
generalizado a cualquier motivo y a cualquier monto. No se inventa nada.

## 3. Quién paga el regalo

**Decisión de la usuaria: lo paga el salón.** Cuando Leri hace un descuento
sobre un tratamiento que atendió otra profesional, esa profesional cobra su
comisión sobre el **precio de lista**, como si no hubiera descuento. El adviento
y los precios a amigas son decisiones de Leri, no de ellas; y en un 2x1 la
profesional igual hizo los dos tratamientos.

Eso define el modelo entero, y lo simplifica:

| Número | Dónde vive | Qué pasa con el descuento |
|---|---|---|
| El total del turno | `appointments.total_cents` | **Baja** al precio real |
| El precio de cada pata | `appointment_services.price_cents` | **No se toca**: queda en lista |

Los dos únicos lugares que leen el precio de las patas son el ranking por
profesional de Estadísticas (con su reparto salón/profesional, `parteDelSalon`)
y el asistente de ChatGPT, que es de sólo lectura. Los dos quedan correctos sin
cambiar una línea.

> **Precisión (13-dic, la encontró la revisión final).** "Correctos" vale para
> los **números**, no para el texto del asistente: su detector de canjes es
> `total_cents === 0` con patas en más de 0, que es justo lo que cumple un
> turno regalado al 100 %, así que lo cuenta como "canjeado con puntos". Y un
> descuento parcial le produce la diferencia entre lo cobrado y el precio de
> lista sin ninguna línea que la explique. No se arregla acá (es sólo lectura y
> todavía no está conectado), pero queda anotado.

**Los dos números van a dejar de coincidir, y está bien.** El ingreso del mes
(suma de totales) va a dar menos que la suma de lo que ganaron las
profesionales, y la diferencia es exactamente lo que el salón regaló. Que nadie
lo "arregle" más adelante creyendo que es un error: es la política de §3.

## 4. Objetivos

1. Leri puede cobrar menos que el precio de lista, al cargar el turno **y**
   sobre un turno ya cargado, y queda registrado **cuánto** y **por qué**.
2. Los dos modos cubren los 24 premios del adviento: un **porcentaje** o el
   **precio final** escrito a mano.
3. Con el descuento puesto, la Factura C, el ingreso del mes y el saldo del
   turno salen todos por el precio real, y la comisión de la profesional por el
   de lista, sin tocar ninguna de esas pantallas.
4. El precio de lista del turno no se pierde: se puede ver qué se regaló, y se
   puede quitar el descuento y volver atrás **exacto**.

## 5. No-objetivos

- Descuento por tratamiento dentro de un mismo turno (ver §7, opción B).
- Descuentos en packs y programas (ver §12).
- Que la clienta se aplique un descuento sola desde la web.
- Leer el código de adviento y deducir el premio (ver §7, opción C).
- Una pantalla de "cuánto regalé este mes". Los datos quedan guardados para
  poder hacerla después; la pantalla no es parte de esto.
- Cambiar el reparto salón/profesional. Sigue corriendo sobre el precio de
  lista, igual que hoy (§3).

## 6. Anti-objetivos

Esto sería un fracaso aunque funcione:

1. **Que un descuento se aplique dos veces.** Editar el descuento de un turno
   que ya tiene uno y que la cuenta salga sobre el precio ya rebajado: el
   precio se iría a la mitad en silencio, y la factura detrás. La defensa es
   §10.6: siempre se recalcula desde `list_cents`.
2. **Que la factura y el turno digan cosas distintas.** Bajar el precio después
   de haber emitido la Factura C deja un comprobante fiscal que no coincide con
   nada.
3. **Que la clienta vea por qué le hicieron precio.** El motivo es del salón:
   "premio adviento", "amiga de Leri", "se lo compensé por la demora". Nada de
   eso puede salir en el portal ni en un mail.
4. **Que una profesional pueda bajar precios.**

## 7. Las formas que se consideraron

**A — Un descuento por turno, con dos modos. ← la elegida**
Un campo "Descuento" en Nueva reserva y en el turno ya cargado: o un
porcentaje, o el precio final a mano, más un motivo en texto libre. Baja
`total_cents`; las patas no se tocan (§3).

**B — Un descuento por tratamiento.** Cada servicio del turno con el suyo. Más
preciso cuando el turno tiene dos tratamientos y el premio aplica a uno solo
("25 % off en Radiofrecuencia"), pero es mucha más pantalla y casi todos los
turnos son de un tratamiento. El modo "precio final" de la opción A ya resuelve
ese caso, escribiendo el número que queda. Se puede agregar después encima de
la A sin romper nada.

**C — Atado al código de adviento.** Leri pega el código y la app aplica el
premio sola. No sirve: los 24 premios están escritos en castellano ("con tu
facial, tenés de regalo la aplicación de exosomas nacionales con Dermapen"),
no son números que la app pueda interpretar — habría que traducir los 24 a mano
igual, y a mano se escriben más rápido. Además el adviento se termina el 31 y
el descuento se va a querer todo el año.

**Por qué la A:** es la misma forma que las giftcards, que Leri ya usa
(porcentaje o monto), y los dos modos alcanzan para los 24 premios — los
porcentajes van directo; "facial a $30.000" va como precio final; el 2x1
también (dos tratamientos, precio final = el de uno); y los regalos "con tu
facial llevás X" igual (precio final = el precio del facial).

## 8. Los datos

Tres columnas nuevas en `appointments`, todas nullables — la enorme mayoría de
los turnos no tiene descuento y no cambia en nada:

| Columna | Tipo | Para qué |
|---|---|---|
| `list_cents` | `int` null | Lo que el turno valía a precio de lista. **Null = no tiene descuento.** |
| `discount_pct` | `int` null, 0–100 | Sólo cuando se usó el modo porcentaje. En el modo precio final queda null. |
| `discount_reason` | `text` null | Por qué. Texto libre, interno. |

**Por qué guardar el precio de lista y no el monto descontado:** el número que
todo el mundo lee río abajo es `total_cents`, y tiene que ser el precio real.
Guardando `list_cents` aparte, nada de lo que ya existe cambia, el precio de
lista no se pierde, y editar o quitar el descuento siempre recalcula desde ahí
— que es la única defensa real contra el anti-objetivo 1.

**Nada se guarda por pata.** Como las patas no se tocan (§3), quitar el
descuento es devolver `total_cents = list_cents` y poner las tres columnas en
null: exacto, sin redondeos que deshacer.

Migración aditiva, en un archivo, **empujada sola antes del código** (la regla
de los dos pushes de este proyecto).

## 9. El módulo puro

`src/lib/servicios/descuento-turno.ts`, con sus tests al lado. Acá vive toda la
cuenta, porque acá un error se traduce en plata y en un comprobante fiscal.

- `precioConDescuento(listaCents, pct)` — cuenta con enteros, la misma que ya
  usan las giftcards (`src/lib/servicios/giftcards.ts`). **Una sola
  implementación de la regla de redondeo en todo el proyecto**; cómo compartirla
  queda a criterio de quien lo construya (§13). Dos copias, no.
- `validarDescuento(...)` — todas las reglas de §10 en un solo lugar,
  devolviendo el mensaje en castellano. Es la parte que más tests necesita:
  porcentajes fuera de rango, precio final por encima de la lista, precio final
  por debajo de lo ya cobrado, turno de pack, turno ya facturado.

No hay reparto entre patas, y por lo tanto no hay función que lo haga.
(Si alguien busca un precedente de reparto en `payments.ts`, la función se llama
`distributePayment` y reparte **secuencialmente**, llenando un turno antes de
pasar al siguiente: no es el criterio de nada de acá.)

## 10. Las reglas (revalidadas en el servidor)

Las acciones son alcanzables por POST directo: cada una revalida el rol y los
datos, como el resto del proyecto.

1. **Quién.** Admin y recepción. Una profesional sola, no. (Es el chequeo
   `quienLlama()` que ya usan adviento y giftcards.) Decisión mía: la persona
   del mostrador es la que ve el código de adviento cuando la clienta llega.
   Es fácil de apretar a sólo-admin si después se quiere.
2. **Nunca sobre un turno con factura viva** (Factura C emitida y no anulada).
   Mensaje: hay que anularla primero. Anti-objetivo 2.
3. **Nunca por debajo de lo ya cobrado** (`paid_cents`). Mensaje con el monto:
   primero se corrige el cobro.
4. **Nunca sobre una sesión de pack o de programa** (`pack_purchase_id` o
   `combo_purchase_id` con valor). §12. **Esta regla vale para poner y para
   editar, no para quitar:** al completar un turno suelto, "¿Descontar de un
   pack?" le escribe `pack_purchase_id` sin tocar el total, y un turno así no
   puede quedar con un descuento que ya no se pueda sacar.
5. **Rangos.** Porcentaje entre 0 y 100. Precio final entre 0 y el precio de
   lista: un "descuento" que sube el precio no es un descuento.
6. **Recalcular siempre desde `list_cents`**, nunca desde el total ya rebajado.
   Anti-objetivo 1.
7. **Quitar el descuento** devuelve `total_cents` a `list_cents` y deja las tres
   columnas en null.
8. **Al cargar el turno, el descuento se escribe adentro de
   `createAdminBooking`**, no después como el cobro: va en el mismo `insert`
   que el resto del turno, así que o quedan los cuatro valores o no queda
   ninguno. Aplicarlo después, como se aplica el cobro, dejaría una ventana en
   la que el turno existe con el precio de lista, y un fallo en el segundo paso
   dejaría un turno sin el descuento que la usuaria ya confirmó.

   > **Corrección (13-dic, la encontró la revisión final).** La primera versión
   > de esta sección justificaba lo anterior diciendo que el mail de
   > confirmación sale desde adentro de esa función y saldría con el precio de
   > lista. **Era falso:** `src/lib/email/confirm-purchase.ts` no lleva ningún
   > precio. La conclusión no cambia, pero la razón sí, y queda escrita porque
   > es lo único que frena a alguien de "simplificar" esto más adelante.

## 11. Dónde se ve

**Al cargar el turno** (Admin → Nueva reserva, paso 3): un bloque "Descuento"
al lado de "Cobrado", con los dos modos y el motivo.

```
  Precio de lista              $90.000

  Descuento
  ( ) Sin descuento
  (•) Un porcentaje      [ 30 ] %      → queda $63.000
  ( ) Un precio final    [      ]

  Motivo  [ Premio adviento #7 — código ABC123        ]

  Total                        $63.000
  Cobrado                      [ 63000 ]
```

El bloque **sólo aparece cuando la compra no incluye un pack ni un programa**
(decisión mía). Con un pack en la compra, el "Total" de esa pantalla mezcla el
pack con los tratamientos y un porcentaje sobre ese número no querría decir
nada. Si vende un pack y un tratamiento juntos y quiere descontar el
tratamiento, lo hace después sobre ese turno desde la agenda, que es el mismo
camino de siempre.

**Sobre un turno ya cargado** (agenda y panel de inicio): una acción
"Descuento" en el mismo menú donde hoy registra el cobro, con los mismos dos
modos, el motivo, y un "Quitar descuento". Es el caso más frecuente: Leri
reserva por teléfono y se entera del premio cuando la clienta llega.

**Donde el turno muestra su precio**, el precio real con el de lista al lado:

```
  Vela Slim · 60 min · $63.000
  lista $90.000 · 30% off
```

El **motivo** se ve en el detalle del turno, del lado del salón. No es una
pantalla nueva: son dos renglones en las que ya existen.

**Un turno regalado del todo** (precio final $0) no se puede facturar — no hay
nada que facturar — igual que hoy una sesión de pack o un canje con puntos.
Pero el cartel tiene que decir que fue **regalado**, no que está "cubierto por
la factura del pack", que es lo que diría hoy. Se distingue por `list_cents`
(decisión mía).

**Lo que ve la clienta** (decisión de la usuaria): **sólo el precio final**, en
su portal y en el mail. Ve $63.000 y nada más — ni el precio de lista, ni el
porcentaje, ni el motivo. Como esas pantallas ya leen `total_cents`, les sale
solo: no hay que tocar los mails, el portal ni el itinerario. Si algún día se
quiere mostrar el ahorro, se agrega encima sin rehacer nada.

> **Corrección (14-dic, al día siguiente): el usuario cambió esto para el
> MAIL.** Se agrega encima, como decía el párrafo de arriba. Dos precisiones
> sobre la premisa, porque la primera versión de esta sección la dejó mal:
>
> - El mail de confirmación **nunca mostró ningún precio**, ni el final:
>   `confirm-purchase.ts` no llevaba plata. Así que esto no fue "mostrar también
>   la lista", fue meter plata en un mail que no tenía.
> - **Sólo en los turnos CON descuento.** Un turno normal sigue sin hablar de
>   plata, byte por byte igual que antes. Un turno con descuento suma un
>   renglón: `Este turno: precio de lista $40.000 · 15% off · precio final
>   $34.000`.
> - **"Este turno:" no es relleno.** Una compra puede tener un turno con
>   descuento y otro sin, y entonces ese renglón es el único número del mail;
>   sin esas dos palabras la clienta lo lee como el total de la compra.
> - **El motivo sigue sin salir nunca.** El anti-objetivo 3 no se tocó: el mail
>   ni siquiera trae `discount_reason` de la base.
>
> El portal y el resto de los mails **no** cambiaron: siguen mostrando sólo el
> precio final.

## 12. Packs y programas: por qué quedan afuera

El precio de un pack no vive en el turno: vive en `pack_purchases`, y las
sesiones 2 en adelante son turnos de $0. Ya está anotado en este proyecto que
**el precio de un pack no se puede mover entre turnos** porque choca con la
facturación por turno (saldrían dos Facturas C). Un descuento sobre un pack es
un trabajo propio, con su propio diseño. Acá se bloquea con un mensaje claro en
vez de hacer algo a medias.

Para un premio de adviento sobre un pack ("15 % de descuento en un pack de Depi
definitiva"), por ahora sigue el camino de hoy: factura manual desde
Facturación → Nueva, con el monto escrito a mano.

## 13. Lo que queda a criterio de quien lo construya

- Cómo compartir la cuenta del porcentaje con las giftcards sin duplicarla
  (mover a un módulo chico que las dos importen, o importar de una a la otra).
  Lo que no se acepta es dos copias de la regla de redondeo.
- Los nombres exactos de las funciones y de las acciones del servidor.
- Si la acción sobre el turno ya cargado vive en el mismo componente que el
  cobro o en uno al lado.
- El detalle visual, dentro de lo que ya usa el panel (`admin.css`).

## 14. Decisiones mías, no de la usuaria

Balle delegó el cómo ("armemoslo de la forma que creas conveniente"). Éstas las
tomé yo, y están acá para que las pueda rechazar:

1. Admin y recepción, no sólo admin (§10.1).
2. Packs y programas afuera, con un mensaje claro (§12).
3. Dos modos y no tres: no hay "monto a descontar" ($15.000 menos), porque
   "precio final" ya lo cubre y una cuenta menos es un error menos.
4. En Nueva reserva, el bloque no aparece si hay un pack o un programa en la
   compra (§11).
5. Un turno regalado del todo dice "regalado", no "cubierto por el pack" (§11).
6. La regla de packs no bloquea *quitar* un descuento (§10.4).

Las dos decisiones de la usuaria están marcadas donde corresponde: quién paga
el regalo (§3) y qué ve la clienta (§11).

## 15. Fuera de alcance

Pantalla de "cuánto regalé"; descuento por tratamiento; descuentos en packs;
leer códigos de adviento; cualquier cambio en la reserva pública; cualquier
cambio en el reparto salón/profesional.
