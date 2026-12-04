-- 010 — Pacientes por horário
-- Alguns profissionais atendem mais de um paciente no mesmo horário (grupo, sessões simultâneas).
-- capacity = quantos pacientes cabem em cada horário da grade (1 = atendimento individual).
alter table professionals add column if not exists capacity int not null default 1;
alter table professionals drop constraint if exists professionals_capacity_check;
alter table professionals add constraint professionals_capacity_check check (capacity between 1 and 4);
