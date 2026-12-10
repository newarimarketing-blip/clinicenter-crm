"use client";
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { RECORRENCIAS, dataDaSerie, type Recorrencia } from "@/lib/recorrencia";
import { bookAppointment, searchPatients, slotsForDay, type PatientHit, type SlotOption } from "@/app/team-actions";

type Prof = { key: string; name: string; specialty: string };
const field = "w-full rounded-lg border border-line bg-white px-3 py-2 text-sm";

/** Botão "Agendar consulta" + janela para marcar direto pelo portal (cria o paciente se ainda não existir). */
export function ScheduleDialog({ profs, defaultProf }: { profs: Prof[]; defaultProf?: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [insurance, setInsurance] = useState("");
  const [responsible, setResponsible] = useState("");
  const [birth, setBirth] = useState("");
  // busca de pacientes já cadastrados: a secretária digita o nome (ou o WhatsApp) e escolhe da lista
  const [lookup, setLookup] = useState<{ field: "name" | "phone"; q: string } | null>(null);
  const [hits, setHits] = useState<PatientHit[]>([]);
  const [picked, setPicked] = useState<PatientHit | null>(null);
  useEffect(() => {
    if (!lookup || lookup.q.trim().length < 2) { setHits([]); return; }
    let alive = true;
    const t = setTimeout(() => searchPatients(lookup.q).then((r) => alive && setHits(r)).catch(() => alive && setHits([])), 250);
    return () => { alive = false; clearTimeout(t); };
  }, [lookup]);
  function pick(h: PatientHit) {
    const d = h.phone.replace(/\D/g, "").replace(/^55(?=\d{10,11}$)/, "");
    setName(h.patient);
    setPhone(d.length >= 10 ? `${d.slice(0, 2)} ${d.slice(2, -4)}-${d.slice(-4)}` : h.phone);
    setResponsible(h.responsible ?? (h.contact && h.contact.toLowerCase() !== h.patient.toLowerCase() ? h.contact : ""));
    setBirth(h.birth ?? "");
    if (h.insurance) setInsurance(h.insurance);
    setPicked(h); setLookup(null); setHits([]);
  }
  function clearPicked() { setPicked(null); setName(""); setPhone(""); setResponsible(""); setBirth(""); setInsurance(""); }
  const fmtBirth = (b: string | null) => (b ? b.split("-").reverse().join("/") : "");
  const suggest = (f: "name" | "phone") =>
    lookup?.field === f && hits.length > 0 && (
      <ul role="listbox" className="absolute left-0 right-0 top-full z-10 mt-1 max-h-64 overflow-y-auto rounded-lg border border-line bg-white py-1 shadow-lg">
        <li className="px-3 pb-1 pt-0.5 text-[11px] uppercase tracking-wide text-muted">Pacientes já cadastrados</li>
        {hits.map((h) => (
          <li key={h.key + h.leadId}>
            <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => pick(h)} className="w-full px-3 py-2 text-left text-sm hover:bg-brand-soft">
              <span className="font-medium text-ink">{h.patient}</span>
              {h.birth && <span className="text-xs text-muted"> · nasc. {fmtBirth(h.birth)}</span>}
              <span className="block text-xs text-muted">
                {h.phone.replace(/^55/, "")}
                {(h.responsible || (h.contact && h.contact.toLowerCase() !== h.patient.toLowerCase())) && ` · resp.: ${h.responsible ?? h.contact}`}
                {h.insurance && ` · ${h.insurance}`}
              </span>
            </button>
          </li>
        ))}
      </ul>
    );
  const [prof, setProf] = useState(defaultProf && profs.some((p) => p.key === defaultProf) ? defaultProf : profs[0]?.key ?? "");
  const kid = /pediatr/i.test(profs.find((p) => p.key === prof)?.specialty ?? ""); // pediatria: criança + responsável
  const [date, setDate] = useState("");
  const [slots, setSlots] = useState<SlotOption[] | null>(null);
  const [time, setTime] = useState("");
  const [weeks, setWeeks] = useState(1); // quantidade de consultas da série (1 = consulta única)
  const [every, setEvery] = useState<Recorrencia>("semanal");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [pending, start] = useTransition();

  useEffect(() => {
    setTime(""); setSlots(null);
    if (!open || !prof || !date) return;
    let live = true;
    setLoading(true);
    slotsForDay(prof, date).then((r) => {
      if (!live) return;
      setSlots(r.slots); setLoading(false);
      if (r.error) setMsg({ ok: false, text: r.error });
    });
    return () => { live = false; };
  }, [open, prof, date]);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setMsg(null);
    start(async () => {
      const r = await bookAppointment({ name, phone, profKey: prof, date, time, insurance, weeks, every, responsible: kid ? responsible : undefined, birthDate: kid ? birth : undefined });
      if (!r.ok) return setMsg({ ok: false, text: r.error ?? "Não foi possível agendar." });
      const base = (r.created ?? 1) > 1 ? `${r.created} consultas ${RECORRENCIAS.find((x) => x.value === every)?.plural ?? ""} agendadas` : "Consulta agendada";
      const skip = r.skipped?.length ? ` Puladas: ${r.skipped.join(", ")}.` : "";
      setMsg({ ok: true, text: `${base}${r.newClient ? " e novo cliente cadastrado" : ""}!${skip}` });
      router.refresh();
      setTimeout(() => { setOpen(false); setWeeks(1); setEvery("semanal"); setMsg(null); setName(""); setPhone(""); setInsurance(""); setResponsible(""); setBirth(""); setPicked(null); setDate(""); setTime(""); }, r.skipped?.length ? 4500 : 1400);
    });
  }

  const today = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="btn btn-primary">+ Agendar consulta</button>
      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => !pending && setOpen(false)}>
          <form onSubmit={submit} onClick={(e) => e.stopPropagation()} className="card max-h-[92vh] w-full max-w-lg space-y-3 overflow-y-auto p-5 shadow-xl">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold">Agendar consulta</h2>
              <button type="button" onClick={() => setOpen(false)} className="text-muted hover:text-ink" aria-label="Fechar">✕</button>
            </div>
            {kid && <p className="rounded-lg bg-brand-soft px-3 py-2 text-xs text-brand">Pediatria: a paciente é a criança. Cadastre também o responsável, que é o contato do WhatsApp.</p>}
            {picked ? (
              <div className="flex items-center gap-2 rounded-lg border border-line bg-ok-soft px-3 py-2 text-xs text-green-800">
                <span>Paciente já cadastrado: dados preenchidos. Confira e ajuste se precisar.</span>
                <button type="button" onClick={clearPicked} className="ml-auto shrink-0 underline-offset-2 hover:underline">Outro paciente</button>
              </div>
            ) : (
              <p className="text-xs text-muted">Comece a digitar o nome ou o WhatsApp: pacientes já cadastrados aparecem para escolher.</p>
            )}
            <label className="relative block text-xs text-muted">{kid ? "Nome completo da criança (paciente)" : "Nome do paciente"}
              <input value={name} onChange={(e) => { setName(e.target.value); setPicked(null); setLookup({ field: "name", q: e.target.value }); }} onBlur={() => setTimeout(() => setLookup(null), 150)} onKeyDown={(e) => e.key === "Escape" && setLookup(null)} required autoComplete="off" className={`${field} mt-1`} />
              {suggest("name")}
            </label>
            {kid && (
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block text-xs text-muted">Nome do responsável
                  <input value={responsible} onChange={(e) => setResponsible(e.target.value)} required className={`${field} mt-1`} placeholder="Mãe, pai ou responsável" />
                </label>
                <label className="block text-xs text-muted">Nascimento da criança (opcional)
                  <input type="date" max={today} value={birth} onChange={(e) => setBirth(e.target.value)} className={`${field} mt-1`} />
                </label>
              </div>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="relative block text-xs text-muted">{kid ? "WhatsApp do responsável (com DDD)" : "WhatsApp (com DDD)"}
                <input value={phone} onChange={(e) => { setPhone(e.target.value); if (!picked) setLookup({ field: "phone", q: e.target.value }); }} onBlur={() => setTimeout(() => setLookup(null), 150)} onKeyDown={(e) => e.key === "Escape" && setLookup(null)} required inputMode="tel" autoComplete="off" placeholder="88 99999-0000" className={`${field} mt-1`} />
                {suggest("phone")}
              </label>
              <label className="block text-xs text-muted">Convênio (opcional)
                <input value={insurance} onChange={(e) => setInsurance(e.target.value)} placeholder="particular, Unimed…" className={`${field} mt-1`} />
              </label>
            </div>
            <label className="block text-xs text-muted">Especialista
              <select value={prof} onChange={(e) => setProf(e.target.value)} className={`${field} mt-1`}>
                {profs.map((p) => <option key={p.key} value={p.key}>{p.name} · {p.specialty}</option>)}
              </select>
            </label>
            <label className="block text-xs text-muted">Data
              <input type="date" min={today} value={date} onChange={(e) => setDate(e.target.value)} required className={`${field} mt-1`} />
            </label>
            <label className="block text-xs text-muted">Horário
        <input type="time" step={300} value={time} onChange={(e) => setTime(e.target.value)} required className={`${field} mt-1`} />
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-xs text-muted">Repetição
          <select value={weeks > 1 ? every : "unica"} onChange={(e) => { const v = e.target.value; if (v === "unica") setWeeks(1); else { setEvery(v as Recorrencia); if (weeks < 2) setWeeks(v === "mensal" || v === "4semanas" ? 6 : 4); } }} className={`${field} mt-1`}>
            <option value="unica">Consulta única</option>
            {RECORRENCIAS.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
          </select>
        </label>
        {weeks > 1 && (
          <label className="block text-xs text-muted">Quantidade de consultas
            <select value={weeks} onChange={(e) => setWeeks(Number(e.target.value))} className={`${field} mt-1`}>
              {[2, 3, 4, 5, 6, 8, 10, 12, 16, 20, 24, 36, 52].map((n) => <option key={n} value={n}>{n} consultas</option>)}
            </select>
          </label>
        )}
      </div>
      {weeks > 1 && date && (
        <p className="rounded-lg bg-brand-soft px-3 py-2 text-xs text-brand">
          Datas: {Array.from({ length: Math.min(weeks, 6) }, (_, k) => dataDaSerie(date, k, every).split("-").reverse().slice(0, 2).join("/")).join(", ")}
          {weeks > 6 ? ` … até ${dataDaSerie(date, weeks - 1, every).split("-").reverse().join("/")}` : ""}
          {time ? `, sempre às ${time}` : ""}. Se algum dia não tiver vaga, ele é pulado e avisamos.
        </p>
      )}
      {date && (
        <div>
          <div className="mb-1 text-xs text-muted">Horários livres (toque para preencher)</div>
          {loading && <p className="text-sm text-muted">Buscando horários…</p>}
          {!loading && slots && slots.length === 0 && <p className="text-sm text-muted">Sem horários livres nesse dia. Escolha outra data (confira os dias de atendimento do especialista).</p>}
          <div className="flex flex-wrap gap-1.5">
            {slots?.map((s) => {
              const hm = s.label.replace(/ \(.*\)$/, "").slice(0, 5);
              return <button key={s.startTime} type="button" onClick={() => setTime(hm)} title={s.vagas ? `${s.vagas} vaga(s) neste horário` : undefined} className={`chip border ${time === hm ? "border-brand bg-brand text-white" : "border-line bg-white"}`}>{hm}{s.vagas ? <span className={`ml-1 text-[10px] ${time === hm ? "text-white/80" : "text-muted"}`}>· {s.vagas} {s.vagas === 1 ? "vaga" : "vagas"}</span> : null}</button>;
            })}
          </div>
          {slots && slots.length > 0 && time && !slots.some((s) => s.label.replace(/ \(.*\)$/, "").slice(0, 5) === time) && <p className="mt-2 text-xs text-warn">Esse horário não está livre: escolha um dos horários acima.</p>}
        </div>
      )}
      {msg && <p className={`rounded-lg px-3 py-2 text-sm ${msg.ok ? "bg-ok-soft text-green-800" : "bg-bad-soft text-bad"}`}>{msg.text}</p>}
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" className="btn" onClick={() => setOpen(false)} disabled={pending}>Cancelar</button>
              <button className="btn btn-primary" disabled={pending || !date || !time || !name || !phone || (kid && !responsible.trim())}>{pending ? "Agendando…" : weeks > 1 ? `Agendar ${weeks} consultas` : "Confirmar agendamento"}</button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
