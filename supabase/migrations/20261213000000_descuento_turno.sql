-- Descuento en el turno: Leri le cobra a una clienta menos que el precio de
-- lista de los tratamientos del turno. Hay que poder anotar cuánto era el precio
-- de lista, qué porcentaje se aplicó y por qué.
--
-- Migración sola y aditiva: tres columnas nuevas en appointments, todas nullable.
-- Se despliega antes que el código que la usa.

-- Se guarda el precio de LISTA y no el monto descontado (spec §8), por dos
-- razones: total_cents tiene que seguir siendo SIEMPRE el precio real, que es lo
-- que leen todos los demás (facturas, reportes, la ficha); y editar o quitar un
-- descuento recalcula siempre desde el precio de lista, que es la única defensa
-- real contra aplicar el mismo descuento dos veces.
--
-- null en list_cents = este turno no tiene descuento. Así quedan también todos
-- los turnos que ya existen.
alter table public.appointments
  add column if not exists list_cents int
  check (list_cents is null or list_cents >= 0);

-- El porcentaje con el que se llegó al total: es el registro, no una fórmula
-- viva. Igual que en giftcards, no se recalcula solo.
alter table public.appointments
  add column if not exists discount_pct int
  check (discount_pct is null or (discount_pct >= 0 and discount_pct <= 100));

-- Motivo libre del descuento, para que quede escrito por qué se hizo.
alter table public.appointments
  add column if not exists discount_reason text;
