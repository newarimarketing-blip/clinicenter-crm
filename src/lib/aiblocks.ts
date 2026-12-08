// Bloqueios da agenda para a IA: dias, turnos ou horários em que a Marcelia não oferece nem marca
// consultas de um profissional. A equipe continua agendando manualmente nesses horários.
import { admin } from "./supabase-admin";

export type BlockPeriod = "dia" | "manha" | "tarde" | "noite" | "horario";
export type AiBlock = {
  id: string;
  created_at: string;
  professional_key: string;
  starts_on: string;
  ends_on: string;
  period: BlockPeriod;
  time_from: string | null;
  time_to: string | null;
  reason: string | null;
  created_by: string | null;
};

export const PERIOD_LABEL: Record<BlockPeriod, string> = { dia: "dia inteiro", manha: "manhã", tarde: "tarde", noite: "noite", horario: "horário" };

const localToday = () => new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);

/** Bloqueios vigentes (de hoje em diante). Sem a tabela (migração 012), não bloqueia nada. */
export async function listAiBlocks(professionalKey?: string): Promise<{ rows: AiBlock[]; missingTable: boolean }> {
  let q = admin().from("ai_blocks").select("*").gte("ends_on", localToday()).order("starts_on");
  if (professionalKey) q = q.eq("professional_key", professionalKey);
  const { data, error } = await q;
  return { rows: (data ?? []) as AiBlock[], missingTable: !!error };
}

/**
 * O horário (início em "YYYY-MM-DDTHH:MM", relógio de Fortaleza) cai em algum bloqueio?
 * Turnos seguem a mesma regra da agenda: manhã até 11:59, tarde 12:00–17:59, noite a partir das 18:00.
 */
export function isBlocked(blocks: AiBlock[], ymd: string, hm: string, endHm: string): boolean {
  const h = Number(hm.slice(0, 2));
  return blocks.some((b) => {
    if (ymd < b.starts_on || ymd > b.ends_on) return false;
    switch (b.period) {
      case "dia": return true;
      case "manha": return h < 12;
      case "tarde": return h >= 12 && h < 18;
      case "noite": return h >= 18;
      case "horario": return !!b.time_from && !!b.time_to && hm < b.time_to && endHm > b.time_from;
    }
  });
}

/** Texto curto do bloqueio, ex.: "10/12 a 12/12 · manhã" ou "15/12 · 14:00–16:00". */
export function describeBlock(b: AiBlock): string {
  const br = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
  const days = b.starts_on === b.ends_on ? br(b.starts_on) : `${br(b.starts_on)} a ${br(b.ends_on)}`;
  const when = b.period === "horario" ? `${b.time_from}–${b.time_to}` : PERIOD_LABEL[b.period];
  return `${days} · ${when}`;
}
