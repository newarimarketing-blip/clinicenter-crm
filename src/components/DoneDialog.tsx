"use client";
import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";

/** Tela de conclusão: confirma o que foi feito e oferece o próximo passo. Fecha limpando os parâmetros da URL. */
export function DoneDialog({ title, lines, warning, primary, secondary, closeHref }: {
  title: string;
  lines: { ok: boolean; text: string }[];
  warning?: string;
  primary: { label: string; href: string };
  secondary?: { label: string; href: string };
  closeHref: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const router = useRouter();
  useEffect(() => { ref.current?.showModal(); }, []);
  const go = (href: string) => { ref.current?.close(); router.replace(href, { scroll: false }); };
  return (
    <dialog ref={ref} onClose={() => router.replace(closeHref, { scroll: false })} className="m-auto w-[calc(100%-2rem)] max-w-md rounded-2xl p-0 shadow-[0_20px_50px_-12px_rgba(14,55,63,.35)] backdrop:bg-ink/40 backdrop:backdrop-blur-[2px]">
      <div className="p-6">
        <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-ok-soft">
          <svg viewBox="0 0 24 24" className="h-6 w-6 text-green-700" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>
        </div>
        <h2 className="text-lg font-semibold tracking-tight text-ink">{title}</h2>
        <ul className="mt-3 space-y-2">
          {lines.map((l) => (
            <li key={l.text} className="flex items-start gap-2 text-sm text-ink/85">
              <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${l.ok ? "bg-leaf" : "bg-warn"}`} />
              {l.text}
            </li>
          ))}
        </ul>
        {warning && <p className="mt-3 rounded-lg bg-warn-soft px-3 py-2 text-xs text-warn">{warning}</p>}
        <div className="mt-6 flex flex-wrap justify-end gap-2">
          {secondary && <button type="button" onClick={() => go(secondary.href)} className="btn">{secondary.label}</button>}
          <button type="button" autoFocus onClick={() => go(primary.href)} className="btn btn-primary">{primary.label}</button>
        </div>
      </div>
    </dialog>
  );
}
