"use client";
import { useState, useTransition } from "react";
import { answerPending } from "@/app/actions";
import { Icon } from "./Icon";

/** Pede para a Marcelia responder agora quem ficou sem resposta. */
export function AnswerPending({ count }: { count: number }) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <div className="flex flex-wrap items-center gap-3">
      <button
        type="button"
        disabled={pending || count === 0}
        onClick={() =>
          start(async () => {
            const r = await answerPending();
            setMsg(
              r.ok
                ? { ok: true, text: r.answered ? `A Marcelia respondeu ${r.answered} paciente(s).` : "Nenhuma conversa precisava da IA." }
                : { ok: false, text: r.error ?? "Não foi possível responder agora." },
            );
          })
        }
        className="btn btn-primary inline-flex items-center gap-2 disabled:cursor-not-allowed disabled:opacity-50"
      >
        <Icon name="zap" className="h-4 w-4" />
        {pending ? "Respondendo…" : "Marcelia, responder agora"}
      </button>
      {msg && <span role="status" className={`text-sm ${msg.ok ? "text-green-800" : "text-bad"}`}>{msg.text}</span>}
    </div>
  );
}
