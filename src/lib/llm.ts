// Camada de IA do sistema: Claude (Anthropic) para conversa, resumos, imagens e aprendizado.
// A transcrição de áudio continua opcional pela OpenAI (Anthropic não transcreve áudio):
// sem OPENAI_API_KEY, o áudio vira um aviso e a Marcelia pede para o paciente escrever.
import Anthropic from "@anthropic-ai/sdk";

let client: Anthropic | null = null;
export const anthropic = () => (client ??= new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY }));
export const llmConfigured = () => Boolean(process.env.ANTHROPIC_API_KEY);

// Modelos (podem ser trocados na Vercel sem novo deploy de código)
export const MODEL_AGENT = () => process.env.CLAUDE_AGENT_MODEL || "claude-sonnet-5-5";
export const MODEL_FAST = () => process.env.CLAUDE_FAST_MODEL || "claude-haiku-5-5";
export const MODEL_LEARN = () => process.env.CLAUDE_LEARN_MODEL || "claude-sonnet-5-5";

export type ChatTurn = { role: "user" | "assistant"; content: string };

/** Uma resposta de texto simples. */
export type Effort = "low" | "medium" | "high";

/** Os modelos atuais pensam antes de responder: o limite de tokens precisa cobrir o raciocínio + a resposta. */
export async function complete(opts: { system: string; messages: ChatTurn[]; model?: string; maxTokens?: number; effort?: Effort }): Promise<string> {
  const r = await anthropic().messages.create({
    model: opts.model ?? MODEL_FAST(),
    max_tokens: opts.maxTokens ?? 4000,
    output_config: { effort: opts.effort ?? "low" },
    system: opts.system,
    messages: opts.messages,
  });
  // resposta cortada no meio não serve (seria salva ou enviada pela metade)
  if (r.stop_reason === "max_tokens") throw new Error("resposta da IA cortada pelo limite de tokens");
  return r.content
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .trim();
}

/** Extrai o primeiro objeto JSON de um texto (o modelo às vezes envolve em ```json). */
export function parseJsonObject<T>(text: string): T {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("resposta sem JSON");
  return JSON.parse(text.slice(start, end + 1)) as T;
}

/** Descrição curta de uma imagem recebida no WhatsApp. */
export async function describeImage(base64: string, mime = "image/jpeg"): Promise<string> {
  const media = (["image/jpeg", "image/png", "image/gif", "image/webp"].includes(mime) ? mime : "image/jpeg") as "image/jpeg" | "image/png" | "image/gif" | "image/webp";
  const r = await anthropic().messages.create({
    model: MODEL_FAST(),
    max_tokens: 2000,
    output_config: { effort: "low" },
    messages: [
      {
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: media, data: base64 } },
          { type: "text", text: "Descreva em uma frase curta, em português, o que a imagem mostra. Se for exame, receita, encaminhamento ou comprovante, diga apenas o tipo de documento (não transcreva dados pessoais)." },
        ],
      },
    ],
  });
  const t = r.content.find((b): b is Anthropic.TextBlock => b.type === "text")?.text.trim();
  return t || "imagem";
}

/** Transcrição de áudio (opcional, via OpenAI). Devolve null quando não há chave ou falha. */
export async function transcribe(base64: string): Promise<string | null> {
  if (!process.env.OPENAI_API_KEY) return null;
  try {
    const { default: OpenAI } = await import("openai");
    const oa = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
    const file = new File([Buffer.from(base64, "base64")], "audio.ogg", { type: "audio/ogg" });
    const r = await oa.audio.transcriptions.create({ file, model: "gpt-4o-mini-transcribe", language: "pt" });
    return r.text.trim() || null;
  } catch {
    return null;
  }
}
