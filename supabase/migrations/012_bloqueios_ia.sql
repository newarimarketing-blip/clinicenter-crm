-- 012 — Bloqueios da agenda para a IA
-- Dias/turnos/horários em que a Marcelia NÃO oferece nem marca consultas de um profissional.
-- A equipe continua podendo agendar manualmente nesses horários.
create table if not exists ai_blocks (
  id               uuid primary key default gen_random_uuid(),
  created_at       timestamptz not null default now(),
  professional_key text not null,
  starts_on        date not null,
  ends_on          date not null,
  period           text not null default 'dia' check (period in ('dia','manha','tarde','noite','horario')),
  time_from        text,          -- 'HH:MM' (só quando period = 'horario')
  time_to          text,
  reason           text,
  created_by       text
);
create index if not exists ai_blocks_prof on ai_blocks (professional_key, ends_on);

alter table ai_blocks enable row level security;
drop policy if exists team_read on ai_blocks;
create policy team_read on ai_blocks for select to authenticated using (true);
drop policy if exists team_write on ai_blocks;
create policy team_write on ai_blocks for all to authenticated using (true) with check (true);
