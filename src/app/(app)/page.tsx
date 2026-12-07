import Link from "next/link";
import { getAppointments, getLeads } from "@/lib/data";
import { CLINIC, STAGES, STAGE_LABEL } from "@/lib/clinic-config";
import { Bar, SpecialtyChip, StageChip } from "@/components/ui";
import { Icon } from "@/components/Icon";
import { AnswerPending } from "@/components/AnswerPending";
import { isPaused, relTime, timeHM } from "@/lib/format";
import { systemHealth } from "@/lib/health";
import { todaySchedule } from "@/lib/today";
import { getClinicSettings } from "@/lib/clinic-settings";
import { calendarId } from "@/lib/agenda";
import { currentMe } from "@/lib/roles";
import { AiScopeSwitch } from "@/components/AiScopeSwitch";

export const dynamic = "force-dynamic";

const fmtToday = () => {
  const t = new Date().toLocaleDateString("pt-BR", { weekday: "long", day: "numeric", month: "long", timeZone: "America/Fortaleza" });
  return t.charAt(0).toUpperCase() + t.slice(1);
};
const greeting = () => {
  const h = Number(new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", hour12: false, timeZone: "America/Fortaleza" }));
  return h < 12 ? "Bom dia" : h < 18 ? "Boa tarde" : "Boa noite";
};

function Stat({ label, value, hint, href, tone }: { label: string; value: string | number; hint?: string; href?: string; tone?: "bad" | "warn" }) {
  const body = (
    <div className={`h-full rounded-xl border px-4 py-3 transition-colors ${tone === "bad" ? "border-bad/30 bg-bad-soft/60" : tone === "warn" ? "border-warn/30 bg-warn-soft/60" : "border-line bg-white"} ${href ? "hover:border-accent" : ""}`}>
      <div className="text-xs font-medium text-muted">{label}</div>
      <div className={`mt-0.5 text-2xl font-semibold tabular-nums ${tone === "bad" ? "text-bad" : tone === "warn" ? "text-warn" : ""}`}>{value}</div>
      {hint && <div className="mt-0.5 text-xs text-muted">{hint}</div>}
    </div>
  );
  return href ? <Link href={href} className="block">{body}</Link> : body;
}

export default async function Painel() {
  const [all, appts, health, today, cfg, me] = await Promise.all([getLeads(), getAppointments(), systemHealth(), todaySchedule(), getClinicSettings(), currentMe()]);
  const since = Date.now() - 30 * 86400e3;
  const leads = all.filter((l) => +new Date(l.created_at) >= since);
  const won = leads.filter((l) => l.stage === "agendado" || l.stage === "compareceu");
  const conv = leads.length ? Math.round((won.length / leads.length) * 100) : 0;
  const paused = all.filter((l) => isPaused(l.ai_paused_until));
  const attended = leads.filter((l) => l.stage === "compareceu").length;
  const realConv = leads.length ? Math.round((attended / leads.length) * 100) : 0;
  const marked = appts.filter((a) => +new Date(a.starts_at) >= since && (a.status === "compareceu" || a.status === "faltou"));
  const showed = marked.filter((a) => a.status === "compareceu").length;
  const showRate = marked.length ? Math.round((showed / marked.length) * 100) : null;
  const toMark = appts.filter((a) => a.status === "agendado" && +new Date(a.starts_at) <= Date.now()).length;

  const specs = Object.entries(
    leads.reduce<Record<string, { n: number; w: number }>>((a, l) => {
      const k = l.specialty ?? "a definir";
      a[k] ??= { n: 0, w: 0 };
      a[k].n++;
      if (l.stage === "agendado" || l.stage === "compareceu") a[k].w++;
      return a;
    }, {}),
  ).sort((a, b) => b[1].n - a[1].n);
  const maxSpec = Math.max(1, ...specs.map(([, v]) => v.n));
  const byStage = STAGES.map((s) => ({ s, n: leads.filter((l) => l.stage === s).length }));
  const maxStage = Math.max(1, ...byStage.map((b) => b.n));

  const pendingIds = new Set(health.pending.map((p) => p.id));
  const stale = all.filter((l) => !pendingIds.has(l.id) && ["qualificado", "horario_oferecido"].includes(l.stage) && l.last_inbound_at && Date.now() - +new Date(l.last_inbound_at) > 6 * 3600e3 && Date.now() - +new Date(l.last_inbound_at) < 14 * 86400e3);
  const hot = all.filter((l) => !pendingIds.has(l.id) && !stale.includes(l) && ((!["agendado", "compareceu", "perdido"].includes(l.stage) && (l.score ?? 0) >= 60) || isPaused(l.ai_paused_until))).slice(0, 5);

  const now = Date.now();
  const upcoming = today.items.filter((i) => i.end >= now);
  const critical = health.issues.filter((i) => i.level === "critico");

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-sm text-muted">{fmtToday()}</p>
          <h1 className="text-2xl font-semibold tracking-tight">{greeting()}! Este é o resumo da clínica.</h1>
        </div>
        <div className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium ${health.whatsapp === "conectado" ? "border-leaf/40 bg-ok-soft text-green-900" : "border-bad/30 bg-bad-soft text-bad"}`}>
          <span className={`h-2 w-2 rounded-full ${health.whatsapp === "conectado" ? "bg-leaf" : "bg-bad"}`} />
          {health.whatsapp === "conectado" ? `WhatsApp conectado${health.whatsappNumber ? ` · ${health.whatsappNumber.replace(/^55/, "")}` : ""}` : "WhatsApp fora do ar"}
        </div>
      </header>

      {health.issues.length > 0 && (
        <section aria-label="Problemas que impedem o atendimento" className={`rounded-xl border p-4 ${critical.length ? "border-bad/30 bg-bad-soft/50" : "border-warn/30 bg-warn-soft/50"}`}>
          <div className="mb-3 flex items-center gap-2">
            <Icon name="alerta" className={`h-5 w-5 ${critical.length ? "text-bad" : "text-warn"}`} />
            <h2 className="text-sm font-semibold">{critical.length ? "A Marcelia não está atendendo. Resolva isto primeiro:" : "Pontos de atenção no sistema"}</h2>
          </div>
          <ul className="space-y-3">
            {health.issues.map((i) => (
              <li key={i.title} className="flex flex-wrap items-start justify-between gap-3 rounded-lg bg-white/80 px-4 py-3">
                <div className="min-w-0 max-w-3xl">
                  <div className={`text-sm font-semibold ${i.level === "critico" ? "text-bad" : "text-warn"}`}>{i.title}</div>
                  <p className="mt-0.5 text-sm text-ink/80">{i.detail}</p>
                </div>
                {i.href && <Link href={i.href} className="btn btn-primary shrink-0">{i.cta ?? "Resolver"}</Link>}
              </li>
            ))}
          </ul>
        </section>
      )}

      <AiScopeSwitch
        mode={cfg.aiScope.mode}
        keys={cfg.aiScope.keys}
        referral={cfg.aiScope.referral}
        defaultPhone={CLINIC.phone}
        profs={cfg.professionals.map((p) => ({ key: p.key, name: p.name, specialty: p.specialty, hasCal: !!calendarId(p) }))}
        canEdit={me.role === "gestor"}
      />

      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Consultas hoje" value={today.items.length} hint={upcoming.length ? `${upcoming.length} ainda por acontecer` : "nenhuma pela frente"} href="/agenda" />
        <Stat label="Sem resposta" value={health.pending.length} hint="pacientes esperando retorno" href="/conversas" tone={health.pending.length ? "bad" : undefined} />
        <Stat label="Consultas sem baixa" value={toMark} hint="marque compareceu ou faltou" href="/consultas" tone={toMark ? "warn" : undefined} />
        <Stat label="Leads em 30 dias" value={leads.length} hint={`${won.length} agendaram · ${conv}%`} href="/funil" />
      </section>

      <section className="grid gap-4 lg:grid-cols-5">
        <div className="card p-5 lg:col-span-3">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-sm font-semibold"><Icon name="agenda" className="h-4 w-4 text-accent" />Hoje na clínica</h2>
            <Link href="/agenda" className="inline-flex items-center gap-1 text-xs font-medium text-brand hover:underline">Ver semana <Icon name="seta" className="h-3.5 w-3.5" /></Link>
          </div>
          {today.calErrors.length > 0 && <p className="mb-2 rounded-md bg-warn-soft px-3 py-1.5 text-xs text-warn">Não deu para ler a agenda Google de {today.calErrors.join(", ")}. Pode haver consultas que não aparecem aqui.</p>}
          {today.items.length === 0 ? (
            <div className="rounded-lg border border-dashed border-line px-4 py-6 text-center text-sm text-muted">
              Nenhuma consulta marcada para hoje. Use <Link href="/agenda" className="font-medium text-brand underline-offset-2 hover:underline">Agendar consulta</Link> na Agenda para encaixar alguém.
            </div>
          ) : (
            <ol className="divide-y divide-line">
              {today.items.map((i) => {
                const past = i.end < now;
                const live = i.start <= now && i.end >= now;
                const row = (
                  <div className={`flex items-center gap-3 py-2.5 ${past ? "opacity-55" : ""}`}>
                    <span className={`w-12 shrink-0 text-sm font-semibold tabular-nums ${live ? "text-accent" : ""}`}>{timeHM(new Date(i.start).toISOString())}</span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium">{i.title}</div>
                      <div className="truncate text-xs text-muted">{i.profName}</div>
                    </div>
                    {live && <span className="chip bg-brand-soft text-brand">agora</span>}
                    {i.status === "compareceu" && <span className="chip bg-ok-soft text-green-800">compareceu</span>}
                    {i.status === "faltou" && <span className="chip bg-bad-soft text-bad">faltou</span>}
                    {i.status === "agendado" && (i.confirmed ? <span className="chip bg-ok-soft text-green-800">confirmada</span> : <span className="chip bg-slate-100 text-slate-600">a confirmar</span>)}
                    {i.source === "google" && <span className="chip bg-slate-100 text-slate-600">Google</span>}
                  </div>
                );
                return <li key={i.id}>{i.leadId ? <Link href={`/clientes/${i.leadId}`} className="block rounded-md hover:bg-black/[0.02]">{row}</Link> : row}</li>;
              })}
            </ol>
          )}
        </div>

        <div className="card flex flex-col p-5 lg:col-span-2">
          <h2 className="mb-1 flex items-center gap-2 text-sm font-semibold"><Icon name="conversas" className="h-4 w-4 text-accent" />Pacientes esperando resposta</h2>
          <p className="mb-3 text-xs text-muted">Mandaram mensagem e ninguém respondeu ainda.</p>
          {health.pending.length === 0 ? (
            <p className="flex items-center gap-2 rounded-lg bg-ok-soft/60 px-3 py-3 text-sm text-green-900"><Icon name="ok" className="h-4 w-4" />Todo mundo foi respondido.</p>
          ) : (
            <>
              <ul className="-mx-2 mb-4 divide-y divide-line">
                {health.pending.slice(0, 6).map((p) => (
                  <li key={p.id}>
                    <Link href={`/conversas?lead=${p.id}`} className="flex items-start gap-3 rounded-md px-2 py-2.5 hover:bg-black/[0.02]">
                      <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-bad" />
                      <div className="min-w-0 flex-1">
                        <div className="flex justify-between gap-2">
                          <span className="truncate text-sm font-medium">{p.name}</span>
                          <span className="shrink-0 text-xs text-muted">há {relTime(p.since)}</span>
                        </div>
                        <p className="truncate text-xs text-muted">“{p.text}”</p>
                        {p.paused && <span className="chip mt-1 bg-warn-soft text-warn">com a equipe</span>}
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
              <div className="mt-auto"><AnswerPending count={health.pending.filter((p) => !p.paused).length} /></div>
            </>
          )}
        </div>
      </section>

      {(stale.length > 0 || hot.length > 0) && (
        <section className="card p-5">
          <h2 className="mb-1 text-sm font-semibold">Vale um contato da equipe</h2>
          <p className="mb-3 text-xs text-muted">Pacientes perto de agendar que pararam de responder, ou que estão com a equipe no comando.</p>
          <ul className="divide-y divide-line">
            {[...stale, ...hot].slice(0, 8).map((l) => (
              <li key={l.id}>
                <Link href={`/conversas?lead=${l.id}`} className="flex flex-wrap items-center gap-2 py-2.5 hover:bg-black/[0.02]">
                  <span className="w-44 truncate text-sm font-medium">{l.name ?? l.phone}</span>
                  <SpecialtyChip s={l.specialty} />
                  <StageChip stage={l.stage} />
                  {isPaused(l.ai_paused_until) && <span className="chip bg-warn-soft text-warn">com a equipe</span>}
                  {stale.includes(l) && <span className="chip bg-slate-100 text-slate-600">parou de responder</span>}
                  <span className="hidden min-w-0 flex-1 truncate text-sm text-muted sm:block">{l.intent}</span>
                  <span className="ml-auto text-xs text-muted">há {relTime(l.last_message_at)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="grid gap-3 sm:grid-cols-3">
        <Stat label="Comparecimento" value={showRate === null ? "—" : `${showRate}%`} hint={marked.length ? `${showed} de ${marked.length} consultas com baixa (30 dias)` : "sem baixas nos últimos 30 dias"} />
        <Stat label="Conversão real" value={`${realConv}%`} hint={`${attended} de ${leads.length} leads foram à consulta`} />
        <Stat label="Com a equipe" value={paused.length} hint="conversas com a IA pausada" href="/conversas" />
      </section>

      <section className="grid gap-4 lg:grid-cols-2">
        <div className="card p-5">
          <h2 className="mb-4 text-sm font-semibold">Leads por especialidade · 30 dias</h2>
          {specs.length === 0 ? <p className="text-sm text-muted">Nenhum lead nos últimos 30 dias.</p> : (
            <div className="space-y-4">
              {specs.map(([k, v]) => <Bar key={k} label={k} value={v.n} max={maxSpec} sub={`${v.n} leads · ${v.w} agendados`} />)}
            </div>
          )}
        </div>
        <div className="card p-5">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-sm font-semibold">Funil · 30 dias</h2>
            <Link href="/funil" className="inline-flex items-center gap-1 text-xs font-medium text-brand hover:underline">Abrir funil <Icon name="seta" className="h-3.5 w-3.5" /></Link>
          </div>
          <div className="space-y-4">
            {byStage.map((b) => <Bar key={b.s} label={STAGE_LABEL[b.s]} value={b.n} max={maxStage} />)}
          </div>
        </div>
      </section>
    </div>
  );
}
