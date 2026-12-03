-- Giftcards: cómo se armó el precio. Leri cobra de dos maneras: a veces un
-- "30% off" sobre el total de lista de los tratamientos, y a veces un número
-- que decide ella sin calcular ningún porcentaje. Las dos tienen que poder
-- anotarse, y la ficha tiene que decir cuál fue.
--
-- Migración sola y aditiva: una columna nueva, nullable. Se despliega antes que
-- el código que la usa. No toca 20261203000000_giftcards.sql, que ya está
-- aplicada en producción.

-- null = se cargó un monto a secas (así quedan también todas las giftcards que
-- ya existen). price_cents sigue siendo SIEMPRE lo que se cobró de verdad, se
-- haya calculado como se haya calculado: el porcentaje es el registro de cómo
-- se llegó a ese número, no una fórmula viva, y no se recalcula nunca.
alter table public.giftcards
  add column if not exists discount_pct int
  check (discount_pct >= 0 and discount_pct <= 100);
