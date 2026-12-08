"use client";
import { useState } from "react";
import { criarBloqueio } from "@/app/bloqueios-actions";
import { SubmitButton } from "./SubmitButton";

type Prof = { key: string; name: string; specialty: string };
const input = "mt-1 block w-full rounded-lg border border-line bg-white px-3 py-2 text-sm text-ink";

/** Formulário para travar a agenda de um profissional para a IA. */
export function BlockForm({ profs, defaultProf, ret, today }: { profs: Prof[]; defaultProf?: string; ret: string; today: string }) {
  const [period, setPeriod] = useState("dia");
  const [from, setFrom] = useState(today);
  return (
    <form action={criarBloqueio} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6 lg:items-end">
      <input type="hidden" name="ret" value={ret} />
      <label className="block text-xs text-muted lg:col-span-2">Profissional
        <select name="professional" defaultValue={defaultProf ?? ""} required className={input}>
          <option value="" disabled>Escolha…</option>
          {profs.map((p) => <option key={p.key} value={p.key}>{p.name} · {p.specialty}</option>)}
        </select>
      </label>
      <label className="block text-xs text-muted">Do dia
        <input type="date" name="from" required min={today} value={from} onChange={(e) => setFrom(e.target.value)} className={input} />
      </label>
      <label className="block text-xs text-muted">Até (opcional)
        <input type="date" name="to" min={from || today} className={input} />
      </label>
      <label className="block text-xs text-muted">Turno
        <select name="period" value={period} onChange={(e) => setPeriod(e.target.value)} className={input}>
          <option value="dia">Dia inteiro</option>
          <option value="manha">Manhã (até 11:59)</option>
          <option value="tarde">Tarde (12h às 17:59)</option>
          <option value="noite">Noite (a partir das 18h)</option>
          <option value="horario">Horário específico</option>
        </select>
      </label>
      {period === "horario" ? (
        <div className="flex gap-2">
          <label className="block flex-1 text-xs text-muted">De<input type="time" name="time_from" required className={input} /></label>
          <label className="block flex-1 text-xs text-muted">Até<input type="time" name="time_to" required className={input} /></label>
        </div>
      ) : (
        <span className="hidden lg:block" />
      )}
      <label className="block text-xs text-muted sm:col-span-2 lg:col-span-4">Motivo (opcional, só para a equipe)
        <input name="reason" maxLength={120} placeholder="ex.: encaixes da Dra., retorno de pacientes antigos" className={input} />
      </label>
      <div className="sm:col-span-2 lg:col-span-2">
        <SubmitButton pendingText="Travando…" className="btn btn-primary w-full">Travar para a IA</SubmitButton>
      </div>
    </form>
  );
}
