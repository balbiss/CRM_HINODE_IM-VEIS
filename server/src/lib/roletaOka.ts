/** Roleta com as regras do CRM OKA (v1):
 *  - expediente: seg–sex até 18:00, sábado até 15:00, domingo fechado (Oka 04/12; antes 18:20 / qui 19:30 / sáb 15:20). Fora disso
 *    ninguém recebe e o "disponível" de todo mundo desliga sozinho;
 *  - recebe quem está disponível, fora do almoço, não bloqueado, com menos de 3 advertências na semana e
 *    ativo no turno; o 1º da fila recebe e vai pro fim;
 *  - ligar o "disponível" depois das 14h dá advertência e não entra no turno; 3 advertências na semana
 *    tiram da roleta até a semana virar;
 *  - SLA: lead novo sem nenhum contato do corretor em 5 min passa pro próximo da fila (até 3 vezes);
 *    depois vai pro bolsão (REBATIDA). */
import { and, asc, eq, gt, isNotNull, isNull, lte, notInArray, sql } from 'drizzle-orm';
import type { Server as SocketServer } from 'socket.io';
import { db } from '../db/client.js';
import { perfis, filasAtendimento, leads, colunasKanban, distribuicaoLog, mensagensWhatsapp, plantaoLog, followupExecucoes } from '../db/schema.js';
import { registrarEvento } from './eventos.js';
import { notificar } from './notificar.js';

const FUSO = 'America/Sao_Paulo';
export const SLA_SEGUNDOS = 300;

function sp(d: Date) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: FUSO, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false, weekday: 'short',
  }).formatToParts(d).map(x => [x.type, x.value]));
  return { ano: +p.year, mes: +p.month, dia: +p.day, min: (+p.hour % 24) * 60 + +p.minute, dow: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday) };
}
/** Minuto do dia em que a roleta fecha (null = não abre). */
export function corteDoDia(d = new Date()): number | null {
  const s = sp(d);
  if (s.dow === 0) return null;
  return s.dow === 6 ? 15 * 60 : 18 * 60;
}
export function expedienteAberto(d = new Date()) {
  const corte = corteDoDia(d);
  return corte !== null && sp(d).min < corte;
}
export const HORARIO_ROLETA = 'A roleta funciona de segunda a sexta até 18:00 e sábado até 15:00. Domingo fechada.';
/** Meia-noite (Brasília) que encerra o dia de `d` — até quando vale a liberação do dono fora do expediente. */
export function fimDoDiaSp(d = new Date()) {
  const s = sp(d);
  return new Date(Date.UTC(s.ano, s.mes - 1, s.dia + 1, 3, 0, 0)); // 00:00 em Brasília = 03:00 UTC
}
/** Dono liga o corretor fora do expediente: online até o fim do dia, sem advertência, no fim da fila. */
export async function liberarForaDoExpediente(corretorId: string, agora = new Date()) {
  const ate = fimDoDiaSp(agora);
  await db.update(perfis).set({ emPlantao: true, emAlmoco: false, checkinEm: agora, plantaoLiberadoAte: ate }).where(eq(perfis.id, corretorId));
  const filas = await db.select().from(filasAtendimento).where(eq(filasAtendimento.corretorId, corretorId));
  for (const f of filas) {
    const [m] = await db.select({ max: sql<number>`coalesce(max(${filasAtendimento.posicao}), 0)` }).from(filasAtendimento)
      .where(f.roletaId ? eq(filasAtendimento.roletaId, f.roletaId) : eq(filasAtendimento.imobiliariaId, f.imobiliariaId));
    await db.update(filasAtendimento).set({ posicao: Number(m.max) + 1, ativoNoTurno: true }).where(eq(filasAtendimento.id, f.id));
  }
  return ate;
}
/** Segunda-feira da semana (YYYY-MM-DD) — as advertências zeram quando a semana vira. */
export function inicioSemana(d = new Date()) {
  const s = sp(d);
  const dt = new Date(Date.UTC(s.ano, s.mes - 1, s.dia - ((s.dow + 6) % 7)));
  return dt.toISOString().slice(0, 10);
}

/** Ligar o "disponível na roleta" (v1 entrar_na_roleta). Devolve se entrou no turno e as advertências. */
export async function entrarNaRoleta(corretorId: string, agora = new Date(), ligadoPelaGestao = false) {
  const [p] = await db.select().from(perfis).where(eq(perfis.id, corretorId)).limit(1);
  if (!p) throw new Error('Corretor não encontrado');
  const semana = inicioSemana(agora);
  let advertencias = p.advertenciaSemanaInicio === semana ? p.advertenciasSemana : 0;
  // a advertência é pra quem se liga atrasado; se foi o dono/gerente que colocou, não conta
  const atrasado = !ligadoPelaGestao && sp(agora).min > 14 * 60;
  if (atrasado) advertencias += 1;
  const ativo = !atrasado && advertencias < 3;
  await db.update(perfis).set({ emPlantao: true, checkinEm: agora, advertenciasSemana: advertencias, advertenciaSemanaInicio: semana }).where(eq(perfis.id, corretorId));
  // em todas as roletas de que participa: entrou no turno → vai pro fim da fila; atrasado → fica de fora do turno
  const filas = await db.select().from(filasAtendimento).where(eq(filasAtendimento.corretorId, corretorId));
  for (const f of filas) {
    if (ativo) {
      const [m] = await db.select({ max: sql<number>`coalesce(max(${filasAtendimento.posicao}), 0)` }).from(filasAtendimento)
        .where(f.roletaId ? eq(filasAtendimento.roletaId, f.roletaId) : eq(filasAtendimento.imobiliariaId, f.imobiliariaId));
      await db.update(filasAtendimento).set({ posicao: Number(m.max) + 1, ativoNoTurno: true }).where(eq(filasAtendimento.id, f.id));
    } else {
      await db.update(filasAtendimento).set({ ativoNoTurno: false }).where(eq(filasAtendimento.id, f.id));
    }
  }
  return { ativo, atrasado, advertencias };
}

/** Escolhe e trava o próximo da fila da roleta (o 1º elegível vai pro fim). */
export async function proximoDaFilaOka(roletaId: string, agora = new Date(), excluir: string[] = []): Promise<string | null> {
  // fora do expediente só recebe quem o dono liberou (até o fim do dia)
  const foraDoExpediente = !expedienteAberto(agora);
  const semana = inicioSemana(agora);
  return db.transaction(async tx => {
    await tx.execute(sql`select id from roletas where id = ${roletaId} for update`);
    const [c] = await tx.select({ corretorId: filasAtendimento.corretorId, id: filasAtendimento.id })
      .from(filasAtendimento).innerJoin(perfis, eq(perfis.id, filasAtendimento.corretorId))
      .where(and(
        eq(filasAtendimento.roletaId, roletaId), eq(filasAtendimento.ativoNoTurno, true),
        eq(perfis.emPlantao, true), eq(perfis.emAlmoco, false), eq(perfis.bloqueado, false), isNull(perfis.removidoEm),
        sql`(${perfis.advertenciaSemanaInicio} is distinct from ${semana} or ${perfis.advertenciasSemana} < 3)`,
        foraDoExpediente ? gt(perfis.plantaoLiberadoAte, agora) : undefined,
        excluir.length ? notInArray(filasAtendimento.corretorId, excluir) : undefined,
      ))
      .orderBy(asc(filasAtendimento.posicao)).limit(1);
    if (!c) return null;
    const [m] = await tx.select({ max: sql<number>`coalesce(max(${filasAtendimento.posicao}), 0)` }).from(filasAtendimento).where(eq(filasAtendimento.roletaId, roletaId));
    await tx.update(filasAtendimento).set({ posicao: Number(m.max) + 1, ultimaAtribuicao: agora }).where(eq(filasAtendimento.id, c.id));
    return c.corretorId;
  });
}

let ultimoCorte = '';
/** No horário de fechamento, desliga o "disponível" de todo mundo (v1 auto_offline_fim_de_expediente). */
export async function desligarFimDeExpediente(io: SocketServer, agora = new Date()) {
  // liberação do dono venceu (virou o dia): sai da roleta mesmo com o expediente "aberto" de madrugada
  const vencidos = await db.update(perfis).set({ emPlantao: false, plantaoLiberadoAte: null })
    .where(and(eq(perfis.emPlantao, true), isNotNull(perfis.plantaoLiberadoAte), lte(perfis.plantaoLiberadoAte, agora)))
    .returning({ id: perfis.id, imobiliariaId: perfis.imobiliariaId });
  if (vencidos.length) await db.insert(plantaoLog).values(vencidos.map(p => ({ imobiliariaId: p.imobiliariaId, corretorId: p.id, ligou: false, origem: 'liberacao_venceu' }))).catch(() => {});
  for (const p of vencidos) {
    io.to('imobiliaria:' + p.imobiliariaId).emit('fila:atualizada', { corretorId: p.id, emPlantao: false });
    io.to('imobiliaria:' + p.imobiliariaId).emit('roletas:mudou', {});
  }
  if (expedienteAberto(agora)) return;
  const chave = agora.toISOString().slice(0, 16);
  if (chave === ultimoCorte) return;
  ultimoCorte = chave;
  // quem o dono liberou fora do expediente continua (até a liberação vencer)
  const desligados = await db.update(perfis).set({ emPlantao: false, plantaoLiberadoAte: null })
    .where(and(eq(perfis.emPlantao, true), sql`(${perfis.plantaoLiberadoAte} is null or ${perfis.plantaoLiberadoAte} <= ${agora.toISOString()}::timestamptz)`))
    .returning({ id: perfis.id, imobiliariaId: perfis.imobiliariaId });
  if (desligados.length) await db.insert(plantaoLog).values(desligados.map(p => ({ imobiliariaId: p.imobiliariaId, corretorId: p.id, ligou: false, origem: 'fim_expediente' }))).catch(() => {});
  for (const p of desligados) {
    io.to('imobiliaria:' + p.imobiliariaId).emit('fila:atualizada', { corretorId: p.id, emPlantao: false });
    io.to('imobiliaria:' + p.imobiliariaId).emit('roletas:mudou', {});
  }
}

/** SLA de 5 min (v1 reassign_overdue_leads): lead em LEAD NOVO, com corretor, sem nenhum contato. */
export async function reatribuirSlaVencido(io: SocketServer, agora = new Date()) {
  const limite = new Date(+agora - SLA_SEGUNDOS * 1000);
  const vencidos = await db.select({ id: leads.id, imobiliariaId: leads.imobiliariaId, corretorId: leads.corretorId, dataAtribuicao: leads.dataAtribuicao, nome: leads.nome, telefone: leads.telefone, ultimaAcaoEm: leads.ultimaAcaoEm })
    .from(leads).innerJoin(colunasKanban, eq(colunasKanban.id, leads.colunaId))
    .where(and(
      eq(colunasKanban.slug, 'novo'), isNotNull(leads.corretorId), isNull(leads.primeiroContatoEm), isNull(leads.descartadoEm),
      isNotNull(leads.dataAtribuicao), lte(leads.dataAtribuicao, limite),
    ));
  for (const l of vencidos) {
    // Oka 04/12: número sem WhatsApp fica com quem recebeu (ninguém conseguiria mandar mensagem)
    const [extra] = await db.select({ semZap: leads.semWhatsappEm }).from(leads).where(eq(leads.id, l.id)).limit(1);
    if (extra?.semZap) continue;
    // robô na fila pra mandar a 1ª mensagem (1 por minuto por corretor): espera ele, até 15 min do recebimento
    if (+agora - +l.dataAtribuicao! < 15 * 60000) {
      const [fila] = await db.select({ id: followupExecucoes.id }).from(followupExecucoes)
        .where(and(eq(followupExecucoes.leadId, l.id), eq(followupExecucoes.status, 'ativa'), eq(followupExecucoes.passoAtual, 0), eq(followupExecucoes.corretorId, l.corretorId!))).limit(1);
      if (fila) continue;
    }
    // qualquer ação do corretor no card ou mensagem enviada depois de receber conta como 1º contato
    const [msg] = await db.select({ id: mensagensWhatsapp.id }).from(mensagensWhatsapp)
      .where(and(eq(mensagensWhatsapp.leadId, l.id), eq(mensagensWhatsapp.direcao, 'out'), gt(mensagensWhatsapp.enviadoEm, l.dataAtribuicao!))).limit(1);
    if (msg || (l.ultimaAcaoEm && +l.ultimaAcaoEm > +l.dataAtribuicao!)) {
      await db.update(leads).set({ primeiroContatoEm: msg ? agora : l.ultimaAcaoEm }).where(eq(leads.id, l.id));
      continue;
    }
    const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(distribuicaoLog)
      .where(and(eq(distribuicaoLog.leadId, l.id), eq(distribuicaoLog.origem, 'automatico')));
    if (n >= 3) {
      const [reb] = await db.select({ id: colunasKanban.id }).from(colunasKanban).where(and(eq(colunasKanban.imobiliariaId, l.imobiliariaId), eq(colunasKanban.slug, 'rebatida'))).limit(1);
      const [row] = await db.update(leads).set({ corretorId: null, colunaId: reb?.id, entrouNaColunaEm: agora }).where(eq(leads.id, l.id)).returning();
      registrarEvento(l.imobiliariaId, l.id, 'roleta', 'Ninguém atendeu em 5 min depois de 3 tentativas — lead foi pro bolsão', 'Roleta');
      io.to('imobiliaria:' + l.imobiliariaId).emit('lead:updated', row);
      continue;
    }
    const { roletaDoLead } = await import('./roleta.js');
    const roletaId = await roletaDoLead(l.imobiliariaId, l.id);
    const proximo = roletaId ? await proximoDaFilaOka(roletaId, agora) : null;
    if (!proximo || proximo === l.corretorId) continue;
    const [row] = await db.update(leads).set({ corretorId: proximo, dataAtribuicao: agora, entrouNaColunaEm: agora })
      .where(and(eq(leads.id, l.id), eq(leads.corretorId, l.corretorId!))).returning();
    if (!row) continue;
    await db.insert(distribuicaoLog).values({ imobiliariaId: l.imobiliariaId, leadId: l.id, corretorId: proximo, origem: 'automatico', roletaId });
    const [nomes] = await db.select({ nome: perfis.nome }).from(perfis).where(eq(perfis.id, proximo)).limit(1);
    registrarEvento(l.imobiliariaId, l.id, 'roleta', 'Sem atendimento em 5 min — passou para ' + (nomes?.nome ?? 'o próximo da fila'), 'Roleta');
    await notificar({ perfilId: proximo, leadId: l.id, tipo: 'lead_novo_atribuido', titulo: 'Novo lead recebido: ' + (l.nome || l.telefone) });
    // v1: lead que muda de corretor liga o fluxo Geral do novo (a régua do anterior para antes)
    const { encerrarPorLead, dispararGatilhoLeadNovo } = await import('./followup.js');
    void encerrarPorLead(io, l.imobiliariaId, l.id, 'lead passou pra outro corretor').then(() => dispararGatilhoLeadNovo(io, l.imobiliariaId, l.id, proximo));
    io.to('imobiliaria:' + l.imobiliariaId).emit('lead:updated', row);
  }
}

/** Corretores ainda em almoço / com advertência estourada aparecem na tela da roleta. */
export async function estadoRoleta(imobiliariaId: string) {
  const semana = inicioSemana();
  const rows = await db.select({ id: perfis.id, emAlmoco: perfis.emAlmoco, adv: perfis.advertenciasSemana, sem: perfis.advertenciaSemanaInicio })
    .from(perfis).where(eq(perfis.imobiliariaId, imobiliariaId));
  return rows.map(r => ({ corretorId: r.id, emAlmoco: r.emAlmoco, advertencias: r.sem === semana ? r.adv : 0 }));
}

/** Tolerância da abertura (Oka 10/12): os leads que acumularam com a roleta fechada não vão todos pro
 *  1º que liga. Nos primeiros 5 min depois do 1º "disponível" do dia, cada corretor online recebe no
 *  máximo 1; passados os 5 min, o resto é dividido (fila normal) entre quem estiver online. */
export const TOLERANCIA_ABERTURA_MS = 5 * 60000;
const entreguesNaTolerancia = new Map<string, { dia: string; corretores: Set<string> }>();

/** Corretores que podem receber agora (mesmas regras do proximoDaFilaOka, sem olhar a roleta). */
async function disponiveisAgora(imobiliariaId: string, agora: Date): Promise<number> {
  const semana = inicioSemana(agora);
  const [r] = await db.select({ n: sql<number>`count(distinct ${perfis.id})` }).from(perfis)
    .innerJoin(filasAtendimento, eq(filasAtendimento.corretorId, perfis.id))
    .where(and(
      eq(perfis.imobiliariaId, imobiliariaId), eq(filasAtendimento.ativoNoTurno, true),
      eq(perfis.emPlantao, true), eq(perfis.emAlmoco, false), eq(perfis.bloqueado, false), isNull(perfis.removidoEm),
      sql`(${perfis.advertenciaSemanaInicio} is distinct from ${semana} or ${perfis.advertenciasSemana} < 3)`,
      expedienteAberto(agora) ? undefined : gt(perfis.plantaoLiberadoAte, agora),
    ));
  return Number(r?.n ?? 0);
}

/** Quando o 1º corretor ligou o "disponível" hoje (Brasília). */
async function primeiroOnlineDoDia(imobiliariaId: string, agora: Date): Promise<Date | null> {
  const s = sp(agora);
  const meiaNoite = new Date(Date.UTC(s.ano, s.mes - 1, s.dia, 3, 0, 0)); // 00:00 em Brasília
  const [r] = await db.select({ em: sql<string | null>`min(${plantaoLog.criadoEm})` }).from(plantaoLog)
    .where(and(eq(plantaoLog.imobiliariaId, imobiliariaId), eq(plantaoLog.ligou, true), gt(plantaoLog.criadoEm, meiaNoite)));
  return r?.em ? new Date(r.em) : null;
}

/** v1 distribuir_recadastros_pendentes: quem se cadastrou de novo nos últimos 7 dias e ficou sem
 *  corretor (roleta fechada na hora) entra na roleta assim que ela abre — com a tolerância acima.
 *  Roda a cada minuto, mas só faz algo se tiver alguém online (antes rodava a madrugada inteira
 *  gravando "nenhum corretor disponível" no histórico a cada 5 min). */
export async function distribuirRecadastrosPendentes(io: SocketServer, agora = new Date()) {
  if (!expedienteAberto(agora)) return;
  const pendentes = await db.select({ id: leads.id, imobiliariaId: leads.imobiliariaId }).from(leads).where(and(
    isNull(leads.corretorId), gt(leads.recadastroEm, new Date(+agora - 7 * 86400000)), eq(leads.descartePendenteAprovacao, false),
    sql`coalesce(${leads.motivoDescarte}, '') !~ '^(Descadastrar|Já Comprou|Contato Errado)'`,
    sql`(${leads.descartadoEm} is null or ${leads.descartadoEm} < ${leads.recadastroEm})`,
    sql`coalesce(${leads.iaStatus}::text, '') <> 'atendendo'`,
  )).orderBy(asc(leads.recadastroEm));
  if (!pendentes.length) return;
  const { distribuirLead } = await import('./roleta.js');
  const porImob = new Map<string, string[]>();
  for (const p of pendentes) porImob.set(p.imobiliariaId, [...(porImob.get(p.imobiliariaId) ?? []), p.id]);
  const s = sp(agora);
  const dia = `${s.ano}-${s.mes}-${s.dia}`;
  for (const [imobiliariaId, ids] of porImob) {
    // ninguém online: fica onde está, sem mexer no lead nem gravar evento
    const online = await disponiveisAgora(imobiliariaId, agora);
    if (!online) continue;
    const primeiro = await primeiroOnlineDoDia(imobiliariaId, agora);
    const naTolerancia = !!primeiro && +agora - +primeiro < TOLERANCIA_ABERTURA_MS;
    let ent = entreguesNaTolerancia.get(imobiliariaId);
    if (!ent || ent.dia !== dia) { ent = { dia, corretores: new Set() }; entreguesNaTolerancia.set(imobiliariaId, ent); }
    for (const id of ids) {
      // na tolerância: no máximo 1 por corretor online (quem já recebeu espera os 5 min)
      if (naTolerancia && ent.corretores.size >= online) break;
      // semBolsao: sem ninguém agora o lead fica onde está (sem evento repetido no histórico)
      const quem = await distribuirLead(io, imobiliariaId, id, { semBolsao: true, excluir: naTolerancia ? [...ent.corretores] : [] });
      if (!quem) break; // ninguém mais disponível agora
      if (naTolerancia) ent.corretores.add(quem);
      registrarEvento(imobiliariaId, id, 'roleta', naTolerancia
        ? 'Lead se cadastrou de novo fora do horário da roleta — entregue na abertura (1 por corretor nos primeiros 5 min)'
        : 'Lead se cadastrou de novo fora do horário da roleta e foi entregue assim que ela abriu', 'Roleta');
    }
  }
}
