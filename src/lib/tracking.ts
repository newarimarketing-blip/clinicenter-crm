// Rastreamento: de onde veio cada lead (anúncio da Meta, link da bio do Instagram, orgânico)
// e envio dos eventos do funil (Lead → Agendou → Compareceu) para o Pixel da Meta pela API de Conversões.
// O WhatsApp da clínica roda pela Evolution (não é a API oficial), então os eventos vão para o Pixel
// como "chat" com o telefone criptografado (SHA-256): a Meta casa com a pessoa que viu/clicou no anúncio.
import { createHash } from "node:crypto";
import { admin } from "./supabase-admin";
import type { Lead } from "./types";

/* eslint-disable @typescript-eslint/no-explicit-any */

import { ORIGIN_LABEL, type Origin } from "./tracking-labels";
export { ORIGIN_LABEL };

export type Attribution = { source: Origin; ad_id?: string | null; ad_title?: string | null; ad_source_url?: string | null; ad_platform?: string | null; ctwa_clid?: string | null };

function findKey(obj: any, key: string, depth = 0): any {
  if (!obj || typeof obj !== "object" || depth > 6) return undefined;
  if (key in obj && obj[key]) return obj[key];
  for (const v of Object.values(obj)) {
    const r = findKey(v, key, depth + 1);
    if (r) return r;
  }
  return undefined;
}

/** Lê a origem da 1ª mensagem: anúncio "clique para o WhatsApp" (dados do anúncio vêm junto) ou texto pronto do link. */
export function detectAttribution(d: any, text: string): Attribution {
  const ad = findKey(d, "externalAdReply");
  const entry = String(findKey(d, "entryPointConversionSource") ?? findKey(d, "conversionSource") ?? "").toLowerCase();
  const app = String(findKey(d, "entryPointConversionApp") ?? ad?.sourceApp ?? "").toLowerCase();
  if (ad || /ctwa|fb_ads|(^|_)ads?($|_)/.test(entry)) {
    const url: string | null = ad?.sourceUrl ?? null;
    const platform = /instagram/.test(app + (url ?? "")) ? "instagram" : /facebook|fb\./.test(app + (url ?? "")) ? "facebook" : app || null;
    return {
      source: "meta_ads",
      ad_id: ad?.sourceId ? String(ad.sourceId) : null,
      ad_title: (ad?.title || ad?.body || null)?.toString().slice(0, 140) ?? null,
      ad_source_url: url,
      ad_platform: platform,
      ctwa_clid: ad?.ctwaClid ?? findKey(d, "ctwaClid") ?? null,
    };
  }
  const t = text.toLowerCase();
  if (/vim pelo instagram|vi no instagram|pelo insta\b|do instagram/.test(t)) return { source: "instagram" };
  if (/vim pelo facebook|vi no facebook/.test(t)) return { source: "facebook" };
  if (/google|pesquisei/.test(t) && /vi|achei|encontrei|pelo/.test(t)) return { source: "google" };
  if (/pelo site|no site/.test(t)) return { source: "site" };
  if (/indica[çc][aã]o|me indicou|indicaram/.test(t)) return { source: "indicacao" };
  return { source: "organico" };
}

/** Grava a origem só no primeiro contato (não sobrescreve). Um anúncio clicado depois atualiza a origem. */
export async function saveAttribution(lead: Lead, a: Attribution): Promise<void> {
  const l = lead as Lead & { first_touch_at?: string | null };
  const isAd = a.source === "meta_ads";
  if ((l.first_touch_at || lead.source) && !isAd) return; // já tem origem (inclusive "cadastro manual"): só um anúncio substitui
  if (l.first_touch_at && isAd && (lead as any).ad_id && (lead as any).ad_id === a.ad_id) return;
  const patch: Record<string, unknown> = { source: a.source, ...(l.first_touch_at ? {} : { first_touch_at: new Date().toISOString() }) };
  if (isAd) Object.assign(patch, { ad_id: a.ad_id ?? null, ad_title: a.ad_title ?? null, ad_source_url: a.ad_source_url ?? null, ad_platform: a.ad_platform ?? null, ctwa_clid: a.ctwa_clid ?? null });
  const { error } = await admin().from("leads").update(patch).eq("id", lead.id);
  if (error && /ad_id|first_touch|schema cache/.test(error.message)) await admin().from("leads").update({ source: a.source }).eq("id", lead.id); // migração 015 pendente
  if (isAd) await admin().from("lead_events").insert({ lead_id: lead.id, type: "ad_click", data: { ad_id: a.ad_id ?? null, ad_title: a.ad_title ?? null, platform: a.ad_platform ?? null } });
}

/* ---------------- Pixel da Meta (API de Conversões) ---------------- */

export type MetaConfig = { pixelId: string; token: string; testCode?: string; enabled: boolean };

export async function getMetaConfig(): Promise<MetaConfig | null> {
  const { data } = await admin().from("integrations").select("value").eq("key", "meta_pixel").maybeSingle();
  const v = (data?.value ?? {}) as Partial<MetaConfig>;
  const pixelId = (v.pixelId || process.env.META_PIXEL_ID || "").trim();
  const token = (v.token || process.env.META_CAPI_TOKEN || "").trim();
  if (!pixelId || !token) return null;
  return { pixelId, token, testCode: v.testCode?.trim() || undefined, enabled: v.enabled !== false };
}

const sha = (s: string) => createHash("sha256").update(s.trim().toLowerCase()).digest("hex");
const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z]/g, "");

export type FunnelEvent = "Lead" | "Schedule" | "Comparecimento";

/** Envia um evento do funil para o Pixel. Nunca derruba o fluxo: erros ficam registrados no histórico do lead. */
export async function sendMetaEvent(leadId: string, event: FunnelEvent, opts: { eventId?: string; once?: boolean; custom?: Record<string, unknown>; test?: boolean } = {}): Promise<{ ok: boolean; error?: string }> {
  try {
    const cfg = await getMetaConfig();
    if (!cfg || !cfg.enabled) return { ok: false, error: "Pixel não configurado" };
    const db = admin();
    if (opts.once) {
      const { data: prev } = await db.from("lead_events").select("id").eq("lead_id", leadId).eq("type", "meta_event").contains("data", { event, ok: true }).limit(1);
      if (prev?.length) return { ok: true };
    }
    const { data: lead } = await db.from("leads").select("*").eq("id", leadId).maybeSingle();
    if (!lead) return { ok: false, error: "lead não encontrado" };
    const phone = String(lead.phone).replace(/\D/g, "");
    const [fn, ...rest] = String(lead.responsible_name || lead.name || "").trim().split(/\s+/);
    const ln = rest.at(-1);
    const user_data: Record<string, unknown> = {
      ph: [sha(phone)],
      external_id: [sha(lead.id)],
      country: [sha("br")],
      st: [sha("ce")],
      ct: [sha("barbalha")],
      ...(fn && norm(fn).length > 1 ? { fn: [sha(norm(fn))] } : {}),
      ...(ln && norm(ln).length > 1 ? { ln: [sha(norm(ln))] } : {}),
    };
    const body: Record<string, unknown> = {
      data: [
        {
          event_name: event,
          event_time: Math.floor(Date.now() / 1000),
          event_id: opts.eventId ?? `${event}-${leadId}`,
          action_source: "chat",
          user_data,
          custom_data: {
            origem: lead.source ?? "organico",
            ...(lead.ad_id ? { ad_id: lead.ad_id } : {}),
            ...(lead.specialty ? { content_category: lead.specialty } : {}),
            ...(opts.custom ?? {}),
          },
        },
      ],
      ...(cfg.testCode ? { test_event_code: cfg.testCode } : {}),
    };
    const res = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(cfg.pixelId)}/events?access_token=${encodeURIComponent(cfg.token)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    const json: any = await res.json().catch(() => ({}));
    const ok = res.ok && !json?.error;
    const error = ok ? undefined : String(json?.error?.error_user_msg || json?.error?.message || `HTTP ${res.status}`).slice(0, 240);
    await db.from("lead_events").insert({ lead_id: leadId, type: "meta_event", data: { event, ok, ...(error ? { error } : {}), ...(opts.test ? { test: true } : {}) } });
    return { ok, error };
  } catch (e) {
    const error = String(e).slice(0, 240);
    await admin().from("lead_events").insert({ lead_id: leadId, type: "meta_event", data: { event, ok: false, error } }).then(() => {}, () => {});
    return { ok: false, error };
  }
}

/* ---------------- Relatório por origem ---------------- */

export type OriginRow = { key: string; label: string; detail?: string; leads: number; agendaram: number; compareceram: number };

export async function originReport(days = 30): Promise<{ rows: OriginRow[]; ads: OriginRow[]; total: number; missing: boolean }> {
  const db = admin();
  const since = new Date(Date.now() - days * 86400e3).toISOString();
  const { data: leads, error } = await db.from("leads").select("id,source,ad_id,ad_title,ad_platform,created_at").gte("created_at", since).limit(5000);
  if (error) {
    const { data: basic } = await db.from("leads").select("id,source,created_at").gte("created_at", since).limit(5000);
    return { ...(await build(basic ?? [])), missing: true };
  }
  return { ...(await build(leads ?? [])), missing: false };

  async function build(list: any[]) {
    const ids = list.map((l) => l.id);
    const booked = new Set<string>();
    const came = new Set<string>();
    for (let i = 0; i < ids.length; i += 300) {
      const { data: ap } = await db.from("appointments").select("lead_id,status").in("lead_id", ids.slice(i, i + 300));
      for (const a of ap ?? []) {
        if (a.status !== "cancelado") booked.add(a.lead_id);
        if (a.status === "compareceu") came.add(a.lead_id);
      }
    }
    const by = new Map<string, OriginRow>();
    const ads = new Map<string, OriginRow>();
    for (const l of list) {
      const key = l.source || "sem_rastreio";
      const r = by.get(key) ?? { key, label: ORIGIN_LABEL[key] ?? key, leads: 0, agendaram: 0, compareceram: 0 };
      r.leads++;
      if (booked.has(l.id)) r.agendaram++;
      if (came.has(l.id)) r.compareceram++;
      by.set(key, r);
      if (key === "meta_ads") {
        const ak = l.ad_id || l.ad_title || "sem-id";
        const a = ads.get(ak) ?? { key: ak, label: l.ad_title || (l.ad_id ? `Anúncio ${l.ad_id}` : "Anúncio sem identificação"), detail: l.ad_platform ?? undefined, leads: 0, agendaram: 0, compareceram: 0 };
        a.leads++;
        if (booked.has(l.id)) a.agendaram++;
        if (came.has(l.id)) a.compareceram++;
        ads.set(ak, a);
      }
    }
    const sort = (a: OriginRow, b: OriginRow) => b.leads - a.leads;
    return { rows: [...by.values()].sort(sort), ads: [...ads.values()].sort(sort), total: list.length };
  }
}

/** Situação do Pixel para a tela de Configurações (sem expor o token). */
export async function metaStatus() {
  const db = admin();
  const { data, error } = await db.from("integrations").select("value,updated_at").eq("key", "meta_pixel").maybeSingle();
  const v = (data?.value ?? {}) as Partial<MetaConfig>;
  const envOnly = !v.pixelId && !!process.env.META_PIXEL_ID;
  const { data: ev } = await db.from("lead_events").select("created_at,data,leads(name,patient_name,phone)").eq("type", "meta_event").order("created_at", { ascending: false }).limit(10);
  const since = new Date(Date.now() - 30 * 86400e3).toISOString();
  const { count: sent } = await db.from("lead_events").select("id", { count: "exact", head: true }).eq("type", "meta_event").contains("data", { ok: true }).gte("created_at", since);
  const { count: failed } = await db.from("lead_events").select("id", { count: "exact", head: true }).eq("type", "meta_event").contains("data", { ok: false }).gte("created_at", since);
  return {
    missingTable: !!error,
    pixelId: v.pixelId || (envOnly ? process.env.META_PIXEL_ID! : ""),
    tokenTail: (v.token || process.env.META_CAPI_TOKEN || "").slice(-4),
    testCode: v.testCode ?? "",
    enabled: v.enabled !== false,
    updatedAt: data?.updated_at as string | undefined,
    sent30: sent ?? 0,
    failed30: failed ?? 0,
    recent: (ev ?? []).map((e: any) => ({ at: e.created_at as string, event: e.data?.event as string, ok: !!e.data?.ok, error: e.data?.error as string | undefined, test: !!e.data?.test, who: e.leads?.name ?? e.leads?.patient_name ?? e.leads?.phone ?? "—" })),
  };
}
