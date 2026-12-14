import { getClinicSettings, DOW_SHORT, insuranceToText, scheduleByPeriod, type ProfessionalRow } from "@/lib/clinic-settings";
import { currentMe, listTeam } from "@/lib/roles";
import { calendarId, serviceAccountEmail } from "@/lib/agenda";
import { Tabs } from "@/components/Tabs";
import { WhatsAppConnect } from "@/components/WhatsAppConnect";
import { ConfirmSubmit } from "@/components/ConfirmSubmit";
import { SubmitButton } from "@/components/SubmitButton";
import { SavingOverlay } from "@/components/SavingOverlay";
import { DoneDialog } from "@/components/DoneDialog";
import { createCalendarFor, linkCalendarFor, createProfessional, deleteProfessional, deleteService, restoreDefaults, saveInsurance, saveService, updateProfessional } from "@/app/actions";
import { createTeamUser, deleteTeamUser, updateTeamUser } from "@/app/team-actions";
import { saveMetaPixel, testMetaPixel } from "@/app/rastreamento-actions";
import { metaStatus } from "@/lib/tracking";

export const dynamic = "force-dynamic";

const OK: Record<string, string> = {
  "pixel-salvo": "Pixel salvo. Os próximos leads, agendamentos e comparecimentos já serão enviados para a Meta.",
  "pixel-teste": "Evento de teste aceito pela Meta. Confira em Gerenciador de Eventos → Eventos de teste.",
  insurance: "Convênios salvos.",
  professionals: "Especialista salvo. Os próximos horários oferecidos já seguem a nova grade.",
  "prof-removido": "Especialista removido da lista.",
  "prof-novo": "Especialista cadastrado. A Marcelia já pode oferecer horários dele.",
  "agenda-criada": "Agenda criada no Google Calendar e compartilhada com a equipe.",
  "agenda-vinculada": "Agenda vinculada. A Marcelia já enxerga e marca nessa agenda do Google.",
  servico: "Serviço salvo. A Marcelia já usa o novo valor.",
  "servico-novo": "Serviço cadastrado.",
  "servico-removido": "Serviço removido.",
  papel: "Acesso atualizado.",
  "usuario-criado": "Usuário criado. Ele já pode entrar com o e-mail e a senha definidos.",
  "usuario-senha": "Senha e acesso atualizados.",
  "usuario-removido": "Usuário excluído.",
  "insurance-padrao": "Convênios voltaram ao padrão.",
  "prices-padrao": "Preços voltaram ao padrão.",
  "professionals-padrao": "Grades voltaram ao padrão.",
};

const input = "w-full rounded-lg border border-line bg-white px-3 py-2 text-sm disabled:bg-slate-50";

function ScheduleFields({ p, disabled }: { p?: ProfessionalRow; disabled?: boolean }) {
  const cols = [
    { id: "manha", label: "Manhã", ph: "08:00-12:00" },
    { id: "tarde", label: "Tarde", ph: "15:00-17:00" },
    { id: "noite", label: "Noite", ph: "18:00-21:00" },
  ] as const;
  return (
    <div className="space-y-1.5">
      <p className="text-xs text-muted">Horários de atendimento por período. Deixe em branco o período em que não atende. Ex.: Manhã 08:00-12:00 e Tarde 15:00-17:00. Mais de uma faixa no mesmo período: separe por vírgula.</p>
      <div className="grid grid-cols-[2.5rem_repeat(3,minmax(0,1fr))] items-center gap-x-2 gap-y-1.5">
        <span />
        {cols.map((c) => <span key={c.id} className="text-xs font-medium text-muted">{c.label}</span>)}
        {[1, 2, 3, 4, 5, 6, 0].map((d) => {
          const v = scheduleByPeriod(p?.schedule[d]);
          return (
            <label key={d} className="contents text-sm">
              <span className="text-muted">{DOW_SHORT[d]}</span>
              {cols.map((c) => (
                <input key={c.id} name={`dow${d}_${c.id}`} disabled={disabled} defaultValue={v[c.id]} placeholder={c.ph} aria-label={`${DOW_SHORT[d]} ${c.label}`} className={`${input} px-2`} />
              ))}
            </label>
          );
        })}
      </div>
    </div>
  );
}

export default async function Configuracoes({ searchParams }: { searchParams: Promise<{ ok?: string; erro?: string; aviso?: string; aba?: string; nome?: string; prof?: string; agenda?: string; novo?: string }> }) {
  const { ok, erro, aviso, aba: abaQ, nome, prof: profQ, agenda, novo } = await searchParams;
  const [cfg, me, team] = await Promise.all([getClinicSettings(), currentMe(), listTeam()]);
  const TABS = [{ id: "especialistas", label: "Especialistas" }, { id: "servicos", label: "Serviços e valores" }, { id: "convenios", label: "Convênios" }, ...(me.role === "gestor" ? [{ id: "equipe", label: "Equipe e acessos" }] : []), { id: "whatsapp", label: "WhatsApp" }, ...(me.role === "gestor" ? [{ id: "rastreamento", label: "Pixel e rastreamento" }] : [])];
  const aba = TABS.some((t) => t.id === abaQ) ? abaQ! : "especialistas";
  const edit = me.role === "gestor";
  const tablesOk = cfg.tables.professionals && cfg.tables.services;
  const lock = !edit || !tablesOk;
  const saEmail = serviceAccountEmail();
  const LinkHelp = () => (
    <p className="text-xs text-muted">
      No Google Agenda da clínica: crie a agenda (Outras agendas → + → Criar nova agenda), abra Configurações e compartilhamento, em “Compartilhar com pessoas específicas” adicione{" "}
      <code className="select-all rounded bg-slate-100 px-1 py-0.5 text-[11px] text-ink">{saEmail ?? "o e-mail da conta do sistema"}</code> com a permissão “Fazer alterações nos eventos” e copie o “ID da agenda” em Integrar agenda.
    </p>
  );

  return (
    <div className="space-y-8">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Configurações</h1>
        <p className="max-w-2xl text-sm text-muted">
          Cada aba cuida de uma parte: especialistas, serviços, convênios, equipe e o WhatsApp da clínica. O que a Marcelia usa nas conversas. Vale na hora, sem novo deploy. A IA do aprendizado nunca altera estes dados.
        </p>
      </header>

      {ok === "prof-novo" && nome && (
        <DoneDialog
          title={`Cadastro concluído: ${nome}`}
          lines={[
            { ok: true, text: "Cadastro salvo com a grade de horários informada." },
            agenda === "1"
              ? { ok: true, text: "Agenda no Google criada e compartilhada com a equipe. Aceite o convite que chega por e-mail." }
              : { ok: false, text: "Ficou sem agenda no Google. Vincule ou crie a agenda no cartão do especialista para a Marcelia marcar horários." },
            agenda === "1"
              ? { ok: true, text: "A Marcelia já pode oferecer horários deste especialista." }
              : { ok: false, text: "Enquanto não houver agenda, a Marcelia não oferece horários dele." },
          ]}
          warning={agenda === "1" ? undefined : aviso}
          primary={{ label: "Ver cadastro", href: `/configuracoes?aba=especialistas${profQ ? `#prof-${profQ}` : ""}` }}
          secondary={{ label: "Cadastrar outro", href: "/configuracoes?aba=especialistas&novo=1" }}
          closeHref={`/configuracoes?aba=especialistas${profQ ? `#prof-${profQ}` : ""}`}
        />
      )}
      {ok && OK[ok] && !(ok === "prof-novo" && nome) && <p className="rounded-lg bg-ok-soft px-4 py-3 text-sm text-green-800">{OK[ok]}</p>}
      {aviso && !(ok === "prof-novo" && nome) && <p className="rounded-lg bg-warn-soft px-4 py-3 text-sm text-warn">{aviso}</p>}
      {erro && <p className="rounded-lg bg-bad-soft px-4 py-3 text-sm text-bad">{erro}</p>}
      {!edit && <p className="rounded-lg bg-slate-100 px-4 py-3 text-sm text-slate-700">Você está com acesso de recepção: pode consultar tudo aqui, mas só o gestor altera.</p>}
      {edit && !tablesOk && (
        <p className="rounded-lg bg-warn-soft px-4 py-3 text-sm text-warn">
          As tabelas de especialistas e serviços ainda não existem no Supabase (migração 006). Enquanto isso, valem os dados padrão e não é possível cadastrar.
        </p>
      )}

      <Tabs base="/configuracoes" current={aba} tabs={TABS} />

      {/* ---------- Especialistas ---------- */}
      {aba === "especialistas" && (
      <section className="space-y-3">
        <h2 className="text-sm font-semibold">Especialistas e agendas</h2>
        <p className="max-w-2xl text-xs text-muted">
          Janelas por dia no formato <code>15:00-17:00</code> (várias separadas por vírgula; vazio = não atende). A Marcelia divide cada janela em consultas da duração informada e só oferece horários livres na agenda do Google.
        </p>

        {edit && (
          <details className="card p-5" open={(!!erro && !ok) || novo === "1"}>
            <summary className="cursor-pointer text-sm font-medium text-brand">+ Cadastrar novo especialista</summary>
            <form action={createProfessional} className="mt-4 space-y-3">
              <SavingOverlay title="Cadastrando especialista" steps={["Conferindo os dados", "Salvando o cadastro", "Criando a agenda no Google", "Compartilhando com a equipe"]} />
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block text-xs text-muted">Nome<input name="name" required placeholder="Dra. Maria Souza" disabled={lock} className={`${input} mt-1`} /></label>
                <label className="block text-xs text-muted">Especialidade
                  <input name="specialty" required list="specs" placeholder="nutrição" disabled={lock} className={`${input} mt-1`} />
                  <datalist id="specs">{cfg.specialties.map((s) => <option key={s} value={s} />)}</datalist>
                </label>
              </div>
              <div className="flex flex-wrap items-end gap-4">
                <label className="block text-xs text-muted">Duração (min)<input name="slotMin" type="number" min={10} max={180} defaultValue={30} disabled={lock} className={`${input} mt-1 w-24`} /></label>
                <label className="block text-xs text-muted">Pacientes por horário
                  <select name="capacity" defaultValue={1} disabled={lock} className={`${input} mt-1 w-40`}>
                    {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n === 1 ? "1 (individual)" : `${n} ao mesmo tempo`}</option>)}
                  </select>
                </label>
                <label className="flex items-center gap-2 pb-2 text-sm"><input type="checkbox" name="particularOnly" disabled={lock} /> Somente particular</label>
                <label className="flex items-center gap-2 pb-2 text-sm"><input type="checkbox" name="criarAgenda" defaultChecked disabled={lock} /> Criar agenda no Google Calendar</label>
              </div>
              <label className="block text-xs text-muted">Orientações para a Marcelia (opcional)<textarea name="guidance" rows={3} placeholder="O que ela pode explicar: quem atende, o que a consulta trata, preparo, documentos, idade, regras…" disabled={lock} className={`${input} mt-1`} /></label>
              <ScheduleFields disabled={lock} />
              <p className="text-xs text-muted">A agenda nova é criada na conta do sistema e compartilhada (como proprietária) com clinicenter.mkt@gmail.com e newarimarketing@gmail.com. O Google envia um convite por e-mail para aceitar. Se o Google recusar a criação, o especialista é cadastrado mesmo assim e você vincula a agenda depois.</p>
              <details className="rounded-lg border border-line bg-bg/60 p-3">
                <summary className="cursor-pointer text-xs font-medium text-brand">Já tem uma agenda no Google para este especialista? Vincular em vez de criar</summary>
                <div className="mt-2 space-y-2">
                  <label className="block text-xs text-muted">ID da agenda existente (opcional)<input name="calendarId" placeholder="xxxxxxxx@group.calendar.google.com" disabled={lock} className={`${input} mt-1`} /></label>
                  <LinkHelp />
                </div>
              </details>
              <SubmitButton disabled={lock} pendingText="Cadastrando e criando a agenda…">Cadastrar especialista</SubmitButton>
            </form>
          </details>
        )}

        <div className="grid gap-4 lg:grid-cols-2">
          {cfg.professionalsAll.map((p) => {
            const hasCal = !!calendarId(p);
            return (
              <form key={p.key} id={`prof-${p.key}`} action={updateProfessional} className={`card scroll-mt-6 space-y-3 p-5 ${p.active ? "" : "opacity-70"}`}>
                <input type="hidden" name="key" value={p.key} />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex flex-wrap gap-1.5"><span className="chip bg-brand-soft capitalize text-brand">{p.specialty}</span>{(p.capacity ?? 1) > 1 && <span className="chip bg-slate-100 text-slate-700">até {p.capacity} pacientes por horário</span>}</span>
                  <span className={`chip ${hasCal ? "bg-ok-soft text-green-800" : "bg-warn-soft text-warn"}`}>{hasCal ? "Agenda Google ligada" : "Sem agenda Google"}</span>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="block text-xs text-muted">Nome<input name="name" defaultValue={p.name} disabled={lock} className={`${input} mt-1`} /></label>
                  <label className="block text-xs text-muted">Especialidade<input name="specialty" list="specs" defaultValue={p.specialty} disabled={lock} className={`${input} mt-1`} /></label>
                </div>
                <div className="flex flex-wrap items-end gap-4">
                  <label className="block text-xs text-muted">Duração (min)<input name="slotMin" type="number" min={10} max={180} defaultValue={p.slotMin} disabled={lock} className={`${input} mt-1 w-24`} /></label>
                  <label className="block text-xs text-muted">Pacientes por horário
                  <select name="capacity" defaultValue={p.capacity ?? 1} disabled={lock} className={`${input} mt-1 w-40`}>
                    {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n === 1 ? "1 (individual)" : `${n} ao mesmo tempo`}</option>)}
                  </select>
                </label>
                  <label className="flex items-center gap-2 pb-2 text-sm"><input type="checkbox" name="particularOnly" defaultChecked={!!p.particularOnly} disabled={lock} /> Somente particular</label>
                  <label className="flex items-center gap-2 pb-2 text-sm"><input type="checkbox" name="active" defaultChecked={p.active} disabled={lock} /> Ativo (Marcelia oferece horários)</label>
                </div>
                <label className="block text-xs text-muted">Orientações para a Marcelia<textarea name="guidance" rows={3} defaultValue={p.guidance ?? ""} placeholder="O que ela pode explicar: o que a consulta trata, preparo, documentos, regras…" disabled={lock} className={`${input} mt-1`} /></label>
                <ScheduleFields p={p} disabled={lock} />
                {edit && !hasCal && (
                  <div className="space-y-2 rounded-lg border border-warn/30 bg-warn-soft/40 p-3">
                    <p className="text-xs font-medium text-warn">Sem agenda Google, a Marcelia não consegue conferir nem marcar horários deste especialista.</p>
                    <div className="flex flex-wrap items-end gap-2">
                      <label className="block min-w-0 flex-1 text-xs text-muted">ID de uma agenda existente<input name="calendarId" placeholder="xxxxxxxx@group.calendar.google.com" disabled={lock} className={`${input} mt-1`} /></label>
                      <button formAction={linkCalendarFor} className="btn" disabled={lock}>Vincular agenda</button>
                    </div>
                    <LinkHelp />
                  </div>
                )}
                {edit && (
                  <div className="flex flex-wrap gap-2">
                    <button className="btn btn-primary" disabled={lock}>Salvar</button>
                    {!hasCal && <button formAction={createCalendarFor} className="btn" disabled={lock}>Criar agenda no Google</button>}
                    <ConfirmSubmit formAction={deleteProfessional} message={`Remover ${p.name} da lista? A agenda no Google não é apagada. Esta ação não pode ser desfeita.`} className="ml-auto text-xs text-bad underline" disabled={lock}>Remover</ConfirmSubmit>
                  </div>
                )}
              </form>
            );
          })}
        </div>
      </section>

      )}

      {/* ---------- Serviços ---------- */}
      {aba === "servicos" && (
      <section className="space-y-3">
        <h2 className="text-sm font-semibold">Serviços e valores</h2>
        <p className="max-w-2xl text-xs text-muted">Cada linha vira um valor que a Marcelia pode informar. Ela nunca inventa preço fora desta lista.</p>

        {edit && (
          <details className="card p-5">
            <summary className="cursor-pointer text-sm font-medium text-brand">+ Cadastrar novo serviço</summary>
            <form action={saveService} className="mt-4 grid gap-3 sm:grid-cols-2">
              <label className="block text-xs text-muted">Serviço<input name="name" required placeholder="Consulta de nutrição" disabled={lock} className={`${input} mt-1`} /></label>
              <label className="block text-xs text-muted">Valor<input name="price" required placeholder="R$ 180,00" disabled={lock} className={`${input} mt-1`} /></label>
              <label className="block text-xs text-muted">Especialidade<input name="specialty" list="specs" disabled={lock} className={`${input} mt-1`} /></label>
              <label className="block text-xs text-muted">Profissional (opcional)
                <select name="professional_key" disabled={lock} className={`${input} mt-1`}>
                  <option value="">Qualquer</option>
                  {cfg.professionalsAll.map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}
                </select>
              </label>
              <label className="block text-xs text-muted sm:col-span-2">Observação (opcional)<input name="note" placeholder="Unimed: R$ 150,00 mediante carteirinha" disabled={lock} className={`${input} mt-1`} /></label>
              <label className="block text-xs text-muted sm:col-span-2">Orientações para a Marcelia (opcional)<textarea name="guidance" rows={2} placeholder="Ex.: sessão de 60 min, trazer roupa confortável, não precisa de pedido médico" disabled={lock} className={`${input} mt-1`} /></label>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="particularOnly" disabled={lock} /> Somente particular</label>
              <div className="sm:col-span-2"><button className="btn btn-primary" disabled={lock}>Cadastrar serviço</button></div>
            </form>
          </details>
        )}

        <div className="space-y-2">
          {cfg.services.length === 0 && <p className="card p-4 text-sm text-muted">Nenhum serviço cadastrado ainda.</p>}
          {cfg.services.map((s) => (
            <form key={s.id} action={saveService} className={`card grid gap-2 p-4 sm:grid-cols-[1.4fr_1fr_1fr_1.2fr_auto] sm:items-end ${s.active ? "" : "opacity-60"}`}>
              <input type="hidden" name="id" value={s.id} />
              <label className="block text-xs text-muted">Serviço<input name="name" defaultValue={s.name} disabled={lock} className={`${input} mt-1`} /></label>
              <label className="block text-xs text-muted">Valor<input name="price" defaultValue={s.price} disabled={lock} className={`${input} mt-1`} /></label>
              <label className="block text-xs text-muted">Especialidade<input name="specialty" list="specs" defaultValue={s.specialty ?? ""} disabled={lock} className={`${input} mt-1`} /></label>
              <label className="block text-xs text-muted">Observação<input name="note" defaultValue={s.note ?? ""} disabled={lock} className={`${input} mt-1`} /></label>
              <label className="block text-xs text-muted sm:col-span-5">Orientações para a Marcelia<textarea name="guidance" rows={2} defaultValue={s.guidance ?? ""} disabled={lock} className={`${input} mt-1`} /></label>
              <div className="flex flex-wrap items-center gap-3 text-sm sm:col-span-5">
                <label className="flex items-center gap-1.5"><input type="checkbox" name="particularOnly" defaultChecked={s.particular_only} disabled={lock} /> Somente particular</label>
                <label className="flex items-center gap-1.5"><input type="checkbox" name="active" defaultChecked={s.active} disabled={lock} /> Ativo</label>
                <select name="professional_key" defaultValue={s.professional_key ?? ""} disabled={lock} className="rounded-lg border border-line bg-white px-2 py-1.5 text-sm">
                  <option value="">Qualquer profissional</option>
                  {cfg.professionalsAll.map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}
                </select>
                {edit && (
                  <>
                    <button className="btn btn-primary" disabled={lock}>Salvar</button>
                    <button formAction={deleteService} className="text-xs text-bad underline" disabled={lock}>Remover</button>
                  </>
                )}
              </div>
            </form>
          ))}
        </div>
      </section>

      )}

      {/* ---------- Convênios ---------- */}
      {aba === "convenios" && (
      <section className="card p-5">
        <div className="mb-2 flex items-center justify-between gap-3">
          <h2 className="text-sm font-semibold">Convênios</h2>
          {cfg.custom.insurance && edit ? (
            <form action={restoreDefaults}>
              <input type="hidden" name="section" value="insurance" />
              <button className="text-xs text-muted underline hover:text-ink">Restaurar padrão</button>
            </form>
          ) : (
            <span className="text-xs text-muted">{cfg.custom.insurance ? "Personalizado" : "Usando o padrão do sistema"}</span>
          )}
        </div>
        <form action={saveInsurance} className="space-y-3">
          <textarea name="insurance" rows={Math.max(4, Object.keys(cfg.insurance).length + 1)} defaultValue={insuranceToText(cfg.insurance)} disabled={!edit || !cfg.ready} className={input} />
          <p className="text-xs text-muted">Uma linha por convênio, com as especialidades cobertas: <code>Unimed: Fisioterapia, Nutrição</code></p>
          {edit && <button className="btn btn-primary" disabled={!cfg.ready}>Salvar convênios</button>}
        </form>
      </section>

      )}

      {/* ---------- Equipe ---------- */}
      {aba === "equipe" && edit && (
        <section className="card p-5">
          <h2 className="mb-1 text-sm font-semibold">Equipe e permissões</h2>
          <p className="mb-4 max-w-2xl text-xs text-muted">
            Gestor cadastra e edita; recepção só visualiza. Crie o usuário aqui já com a senha (mínimo 8 caracteres) e passe o e-mail e a senha para a pessoa. Você também pode trocar o papel, redefinir a senha ou excluir.
          </p>

          <ul className="mb-5 divide-y divide-line text-sm">
            {team.length === 0 && <li className="py-2 text-muted">Nenhum usuário encontrado.</li>}
            {team.map((m) => {
              const mine = m.email === me.email;
              return (
                <li key={m.email} className="py-3">
                  <form className="flex flex-wrap items-end gap-2">
                    <input type="hidden" name="email" value={m.email} />
                    <div className="min-w-48 flex-1">
                      <div className="font-medium">{m.email}{mine && <span className="ml-2 text-xs font-normal text-muted">(você)</span>}</div>
                      <div className="text-xs text-muted">{m.lastSignIn ? `Último acesso: ${new Date(m.lastSignIn).toLocaleDateString("pt-BR", { timeZone: "America/Fortaleza" })}` : "Ainda não entrou"}{!m.hasRole && " · sem papel definido (entra como recepção)"}</div>
                    </div>
                    <label className="block text-xs text-muted">Papel
                      <select name="role" defaultValue={m.role} className={`${input} mt-1`}>
                        <option value="recepcao">Recepção (só visualiza)</option>
                        <option value="gestor">Gestor (edita tudo)</option>
                      </select>
                    </label>
                    <label className="block text-xs text-muted">Nova senha (opcional)
                      <input name="password" type="text" minLength={8} autoComplete="off" placeholder="deixe vazio para manter" className={`${input} mt-1 w-48`} />
                    </label>
                    <button formAction={updateTeamUser} className="btn btn-primary">Salvar</button>
                    {!mine && <ConfirmSubmit formAction={deleteTeamUser} message={`Excluir o usuário ${m.email}? Ele perde o acesso ao sistema.`} className="btn text-bad">Excluir</ConfirmSubmit>}
                  </form>
                </li>
              );
            })}
          </ul>

          <details className="rounded-lg border border-line p-4" open={team.length === 0}>
            <summary className="cursor-pointer text-sm font-medium text-brand">+ Criar novo usuário</summary>
            <form action={createTeamUser} className="mt-3 flex flex-wrap items-end gap-2">
              <label className="block text-xs text-muted">E-mail<input name="email" type="email" required placeholder="pessoa@exemplo.com" className={`${input} mt-1 w-64`} /></label>
              <label className="block text-xs text-muted">Senha (mín. 8)<input name="password" type="text" required minLength={8} autoComplete="off" className={`${input} mt-1 w-48`} /></label>
              <label className="block text-xs text-muted">Papel
                <select name="role" className={`${input} mt-1`}>
                  <option value="recepcao">Recepção (só visualiza)</option>
                  <option value="gestor">Gestor (edita tudo)</option>
                </select>
              </label>
              <button className="btn btn-primary">Criar usuário</button>
            </form>
          </details>
        </section>
      )}

      {aba === "rastreamento" && me.role === "gestor" && <PixelSection />}

      {aba === "whatsapp" && (
        <section className="max-w-3xl space-y-4">
          <p className="text-sm text-muted">Conecte o número da clínica à Marcelia. Ao gerar o QR Code, o sistema também aponta o webhook da Evolution para este portal.</p>
          <WhatsAppConnect />
          <p className="text-xs text-muted">Use o número do WhatsApp (ou WhatsApp Business) da clínica. Se trocar de número, desconecte e gere um novo QR Code.</p>
        </section>
      )}
    </div>
  );
}

const EVENT_LABEL: Record<string, string> = { Lead: "Lead (1º contato)", Schedule: "Agendou", Comparecimento: "Compareceu" };

async function PixelSection() {
  const st = await metaStatus().catch(() => null);
  const field = "w-full rounded-lg border border-line bg-white px-3 py-2 text-sm";
  if (!st || st.missingTable) return <p className="rounded-lg bg-warn-soft px-4 py-3 text-sm text-warn">A tabela de integrações ainda não existe no Supabase (migração 015).</p>;
  const on = !!st.pixelId && !!st.tokenTail;
  return (
    <section className="grid max-w-5xl gap-4 lg:grid-cols-[1.1fr_1fr]">
      <div className="card space-y-4 p-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold">Pixel da Meta (API de Conversões)</h2>
            <p className="mt-1 text-sm text-muted">Cada etapa do funil vira um evento no Pixel da Clinicenter: <b>Lead</b> no 1º contato pelo WhatsApp, <b>Schedule</b> quando a consulta é marcada (pela Marcelia ou pela equipe) e <b>Comparecimento</b> quando a recepção dá baixa. Assim as campanhas otimizam para quem agenda e comparece, não só para quem chama.</p>
          </div>
          <span className={`chip shrink-0 ${on && st.enabled ? "bg-ok-soft text-green-800" : "bg-slate-100 text-slate-700"}`}>{on ? (st.enabled ? "Ativo" : "Pausado") : "Não configurado"}</span>
        </div>
        <form action={saveMetaPixel} className="space-y-3">
          <label className="block text-xs text-muted">ID do Pixel (conjunto de dados)
            <input name="pixelId" defaultValue={st.pixelId} inputMode="numeric" placeholder="ex.: 1234567890123456" required className={`${field} mt-1`} />
          </label>
          <label className="block text-xs text-muted">Token de acesso da API de Conversões
            <input name="token" type="password" autoComplete="off" placeholder={st.tokenTail ? `salvo (termina em ${st.tokenTail}): deixe em branco para manter` : "cole aqui o token gerado no Gerenciador de Eventos"} className={`${field} mt-1`} />
          </label>
          <label className="block text-xs text-muted">Código de teste (opcional)
            <input name="testCode" defaultValue={st.testCode} placeholder="ex.: TEST12345: só enquanto estiver testando" className={`${field} mt-1`} />
          </label>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="enabled" defaultChecked={st.enabled} className="h-4 w-4 accent-brand" /> Enviar eventos para a Meta</label>
          <div className="flex flex-wrap gap-2">
            <SubmitButton className="btn btn-primary" pendingText="Salvando…">Salvar</SubmitButton>
            {on && <button formAction={testMetaPixel} formNoValidate className="btn">Enviar evento de teste</button>}
          </div>
        </form>
        <details className="rounded-lg border border-line p-3 text-sm">
          <summary className="cursor-pointer font-medium">Onde encontro o ID e o token?</summary>
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-muted">
            <li>Abra o Gerenciador de Eventos da Meta (business.facebook.com/events_manager) e escolha o Pixel da Clinicenter.</li>
            <li>O ID do Pixel aparece logo abaixo do nome dele.</li>
            <li>Em Configurações → API de Conversões → “Gerar token de acesso”. Copie e cole acima.</li>
            <li>Para testar: aba “Eventos de teste”, copie o código (TEST…), cole aqui, clique em “Enviar evento de teste” e veja o evento chegar. Depois apague o código.</li>
          </ol>
        </details>
      </div>
      <div className="card space-y-3 p-5">
        <h2 className="text-sm font-semibold">Envios recentes</h2>
        <p className="text-xs text-muted">Últimos 30 dias: <b className="text-ink">{st.sent30}</b> aceitos pela Meta{st.failed30 ? <> · <b className="text-bad">{st.failed30}</b> recusados</> : null}</p>
        {st.recent.length === 0 ? <p className="text-sm text-muted">Nenhum evento enviado ainda.</p> : (
          <ul className="divide-y divide-line text-sm">
            {st.recent.map((e, i) => (
              <li key={i} className="py-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate"><span className="font-medium">{EVENT_LABEL[e.event] ?? e.event}</span> · <span className="text-muted">{e.who}</span>{e.test ? <span className="text-muted"> · teste</span> : null}</span>
                  <span className={`chip shrink-0 ${e.ok ? "bg-ok-soft text-green-800" : "bg-bad-soft text-bad"}`}>{e.ok ? "enviado" : "recusado"}</span>
                </div>
                <div className="text-xs text-muted">{new Date(e.at).toLocaleString("pt-BR", { timeZone: "America/Fortaleza", dateStyle: "short", timeStyle: "short" })}{e.error ? ` · ${e.error}` : ""}</div>
              </li>
            ))}
          </ul>
        )}
        <p className="text-xs text-muted">A origem de cada lead (anúncio, Instagram, orgânico) aparece na conversa, na ficha do cliente e em Relatórios → Origem dos leads.</p>
      </div>
    </section>
  );
}
