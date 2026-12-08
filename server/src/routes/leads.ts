import { Router } from 'express';
import { z } from 'zod';
import { notificar } from '../lib/notificar.js';
import { avisarNovaPasta, avisarPendencia } from '../lib/credito.js';
import { and, asc, eq, gte, isNull, lt, sql, getTableColumns, or } from 'drizzle-orm';
import { db } from '../db/client.js';
import { leads, leadTags, mensagensWhatsapp, filasAtendimento, colunasKanban, eventosLead, perfis, tarefas, distribuicaoLog, recusasLead, imobiliarias, notificacoes, imoveis, descartesLeads, followupExecucoes } from '../db/schema.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { distribuirLead } from '../lib/roleta.js';
import {
  FUSO, MOTIVOS_DESCARTE_EXTREMO, MOTIVOS_DESCARTE_OBS_OBRIGATORIA, SLUGS_EXIGEM_AGENDAMENTO, SLUGS_EXIGEM_PROXIMO_CONTATO,
  calcularProximaCadencia, colunaPorSlug, distribuirLeads, hojeSp, vendaFechada,
} from '../lib/regrasOka.js';
import { inArray } from 'drizzle-orm';
import { registrarEvento } from '../lib/eventos.js';
import { dispararGatilhoLeadNovo, encerrarPorLead } from '../lib/followup.js';
import { desc } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { comOrigem } from '../lib/origemEtapa.js';
import type { Server as SocketServer } from 'socket.io';

export function leadsRouter(io: SocketServer) {
  const router = Router();
  router.use(requireAuth);

  // Corretor only ever sees their own leads; dono/gerente see everyone's in the imobiliária.
  router.get('/', async (req, res) => {
    const { imobiliariaId, role, sub } = req.auth!;
    // lead guardado de planilha (importacaoPendente) não aparece: fica na tela de Importações
    // ?parte=principal → leads em atendimento (a tela abre rápido); ?parte=arquivo → o resto (sem dono e
    // descartados/rebatidas, milhares), carregado em segundo plano. Sem parte = tudo.
    const arquivo = sql`(${leads.corretorId} is null and (${leads.descartadoEm} is not null
      or ${leads.colunaId} in (select id from colunas_kanban where slug in ('rebatida','descadastrar'))))`;
    const parte = req.query.parte === 'principal' ? sql`not ${arquivo}` : req.query.parte === 'arquivo' ? arquivo : undefined;
    const scoped = role === 'corretor'
      ? and(eq(leads.imobiliariaId, imobiliariaId), eq(leads.corretorId, sub), eq(leads.importacaoPendente, false))
      : and(eq(leads.imobiliariaId, imobiliariaId), eq(leads.importacaoPendente, false), parte);
    // sem os campos pesados que a lista não usa (respostas do Agente de IA, controle interno, id da v1)
    const { iaDados: _a, iaAguardandoDesde: _b, okaId: _c, recadastroOrigem: _d, iaTurnos: _e, iaMsgsCliente: _f,
      lembreteAniversarioAno: _g, lembretePosVendaEm: _h, ...colunasLista } = getTableColumns(leads);
    const rows = await db.select({ ...colunasLista, jaTeveCorretor: sql<boolean>`${leads.id} in (select lead_id from distribuicao_log)` }).from(leads).where(scoped);
    // etiquetas de cada lead (mesmo escopo — join por lead_id)
    const vinculos = await db.select({ leadId: leadTags.leadId, tagId: leadTags.tagId })
      .from(leadTags).innerJoin(leads, eq(leadTags.leadId, leads.id)).where(scoped);
    const porLead = new Map<string, string[]>();
    for (const v of vinculos) {
      const arr = porLead.get(v.leadId) ?? [];
      arr.push(v.tagId);
      porLead.set(v.leadId, arr);
    }
    res.json(rows.map(r => ({ ...r, tagIds: porLead.get(r.id) ?? [] })));
  });

  const createSchema = z.object({
    nome: z.string().min(1),
    telefone: z.string().min(8),
    email: z.string().email().optional(),
    fotoUrl: z.string().url().optional(),
    imovelInteresseId: z.string().uuid().optional(),
    imovelTitulo: z.string().optional(),
    imovelSub: z.string().optional(),
    campanha: z.string().optional(),
    valor: z.number().optional(),
    canal: z.enum(['WhatsApp', 'Instagram', 'Facebook', 'Indicacao', 'Manual', 'Site']).default('Manual'),
    finalidade: z.enum(['venda', 'locacao']).optional(),
    colunaId: z.string().uuid().optional(),
    corretorId: z.string().uuid().optional(),
  });

  router.post('/', async (req, res) => {
    const parsed = createSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos' });
    const { imobiliariaId, nome, role, sub } = req.auth!;
    // corretor que cadastra o lead fica com ele (a tela dele nem mostra o campo Corretor);
    // antes ficava sem atribuição e só dono/gerente viam.
    if (role === 'corretor') parsed.data.corretorId = sub;

    // Se veio ligado a um imóvel, puxa título/valor/subtítulo/finalidade reais dele.
    const extra: Record<string, unknown> = {};
    if (parsed.data.imovelInteresseId) {
      const [im] = await db.select().from(imoveis)
        .where(and(eq(imoveis.id, parsed.data.imovelInteresseId), eq(imoveis.imobiliariaId, imobiliariaId))).limit(1);
      if (im) {
        extra.imovelTitulo = im.titulo;
        extra.valor = im.preco;
        extra.imovelSub = [im.tipo, im.finalidade, [im.endereco, im.cidade].filter(Boolean).join(' · ')].filter(Boolean).join(' · ');
        if (!parsed.data.finalidade) extra.finalidade = im.finalidade === 'Alugar' ? 'locacao' : im.finalidade === 'Comprar' ? 'venda' : null;
      }
    }
    const [row] = await db.insert(leads).values({
      ...parsed.data, ...extra, imobiliariaId,
      ...(parsed.data.corretorId ? { dataAtribuicao: new Date() } : {}),
      valor: extra.valor != null ? String(extra.valor) : parsed.data.valor?.toString(),
    }).returning();
    registrarEvento(imobiliariaId, row.id, 'criado', 'Lead cadastrado manualmente (canal ' + row.canal + ')', nome);
    io.to('imobiliaria:' + imobiliariaId).emit('lead:created', row);
    res.status(201).json(row);
    if (row.corretorId) void dispararGatilhoLeadNovo(io, imobiliariaId, row.id, row.corretorId, true); // cadastrado à mão: não liga o robô sozinho (v1)
  });

  // Mover de coluna com as travas da v1: venda fechada/pendente não mexe, VENDA só pelo registro de
  // venda, Agendado/FID exige o compromisso marcado e as colunas de acompanhamento exigem um
  // próximo contato no futuro — o front manda a data junto (proximoContatoEm / dataVisita).
  const moveSchema = z.object({
    colunaId: z.string().uuid(),
    proximoContatoEm: z.string().datetime({ offset: true }).optional(),
    dataVisita: z.string().datetime({ offset: true }).optional(),
    tipoVisita: z.enum(['VISITA', 'FID']).optional(),
    // APROVADO: valores aprovados (financiamento obrigatório; subsídio e FGTS nem todo cliente tem)
    valorFinanciamento: z.number().positive().optional(),
    valorSubsidio: z.number().min(0).optional(),
    valorFgts: z.number().min(0).optional(),
  });

  router.patch('/:id/mover', async (req, res) => {
    const parsed = moveSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'colunaId inválido' });
    const { imobiliariaId, role, sub, nome } = req.auth!;
    const { colunaId, proximoContatoEm, dataVisita, tipoVisita, valorFinanciamento, valorSubsidio, valorFgts } = parsed.data;

    const scoped = role === 'corretor'
      ? and(eq(leads.id, req.params.id), eq(leads.imobiliariaId, imobiliariaId), eq(leads.corretorId, sub))
      : and(eq(leads.id, req.params.id), eq(leads.imobiliariaId, imobiliariaId));

    const [antes] = await db.select().from(leads).where(scoped).limit(1);
    if (!antes) return res.status(404).json({ error: 'Lead não encontrado' });
    const [col] = await db.select({ titulo: colunasKanban.titulo, slug: colunasKanban.slug }).from(colunasKanban)
      .where(and(eq(colunasKanban.id, colunaId), eq(colunasKanban.imobiliariaId, imobiliariaId))).limit(1);
    if (!col) return res.status(400).json({ error: 'Coluna não encontrada' });
    if (antes.colunaId === colunaId) return res.json(antes);

    if (vendaFechada(antes)) return res.status(409).json({ error: 'Negócio já fechado — não dá pra mudar a coluna.', motivo: 'venda_fechada' });
    if (antes.vendaPendenteAprovacao) return res.status(409).json({ error: 'Venda aguardando aprovação — não dá pra mudar a coluna agora.', motivo: 'venda_pendente' });
    if (col.slug === 'venda') {
      return res.status(409).json({ error: 'Pra levar o card pra VENDA, registre a venda (valor e empreendimento) — ela vai pra aprovação.', motivo: 'registrar_venda' });
    }
    const agora = Date.now();
    const extra: Partial<typeof leads.$inferInsert> = {};
    let textoAprovado = '';
    if (col.slug === 'aprovado') {
      if (!valorFinanciamento) {
        return res.status(409).json({ error: 'Pra levar o card pra APROVADO, informe o valor do financiamento aprovado.', motivo: 'aprovado' });
      }
      Object.assign(extra, {
        aprovadoFinanciamento: String(valorFinanciamento),
        aprovadoSubsidio: valorSubsidio ? String(valorSubsidio) : null,
        aprovadoFgts: valorFgts ? String(valorFgts) : null,
        aprovadoEm: new Date(),
      });
      const brl = (n: number) => n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
      textoAprovado = ' — Financiamento ' + brl(valorFinanciamento)
        + (valorSubsidio ? ' · Subsídio ' + brl(valorSubsidio) : '')
        + (valorFgts ? ' · FGTS ' + brl(valorFgts) : '');
    }
    if (col.slug && SLUGS_EXIGEM_AGENDAMENTO.includes(col.slug)) {
      const visita = dataVisita ? new Date(dataVisita) : antes.dataVisita;
      if (!visita || +visita <= agora) {
        return res.status(409).json({ error: '"' + col.titulo + '" exige a data e o horário do compromisso.', motivo: 'agendamento' });
      }
      if (dataVisita) {
        // já tinha compromisso do mesmo tipo (não realizado) e mudou a data = reagendou (roxo no calendário)
        const tipoNovo = tipoVisita ?? (col.slug === 'fid' ? 'FID' : 'VISITA');
        const reagendou = !!antes.dataVisita && antes.statusVisita !== 'REALIZADA' && (antes.tipoVisita || 'VISITA') === tipoNovo && +antes.dataVisita !== +visita;
        Object.assign(extra, { dataVisita: visita, tipoVisita: tipoNovo, statusVisita: reagendou ? 'REAGENDADA' : 'AGENDADA' });
      }
    } else if (col.slug && SLUGS_EXIGEM_PROXIMO_CONTATO.includes(col.slug)) {
      const prox = proximoContatoEm ? new Date(proximoContatoEm) : antes.proximoContatoEm;
      if (!prox || +prox <= agora) {
        return res.status(409).json({ error: 'Marque a data e o horário do próximo contato.', motivo: 'proximo_contato' });
      }
      if (proximoContatoEm) extra.proximoContatoEm = prox;
    } else if (proximoContatoEm) {
      extra.proximoContatoEm = new Date(proximoContatoEm);
    }

    const [row] = await comOrigem('corretor', tx => tx.update(leads)
      // entrou em ANÁLISE DE CRÉDITO: o alerta vermelho acende de novo até a gestão dar "Visto"
      .set({ colunaId, entrouNaColunaEm: new Date(), ultimaAcaoEm: new Date(), ...extra, ...(col.slug === 'credito' ? { creditoAprovadoEm: null } : {}) })
      .where(scoped)
      .returning());
    if (!row) return res.status(404).json({ error: 'Lead não encontrado' });
    registrarEvento(imobiliariaId, row.id, 'coluna', 'Movido para "' + col.titulo + '"' + textoAprovado
      + (extra.proximoContatoEm ? ' e agendou o próximo contato' : extra.dataVisita ? ' e marcou ' + (extra.tipoVisita ?? 'o compromisso') : ''), nome);
    if (col.slug === 'credito') void avisarNovaPasta(imobiliariaId, row).catch(e => console.error('crédito aviso:', e.message));
    // Oka 30/11 (item 5): o robô só para quando o corretor muda a etapa de verdade. Mudou de coluna com
    // o follow-up rodando → pausa ("corretor assumiu"); foi pra REBATIDA → saiu do funil, encerra.
    if (col.slug === 'rebatida') void encerrarPorLead(io, imobiliariaId, row.id, 'lead saiu do funil');
    else if (antes.colunaId !== colunaId) void encerrarPorLead(io, imobiliariaId, row.id, 'corretor mudou a etapa para "' + col.titulo + '"');
    io.to('imobiliaria:' + imobiliariaId).emit('lead:updated', row);
    res.json(row);
  });

  // Registrar uma chamada da cadência (Início → Chamada 5). Já agenda o próximo contato no
  // horário fixo (17h ou 11h do próximo dia útil) e manda o card pra TAREFAS.
  router.post('/:id/cadencia', async (req, res) => {
    const parsed = z.object({ cadencia: z.number().int().min(0).max(5) }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Cadência inválida' });
    const { imobiliariaId, role, sub, nome } = req.auth!;
    const scoped = role === 'corretor'
      ? and(eq(leads.id, req.params.id), eq(leads.imobiliariaId, imobiliariaId), eq(leads.corretorId, sub))
      : and(eq(leads.id, req.params.id), eq(leads.imobiliariaId, imobiliariaId));
    const [antes] = await db.select().from(leads).where(scoped).limit(1);
    if (!antes) return res.status(404).json({ error: 'Lead não encontrado' });
    const agora = new Date();
    const proximo = calcularProximaCadencia(agora);
    const set: Partial<typeof leads.$inferInsert> = {
      cadenciaChamada: parsed.data.cadencia, cadencia: parsed.data.cadencia ? 'Chamada ' + parsed.data.cadencia : 'Início',
      dataUltimaChamada: agora, proximoContatoEm: proximo, ultimaAcaoEm: agora,
    };
    // Oka 30/11 (item 5, caso da LETICIA): registrar chamada NÃO para o robô. Com o follow-up rodando,
    // só conta a chamada — o card fica na etapa dele e a régua segue.
    const [roboRodando] = await db.select({ id: followupExecucoes.id }).from(followupExecucoes)
      .where(and(eq(followupExecucoes.leadId, antes.id), eq(followupExecucoes.status, 'ativa'))).limit(1);
    if (!roboRodando && !vendaFechada(antes) && !antes.descartadoEm && !antes.vendaPendenteAprovacao) {
      const tarefasCol = await colunaPorSlug(imobiliariaId, 'atend');
      if (tarefasCol && antes.colunaId !== tarefasCol.id) Object.assign(set, { colunaId: tarefasCol.id, entrouNaColunaEm: agora });
    }
    if (roboRodando) delete set.proximoContatoEm;
    const [row] = await comOrigem('corretor', tx => tx.update(leads).set(set).where(scoped).returning());
    registrarEvento(imobiliariaId, row.id, 'cadencia', 'Cadência de chamada: ' + (parsed.data.cadencia ? 'Chamada ' + parsed.data.cadencia : 'Início')
      + (roboRodando ? ' · follow-up automático continua rodando'
        : ' · próximo contato ' + proximo.toLocaleString('pt-BR', { timeZone: FUSO, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })), nome);
    io.to('imobiliaria:' + imobiliariaId).emit('lead:updated', row);
    res.json(row);
  });

  // Descartar / devolver ao bolsão. Motivo extremo (Descadastrar, Já Comprou, Contato Errado...)
  // não descarta na hora: some do Kanban do corretor e espera a aprovação do dono/gerente.
  router.post('/:id/descartar', async (req, res) => {
    const parsed = z.object({ motivo: z.string().min(1).max(120), observacao: z.string().max(1000).optional() }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Escolha o motivo' });
    const { motivo } = parsed.data;
    const observacao = parsed.data.observacao?.trim() || null;
    if (MOTIVOS_DESCARTE_OBS_OBRIGATORIA.includes(motivo) && !observacao) {
      return res.status(400).json({ error: 'Esse motivo exige uma observação.' });
    }
    const { imobiliariaId, role, sub, nome } = req.auth!;
    const scoped = role === 'corretor'
      ? and(eq(leads.id, req.params.id), eq(leads.imobiliariaId, imobiliariaId), eq(leads.corretorId, sub))
      : and(eq(leads.id, req.params.id), eq(leads.imobiliariaId, imobiliariaId));
    const [antes] = await db.select().from(leads).where(scoped).limit(1);
    if (!antes) return res.status(404).json({ error: 'Lead não encontrado' });
    if (vendaFechada(antes) || antes.vendaPendenteAprovacao) return res.status(409).json({ error: 'Lead com venda registrada não pode ser descartado.' });

    await db.insert(descartesLeads).values({ imobiliariaId, leadId: antes.id, usuarioId: sub, motivo, observacao });
    const agora = new Date();
    let row;
    if (MOTIVOS_DESCARTE_EXTREMO.includes(motivo)) {
      [row] = await db.update(leads).set({ descartePendenteAprovacao: true, motivoDescarte: motivo, ultimaAcaoEm: agora })
        .where(eq(leads.id, antes.id)).returning();
      registrarEvento(imobiliariaId, antes.id, 'descarte', 'Pediu descarte (aguarda aprovação): ' + motivo + (observacao ? ' — ' + observacao : ''), nome);
      const gestores = await db.select({ id: perfis.id }).from(perfis)
        .where(and(eq(perfis.imobiliariaId, imobiliariaId), inArray(perfis.role, ['dono', 'gerente']), eq(perfis.bloqueado, false)));
      if (gestores.length) {
        await notificar(gestores.map(g => ({
          perfilId: g.id, leadId: antes.id, tipo: 'aprovacao_descarte', titulo: 'Descarte pra aprovar: ' + antes.nome, texto: motivo + ' · pedido por ' + nome,
        })));
      }
    } else {
      // vai pro bolsão sem corretor, sem próximo contato nem visita (não fica preso em Tarefas)
      const rebatida = await colunaPorSlug(imobiliariaId, 'rebatida');
      [row] = await db.update(leads).set({
        corretorId: null, colunaId: rebatida?.id ?? antes.colunaId, motivoDescarte: motivo, descartadoPor: sub, descartadoEm: agora,
        proximoContatoEm: null, dataVisita: null, statusVisita: null, ultimaAcaoEm: agora, entrouNaColunaEm: agora,
        ...(antes.iaStatus === 'atendendo' ? { iaStatus: 'pausado' as const, iaAguardandoDesde: null } : {}),
      }).where(eq(leads.id, antes.id)).returning();
      registrarEvento(imobiliariaId, antes.id, 'descarte', 'Lead devolvido: ' + motivo + (observacao ? ' — ' + observacao : ''), nome);
    }
    void encerrarPorLead(io, imobiliariaId, antes.id, 'lead descartado');
    io.to('imobiliaria:' + imobiliariaId).emit('lead:updated', row);
    res.json(row);
  });

  // Análise de Crédito (dono/gerente): "Visto" = documentação auditada, o alerta vermelho apaga.
  router.post('/:id/credito/visto', requireRole('dono', 'gerente'), async (req, res) => {
    const { imobiliariaId, nome } = req.auth!;
    const [row] = await db.update(leads).set({ creditoAprovadoEm: new Date(), ultimaAcaoEm: new Date() })
      .where(and(eq(leads.id, req.params.id), eq(leads.imobiliariaId, imobiliariaId))).returning();
    if (!row) return res.status(404).json({ error: 'Lead não encontrado' });
    registrarEvento(imobiliariaId, row.id, 'credito', 'Visto na Análise de Crédito — documentação auditada', nome);
    io.to('imobiliaria:' + imobiliariaId).emit('lead:updated', row);
    res.json(row);
  });

  // "Retornar com pendência": volta pro corretor em PENDENTE com a nota do que falta (modal pro corretor).
  router.post('/:id/credito/pendencia', requireRole('dono', 'gerente'), async (req, res) => {
    const parsed = z.object({ observacao: z.string().trim().min(1).max(1000) }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Escreva o que está faltando.' });
    const { imobiliariaId, nome } = req.auth!;
    const pendente = await colunaPorSlug(imobiliariaId, 'pendente');
    const [row] = await db.update(leads).set({
      ...(pendente ? { colunaId: pendente.id, entrouNaColunaEm: new Date() } : {}), ultimaAcaoEm: new Date(),
    }).where(and(eq(leads.id, req.params.id), eq(leads.imobiliariaId, imobiliariaId))).returning();
    if (!row) return res.status(404).json({ error: 'Lead não encontrado' });
    registrarEvento(imobiliariaId, row.id, 'alerta', 'Análise de Crédito retornada com pendência: ' + parsed.data.observacao, nome);
    await avisarPendencia(row, parsed.data.observacao);
    io.to('imobiliaria:' + imobiliariaId).emit('lead:updated', row);
    res.json(row);
  });

  // Registrar venda: NÃO fecha na hora — vai pra aprovação do dono/gerente (coluna não muda aqui).
  router.post('/:id/venda', async (req, res) => {
    const parsed = z.object({
      valor: z.number().positive(), dataVenda: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      empreendimento: z.string().max(200).optional(), unidade: z.string().max(60).optional(), torre: z.string().max(60).optional(),
      observacao: z.string().max(1000).optional(),
    }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Informe o valor e a data da venda.' });
    const d = parsed.data;
    if (d.dataVenda > hojeSp()) return res.status(400).json({ error: 'A data da venda não pode ser no futuro.' });
    const { imobiliariaId, role, sub, nome } = req.auth!;
    const scoped = role === 'corretor'
      ? and(eq(leads.id, req.params.id), eq(leads.imobiliariaId, imobiliariaId), eq(leads.corretorId, sub))
      : and(eq(leads.id, req.params.id), eq(leads.imobiliariaId, imobiliariaId));
    const [antes] = await db.select().from(leads).where(scoped).limit(1);
    if (!antes) return res.status(404).json({ error: 'Lead não encontrado' });
    if (vendaFechada(antes)) return res.status(409).json({ error: 'Esse lead já tem venda aprovada.' });
    const [row] = await db.update(leads).set({
      vendaPendenteAprovacao: true, valorVenda: String(d.valor), empreendimento: d.empreendimento || null,
      unidade: d.unidade || null, torre: d.torre || null, dataVendaInformada: d.dataVenda, ultimaAcaoEm: new Date(),
    }).where(eq(leads.id, antes.id)).returning();
    const dataBr = d.dataVenda.split('-').reverse().join('/');
    registrarEvento(imobiliariaId, antes.id, 'venda', `Venda enviada pra aprovação · data ${dataBr} · ${d.valor.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}`
      + ` · ${d.empreendimento || '-'} · unidade ${d.unidade || '-'} · torre ${d.torre || '-'}` + (d.observacao ? ' · ' + d.observacao : ''), nome);
    const gestores = await db.select({ id: perfis.id }).from(perfis)
      .where(and(eq(perfis.imobiliariaId, imobiliariaId), inArray(perfis.role, ['dono', 'gerente']), eq(perfis.bloqueado, false)));
    if (gestores.length) {
      await notificar(gestores.map(g => ({
        perfilId: g.id, leadId: antes.id, tipo: 'aprovacao_venda', titulo: 'Venda pra aprovar: ' + antes.nome, texto: 'Registrada por ' + nome,
      })));
    }
    io.to('imobiliaria:' + imobiliariaId).emit('lead:updated', row);
    res.json(row);
  });

  // Tirar o compromisso (visita/FID) marcado sem querer — some do card e da agenda.
  router.post('/:id/remover-compromisso', async (req, res) => {
    const { imobiliariaId, role, sub, nome } = req.auth!;
    const scoped = role === 'corretor'
      ? and(eq(leads.id, req.params.id), eq(leads.imobiliariaId, imobiliariaId), eq(leads.corretorId, sub))
      : and(eq(leads.id, req.params.id), eq(leads.imobiliariaId, imobiliariaId));
    const [antes] = await db.select().from(leads).where(scoped).limit(1);
    if (!antes) return res.status(404).json({ error: 'Lead não encontrado' });
    const [row] = await db.update(leads).set({ dataVisita: null, statusVisita: null, ultimaAcaoEm: new Date() }).where(eq(leads.id, antes.id)).returning();
    if (antes.dataVisita) {
      registrarEvento(imobiliariaId, antes.id, 'visita', 'Compromisso (' + (antes.tipoVisita || 'VISITA') + ') de '
        + antes.dataVisita.toLocaleString('pt-BR', { timeZone: FUSO, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) + ' removido do card', nome);
    }
    io.to('imobiliaria:' + imobiliariaId).emit('lead:updated', row);
    res.json(row);
  });

  // Transferir (um ou vários) leads pra um corretor — só dono/gerente. Avisa o corretor.
  router.post('/transferir', requireRole('dono', 'gerente'), async (req, res) => {
    // modo 'manter' (Lista do Kanban, dono 13/11 — igual ao "Transferir para..." da v1): só troca o dono do
    // lead; coluna, próximo contato e visita ficam como estão. Sem modo = regra de sempre (sem corretor →
    // LEAD NOVO, com corretor → REBATIDA do novo, próximo contato agora) — Bolsão e card usam essa.
    const parsed = z.object({
      leadIds: z.array(z.string().uuid()).min(1).max(500), corretorId: z.string().uuid(),
      modo: z.enum(['manter', 'rebatida']).optional(),
    }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Escolha os leads e o corretor' });
    const { imobiliariaId, nome } = req.auth!;
    const [corretor] = await db.select({ id: perfis.id, nome: perfis.nome }).from(perfis)
      .where(and(eq(perfis.id, parsed.data.corretorId), eq(perfis.imobiliariaId, imobiliariaId), eq(perfis.bloqueado, false))).limit(1);
    if (!corretor) return res.status(404).json({ error: 'Corretor não encontrado' });
    let rows: (typeof leads.$inferSelect)[];
    if (parsed.data.modo === 'manter') {
      const agora = new Date();
      rows = await db.update(leads).set({
        corretorId: corretor.id, dataAtribuicao: agora, ultimaAcaoEm: agora,
        // todo lead com corretor tem próximo contato (v1); quem já tinha mantém o dele
        proximoContatoEm: sql`coalesce(${leads.proximoContatoEm}, ${agora.toISOString()}::timestamptz)`,
      }).where(and(eq(leads.imobiliariaId, imobiliariaId), inArray(leads.id, parsed.data.leadIds))).returning();
      if (rows.length) {
        await db.insert(distribuicaoLog).values(rows.map(r => ({ imobiliariaId, leadId: r.id, corretorId: corretor.id, origem: 'transferencia' })));
        await notificar(rows.length <= 3
          ? rows.map(r => ({ perfilId: corretor.id, leadId: r.id, tipo: 'lead_novo_atribuido', titulo: 'Lead transferido pra você: ' + (r.nome || r.telefone) }))
          : [{ perfilId: corretor.id, leadId: rows[0].id, tipo: 'lead_novo_atribuido', titulo: rows.length + ' leads foram transferidos pra você', texto: 'Por ' + nome + ' — eles continuam na mesma etapa.' }]);
      }
    } else {
      rows = await distribuirLeads(imobiliariaId, parsed.data.leadIds, corretor.id, 'manual');
    }
    for (const r of rows) {
      registrarEvento(imobiliariaId, r.id, 'atribuicao', 'Transferido para ' + corretor.nome, nome);
      io.to('imobiliaria:' + imobiliariaId).emit('lead:updated', r);
      // a régua do corretor antigo para antes de a do novo (fluxo Geral) começar
      void encerrarPorLead(io, imobiliariaId, r.id, 'lead passou pra outro corretor')
        .then(() => dispararGatilhoLeadNovo(io, imobiliariaId, r.id, corretor.id));
    }
    res.json({ ok: true, total: rows.length });
  });

  const updateSchema = z.object({
    nome: z.string().min(1).optional(),
    telefone: z.string().min(8).optional(),
    email: z.string().email().optional(),
    campanha: z.string().max(200).nullable().optional(),
    corretorId: z.string().uuid().nullable().optional(),
    motivoDescarte: z.string().nullable().optional(),
    cadencia: z.string().nullable().optional(),
    finalidade: z.enum(['venda', 'locacao']).nullable().optional(),
    rendaDeclarada: z.number().optional(),
    // campos do card da v1
    temperatura: z.enum(['quente', 'morno', 'frio']).nullable().optional(),
    telefoneAlternativo: z.string().max(40).nullable().optional(),
    bairroInteresse: z.string().max(120).nullable().optional(),
    tipoImovelInteresse: z.string().max(120).nullable().optional(),
    referencia: z.string().max(200).nullable().optional(),
    linkDrive: z.string().max(500).nullable().optional(),
    saldoFgts: z.number().nullable().optional(),
    valorEntrada: z.number().nullable().optional(),
    dataNascimento: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    favorito: z.boolean().optional(),
    proximoContatoEm: z.string().datetime({ offset: true }).nullable().optional(),
    dataVisita: z.string().datetime({ offset: true }).optional(),
    tipoVisita: z.enum(['VISITA', 'FID']).optional(),
    statusVisita: z.enum(['AGENDADA', 'REALIZADA', 'DESMARCADA', 'REAGENDADA', 'FURO']).optional(),
  });
  // Rótulos pro histórico automático (v1: toda mudança no card vira registro, sem o corretor anotar).
  const ROTULOS: Record<string, string> = {
    nome: 'Nome', campanha: 'Campanha', telefone: 'Telefone', email: 'E-mail', temperatura: 'Temperatura', telefoneAlternativo: 'Telefone alternativo',
    bairroInteresse: 'Bairro de interesse', tipoImovelInteresse: 'Tipo de imóvel', referencia: 'Referência', linkDrive: 'Link do Drive',
    saldoFgts: 'Saldo FGTS', valorEntrada: 'Valor de entrada', rendaDeclarada: 'Renda familiar', dataNascimento: 'Data de nascimento',
    proximoContatoEm: 'Próximo contato', dataVisita: 'Data do compromisso', tipoVisita: 'Tipo de compromisso', statusVisita: 'Status do compromisso',
    favorito: 'Favorito',
  };
  const NUMERICOS = ['saldoFgts', 'valorEntrada'];
  const DATAS = ['proximoContatoEm', 'dataVisita'];

  router.patch('/:id', async (req, res) => {
    const parsed = updateSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos' });
    const { imobiliariaId, role, sub, nome } = req.auth!;
    const scoped = role === 'corretor'
      ? and(eq(leads.id, req.params.id), eq(leads.imobiliariaId, imobiliariaId), eq(leads.corretorId, sub))
      : and(eq(leads.id, req.params.id), eq(leads.imobiliariaId, imobiliariaId));

    const [antes] = await db.select().from(leads).where(scoped).limit(1);
    if (!antes) return res.status(404).json({ error: 'Lead não encontrado' });
    // corretor só troca o próprio lead de dono via "Transferir" (dono/gerente)
    if (role === 'corretor' && parsed.data.corretorId !== undefined && parsed.data.corretorId !== antes.corretorId) {
      return res.status(403).json({ error: 'Só dono ou gerente transferem lead.' });
    }
    // campanha de origem: só dono/gerente corrigem (ex.: lead de WhatsApp que chegou sem campanha)
    if (role === 'corretor' && parsed.data.campanha !== undefined) {
      return res.status(403).json({ error: 'Só dono ou gerente mudam a campanha.' });
    }
    const { rendaDeclarada, ...rest } = parsed.data;
    const conv: Record<string, unknown> = { ...rest };
    for (const k of NUMERICOS) if (conv[k] != null) conv[k] = String(conv[k]);
    for (const k of DATAS) if (typeof conv[k] === 'string') conv[k] = new Date(conv[k] as string);
    if (conv.dataVisita && !conv.statusVisita) conv.statusVisita = 'AGENDADA';
    // Atribuir ou descartar na mão tira o lead das mãos do Agente de IA.
    const tiraDaIa = antes.iaStatus === 'atendendo' && (!!rest.corretorId || !!rest.motivoDescarte);
    const [row] = await db.update(leads)
      .set({
        ...conv,
        ...(rendaDeclarada != null ? { rendaDeclarada: rendaDeclarada.toString() } : {}),
        ...(tiraDaIa ? { iaStatus: 'pausado' as const, iaAguardandoDesde: null } : {}),
        ultimaAcaoEm: new Date(),
      })
      .where(scoped)
      .returning();
    if (!row) return res.status(404).json({ error: 'Lead não encontrado' });
    const fmt = (k: string, v: unknown) => v == null || v === '' ? '—'
      : v instanceof Date ? v.toLocaleString('pt-BR', { timeZone: FUSO, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
      : k === 'favorito' ? (v ? 'sim' : 'não') : String(v);
    const mudancas = Object.keys(parsed.data).filter(k => ROTULOS[k])
      .map(k => [k, (antes as any)[k], (row as any)[k]] as const)
      .filter(([, a, d]) => String(a instanceof Date ? +a : a ?? '') !== String(d instanceof Date ? +d : d ?? ''))
      .map(([k, , d]) => ROTULOS[k] + ': ' + fmt(k, d));
    if (mudancas.length) registrarEvento(imobiliariaId, row.id, 'auto', 'Alterou ' + mudancas.join(' · '), nome);
    if (tiraDaIa) registrarEvento(imobiliariaId, row.id, 'ia', 'Agente de IA pausado: o lead foi ' + (rest.motivoDescarte ? 'descartado' : 'atribuído') + ' manualmente', nome);
    if (rest.corretorId !== undefined && rest.corretorId !== antes?.corretorId) {
      if (rest.corretorId) {
        const [c] = await db.select({ nome: perfis.nome }).from(perfis).where(eq(perfis.id, rest.corretorId)).limit(1);
        registrarEvento(imobiliariaId, row.id, 'atribuicao', 'Atribuído a ' + (c?.nome ?? 'corretor'), nome);
        // v1: todo lead que ganha corretor já nasce com próximo contato (tarefa pra hoje)
        const agora = new Date();
        await db.update(leads).set({ dataAtribuicao: agora, ...(row.proximoContatoEm ? {} : { proximoContatoEm: agora }) }).where(eq(leads.id, row.id));
        Object.assign(row, { dataAtribuicao: agora, proximoContatoEm: row.proximoContatoEm ?? agora });
        void dispararGatilhoLeadNovo(io, imobiliariaId, row.id, rest.corretorId);
      } else {
        registrarEvento(imobiliariaId, row.id, 'atribuicao', 'Removido do corretor', nome);
        void encerrarPorLead(io, imobiliariaId, row.id, 'lead sem corretor');
      }
    }
    if (rest.motivoDescarte && rest.motivoDescarte !== antes?.motivoDescarte) {
      registrarEvento(imobiliariaId, row.id, 'descarte', 'Descartado: ' + rest.motivoDescarte, nome);
      void encerrarPorLead(io, imobiliariaId, row.id, 'lead descartado');
      // descarte manda o lead pro bolsão (coluna Rebatida) e tira o corretor
      const [colReb] = await db.select({ id: colunasKanban.id }).from(colunasKanban)
        .where(and(eq(colunasKanban.imobiliariaId, imobiliariaId), eq(colunasKanban.slug, 'rebatida'))).limit(1);
      if (colReb && row.colunaId !== colReb.id) {
        const [movido] = await db.update(leads).set({ colunaId: colReb.id, corretorId: null, entrouNaColunaEm: new Date() }).where(eq(leads.id, row.id)).returning();
        if (movido) { io.to('imobiliaria:' + imobiliariaId).emit('lead:updated', movido); return res.json(movido); }
      }
    }
    // Marcou VISITA no card → o card vai sozinho pra coluna AGENDADO (gerente 19/11). Não puxa de volta
    // quem já está mais pra frente no funil (visitou, crédito, aprovado, FID, venda…) nem lead fora do funil.
    if (rest.dataVisita && row.tipoVisita !== 'FID' && row.corretorId && !vendaFechada(row) && !row.vendaPendenteAprovacao && !row.descartadoEm) {
      const colAgendado = await colunaPorSlug(imobiliariaId, 'visita');
      const [colAtual] = row.colunaId ? await db.select({ slug: colunasKanban.slug }).from(colunasKanban).where(eq(colunasKanban.id, row.colunaId)).limit(1) : [];
      const NAO_PUXA = ['visita', 'visitou', 'cobrar_doc', 'pendente', 'credito', 'aprovado', 'fid', 'reprovado', 'restricao', 'venda', 'descarte', 'descadastrar'];
      if (colAgendado && row.colunaId !== colAgendado.id && !NAO_PUXA.includes(colAtual?.slug ?? '')) {
        const [movido] = await db.update(leads).set({ colunaId: colAgendado.id, entrouNaColunaEm: new Date() }).where(eq(leads.id, row.id)).returning();
        if (movido) {
          Object.assign(row, movido);
          registrarEvento(imobiliariaId, row.id, 'coluna', 'Movido para "AGENDADO" (visita marcada)', nome);
          void encerrarPorLead(io, imobiliariaId, row.id, 'visita agendada');
        }
      }
    }
    io.to('imobiliaria:' + imobiliariaId).emit('lead:updated', row);
    res.json(row);
  });

  // Corretor recusa um lead que caiu pra ele — volta pra roleta (ele vai pro fim da fila).
  router.post('/:id/recusar', async (req, res) => {
    const { imobiliariaId, sub, nome } = req.auth!;
    // porTempo = o corretor não respondeu o popup a tempo (o front recusa sozinho)
    const porTempo = req.body?.porTempo === true;
    const [lead] = await db.select().from(leads)
      .where(and(eq(leads.id, req.params.id), eq(leads.imobiliariaId, imobiliariaId), eq(leads.corretorId, sub))).limit(1);
    if (!lead) return res.status(404).json({ error: 'Lead não encontrado ou não é seu' });

    await db.update(leads).set({ corretorId: null }).where(eq(leads.id, lead.id));
    // quem recusou vai pro fim: marca ultimaAtribuicao como agora
    await db.update(filasAtendimento).set({ ultimaAtribuicao: new Date() }).where(eq(filasAtendimento.corretorId, sub));
    io.to('imobiliaria:' + imobiliariaId).emit('lead:updated', { ...lead, corretorId: null });
    registrarEvento(imobiliariaId, lead.id, 'recusa', porTempo
      ? nome + ' não respondeu ao lead a tempo — devolvido à roleta'
      : 'Lead recusado por ' + nome + ' — devolvido à roleta', nome);
    const [recusa] = await db.insert(recusasLead).values({ imobiliariaId, leadId: lead.id, corretorId: sub, motivo: porTempo ? 'sem_resposta' : 'recusou' }).returning();
    await encerrarPorLead(io, imobiliariaId, lead.id, 'lead recusado');

    const novoCorretor = await distribuirLead(io, imobiliariaId, lead.id);
    if (novoCorretor) await db.update(recusasLead).set({ redistribuidoParaId: novoCorretor }).where(eq(recusasLead.id, recusa.id));
    res.json({ ok: true, redistribuido: !!novoCorretor });
  });

  // Limpa só a conversa de WhatsApp do lead (o lead continua). Só dono/gerente.
  router.delete('/:id/conversa', requireRole('dono', 'gerente'), async (req, res) => {
    const { imobiliariaId } = req.auth!;
    const [lead] = await db.select({ id: leads.id }).from(leads)
      .where(and(eq(leads.id, req.params.id), eq(leads.imobiliariaId, imobiliariaId))).limit(1);
    if (!lead) return res.status(404).json({ error: 'Lead não encontrado' });
    await db.delete(mensagensWhatsapp).where(eq(mensagensWhatsapp.leadId, lead.id));
    io.to('imobiliaria:' + imobiliariaId).emit('conversa:limpa', { leadId: lead.id });
    res.json({ ok: true });
  });

  // Exclui o lead do CRM inteiro (conversa, etiquetas, tudo — FKs ON DELETE CASCADE).
  // SÓ dono/gerente — corretor não apaga lead do CRM (usa "Descartar" pra tirar do funil).
  router.delete('/:id', requireRole('dono', 'gerente'), async (req, res) => {
    const { imobiliariaId } = req.auth!;
    const [lead] = await db.select({ id: leads.id }).from(leads)
      .where(and(eq(leads.id, req.params.id), eq(leads.imobiliariaId, imobiliariaId))).limit(1);
    if (!lead) return res.status(404).json({ error: 'Lead não encontrado' });
    await db.delete(leads).where(eq(leads.id, lead.id));
    io.to('imobiliaria:' + imobiliariaId).emit('lead:removido', { id: lead.id });
    res.json({ ok: true });
  });

  // --- "+ Mais Rebatidas" (v1 puxar_mais_rebatidas): 10 por clique, 50 por dia, filtro de cidade,
  // nunca devolve lead que já foi desse corretor, descartado só depois da quarentena do motivo.
  // Trava se o corretor tiver tarefa atrasada de verdade (contato marcado pra um dia que já passou).
  const LIMITE_DIA = 50, POR_CLIQUE = 10;
  const COM_ACENTO = 'áàâãäéèêëíìîïóòôõöúùûüçÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇ', SEM_ACENTO = 'aaaaaeeeeiiiiooooouuuucAAAAAEEEEIIIIOOOOOUUUUC';
  async function statusRebatidas(imobiliariaId: string, corretorId: string) {
    const inicioDia = new Date(hojeSp() + 'T00:00:00-03:00');
    const [{ n: puxadasHoje }] = await db.select({ n: sql<number>`count(*)::int` }).from(distribuicaoLog)
      .where(and(eq(distribuicaoLog.corretorId, corretorId), eq(distribuicaoLog.origem, 'rebatida-puxada'), gte(distribuicaoLog.criadoEm, inicioDia)));
    const [{ n: tarefasAtrasadas }] = await db.select({ n: sql<number>`count(*)::int` }).from(leads)
      .leftJoin(colunasKanban, eq(colunasKanban.id, leads.colunaId))
      .where(and(eq(leads.corretorId, corretorId), lt(leads.proximoContatoEm, inicioDia), isNull(leads.descartadoEm),
        eq(leads.descartePendenteAprovacao, false), eq(leads.vendaPendenteAprovacao, false), isNull(leads.dataFechamento),
        // lead com o robô do follow-up rodando não é tarefa atrasada do corretor
        sql`${leads.id} not in (select e.lead_id from followup_execucoes e where e.status = 'ativa')`));
    const [{ n: disponiveis }] = await db.select({ n: sql<number>`count(*)::int` }).from(leads)
      .where(and(eq(leads.imobiliariaId, imobiliariaId), condicaoBolsao(corretorId, null)));
    return { limite: LIMITE_DIA, porClique: POR_CLIQUE, puxadasHoje, tarefasAtrasadas, disponiveis };
  }
  /** O corretor já atendeu esse lead alguma vez? (Oka 29/11: "não puxar lead que eu já conversei".)
   *  O histórico de distribuição importado da v1 veio sem o nome do corretor em muitos casos ("Atribuído
   *  a corretor"), então além dele conta: mensagem que o corretor mandou, follow-up rodando no nome dele,
   *  ou ele mesmo ter devolvido/registrado chamada/movido o card. */
  function jaAtendeu(corretorId: string) {
    // "in (… union …)" vira uma tabela de hash só: 150 ms contra 1,5 s dos "exists" por lead (10 mil leads no bolsão)
    return sql`(${leads.id} in (
      select x.lead_id from (
      select d.lead_id from distribuicao_log d where d.corretor_id = ${corretorId}
      union select m.lead_id from mensagens_whatsapp m where m.enviado_por = ${corretorId}
      union select f.lead_id from followup_execucoes f where f.corretor_id = ${corretorId}
      union select e.lead_id from eventos_lead e where e.ator_nome = (select p.nome from perfis p where p.id = ${corretorId})
        and (e.descricao like 'Lead devolvido%' or e.tipo in ('cadencia', 'coluna')
          or e.descricao like 'Cadência de chamada alterado%' or e.descricao like 'Moveu o card%')
      ) x where x.lead_id is not null))`;
  }
  /** Lead que pode ser puxado: sem dono, sem descarte pendente, fora da quarentena, que nunca foi desse corretor. */
  function condicaoBolsao(corretorId: string, cidade: string | null) {
    return and(
      isNull(leads.corretorId), eq(leads.descartePendenteAprovacao, false), eq(leads.importacaoPendente, false),
      sql`coalesce(${leads.iaStatus}::text, '') <> 'atendendo'`,
      cidade ? sql`lower(btrim(translate(${leads.bairroInteresse}, ${COM_ACENTO}, ${SEM_ACENTO}))) = lower(btrim(translate(${cidade}, ${COM_ACENTO}, ${SEM_ACENTO})))` : undefined,
      sql`not ${jaAtendeu(corretorId)}`,
      sql`(${leads.descartadoEm} is null
        or (${leads.motivoDescarte} = 'Sem Resposta' and ${leads.descartadoEm} <= now() - interval '3 days')
        or (${leads.motivoDescarte} = 'Parou de Responder' and ${leads.descartadoEm} <= now() - interval '5 days')
        or (${leads.motivoDescarte} in ('Sem Interesse', 'Aprovado/Desistiu') and ${leads.descartadoEm} <= now() - interval '20 days'))`,
    );
  }

  // Calendário da equipe (Vitor 25/11): todo mundo vê as visitas/FID marcadas de todos os corretores, pra
  // saber quem está ocupado em qual horário. Corretor não vê nome/telefone do lead dos outros — só quem,
  // quando, tipo e situação.
  router.get('/agenda-equipe', async (req, res) => {
    const { imobiliariaId, role, sub } = req.auth!;
    const rows = await db.select({
      id: leads.id, nome: leads.nome, corretorId: leads.corretorId, corretorNome: perfis.nome,
      dataVisita: leads.dataVisita, tipoVisita: leads.tipoVisita, statusVisita: leads.statusVisita,
    }).from(leads).innerJoin(perfis, eq(perfis.id, leads.corretorId))
      .where(and(eq(leads.imobiliariaId, imobiliariaId), isNull(leads.descartadoEm), eq(leads.importacaoPendente, false),
        sql`${leads.dataVisita} between now() - interval '62 days' and now() + interval '180 days'`));
    const verTudo = role !== 'corretor';
    res.json(rows.map(r => ({
      ...r, id: verTudo || r.corretorId === sub ? r.id : null, nome: verTudo || r.corretorId === sub ? r.nome : null,
    })));
  });

  // Ids dos leads sem dono que quem está logado já atendeu — filtro "esconder os que já atendi" do Bolsão.
  router.get('/rebatidas/ja-atendi', async (req, res) => {
    const { imobiliariaId, sub } = req.auth!;
    const rows = await db.select({ id: leads.id }).from(leads)
      .where(and(eq(leads.imobiliariaId, imobiliariaId), isNull(leads.corretorId), jaAtendeu(sub)));
    res.json(rows.map(r => r.id));
  });

  // Botão "Distribuir pela roleta" da aba Leads Novos (Oka 30/11): manda pela roleta, um por um, os leads
  // sem dono que nunca tiveram corretor. Quem não acha ninguém disponível fica onde está (não cai no bolsão).
  router.post('/novos/distribuir-roleta', requireRole('dono', 'gerente'), async (req, res) => {
    const { imobiliariaId, nome } = req.auth!;
    const ids = z.array(z.string().uuid()).max(2000).optional().safeParse(req.body?.leadIds);
    const pendentes = await db.select({ id: leads.id }).from(leads)
      .where(and(eq(leads.imobiliariaId, imobiliariaId), isNull(leads.corretorId), isNull(leads.descartadoEm),
        eq(leads.descartePendenteAprovacao, false), eq(leads.importacaoPendente, false),
        sql`coalesce(${leads.iaStatus}::text, '') <> 'atendendo'`,
        sql`${leads.id} not in (select lead_id from distribuicao_log where lead_id is not null)`,
        ids.success && ids.data?.length ? inArray(leads.id, ids.data) : undefined))
      .orderBy(asc(leads.criadoEm));
    let distribuidos = 0;
    for (const p of pendentes) {
      if (await distribuirLead(io, imobiliariaId, p.id, { semBolsao: true })) {
        distribuidos++;
        registrarEvento(imobiliariaId, p.id, 'roleta', 'Enviado pra roleta pelo botão "Distribuir pela roleta"', nome);
      }
    }
    res.json({ total: pendentes.length, distribuidos, semCorretor: pendentes.length - distribuidos });
  });

  router.get('/rebatidas/status', async (req, res) => {
    const { imobiliariaId, sub } = req.auth!;
    res.json(await statusRebatidas(imobiliariaId, sub));
  });

  // Cidades/bairros dos leads sem dono (grafias parecidas viram uma opção só).
  router.get('/rebatidas/cidades', async (req, res) => {
    const rows = await db.select({ b: leads.bairroInteresse, n: sql<number>`count(*)::int` }).from(leads)
      .where(and(eq(leads.imobiliariaId, req.auth!.imobiliariaId), isNull(leads.corretorId), sql`btrim(coalesce(${leads.bairroInteresse}, '')) <> ''`))
      .groupBy(leads.bairroInteresse);
    const norm = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase().replace(/\s+/g, ' ');
    const melhor = new Map<string, { b: string; n: number }>();
    for (const r of rows) { const k = norm(r.b!); const m = melhor.get(k); if (!m || r.n > m.n) melhor.set(k, { b: r.b!, n: r.n }); }
    res.json([...melhor.values()].map(x => x.b).sort((a, b) => a.localeCompare(b)));
  });

  router.post('/rebatidas/puxar', async (req, res) => {
    const { imobiliariaId, sub, nome, role } = req.auth!;
    const alvoId = role !== 'corretor' && typeof req.body?.corretorId === 'string' ? req.body.corretorId : sub;
    const cidade = typeof req.body?.cidade === 'string' && req.body.cidade.trim() ? req.body.cidade.trim() : null;
    const s = await statusRebatidas(imobiliariaId, alvoId);
    if (s.tarefasAtrasadas > 0) return res.status(409).json({ error: 'Resolva suas ' + s.tarefasAtrasadas + ' tarefa(s) atrasada(s) antes de puxar rebatidas.', motivo: 'tarefas' });
    if (s.puxadasHoje >= LIMITE_DIA) return res.status(409).json({ error: 'Limite diário de ' + LIMITE_DIA + ' rebatidas atingido.', motivo: 'limite' });
    const qtd = Math.min(POR_CLIQUE, LIMITE_DIA - s.puxadasHoje);
    const rebatida = await colunaPorSlug(imobiliariaId, 'rebatida');
    // Oka 30/11: lote misturado — 4 antigos, 3 de médio prazo, 3 recentes (por clique de 10). O bolsão
    // disponível pra ele é dividido em 3 terços pela data de entrada; dos antigos e médios vêm os mais
    // velhos de cada terço, dos recentes vêm os mais novos.
    const todos = await db.select({ id: leads.id, motivo: leads.motivoDescarte, coluna: colunasKanban.titulo }).from(leads)
      .leftJoin(colunasKanban, eq(colunasKanban.id, leads.colunaId))
      .where(and(eq(leads.imobiliariaId, imobiliariaId), condicaoBolsao(alvoId, cidade)))
      .orderBy(asc(leads.criadoEm));
    let candidatos = todos;
    if (todos.length > qtd) {
      const t = Math.floor(todos.length / 3);
      const qAnt = Math.round(qtd * 0.4), qRec = Math.round(qtd * 0.3), qMed = qtd - qAnt - qRec;
      candidatos = [...todos.slice(0, qAnt), ...todos.slice(t, t + qMed), ...todos.slice(todos.length - qRec)];
    }
    const agora = new Date();
    const lote = randomUUID(); // os leads deste clique (log de rebatidas por lote — Oka 20/11)
    const puxados: (typeof leads.$inferSelect)[] = [];
    for (const c of candidatos) {
      const [row] = await comOrigem('rebatida', tx => tx.update(leads).set({
        corretorId: alvoId, colunaId: rebatida?.id, entrouNaColunaEm: agora, proximoContatoEm: agora, dataVisita: null, statusVisita: null,
        dataAtribuicao: agora, primeiroContatoEm: null, descartadoEm: null, descartadoPor: null, motivoDescarte: null, ultimaAcaoEm: agora,
      }).where(and(eq(leads.id, c.id), isNull(leads.corretorId))).returning());
      if (!row) continue;
      puxados.push(row);
      await db.insert(distribuicaoLog).values({
        imobiliariaId, leadId: row.id, corretorId: alvoId, origem: 'rebatida-puxada', lote,
        etapaOrigem: c.motivo ? 'Descartado: ' + c.motivo : c.coluna ?? 'Bolsão',
      });
      registrarEvento(imobiliariaId, row.id, 'roleta', 'Rebatida puxada do bolsão' + (alvoId === sub ? ' por ' + nome : ''), nome);
      io.to('imobiliaria:' + imobiliariaId).emit('lead:updated', row);
      // v1 (trigger followup_disparo_automatico): lead que ganha corretor liga o fluxo Geral dele —
      // inclusive rebatida puxada (Vitor 13/11: o geral não chamava o lead que vinha da rebatida)
      void dispararGatilhoLeadNovo(io, imobiliariaId, row.id, alvoId);
    }
    if (!puxados.length) return res.status(404).json({ error: cidade ? 'Nenhuma rebatida disponível em ' + cidade + '.' : 'Nenhuma rebatida disponível no bolsão agora.', motivo: 'vazio' });
    res.json({ leads: puxados, lead: puxados[0], total: puxados.length, status: await statusRebatidas(imobiliariaId, alvoId) });
  });

  // Reativar descartado (v1 reativar_lead, dono/gerente): volta pro bolsão do zero, sem dono e sem o descarte.
  router.post('/:id/reativar', requireRole('dono', 'gerente'), async (req, res) => {
    const { imobiliariaId, nome } = req.auth!;
    const rebatida = await colunaPorSlug(imobiliariaId, 'rebatida');
    const [row] = await db.update(leads).set({
      corretorId: null, descartadoEm: null, descartadoPor: null, motivoDescarte: null, descartePendenteAprovacao: false,
      colunaId: rebatida?.id, tentativasContato: 0, proximoContatoEm: null, dataVisita: null, ultimaAcaoEm: new Date(), entrouNaColunaEm: new Date(),
    }).where(and(eq(leads.id, req.params.id), eq(leads.imobiliariaId, imobiliariaId))).returning();
    if (!row) return res.status(404).json({ error: 'Lead não encontrado' });
    registrarEvento(imobiliariaId, row.id, 'descarte', 'Lead reativado — voltou pro bolsão', nome);
    io.to('imobiliaria:' + imobiliariaId).emit('lead:updated', row);
    res.json(row);
  });

  // Linha do tempo do lead (eventos reais registrados pelo sistema + notas manuais).
  router.get('/:id/eventos', async (req, res) => {
    const { imobiliariaId, role, sub } = req.auth!;
    const scoped = role === 'corretor'
      ? and(eq(leads.id, req.params.id), eq(leads.imobiliariaId, imobiliariaId), eq(leads.corretorId, sub))
      : and(eq(leads.id, req.params.id), eq(leads.imobiliariaId, imobiliariaId));
    const [lead] = await db.select({ id: leads.id, desde: sql<Date>`coalesce(${leads.dataAtribuicao}, ${leads.criadoEm})` }).from(leads).where(scoped).limit(1);
    if (!lead) return res.status(404).json({ error: 'Lead não encontrado' });
    // v1 "higienização" (dono 13/11): o corretor só vê o histórico de quando ELE recebeu o lead pra frente.
    // Como o lead chegou e as respostas do formulário (renda, cidade...) continuam visíveis pra ele.
    const rows = await db.select().from(eventosLead)
      .where(and(eq(eventosLead.leadId, lead.id), role === 'corretor'
        ? or(gte(eventosLead.criadoEm, new Date(lead.desde)), inArray(eventosLead.tipo, ['criado', 'formulario']))
        : undefined))
      .orderBy(desc(eventosLead.criadoEm));
    res.json(rows);
  });

  // Nota manual na linha do tempo.
  router.post('/:id/eventos', async (req, res) => {
    const parsed = z.object({ texto: z.string().min(1).max(1000) }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Texto obrigatório' });
    const { imobiliariaId, role, sub, nome } = req.auth!;
    const scoped = role === 'corretor'
      ? and(eq(leads.id, req.params.id), eq(leads.imobiliariaId, imobiliariaId), eq(leads.corretorId, sub))
      : and(eq(leads.id, req.params.id), eq(leads.imobiliariaId, imobiliariaId));
    const [lead] = await db.select({ id: leads.id }).from(leads).where(scoped).limit(1);
    if (!lead) return res.status(404).json({ error: 'Lead não encontrado' });
    const [row] = await db.insert(eventosLead)
      .values({ imobiliariaId, leadId: lead.id, tipo: 'nota', descricao: parsed.data.texto, atorNome: nome })
      .returning();
    res.status(201).json(row);
  });

  return router;
}
