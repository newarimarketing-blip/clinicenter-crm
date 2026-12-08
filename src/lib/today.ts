// A agenda de hoje (Fortaleza): consultas do sistema + o que foi marcado direto no Google.
import { isDemo, supabaseServer } from "./supabase-server";
import { DEMO_APPOINTMENTS } from "./demo";
import { getClinicSettings } from "./clinic-settings";
import { calendarId, googleEventsChecked } from "./agenda";
import type { AppointmentWithLead } from "./types";

const OFFSET = 3 * 3600e3;
const DAY = 86400e3;

export type TodayItem = { id: string; start: number; end: number; profName: string; title: string; status: string; confirmed: boolean; leadId?: string; source: "sistema" | "google" };

export function dayBounds(ms = Date.now()) {
  const l = new Date(ms - OFFSET);
  const start = Date.UTC(l.getUTCFullYear(), l.getUTCMonth(), l.getUTCDate()) + OFFSET;
  return { start, end: start + DAY };
}

export async function todaySchedule(): Promise<{ items: TodayItem[]; calErrors: string[] }> {
  const { start, end } = dayBounds();
  const cfg = await getClinicSettings();
  const nameOf = (k: string) => cfg.professionalsAll.find((p) => p.key === k)?.name ?? k;
  let appts: AppointmentWithLead[];
  if (isDemo) {
    appts = DEMO_APPOINTMENTS.filter((a) => +new Date(a.starts_at) >= start && +new Date(a.starts_at) < end);
  } else {
    const db = await supabaseServer();
    const { data } = await db.from("appointments").select("*, leads(id,name,patient_name,phone,specialty)").gte("starts_at", new Date(start).toISOString()).lt("starts_at", new Date(end).toISOString()).order("starts_at");
    appts = (data ?? []) as unknown as AppointmentWithLead[];
  }
  const items: TodayItem[] = appts
    .filter((a) => a.status !== "cancelado" && a.status !== "remarcado")
    .map((a) => ({
      id: a.id, start: +new Date(a.starts_at), end: +new Date(a.ends_at), profName: nameOf(a.calendar_hint),
      title: a.patient_name ?? a.leads?.patient_name ?? a.leads?.name ?? a.leads?.phone ?? "Paciente", status: a.status, confirmed: !!a.confirmed_at, leadId: a.leads?.id, source: "sistema",
    }));
  const calErrors: string[] = [];
  if (!isDemo) {
    const known = new Set(appts.map((a) => a.gcal_event_id).filter(Boolean));
    const res = await Promise.all(cfg.professionals.filter((p) => calendarId(p)).map(async (p) => ({ p, r: await googleEventsChecked(p, new Date(start), new Date(end)) })));
    for (const { p, r } of res) {
      if (r.error) calErrors.push(p.name);
      for (const e of r.events) if (!known.has(e.id)) items.push({ id: `g-${e.id}`, start: +new Date(e.start), end: +new Date(e.end), profName: p.name, title: e.title, status: "google", confirmed: false, source: "google" });
    }
  }
  items.sort((a, b) => a.start - b.start);
  return { items, calErrors };
}
