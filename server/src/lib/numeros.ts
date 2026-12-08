import { and, asc, eq, or } from 'drizzle-orm';
import { db } from '../db/client.js';
import { agentesIa, sessoesWhatsapp } from '../db/schema.js';

type Sessao = typeof sessoesWhatsapp.$inferSelect;

/** Número CENTRAL conectado pra falar com um lead, quando a imobiliária tem mais de uma caixa de entrada.
 *  Ordem: o número que o próprio lead usou → o preferido (ex.: o da roleta) → o 1º conectado.
 *  `soComIa`: considera só números em que o Agente de IA atende. */
export async function numeroCentralDoLead(
  lead: { imobiliariaId: string; sessaoWhatsappId: string | null },
  opts: { preferidoId?: string | null; soComIa?: boolean } = {},
): Promise<Sessao | null> {
  const conectados = (await db.select().from(sessoesWhatsapp)
    .where(and(eq(sessoesWhatsapp.imobiliariaId, lead.imobiliariaId), eq(sessoesWhatsapp.escopo, 'central'),
      // no ar = WAHA conectado OU API oficial ativa (número híbrido segue funcionando com um dos dois)
      or(eq(sessoesWhatsapp.status, 'conectada'), eq(sessoesWhatsapp.oficialAtiva, true))))
    .orderBy(asc(sessoesWhatsapp.criadoEm)))
    .filter(s => !opts.soComIa || s.iaAtende);
  // O número da reativação das Rebatidas é reservado: só fala com quem já está conversando por ele.
  const [cfg] = await db.select({ s: agentesIa.reativarSessaoId }).from(agentesIa).where(eq(agentesIa.imobiliariaId, lead.imobiliariaId)).limit(1);
  if (cfg?.s) {
    const proprio = conectados.find(s => s.id === cfg.s && s.id === lead.sessaoWhatsappId);
    if (proprio) return proprio;
    const resto = conectados.filter(s => s.id !== cfg.s);
    return resto.find(s => s.id === lead.sessaoWhatsappId) ?? resto.find(s => s.id === opts.preferidoId) ?? resto[0] ?? null;
  }
  return conectados.find(s => s.id === lead.sessaoWhatsappId)
    ?? conectados.find(s => s.id === opts.preferidoId)
    ?? conectados[0]
    ?? null;
}
