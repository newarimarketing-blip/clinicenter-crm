"use server";
// Remarcar ou desmarcar uma consulta pela equipe (a Marcelia já faz isso sozinha pelo WhatsApp).
import { revalidatePath } from "next/cache";
import { isDemo, supabaseServer } from "@/lib/supabase-server";
import { admin } from "@/lib/supabase-admin";
import { getClinicSettings } from "@/lib/clinic-settings";
import { cancelById, createAppointment, freeSlots } from "@/lib/agenda";
import { logEvent } from "@/lib/leads";
import { sendText } from "@/lib/evolution";
import { fmtDateTime } from "@/lib/time";

type Result = { ok: boolean; error?: string; when?: string; notified?: boolean };

async function loggedIn() {
  if (isDemo) return null;
  const db = await supabaseServer();
  const { data } = await db.auth.getUser();
  return data.user ?? null;
}

const hmLocal = (iso: string) => new Date(+new Date(iso) - 3 * 3600e3).toISOString().slice(11, 16);

type ApptRow = { id: string; lead_id: string; professional: string; calendar_hint: string; starts_at: string; status: string; gcal_event_id: string | null; patient_name?: string | null; leads: { id: string; phone: string; name: string | null; patient_name: string | null; responsible_name?: string | null } | null };

async function loadAppt(id: string) {
  const { data } = await admin().from("appointments").select("*, leads(*)").eq("id", id).maybeSingle();
  return data as ApptRow | null;
}

function refresh(leadId?: string) {
  revalidatePath("/agenda");
  revalidatePath("/consultas");
  revalidatePath("/");
  if (leadId) revalidatePath(`/clientes/${leadId}`);
}

async function notify(appt: ApptRow, text: string, by: string) {
  if (!appt.leads?.phone) return false;
  try {
    const waId = await sendText(appt.leads.phone, text, 600);
    await admin().from("messages").insert({ lead_id: appt.lead_id, role: "humano", content: text, wa_id: waId ?? null, processed: true });
    return true;
  } catch (e) {
    await logEvent(appt.lead_id, "notify_failed", { by, error: String(e).slice(0, 200) }).catch(() => {});
    return false;
  }
}

export async function rescheduleAppointment(input: { id: string; profKey: string; date: string; time: string; notify: boolean }): Promise<Result> {
  const user = await loggedIn();
  if (!user) return { ok: false, error: isDemo ? "Modo demonstração: nada é salvo." : "Sessão expirada. Entre de novo." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date ?? "")) return { ok: false, error: "Escolha a nova data." };
  if (!/^\d{2}:\d{2}$/.test(input.time ?? "")) return { ok: false, error: "Escolha o novo horário." };
  const old = await loadAppt(input.id);
  if (!old) return { ok: false, error: "Consulta não encontrada." };
  if (old.status !== "agendado") return { ok: false, error: "Só dá para remarcar consulta que ainda está agendada." };
  const p = (await getClinicSettings()).professionals.find((x) => x.key === input.profKey);
  if (!p) return { ok: false, error: "Escolha o especialista." };
  try {
    const free = await freeSlots(p, { date: input.date }, 100);
    const slot = free.find((s) => hmLocal(s.startTime) === input.time);
    if (!slot) {
      const opts = free.map((s) => hmLocal(s.startTime)).slice(0, 8).join(", ");
      return { ok: false, error: `${input.time} não está livre nesse dia.${opts ? ` Horários livres: ${opts}.` : " Não há horários livres nessa data."}` };
    }
    if (+new Date(slot.startTime) === +new Date(old.starts_at) && p.key === old.calendar_hint) return { ok: false, error: "Esse já é o horário atual da consulta." };
    const patient = old.patient_name ?? old.leads?.patient_name ?? old.leads?.name ?? "Paciente";
    // cria a nova ANTES de liberar a antiga: se algo falhar, o paciente não fica sem consulta
    const appt = await createAppointment({ leadId: old.lead_id, patient, phone: old.leads?.phone ?? "", p, slot, by: user.email ?? "equipe", responsible: old.leads?.responsible_name ?? null });
    await cancelById(old, "remarcado"); // o horário antigo volta para a agenda (e para a lista de espera)
    await logEvent(old.lead_id, "appointment_rescheduled", { from: old.starts_at, to: slot.startTime, professional: p.name, by: user.email ?? "equipe", id: appt.id });
    const when = fmtDateTime(slot.startTime);
    let notified = false;
    if (input.notify) {
      const first = (old.leads?.responsible_name ?? old.leads?.name ?? "").split(" ")[0];
      notified = await notify(old, `Olá${first ? `, ${first}` : ""}! A consulta de ${patient} foi remarcada para ${when}, com ${p.name}. Qualquer dúvida, é só responder por aqui.`, user.email ?? "equipe");
    }
    refresh(old.lead_id);
    return { ok: true, when, notified };
  } catch (e) {
    console.error("remarcar", e);
    return { ok: false, error: "Não foi possível remarcar agora. Tente de novo em instantes." };
  }
}

export async function cancelAppointmentManual(input: { id: string; notify: boolean }): Promise<Result> {
  const user = await loggedIn();
  if (!user) return { ok: false, error: isDemo ? "Modo demonstração: nada é salvo." : "Sessão expirada. Entre de novo." };
  const appt = await loadAppt(input.id);
  if (!appt) return { ok: false, error: "Consulta não encontrada." };
  if (appt.status !== "agendado") return { ok: false, error: "Essa consulta não está mais agendada." };
  try {
    await cancelById(appt, "cancelado");
    await logEvent(appt.lead_id, "appointment_cancelled", { id: appt.id, by: user.email ?? "equipe" });
    let notified = false;
    if (input.notify) {
      const patient = appt.patient_name ?? appt.leads?.patient_name ?? appt.leads?.name ?? "o paciente";
      const first = (appt.leads?.responsible_name ?? appt.leads?.name ?? "").split(" ")[0];
      notified = await notify(appt, `Olá${first ? `, ${first}` : ""}! A consulta de ${patient} de ${fmtDateTime(appt.starts_at)} com ${appt.professional} foi desmarcada. Se quiser escolher outro horário, é só me chamar por aqui.`, user.email ?? "equipe");
    }
    refresh(appt.lead_id);
    return { ok: true, notified };
  } catch (e) {
    console.error("desmarcar", e);
    return { ok: false, error: "Não foi possível desmarcar agora. Tente de novo." };
  }
}
