import { ORIGIN_LABEL } from "@/lib/tracking-labels";

type L = { source?: string | null; ad_title?: string | null; ad_platform?: string | null; ad_id?: string | null };

/** Selo de origem do lead: anúncio (com o nome do anúncio), Instagram, orgânico… */
export function OriginChip({ lead, full = false }: { lead: L; full?: boolean }) {
  const s = lead.source;
  if (!s) return null;
  const ad = s === "meta_ads";
  const plat = lead.ad_platform === "instagram" ? "Instagram" : lead.ad_platform === "facebook" ? "Facebook" : "";
  const label = ad ? `Anúncio${plat ? ` ${plat}` : ""}` : ORIGIN_LABEL[s] ?? s;
  const detail = ad && full && (lead.ad_title || lead.ad_id) ? `: ${lead.ad_title ?? lead.ad_id}` : "";
  return (
    <span title={ad ? lead.ad_title ?? lead.ad_id ?? "Anúncio da Meta" : "Origem do contato"} className={`chip max-w-full truncate ${ad ? "bg-blue-100 text-blue-800" : s === "organico" ? "bg-slate-100 text-slate-600" : "bg-pink-100 text-pink-800"}`}>
      {label}{detail}
    </span>
  );
}
