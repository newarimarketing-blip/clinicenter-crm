"use client";
import { useState, useTransition } from "react";
import { saveAiScope } from "@/app/actions";
import { Icon } from "./Icon";

type Prof = { key: string; name: string; specialty: string; hasCal: boolean };

/** Botão do Painel: a Marcelia atende todos os profissionais ou só os escolhidos (ex.: campanha de tráfego pago). */
export function AiScopeSwitch({ mode: initialMode, keys: initialKeys, referral: initialRef, defaultPhone, profs, canEdit }: { mode: "geral" | "selecionados"; keys: string[]; referral?: { name: string; phone: string }; defaultPhone: string; profs: Prof[]; canEdit: boolean }) {
  const [mode, setMode] = useState(initialMode);
  const [keys, setKeys] = useState<string[]>(initialKeys.filter((k) => profs.some((p) => p.key === k)));
  const [editing, setEditing] = useState(false);
  const [refName, setRefName] = useState(initialRef?.name ?? "Luziana");
  const [refPhone, setRefPhone] = useState(initialRef?.phone ?? defaultPhone);
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const savedNames = profs.filter((p) => initialKeys.includes(p.key)).map((p) => p.name);
  const focused = initialMode === "selecionados" && savedNames.length > 0;

  const save = (m: "geral" | "selecionados", k: string[]) =>
    start(async () => {
      const r = await saveAiScope(m, k, { name: refName, phone: refPhone });
      if (r.ok) {
        setMode(m);
        setEditing(false);
        setMsg({ ok: true, text: m === "geral" ? "Pronto: a Marcelia voltou ao atendimento geral." : "Pronto: a Marcelia agora atende só os profissionais escolhidos." });
      } else setMsg({ ok: false, text: r.error ?? "Não foi possível salvar." });
    });

  return (
    <section aria-label="Atendimento da Marcelia" className={`rounded-xl border p-4 ${focused ? "border-accent/40 bg-brand-soft/50" : "border-line bg-white"}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <Icon name="zap" className="h-4 w-4 text-accent" />
            Atendimento da Marcelia (24 h)
          </div>
          <p className="mt-0.5 text-sm text-ink/80">
            {focused
              ? <>Agendando só com <strong>{savedNames.join(", ")}</strong>. {initialRef?.phone ? <>Outras áreas são encaminhadas para <strong>{initialRef.name}</strong> ({initialRef.phone}).</> : "Pedidos de outras áreas vão para a equipe."}</>
              : "Atendimento geral: oferece todos os profissionais ativos."}
          </p>
        </div>
        {canEdit && (
          <div role="group" aria-label="Modo de atendimento" className="inline-flex rounded-lg border border-line bg-white p-0.5">
            <button
              type="button"
              disabled={pending}
              aria-pressed={mode === "geral" && !editing}
              onClick={() => save("geral", keys)}
              className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${mode === "geral" && !editing ? "bg-brand text-white" : "text-muted hover:text-brand"}`}
            >
              Atendimento geral
            </button>
            <button
              type="button"
              disabled={pending}
              aria-pressed={mode === "selecionados" || editing}
              onClick={() => setEditing(true)}
              className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${mode === "selecionados" || editing ? "bg-brand text-white" : "text-muted hover:text-brand"}`}
            >
              Só alguns profissionais
            </button>
          </div>
        )}
      </div>

      {canEdit && editing && (
        <div className="mt-4 border-t border-line pt-4">
          <p className="mb-2 text-xs text-muted">Marque quem a Marcelia pode oferecer e agendar agora. Os demais continuam no sistema para a equipe agendar manualmente.</p>
          <div className="flex flex-wrap gap-2">
            {profs.map((p) => {
              const on = keys.includes(p.key);
              return (
                <label key={p.key} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm transition-colors ${on ? "border-accent bg-white ring-1 ring-accent/40" : "border-line bg-white hover:border-accent/60"}`}>
                  <input type="checkbox" checked={on} onChange={() => setKeys((k) => (on ? k.filter((x) => x !== p.key) : [...k, p.key]))} className="accent-[var(--color-accent)]" />
                  <span>
                    <span className="font-medium">{p.name}</span>
                    <span className="block text-xs text-muted"><span className="capitalize">{p.specialty}</span>{p.hasCal ? "" : " · sem agenda Google"}</span>
                  </span>
                </label>
              );
            })}
          </div>
          <div className="mt-4 rounded-lg border border-line bg-white p-3">
            <p className="mb-2 text-xs font-medium text-ink">Quem procurar outra área é encaminhado para:</p>
            <div className="flex flex-wrap gap-3">
              <label className="block text-xs text-muted">Nome
                <input value={refName} onChange={(e) => setRefName(e.target.value)} placeholder="Luziana" className="mt-1 block w-40 rounded-lg border border-line px-3 py-2 text-sm text-ink" />
              </label>
              <label className="block text-xs text-muted">WhatsApp da recepção
                <input value={refPhone} onChange={(e) => setRefPhone(e.target.value)} placeholder="88 99660-8355" inputMode="tel" className="mt-1 block w-48 rounded-lg border border-line px-3 py-2 text-sm text-ink" />
              </label>
            </div>
            <p className="mt-2 text-xs text-muted">A Marcelia passa esse número ao paciente e envia para esse WhatsApp o nome e o contato de quem procurou, para a recepção poder chamar também.</p>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button type="button" disabled={pending || !keys.length} onClick={() => save("selecionados", keys)} className="btn btn-primary disabled:cursor-not-allowed disabled:opacity-50">
              {pending ? "Salvando…" : `Atender só ${keys.length === 1 ? "este profissional" : `estes ${keys.length || ""} profissionais`}`}
            </button>
            <button type="button" disabled={pending} onClick={() => { setEditing(false); setKeys(initialKeys); }} className="btn">Cancelar</button>
          </div>
        </div>
      )}
      {msg && <p role="status" className={`mt-3 text-sm ${msg.ok ? "text-green-800" : "text-bad"}`}>{msg.text}</p>}
    </section>
  );
}
