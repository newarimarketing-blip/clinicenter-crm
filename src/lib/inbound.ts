import { admin } from "./supabase-admin";
import { upsertLead, logEvent, updateLead } from "./leads";
import { getMediaBase64 } from "./evolution";
import { describeImage, transcribe } from "./llm";
import { runAgent } from "./agent";
import { CLINIC } from "./clinic-config";
import { sleep } from "./time";
import { detectAttribution, saveAttribution, sendMetaEvent } from "./tracking";

/* eslint-disable @typescript-eslint/no-explicit-any */

const digits = (jid: string) => jid.split("@")[0].replace(/\D/g, "");

function resolvePhone(d: any): string | null {
  const key = d?.key ?? {};
  let jid: string = key.remoteJid ?? "";
  if (jid.endsWith("@lid")) jid = key.remoteJidAlt ?? d.senderPn ?? "";
  if (!jid.endsWith("@s.whatsapp.net")) return null; // ignora grupos, status e listas
  return digits(jid);
}

async function resolveContent(d: any): Promise<{ text: string; media: string | null }> {
  const m = d.message ?? {};
  const typed = m.conversation ?? m.extendedTextMessage?.text ?? "";
  if (m.audioMessage) {
    const b64 = m.base64 ?? d.message?.base64 ?? (await getMediaBase64(d.key.id));
    const heard = b64 ? await transcribe(b64) : null;
    return { text: heard ? `[áudio] ${heard}` : "[o paciente mandou um áudio que não pôde ser ouvido; peça com gentileza que escreva a mensagem]", media: "audio" };
  }
  if (m.imageMessage) {
    const b64 = m.base64 ?? (await getMediaBase64(d.key.id));
    const caption = m.imageMessage.caption ? ` — legenda: ${m.imageMessage.caption}` : "";
    const desc = b64 ? await describeImage(b64, m.imageMessage.mimetype).catch(() => "não analisada") : "não analisada";
    return { text: `[imagem: ${desc}]${caption}`, media: "image" };
  }
  return { text: typed, media: null };
}

/** Mensagem enviada pela equipe no celular da clínica: pausa a IA (ou devolve, se for a palavra-chave). */
async function handleOutgoing(d: any, phone: string) {
  const db = admin();
  const waId: string | undefined = d.key?.id;
  await sleep(2000); // dá tempo de o envio da própria IA gravar o wa_id
  if (waId) {
    const { data } = await db.from("messages").select("id").eq("wa_id", waId).maybeSingle();
    if (data) return; // foi a IA
  }
  const text: string = d.message?.conversation ?? d.message?.extendedTextMessage?.text ?? "";
  if (!text) return;
  const lead = await upsertLead(phone, null);
  await db.from("messages").insert({ lead_id: lead.id, role: "humano", content: text, wa_id: waId ?? null, processed: true });
  // a equipe respondeu pelo celular: o paciente deixa de estar "sem resposta"
  await db.from("messages").update({ processed: true }).eq("lead_id", lead.id).eq("role", "lead").eq("processed", false);
  if (text.trim().toLowerCase() === CLINIC.resumeKeyword) {
    await updateLead(lead, { ai_paused_until: null });
    await logEvent(lead.id, "ai_resumed");
  } else {
    await updateLead(lead, { ai_paused_until: new Date(Date.now() + CLINIC.humanPauseHours * 3600e3).toISOString() });
    await logEvent(lead.id, "human_takeover");
  }
}

export async function processWebhook(body: any) {
  const d = body?.data;
  const phone = resolvePhone(d);
  // diagnóstico sem dados pessoais: só o tipo de JID e flags (nunca número ou texto)
  console.log("webhook", { event: body?.event, instance: body?.instance, jid: (d?.key?.remoteJid ?? "").split("@")[1] ?? null, alt: !!d?.key?.remoteJidAlt, fromMe: !!d?.key?.fromMe, tipo: d?.messageType, temNumero: !!phone });
  if (!d || !phone) return;
  if (d.key.fromMe) return handleOutgoing(d, phone);

  const db = admin();
  const lead = await upsertLead(phone, d.pushName);
  const { text, media } = await resolveContent(d);
  if (!text.trim()) return console.log("webhook ignorado: sem texto", d.messageType);

  // rastreamento: origem do lead (anúncio/Instagram/orgânico) e evento "Lead" no Pixel da Meta (lead novo, uma vez)
  try {
    await saveAttribution(lead, detectAttribution(d, text));
    if (Date.now() - +new Date(lead.created_at) < 24 * 3600e3) await sendMetaEvent(lead.id, "Lead", { once: true });
  } catch (e) {
    console.error("rastreamento", e);
  }

  // idempotência: o Evolution pode reenviar o mesmo webhook
  const { data: inserted } = await db
    .from("messages")
    .upsert({ lead_id: lead.id, role: "lead", content: text, media_type: media, wa_id: d.key.id }, { onConflict: "wa_id", ignoreDuplicates: true })
    .select("id");
  const myId = inserted?.[0]?.id;
  if (!myId) return;

  // o paciente voltou a falar: zera o contador de retomadas (máx. 2 por silêncio)
  if ((lead.followup_count ?? 0) > 0) await db.from("leads").update({ followup_count: 0 }).eq("id", lead.id);

  if (lead.ai_paused_until && new Date(lead.ai_paused_until) > new Date()) return; // humano no comando

  // debounce: aguarda mensagens picotadas; só a ÚLTIMA execução responde
  await sleep(Number(process.env.DEBOUNCE_MS ?? 6000));
  const { data: latest } = await db.from("messages").select("id").eq("lead_id", lead.id).eq("role", "lead").order("created_at", { ascending: false }).limit(1);
  if (latest?.[0]?.id !== myId) return;

  // claim atômico: marca como processadas as mensagens pendentes; se outra execução já pegou, sai
  const { data: claimed } = await db.from("messages").update({ processed: true }).eq("lead_id", lead.id).eq("role", "lead").eq("processed", false).select("id");
  if (!claimed?.length) return;

  try {
    await runAgent(lead.id);
  } catch (e) {
    await db.from("messages").update({ processed: false }).in("id", claimed.map((c) => c.id));
    await logEvent(lead.id, "agent_error", { error: String(e) });
    const { sendAckOnFailure } = await import("./pending");
    await sendAckOnFailure(lead.id, phone);
    throw e;
  }
}
