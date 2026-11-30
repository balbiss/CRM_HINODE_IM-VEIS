import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';

/** Quem mexeu na coluna do lead, pro histórico (lead_etapas.origem, gravado pelo trigger do banco).
 *  'corretor' = arrastou/registrou no CRM, 'automacao' = robô do follow-up, 'webhook' = cliente
 *  respondeu no WhatsApp, 'rebatida' = puxou do bolsão. Sem isso o trigger grava null (sistema/roleta). */
export type OrigemEtapa = 'corretor' | 'automacao' | 'webhook' | 'rebatida';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Roda as alterações do lead dentro de uma transação marcada com a origem. */
export function comOrigem<T>(origem: OrigemEtapa, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async tx => {
    await tx.execute(sql`select set_config('crm.origem', ${origem}, true)`);
    return fn(tx);
  });
}
