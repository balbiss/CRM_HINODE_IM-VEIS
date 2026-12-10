import { Router } from 'express';
import { z } from 'zod';
import { and, asc, desc, eq, sql, gte } from 'drizzle-orm';
import { db } from '../db/client.js';
import { leads, mensagensWhatsapp } from '../db/schema.js';
import { requireAuth } from '../middleware/auth.js';
import { despacharPeloWhatsapp } from './whatsapp.js';
import { pausarIa } from '../lib/agenteIa.js';
import type { Server as SocketServer } from 'socket.io';

/** Carrega o lead e confere que quem está pedindo pode ver essa conversa: precisa ser da mesma
 * imobiliária, e se for corretor, o lead precisa ser dele (mesma régua de leads.ts). */
export async function carregarLeadAutorizado(leadId: string, imobiliariaId: string, role: string, sub: string) {
  const [lead] = await db.select().from(leads).where(and(eq(leads.id, leadId), eq(leads.imobiliariaId, imobiliariaId))).limit(1);
  if (!lead) return null;
  if (role === 'corretor' && lead.corretorId !== sub) return undefined;
  return lead;
}

/** Mensagem a partir de quando o corretor atual recebeu o lead (v1: created_at >= data_atribuicao).
 *  Lead que a IA reativou e passou pra roleta: o corretor vê também a conversa da IA (desde que ela
 *  chamou) — Oka/Vitor 10/12: o card chegava sem a conversa e o corretor não sabia o que já foi dito. */
const desdeQuePegou = sql`${mensagensWhatsapp.enviadoEm} >= coalesce(case when ${leads.reativacaoStatus} = 'roleta' then least(${leads.reativacaoEm}, ${leads.dataAtribuicao}) end, ${leads.dataAtribuicao}, ${leads.criadoEm})`;

function inicioVisivelDoLead(lead: { dataAtribuicao: Date | null; criadoEm: Date; reativacaoStatus: string | null; reativacaoEm: Date | null }): Date {
  const base = lead.dataAtribuicao ?? lead.criadoEm;
  return lead.reativacaoStatus === 'roleta' && lead.reativacaoEm && lead.reativacaoEm < base ? lead.reativacaoEm : base;
}

export function mensagensRouter(io: SocketServer) {
  const router = Router();
  router.use(requireAuth);

  // Lista só os leads que JÁ tiveram alguma mensagem de verdade — evita a tela de Conversas
  // ter que lidar com todo mundo da base (com 10k+ leads reais, isso ficava enorme e inútil,
  // já que a maioria nunca trocou mensagem nenhuma pelo CRM ainda).
  router.get('/', async (req, res) => {
    const { imobiliariaId, role, sub } = req.auth!;
    // corretor: só os leads dele e só as mensagens de quando ELE pegou o lead pra frente (v1 "higienização")
    const scoped = role === 'corretor'
      ? and(eq(leads.imobiliariaId, imobiliariaId), eq(leads.corretorId, sub), desdeQuePegou)
      : eq(leads.imobiliariaId, imobiliariaId);

    const rows = await db.select({
      leadId: mensagensWhatsapp.leadId,
      texto: mensagensWhatsapp.texto,
      anexoTipo: mensagensWhatsapp.anexoTipo,
      direcao: mensagensWhatsapp.direcao,
      enviadoEm: mensagensWhatsapp.enviadoEm,
    })
      .from(mensagensWhatsapp)
      .innerJoin(leads, eq(leads.id, mensagensWhatsapp.leadId))
      .where(scoped)
      .orderBy(desc(mensagensWhatsapp.enviadoEm));

    const ultimaPorLead = new Map<string, typeof rows[number]>();
    for (const row of rows) if (!ultimaPorLead.has(row.leadId)) ultimaPorLead.set(row.leadId, row);

    // não lidas (recebidas e ainda não vistas) por lead
    const naoLidas = await db.select({ leadId: mensagensWhatsapp.leadId, n: sql<number>`count(*)::int` })
      .from(mensagensWhatsapp)
      .innerJoin(leads, eq(leads.id, mensagensWhatsapp.leadId))
      .where(and(scoped, eq(mensagensWhatsapp.direcao, 'in'), eq(mensagensWhatsapp.lida, false)))
      .groupBy(mensagensWhatsapp.leadId);
    const nlMap = new Map(naoLidas.map(r => [r.leadId, r.n]));

    res.json([...ultimaPorLead.values()].map(r => ({ ...r, naoLidas: nlMap.get(r.leadId) ?? 0 })));
  });

  router.get('/:leadId', async (req, res) => {
    const { imobiliariaId, role, sub } = req.auth!;
    const lead = await carregarLeadAutorizado(req.params.leadId, imobiliariaId, role, sub);
    if (lead === null) return res.status(404).json({ error: 'Lead não encontrado' });
    if (lead === undefined) return res.status(403).json({ error: 'Sem permissão para ver esta conversa' });
    // v1 "higienização" (dono 13/11): o corretor não vê a conversa de quem teve o lead antes dele —
    // só o que aconteceu desde que ele recebeu o lead. Dono e gerente veem tudo.
    const rows = await db.select().from(mensagensWhatsapp)
      .where(and(eq(mensagensWhatsapp.leadId, req.params.leadId),
        role === 'corretor' ? gte(mensagensWhatsapp.enviadoEm, inicioVisivelDoLead(lead)) : undefined))
      .orderBy(asc(mensagensWhatsapp.enviadoEm));

    // abrir a conversa marca as recebidas como lidas (o assistente de voz só consulta: ?consulta=1)
    if (req.query.consulta === '1') return res.json(rows);
    await db.update(mensagensWhatsapp)
      .set({ lida: true })
      .where(and(eq(mensagensWhatsapp.leadId, req.params.leadId), eq(mensagensWhatsapp.direcao, 'in'), eq(mensagensWhatsapp.lida, false)));
    io.to('imobiliaria:' + imobiliariaId).emit('conversa:lida', { leadId: req.params.leadId });

    res.json(rows);
  });

  const bodySchema = z.object({
    texto: z.string().min(1).optional(),
    anexoUrl: z.string().min(1).optional(),
    anexoTipo: z.enum(['imagem', 'video', 'documento', 'audio']).optional(),
    anexoNome: z.string().optional(),
    respostaA: z.string().uuid().optional(), // "responder" uma mensagem, igual ao WhatsApp
  }).refine(b => !!b.texto || !!b.anexoUrl, { message: 'Mensagem precisa ter texto ou anexo' });

  router.post('/:leadId', async (req, res) => {
    const parsed = bodySchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos' });
    const { imobiliariaId, role, sub } = req.auth!;
    const lead = await carregarLeadAutorizado(req.params.leadId, imobiliariaId, role, sub);
    if (lead === null) return res.status(404).json({ error: 'Lead não encontrado' });
    if (lead === undefined) return res.status(403).json({ error: 'Sem permissão para enviar nesta conversa' });

    // a mensagem citada tem que ser desta mesma conversa
    const [citada] = parsed.data.respostaA
      ? await db.select().from(mensagensWhatsapp).where(and(eq(mensagensWhatsapp.id, parsed.data.respostaA), eq(mensagensWhatsapp.leadId, lead.id))).limit(1)
      : [];

    const [row] = await db.insert(mensagensWhatsapp).values({
      leadId: req.params.leadId, direcao: 'out', canal: 'corretor', enviadoPor: sub, ackStatus: 1,
      respostaA: citada?.id ?? null,
      texto: parsed.data.texto ?? null,
      anexoUrl: parsed.data.anexoUrl ?? null,
      anexoTipo: parsed.data.anexoTipo ?? null,
      anexoNome: parsed.data.anexoNome ?? null,
    }).returning();

    io.to('imobiliaria:' + imobiliariaId).emit('mensagem:created', row);
    res.status(201).json(row);
    if (lead.iaStatus === 'atendendo') void pausarIa(io, lead.id, 'alguém da equipe respondeu pelo CRM');

    // dispara pelo WhatsApp (central ou do corretor) sem travar a resposta;
    // se não houver sessão conectada, a mensagem fica só no histórico do CRM.
    despacharPeloWhatsapp({
      imobiliariaId, leadId: lead.id, telefone: lead.telefone, corretorId: lead.corretorId, sessaoWhatsappId: lead.sessaoWhatsappId,
      texto: parsed.data.texto, anexoUrl: parsed.data.anexoUrl, anexoTipo: parsed.data.anexoTipo, anexoNome: parsed.data.anexoNome,
      citar: citada ? { waId: citada.waMessageId, chave: citada.waChave, deMim: citada.direcao === 'out' } : null,
    })
      .then(async r => {
        // grava o id do WhatsApp: o "visto" passa a atualizar e o eco que volta não duplica a mensagem
        if (r.enviado && r.waMessageId) {
          const [upd] = await db.update(mensagensWhatsapp).set({ waMessageId: r.waMessageId, waChave: r.waChave ?? null, ackStatus: 2 })
            .where(eq(mensagensWhatsapp.id, row.id)).returning().catch(() => []);
          if (upd) io.to('imobiliaria:' + imobiliariaId).emit('mensagem:ack', { id: upd.id, ackStatus: 2 });
        }
        if (!r.enviado && r.erro && r.erro !== 'NAO_OFICIAL_INDISPONIVEL' && r.erro !== 'nenhuma sessão conectada') console.warn('WhatsApp não enviou:', r.erro); })
      .catch(() => {});
  });

  return router;
}
