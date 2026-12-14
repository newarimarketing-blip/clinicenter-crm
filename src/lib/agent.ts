import type Anthropic from "@anthropic-ai/sdk";
import { sendMetaEvent } from "./tracking";
import { z } from "zod";
import { admin } from "./supabase-admin";
import { anthropic, MODEL_AGENT, type ChatTurn } from "./llm";
import { sendText, typingDelay } from "./evolution";
import { splitMessage } from "./split";
import { DEFAULT_SCRIPT } from "./default-script";
import { CLINIC, factsBlock, STAGES } from "./clinic-config";
import { activeAppointment, cancelById, cancelLatest, confirmAppointment, createAppointment, freeSlots, resolveSlot, upcomingAppointments } from "./agenda";
import { areasBlock, areasSentence, getClinicSettings, guidanceBlock, scopeForAgent, type ClinicSettings } from "./clinic-settings";
import { advanceStage, logEvent, updateLead } from "./leads";
import { fmtDateTime, todayLabel } from "./time";
import { absenceNotices } from "./absences";
import { closeWaitlist, declineOffer, joinWaitlist, pendingOffer, waitingCount } from "./waitlist";
import type { Lead, Message } from "./types";

const HISTORY_LIMIT = 40;
const MAX_STEPS = 6;
type ToolDef = { type: "function"; function: { name: string; description: string; parameters: Record<string, unknown> } };
const buildTools = (keys: [string, ...string[]], specialties: string[]): ToolDef[] => [
  {
    type: "function",
    function: {
      name: "consultar_horarios",
      description: "Consulta a agenda REAL do profissional. Chame sempre antes de citar qualquer data ou horário. Devolve startTime/endTime/label; apresente até 3 opções exatamente como vierem (o label já traz o período: manhã, tarde ou noite).",
      parameters: {
        type: "object",
        properties: {
          calendar_hint: { type: "string", enum: keys },
          periodo: { type: "string", enum: ["manha", "tarde", "noite"], description: "Só se o paciente indicar preferência (manhã até 11:59, tarde 12h–17:59, noite a partir das 18h)" },
          dia_semana: { type: "string", enum: ["segunda", "terca", "quarta", "quinta", "sexta", "sabado"], description: "Só se o paciente indicar o dia" },
          janela_dias: { type: "integer", description: "Padrão 14. Use 30 quando o paciente recusar as opções." },
        },
        required: ["calendar_hint"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "agendar_consulta",
      description: "Cria o agendamento. Só depois de o paciente escolher o horário e informar o nome do paciente. startTime deve ser exatamente um startTime devolvido por consultar_horarios.",
      parameters: {
        type: "object",
        properties: {
          calendar_hint: { type: "string", enum: keys },
          startTime: { type: "string" },
          nome_paciente: { type: "string", description: "Nome completo de quem será atendido (na pediatria, a CRIANÇA)" },
          nome_responsavel: { type: "string", description: "Pediatria: nome completo do responsável pela criança (obrigatório). Outras áreas: só se o paciente for menor ou outra pessoa." },
          data_nascimento: { type: "string", description: "Data de nascimento do paciente, AAAA-MM-DD, se souber (na pediatria, pergunte)" },
          email: { type: "string" },
        },
        required: ["calendar_hint", "startTime", "nome_paciente"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "cancelar_consulta",
      description: "Cancela a consulta ativa do paciente. Só com confirmação clara.",
      parameters: { type: "object", properties: { calendar_hint: { type: "string", enum: keys }, nome_paciente: { type: "string", description: "Qual paciente do contato (se houver mais de um)" } }, required: [] },
    },
  },
  {
    type: "function",
    function: {
      name: "reagendar_consulta",
      description: "Move a consulta ativa para um novo horário já escolhido (de consultar_horarios).",
      parameters: {
        type: "object",
        properties: { calendar_hint: { type: "string", enum: keys }, startTime: { type: "string" }, nome_paciente: { type: "string", description: "Qual paciente do contato (obrigatório se o contato tiver mais de um paciente)" } },
        required: ["calendar_hint", "startTime"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "confirmar_consulta",
      description: "Registra que o paciente CONFIRMOU presença na consulta já marcada (ex.: respondeu 'sim', 'confirmo', 'estarei lá' ao lembrete). Não use para agendar.",
      parameters: { type: "object", properties: { calendar_hint: { type: "string", enum: keys } }, required: [] },
    },
  },
  {
    type: "function",
    function: {
      name: "entrar_lista_espera",
      description: "Guarda o pedido de horário do paciente quando NÃO há vaga que sirva (consultar_horarios vazio ou ele recusou todas as opções). Se uma vaga abrir (cancelamento), o sistema avisa o paciente por WhatsApp. Só chame depois de o paciente concordar em ficar na lista.",
      parameters: {
        type: "object",
        properties: {
          calendar_hint: { type: "string", enum: keys },
          periodo: { type: "string", enum: ["manha", "tarde", "noite"], description: "Só se o paciente indicar período preferido" },
          dia_semana: { type: "string", enum: ["segunda", "terca", "quarta", "quinta", "sexta", "sabado"], description: "Só se o paciente indicar dia preferido" },
          observacao: { type: "string", description: "Detalhe do pedido (ex.: 'só depois das 17h')" },
        },
        required: ["calendar_hint"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "recusar_vaga_lista_espera",
      description: "O paciente NÃO quer a vaga que você ofereceu da lista de espera. sair_da_lista=true se ele não quiser mais esperar; false se quiser continuar aguardando outra vaga.",
      parameters: { type: "object", properties: { sair_da_lista: { type: "boolean" } }, required: ["sair_da_lista"] },
    },
  },
  {
    type: "function",
    function: {
      name: "atualizar_lead",
      description: "Registra no CRM o que você descobriu sobre o lead. Chame assim que souber algo novo, sem avisar o paciente. score: 0-100 (0-30 só curiosidade, 31-60 interesse real, 61-100 pronto para agendar).",
      parameters: {
        type: "object",
        properties: {
          specialty: { type: "string", enum: specialties },
          insurance: { type: "string", description: "Nome do convênio ou 'particular'" },
          patient_name: { type: "string" },
          stage: { type: "string", enum: [...STAGES] },
          score: { type: "integer" },
          intent: { type: "string", description: "Resumo de uma linha do que o lead quer" },
          lost_reason: { type: "string", description: "Só se stage = perdido: preço, convênio, horário, sem resposta, outro" },
        },
        required: [],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "transferir_humano",
      description: "Passa a conversa para a equipe e pausa a IA. Use em financeiro (boleto/reembolso), reclamação, pedido de atendente ou assunto clínico sensível.",
      parameters: { type: "object", properties: { motivo: { type: "string" } }, required: ["motivo"] },
    },
  },
];

const updateSchema = z.object({
  specialty: z.string().max(60).optional(),
  insurance: z.string().optional(),
  patient_name: z.string().optional(),
  stage: z.enum(STAGES).optional(),
  score: z.number().int().min(0).max(100).optional(),
  intent: z.string().optional(),
  lost_reason: z.string().optional(),
});

export async function activeScript(): Promise<{ id: string | null; prompt: string }> {
  const { data } = await admin().from("script_versions").select("id,prompt").eq("status", "ativa").maybeSingle();
  return data ? { id: data.id, prompt: data.prompt } : { id: null, prompt: DEFAULT_SCRIPT };
}

async function alertTeam(text: string) {
  const to = process.env.TEAM_ALERT_NUMBER;
  if (to) await sendText(to, text, 500).catch(() => {});
}

type Ctx = { lead: Lead; handoff: boolean; cfg: ClinicSettings };

/** "88 99660-8355" -> "5588996608355" */
const waNumber = (v: string) => { const d = v.replace(/\D/g, ""); return d.length === 10 || d.length === 11 ? `55${d}` : d; };

async function runTool(name: string, rawArgs: string, ctx: Ctx): Promise<unknown> {
  const args = JSON.parse(rawArgs || "{}");
  const p = args.calendar_hint ? ctx.cfg.professionals.find((x) => x.key === args.calendar_hint) : undefined;

  switch (name) {
    case "consultar_horarios": {
      if (!p) return { erro: "calendar_hint inválido" };
      const slots = await freeSlots(p, { janelaDias: args.janela_dias, periodo: args.periodo, dia_semana: args.dia_semana, forAgent: true }, 6);
      if (slots.length) ctx.lead = await advanceStage(ctx.lead, "horario_oferecido");
      // parte da agenda pode estar travada para a IA: nesses horários quem marca é a equipe
      const { listAiBlocks, describeBlock } = await import("./aiblocks");
      const blocked = (await listAiBlocks(p.key)).rows;
      const equipe = blocked.length
        ? {
            agenda_com_equipe: blocked.map(describeBlock),
            observacao: "Nesses dias/turnos a agenda deste profissional é marcada só pela equipe da clínica. Não ofereça nem invente horários nesses períodos. Se o paciente quiser exatamente um deles (ou nada do que você ofereceu servir), diga com gentileza que para esse horário a equipe vai cuidar do agendamento e chame encaminhar_recepcao (se existir) ou transferir_humano.",
          }
        : {};
      // a contagem de vagas é só para a equipe: a Marcelia não usa isso para pressionar o paciente
      return slots.length
        ? { profissional: p.name, horarios: slots.map(({ startTime, endTime, label }) => ({ startTime, endTime, label })), ...equipe }
        : { profissional: p.name, horarios: [], aviso: "sem vagas na janela; tente janela_dias maior ou outro profissional", ...equipe };
    }
    case "agendar_consulta": {
      if (!p) return { erro: "calendar_hint inválido" };
      const patient = String(args.nome_paciente ?? "").trim();
      if (patient.length < 2) return { erro: "informe nome_paciente (para quem é a consulta)" };
      const responsible = String(args.nome_responsavel ?? "").trim();
      const { needsGuardian } = await import("./patients");
      if (needsGuardian(p.specialty) && responsible.length < 3)
        return { erro: "pediatria: antes de agendar, pergunte o nome completo do responsável pela criança e envie em nome_responsavel (nome_paciente é o nome da criança)" };
      const existing = await activeAppointment(ctx.lead.id, p.key, patient);
      if (existing) return { erro: `${patient} já tem consulta com ${existing.professional} em ${fmtDateTime(existing.starts_at)}; pergunte se quer manter ou reagendar (use reagendar_consulta)` };
      const slot = await resolveSlot(p, args.startTime, true);
      if (!slot) return { erro: "horário indisponível; chame consultar_horarios de novo" };
      const appt = await createAppointment({ leadId: ctx.lead.id, patient, phone: ctx.lead.phone, p, slot, responsible: responsible || null, birthDate: args.data_nascimento ?? null });
      if (responsible) ctx.lead = await updateLead(ctx.lead, { responsible_name: responsible }).catch(() => ctx.lead); // sem a migração 014 apenas não grava
      ctx.lead = await updateLead(ctx.lead, { patient_name: patient, email: args.email ?? ctx.lead.email, specialty: p.specialty, stage: "agendado", score: 100 });
      await logEvent(ctx.lead.id, "appointment_created", { id: appt.id, starts_at: slot.startTime, professional: p.name });
      await closeWaitlist(ctx.lead.id, p.key, "agendado").catch(() => {}); // saiu da fila: conseguiu horário
      await sendMetaEvent(ctx.lead.id, "Schedule", { eventId: `Schedule-${appt.id}`, custom: { profissional: p.name, especialidade: p.specialty, por: "marcelia" } }).catch(() => {});
      await alertTeam(`✅ Consulta agendada\n${patient} — ${p.name}\n${slot.label}\nwa.me/${ctx.lead.phone}`);
      return { ok: true, profissional: p.name, horario: slot.label };
    }
    case "cancelar_consulta": {
      const appt = await cancelLatest(ctx.lead.id, args.calendar_hint, args.nome_paciente);
      if (!appt) return { erro: "nenhuma consulta ativa encontrada" };
      await logEvent(ctx.lead.id, "appointment_cancelled", { id: appt.id });
      ctx.lead = await updateLead(ctx.lead, { stage: "qualificado" });
      return { ok: true, profissional: appt.professional };
    }
    case "reagendar_consulta": {
      if (!p) return { erro: "calendar_hint inválido" };
      const old = await activeAppointment(ctx.lead.id, p.key, args.nome_paciente);
      if (!old) return { erro: "nenhuma consulta ativa para reagendar" + (args.nome_paciente ? ` de ${args.nome_paciente}` : "") };
      const slot = await resolveSlot(p, args.startTime, true);
      if (!slot) return { erro: "horário indisponível; chame consultar_horarios de novo" };
      // cria o novo ANTES de cancelar o antigo: se falhar, o paciente não fica sem consulta
      await createAppointment({ leadId: ctx.lead.id, patient: old.patient_name ?? args.nome_paciente ?? ctx.lead.patient_name ?? ctx.lead.name ?? "Paciente", phone: ctx.lead.phone, p, slot });
      await cancelById(old, "remarcado"); // o horário antigo volta para a agenda
      await logEvent(ctx.lead.id, "appointment_rescheduled", { from: old.starts_at, to: slot.startTime });
      return { ok: true, profissional: p.name, horario: slot.label };
    }
    case "confirmar_consulta": {
      const appt = await confirmAppointment(ctx.lead.id, args.calendar_hint);
      if (!appt) return { erro: "nenhuma consulta ativa para confirmar" };
      await logEvent(ctx.lead.id, "appointment_confirmed", { id: appt.id, starts_at: appt.starts_at });
      return { ok: true, profissional: appt.professional, horario: fmtDateTime(appt.starts_at) };
    }
    case "entrar_lista_espera": {
      if (!p) return { erro: "calendar_hint inválido" };
      await joinWaitlist(ctx.lead.id, p.key, args.periodo, args.dia_semana, args.observacao);
      await logEvent(ctx.lead.id, "waitlist_joined", { professional: p.name, periodo: args.periodo ?? null, dia_semana: args.dia_semana ?? null });
      await alertTeam(`📋 Lista de espera\n${ctx.lead.patient_name ?? ctx.lead.name ?? ""} — ${p.name}${args.dia_semana ? ` (${args.dia_semana})` : ""}${args.periodo ? ` (${args.periodo})` : ""}\nwa.me/${ctx.lead.phone}`);
      return { ok: true, profissional: p.name };
    }
    case "recusar_vaga_lista_espera": {
      await declineOffer(ctx.lead.id, Boolean(args.sair_da_lista));
      return { ok: true };
    }
    case "atualizar_lead": {
      const patch = updateSchema.parse(args);
      // o modelo não pode pular para "agendado" (só agendar_consulta faz isso)
      if (patch.stage === "agendado" || patch.stage === "compareceu") delete patch.stage;
      ctx.lead = await updateLead(ctx.lead, patch);
      return { ok: true };
    }
    case "encaminhar_recepcao": {
      // modo "só alguns profissionais": outras áreas vão para a recepção, sem pausar a Marcelia
      const ref = ctx.cfg.aiScope.referral;
      if (!ref?.phone) return { erro: "sem número de encaminhamento; use transferir_humano" };
      await logEvent(ctx.lead.id, "referred", { area: args.area, to: ref.name });
      const patient = ctx.lead.patient_name ?? ctx.lead.name ?? "Paciente";
      await sendText(
        waNumber(ref.phone),
        `📋 Novo contato encaminhado pela Marcelia\n${patient} — wa.me/${ctx.lead.phone}\nProcura: ${args.area}${args.detalhe ? `\nDetalhe: ${args.detalhe}` : ""}`,
        500,
      ).catch(() => {});
      return { ok: true, diga_ao_paciente: `quem cuida disso é a ${ref.name}, da recepção da Clinicenter, pelo WhatsApp ${ref.phone}`, observacao: "a recepção já foi avisada deste contato" };
    }
    case "transferir_humano": {
      const until = new Date(Date.now() + CLINIC.humanPauseHours * 3600e3).toISOString();
      ctx.lead = await updateLead(ctx.lead, { ai_paused_until: until });
      await logEvent(ctx.lead.id, "handoff", { motivo: args.motivo });
      await alertTeam(`🙋 Atendimento humano solicitado\n${ctx.lead.name ?? ""} wa.me/${ctx.lead.phone}\nMotivo: ${args.motivo}`);
      ctx.handoff = true;
      return { ok: true };
    }
    default:
      return { erro: `ferramenta desconhecida: ${name}` };
  }
}

/** Mensagem só de cumprimento ("oi", "boa tarde", "olá, tudo bem?"): a saudação é montada em código, sem depender do modelo. */
export function isGreetingOnly(text: string): boolean {
  const t = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z\s]/g, " ").replace(/\s+/g, " ").trim();
  if (!t || t.length > 40) return false;
  return /^(oi+|oie+|ola+|opa|e ai|eae|hey|hello|bom dia|boa tarde|boa noite|bom diaa*|boa tardee*|boa noitee*)( tudo bem| td bem| tudo bom)?( com voces| com vc)?$/.test(t);
}

function periodGreeting(): string {
  const h = Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Fortaleza", hour: "numeric", hour12: false }).format(new Date())) % 24;
  return h < 12 ? "Bom dia" : h < 18 ? "Boa tarde" : "Boa noite";
}

/** Primeiro nome do WhatsApp, só se parecer um nome de verdade ("Maria Clara" -> "Maria"; "~Mãe do Pedro 💙" -> ""). */
function firstName(raw: string | null): string {
  const w = (raw ?? "").replace(/[^\p{L}\s'-]/gu, " ").trim().split(/\s+/)[0] ?? "";
  if (w.length < 2 || w.length > 20 || /^(dr|dra|sr|sra|mae|mãe|pai|tia|tio|wpp|whats|prof|ocupado|clinica|clínica|loja|empresa)$/i.test(w)) return "";
  return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
}

const pick = <T,>(xs: T[]): T => xs[Math.floor(Math.random() * xs.length)];

/**
 * Abertura humana para quando o paciente só cumprimenta ("oi", "bom dia"): duas mensagens curtas,
 * com o nome quando houver e frases que variam, para não soar como robô.
 * Cada parte vira uma mensagem separada no WhatsApp.
 */
function humanGreeting(cfg: ClinicSettings, leadName: string | null): string[] {
  const g = periodGreeting();
  const n = firstName(leadName);
  const hi = n ? `${g}, ${n}!` : `${g}!`;
  const areas = [...new Set(cfg.professionals.map((p) => p.specialty.trim().toLowerCase()))];
  const intro = pick([
    `${hi} Tudo bem? Aqui é a Marcelia, da Clinicenter 😊`,
    `${hi} Que bom receber sua mensagem. Eu sou a Marcelia, da Clinicenter 😊`,
    `${n ? `Olá, ${n}` : "Olá"}, ${g.toLowerCase()}! Eu sou a Marcelia e vou te atender aqui na Clinicenter 😊`,
  ]);
  if (areas.length === 1) {
    const a = areas[0];
    const kids = a === "pediatria";
    return [
      intro,
      pick(
        kids
          ? [
              "Me conta, como posso te ajudar? Se for para marcar uma consulta para o seu pequeno com a nossa pediatra, eu já vejo os horários pra você.",
              "É para agendar uma consulta de pediatria? Me fala um pouquinho de quem vai ser atendido que eu te ajudo a achar o melhor horário.",
              "Em que posso te ajudar hoje? Se for consulta com a nossa pediatra, eu cuido de tudo por aqui.",
            ]
          : [
              `Me conta, como posso te ajudar? Se for para marcar uma consulta de ${a}, eu já vejo os horários pra você.`,
              `Em que posso te ajudar hoje? Se for consulta de ${a}, eu cuido de tudo por aqui.`,
            ],
      ),
    ];
  }
  return [
    intro,
    pick([
      `Me conta, como posso te ajudar hoje? Aqui a gente atende ${areasSentence(cfg).replace(" ou ", " e ").toLowerCase()}.`,
      `Em que posso te ajudar? Se quiser, me diz qual especialidade você procura (${areasSentence(cfg).toLowerCase()}) que eu já vejo os horários.`,
    ]),
  ];
}

/** Histórico no formato da Anthropic: papéis alternados e começando pelo paciente. */
function toChat(history: Message[]): ChatTurn[] {
  const out: ChatTurn[] = [];
  for (const m of history) {
    const role = m.role === "lead" ? "user" : "assistant";
    const text = m.role === "humano" ? `[equipe da clínica] ${m.content}` : m.content;
    const last = out[out.length - 1];
    if (last && last.role === role) last.content += `\n${text}`;
    else out.push({ role, content: text });
  }
  if (out[0]?.role === "assistant") out.unshift({ role: "user", content: "(início da conversa)" });
  if (out[out.length - 1]?.role === "assistant") out.push({ role: "user", content: "(o paciente ainda não respondeu; continue de onde parou só se fizer sentido)" });
  return out;
}

/** Uma única chamada de agente por rodada: responde, classifica o lead e agenda via tools. */
export async function runAgent(leadId: string): Promise<void> {
  const db = admin();
  const { data: leadRow } = await db.from("leads").select("*").eq("id", leadId).single();
  const { data: hist } = await db.from("messages").select("*").eq("lead_id", leadId).order("created_at", { ascending: false }).limit(HISTORY_LIMIT);
  const history = ((hist ?? []) as Message[]).reverse();
  const script = await activeScript();

  // preços, grades e convênios editados no CRM; no modo "selecionados" só os profissionais escolhidos no Painel
  const cfg = scopeForAgent(await getClinicSettings());
  const ctx: Ctx = { lead: leadRow as Lead, handoff: false, cfg };
  const lead = ctx.lead;
  const system =
    `${script.prompt}\n\n${factsBlock(todayLabel(), cfg)}${guidanceBlock(cfg)}\n\n# CONTEXTO DO LEAD (CRM)\n` +
    `Nome no WhatsApp: ${lead.name ?? "?"} | Paciente: ${lead.patient_name ?? "?"} | Especialidade: ${lead.specialty ?? "?"} | Convênio: ${lead.insurance ?? "?"} | Etapa: ${lead.stage}\n` +
    `Se o paciente pedir para não receber mais mensagens ou disser que não tem interesse, agradeça com educação, registre stage=perdido com lost_reason "pediu para parar" e não insista.\n\n` +
    `# REGRAS DE AGENDAMENTO (valem sempre)\n` +
    `- A escolha de horário vale pela ÚLTIMA mensagem do paciente. Interprete pedidos informais ("dia 28 às 15", "28/10, 15hr" = 15:00) e ligue-os ao startTime exato devolvido pela última consultar_horarios. Se houver dúvida real entre dois horários, pergunte qual.\n` +
    `- Escolhido o horário e sabendo o nome do paciente, chame agendar_consulta NA HORA. O e-mail é opcional: nunca peça e-mail antes de tentar agendar (se quiser, peça depois de agendado).\n` +
    `- Nunca diga que um horário está disponível/confirmado sem ter chamado consultar_horarios ou agendar_consulta nesta mesma rodada.\n` +
    `- Se o horário escolhido não estiver mais livre, diga com clareza que ele acabou de ser ocupado e ofereça só as opções novas e atuais (nunca repita a lista antiga nem a mesma pergunta duas vezes seguidas).\n` +
    `- Se o paciente responder "pode ser", "ok" ou "sim" a UMA proposta sua de horário, agende exatamente esse horário.\n` +
    `- LISTA DE ESPERA: se não houver horário que sirva (consultar_horarios vazio, ou o paciente recusou todas as opções e ainda quer outro dia/período), diga com clareza que não há vaga agora e ofereça colocá-lo na lista de espera: "se alguma vaga abrir, eu te aviso por aqui". Só depois do "sim" chame entrar_lista_espera (com o período/dia que ele quis). Não prometa vaga nem horário.\n` +
    `- Só chame cancelar_consulta depois que o paciente disser claramente, nesta conversa, que quer cancelar (e, havendo mais de uma consulta, qual delas). Na dúvida, pergunte antes; nunca cancele por iniciativa própria.`;

  const upcoming = await upcomingAppointments(leadId);
  // o mesmo WhatsApp pode ter vários pacientes (ex.: mãe com dois filhos)
  const { listPatients } = await import("./patients");
  const pats = await listPatients(leadId).catch(() => []);
  const patientsBlock =
    `\n\n# PACIENTES DESTE WHATSAPP\n` +
    (pats.length ? `Já cadastrados: ${pats.map((x) => x.name).join(", ")}.\n` : "Nenhum paciente cadastrado ainda.\n") +
    `Um mesmo número pode ser de vários pacientes (ex.: a mãe agendando para mais de um filho). Ao agendar, confirme para qual paciente é a consulta${pats.length > 1 ? " (pergunte se não estiver claro)" : ""}; se for alguém novo, peça o nome completo dele. Passe sempre nome_paciente em agendar_consulta, e em reagendar/cancelar quando o contato tiver mais de um paciente. Duas consultas no mesmo dia para pacientes diferentes deste número são normais.` +
    `\nPEDIATRIA (a paciente é a criança): antes de agendar, tenha o nome completo da criança, o nome completo do responsável e, de preferência, a data de nascimento da criança. Peça com naturalidade, uma coisa por vez (ex.: "Qual o nome completo do seu pequeno?" e "E o seu nome completo, como responsável?"). Envie nome_paciente = criança e nome_responsavel = responsável.` +
    (lead.responsible_name ? `\nResponsável já cadastrado neste WhatsApp: ${lead.responsible_name} (confirme se é a mesma pessoa).` : "");
  const apptBlock = upcoming.length
    ? `\n\n# CONSULTAS MARCADAS DESTE PACIENTE\n${upcoming.map((a) => `- ${a.patient_name ? `${a.patient_name} com ` : ""}${a.professional} (calendar_hint="${a.calendar_hint}"): ${fmtDateTime(a.starts_at)}${a.confirmed_at ? " — presença já confirmada" : a.reminder_sent_at ? " — lembrete enviado, aguardando confirmação" : ""}`).join("\n")}\n` +
      `Se o paciente confirmar presença (sim, confirmo, estarei lá): chame confirmar_consulta e agradeça em uma frase, sem repetir tudo.\n` +
      `Se disser que NÃO pode ir ou pedir outro horário: seja acolhedora, chame consultar_horarios, ofereça até 3 opções e, quando escolher, use reagendar_consulta (o horário antigo volta sozinho para a agenda). Se desistir de vez, use cancelar_consulta e deixe a porta aberta para voltar.`
    : "";

  const offer = await pendingOffer(leadId).catch(() => null);
  const offerProf = offer ? cfg.professionals.find((x) => x.key === offer.professional_key) : undefined;
  const offerBlock = offer && offerProf
    ? `\n\n# VAGA OFERECIDA DA LISTA DE ESPERA (aguardando resposta)\nVocê acabou de avisar este paciente que abriu uma vaga com ${offerProf.name} (calendar_hint="${offerProf.key}") em ${fmtDateTime(offer.startTime)} — startTime exato: ${offer.startTime}.\n` +
      `Se ele aceitar (sim, quero, pode marcar, fechado): chame agendar_consulta com esse startTime (se ainda não souber o nome do paciente, peça só o nome antes). Se a vaga já tiver sido ocupada, avise e ofereça as opções atuais.\n` +
      `Se recusar ou disser que não serve: chame recusar_vaga_lista_espera (sair_da_lista=true só se ele não quiser mais esperar) e agradeça com carinho.`
    : "";
  const waiting = !offer ? await waitingCount(leadId).catch(() => []) : [];
  const waitBlock = waiting.length
    ? `\n\n# LISTA DE ESPERA\nEste paciente já está na lista de espera de: ${waiting.map((w) => cfg.professionals.find((x) => x.key === w.professional_key)?.name ?? w.professional_key).join(", ")}. Se perguntar, diga que está na lista e será avisado assim que surgir vaga; não peça para entrar de novo.`
    : "";

  const notices = await absenceNotices(leadId).catch(() => []);
  const absenceBlock = notices.length
    ? `\n\n# AVISO DE FALTA DO PROFISSIONAL\nA clínica já avisou este paciente por WhatsApp que ${notices.map((n) => `${n.professional} não poderá atender em ${fmtDateTime(n.starts_at)} (consulta desmarcada)`).join("; ")}. ` +
      `Se ele responder: acolha, peça desculpas pelo transtorno, chame consultar_horarios (calendar_hint do mesmo profissional, ou outro se ele preferir) e ofereça até 3 opções; quando escolher, use agendar_consulta. Não diga que a consulta antiga continua marcada.`
    : "";

  const keys = (cfg.professionals.length ? cfg.professionals.map((p) => p.key) : ["nenhum"]) as [string, ...string[]];
  const tools: Anthropic.Tool[] = buildTools(keys, [...cfg.specialties, "outra"]).map((t) => ({
    name: t.function.name,
    description: t.function.description,
    input_schema: t.function.parameters as Anthropic.Tool.InputSchema,
  }));
  const referral = cfg.focused ? cfg.aiScope.referral : undefined;
  if (referral?.phone)
    tools.push({
      name: "encaminhar_recepcao",
      description: "Encaminha para a recepção um paciente que procura uma especialidade/profissional fora do atendimento automático atual. Avisa a recepção com o contato do paciente e devolve o que dizer a ele.",
      input_schema: { type: "object", properties: { area: { type: "string", description: "o que o paciente procura (ex.: nutrição, psicologia, Dr. Gledson)" }, detalhe: { type: "string", description: "resumo curto do pedido, se houver" } }, required: ["area"] },
    });
  // Áreas atuais ficam no FIM do prompt (maior peso) e valem mesmo que o histórico tenha listado outras áreas.
  const single = new Set(cfg.professionals.map((p) => p.specialty.trim().toLowerCase())).size === 1;
  const askArea = single ? `Posso te ajudar a agendar uma consulta de ${areasSentence(cfg)}?` : `Em qual área você precisa de ajuda: ${areasSentence(cfg)}?`;
  const focusBlock = cfg.focused
    ? `\n\n# ATENDIMENTO AUTOMÁTICO RESTRITO (decisão da clínica, vale agora)\nNeste momento você só oferece e agenda: ${cfg.professionals.map((p) => `${p.name} (${p.specialty})`).join("; ")}. ` +
      (referral?.phone
        ? `Se o paciente procurar outra especialidade ou outro profissional (ou quiser remarcar uma consulta com quem não está nesta lista): chame encaminhar_recepcao com a área e responda com carinho, em 1 ou 2 frases, que quem cuida desse atendimento é a ${referral.name}, da nossa recepção, pelo WhatsApp ${referral.phone}, e que ela já foi avisada e pode chamá-lo também. Não ofereça horários de outras áreas nem cite outros profissionais, não diga que a clínica não tem a especialidade e continue disponível caso ele também precise de ${[...new Set(cfg.professionals.map((p) => p.specialty))].join("/")}. Não use transferir_humano para esse caso.`
        : `Se o paciente pedir outra especialidade ou outro profissional (ou quiser remarcar uma consulta com quem não está nesta lista), diga com gentileza que para esse atendimento a equipe da Clinicenter vai falar com ele pessoalmente por aqui em breve, chame transferir_humano com o motivo (ex.: "quer fisioterapia") e não ofereça horários nem cite outros profissionais. Nunca diga que a clínica não tem a especialidade.`)
    : "";
  const areasPrompt =
    focusBlock +
    `\n\n# ÁREAS ATENDIDAS HOJE (fonte de verdade para saudação e triagem)\n${areasBlock(cfg)}\n` +
    `BOAS-VINDAS: na primeira resposta de uma conversa (ou quando o paciente voltar só cumprimentando), seja calorosa como uma boa recepcionista: cumprimente (bom dia/boa tarde/boa noite), use o primeiro nome se souber, apresente-se como Marcelia da Clinicenter e pergunte como pode ajudar, citando de forma natural o que a clínica atende agora (${askArea.replace(/\?$/, "")}). Fale como gente, não como menu; mensagens curtas, sem listas. ` +
    `Na saudação cite SOMENTE as especialidades, nunca o nome de nenhum profissional (os nomes só aparecem depois, ao oferecer horários). Só pule a lista se a mensagem do paciente já disser a especialidade desejada. ` +
    `Esta lista é a ÚNICA válida agora: ignore listas diferentes que apareçam em mensagens anteriores desta conversa ou no roteiro, pois a clínica atualizou suas áreas.`;
  const systemPrompt = system + patientsBlock + apptBlock + absenceBlock + offerBlock + waitBlock + areasPrompt;
  const messages: Anthropic.MessageParam[] = toChat(history);
  // Saudação determinística: só especialidades ativas, nunca nomes de profissionais (vale para lead novo ou antigo).
  const lastIn = [...history].reverse().find((m) => m.role === "lead")?.content ?? "";
  let reply = "";
  let parts: string[] | null = null; // abertura humana: mensagens separadas
  if (isGreetingOnly(lastIn) && cfg.professionals.length) {
    parts = humanGreeting(cfg, lead.name);
    if (upcoming.length) parts.push(`Se for sobre a sua consulta com ${upcoming[0].professional} (${fmtDateTime(upcoming[0].starts_at)}), é só me dizer.`);
    reply = parts.join("\n\n");
  }

  for (let step = 0; !reply && step < MAX_STEPS; step++) {
    const res = await anthropic().messages.create({
      model: MODEL_AGENT(),
      max_tokens: 8000,
      output_config: { effort: "medium" },
      system: systemPrompt,
      tools,
      messages,
    });
    const calls = res.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
    if (res.stop_reason === "max_tokens") throw new Error("resposta da IA cortada pelo limite de tokens");
    if (!calls.length) {
      reply = res.content.filter((b): b is Anthropic.TextBlock => b.type === "text").map((b) => b.text).join("\n").trim();
      break;
    }
    messages.push({ role: "assistant", content: res.content });
    // ferramentas independentes rodam em paralelo
    const results = await Promise.all(
      calls.map(async (tc) => {
        try {
          return { id: tc.id, out: await runTool(tc.name, JSON.stringify(tc.input ?? {}), ctx) };
        } catch (e) {
          await logEvent(leadId, "tool_error", { tool: tc.name, error: String(e) });
          return { id: tc.id, out: { erro: "falha ao executar; tente novamente ou transfira para humano" } };
        }
      }),
    );
    messages.push({ role: "user", content: results.map((r) => ({ type: "tool_result" as const, tool_use_id: r.id, content: JSON.stringify(r.out) })) });
  }

  if (!reply) throw new Error("agente sem resposta final");

  for (const part of parts ?? splitMessage(reply)) {
    const waId = await sendText(lead.phone, part, typingDelay(part));
    await db.from("messages").insert({ lead_id: leadId, role: "ia", content: part, wa_id: waId ?? null, processed: true, script_version_id: script.id });
  }
}
