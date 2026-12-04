// Mensagens de pacientes que ficaram sem resposta: nova tentativa da IA e aviso de recebimento.
import { admin } from "./supabase-admin";
import { runAgent } from "./agent";
import { logEvent } from "./leads";
import { sendText } from "./evolution";
import { pendingLeads } from "./health";

/** Tenta de novo a Marcelia para cada paciente sem resposta (pula quem está com a equipe no comando). */
export async function retryPendingLeads(): Promise<{ ok: boolean; answered: number; failed: number; error?: string }> {
  const db = admin();
  const leads = (await pendingLeads()).filter((l) => !l.paused);
  let answered = 0;
  let failed = 0;
  let error: string | undefined;
  for (const l of leads) {
    const { data: claimed } = await db.from("messages").update({ processed: true }).eq("lead_id", l.id).eq("role", "lead").eq("processed", false).select("id");
    if (!claimed?.length) continue;
    try {
      await runAgent(l.id);
      answered++;
    } catch (e) {
      failed++;
      error = String(e instanceof Error ? e.message : e);
      await db.from("messages").update({ processed: false }).in("id", claimed.map((c) => c.id));
      await logEvent(l.id, "agent_error", { error: error, retry: true });
      if (/429|credit|quota|401|authentication/i.test(error)) break; // sem créditos/chave: não adianta insistir nos outros
    }
  }
  const nice = error && /429|credit|quota/i.test(error) ? "A IA continua sem créditos. Recarregue a conta da Anthropic (Claude) e tente de novo." : error?.slice(0, 160);
  return { ok: failed === 0, answered, failed, error: nice };
}

const ACK = "Olá! Recebemos sua mensagem. Em instantes alguém da equipe Clinicenter te responde por aqui.";

/** Quando a IA falha, o paciente recebe um aviso de recebimento (no máximo 1 a cada 6 h) para não ficar no vácuo. */
export async function sendAckOnFailure(leadId: string, phone: string) {
  const db = admin();
  const since = new Date(Date.now() - 6 * 3600e3).toISOString();
  const { data } = await db.from("lead_events").select("id").eq("lead_id", leadId).eq("type", "ack_sent").gte("created_at", since).limit(1);
  if (data?.length) return;
  try {
    const waId = await sendText(phone, ACK, 800);
    await db.from("messages").insert({ lead_id: leadId, role: "ia", content: ACK, wa_id: waId ?? null, processed: true });
    await logEvent(leadId, "ack_sent");
  } catch {
    /* WhatsApp também fora: nada a fazer além do aviso no painel */
  }
}
