import Link from "next/link";
import { getClinicSettings } from "@/lib/clinic-settings";
import { calendarId, googleEventsChecked } from "@/lib/agenda";
import { isDemo, supabaseServer } from "@/lib/supabase-server";
import { DEMO_APPOINTMENTS } from "@/lib/demo";
import { timeHM } from "@/lib/format";
import type { AppointmentWithLead } from "@/lib/types";
import { ScheduleDialog } from "@/components/ScheduleDialog";
import { RescheduleButton } from "@/components/RescheduleButton";
import { WaitlistRemove } from "@/components/WaitlistRemove";
import { BlockForm } from "@/components/BlockForm";
import { Icon } from "@/components/Icon";
import { describeBlock, listAiBlocks, PERIOD_LABEL, type AiBlock } from "@/lib/aiblocks";
import { removerBloqueio } from "@/app/bloqueios-actions";

export const dynamic = "force-dynamic";

const OFFSET = 3 * 3600e3; // Fortaleza = UTC-3
const DAY = 86400e3;
const DOW = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];
const PALETTE = [
  "bg-[#def3f4] text-[#0e373f] border-[#33b6bc]",
  "bg-sky-100 text-sky-900 border-sky-300",
  "bg-violet-100 text-violet-900 border-violet-300",
  "bg-amber-100 text-amber-900 border-amber-300",
  "bg-rose-100 text-rose-900 border-rose-300",
  "bg-[#e2f3e0] text-[#2c5a28] border-[#73bb6c]",
  "bg-orange-100 text-orange-900 border-orange-300",
  "bg-indigo-100 text-indigo-900 border-indigo-300",
];

type Item = { id: string; start: number; end: number; prof: string; title: string; status: string; confirmed: boolean; leadId?: string; source: "sistema" | "google"; startsAt?: string };

const pad = (n: number) => String(n).padStart(2, "0");

export default async function Agenda({ searchParams }: { searchParams: Promise<{ prof?: string; sem?: string; ok?: string; erro?: string }> }) {
  const { prof: profParam, sem, ok, erro } = await searchParams;
  const offset = Math.max(-26, Math.min(52, Number(sem) || 0));
  const cfg = await getClinicSettings();
  const profs = cfg.professionalsAll;
  const activeProfs = profs.filter((p) => p.active).map((p) => ({ key: p.key, name: p.name, specialty: p.specialty }));
  const selected = profs.find((p) => p.key === profParam);

  // semana (segunda a domingo) no relógio de Fortaleza
  const local = new Date(Date.now() - OFFSET);
  const todayStart = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) + OFFSET;
  const dow = local.getUTCDay();
  const weekStart = todayStart - ((dow + 6) % 7) * DAY + offset * 7 * DAY;
  const weekEnd = weekStart + 7 * DAY;
  const days = Array.from({ length: 7 }, (_, i) => weekStart + i * DAY);
  const label = (ms: number) => { const d = new Date(ms - OFFSET); return `${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)}`; };

  // consultas do sistema
  let appts: AppointmentWithLead[] = [];
  if (isDemo) {
    appts = DEMO_APPOINTMENTS.filter((a) => +new Date(a.starts_at) >= weekStart && +new Date(a.starts_at) < weekEnd);
  } else {
    const db = await supabaseServer();
    const { data } = await db
      .from("appointments")
      .select("*, leads(id,name,patient_name,phone,specialty)")
      .gte("starts_at", new Date(weekStart).toISOString())
      .lt("starts_at", new Date(weekEnd).toISOString())
      .order("starts_at");
    appts = (data ?? []) as unknown as AppointmentWithLead[];
  }
  const items: Item[] = appts
    .filter((a) => a.status !== "cancelado" && a.status !== "remarcado" && (!selected || a.calendar_hint === selected.key))
    .map((a) => ({
      id: a.id, start: +new Date(a.starts_at), end: +new Date(a.ends_at), prof: a.calendar_hint,
      title: a.patient_name ?? a.leads?.patient_name ?? a.leads?.name ?? a.leads?.phone ?? "Paciente",
      status: a.status, confirmed: !!a.confirmed_at, leadId: a.leads?.id, source: "sistema" as const, startsAt: a.starts_at,
    }));

  // agenda real do Google (inclui o que a equipe marcou à mão); evita duplicar o que o sistema já criou
  const known = new Set(appts.map((a) => a.gcal_event_id).filter(Boolean));
  const calErrors: string[] = [];
  if (!isDemo) {
    const targets = selected ? [selected] : profs.filter((p) => p.active || calendarId(p));
    const lists = await Promise.all(targets.map(async (p) => ({ p, r: await googleEventsChecked(p, new Date(weekStart), new Date(weekEnd)) })));
    for (const { p, r } of lists) if (r.error) calErrors.push(p.name);
    for (const { p, r: { events: ev } } of lists)
      for (const e of ev)
        if (!known.has(e.id)) items.push({ id: `g-${e.id}`, start: +new Date(e.start), end: +new Date(e.end), prof: p.key, title: e.title, status: "google", confirmed: false, source: "google" });
  }
  items.sort((a, b) => a.start - b.start);

  // lista de espera (pedidos de horário sem vaga); tolera a migração 008 ainda não aplicada
  type WaitRow = { id: string; created_at: string; professional_key: string; periodo: string | null; dia_semana: string | null; status: string; offered_starts_at: string | null; leads: { id: string; name: string | null; patient_name: string | null; phone: string } | null };
  let waits: WaitRow[] = [];
  if (!isDemo) {
    const db = await supabaseServer();
    const { data } = await db.from("waitlist").select("id,created_at,professional_key,periodo,dia_semana,status,offered_starts_at,leads(id,name,patient_name,phone)").in("status", ["aguardando", "oferecido"]).order("created_at");
    waits = (data ?? []) as unknown as WaitRow[];
  }
  const PER: Record<string, string> = { manha: "manhã", tarde: "tarde", noite: "noite" };

  // agenda travada para a IA (a equipe agenda à mão nesses horários)
  const { rows: allBlocks, missingTable: blocksMissing } = isDemo ? { rows: [] as AiBlock[], missingTable: false } : await listAiBlocks();
  const blocks = selected ? allBlocks.filter((b) => b.professional_key === selected.key) : allBlocks;
  const ymdOf = (ms: number) => new Date(ms - OFFSET).toISOString().slice(0, 10);
  const todayYmd = ymdOf(Date.now());

  const color = (key: string) => PALETTE[Math.max(0, profs.findIndex((p) => p.key === key)) % PALETTE.length];
  const nameOf = (key: string) => profs.find((p) => p.key === key)?.name ?? key;
  const q = (o: { prof?: string; sem?: number }) => {
    const sp = new URLSearchParams();
    const pk = "prof" in o ? o.prof : selected?.key;
    const sm = "sem" in o ? o.sem : offset;
    if (pk) sp.set("prof", pk);
    if (sm) sp.set("sem", String(sm));
    const s = sp.toString();
    return `/agenda${s ? `?${s}` : ""}`;
  };
  const gcal = selected && calendarId(selected) ? `https://calendar.google.com/calendar/u/0/r?cid=${Buffer.from(calendarId(selected)!).toString("base64").replace(/=+$/, "")}` : null;
  const counts = profs.map((p) => ({ p, n: items.filter((i) => i.prof === p.key).length })).filter((c) => c.n > 0);

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Agenda</h1>
          <p className="text-sm text-muted">Consultas marcadas pela Marcelia e pela equipe no Google Calendar, {selected ? `de ${selected.name}` : "de todos os profissionais"}.</p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <ScheduleDialog profs={profs.filter((p) => p.active).map((p) => ({ key: p.key, name: p.name, specialty: p.specialty }))} defaultProf={selected?.key} />
          <Link href={q({ sem: offset - 1 })} className="btn !px-3">←</Link>
          <Link href={q({ sem: 0 })} className="btn">Hoje</Link>
          <Link href={q({ sem: offset + 1 })} className="btn !px-3">→</Link>
          <span className="ml-2 text-sm tabular-nums text-muted">{label(weekStart)} – {label(weekEnd - DAY)}</span>
        </div>
      </header>

      <div className="flex flex-wrap items-center gap-1.5">
        <Link href={q({ prof: undefined })} className={`chip border ${!selected ? "border-brand bg-brand-soft text-brand" : "border-line bg-white text-muted"}`}>Geral</Link>
        {profs.map((p) => (
          <Link key={p.key} href={q({ prof: p.key })} className={`chip border ${selected?.key === p.key ? color(p.key) : "border-line bg-white text-muted"} ${p.active ? "" : "opacity-60"}`}>
            {p.name}
          </Link>
        ))}
        {gcal && <a href={gcal} target="_blank" rel="noreferrer" className="ml-auto text-xs text-brand underline">Abrir no Google Calendar</a>}
      </div>

      {calErrors.length > 0 && (
        <p role="alert" className="rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn">Não foi possível ler a agenda Google de {calErrors.join(", ")}. Consultas marcadas direto no Google podem não aparecer.</p>
      )}

      {!selected && counts.length > 0 && (
        <p className="text-xs text-muted">Na semana: {items.length} compromisso(s) — {counts.map((c) => `${c.p.name} ${c.n}`).join(" · ")}</p>
      )}

      <div className="grid gap-3 md:grid-cols-7">
        {days.map((d) => {
          const dayItems = items.filter((i) => i.start >= d && i.start < d + DAY);
          const windows = selected?.schedule[new Date(d - OFFSET).getUTCDay()];
          const isToday = d === todayStart;
          return (
            <section key={d} className={`card min-h-28 p-2.5 ${isToday ? "border-brand ring-1 ring-brand" : ""}`}>
              <h2 className={`mb-1.5 text-xs font-semibold ${isToday ? "text-brand" : ""}`}>{DOW[new Date(d - OFFSET).getUTCDay()]} {label(d)}</h2>
              {windows && windows.length > 0 && <p className="mb-1.5 text-[11px] text-muted">Atende {windows.map(([a, b]) => `${a}–${b}`).join(", ")}</p>}
              {blocks.filter((b) => ymdOf(d) >= b.starts_on && ymdOf(d) <= b.ends_on).map((b) => (
                <p key={b.id} title={b.reason ?? "Agenda marcada só pela equipe"} className="mb-1.5 flex items-center gap-1 rounded-md bg-warn-soft px-1.5 py-1 text-[10px] font-medium text-warn">
                  <Icon name="cadeado" className="h-3 w-3 shrink-0" />
                  <span className="truncate">Só equipe · {b.period === "horario" ? `${b.time_from}–${b.time_to}` : PERIOD_LABEL[b.period]}{!selected ? ` · ${nameOf(b.professional_key).replace(/^Dra?\.\s*/, "")}` : ""}</span>
                </p>
              ))}
              <ul className="space-y-1.5">
                {dayItems.length === 0 && <li className="text-xs text-muted/70">Livre</li>}
                {dayItems.map((i) => {
                  const inner = (
                    <>
                      <div className="flex items-center justify-between gap-1">
                        <span className="font-medium tabular-nums">{timeHM(new Date(i.start).toISOString())}</span>
                        {i.status === "compareceu" && <span className="text-[10px]">compareceu</span>}
                        {i.status === "faltou" && <span className="text-[10px]">faltou</span>}
                        {i.status === "agendado" && i.confirmed && <span className="text-[10px]">confirmada</span>}
                        {i.source === "google" && <span className="text-[10px]">google</span>}
                      </div>
                      <div className="truncate">{i.title}</div>
                      {!selected && <div className="truncate text-[10px] opacity-80">{nameOf(i.prof)}</div>}
                    </>
                  );
                  const cls = `block rounded-md border px-2 py-1 text-xs ${color(i.prof)}`;
                  const canMove = i.source === "sistema" && i.status === "agendado" && i.startsAt;
                  return (
                    <li key={i.id} className="relative">
                      {i.leadId ? <Link href={`/clientes/${i.leadId}`} className={cls}>{inner}</Link> : <div className={cls}>{inner}</div>}
                      {canMove && (
                        <div className={`-mt-1 rounded-b-md border border-t-0 px-2 pb-1 pt-1.5 ${color(i.prof)}`}>
                          <RescheduleButton compact appt={{ id: i.id, patient: i.title, profKey: i.prof, startsAt: i.startsAt! }} profs={activeProfs} />
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>

      {(ok === "bloqueio" || ok === "liberado" || erro) && (
        <p role="status" className={`rounded-lg px-4 py-3 text-sm ${erro ? "bg-bad-soft text-bad" : "bg-ok-soft text-green-800"}`}>
          {erro ?? (ok === "bloqueio" ? "Pronto: nesse período a Marcelia não oferece nem marca horários. A equipe continua podendo agendar." : "Liberado: a Marcelia volta a oferecer esses horários.")}
        </p>
      )}

      {!isDemo && (
        <section id="bloqueios" className="card scroll-mt-6 p-5">
          <h2 className="mb-1 flex items-center gap-2 text-sm font-semibold"><Icon name="cadeado" className="h-4 w-4 text-warn" />Agenda travada para a IA</h2>
          <p className="mb-4 max-w-3xl text-xs text-muted">Escolha o profissional, o dia (ou período) e o turno. Nesses horários a Marcelia não oferece nem marca consultas; se o paciente pedir, ela encaminha para a equipe. Vocês continuam agendando normalmente pelo &quot;Agendar consulta&quot;.</p>
          {blocksMissing ? (
            <p className="rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn">Falta criar a tabela de bloqueios no Supabase (migração 012).</p>
          ) : (
            <>
              <BlockForm profs={profs.map((p) => ({ key: p.key, name: p.name, specialty: p.specialty }))} defaultProf={selected?.key} ret={q({})} today={todayYmd} />
              <div className="mt-5 border-t border-line pt-4">
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">Travados agora{selected ? ` · ${selected.name}` : ""}</h3>
                {blocks.length === 0 ? (
                  <p className="text-sm text-muted">Nenhum bloqueio. A Marcelia oferece todos os horários livres da grade.</p>
                ) : (
                  <ul className="divide-y divide-line text-sm">
                    {blocks.map((b) => (
                      <li key={b.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                        <span className="font-medium">{nameOf(b.professional_key)}</span>
                        <span className="chip bg-warn-soft text-warn">{describeBlock(b)}</span>
                        {b.reason && <span className="text-xs text-muted">{b.reason}</span>}
                        <form action={removerBloqueio} className="ml-auto">
                          <input type="hidden" name="id" value={b.id} />
                          <input type="hidden" name="ret" value={q({})} />
                          <button className="text-xs font-medium text-brand underline-offset-2 hover:underline">Liberar para a IA</button>
                        </form>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          )}
        </section>
      )}

      {!isDemo && (
        <section className="card p-5">
          <h2 className="mb-1 text-sm font-semibold">Lista de espera</h2>
          <p className="mb-3 max-w-2xl text-xs text-muted">Pacientes que pediram um horário sem vaga. Quando uma vaga abre (cancelamento ou remarcação), a Marcelia avisa o primeiro da fila por WhatsApp e espera a resposta; sem resposta em 2 horas, a vaga segue para o próximo.</p>
          {waits.length === 0 ? (
            <p className="text-sm text-muted">Ninguém na lista de espera.</p>
          ) : (
            <ul className="divide-y divide-line text-sm">
              {waits.map((w) => (
                <li key={w.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                  <Link href={w.leads ? `/clientes/${w.leads.id}` : "/clientes"} className="font-medium underline-offset-2 hover:underline">{w.leads?.patient_name ?? w.leads?.name ?? w.leads?.phone ?? "Paciente"}</Link>
                  <span className="text-muted">{nameOf(w.professional_key)}</span>
                  <span className="text-xs text-muted">{[w.dia_semana, w.periodo ? PER[w.periodo] : null].filter(Boolean).join(" · ") || "qualquer dia e período"}</span>
                  {w.status === "oferecido" && <span className="chip bg-warn-soft text-warn">vaga oferecida, aguardando resposta</span>}
                  <span className="ml-auto"><WaitlistRemove id={w.id} /></span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
