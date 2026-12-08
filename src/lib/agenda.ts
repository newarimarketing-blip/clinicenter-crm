import { google } from "googleapis";
import { CLINIC, type Professional } from "./clinic-config";
import { getClinicSettings } from "./clinic-settings";
import { admin } from "./supabase-admin";

export type Slot = { startTime: string; endTime: string; label: string; vagas?: number };

/** Pacientes que cabem no mesmo horário com este profissional. */
export const capacityOf = (p: Professional) => Math.max(1, p.capacity ?? 1);

const DOW = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];
const OFFSET_MS = 3 * 3600e3; // Fortaleza = UTC-3 (sem horário de verão)
const MIN_LEAD_MS = 2 * 3600e3; // não oferecer horário com menos de 2 h de antecedência
const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const pad = (n: number) => String(n).padStart(2, "0");

function addMin(hm: string, min: number) {
  const [h, m] = hm.split(":").map(Number);
  const t = h * 60 + m + min;
  return `${pad(Math.floor(t / 60))}:${pad(t % 60)}`;
}

export function calendarClient() {
  const b64 = process.env.GOOGLE_SERVICE_ACCOUNT_B64;
  if (!b64) return null;
  const credentials = JSON.parse(Buffer.from(b64, "base64").toString("utf8"));
  const auth = new google.auth.GoogleAuth({ credentials, scopes: ["https://www.googleapis.com/auth/calendar"] });
  return google.calendar({ version: "v3", auth });
}

export const calendarId = (p: Professional) => p.calendarId ?? (p.calEnv ? process.env[p.calEnv] : undefined);
export const findProf = async (key: string) => (await getClinicSettings()).professionals.find((p) => p.key === key);

type Interval = { start: number; end: number };

async function busyIntervals(p: Professional, from: Date, to: Date): Promise<Interval[]> {
  const busy: Interval[] = [];
  // 1) agendamentos já feitos pelo sistema
  const { data } = await admin()
    .from("appointments")
    .select("starts_at, ends_at, gcal_event_id")
    .eq("calendar_hint", p.key)
    .eq("status", "agendado")
    .gte("starts_at", from.toISOString())
    .lte("starts_at", to.toISOString());
  const mine = new Set<string>();
  for (const a of data ?? []) {
    busy.push({ start: +new Date(a.starts_at), end: +new Date(a.ends_at) });
    if (a.gcal_event_id) mine.add(a.gcal_event_id);
  }
  // 2) agenda real do Google (compromissos criados à mão pela equipe)
  const cal = calendarClient();
  const id = calendarId(p);
  if (cal && id) {
    if (capacityOf(p) === 1) {
      // um paciente por horário: basta saber se está ocupado
      const r = await cal.freebusy.query({ requestBody: { timeMin: from.toISOString(), timeMax: to.toISOString(), items: [{ id }] } });
      for (const b of r.data.calendars?.[id]?.busy ?? []) {
        if (b.start && b.end) busy.push({ start: +new Date(b.start), end: +new Date(b.end) });
      }
    } else {
      // vários pacientes por horário: cada evento conta como um paciente (sem contar duas vezes o que o sistema criou)
      let pageToken: string | undefined;
      do {
        const r = await cal.events.list({ calendarId: id, timeMin: from.toISOString(), timeMax: to.toISOString(), singleEvents: true, maxResults: 2500, pageToken });
        for (const e of r.data.items ?? []) {
          if (e.status === "cancelled" || e.transparency === "transparent" || !e.start?.dateTime || !e.end?.dateTime) continue;
          if (e.id && mine.has(e.id)) continue;
          busy.push({ start: +new Date(e.start.dateTime), end: +new Date(e.end.dateTime) });
        }
        pageToken = r.data.nextPageToken ?? undefined;
      } while (pageToken);
    }
  }
  return busy;
}

/** Manhã até 11:59, tarde de 12:00 a 17:59, noite a partir das 18:00. */
export const periodOf = (hour: number): "manha" | "tarde" | "noite" => (hour < 12 ? "manha" : hour < 18 ? "tarde" : "noite");
const PERIODO_LABEL = { manha: "manhã", tarde: "tarde", noite: "noite" } as const;

/** forAgent: busca feita pela Marcelia (respeita os bloqueios da agenda para a IA). */
export type SlotQuery = { janelaDias?: number; periodo?: "manha" | "tarde" | "noite"; dia_semana?: string; date?: string; forAgent?: boolean };

export async function freeSlots(p: Professional, q: SlotQuery = {}, limit = 6): Promise<Slot[]> {
  const days = q.date ? 62 : Math.min(q.janelaDias ?? 14, 60);
  const shifted = new Date(Date.now() - OFFSET_MS); // usar getters UTC = relógio de Fortaleza
  const now = Date.now();
  const candidates: (Slot & { s: number; e: number })[] = [];

  for (let i = 0; i <= days; i++) {
    const d = new Date(shifted.getTime() + i * 86400e3);
    const dow = d.getUTCDay();
    if (q.dia_semana && norm(DOW[dow]) !== norm(q.dia_semana)) continue;
    const ymd = d.toISOString().slice(0, 10);
    if (q.date && q.date !== ymd) continue;
    for (const [ws, we] of p.schedule[dow] ?? []) {
      for (let t = ws; addMin(t, p.slotMin) <= we; t = addMin(t, p.slotMin)) {
        const hour = Number(t.slice(0, 2));
        const per = periodOf(hour);
        if (q.periodo && q.periodo !== per) continue;
        const s = +new Date(`${ymd}T${t}:00-03:00`);
        if (s < now + MIN_LEAD_MS) continue;
        const e = s + p.slotMin * 60e3;
        candidates.push({
          s, e,
          startTime: `${ymd}T${t}:00-03:00`,
          endTime: `${ymd}T${addMin(t, p.slotMin)}:00-03:00`,
          label: `${DOW[dow][0].toUpperCase()}${DOW[dow].slice(1)}, ${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)} às ${t} (${PERIODO_LABEL[per]})`,
        });
      }
    }
  }
  if (!candidates.length) return [];
  // dias de falta do profissional não têm vaga
  const { absenceRanges } = await import("./absences");
  const away = await absenceRanges(p.key);
  if (away.length) {
    for (let i = candidates.length - 1; i >= 0; i--) {
      const day = candidates[i].startTime.slice(0, 10);
      if (away.some((a) => day >= a.from && day <= a.to)) candidates.splice(i, 1);
    }
    if (!candidates.length) return [];
  }
  // horários travados para a IA (a equipe agenda à mão)
  if (q.forAgent) {
    const { listAiBlocks, isBlocked } = await import("./aiblocks");
    const { rows } = await listAiBlocks(p.key);
    if (rows.length) {
      for (let i = candidates.length - 1; i >= 0; i--) {
        const c = candidates[i];
        if (isBlocked(rows, c.startTime.slice(0, 10), c.startTime.slice(11, 16), c.endTime.slice(11, 16))) candidates.splice(i, 1);
      }
      if (!candidates.length) return [];
    }
  }
  const busy = await busyIntervals(p, new Date(candidates[0].s), new Date(candidates[candidates.length - 1].e));
  // um horário segue livre enquanto houver vaga (capacidade do profissional)
  const cap = capacityOf(p);
  const free = candidates
    .map((c) => ({ ...c, vagas: cap - busy.filter((b) => c.s < b.end && c.e > b.start).length }))
    .filter((c) => c.vagas > 0);
  const picked = spreadAcrossDays(free, limit);
  return picked.map(({ startTime, endTime, label, vagas }) => ({ startTime, endTime, label, ...(cap > 1 ? { vagas } : {}) }));
}

/** No máximo 2 horários por dia (os mais cedo), para o paciente ter dias diferentes para escolher. */
function spreadAcrossDays<T extends { startTime: string }>(slots: T[], limit: number, perDay = 2): T[] {
  if (limit > 50) return slots.slice(0, limit); // uso interno (validação): sem espalhar
  const count: Record<string, number> = {};
  const out: T[] = [];
  for (const s of slots) {
    const day = s.startTime.slice(0, 10);
    if ((count[day] ?? 0) >= perDay) continue;
    count[day] = (count[day] ?? 0) + 1;
    out.push(s);
    if (out.length >= limit) break;
  }
  return out;
}

/** Confere se um horário escolhido ainda está livre (impede o modelo de inventar horário). */
export async function resolveSlot(p: Professional, startTime: string, forAgent = false): Promise<Slot | null> {
  const slots = await freeSlots(p, { date: startTime.slice(0, 10), forAgent }, 1000);
  return slots.find((s) => +new Date(s.startTime) === +new Date(startTime)) ?? null;
}

export async function createAppointment(opts: { leadId: string; patient: string; phone: string; p: Professional; slot: Slot; by?: string; responsible?: string | null; birthDate?: string | null }) {
  const { leadId, patient, phone, p, slot, by } = opts;
  let gcal_event_id: string | null = null;
  const cal = calendarClient();
  const id = calendarId(p);
  if (cal && id) {
    const ev = await cal.events.insert({
      calendarId: id,
      requestBody: {
        summary: patient, // mesma convenção da agenda atual: título = nome do paciente
        description: `${opts.responsible ? `Responsável: ${opts.responsible}\n` : ""}Whatsapp: https://wa.me/${phone}\n${by ? `Agendado pelo portal da clínica` : "Agendado pela Marcelia (IA)"}`,
        start: { dateTime: slot.startTime, timeZone: CLINIC.tz },
        end: { dateTime: slot.endTime, timeZone: CLINIC.tz },
      },
    });
    gcal_event_id = ev.data.id ?? null;
  }
  // o mesmo WhatsApp pode ter vários pacientes: a consulta guarda para qual deles é
  const { ensurePatient } = await import("./patients");
  const pat = await ensurePatient(leadId, patient, opts.birthDate).catch(() => null);
  const row = { lead_id: leadId, professional: p.name, calendar_hint: p.key, specialty: p.specialty, starts_at: slot.startTime, ends_at: slot.endTime, gcal_event_id };
  let { data, error } = await admin().from("appointments").insert({ ...row, patient_name: patient, patient_id: pat?.id ?? null }).select().single();
  if (error && /patient_(name|id)|schema cache/i.test(error.message)) ({ data, error } = await admin().from("appointments").insert(row).select().single()); // migração 013 pendente
  if (error) throw error;
  return data;
}

/** Cancela o próximo agendamento ativo do lead (opcionalmente filtrado por profissional). */
const likeName = (n: string) => n.replace(/\s+/g, " ").trim().replace(/[%_]/g, "\\$&");

export async function cancelLatest(leadId: string, calendarHint?: string, patientName?: string) {
  let q = admin().from("appointments").select("*").eq("lead_id", leadId).eq("status", "agendado").order("starts_at", { ascending: false }).limit(1);
  if (calendarHint) q = q.eq("calendar_hint", calendarHint);
  if (patientName?.trim()) q = q.ilike("patient_name", likeName(patientName));
  const { data } = await q;
  const appt = data?.[0];
  if (!appt) return cancelFromGoogle(leadId, calendarHint);
  return cancelById(appt);
}

type Appt = { id: string; professional: string; calendar_hint: string; starts_at: string; gcal_event_id: string | null };

export async function cancelById(appt: Appt, status: "cancelado" | "remarcado" = "cancelado", notifyWaitlist = true) {
  const cal = calendarClient();
  const p = await findProf(appt.calendar_hint);
  const id = p ? calendarId(p) : undefined;
  if (cal && id && appt.gcal_event_id) await cal.events.delete({ calendarId: id, eventId: appt.gcal_event_id }).catch(() => {});
  await admin().from("appointments").update({ status }).eq("id", appt.id);
  // a vaga que abriu vai para o 1º da lista de espera (import dinâmico: waitlist.ts também usa agenda.ts)
  if (notifyWaitlist) try {
    const { offerFreedSlot } = await import("./waitlist");
    await offerFreedSlot(appt.calendar_hint, appt.starts_at);
  } catch (e) {
    console.error("lista de espera", e);
  }
  return appt;
}

/** Eventos criados direto no Google Calendar pela equipe: localiza pelo link do WhatsApp na descrição. */
async function cancelFromGoogle(leadId: string, calendarHint?: string) {
  const cal = calendarClient();
  if (!cal) return null;
  const { data: lead } = await admin().from("leads").select("phone").eq("id", leadId).single();
  if (!lead) return null;
  const all = (await getClinicSettings()).professionals;
  const targets = calendarHint ? all.filter((x) => x.key === calendarHint) : all;
  for (const p of targets) {
    const id = calendarId(p);
    if (!id) continue;
    const r = await cal.events.list({ calendarId: id, q: lead.phone, timeMin: new Date().toISOString(), singleEvents: true, orderBy: "startTime", maxResults: 1 });
    const ev = r.data.items?.[0];
    // só apaga se o telefone do paciente realmente consta na descrição (evita apagar evento de outra pessoa)
    const digits = String(lead.phone).replace(/\D/g, "");
    if (ev?.id && ev.start?.dateTime && digits && (ev.description ?? "").replace(/\D/g, "").includes(digits)) {
      // evento criado pelo CRM/Marcelia: cancela pelo registro do banco, mantendo banco e Google sincronizados
      const { data: known } = await admin().from("appointments").select("*").eq("gcal_event_id", ev.id).maybeSingle();
      if (known) return cancelById(known as Appt);
      await cal.events.delete({ calendarId: id, eventId: ev.id });
      return { id: ev.id, professional: p.name, calendar_hint: p.key, starts_at: ev.start.dateTime, gcal_event_id: ev.id };
    }
  }
  return null;
}

/** Próxima consulta ativa do lead com o profissional (para impedir marcação duplicada). */
/** Próxima consulta ativa do contato com o profissional; com patientName, só a desse paciente (irmãos podem ter consulta com a mesma pediatra). */
export async function activeAppointment(leadId: string, calendarHint: string, patientName?: string) {
  let q = admin().from("appointments").select("*").eq("lead_id", leadId).eq("calendar_hint", calendarHint).eq("status", "agendado").gte("starts_at", new Date().toISOString()).order("starts_at").limit(1);
  if (patientName?.trim()) q = q.ilike("patient_name", likeName(patientName));
  const { data } = await q;
  return (data?.[0] ?? null) as (Appt & { patient_name?: string | null }) | null;
}

export type UpcomingAppt = Appt & { confirmed_at: string | null; reminder_sent_at: string | null; patient_name?: string | null };

/** Consultas futuras ativas do lead (contexto do agente). Tolera migração 002 ainda não aplicada. */
export async function upcomingAppointments(leadId: string): Promise<UpcomingAppt[]> {
  const { data } = await admin().from("appointments").select("*").eq("lead_id", leadId).eq("status", "agendado").gte("starts_at", new Date().toISOString()).order("starts_at").limit(6);
  return (data ?? []).map((a) => ({ ...a, confirmed_at: a.confirmed_at ?? null, reminder_sent_at: a.reminder_sent_at ?? null })) as UpcomingAppt[];
}

/** Marca a próxima consulta ativa como confirmada pelo paciente. */
export async function confirmAppointment(leadId: string, calendarHint?: string) {
  let q = admin().from("appointments").select("*").eq("lead_id", leadId).eq("status", "agendado").gte("starts_at", new Date().toISOString()).order("starts_at").limit(1);
  if (calendarHint) q = q.eq("calendar_hint", calendarHint);
  const appt = (await q).data?.[0];
  if (!appt) return null;
  await admin().from("appointments").update({ confirmed_at: new Date().toISOString() }).eq("id", appt.id); // sem a migração 002 apenas não grava
  return appt as Appt;
}

/** Cria uma agenda nova no Google Calendar (conta de serviço) e compartilha com a equipe como proprietária. */
/** E-mail da conta de serviço: é com ele que uma agenda existente precisa ser compartilhada. */
export function serviceAccountEmail(): string | null {
  const b64 = process.env.GOOGLE_SERVICE_ACCOUNT_B64;
  if (!b64) return null;
  try {
    return JSON.parse(Buffer.from(b64, "base64").toString("utf8")).client_email ?? null;
  } catch {
    return null;
  }
}

/** Traduz os erros do Google Agenda para a equipe. */
export function calendarErrorText(e: unknown): string {
  const m = String(e instanceof Error ? e.message : e);
  if (/usage limits exceeded|rate limit|quota/i.test(m))
    return "O Google bloqueou por algumas horas a criação de agendas novas pela conta do sistema (limite de uso do Google)";
  if (/not ?found|404/i.test(m)) return "a agenda não foi encontrada ou não está compartilhada com a conta do sistema";
  if (/forbidden|403|insufficient|writer access/i.test(m)) return "a agenda está compartilhada só para ver; é preciso permissão \"Fazer alterações nos eventos\"";
  return m.slice(0, 160);
}

/** Confere se o sistema consegue ler e escrever numa agenda já existente (compartilhada com a conta de serviço). */
export async function checkCalendarAccess(id: string): Promise<void> {
  const cal = calendarClient();
  if (!cal) throw new Error("Google Calendar não configurado (GOOGLE_SERVICE_ACCOUNT_B64).");
  const r = await cal.calendarList.get({ calendarId: id }).catch(async () => {
    // ainda não está na lista da conta de serviço: tenta adicionar (aceita o compartilhamento)
    await cal.calendarList.insert({ requestBody: { id } });
    return cal.calendarList.get({ calendarId: id });
  });
  const role = r.data.accessRole;
  if (role !== "owner" && role !== "writer") throw new Error("403 writer access required");
}

export async function createProfessionalCalendar(name: string, shareWith: string[]): Promise<{ id: string; shared: string[]; warning?: string }> {
  const cal = calendarClient();
  if (!cal) throw new Error("Google Calendar não configurado (GOOGLE_SERVICE_ACCOUNT_B64).");
  const created = await cal.calendars.insert({ requestBody: { summary: name, timeZone: CLINIC.tz, description: "Agenda criada pelo CRM Clinicenter" } });
  const id = created.data.id;
  if (!id) throw new Error("O Google não devolveu o ID da agenda.");
  const shared: string[] = [];
  const failed: string[] = [];
  for (const email of shareWith) {
    try {
      await cal.acl.insert({ calendarId: id, sendNotifications: true, requestBody: { role: "owner", scope: { type: "user", value: email } } });
      shared.push(email);
    } catch {
      failed.push(email);
    }
  }
  return { id, shared, warning: failed.length ? `Agenda criada, mas não consegui compartilhar com: ${failed.join(", ")}.` : undefined };
}

export type GEvent = { id: string; start: string; end: string; title: string };

/** Eventos do Google de um profissional em um intervalo (agenda real, inclui o que a equipe criou à mão). */
/** Lê a agenda do Google e informa o erro (em vez de esconder), para a tela mostrar que a agenda não carregou. */
export async function googleEventsChecked(p: Professional, from: Date, to: Date): Promise<{ events: GEvent[]; error?: string }> {
  const cal = calendarClient();
  const id = calendarId(p);
  if (!cal || !id) return { events: [] };
  try {
    const r = await cal.events.list({ calendarId: id, timeMin: from.toISOString(), timeMax: to.toISOString(), singleEvents: true, orderBy: "startTime", maxResults: 250 });
    const events = (r.data.items ?? [])
      .filter((e) => e.status !== "cancelled" && e.start?.dateTime && e.end?.dateTime)
      .map((e) => ({ id: e.id ?? "", start: e.start!.dateTime!, end: e.end!.dateTime!, title: e.summary ?? "(sem título)" }));
    return { events };
  } catch (e) {
    return { events: [], error: String(e instanceof Error ? e.message : e).slice(0, 200) };
  }
}

export async function googleEvents(p: Professional, from: Date, to: Date): Promise<GEvent[]> {
  return (await googleEventsChecked(p, from, to)).events;
}
