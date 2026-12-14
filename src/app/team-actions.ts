"use server";
import { revalidatePath } from "next/cache";
import { backTo } from "@/lib/aba";
import { isDemo, supabaseServer } from "@/lib/supabase-server";
import { admin } from "@/lib/supabase-admin";
import { currentMe } from "@/lib/roles";
import { getClinicSettings } from "@/lib/clinic-settings";
import { activeAppointment, createAppointment, freeSlots, resolveSlot } from "@/lib/agenda";
import { logEvent, updateLead, upsertLead } from "@/lib/leads";
import { closeWaitlist } from "@/lib/waitlist";
import { sendMetaEvent } from "@/lib/tracking";
import { dataDaSerie, isRecorrencia, type Recorrencia } from "@/lib/recorrencia";

/* ---------- Equipe: criar usuário com senha, editar permissão/senha, excluir ---------- */

const back = (q: string): Promise<never> => backTo("/configuracoes", q);
const fail = (m: string) => back("erro=" + encodeURIComponent(m));
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

async function gestor() {
  if (isDemo) return fail("Modo demonstração: nada é salvo.");
  const me = await currentMe();
  if (!me.email || me.role !== "gestor") return fail("Somente o gestor pode gerenciar a equipe.");
  return me;
}

async function findUserId(email: string): Promise<string | null> {
  const { data } = await admin().auth.admin.listUsers({ page: 1, perPage: 200 });
  return data?.users.find((u) => u.email?.toLowerCase() === email)?.id ?? null;
}

const readRole = (v: FormDataEntryValue | null) => (String(v) === "gestor" ? "gestor" : "recepcao");

/** Cria o usuário já com e-mail confirmado e senha definida pelo gestor. */
export async function createTeamUser(formData: FormData) {
  await gestor();
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const password = String(formData.get("password") ?? "");
  if (!EMAIL.test(email)) return fail("E-mail inválido.");
  if (password.length < 8) return fail("A senha precisa ter pelo menos 8 caracteres.");
  const { error } = await admin().auth.admin.createUser({ email, password, email_confirm: true });
  if (error) return fail(/already|registered|exists/i.test(error.message) ? "Já existe um usuário com esse e-mail. Use Editar para trocar a senha ou o papel." : error.message);
  const { error: e2 } = await admin().from("user_roles").upsert({ email, role: readRole(formData.get("role")) });
  if (e2) return fail("Usuário criado, mas o papel não foi salvo: " + e2.message);
  revalidatePath("/configuracoes");
  return back("ok=usuario-criado");
}

/** Troca o papel e/ou a senha de um usuário. */
export async function updateTeamUser(formData: FormData) {
  const me = await gestor();
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const role = readRole(formData.get("role"));
  const password = String(formData.get("password") ?? "");
  if (!EMAIL.test(email)) return fail("E-mail inválido.");
  if (email === me.email && role !== "gestor") return fail("Você não pode tirar o seu próprio acesso de gestor.");
  if (password && password.length < 8) return fail("A nova senha precisa ter pelo menos 8 caracteres.");
  if (password) {
    const id = await findUserId(email);
    if (!id) return fail("Esse e-mail ainda não tem usuário no login: crie o usuário primeiro.");
    const { error } = await admin().auth.admin.updateUserById(id, { password });
    if (error) return fail(error.message);
  }
  const { error } = await admin().from("user_roles").upsert({ email, role });
  if (error) return fail(error.message);
  revalidatePath("/configuracoes");
  return back(password ? "ok=usuario-senha" : "ok=papel");
}

/** Exclui o usuário (login e papel). */
export async function deleteTeamUser(formData: FormData) {
  const me = await gestor();
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  if (email === me.email) return fail("Você não pode excluir o seu próprio usuário.");
  const id = await findUserId(email);
  if (id) {
    const { error } = await admin().auth.admin.deleteUser(id);
    if (error) return fail(error.message);
  }
  await admin().from("user_roles").delete().eq("email", email);
  revalidatePath("/configuracoes");
  return back("ok=usuario-removido");
}

/* ---------- Agenda: agendar consulta pelo portal ---------- */

async function loggedIn() {
  if (isDemo) return null;
  const db = await supabaseServer();
  const { data } = await db.auth.getUser();
  return data.user ?? null;
}

export type SlotOption = { startTime: string; label: string; vagas?: number };

/** Horários livres de um especialista em uma data (YYYY-MM-DD), conforme a grade e a agenda do Google. */
export async function slotsForDay(profKey: string, date: string): Promise<{ slots: SlotOption[]; error?: string }> {
  if (!(await loggedIn())) return { slots: [], error: isDemo ? "Modo demonstração: nada é salvo." : "Sessão expirada. Entre de novo." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { slots: [], error: "Data inválida." };
  const p = (await getClinicSettings()).professionals.find((x) => x.key === profKey);
  if (!p) return { slots: [], error: "Especialista não encontrado." };
  const slots = await freeSlots(p, { date }, 100);
  return { slots: slots.map((s) => ({ startTime: s.startTime, label: s.label.replace(/^.*às /, ""), vagas: s.vagas })) };
}

const normPhone = (v: string) => {
  const d = v.replace(/\D/g, "");
  return d.length === 10 || d.length === 11 ? `55${d}` : d;
};

const hmLocal = (iso: string) => new Date(+new Date(iso) - 3 * 3600e3).toISOString().slice(11, 16); // relógio de Fortaleza (UTC-3)

/** Cria a consulta (banco + Google Calendar). Exige data e hora; se o cliente ainda não existe, cadastra. */
export async function bookAppointment(input: { name: string; phone: string; profKey: string; date: string; time: string; insurance?: string; weeks?: number; every?: string; responsible?: string; birthDate?: string }): Promise<{ ok: boolean; error?: string; newClient?: boolean; leadId?: string; created?: number; skipped?: string[] }> {
  const user = await loggedIn();
  if (!user) return { ok: false, error: isDemo ? "Modo demonstração: nada é salvo." : "Sessão expirada. Entre de novo." };
  const name = input.name.trim();
  const phone = normPhone(input.phone);
  if (name.length < 2) return { ok: false, error: "Informe o nome do paciente." };
  if (phone.length < 12 || phone.length > 13) return { ok: false, error: "Informe o WhatsApp com DDD (ex.: 88 99999-0000)." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date ?? "")) return { ok: false, error: "Informe a data da consulta." };
  if (!/^\d{2}:\d{2}$/.test(input.time ?? "")) return { ok: false, error: "Informe o horário da consulta." };
  const p = (await getClinicSettings()).professionals.find((x) => x.key === input.profKey);
  if (!p) return { ok: false, error: "Escolha o especialista." };
  const responsible = (input.responsible ?? "").trim();
  const { needsGuardian } = await import("@/lib/patients");
  if (needsGuardian(p.specialty) && responsible.length < 3) return { ok: false, error: "Pediatria: informe o nome do responsável pela criança." };
  try {
    // consultas fixas: total de consultas da série (contando a primeira) e o tipo de recorrência
    const weeks = Math.min(Math.max(Math.floor(input.weeks ?? 1), 1), 52);
    const every: Recorrencia = isRecorrencia(input.every) ? input.every : "semanal";
    const dateAt = (k: number) => dataDaSerie(input.date, k, every);
    const pickSlot = async (date: string) => (await freeSlots(p, { date }, 100)).find((s) => hmLocal(s.startTime) === input.time) ?? null;
    const first = await pickSlot(input.date);
    if (!first) {
      const free = await freeSlots(p, { date: input.date }, 100);
      const opts = free.map((s) => hmLocal(s.startTime)).slice(0, 8).join(", ");
      return { ok: false, error: `${input.time} não está livre nesse dia.${opts ? ` Horários livres: ${opts}.` : " Não há horários livres nessa data."}` };
    }
    const { data: existingLead } = await admin().from("leads").select("id").eq("phone", phone).maybeSingle();
    const lead = await upsertLead(phone, responsible || name); // na pediatria, o contato do WhatsApp é o responsável
    if (weeks === 1) {
      const existing = await activeAppointment(lead.id, p.key, name);
      if (existing) return { ok: false, error: `${name} já tem consulta com ${existing.professional} marcada para ${new Date(existing.starts_at).toLocaleString("pt-BR", { timeZone: "America/Fortaleza", dateStyle: "short", timeStyle: "short" })}.` };
    }
    let created = 0;
    const skipped: string[] = [];
    for (let k = 0; k < weeks; k++) {
      const date = dateAt(k);
      const fmt = `${date.slice(8, 10)}/${date.slice(5, 7)}`;
      const slot = k === 0 ? first : await pickSlot(date);
      if (!slot) { skipped.push(`${fmt} (sem vaga nesse horário)`); continue; }
      try {
        const appt = await createAppointment({ leadId: lead.id, patient: name, phone, p, slot, by: user.email ?? "equipe", responsible: responsible || null, birthDate: input.birthDate || null });
        created++;
        if (k === 0) await sendMetaEvent(lead.id, "Schedule", { eventId: `Schedule-${appt.id}`, custom: { profissional: p.name, especialidade: p.specialty, por: "equipe" } }).catch(() => {});
        await logEvent(lead.id, "appointment_created", { id: appt.id, starts_at: slot.startTime, professional: p.name, by: user.email ?? "equipe", new_client: k === 0 && !existingLead, recurring: weeks > 1 ? every : false });
      } catch {
        skipped.push(`${fmt} (erro ao criar)`);
      }
    }
    if (!created) return { ok: false, error: "Nenhuma consulta foi criada: " + skipped.join(", ") };
    if (responsible) await updateLead(lead, { responsible_name: responsible }).catch(() => {});
    await updateLead(lead, { patient_name: name, specialty: p.specialty, stage: "agendado", score: 100, ...(input.insurance?.trim() ? { insurance: input.insurance.trim() } : {}) });
    await closeWaitlist(lead.id, p.key, "agendado").catch(() => {});
    revalidatePath("/agenda");
    revalidatePath("/funil");
    revalidatePath("/consultas");
    revalidatePath("/clientes");
    return { ok: true, newClient: !existingLead, leadId: lead.id, created, skipped };
  } catch (e) {
    return { ok: false, error: "Não foi possível agendar: " + String(e instanceof Error ? e.message : e).slice(0, 160) };
  }
}

/** Tira um paciente da lista de espera. */
export async function removeWaitlistEntry(id: string) {
  if (!(await loggedIn())) return;
  await admin().from("waitlist").update({ status: "cancelado", offered_starts_at: null }).eq("id", id);
  revalidatePath("/agenda");
}

/* ---------- Busca de pacientes já cadastrados (preenche o Agendar consulta) ---------- */
export type PatientHit = { key: string; patient: string; birth: string | null; phone: string; contact: string | null; responsible: string | null; insurance: string | null; leadId: string };

type LeadRow = { id: string; phone: string; name: string | null; patient_name: string | null; responsible_name?: string | null; insurance: string | null };

export async function searchPatients(q: string): Promise<PatientHit[]> {
  if (isDemo || !(await loggedIn())) return [];
  const text = q.replace(/[%,()]/g, " ").replace(/\s+/g, " ").trim();
  const digits = q.replace(/\D/g, "");
  if (text.length < 2 && digits.length < 4) return [];
  const db = admin();
  const hit = (l: LeadRow, patient: string, birth: string | null, key: string): PatientHit => ({
    key, patient, birth, phone: l.phone, contact: l.name, responsible: l.responsible_name ?? null, insurance: l.insurance, leadId: l.id,
  });
  const out: PatientHit[] = [];
  const seen = new Set<string>();
  const push = (h: PatientHit) => { const k = `${h.leadId}|${h.patient.toLowerCase()}`; if (!seen.has(k)) { seen.add(k); out.push(h); } };

  if (digits.length >= 4) {
    // pelo número: todos os pacientes daquele WhatsApp
    const { data: leads } = await db.from("leads").select("*").ilike("phone", `%${digits.slice(-9)}%`).limit(6);
    for (const l of (leads ?? []) as LeadRow[]) {
      const { data: pts } = await db.from("patients").select("id,name,birth_date").eq("lead_id", l.id).order("created_at");
      if (pts?.length) for (const p of pts) push(hit(l, p.name as string, (p.birth_date as string) ?? null, p.id as string));
      else if (l.patient_name || l.name) push(hit(l, (l.patient_name || l.name) as string, null, l.id));
    }
  }
  if (text.length >= 2 && !/^\d+$/.test(text)) {
    const like = `%${text.split(" ").join("%")}%`;
    const { data: pts, error } = await db.from("patients").select("id,name,birth_date,leads(*)").ilike("name", like).order("created_at", { ascending: false }).limit(8);
    if (!error) for (const p of (pts ?? []) as unknown as { id: string; name: string; birth_date: string | null; leads: LeadRow | null }[]) if (p.leads) push(hit(p.leads, p.name, p.birth_date, p.id));
    // contatos sem paciente cadastrado ainda, ou busca pelo nome do responsável/contato
    const { data: leads } = await db.from("leads").select("*").or(`name.ilike.${like},patient_name.ilike.${like},responsible_name.ilike.${like}`).order("updated_at", { ascending: false }).limit(6);
    for (const l of (leads ?? []) as LeadRow[]) {
      const { data: pts } = await db.from("patients").select("id,name,birth_date").eq("lead_id", l.id).order("created_at");
      if (pts?.length) for (const p of pts) push(hit(l, p.name as string, (p.birth_date as string) ?? null, p.id as string));
      else push(hit(l, (l.patient_name || l.name || l.phone) as string, null, l.id));
    }
  }
  return out.slice(0, 8);
}
