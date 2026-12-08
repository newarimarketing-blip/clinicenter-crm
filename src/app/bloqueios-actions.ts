"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { isDemo, supabaseServer } from "@/lib/supabase-server";
import { admin } from "@/lib/supabase-admin";
import { getClinicSettings } from "@/lib/clinic-settings";

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const HM = /^\d{2}:\d{2}$/;
const PERIODS = ["dia", "manha", "tarde", "noite", "horario"] as const;

function back(ret: string, q: string): never {
  const base = ret.startsWith("/agenda") ? ret : "/agenda";
  redirect(`${base}${base.includes("?") ? "&" : "?"}${q}#bloqueios`);
}

async function user() {
  if (isDemo) return null;
  const db = await supabaseServer();
  const { data } = await db.auth.getUser();
  return data.user ?? null;
}

/** Trava a agenda de um profissional para a Marcelia (dia, turno ou horário). A equipe segue agendando à mão. */
export async function criarBloqueio(formData: FormData) {
  const ret = String(formData.get("ret") ?? "/agenda");
  const err = (m: string) => back(ret, "erro=" + encodeURIComponent(m));
  const u = await user();
  if (!u) return err(isDemo ? "Modo demonstração: nada é salvo." : "Sessão expirada. Entre de novo.");
  const key = String(formData.get("professional") ?? "");
  const from = String(formData.get("from") ?? "");
  const to = String(formData.get("to") ?? "") || from;
  const period = String(formData.get("period") ?? "dia") as (typeof PERIODS)[number];
  const tf = String(formData.get("time_from") ?? "");
  const tt = String(formData.get("time_to") ?? "");
  const reason = String(formData.get("reason") ?? "").trim().slice(0, 120) || null;
  const today = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);

  if (!(await getClinicSettings()).professionalsAll.some((p) => p.key === key)) return err("Escolha o profissional.");
  if (!YMD.test(from) || !YMD.test(to)) return err("Informe o dia do bloqueio.");
  if (to < from) return err("O último dia não pode ser antes do primeiro.");
  if (to < today) return err("Esse período já passou.");
  if ((+new Date(to) - +new Date(from)) / 86400e3 > 180) return err("Bloqueie no máximo 180 dias de uma vez.");
  if (!PERIODS.includes(period)) return err("Escolha o turno.");
  if (period === "horario" && (!HM.test(tf) || !HM.test(tt) || tt <= tf)) return err("Informe o horário de início e de fim (ex.: 14:00 às 16:00).");

  const { error } = await admin().from("ai_blocks").insert({
    professional_key: key,
    starts_on: from,
    ends_on: to,
    period,
    time_from: period === "horario" ? tf : null,
    time_to: period === "horario" ? tt : null,
    reason,
    created_by: u.email ?? u.id,
  });
  if (error) return err(/ai_blocks|relation|schema cache/i.test(error.message) ? "A tabela de bloqueios ainda não existe: rode a migração 012 no Supabase." : error.message);
  revalidatePath("/agenda");
  return back(ret, "ok=bloqueio");
}

/** Libera de novo para a IA. */
export async function removerBloqueio(formData: FormData) {
  const ret = String(formData.get("ret") ?? "/agenda");
  const u = await user();
  if (!u) return back(ret, "erro=" + encodeURIComponent("Sessão expirada. Entre de novo."));
  const id = String(formData.get("id") ?? "");
  if (id) await admin().from("ai_blocks").delete().eq("id", id);
  revalidatePath("/agenda");
  return back(ret, "ok=liberado");
}
