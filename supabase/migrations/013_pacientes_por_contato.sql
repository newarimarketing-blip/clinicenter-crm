-- 013 — Vários pacientes no mesmo WhatsApp (ex.: mãe com dois filhos)
-- O contato (leads) continua único por telefone; cada contato pode ter vários pacientes,
-- e cada consulta guarda para qual paciente é.
create table if not exists patients (
  id          uuid primary key default gen_random_uuid(),
  created_at  timestamptz not null default now(),
  lead_id     uuid not null references leads(id) on delete cascade,
  name        text not null,
  birth_date  date,
  notes       text
);
create unique index if not exists patients_lead_name on patients (lead_id, lower(name));

alter table patients enable row level security;
drop policy if exists team_read on patients;
create policy team_read on patients for select to authenticated using (true);
drop policy if exists team_write on patients;
create policy team_write on patients for all to authenticated using (true) with check (true);

alter table appointments add column if not exists patient_name text;
alter table appointments add column if not exists patient_id uuid references patients(id) on delete set null;

-- histórico: o paciente que já estava no contato vira o 1º paciente, e as consultas antigas ficam com o nome dele
insert into patients (lead_id, name)
  select id, trim(patient_name) from leads where patient_name is not null and trim(patient_name) <> ''
  on conflict do nothing;
update appointments a set patient_name = trim(l.patient_name)
  from leads l where a.lead_id = l.id and a.patient_name is null and l.patient_name is not null and trim(l.patient_name) <> '';
