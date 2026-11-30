import { whatsappAuth } from "@/lib/whatsapp-auth";
import { admin } from "@/lib/supabase-admin";
import { calendarClient } from "@/lib/agenda";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Limpeza das agendas do Google criadas por cadastros duplicados (guardadas em professionals_duplicados_backup).
 * GET: só lista o que seria apagado. POST: apaga. Só o gestor. Nunca apaga agenda em uso por um especialista atual.
 */
async function targets() {
  const db = admin();
  const [{ data: dup, error }, { data: inUse }] = await Promise.all([
    db.from("professionals_duplicados_backup").select("key,calendar_id").not("calendar_id", "is", null),
    db.from("professionals").select("calendar_id").not("calendar_id", "is", null),
  ]);
  if (error) throw new Error(error.message);
  const used = new Set((inUse ?? []).map((r) => r.calendar_id as string));
  const ids = [...new Set((dup ?? []).map((r) => r.calendar_id as string))];
  return { apagar: ids.filter((id) => !used.has(id)), protegidas: ids.filter((id) => used.has(id)) };
}

export async function GET() {
  const a = await whatsappAuth();
  if (!a.gestor) return Response.json({ error: "Somente o gestor." }, { status: 403 });
  const t = await targets();
  return Response.json({ apagar: t.apagar.length, protegidas: t.protegidas.length });
}

export async function POST() {
  const a = await whatsappAuth();
  if (!a.gestor) return Response.json({ error: "Somente o gestor." }, { status: 403 });
  const cal = calendarClient();
  if (!cal) return Response.json({ error: "Google Calendar não configurado." }, { status: 400 });
  const db = admin();
  const { apagar, protegidas } = await targets();
  let apagadas = 0;
  let jaNaoExistiam = 0;
  const falhas: string[] = [];
  for (const id of apagar) {
    try {
      await cal.calendars.delete({ calendarId: id });
      apagadas++;
    } catch (e) {
      const code = (e as { code?: number }).code;
      if (code === 404 || code === 410) jaNaoExistiam++;
      else { falhas.push(String(e instanceof Error ? e.message : e).slice(0, 120)); continue; }
    }
    await db.from("professionals_duplicados_backup").update({ calendar_id: null }).eq("calendar_id", id);
  }
  return Response.json({ apagadas, jaNaoExistiam, protegidas: protegidas.length, falhas });
}
