// Consultas fixas: tipos de recorrência usados no "Agendar consulta" (equipe).
export type Recorrencia = "semanal" | "quinzenal" | "3semanas" | "4semanas" | "mensal";

export const RECORRENCIAS: { value: Recorrencia; label: string; plural: string }[] = [
  { value: "semanal", label: "Semanal (toda semana)", plural: "semanais" },
  { value: "quinzenal", label: "Quinzenal (a cada 2 semanas)", plural: "quinzenais" },
  { value: "3semanas", label: "A cada 3 semanas", plural: "a cada 3 semanas" },
  { value: "4semanas", label: "Mensal, mesmo dia da semana (a cada 4 semanas)", plural: "mensais" },
  { value: "mensal", label: "Mensal, mesma data do mês", plural: "mensais" },
];

export const isRecorrencia = (v: unknown): v is Recorrencia => RECORRENCIAS.some((r) => r.value === v);

/** Data (AAAA-MM-DD) da k-ésima consulta da série, contando a primeira como k = 0. */
export function dataDaSerie(inicio: string, k: number, tipo: Recorrencia): string {
  const [y, m, d] = inicio.split("-").map(Number);
  if (tipo === "mensal") {
    const alvo = new Date(Date.UTC(y, m - 1 + k, 1));
    const ultimo = new Date(Date.UTC(alvo.getUTCFullYear(), alvo.getUTCMonth() + 1, 0)).getUTCDate();
    alvo.setUTCDate(Math.min(d, ultimo)); // dia 31 em mês de 30 dias vira o último dia
    return alvo.toISOString().slice(0, 10);
  }
  const passo = { semanal: 7, quinzenal: 14, "3semanas": 21, "4semanas": 28 }[tipo];
  return new Date(Date.UTC(y, m - 1, d) + k * passo * 86400e3).toISOString().slice(0, 10);
}
