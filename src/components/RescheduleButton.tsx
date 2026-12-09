"use client";
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { slotsForDay, type SlotOption } from "@/app/team-actions";
import { cancelAppointmentManual, rescheduleAppointment } from "@/app/remarcar-actions";

type Prof = { key: string; name: string; specialty: string };
const field = "w-full rounded-lg border border-line bg-white px-3 py-2 text-sm";
const ymdLocal = (iso: string) => new Date(+new Date(iso) - 3 * 3600e3).toISOString().slice(0, 10);
const whenLabel = (iso: string) => new Date(iso).toLocaleString("pt-BR", { weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "America/Fortaleza" });

/** Botão "Remarcar" + janela para a recepção trocar data/horário (ou desmarcar) de uma consulta agendada. */
export function RescheduleButton({ appt, profs, compact = false }: { appt: { id: string; patient: string; profKey: string; startsAt: string }; profs: Prof[]; compact?: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [prof, setProf] = useState(profs.some((p) => p.key === appt.profKey) ? appt.profKey : profs[0]?.key ?? "");
  const [date, setDate] = useState(() => { const d = ymdLocal(appt.startsAt), t = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10); return d < t ? t : d; });
  const [time, setTime] = useState("");
  const [notify, setNotify] = useState(true);
  const [slots, setSlots] = useState<SlotOption[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const today = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);

  useEffect(() => {
    if (!open || !prof || !date) return;
    let alive = true;
    setLoading(true);
    setTime("");
    slotsForDay(prof, date)
      .then((r) => { if (alive) { setSlots(r.slots); if (r.error) setMsg({ ok: false, text: r.error }); } })
      .finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, [open, prof, date]);

  function close() { if (pending) return; setOpen(false); setMsg(null); setConfirmCancel(false); }

  function done(text: string) {
    setMsg({ ok: true, text });
    router.refresh();
    setTimeout(() => { setOpen(false); setMsg(null); setConfirmCancel(false); }, 1800);
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setMsg(null);
    start(async () => {
      const r = await rescheduleAppointment({ id: appt.id, profKey: prof, date, time, notify });
      if (!r.ok) return setMsg({ ok: false, text: r.error ?? "Não foi possível remarcar." });
      done(`Consulta remarcada para ${r.when}.${notify ? (r.notified ? " Paciente avisado no WhatsApp." : " Não consegui avisar no WhatsApp: avise pela tela Conversas.") : ""}`);
    });
  }

  function cancel() {
    setMsg(null);
    start(async () => {
      const r = await cancelAppointmentManual({ id: appt.id, notify });
      if (!r.ok) return setMsg({ ok: false, text: r.error ?? "Não foi possível desmarcar." });
      done(`Consulta desmarcada. O horário voltou para a agenda.${notify ? (r.notified ? " Paciente avisado no WhatsApp." : " Não consegui avisar no WhatsApp.") : ""}`);
    });
  }

  const hmOf = (s: SlotOption) => s.label.replace(/ \(.*\)$/, "").slice(0, 5);

  return (
    <>
      <button
        type="button"
        onClick={(e) => { e.preventDefault(); e.stopPropagation(); setOpen(true); }}
        className={compact ? "text-[10px] font-medium underline-offset-2 opacity-80 hover:underline hover:opacity-100" : "btn !px-3 !py-1.5 text-xs"}
        title="Remarcar ou desmarcar esta consulta"
      >
        Remarcar
      </button>
      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 text-left text-ink" onClick={close}>
          <form onSubmit={submit} onClick={(e) => e.stopPropagation()} className="card max-h-[92vh] w-full max-w-lg space-y-3 overflow-y-auto p-5 shadow-xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold">Remarcar consulta</h2>
                <p className="text-sm text-muted"><span className="font-medium text-ink">{appt.patient}</span> · marcada para {whenLabel(appt.startsAt)}</p>
              </div>
              <button type="button" onClick={close} className="text-muted hover:text-ink" aria-label="Fechar">✕</button>
            </div>
            <label className="block text-xs text-muted">Especialista
              <select value={prof} onChange={(e) => setProf(e.target.value)} className={`${field} mt-1`}>
                {profs.map((p) => <option key={p.key} value={p.key}>{p.name} · {p.specialty}</option>)}
              </select>
            </label>
            <label className="block text-xs text-muted">Nova data
              <input type="date" min={today} value={date} onChange={(e) => setDate(e.target.value)} required className={`${field} mt-1`} />
            </label>
            <div>
              <div className="mb-1 text-xs text-muted">Novo horário (toque para escolher)</div>
              {loading && <p className="text-sm text-muted">Buscando horários…</p>}
              {!loading && slots && slots.length === 0 && <p className="text-sm text-muted">Sem horários livres nesse dia. Escolha outra data.</p>}
              <div className="flex flex-wrap gap-1.5">
                {!loading && slots?.map((s) => {
                  const hm = hmOf(s);
                  return (
                    <button key={s.startTime} type="button" onClick={() => setTime(hm)} className={`chip border ${time === hm ? "border-brand bg-brand text-white" : "border-line bg-white"}`}>
                      {hm}{s.vagas ? <span className={`ml-1 text-[10px] ${time === hm ? "text-white/80" : "text-muted"}`}>· {s.vagas} {s.vagas === 1 ? "vaga" : "vagas"}</span> : null}
                    </button>
                  );
                })}
              </div>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} className="h-4 w-4 accent-brand" />
              Avisar o paciente pelo WhatsApp
            </label>
            {msg && <p className={`rounded-lg px-3 py-2 text-sm ${msg.ok ? "bg-ok-soft text-green-800" : "bg-bad-soft text-bad"}`}>{msg.text}</p>}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              {confirmCancel ? (
                <span className="flex items-center gap-2 text-sm">
                  <span className="text-bad">Desmarcar mesmo?</span>
                  <button type="button" className="btn !px-3 !py-1.5 text-xs text-bad" onClick={cancel} disabled={pending}>Sim, desmarcar</button>
                  <button type="button" className="text-xs text-muted hover:underline" onClick={() => setConfirmCancel(false)} disabled={pending}>Não</button>
                </span>
              ) : (
                <button type="button" className="text-sm text-bad underline-offset-2 hover:underline" onClick={() => setConfirmCancel(true)} disabled={pending}>Desmarcar consulta</button>
              )}
              <div className="flex gap-2">
                <button type="button" className="btn" onClick={close} disabled={pending}>Fechar</button>
                <button className="btn btn-primary" disabled={pending || !time}>{pending ? "Salvando…" : "Confirmar remarcação"}</button>
              </div>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
