"use client";
import { useEffect, useState } from "react";
import { useFormStatus } from "react-dom";

/** Tela de carregamento enquanto o formulário salva: bloqueia novos cliques e mostra o andamento em etapas. */
export function SavingOverlay({ title, steps }: { title: string; steps: string[] }) {
  const { pending } = useFormStatus();
  const [step, setStep] = useState(0);
  useEffect(() => {
    if (!pending) { setStep(0); return; }
    const t = setInterval(() => setStep((s) => Math.min(s + 1, steps.length - 1)), 1400);
    return () => clearInterval(t);
  }, [pending, steps.length]);
  if (!pending) return null;
  return (
    <div role="alertdialog" aria-modal="true" aria-busy="true" aria-label={title} className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4 backdrop-blur-[2px]">
      <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-[0_20px_50px_-12px_rgba(14,55,63,.35)]">
        <div className="mb-5 flex items-center gap-3">
          <span className="h-9 w-9 shrink-0 animate-spin rounded-full border-[3px] border-brand-soft border-t-accent" />
          <div>
            <div className="font-semibold">{title}</div>
            <div className="text-xs text-muted">Não feche nem clique de novo. Leva alguns segundos.</div>
          </div>
        </div>
        <ol className="space-y-2.5">
          {steps.map((s, i) => (
            <li key={s} className={`flex items-center gap-2.5 text-sm transition-colors duration-200 ${i <= step ? "text-ink" : "text-muted/60"}`}>
              <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold ${i < step ? "bg-leaf text-white" : i === step ? "bg-accent/15 text-accent ring-2 ring-accent/40" : "bg-slate-100 text-slate-400"}`}>
                {i < step ? "✓" : i + 1}
              </span>
              {s}
            </li>
          ))}
        </ol>
        <div className="mt-5 h-1.5 overflow-hidden rounded-full bg-brand-soft">
          <div className="h-full rounded-full bg-accent transition-[width] duration-700 ease-out" style={{ width: `${((step + 1) / steps.length) * 90}%` }} />
        </div>
      </div>
    </div>
  );
}
