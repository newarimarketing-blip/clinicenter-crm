// Saúde do sistema: o que impede a Marcelia de atender agora, dito em linguagem de recepção.
// Cada verificação tem tempo-limite e nunca derruba a página.
import { admin } from "./supabase-admin";
import { isDemo } from "./supabase-server";
import { evolutionConfigured, getInstanceInfo } from "./evolution";
import { calendarId, googleEventsChecked } from "./agenda";
import { getClinicSettings } from "./clinic-settings";

export type Issue = { level: "critico" | "atencao"; title: string; detail: string; href?: string; cta?: string };
export type PendingLead = { id: string; name: string; phone: string; text: string; since: string; paused: boolean };

const withTimeout = <T,>(p: Promise<T>, ms: number, fallback: T) =>
  Promise.race([p, new Promise<T>((r) => setTimeout(() => r(fallback), ms))]);

/** Pacientes cuja última mensagem ainda não foi respondida (IA falhou ou está pausada). */
export async function pendingLeads(): Promise<PendingLead[]> {
  if (isDemo) return [];
  const db = admin();
  const cutoff = new Date(Date.now() - 2 * 60e3).toISOString(); // dá 2 min para a IA responder
  const { data } = await db
    .from("messages")
    .select("lead_id, content, created_at, leads(id,name,patient_name,phone,ai_paused_until)")
    .eq("role", "lead")
    .eq("processed", false)
    .lt("created_at", cutoff)
    .gt("created_at", new Date(Date.now() - 14 * 86400e3).toISOString())
    .order("created_at", { ascending: false })
    .limit(200);
  const seen = new Map<string, PendingLead>();
  for (const m of (data ?? []) as unknown as { lead_id: string; content: string; created_at: string; leads: { id: string; name: string | null; patient_name: string | null; phone: string; ai_paused_until: string | null } | null }[]) {
    if (seen.has(m.lead_id) || !m.leads) continue;
    seen.set(m.lead_id, {
      id: m.lead_id,
      name: m.leads.name ?? m.leads.patient_name ?? m.leads.phone,
      phone: m.leads.phone,
      text: m.content,
      since: m.created_at,
      paused: !!m.leads.ai_paused_until && new Date(m.leads.ai_paused_until) > new Date(),
    });
  }
  return [...seen.values()];
}

export async function pendingCount(): Promise<number> {
  try {
    return (await withTimeout(pendingLeads(), 2500, [])).length;
  } catch {
    return 0;
  }
}

function explainAgentError(e: string): Issue {
  if (/429|credit|quota|billing|rate.?limit|overloaded/i.test(e))
    return {
      level: "critico",
      title: "A Marcelia está sem créditos de IA",
      detail: "A conta da Anthropic (Claude) ficou sem saldo ou atingiu o limite, então nenhuma mensagem está sendo respondida automaticamente. Adicione créditos em console.anthropic.com → Billing. Enquanto isso, responda os pacientes pela tela Conversas.",
    };
  if (/401|invalid.{0,10}api.?key|incorrect api key|authentication/i.test(e))
    return { level: "critico", title: "Chave da IA inválida", detail: "A chave ANTHROPIC_API_KEY configurada na Vercel foi recusada. A Marcelia não consegue responder até ela ser trocada." };
  if (/Evolution|sendText/i.test(e))
    return { level: "critico", title: "A Marcelia não conseguiu enviar a resposta", detail: "O WhatsApp recusou o envio. Confira a conexão em Configurações → WhatsApp.", href: "/configuracoes?aba=whatsapp", cta: "Ver WhatsApp" };
  return { level: "atencao", title: "A Marcelia teve um erro ao responder", detail: e.slice(0, 180) };
}

export type Health = { issues: Issue[]; pending: PendingLead[]; whatsapp: "conectado" | "desconectado" | "conectando" | "indisponivel" | "nao_configurado"; whatsappNumber?: string };

export async function systemHealth(): Promise<Health> {
  if (isDemo) return { issues: [], pending: [], whatsapp: "conectado" };
  const issues: Issue[] = [];
  const db = admin();

  const waP = (async (): Promise<Pick<Health, "whatsapp" | "whatsappNumber">> => {
    if (!evolutionConfigured()) return { whatsapp: "nao_configurado" };
    try {
      const info = await getInstanceInfo();
      return { whatsapp: info.state === "open" ? "conectado" : info.state === "connecting" ? "conectando" : "desconectado", whatsappNumber: info.number };
    } catch {
      return { whatsapp: "indisponivel" };
    }
  })();

  // último erro da IA depois da última resposta bem-sucedida
  const agentP = (async () => {
    const [{ data: err }, { data: ok }] = await Promise.all([
      db.from("lead_events").select("created_at,data").eq("type", "agent_error").order("created_at", { ascending: false }).limit(1),
      db.from("messages").select("created_at").eq("role", "ia").order("created_at", { ascending: false }).limit(1),
    ]);
    const e = err?.[0] as { created_at: string; data: { error?: string } } | undefined;
    if (!e) return null;
    const lastOk = ok?.[0]?.created_at as string | undefined;
    if (lastOk && +new Date(lastOk) > +new Date(e.created_at)) return null;
    if (Date.now() - +new Date(e.created_at) > 7 * 86400e3) return null;
    return explainAgentError(String(e.data?.error ?? ""));
  })().catch(() => null);

  const calP = (async () => {
    const cfg = await getClinicSettings();
    const now = new Date();
    const res = await Promise.all(
      cfg.professionals.filter((p) => calendarId(p)).map(async (p) => ({ p, r: await withTimeout(googleEventsChecked(p, now, new Date(+now + 86400e3)), 5000, { events: [], error: undefined }) })),
    );
    return res.filter((x) => x.r.error).map((x) => x.p.name);
  })().catch(() => [] as string[]);

  const [wa, agent, calFail, pending] = await Promise.all([
    withTimeout(waP, 5000, { whatsapp: "indisponivel" as const }),
    withTimeout(agentP, 4000, null),
    withTimeout(calP, 6000, [] as string[]),
    withTimeout(pendingLeads(), 4000, [] as PendingLead[]),
  ]);

  if (wa.whatsapp === "desconectado" || wa.whatsapp === "conectando")
    issues.push({
      level: "critico",
      title: "WhatsApp da clínica desconectado",
      detail: "Sem conexão, a Marcelia não recebe nem envia mensagens, e lembretes e avisos de falta não saem. Escaneie o QR Code com o celular da clínica.",
      href: "/configuracoes?aba=whatsapp",
      cta: "Conectar WhatsApp",
    });
  if (wa.whatsapp === "indisponivel")
    issues.push({ level: "atencao", title: "Não foi possível consultar o WhatsApp", detail: "O servidor da Evolution não respondeu agora. Se persistir, verifique o servidor.", href: "/configuracoes?aba=whatsapp", cta: "Ver WhatsApp" });
  if (wa.whatsapp === "nao_configurado")
    issues.push({ level: "critico", title: "WhatsApp não configurado", detail: "Faltam EVOLUTION_BASE_URL e EVOLUTION_API_KEY na Vercel." });
  if (agent) issues.push(agent);
  if (!process.env.ANTHROPIC_API_KEY) issues.push({ level: "critico", title: "IA sem chave configurada", detail: "Falta ANTHROPIC_API_KEY na Vercel (chave da Anthropic/Claude). Sem ela a Marcelia não responde." });
  if (calFail.length)
    issues.push({
      level: "atencao",
      title: `Agenda Google indisponível: ${calFail.join(", ")}`,
      detail: "A Marcelia pode oferecer horários sem enxergar o que foi marcado direto no Google. Confira se a agenda continua compartilhada com a conta de serviço.",
    });

  issues.sort((a, b) => (a.level === b.level ? 0 : a.level === "critico" ? -1 : 1));
  return { issues, pending, ...wa };
}
