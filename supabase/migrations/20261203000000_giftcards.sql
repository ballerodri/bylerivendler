-- Giftcards: el salón carga una giftcard en el panel, le sale un link, y ese
-- link se graba en una tarjeta NFC que se le regala a alguien.
--
-- Migración sola y aditiva: no toca tablas existentes ni crea políticas.
-- Se despliega antes que el código que la usa.

-- La giftcard: a quién es, de parte de quién, y cuánto se pagó.
create table if not exists public.giftcards (
  id uuid primary key default gen_random_uuid(),

  code text not null,                 -- lo que va en el link y en la tarjeta NFC
  recipient_name text,                -- "Delfi". Texto libre, y puede estar vacío: se carga antes de saber a quién va.
  from_name text,                     -- "Mamá". Opcional.
  price_cents int not null default 0 check (price_cents >= 0),
  notes text,                         -- nota interna de Leri. No la ve nadie más que el panel.
  dedication text,                    -- el mensaje de quien regala para quien recibe. Se ve en la página pública (a diferencia de notes, que es interna).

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

  -- Nullable a propósito: un renglón puede ser texto libre sin servicio del
  -- catálogo ("Un pack de 6 sesiones"). En ese caso service_name guarda lo escrito.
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
