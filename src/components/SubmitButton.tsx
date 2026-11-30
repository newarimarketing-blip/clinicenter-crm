"use client";
import { useFormStatus } from "react-dom";

/** Botão de envio que trava enquanto o formulário é salvo (evita cadastro repetido por clique duplo). */
export function SubmitButton({ children, pendingText = "Salvando…", className = "btn btn-primary", disabled }: { children: React.ReactNode; pendingText?: string; className?: string; disabled?: boolean }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" disabled={disabled || pending} aria-busy={pending} className={`${className} disabled:cursor-not-allowed disabled:opacity-60`}>
      {pending ? pendingText : children}
    </button>
  );
}
