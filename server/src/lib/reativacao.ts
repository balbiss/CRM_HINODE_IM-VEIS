import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import type { Server as SocketServer } from 'socket.io';
import { db } from '../db/client.js';
import { agentesIa, colunasKanban, imobiliarias, imoveis, leads, mensagensWhatsapp, perfis, sessoesWhatsapp } from '../db/schema.js';
import { renderTemplate } from './followup.js';
import { notificar } from './notificar.js';
import { isBusinessHoursOpen } from './schedule.js';
import { registrarEvento } from './eventos.js';
import { resolverChatId } from './waha.js';
import { presencaNoNumero } from './whatsappOficial.js';
import { imoveisParaIa } from './catalogoIa.js';
import { corteDoDia } from './roletaOka.js';
import {
  configIa, enviarPelaIa, enviarFotoPelaIa, fichaImovel, dormir, tempoDigitacao, baloesDe,
} from './agenteIa.js';

/* Reativação das Rebatidas (pedido do dono 08/12).
 * A IA chama, devagar e por um número SEPARADO (se o número for bloqueado, o central segue no ar),
 * leads parados no bolsão. A 1ª mensagem sai daqui (texto variado + empreendimento em destaque com
 * fotos); a partir da resposta do cliente — texto ou áudio, que já é transcrito no webhook — é o
 * MESMO atendimento do Agente de IA (lib/agenteIa.ts), com o prompt e as perguntas da reativação.
 * Resultado:
 *  - conversou e qualificou / pediu gente / limite → roleta normal + etiqueta "Reativado pela IA"
 *  - não respondeu em X horas → volta pro bolsão (descarte "Sem Resposta"), só tenta de novo em 90 dias
 *  - sem interesse → bolsão com descarte "Sem Interesse"
 *  - "pare", "não me mande mais" → Descadastrar */

type Config = typeof agentesIa.$inferSelect;
type Lead = typeof leads.$inferSelect;

export const STATUS_REATIVACAO = ['aguardando', 'respondeu', 'roleta', 'sem_interesse', 'sem_resposta', 'parou_de_responder', 'descadastrou', 'desqualificado', 'sem_whatsapp', 'erro'] as const;
export type StatusReativacao = typeof STATUS_REATIVACAO[number];

export const reativando = (lead: Pick<Lead, 'reativacaoStatus'>) =>
  lead.reativacaoStatus === 'aguardando' || lead.reativacaoStatus === 'respondeu';

/** Cliente pediu pra não receber mais mensagem. Palavra solta ("pare", "sair") só vale em mensagem
 *  curta ("quero sair do aluguel" não é pedido de descadastro). */
export function PEDIU_SAIR(texto: string) {
  const t = texto.replace(/\[áudio\]:\s*/gi, '').trim();
  // a mensagem inteira é só a palavra ("para quando seria a visita?" não é pedido pra parar)
  if (/^(pare|para|parar|sair|stop|chega|cancela|cancelar|remover?)[\s!.]*(por favor|pfv|pf)?[\s!.]*$/i.test(t)) return true;
  return /(n[aã]o (me )?(mand|envi|cham|perturb|incomod)\w* mais|n[aã]o quero (mais )?(receber|mensage)|me (tira|tire|remove|remova|exclui)\w* (da|dessa|desta) lista|descadastr|para de me (mandar|chamar))/i.test(t);
}

export const MENSAGENS_PADRAO = [
  'Oi {nome}, tudo bem? Aqui é a {agente}, da {imobiliaria} 😊\n\nUm tempo atrás você procurou imóvel com a gente. Ainda está procurando?',
  'Olá {nome}! Sou a {agente}, da {imobiliaria}.\n\nVi aqui que você chegou a se interessar por um imóvel com a gente. Ainda tem interesse?',
  'Oi {nome}, aqui é a {agente} da {imobiliaria}! Passando pra saber se você ainda está em busca de um imóvel 🏡\n\nSe estiver, te ajudo por aqui mesmo.',
  '{nome}, tudo certo? Sou a {agente}, da {imobiliaria}.\n\nSurgiram opções novas e lembrei de você. Ainda procura imóvel?',
];

const primeiroNome = (nome: string | null) => {
  const p = (nome || '').trim().split(/\s+/)[0] || '';
  if (!p || /\d/.test(p) || p.length < 2) return '';
  return p.charAt(0).toUpperCase() + p.slice(1).toLowerCase();
};

/** Troca as variáveis; sem nome confiável, tira o {nome} sem deixar vírgula sobrando. */
export function montarAbertura(modelo: string, lead: Pick<Lead, 'nome'>, agente: string, imobiliaria: string) {
  const nome = primeiroNome(lead.nome);
  let t = modelo.replace(/\{agente\}/g, agente).replace(/\{imobiliaria\}/g, imobiliaria);
  if (nome) return t.replace(/\{nome\}/g, nome);
  t = t.replace(/^\{nome\}\s*,\s*/i, '').replace(/\s*\{nome\}/g, '');
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** Contexto extra que vai pra IA nas conversas da reativação (junto das instruções do agente). */
export async function contextoReativacao(cfg: Config) {
  let destaque = '';
  if (cfg.reativarImovelId) {
    const [im] = await db.select({ titulo: imoveis.titulo }).from(imoveis).where(eq(imoveis.id, cfg.reativarImovelId)).limit(1);
    if (im) destaque = '\nNa abertura você mostrou o empreendimento em destaque "' + im.titulo
      + '" (fotos e ficha estão no histórico). Fale dele se combinar com o que o cliente procura, sem forçar; se não combinar, ajude a achar outra opção.';
  }
  return [
    'CONTEXTO DESTA CONVERSA — REATIVAÇÃO DE CONTATO ANTIGO: este cliente já procurou imóvel com a imobiliária há algum tempo e ficou sem atendimento. '
      + 'Você acabou de mandar a mensagem retomando o contato (está no histórico). Converse como uma pessoa de verdade da equipe: mensagens curtas, naturais e calorosas, '
      + 'sem cara de robô ou de script, sem se apresentar de novo. Primeiro entenda se ele ainda procura imóvel e o que mudou; faça UMA pergunta por mensagem. '
      + 'Mensagens antigas do histórico podem ser de meses atrás: não trate como se fossem de hoje. Se ele já comprou ou não quer mais, agradeça com educação e encerre (sem interesse). '
      + 'O cliente pode responder por texto ou por áudio (o áudio chega transcrito).' + destaque,
    cfg.reativarPrompt?.trim() ? 'INSTRUÇÕES DO DONO PARA A REATIVAÇÃO:\n' + cfg.reativarPrompt.trim() : '',
  ].filter(Boolean).join('\n\n');
}

const MOTIVO_DESCARTE: Partial<Record<StatusReativacao, string>> = {
  sem_resposta: 'Sem Resposta', parou_de_responder: 'Parou de Responder', sem_interesse: 'Sem Interesse', descadastrou: 'Descadastrar',
};
const TEXTO_EVENTO: Partial<Record<StatusReativacao, string>> = {
  sem_resposta: 'Reativação: o cliente não respondeu — voltou pro bolsão (Rebatidas)',
  parou_de_responder: 'Reativação: o cliente parou de responder no meio da conversa (nem com os lembretes) — voltou pro bolsão (Rebatidas)',
  sem_interesse: 'Reativação: o cliente disse que não tem mais interesse — voltou pro bolsão (Rebatidas)',
  descadastrou: 'Reativação: o cliente pediu pra não receber mais mensagens — foi pra Descadastrar',
  erro: 'Reativação: não deu pra continuar (erro) — voltou pro bolsão (Rebatidas)',
};

/** Fim da reativação sem roleta: o lead volta pro bolsão, sem dono, com o motivo. */
export async function encerrarReativacao(io: SocketServer, leadId: string, status: StatusReativacao) {
  const [lead] = await db.select().from(leads).where(eq(leads.id, leadId)).limit(1);
  if (!lead || !reativando(lead)) return;
  if (status === 'descadastrou') {
    await enviarPelaIa(io, lead, 'Tudo bem, não vou mais te mandar mensagem. Se um dia precisar, é só chamar aqui 😊')
      .catch(e => console.error('reativação despedida:', (e as Error).message));
  }
  const [reb] = await db.select({ id: colunasKanban.id }).from(colunasKanban)
    .where(and(eq(colunasKanban.imobiliariaId, lead.imobiliariaId), eq(colunasKanban.slug, 'rebatida'))).limit(1);
  const motivo = MOTIVO_DESCARTE[status];
  const [row] = await db.update(leads).set({
    iaStatus: 'transferido', iaAguardandoDesde: null, reativacaoStatus: status,
    ...(reb && lead.colunaId !== reb.id ? { colunaId: reb.id, entrouNaColunaEm: new Date() } : {}),
    ...(motivo ? { motivoDescarte: motivo, descartadoEm: new Date() } : {}),
  }).where(and(eq(leads.id, leadId), isNull(leads.corretorId))).returning();
  if (!row) return;
  registrarEvento(lead.imobiliariaId, leadId, status === 'descadastrou' ? 'descarte' : 'ia', TEXTO_EVENTO[status] || 'Reativação encerrada', 'Agente de IA');
  io.to('imobiliaria:' + lead.imobiliariaId).emit('lead:updated', row);
}

/** Rebatidas que a IA pode chamar agora. */
export function condicaoElegivel(imobiliariaId: string, diasParado: number) {
  const dias = Math.max(1, Math.floor(Number(diasParado) || 30));
  const diasSql = sql.raw("interval '" + dias + " days'");
  return and(
    eq(leads.imobiliariaId, imobiliariaId), isNull(leads.corretorId),
    eq(leads.descartePendenteAprovacao, false), eq(leads.importacaoPendente, false), isNull(leads.semWhatsappEm),
    sql`coalesce(${leads.iaStatus}::text, '') <> 'atendendo'`,
    sql`length(regexp_replace(${leads.telefone}, '\\D', '', 'g')) >= 10`,
    // só quem está no bolsão de verdade (coluna REBATIDA ou descartado) — Leads Novos esperando roleta não
    sql`(${leads.descartadoEm} is not null or ${leads.colunaId} in (select c.id from colunas_kanban c where c.slug = 'rebatida'))`,
    // descarte que pode voltar (Descadastrar, Já Comprou, Contato Errado, desqualificado pela IA... nunca)
    sql`(${leads.descartadoEm} is null or (${leads.motivoDescarte} in ('Sem Resposta', 'Parou de Responder', 'Sem Interesse', 'Aprovado/Desistiu')
      and ${leads.descartadoEm} < now() - ${diasSql}))`,
    sql`(${leads.reativacaoEm} is null or ${leads.reativacaoEm} < now() - interval '90 days')`,
    sql`coalesce(${leads.ultimaAcaoEm}, ${leads.entrouNaColunaEm}) < now() - ${diasSql}`,
    sql`${leads.id} not in (select m.lead_id from mensagens_whatsapp m where m.lead_id is not null and m.enviado_em > now() - ${diasSql})`,
    sql`${leads.id} not in (select e.lead_id from followup_execucoes e where e.status = 'ativa')`,
  );
}

const inicioDoDiaSP = sql`(date_trunc('day', now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo')`;

/** Quantos a IA já chamou hoje (número sem WhatsApp não conta no limite). */
export async function chamadosHoje(imobiliariaId: string) {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(leads).where(and(
    eq(leads.imobiliariaId, imobiliariaId), sql`${leads.reativacaoEm} >= ${inicioDoDiaSP}`,
    sql`coalesce(${leads.reativacaoStatus}, '') <> 'sem_whatsapp'`));
  return r?.n ?? 0;
}

/** Só chama enquanto a roleta está aberta e até 1 h antes de ela fechar (18:00; sáb 15:00; dom fechada):
 *  quem responder e se qualificar ainda acha corretor online, em vez de cair no bolsão. */
const MARGEM_ANTES_DO_CORTE_MIN = 60;
function dentroDaJanelaDaRoleta(agora = new Date()) {
  const corte = corteDoDia(agora);
  if (corte === null) return false;
  const [h, m] = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .format(agora).split(':').map(Number);
  return h * 60 + m < corte - MARGEM_ANTES_DO_CORTE_MIN;
}

/** Apresentação padrão que sai do WhatsApp do corretor (aceita {nome} {corretor} {agente} {imobiliaria} e {a|b}). */
export const MSG_CORRETOR_PADRAO = '{Oi|Olá} {nome}, {tudo bem?|tudo certo?} Aqui é {corretor}, da {imobiliaria} 😊 '
  + 'A {agente} me passou o que vocês conversaram e agora eu sigo com você por aqui. {Posso te mandar algumas opções?|Qual o melhor horário pra gente conversar?}';

/** Coluna "IA REBATIDA" do Kanban (cria na 1ª vez, logo depois de LEAD NOVO): onde cai o lead que a IA
 *  reativou e qualificou, pra equipe saber de onde ele veio (pedido do Oka 08/12). */
export async function colunaIaRebatida(imobiliariaId: string): Promise<string | null> {
  const [c] = await db.select({ id: colunasKanban.id }).from(colunasKanban)
    .where(and(eq(colunasKanban.imobiliariaId, imobiliariaId), eq(colunasKanban.slug, 'ia_rebatida'))).limit(1);
  if (c) return c.id;
  const [novo] = await db.select({ ordem: colunasKanban.ordem }).from(colunasKanban)
    .where(and(eq(colunasKanban.imobiliariaId, imobiliariaId), eq(colunasKanban.slug, 'novo'))).limit(1);
  const ordem = (novo?.ordem ?? 0) + 1;
  await db.update(colunasKanban).set({ ordem: sql`${colunasKanban.ordem} + 1` })
    .where(and(eq(colunasKanban.imobiliariaId, imobiliariaId), sql`${colunasKanban.ordem} >= ${ordem}`));
  const [nova] = await db.insert(colunasKanban).values({ imobiliariaId, titulo: 'IA REBATIDA', slug: 'ia_rebatida', ordem, cor: '#B5652F' }).returning({ id: colunasKanban.id });
  return nova?.id ?? null;
}

/** Lead que a IA reativou caiu pra um corretor: manda a apresentação pelo WhatsApp DELE (abre a conversa
 *  no celular do corretor, já com contexto), no lugar do follow-up genérico de "lead novo".
 *  Devolve false se não mandou (desligado, lead antigo ou WhatsApp do corretor fora do ar). */
export async function apresentarCorretor(io: SocketServer, imobiliariaId: string, leadId: string, corretorId: string): Promise<boolean> {
  const [antes] = await db.select().from(leads).where(eq(leads.id, leadId)).limit(1);
  if (!antes || antes.reativacaoStatus !== 'roleta' || !antes.reativacaoEm || Date.now() - +antes.reativacaoEm > 3 * 86400000) return false;
  // espera a IA se despedir ("fulano já te chama") e chama como uma pessoa faria, uns segundos depois
  const desde = new Date();
  await dormir(rand(40, 70) * 1000);
  const [lead] = await db.select().from(leads).where(eq(leads.id, leadId)).limit(1);
  if (!lead || lead.corretorId !== corretorId) return true; // mudou de corretor: quem recebeu agora se apresenta
  const [jaFalou] = await db.select({ id: mensagensWhatsapp.id }).from(mensagensWhatsapp).where(and(eq(mensagensWhatsapp.leadId, leadId),
    eq(mensagensWhatsapp.direcao, 'out'), eq(mensagensWhatsapp.canal, 'corretor'), sql`${mensagensWhatsapp.enviadoEm} >= ${desde.toISOString()}::timestamptz`)).limit(1);
  if (jaFalou) return true; // o corretor já chamou o cliente por conta própria
  const [cfg] = await db.select().from(agentesIa).where(eq(agentesIa.imobiliariaId, imobiliariaId)).limit(1);
  if (!cfg?.reativarMsgCorretorAtiva) return false;
  const [corr] = await db.select({ nome: perfis.nome }).from(perfis).where(eq(perfis.id, corretorId)).limit(1);
  const [imob] = await db.select({ nome: imobiliarias.nome }).from(imobiliarias).where(eq(imobiliarias.id, imobiliariaId)).limit(1);
  const texto = renderTemplate(cfg.reativarMsgCorretor?.trim() || MSG_CORRETOR_PADRAO, {
    nome: primeiroNome(lead.nome), corretor: primeiroNome(corr?.nome ?? null), agente: cfg.nomeAgente || 'assistente', imobiliaria: imob?.nome ?? '',
  }).replace(/\s+([,.!?])/g, '$1').trim();
  const { despacharPeloWhatsapp } = await import('../routes/whatsapp.js');
  const r = await despacharPeloWhatsapp({ imobiliariaId, leadId, telefone: lead.telefone, corretorId, sessaoWhatsappId: null, texto });
  if (!r.enviado) {
    registrarEvento(imobiliariaId, leadId, 'ia', 'Não deu pra mandar a apresentação pelo WhatsApp do corretor (' + (r.erro || 'falha') + '). Chame o cliente.', 'Agente de IA');
    await notificar({ perfilId: corretorId, leadId, tipo: 'followup_erro', titulo: (lead.nome || lead.telefone) + ': chame o cliente — a IA qualificou e passou pra você' });
    return false;
  }
  const [msg] = await db.insert(mensagensWhatsapp).values({
    leadId, direcao: 'out', canal: 'followup', enviadoPor: corretorId, ackStatus: r.waMessageId ? 2 : 1,
    waMessageId: r.waMessageId ?? null, waChave: r.waChave ?? null, lida: true, texto,
  }).onConflictDoNothing().returning();
  if (msg) io.to('imobiliaria:' + imobiliariaId).emit('mensagem:created', msg);
  registrarEvento(imobiliariaId, leadId, 'ia', 'Apresentação enviada pelo WhatsApp de ' + (corr?.nome ?? 'corretor') + ': a conversa já está aberta no celular do corretor', 'Agente de IA');
  return true;
}

/** Lembrete só sai na mesma janela da reativação: horário da imobiliária + roleta aberta até 1 h antes do corte. */
export async function podeMandarLembrete(imobiliariaId: string) {
  const [imob] = await db.select({ h: imobiliarias.horarioAtendimento }).from(imobiliarias).where(eq(imobiliarias.id, imobiliariaId)).limit(1);
  return isBusinessHoursOpen(imob?.h) && dentroDaJanelaDaRoleta();
}

/** Instrução pra IA escrever o lembrete olhando a conversa (não é texto fixo). */
export function instrucaoLembrete(n: number, total: number, nuncaRespondeu: boolean) {
  return [
    'LEMBRETE ' + n + ' DE ' + total + ': o cliente não respondeu à sua última mensagem.',
    nuncaRespondeu
      ? 'Ele ainda não respondeu nada desde a primeira mensagem. Escreva UMA mensagem curta (1 ou 2 frases), leve e diferente da primeira, perguntando de um jeito simples se ele ainda pensa em imóvel. Não repita a primeira mensagem nem se apresente de novo.'
      : 'Ele parou de responder no meio da conversa. Escreva UMA mensagem curta (1 ou 2 frases) retomando de onde parou: se ficou uma pergunta sem resposta, refaça de outro jeito, mais simples. Não repita nenhuma mensagem anterior e não se apresente de novo.',
    n >= total ? 'É o último lembrete: deixe a porta aberta (ex.: se preferir, me chama quando for melhor pra você).' : '',
    'Sem pressão, sem dizer que é lembrete ou mensagem automática, sem encerrar a conversa nem passar pro corretor.',
  ].filter(Boolean).join(' ');
}

const proximoEnvio = new Map<string, number>();
const rodando = new Set<string>();
const rand = (a: number, b: number) => a + Math.floor(Math.random() * (b - a + 1));

/** Roda a cada minuto (index.ts): no máximo 1 lead por imobiliária a cada 1–3 min, no horário de atendimento. */
export async function reativarRebatidas(io: SocketServer) {
  const ativos = await db.select({ imobiliariaId: agentesIa.imobiliariaId }).from(agentesIa)
    .where(and(eq(agentesIa.ativo, true), eq(agentesIa.reativarAtivo, true)));
  for (const { imobiliariaId } of ativos) {
    if (rodando.has(imobiliariaId) || Date.now() < (proximoEnvio.get(imobiliariaId) || 0)) continue;
    rodando.add(imobiliariaId);
    try { await reativarUm(io, imobiliariaId); } catch (e) {
      console.error('reativação:', (e as Error).message);
    } finally { rodando.delete(imobiliariaId); }
  }
}

async function reativarUm(io: SocketServer, imobiliariaId: string) {
  const conf = await configIa(imobiliariaId);
  if (!conf || !conf.cfg.reativarAtivo || !conf.cfg.reativarSessaoId) return;
  const { cfg } = conf;
  const sessaoId = conf.cfg.reativarSessaoId;
  const [imob] = await db.select({ h: imobiliarias.horarioAtendimento }).from(imobiliarias).where(eq(imobiliarias.id, imobiliariaId)).limit(1);
  if (!isBusinessHoursOpen(imob?.h)) return;
  if (!dentroDaJanelaDaRoleta()) return;
  const [sessao] = await db.select().from(sessoesWhatsapp)
    .where(and(eq(sessoesWhatsapp.id, sessaoId), eq(sessoesWhatsapp.imobiliariaId, imobiliariaId))).limit(1);
  if (!sessao || sessao.status !== 'conectada') return;
  const hoje = await chamadosHoje(imobiliariaId);
  if (hoje >= cfg.reativarLimiteDia) return;

  // Ordem mista (igual o lote do "Puxar rebatida"): antigo, médio, recente, antigo...
  const cond = condicaoElegivel(imobiliariaId, cfg.reativarDiasParado);
  const [{ total }] = await db.select({ total: sql<number>`count(*)::int` }).from(leads).where(cond);
  if (!total) return;
  const faixa = hoje % 3;
  const offset = faixa === 0 ? 0 : faixa === 1 ? Math.floor(total / 2) : total - 1;
  const [cand] = await db.select().from(leads).where(cond).orderBy(asc(leads.criadoEm), asc(leads.id)).offset(offset).limit(1);
  if (!cand) return;

  // O número existe no WhatsApp? Sem isso o envio falharia e queimaria a tentativa.
  const rc = await resolverChatId(sessao.sessionName, cand.telefone);
  if (rc?.existe === false) {
    await db.update(leads).set({ reativacaoEm: new Date(), reativacaoStatus: 'sem_whatsapp' }).where(eq(leads.id, cand.id));
    proximoEnvio.set(imobiliariaId, Date.now() + 20000);
    return;
  }

  // Trava: só pega se continua sem dono e fora da IA (corretor pode ter puxado nesse meio tempo).
  const [lead] = await db.update(leads).set({
    sessaoWhatsappId: sessao.id, iaStatus: 'atendendo', iaTurnos: 1, iaMsgsCliente: 0, iaAguardandoDesde: null,
    iaUltimaAtividadeEm: new Date(), reativacaoEm: new Date(), reativacaoStatus: 'aguardando',
    motivoDescarte: null, descartadoEm: null, descartadoPor: null,
  }).where(and(eq(leads.id, cand.id), isNull(leads.corretorId), sql`coalesce(${leads.iaStatus}::text, '') <> 'atendendo'`)).returning();
  if (!lead) return;
  proximoEnvio.set(imobiliariaId, Date.now() + rand(60, 180) * 1000);
  const parado = Math.round((Date.now() - (cand.ultimaAcaoEm ?? cand.entrouNaColunaEm).getTime()) / 86400000);
  registrarEvento(imobiliariaId, lead.id, 'ia', 'Agente de IA chamou o lead pra reativar (estava parado nas Rebatidas há ' + parado + ' dias)', 'Agente de IA');
  io.to('imobiliaria:' + imobiliariaId).emit('lead:updated', lead);

  const modelos = cfg.reativarMensagens?.filter(m => m.trim()).length ? cfg.reativarMensagens.filter(m => m.trim()) : MENSAGENS_PADRAO;
  const texto = montarAbertura(modelos[rand(0, modelos.length - 1)], lead, cfg.nomeAgente, conf.nomeImob);
  const chatId = rc?.chatId ?? undefined;
  try {
    // 1ª mensagem com imagem: a foto vai com o texto na legenda, num balão só,
    // pra o lead já ver de cara qual é o imóvel/promoção.
    const destaque = await imovelDestaque(lead, cfg);
    let capa: string | null = null;
    if (cfg.reativarAberturaModo === 'arte' && cfg.reativarImagemUrl) capa = cfg.reativarImagemUrl;
    else if (cfg.reativarAberturaModo === 'foto_destaque' && destaque?.imagens.length) capa = destaque.imagens[0];
    let foiComFoto = false;
    if (capa) {
      if (cfg.simularDigitacao) {
        await presencaNoNumero(sessao, lead.id, chatId ?? null, 'digitando');
        await dormir(Math.min(tempoDigitacao(texto), 9000));
        await presencaNoNumero(sessao, lead.id, chatId ?? null, 'parar');
      }
      try {
        await enviarFotoPelaIa(io, lead, capa, texto, chatId);
        foiComFoto = true;
      } catch (e) {
        if ((e as Error).message === 'NUMERO_INEXISTENTE') throw e;
        console.error('reativação capa (vai só texto):', (e as Error).message);
      }
    }
    if (!foiComFoto) {
      // jeito humano: "digitando…" proporcional ao texto, um balão de cada vez
      const baloes = baloesDe(texto);
      for (let i = 0; i < baloes.length; i++) {
        if (cfg.simularDigitacao) {
          await presencaNoNumero(sessao, lead.id, chatId ?? null, 'digitando');
          await dormir(tempoDigitacao(baloes[i]));
          await presencaNoNumero(sessao, lead.id, chatId ?? null, 'parar');
        }
        await enviarPelaIa(io, lead, baloes[i], chatId);
        if (i < baloes.length - 1) await dormir(rand(900, 1800));
      }
    }
    // se a capa já foi a 1ª foto do destaque, não repete ela
    await enviarDestaque(io, lead, cfg, destaque, chatId, foiComFoto && cfg.reativarAberturaModo === 'foto_destaque' ? 1 : 0);
    if (cfg.simularDigitacao) await presencaNoNumero(sessao, lead.id, chatId ?? null, 'offline');
  } catch (e) {
    const msg = (e as Error).message;
    console.error('reativação envio:', msg);
    await encerrarReativacao(io, lead.id, 'erro');
    if (msg === 'NUMERO_INEXISTENTE') await db.update(leads).set({ reativacaoStatus: 'sem_whatsapp' }).where(eq(leads.id, lead.id));
  }
}

async function imovelDestaque(lead: Lead, cfg: Config) {
  if (!cfg.reativarImovelId) return null;
  return (await imoveisParaIa(lead.imobiliariaId, {}, cfg.reativarImovelId, cfg.informarPreco)).find(s => s.id === cfg.reativarImovelId) ?? null;
}

/** Empreendimento em destaque: algumas fotos + a ficha, logo depois da mensagem de abertura.
 *  `pular` = fotos que já foram (a capa da 1ª mensagem), pra não mandar repetida. */
async function enviarDestaque(io: SocketServer, lead: Lead, cfg: Config, im: Awaited<ReturnType<typeof imovelDestaque>>, chatId?: string, pular = 0) {
  if (!im) return;
  const fotos = cfg.reativarFotosAbertura > 0 ? im.imagens.slice(pular, Math.max(cfg.reativarFotosAbertura, pular)) : [];
  if (!fotos.length && !pular && cfg.reativarFotosAbertura <= 0) return;
  await dormir(rand(2500, 4500));
  for (let i = 0; i < fotos.length; i++) {
    if (i) await dormir(rand(800, 1400));
    await enviarFotoPelaIa(io, lead, fotos[i], '📷 ' + (i + 1 + pular) + '/' + (fotos.length + pular), chatId).catch(e => console.error('reativação foto:', (e as Error).message));
  }
  if (fotos.length) await dormir(1500);
  await enviarPelaIa(io, lead, fichaImovel(im), chatId).catch(e => console.error('reativação ficha:', (e as Error).message));
}

/** Números do painel: quantos foram chamados no período e como terminou cada um. */
export async function relatorioReativacao(imobiliariaId: string, dias: number, diasParado: number) {
  const periodo = sql`${leads.reativacaoEm} >= now() - ${sql.raw("interval '" + Math.max(1, Math.floor(Number(dias) || 30)) + " days'")}`;
  const porStatus = await db.select({ status: leads.reativacaoStatus, n: sql<number>`count(*)::int` }).from(leads)
    .where(and(eq(leads.imobiliariaId, imobiliariaId), periodo)).groupBy(leads.reativacaoStatus);
  const conta = (...s: string[]) => porStatus.filter(p => p.status && s.includes(p.status)).reduce((a, p) => a + p.n, 0);
  const [av] = await db.select({ n: sql<number>`count(*)::int` }).from(leads)
    .leftJoin(colunasKanban, eq(colunasKanban.id, leads.colunaId))
    .where(and(eq(leads.imobiliariaId, imobiliariaId), periodo, eq(leads.reativacaoStatus, 'roleta'),
      sql`(${leads.dataVisita} is not null or ${colunasKanban.slug} in ('visita', 'credito', 'venda'))`));
  const [{ n: elegiveis }] = await db.select({ n: sql<number>`count(*)::int` }).from(leads).where(condicaoElegivel(imobiliariaId, diasParado));
  const ultimos = await db.select({
    id: leads.id, nome: leads.nome, telefone: leads.telefone, status: leads.reativacaoStatus, em: leads.reativacaoEm,
    corretor: perfis.nome, coluna: colunasKanban.titulo,
  }).from(leads)
    .leftJoin(perfis, eq(perfis.id, leads.corretorId))
    .leftJoin(colunasKanban, eq(colunasKanban.id, leads.colunaId))
    .where(and(eq(leads.imobiliariaId, imobiliariaId), periodo, sql`${leads.reativacaoStatus} <> 'sem_whatsapp'`))
    .orderBy(desc(leads.reativacaoEm)).limit(60);
  return {
    hoje: await chamadosHoje(imobiliariaId),
    elegiveis,
    chamados: conta('aguardando', 'respondeu', 'roleta', 'sem_interesse', 'sem_resposta', 'parou_de_responder', 'descadastrou', 'desqualificado', 'erro'),
    aguardando: conta('aguardando'),
    conversando: conta('respondeu'),
    responderam: conta('respondeu', 'parou_de_responder', 'roleta', 'sem_interesse', 'descadastrou', 'desqualificado'),
    roleta: conta('roleta'),
    avancaram: av?.n ?? 0,
    semInteresse: conta('sem_interesse', 'desqualificado'),
    semResposta: conta('sem_resposta'),
    pararam: conta('parou_de_responder'),
    descadastrou: conta('descadastrou'),
    semWhatsapp: conta('sem_whatsapp'),
    ultimos,
  };
}


