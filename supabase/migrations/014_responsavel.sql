-- 014 — Responsável pelo paciente (pediatria: a criança é a paciente; o responsável é quem agenda)
alter table leads add column if not exists responsible_name text;
