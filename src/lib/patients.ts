// Pacientes de um contato: o mesmo WhatsApp pode ter vários pacientes (ex.: mãe com dois filhos).
import { admin } from "./supabase-admin";

export type Patient = { id: string; lead_id: string; name: string; birth_date: string | null; notes: string | null; created_at: string };

const clean = (n: string) => n.replace(/\s+/g, " ").trim().slice(0, 80);

export async function listPatients(leadId: string): Promise<Patient[]> {
  const { data, error } = await admin().from("patients").select("*").eq("lead_id", leadId).order("created_at");
  return error ? [] : ((data ?? []) as Patient[]);
}

/** Pacientes de vários contatos de uma vez (lista de clientes). */
export async function patientsByLead(): Promise<Map<string, string[]>> {
  const { data, error } = await admin().from("patients").select("lead_id,name").order("created_at").limit(5000);
  const m = new Map<string, string[]>();
  if (error) return m;
  for (const r of data ?? []) m.set(r.lead_id as string, [...(m.get(r.lead_id as string) ?? []), r.name as string]);
  return m;
}

/** Pediatria: a paciente é a criança e o cadastro exige também o responsável. */
export const needsGuardian = (specialty: string | null | undefined) => /pediatr/i.test(specialty ?? "");

/** Devolve o paciente com esse nome no contato, criando se ainda não existir. Sem a tabela (migração 013), devolve null. */
export async function ensurePatient(leadId: string, name: string, birthDate?: string | null): Promise<Patient | null> {
  const n = clean(name);
  if (n.length < 2) return null;
  const db = admin();
  const { data: found, error } = await db.from("patients").select("*").eq("lead_id", leadId).ilike("name", n.replace(/[%_]/g, "\\$&")).limit(1);
  if (error) return null;
  const birth = birthDate && /^\d{4}-\d{2}-\d{2}$/.test(birthDate) ? birthDate : null;
  if (found?.[0]) {
    if (birth && !found[0].birth_date) await db.from("patients").update({ birth_date: birth }).eq("id", found[0].id);
    return found[0] as Patient;
  }
  const { data } = await db.from("patients").insert({ lead_id: leadId, name: n, birth_date: birth }).select().single();
  return (data as Patient) ?? null;
}
