"use server";
// Configuração do Pixel da Meta (API de Conversões). Só o gestor altera; o token nunca volta para a tela.
import { revalidatePath } from "next/cache";
import { backTo } from "@/lib/aba";
import { isDemo, supabaseServer } from "@/lib/supabase-server";
import { admin } from "@/lib/supabase-admin";
import { currentMe } from "@/lib/roles";
import { sendMetaEvent } from "@/lib/tracking";

const back = (q: string): Promise<never> => backTo("/configuracoes", q);

async function gestor() {
  if (isDemo) return back("erro=" + encodeURIComponent("Modo demonstração: nada é salvo."));
  const db = await supabaseServer();
  const { data } = await db.auth.getUser();
  if (!data.user) return back("erro=" + encodeURIComponent("Sessão expirada. Entre de novo."));
  if ((await currentMe()).role !== "gestor") return back("erro=" + encodeURIComponent("Somente o gestor pode alterar o rastreamento."));
  return data.user;
}

export async function saveMetaPixel(formData: FormData) {
  const user = await gestor();
  const pixelId = String(formData.get("pixelId") ?? "").replace(/\D/g, "");
  const tokenIn = String(formData.get("token") ?? "").trim();
  const testCode = String(formData.get("testCode") ?? "").trim().slice(0, 40);
  const enabled = formData.get("enabled") === "on";
  if (pixelId.length < 10) return back("erro=" + encodeURIComponent("Informe o ID do Pixel (só números, ex.: 1234567890123456)."));
  const db = admin();
  const { data: cur, error: readErr } = await db.from("integrations").select("value").eq("key", "meta_pixel").maybeSingle();
  if (readErr) return back("erro=" + encodeURIComponent("A tabela de integrações ainda não existe no Supabase (migração 015)."));
  const token = tokenIn || (cur?.value as { token?: string } | null)?.token || "";
  if (token.length < 20) return back("erro=" + encodeURIComponent("Cole o token de acesso da API de Conversões (gerado no Gerenciador de Eventos)."));
  const { error } = await db.from("integrations").upsert({ key: "meta_pixel", value: { pixelId, token, testCode: testCode || null, enabled }, updated_at: new Date().toISOString(), updated_by: user.id });
  if (error) return back("erro=" + encodeURIComponent(error.message));
  revalidatePath("/configuracoes");
  return back("ok=pixel-salvo");
}

/** Manda um evento "Lead" de teste com o contato mais recente (aparece em Eventos de teste quando há código de teste). */
export async function testMetaPixel() {
  await gestor();
  const { data } = await admin().from("leads").select("id").order("created_at", { ascending: false }).limit(1);
  const id = data?.[0]?.id;
  if (!id) return back("erro=" + encodeURIComponent("Ainda não há nenhum contato para usar no teste."));
  const r = await sendMetaEvent(id, "Lead", { eventId: `teste-${Date.now()}`, test: true });
  revalidatePath("/configuracoes");
  return r.ok
    ? back("ok=pixel-teste")
    : back("erro=" + encodeURIComponent(`A Meta recusou o evento: ${r.error ?? "erro desconhecido"}`));
}
