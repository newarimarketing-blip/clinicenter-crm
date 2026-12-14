-- 015 — Rastreamento de origem dos leads (anúncio Meta / Instagram / orgânico) e Pixel da Meta (API de Conversões)
alter table leads add column if not exists ad_id text;
alter table leads add column if not exists ad_title text;
alter table leads add column if not exists ad_source_url text;
alter table leads add column if not exists ad_platform text;     -- instagram | facebook
alter table leads add column if not exists ctwa_clid text;
alter table leads add column if not exists first_touch_at timestamptz;
create index if not exists leads_source_idx on leads (source);

-- credenciais de integrações: só o servidor (service role) lê; sem políticas = nenhum usuário do app acessa direto
create table if not exists integrations (
  key        text primary key,
  value      jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  updated_by uuid
);
alter table integrations enable row level security;
