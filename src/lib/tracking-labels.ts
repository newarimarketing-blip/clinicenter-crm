// Rótulos de origem dos leads (podem ser usados em componentes de tela).
export type Origin = "meta_ads" | "instagram" | "facebook" | "google" | "site" | "indicacao" | "organico";

export const ORIGIN_LABEL: Record<string, string> = {
  meta_ads: "Anúncio Meta",
  instagram: "Instagram",
  facebook: "Facebook",
  google: "Google",
  site: "Site",
  indicacao: "Indicação",
  organico: "Direto / orgânico",
  "cadastro manual": "Cadastro manual (recepção)",
  sem_rastreio: "Não identificada (antes do rastreio)",
};

