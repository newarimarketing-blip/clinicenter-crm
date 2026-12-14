import Link from "next/link";
import { getLeads, getMessages } from "@/lib/data";
import { isDemo } from "@/lib/supabase-server";
import { Tabs } from "@/components/Tabs";
import { ScriptPanel } from "@/components/ScriptPanel";
import { Thread } from "@/components/Thread";
import { SpecialtyChip, StageChip } from "@/components/ui";
import { OriginChip } from "@/components/OriginChip";
import { initials, isPaused, phoneFmt, relTime } from "@/lib/format";
import { sendHumanMessage, setAiPaused } from "@/app/actions";
import { pendingLeads } from "@/lib/health";
import { Icon } from "@/components/Icon";

export const dynamic = "force-dynamic";

export default async function Conversas({ searchParams }: { searchParams: Promise<{ lead?: string; aba?: string; erro?: string; filtro?: string }> }) {
  const { lead: sel, aba, erro, filtro } = await searchParams;
  const tabs = [{ id: "conversas", label: "Conversas" }, { id: "script", label: "Script da IA" }];
  if (aba === "script") {
    return (
      <div className="space-y-5">
        <Tabs base="/conversas" current="script" tabs={tabs} />
        <ScriptPanel />
      </div>
    );
  }
  // com ?lead= já na URL, busca lista e mensagens ao mesmo tempo
  const [allLeads, early, pend] = await Promise.all([getLeads(), sel ? getMessages(sel) : Promise.resolve(null), pendingLeads().catch(() => [])]);
  const pendingIds = new Set(pend.map((p) => p.id));
  const withMsg = allLeads.filter((l) => l.last_message_at);
  // quem está sem resposta sobe para o topo
  const sorted = [...withMsg.filter((l) => pendingIds.has(l.id)), ...withMsg.filter((l) => !pendingIds.has(l.id))];
  const leads = filtro === "sem-resposta" ? sorted.filter((l) => pendingIds.has(l.id)) : filtro === "equipe" ? sorted.filter((l) => isPaused(l.ai_paused_until)) : sorted;
  const current = withMsg.find((l) => l.id === sel) ?? leads[0];
  const fq = filtro ? `&filtro=${filtro}` : "";
  const filters = [
    { id: undefined, label: "Todas", n: withMsg.length },
    { id: "sem-resposta", label: "Sem resposta", n: pendingIds.size },
    { id: "equipe", label: "Equipe", n: withMsg.filter((l) => isPaused(l.ai_paused_until)).length },
  ];
  const messages = !current ? [] : early && current.id === sel ? early : await getMessages(current.id);
  const paused = current ? isPaused(current.ai_paused_until) : false;

  return (
    <div className="space-y-3">
    <Tabs base="/conversas" current="conversas" tabs={tabs} />
    <div className="card flex h-[calc(100vh-7.5rem)] min-h-[480px] overflow-hidden">
      <aside className={`${sel ? "hidden md:flex" : "flex"} w-full shrink-0 flex-col border-r border-line md:w-80`}>
        <div className="flex gap-1 border-b border-line p-2">
          {filters.map((f) => (
            <Link key={f.label} href={f.id ? `/conversas?filtro=${f.id}` : "/conversas"} className={`chip whitespace-nowrap border ${filtro === f.id ? "border-brand bg-brand-soft text-brand" : "border-line bg-white text-muted hover:text-brand"}`}>
              {f.label} <span className={`tabular-nums ${f.id === "sem-resposta" && f.n ? "font-semibold text-bad" : ""}`}>{f.n}</span>
            </Link>
          ))}
        </div>
        <div className="flex-1 overflow-y-auto">
        {leads.length === 0 && <p className="p-4 text-sm text-muted">{filtro === "sem-resposta" ? "Ninguém esperando resposta." : "Nenhuma conversa neste filtro."}</p>}
        {leads.map((l) => (
          <Link key={l.id} href={`/conversas?lead=${l.id}${fq}`} className={`flex gap-3 border-b border-line px-3 py-3 ${l.id === current?.id ? "bg-brand-soft/60" : "hover:bg-black/[0.03]"}`}>
            <div className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brand text-xs font-semibold text-white">{initials(l.name)}{pendingIds.has(l.id) && <span className="absolute -right-0.5 -top-0.5 h-3 w-3 rounded-full border-2 border-white bg-bad" />}</div>
            <div className="min-w-0 flex-1">
              <div className="flex justify-between gap-2">
                <span className="truncate text-sm font-medium">{l.name ?? l.phone}</span>
                <span className="shrink-0 text-xs text-muted">{relTime(l.last_message_at)}</span>
              </div>
              <div className="mt-1 flex flex-wrap gap-1">
                <SpecialtyChip s={l.specialty} />
                {l.source === "meta_ads" && <OriginChip lead={l} />}
                {pendingIds.has(l.id) && <span className="chip bg-bad-soft text-bad">sem resposta</span>}
                {isPaused(l.ai_paused_until) && <span className="chip bg-warn-soft text-warn">com a equipe</span>}
              </div>
            </div>
          </Link>
        ))}
        </div>
      </aside>

      {current ? (
        <section className={`${sel ? "flex" : "hidden md:flex"} min-w-0 flex-1 flex-col bg-bg`}>
          <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line bg-white px-4 py-3">
            <div>
              <Link href={`/conversas${filtro ? `?filtro=${filtro}` : ""}`} className="mb-1 inline-flex items-center gap-1 text-xs font-medium text-brand md:hidden"><Icon name="voltar" className="h-3.5 w-3.5" />Conversas</Link>
              <div className="font-medium"><Link href={`/clientes/${current.id}`} className="underline-offset-2 hover:underline">{current.name ?? "Sem nome"}</Link> <span className="text-sm font-normal text-muted">{phoneFmt(current.phone)}</span></div>
              <div className="mt-1 flex flex-wrap items-center gap-1.5">
                <StageChip stage={current.stage} />
                <SpecialtyChip s={current.specialty} />
                <OriginChip lead={current} full />
                {current.insurance && <span className="chip bg-slate-100 text-slate-700">{current.insurance}</span>}
                {current.score != null && <span className="chip bg-slate-100 text-slate-700">score {current.score}</span>}
              </div>
            </div>
            <form action={setAiPaused.bind(null, current.id, !paused)}>
              <button className={`btn ${paused ? "btn-primary" : ""}`}>{paused ? "Devolver para a IA" : "Assumir conversa (pausar IA)"}</button>
            </form>
          </header>

          {erro === "envio" && (
            <div role="alert" className="flex items-center gap-2 border-b border-bad/20 bg-bad-soft px-4 py-2 text-sm text-bad">
              <Icon name="alerta" className="h-4 w-4 shrink-0" />
              A mensagem não saiu: o WhatsApp da clínica não está conectado. <Link href="/configuracoes?aba=whatsapp" className="font-semibold underline">Conectar agora</Link>
            </div>
          )}
          {pendingIds.has(current.id) && !paused && erro !== "envio" && (
            <div className="flex items-center gap-2 border-b border-warn/20 bg-warn-soft px-4 py-2 text-sm text-warn">
              <Icon name="relogio" className="h-4 w-4 shrink-0" />
              Este paciente está esperando resposta. Responda abaixo ou peça para a Marcelia responder no Painel.
            </div>
          )}
          <Thread leadId={current.id} initial={messages} live={!isDemo} />

          <form action={sendHumanMessage.bind(null, current.id, current.phone)} className="flex gap-2 border-t border-line bg-white p-3">
            <input name="text" required autoComplete="off" placeholder={paused ? "Responder como equipe…" : "Enviar mensagem (a IA será pausada)…"} className="flex-1 rounded-lg border border-line px-3 py-2 text-sm outline-none focus:border-brand" />
            <button className="btn btn-primary">Enviar</button>
          </form>
        </section>
      ) : (
        <p className="m-auto text-sm text-muted">Nenhuma conversa ainda.</p>
      )}
    </div>
    </div>
  );
}
