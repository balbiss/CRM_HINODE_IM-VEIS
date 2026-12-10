import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { filasAtendimento, roletas, perfis, leads, colunasKanban, distribuicaoLog, notificacoes, imobiliarias } from '../db/schema.js';
import { enviarPush } from './push.js';
import { registrarEvento } from './eventos.js';
import { numeroCentralDoLead } from './numeros.js';
import { dispararGatilhoLeadNovo } from './followup.js';
import { proximoDaFilaOka } from './roletaOka.js';
import { notificar } from './notificar.js';
import type { Server as SocketServer } from 'socket.io';

type Roleta = typeof roletas.$inferSelect;

/** Avisa o corretor por WhatsApp (número central, no celular PESSOAL dele) que um lead novo
 *  caiu pra ele — só quando a imobiliária ligou essa opção. Nunca lança — falha aqui não pode
 *  derrubar a atribuição do lead, que já aconteceu antes desta função ser chamada.
 *
 *  O envio em si NÃO é feito por aqui — só empurra os dados pra um webhook do n8n
 *  (N8N_AVISO_CORRETOR_WEBHOOK_URL), que decide como mandar de verdade. Decisão deliberada:
 *  já tentamos WAHA (bug conhecido devlikeapro/waha#2214, "no LID found" — falha consistente
 *  pra mensagem iniciada pelo sistema) e um serviço Baileys dedicado (crashava de forma
 *  reproduzível logo após o primeiro pareamento) — os dois direto no código do CRM. Botar
 *  essa etapa no n8n permite trocar o motor de envio sem precisar redeployar o backend. */
async function notificarCorretorPorWhatsapp(
  imobiliariaId: string,
  leadId: string,
  corretorId: string,
  roletaId: string,
  lead: { nome: string; telefone: string; email: string | null; campanha: string | null; canal: string; sessaoWhatsappId: string | null },
  numeroDaRoleta: string | null,
) {
  try {
    const [imob] = await db.select({ ligado: imobiliarias.notificarCorretorWhatsapp })
      .from(imobiliarias).where(eq(imobiliarias.id, imobiliariaId)).limit(1);
    if (!imob?.ligado) return;

    const webhookUrl = process.env.N8N_AVISO_CORRETOR_WEBHOOK_URL;
    if (!webhookUrl) {
      registrarEvento(imobiliariaId, leadId, 'aviso', 'Webhook de aviso ao corretor não configurado — não deu pra avisar por WhatsApp.', 'Sistema');
      return;
    }

    const [corretor] = await db.select({ nome: perfis.nome, telefone: perfis.telefone }).from(perfis).where(eq(perfis.id, corretorId)).limit(1);
    if (!corretor?.telefone) {
      registrarEvento(imobiliariaId, leadId, 'aviso', 'Corretor sem telefone cadastrado — não deu pra avisar por WhatsApp.', 'Sistema');
      return;
    }

    // Com várias caixas de entrada: avisa pelo número por onde o lead chegou (ou o da roleta), e
    // não mais sempre pelo 1º número conectado — que podia até estar desconectado.
    const numero = await numeroCentralDoLead({ imobiliariaId, sessaoWhatsappId: lead.sessaoWhatsappId }, { preferidoId: numeroDaRoleta });
    if (!numero) {
      registrarEvento(imobiliariaId, leadId, 'aviso', 'Nenhum número central conectado — não deu pra avisar o corretor por WhatsApp.', 'Sistema');
      return;
    }

    const r = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        imobiliariaId, leadId, corretorId, roletaId, sessionName: numero.sessionName,
        corretorNome: corretor.nome, corretorTelefone: corretor.telefone,
        lead: { nome: lead.nome, telefone: lead.telefone, email: lead.email, campanha: lead.campanha, canal: lead.canal },
      }),
    });
    if (!r.ok) throw new Error('webhook n8n -> ' + r.status);
  } catch (e) {
    registrarEvento(imobiliariaId, leadId, 'aviso', 'Erro ao avisar o corretor por WhatsApp: ' + (e as Error).message, 'Sistema');
  }
}

/** Garante que a imobiliária tem pelo menos uma roleta padrão. Retorna o id dela. */
export async function garantirRoletaPadrao(imobiliariaId: string): Promise<string> {
  const [existe] = await db.select({ id: roletas.id }).from(roletas)
    .where(and(eq(roletas.imobiliariaId, imobiliariaId), eq(roletas.padrao, true))).limit(1);
  if (existe) return existe.id;
  const [nova] = await db.insert(roletas).values({ imobiliariaId, nome: 'Geral', padrao: true, ordem: 0 }).returning();
  return nova.id;
}

/** Escolhe a roleta que deve receber o lead, pelas regras de entrada (número > canal > finalidade).
 *  Cai na roleta padrão se nenhuma regra específica casar. */
export async function escolherRoleta(
  imobiliariaId: string,
  lead: { canal: string; finalidade: string | null; sessaoWhatsappId: string | null },
): Promise<Roleta | null> {
  const todas = await db.select().from(roletas)
    .where(and(eq(roletas.imobiliariaId, imobiliariaId), eq(roletas.ativa, true)));
  if (!todas.length) return null;

  const casam: { r: Roleta; score: number }[] = [];
  for (const r of todas) {
    if (r.sessaoWhatsappId && r.sessaoWhatsappId !== lead.sessaoWhatsappId) continue;
    const canais = (r.canais as string[]) ?? [];
    if (canais.length && !canais.includes(lead.canal)) continue;
    if (r.finalidade !== 'ambos') {
      if (!lead.finalidade || r.finalidade !== lead.finalidade) continue;
    }
    let score = 0;
    if (r.sessaoWhatsappId) score += 4;
    if (canais.length) score += 2;
    if (r.finalidade !== 'ambos') score += 1;
    casam.push({ r, score });
  }
  casam.sort((a, b) => b.score - a.score || a.r.ordem - b.r.ordem);
  if (casam.length) return casam[0].r;
  return todas.find(r => r.padrao) ?? null;
}

/** Fila fixa: quem vem depois de `ultimoId` na ordem da roleta (dá a volta no fim), pulando
 *  bloqueado. Sem último conhecido, começa pelo 1º da lista. */
export function proximoDaFilaFixa(
  membros: { corretorId: string; posicao: number; bloqueado: boolean }[],
  ultimoId: string | null,
): string | null {
  const ordem = [...membros].sort((a, b) => a.posicao - b.posicao);
  const i = ordem.findIndex(m => m.corretorId === ultimoId);
  for (let k = 1; k <= ordem.length; k++) {
    const m = ordem[(i + k) % ordem.length];
    if (!m.bloqueado) return m.corretorId;
  }
  return null;
}

/** Modo "avisar corretor por WhatsApp": fila fixa 1 → 2 → … → último → 1, pela ordem da tela.
 *  Trava a linha da roleta durante a escolha pra dois leads simultâneos não caírem no mesmo
 *  corretor. Retorna o corretor escolhido (lead já atribuído), ou null. */
async function atribuirPelaFilaFixa(roleta: Roleta, leadId: string): Promise<{ corretorId: string; lead: typeof leads.$inferSelect } | null> {
  return db.transaction(async tx => {
    await tx.execute(sql`select id from roletas where id = ${roleta.id} for update`);
    const [atual] = await tx.select({ ultimo: roletas.ultimoCorretorId }).from(roletas).where(eq(roletas.id, roleta.id)).limit(1);
    const membros = await tx.select({
      corretorId: filasAtendimento.corretorId, posicao: filasAtendimento.posicao,
      bloqueado: perfis.bloqueado, ultimaAtribuicao: filasAtendimento.ultimaAtribuicao,
    }).from(filasAtendimento)
      .innerJoin(perfis, eq(perfis.id, filasAtendimento.corretorId))
      .where(eq(filasAtendimento.roletaId, roleta.id));
    // Roleta que acabou de entrar na fila fixa: continua de quem recebeu por último.
    let ultimo = atual?.ultimo ?? null;
    if (!ultimo) {
      const recente = membros.filter(m => m.ultimaAtribuicao)
        .sort((a, b) => b.ultimaAtribuicao!.getTime() - a.ultimaAtribuicao!.getTime())[0];
      ultimo = recente?.corretorId ?? null;
    }
    const escolhido = proximoDaFilaFixa(membros, ultimo);
    if (!escolhido) return null;

    const [lead] = await tx.update(leads).set({ corretorId: escolhido })
      .where(and(eq(leads.id, leadId), isNull(leads.corretorId))).returning();
    if (!lead) return null;
    await tx.update(roletas).set({ ultimoCorretorId: escolhido }).where(eq(roletas.id, roleta.id));
    await tx.update(filasAtendimento).set({ ultimaAtribuicao: new Date() })
      .where(and(eq(filasAtendimento.roletaId, roleta.id), eq(filasAtendimento.corretorId, escolhido)));
    return { corretorId: escolhido, lead };
  });
}

/** Distribui UM lead pro próximo corretor da roleta que o recebe (o que está em plantão e faz
 *  mais tempo que não recebe um lead DESSA roleta). Retorna o corretorId, ou null. */
export async function distribuirLead(io: SocketServer, imobiliariaId: string, leadId: string, opts: { semBolsao?: boolean; excluir?: string[] } = {}): Promise<string | null> {
  const [dados] = await db.select({
    canal: leads.canal, finalidade: leads.finalidade, sessaoWhatsappId: leads.sessaoWhatsappId, corretorId: leads.corretorId,
    iaStatus: leads.iaStatus, importacaoPendente: leads.importacaoPendente,
  }).from(leads).where(eq(leads.id, leadId)).limit(1);
  // Lead nas mãos do Agente de IA não entra na roleta (nem pelo "distribuir pendentes" do plantão):
  // quem manda pra roleta, quando terminar, é o próprio agente (lib/agenteIa.ts).
  // Lead de planilha ainda guardado também não: quem distribui é o dono/gerente pelo lote.
  if (!dados || dados.corretorId || dados.iaStatus === 'atendendo' || dados.importacaoPendente) return null;

  const roleta = await escolherRoleta(imobiliariaId, dados);
  if (!roleta) return null;

  // No modo "avisar corretor por WhatsApp" (ver notificarCorretorPorWhatsapp abaixo), o
  // corretor nunca abre o CRM — então "em plantão" deixa de fazer sentido como filtro:
  // todo membro da roleta (não bloqueado) é candidato, o tempo todo, em qualquer horário.
  const [imob] = await db.select({ semPlantao: imobiliarias.notificarCorretorWhatsapp })
    .from(imobiliarias).where(eq(imobiliarias.id, imobiliariaId)).limit(1);

  // E a ordem vira fila fixa (1, 2, 3… e volta), que é o que o corretor enxerga na tela e confere.
  let escolhido: { corretorId: string };
  let lead: typeof leads.$inferSelect;
  if (imob?.semPlantao) {
    const r = await atribuirPelaFilaFixa(roleta, leadId);
    if (!r) return null;
    escolhido = { corretorId: r.corretorId };
    lead = r.lead;
  } else {
    // Regras da v1: 1º da fila que está disponível (fora do almoço, sem 3 advertências, no turno, dentro
    // do expediente) recebe e vai pro fim. Ninguém disponível → o lead vai pro bolsão (REBATIDA).
    const proximo = await proximoDaFilaOka(roleta.id, new Date(), opts.excluir ?? []);
    if (!proximo) {
      // botão "Distribuir pela roleta" (dono): ninguém disponível → o lead fica onde está, em Leads Novos
      if (opts.semBolsao) return null;
      const [reb] = await db.select({ id: colunasKanban.id }).from(colunasKanban)
        .where(and(eq(colunasKanban.imobiliariaId, imobiliariaId), eq(colunasKanban.slug, 'rebatida'))).limit(1);
      if (reb) {
        const [semDono] = await db.update(leads).set({ colunaId: reb.id, entrouNaColunaEm: new Date() })
          .where(and(eq(leads.id, leadId), isNull(leads.corretorId))).returning();
        if (semDono) {
          registrarEvento(imobiliariaId, leadId, 'roleta', 'Nenhum corretor disponível na roleta — lead ficou no bolsão (rebatidas)', 'Roleta');
          io.to('imobiliaria:' + imobiliariaId).emit('lead:updated', semDono);
        }
      }
      return null;
    }
    escolhido = { corretorId: proximo };
    const agora = new Date();
    const [atribuido] = await db.update(leads).set({
      corretorId: proximo, dataAtribuicao: agora, primeiroContatoEm: null,
      proximoContatoEm: sql`coalesce(${leads.proximoContatoEm}, now())`,
    }).where(and(eq(leads.id, leadId), isNull(leads.corretorId))).returning();
    if (!atribuido) return null;
    await db.update(perfis).set({ ultimoLeadRecebidoEm: agora }).where(eq(perfis.id, proximo));
    lead = atribuido;
  }

  await db.insert(distribuicaoLog).values({ imobiliariaId, leadId, corretorId: escolhido.corretorId, origem: 'roleta', roletaId: roleta.id });
  const [corr] = await db.select({ nome: perfis.nome }).from(perfis).where(eq(perfis.id, escolhido.corretorId)).limit(1);
  registrarEvento(imobiliariaId, leadId, 'roleta', 'Distribuído pela roleta "' + roleta.nome + '" para ' + (corr?.nome ?? 'corretor'), 'Roleta');
  // v1: lead que chegou pelo WhatsApp do próprio corretor não gera esse aviso
  if (lead.canal !== 'WhatsApp') {
    await notificar({ perfilId: escolhido.corretorId, leadId: lead.id, tipo: 'lead_novo_atribuido', titulo: 'Novo lead recebido: ' + (lead.nome || lead.telefone) }, { push: false });
  }

  io.to('imobiliaria:' + imobiliariaId).emit('lead:updated', lead);
  enviarPush(escolhido.corretorId, {
    title: 'Novo lead pra você',
    body: `${lead.nome} caiu na sua carteira. Abra o CRM pra atender.`,
    url: '/kanban',
    tag: 'lead-' + lead.id,
  }).catch(() => {});
  // Lead que a IA reativou: a 1ª mensagem do corretor é a apresentação (com contexto), não o follow-up de lead novo
  if (lead.reativacaoStatus === 'roleta') {
    void import('./reativacao.js').then(m => m.apresentarCorretor(io, imobiliariaId, leadId, escolhido.corretorId))
      .then(ok => { if (!ok) void dispararGatilhoLeadNovo(io, imobiliariaId, leadId, escolhido.corretorId); })
      .catch(e => console.error('apresentação corretor:', (e as Error).message));
  } else void dispararGatilhoLeadNovo(io, imobiliariaId, leadId, escolhido.corretorId);
  void notificarCorretorPorWhatsapp(imobiliariaId, leadId, escolhido.corretorId, roleta.id, {
    nome: lead.nome, telefone: lead.telefone, email: lead.email, campanha: lead.campanha, canal: lead.canal,
    sessaoWhatsappId: lead.sessaoWhatsappId,
  }, roleta.sessaoWhatsappId ?? roleta.numeroPrimeiroContatoId ?? null);
  return escolhido.corretorId;
}

/** Roleta que recebe esse lead (mesma escolha da distribuição) — usada no SLA de 5 min. */
export async function roletaDoLead(imobiliariaId: string, leadId: string): Promise<string | null> {
  const [d] = await db.select({ canal: leads.canal, finalidade: leads.finalidade, sessaoWhatsappId: leads.sessaoWhatsappId }).from(leads).where(eq(leads.id, leadId)).limit(1);
  if (!d) return null;
  return (await escolherRoleta(imobiliariaId, d))?.id ?? null;
}

/** Distribui todos os leads da coluna "Lead Novo" que ainda estão sem corretor (round-robin).
 *  Chamado quando um corretor entra no plantão — pega o acúmulo que chegou com a equipe offline. */
export async function distribuirPendentes(io: SocketServer, imobiliariaId: string): Promise<number> {
  const [colNovo] = await db.select({ id: colunasKanban.id }).from(colunasKanban)
    .where(and(eq(colunasKanban.imobiliariaId, imobiliariaId), eq(colunasKanban.slug, 'novo'))).limit(1);
  if (!colNovo) return 0;

  const pendentes = await db.select({ id: leads.id }).from(leads)
    .where(and(eq(leads.imobiliariaId, imobiliariaId), eq(leads.colunaId, colNovo.id), isNull(leads.corretorId), eq(leads.importacaoPendente, false)))
    .orderBy(asc(leads.criadoEm));

  let n = 0;
  for (const p of pendentes) {
    const r = await distribuirLead(io, imobiliariaId, p.id);
    if (r) n++;
  }
  return n;
}
