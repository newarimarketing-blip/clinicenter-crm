-- 011 — Atendimento da Marcelia: geral ou só profissionais escolhidos (chave ai_scope em clinic_settings)
alter table clinic_settings drop constraint if exists clinic_settings_key_check;
alter table clinic_settings add constraint clinic_settings_key_check check (key in ('prices','insurance','professionals','ai_scope'));
