"use server";
import { backTo } from "@/lib/aba";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { isDemo, supabaseServer } from "@/lib/supabase-server";
import { sendText } from "@/lib/evolution";
import { runLearning } from "@/lib/learn";
import { generateWeeklyReport } from "@/lib/report";
import { admin } from "@/lib/supabase-admin";
import { DOW_SHORT, getClinicSettings, invalidateClinicSettings, parseInsurance, parseWindows, slugKey } from "@/lib/clinic-settings";
import { calendarErrorText, checkCalendarAccess, createProfessionalCalendar, serviceAccountEmail } from "@/lib/agenda";
import { currentMe } from "@/lib/roles";
import { sendMetaEvent } from "@/lib/tracking";
import { CLINIC, type Stage } from "@/lib/clinic-config";

async function requireUser() {
  if (isDemo) return null;
  const db = await supabaseServer();
  const { data } = await db.auth.getUser();
  if (!data.user) throw new Error("não autenticado");
  return { db, user: data.user };
}

/** Equipe responde pelo CRM: envia no WhatsApp, grava e pausa a IA. Se o WhatsApp falhar, volta com aviso em vez de quebrar a tela. */
export async function sendHumanMessage(leadId: string, phone: string, formData: FormData) {
  const text = String(formData.get("text") ?? "").trim();
  const ctx = await requireUser();
  if (!ctx || !text) return;
  let waId: string | undefined;
  try {
    waId = await sendText(phone, text, 600);
  } catch {
    redirect(`/conversas?lead=${leadId}&erro=envio`);
  }
  await ctx.db.from("messages").insert({ lead_id: leadId, role: "humano", content: text, wa_id: waId ?? null, processed: true });
  // a equipe respondeu: as mensagens do paciente deixam de contar como "sem resposta"
  await ctx.db.from("messages").update({ processed: true }).eq("lead_id", leadId).eq("role", "lead").eq("processed", false);
  await ctx.db.from("leads").update({ ai_paused_until: new Date(Date.now() + CLINIC.humanPauseHours * 3600e3).toISOString() }).eq("id", leadId);
  revalidatePath("/conversas");
  revalidatePath("/");
}

/** Pede para a Marcelia responder agora quem ficou sem resposta (ex.: depois de recarregar os créditos da IA). */
export async function answerPending(): Promise<{ ok: boolean; answered: number; failed: number; error?: string }> {
  const ctx = await requireUser();
  if (!ctx) return { ok: false, answered: 0, failed: 0, error: "Indisponível no modo demonstração." };
  const { retryPendingLeads } = await import("@/lib/pending");
  const r = await retryPendingLeads();
  revalidatePath("/");
  revalidatePath("/conversas");
  return r;
}

export async function setAiPaused(leadId: string, paused: boolean) {
  const ctx = await requireUser();
  if (!ctx) return;
  await ctx.db.from("leads").update({ ai_paused_until: paused ? new Date(Date.now() + CLINIC.humanPauseHours * 3600e3).toISOString() : null }).eq("id", leadId);
  revalidatePath("/conversas");
}

export async function setStage(leadId: string, stage: Stage) {
  const ctx = await requireUser();
  if (!ctx) return;
  await ctx.db.from("leads").update({ stage }).eq("id", leadId);
  await ctx.db.from("lead_events").insert({ lead_id: leadId, type: "stage_changed", data: { to: stage, by: "equipe" } });
  revalidatePath("/funil");
}

export async function approveScript(id: string) {
  const ctx = await requireUser();
  if (!ctx) return;
  await ctx.db.from("script_versions").update({ status: "arquivada" }).eq("status", "ativa");
  await ctx.db.from("script_versions").update({ status: "ativa", approved_by: ctx.user.id, approved_at: new Date().toISOString() }).eq("id", id);
  revalidatePath("/conversas");
}

export async function rejectScript(id: string) {
  const ctx = await requireUser();
  if (!ctx) return;
  await ctx.db.from("script_versions").update({ status: "rejeitada" }).eq("id", id);
  revalidatePath("/conversas");
}

export async function runLearningNow() {
  const ctx = await requireUser();
  if (!ctx) return;
  await runLearning(7);
  revalidatePath("/conversas");
}

export type Attendance = "compareceu" | "faltou" | "limpar";

/**
 * Um clique: compareceu / faltou (ou "limpar" para desfazer).
 * - compareceu: consulta = compareceu e lead = etapa "Compareceu".
 * - faltou: consulta = faltou e lead = "Perdido" com motivo "faltou" (não conta como conversão real).
 * - limpar: volta a consulta e o lead para "Agendado".
 */
export async function markAttendance(appointmentId: string, result: Attendance) {
  const ctx = await requireUser();
  if (!ctx) return;
  const { data: appt } = await ctx.db.from("appointments").select("id, lead_id").eq("id", appointmentId).maybeSingle();
  if (!appt) return;
  const status = result === "limpar" ? "agendado" : result;
  await ctx.db.from("appointments").update({ status }).eq("id", appointmentId);
  const stage: Stage = result === "compareceu" ? "compareceu" : result === "faltou" ? "perdido" : "agendado";
  await ctx.db.from("leads").update({ stage, lost_reason: result === "faltou" ? "faltou" : null }).eq("id", appt.lead_id);
  await admin().from("lead_events").insert({ lead_id: appt.lead_id, type: "attendance_marked", data: { result, appointment_id: appointmentId, by: ctx.user.email ?? "equipe" } });
  if (result === "compareceu") await sendMetaEvent(appt.lead_id, "Comparecimento", { eventId: `Comparecimento-${appointmentId}` }).catch(() => {});
  revalidatePath("/consultas");
  revalidatePath("/funil");
  revalidatePath("/");
}

/* ---------- Configurações da clínica (preços, convênios, grades) ---------- */

const back = (q: string): Promise<never> => backTo("/configuracoes", q);

/** Só gestor altera configurações (a recepção apenas visualiza). */
async function gestorOnly() {
  const ctx = await requireUser();
  if (!ctx) return back("erro=" + encodeURIComponent("Modo demonstração: nada é salvo."));
  const me = await currentMe();
  if (me.role !== "gestor") return back("erro=" + encodeURIComponent("Somente o gestor pode alterar as configurações."));
  return ctx;
}

async function persistSetting(key: "prices" | "insurance" | "professionals", value: unknown) {
  const ctx = await gestorOnly();
  const { error } = await ctx.db.from("clinic_settings").upsert({ key, value, updated_at: new Date().toISOString(), updated_by: ctx.user.id });
  if (error) {
    const msg = /clinic_settings|relation|schema cache/i.test(error.message) ? "A tabela clinic_settings ainda não existe: rode a migração 004 no Supabase." : error.message;
    return back("erro=" + encodeURIComponent(msg));
  }
  invalidateClinicSettings();
  revalidatePath("/configuracoes");
  return back(`ok=${key}`);
}

export async function saveInsurance(formData: FormData) {
  const r = parseInsurance(String(formData.get("insurance") ?? ""));
  if (!r.ok) return back("erro=" + encodeURIComponent(r.error));
  return persistSetting("insurance", r.value);
}

/** Volta uma seção aos valores padrão do sistema (apaga só a personalização). */
export async function restoreDefaults(formData: FormData) {
  const key = String(formData.get("section") ?? "");
  if (!["prices", "insurance", "professionals"].includes(key)) return;
  const ctx = await gestorOnly();
  await ctx.db.from("clinic_settings").delete().eq("key", key);
  invalidateClinicSettings();
  revalidatePath("/configuracoes");
  return back(`ok=${key}-padrao`);
}

/** Gera agora o relatório da última semana fechada (o cron faz isso sozinho toda segunda). */
export async function generateReportNow() {
  const ctx = await requireUser();
  if (!ctx) return;
  try {
    await generateWeeklyReport();
  } catch (e) {
    return redirect("/relatorios?erro=" + encodeURIComponent(/weekly_reports|relation|schema cache/i.test(String(e)) ? "A tabela weekly_reports ainda não existe: rode a migração 005 no Supabase." : String(e).slice(0, 200)));
  }
  revalidatePath("/relatorios");
  redirect("/relatorios");
}


/* ---------- Profissionais, serviços e equipe (somente gestor) ---------- */

const err = (m: string) => back("erro=" + encodeURIComponent(m));
const TABLE_MSG = "As tabelas novas ainda não existem: rode a migração 006 no Supabase.";

async function readSchedule(formData: FormData, who: string): Promise<Record<string, [string, string][]>> {
  const schedule: Record<string, [string, string][]> = {};
  for (let d = 0; d < 7; d++) {
    const text = ["manha", "tarde", "noite", ""].map((p) => String(formData.get(p ? `dow${d}_${p}` : `dow${d}`) ?? "").trim()).filter(Boolean).join(", ");
    const w = parseWindows(text);
    if (!w.ok) return err(`${who}: ${w.error}`);
    const sorted = [...w.value].sort((a, b) => a[0].localeCompare(b[0]));
    for (let i = 1; i < sorted.length; i++) if (sorted[i][0] < sorted[i - 1][1]) return err(`${who}: horários sobrepostos em ${DOW_SHORT[d]} (${sorted[i - 1][0]}-${sorted[i - 1][1]} e ${sorted[i][0]}-${sorted[i][1]}).`);
    if (sorted.length) schedule[String(d)] = sorted;
  }
  return schedule;
}

const guidanceOf = (f: FormData) => String(f.get("guidance") ?? "").trim().slice(0, 1200) || null;
const normSpecialty = (v: FormDataEntryValue | null) => String(v ?? "").trim().toLowerCase();

function shareEmails(): string[] {
  return (process.env.CALENDAR_SHARE_EMAILS || "clinicenter.mkt@gmail.com,newarimarketing@gmail.com").split(",").map((e) => e.trim()).filter(Boolean);
}

/** Pacientes por horário (1 a 4); vazio = 1. */
function capacityOf(formData: FormData): number | null {
  const raw = String(formData.get("capacity") ?? "").trim();
  if (!raw) return 1;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 4 ? n : null;
}

/** Cadastra um especialista (e, se marcado, cria a agenda dele no Google Calendar da clínica). */
export async function createProfessional(formData: FormData) {
  await gestorOnly();
  const cfg = await getClinicSettings();
  if (!cfg.tables.professionals) return err(TABLE_MSG);
  const name = String(formData.get("name") ?? "").trim();
  const specialty = normSpecialty(formData.get("specialty"));
  const slotMin = Number(formData.get("slotMin"));
  if (name.length < 2 || name.length > 80) return err("Informe o nome do especialista.");
  if (specialty.length < 3 || specialty.length > 40) return err("Informe a especialidade (3 a 40 letras).");
  if (!Number.isInteger(slotMin) || slotMin < 10 || slotMin > 180) return err("A duração da consulta deve ficar entre 10 e 180 minutos.");
  const capacity = capacityOf(formData);
  if (capacity === null) return err("Pacientes por horário deve ficar entre 1 e 4.");
  const schedule = await readSchedule(formData, name);

  // evita cadastro repetido (ex.: vários cliques em "Cadastrar"), que também cria agendas duplicadas no Google
  const norm = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
  const dup = cfg.professionalsAll.find((p) => norm(p.name) === norm(name));
  if (dup) return err(`Já existe um especialista chamado "${dup.name}"${dup.active ? "" : " (inativo)"}. Edite o cadastro dele na lista abaixo em vez de cadastrar de novo.`);

  const taken = new Set(cfg.professionalsAll.map((p) => p.key));
  const base = slugKey(name);
  let key = base;
  for (let i = 2; taken.has(key); i++) key = `${base}${i}`;

  let calendar_id: string | null = null;
  let aviso = "";
  const existing = String(formData.get("calendarId") ?? "").trim();
  if (existing) {
    // agenda já criada no Google da clínica e compartilhada com a conta do sistema
    try {
      await checkCalendarAccess(existing);
      calendar_id = existing;
    } catch (e) {
      return err(`Não consegui usar a agenda informada: ${calendarErrorText(e)}. Compartilhe-a com ${serviceAccountEmail() ?? "a conta do sistema"} com a permissão "Fazer alterações nos eventos" e tente de novo.`);
    }
  } else if (formData.get("criarAgenda") === "on") {
    try {
      const cal = await createProfessionalCalendar(name, shareEmails());
      calendar_id = cal.id;
      aviso = cal.warning ?? "";
    } catch (e) {
      // não trava o cadastro: o especialista entra sem agenda e a equipe vincula depois
      aviso = `Especialista cadastrado, mas sem agenda Google: ${calendarErrorText(e)}. Tente "Criar agenda no Google" mais tarde ou vincule uma agenda que você criar no Google Agenda.`;
    }
  }
  const { error } = await admin().from("professionals").insert({ key, name, specialty, slot_min: slotMin, capacity, particular_only: formData.get("particularOnly") === "on", schedule, calendar_id, guidance: guidanceOf(formData) });
  if (error) return err(error.message);
  invalidateClinicSettings();
  revalidatePath("/configuracoes");
  revalidatePath("/agenda");
  return back(`ok=prof-novo&nome=${encodeURIComponent(name)}&prof=${key}&agenda=${calendar_id ? 1 : 0}${aviso ? "&aviso=" + encodeURIComponent(aviso) : ""}`);
}

/** Edita nome, especialidade, duração, grade e situação (ativo) de um especialista. */
export async function updateProfessional(formData: FormData) {
  await gestorOnly();
  const key = String(formData.get("key") ?? "");
  const name = String(formData.get("name") ?? "").trim();
  const specialty = normSpecialty(formData.get("specialty"));
  const slotMin = Number(formData.get("slotMin"));
  if (name.length < 2 || name.length > 80) return err("Informe o nome do especialista.");
  if (specialty.length < 3 || specialty.length > 40) return err("Informe a especialidade (3 a 40 letras).");
  if (!Number.isInteger(slotMin) || slotMin < 10 || slotMin > 180) return err("A duração da consulta deve ficar entre 10 e 180 minutos.");
  const capacity = capacityOf(formData);
  if (capacity === null) return err("Pacientes por horário deve ficar entre 1 e 4.");
  const schedule = await readSchedule(formData, name);
  const { error } = await admin().from("professionals").update({ name, specialty, slot_min: slotMin, capacity, particular_only: formData.get("particularOnly") === "on", schedule, active: formData.get("active") === "on", guidance: guidanceOf(formData) }).eq("key", key);
  if (error) return err(/relation|schema cache/i.test(error.message) ? TABLE_MSG : error.message);
  invalidateClinicSettings();
  revalidatePath("/configuracoes");
  revalidatePath("/agenda");
  return back("ok=professionals");
}

/** Remove um especialista da lista. Bloqueia se houver consulta futura ativa (para não deixar evento órfão na agenda). */
export async function deleteProfessional(formData: FormData) {
  await gestorOnly();
  const key = String(formData.get("key") ?? "");
  if (!key) return err("Especialista inválido.");
  const db = admin();
  const { count } = await db
    .from("appointments")
    .select("id", { count: "exact", head: true })
    .eq("calendar_hint", key)
    .eq("status", "agendado")
    .gte("starts_at", new Date().toISOString());
  if (count && count > 0) return err(`Há ${count} consulta(s) futura(s) com este especialista. Cancele ou remarque antes de remover (ou apenas desmarque "Ativo").`);
  await db.from("services").update({ professional_key: null }).eq("professional_key", key);
  const { error } = await db.from("professionals").delete().eq("key", key);
  if (error) return err(/relation|schema cache/i.test(error.message) ? TABLE_MSG : error.message);
  invalidateClinicSettings();
  revalidatePath("/configuracoes");
  revalidatePath("/agenda");
  return back("ok=prof-removido");
}

/** Cria a agenda do Google para um profissional que ainda não tem uma. */
export async function createCalendarFor(formData: FormData) {
  await gestorOnly();
  const key = String(formData.get("key") ?? "");
  const p = (await getClinicSettings()).professionalsAll.find((x) => x.key === key);
  if (!p) return err("Profissional desconhecido.");
  let cal: Awaited<ReturnType<typeof createProfessionalCalendar>>;
  try {
    cal = await createProfessionalCalendar(p.name, shareEmails());
  } catch (e) {
    return err(`Não consegui criar a agenda: ${calendarErrorText(e)}. Você pode criar a agenda no Google Agenda da clínica e vinculá-la aqui.`);
  }
  const { error } = await admin().from("professionals").update({ calendar_id: cal.id }).eq("key", key);
  if (error) return err(error.message);
  invalidateClinicSettings();
  revalidatePath("/configuracoes");
  return back(`ok=agenda-criada${cal.warning ? "&aviso=" + encodeURIComponent(cal.warning) : ""}`);
}

/** Liga a um profissional uma agenda que já existe no Google (compartilhada com a conta do sistema). */
export async function linkCalendarFor(formData: FormData) {
  await gestorOnly();
  const key = String(formData.get("key") ?? "");
  const id = String(formData.get("calendarId") ?? "").trim();
  if (!key) return err("Profissional desconhecido.");
  if (!id || id.length > 200) return err("Cole o ID da agenda (Google Agenda → Configurações da agenda → Integrar agenda → ID da agenda).");
  try {
    await checkCalendarAccess(id);
  } catch (e) {
    return err(`Não consegui usar essa agenda: ${calendarErrorText(e)}. Compartilhe-a com ${serviceAccountEmail() ?? "a conta do sistema"} com a permissão "Fazer alterações nos eventos" e tente de novo.`);
  }
  const { error } = await admin().from("professionals").update({ calendar_id: id }).eq("key", key);
  if (error) return err(error.message);
  invalidateClinicSettings();
  revalidatePath("/configuracoes");
  revalidatePath("/agenda");
  return back("ok=agenda-vinculada");
}

/** Cadastra ou edita um serviço (nome, valor, especialidade, profissional). */
export async function saveService(formData: FormData) {
  await gestorOnly();
  const id = String(formData.get("id") ?? "");
  const name = String(formData.get("name") ?? "").trim();
  const price = String(formData.get("price") ?? "").trim();
  const specialty = normSpecialty(formData.get("specialty")) || null;
  const professional_key = String(formData.get("professional_key") ?? "") || null;
  const note = String(formData.get("note") ?? "").trim() || null;
  if (name.length < 2 || name.length > 80) return err("Informe o nome do serviço.");
  if (!price || price.length > 60) return err("Informe o valor (ex.: R$ 220,00).");
  const row = { name, price, specialty, professional_key, note, guidance: guidanceOf(formData), particular_only: formData.get("particularOnly") === "on", active: id ? formData.get("active") === "on" : true };
  const q = id ? admin().from("services").update(row).eq("id", id) : admin().from("services").insert({ ...row, sort: Date.now() % 1000000 });
  const { error } = await q;
  if (error) return err(/relation|schema cache/i.test(error.message) ? TABLE_MSG : error.message);
  invalidateClinicSettings();
  revalidatePath("/configuracoes");
  return back(`ok=${id ? "servico" : "servico-novo"}`);
}

export async function deleteService(formData: FormData) {
  await gestorOnly();
  const { error } = await admin().from("services").delete().eq("id", String(formData.get("id") ?? ""));
  if (error) return err(error.message);
  invalidateClinicSettings();
  revalidatePath("/configuracoes");
  return back("ok=servico-removido");
}

/** Define o papel (gestor/recepção) de um e-mail. O usuário precisa existir no Supabase Auth para conseguir entrar. */
export async function setRole(formData: FormData) {
  await gestorOnly();
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const role = String(formData.get("role") ?? "");
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return err("E-mail inválido.");
  if (role !== "gestor" && role !== "recepcao") return err("Papel inválido.");
  const me = await currentMe();
  if (email === me.email && role !== "gestor") return err("Você não pode tirar o seu próprio acesso de gestor.");
  const { error } = await admin().from("user_roles").upsert({ email, role });
  if (error) return err(/relation|schema cache/i.test(error.message) ? TABLE_MSG : error.message);
  revalidatePath("/configuracoes");
  return back("ok=papel");
}

/** Notas internas da equipe na ficha do lead (qualquer usuário logado). */
export async function saveLeadNotes(leadId: string, formData: FormData) {
  const ctx = await requireUser();
  if (!ctx) return;
  const notes = String(formData.get("notes") ?? "").slice(0, 4000);
  await ctx.db.from("leads").update({ notes: notes || null }).eq("id", leadId);
  revalidatePath("/funil");
}

/** Define quem a Marcelia atende agora: todos os profissionais ativos ou só os escolhidos. Só o gestor. */
export async function saveAiScope(mode: "geral" | "selecionados", keys: string[], referral?: { name: string; phone: string }): Promise<{ ok: boolean; error?: string }> {
  const ctx = await requireUser();
  if (!ctx) return { ok: false, error: "Modo demonstração: nada é salvo." };
  const me = await currentMe();
  if (me.role !== "gestor") return { ok: false, error: "Somente o gestor pode mudar o atendimento da Marcelia." };
  if (mode !== "geral" && mode !== "selecionados") return { ok: false, error: "Opção inválida." };
  const active = new Set((await getClinicSettings()).professionals.map((p) => p.key));
  const clean = [...new Set(keys)].filter((k) => active.has(k));
  if (mode === "selecionados" && !clean.length) return { ok: false, error: "Escolha pelo menos um profissional." };
  let ref: { name: string; phone: string } | undefined;
  if (referral && (referral.name.trim() || referral.phone.trim())) {
    const digits = referral.phone.replace(/\D/g, "");
    if (digits.length < 10 || digits.length > 13) return { ok: false, error: "Informe o WhatsApp da recepção com DDD (ex.: 88 99660-8355)." };
    if (referral.name.trim().length < 2) return { ok: false, error: "Informe o nome de quem atende na recepção." };
    ref = { name: referral.name.trim().slice(0, 40), phone: referral.phone.trim().slice(0, 20) };
  }
  const { error } = await ctx.db.from("clinic_settings").upsert({ key: "ai_scope", value: { mode, keys: clean, ...(ref ? { referral: ref } : {}) }, updated_at: new Date().toISOString(), updated_by: ctx.user.id });
  if (error) return { ok: false, error: error.message };
  invalidateClinicSettings();
  revalidatePath("/");
  return { ok: true };
}
