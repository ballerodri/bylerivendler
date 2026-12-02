-- Adviento: de "una sorpresa por persona" a "una por día, distinta cada día".
--
-- Como un calendario de adviento de verdad: la clienta vuelve cada día y abre
-- otra esfera. Antes la base sólo dejaba UNA fila por celular en toda la
-- edición, así que la que jugó el 1 veía su premio el 2 en vez de poder elegir.
--
-- Lo que cambia es el unique: pasa de (campaign, phone_key) a
-- (campaign, phone_key, door). Un celular puede tener hasta 24 filas, pero
-- nunca dos de la misma esfera — eso es lo que impide que, tocando dos veces o
-- con dos pestañas abiertas, le salgan dos premios por la misma puerta.
--
-- El viejo "una sola jugada por celular".
drop index if exists public.advent_picks_campaign_phone_idx;

-- Una esfera, una sola vez por celular y por edición.
create unique index if not exists advent_picks_campaign_phone_door_idx
  on public.advent_picks (campaign, phone_key, door);

-- Y UNA POR DÍA, también garantizado por la base y no sólo por el código: con
-- dos pestañas abiertas, dos toques en el mismo instante sobre esferas
-- DISTINTAS pasan los dos chequeos del servidor (ninguno ve todavía la jugada
-- del otro) y la clienta se lleva dos premios el mismo día. Con plata de por
-- medio, eso no puede depender de quién llega primero.
--
-- El día lo escribe el servidor (ar_day), no la base: la fecha argentina de un
-- timestamptz no se puede calcular en una columna generada porque la conversión
-- de zona horaria no es inmutable para Postgres. Las filas viejas quedan en
-- null y no molestan: el unique trata cada null como distinto, así que la
-- clienta que jugó el 1 de diciembre puede volver a jugar hoy.
alter table public.advent_picks
  add column if not exists ar_day date;

create unique index if not exists advent_picks_campaign_phone_day_idx
  on public.advent_picks (campaign, phone_key, ar_day);

-- Para traer todas las jugadas de una clienta de un saque (el árbol necesita
-- saber cuáles ya abrió, y el panel las agrupa por persona).
create index if not exists advent_picks_campaign_phone_lookup_idx
  on public.advent_picks (campaign, phone_key, created_at desc);
