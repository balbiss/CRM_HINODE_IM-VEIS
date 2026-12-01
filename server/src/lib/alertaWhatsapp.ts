import { and, eq, gte, inArray, isNull } from 'drizzle-orm';
import type { Server as SocketServer } from 'socket.io';
import { db } from '../db/client.js';
import { sessoesWhatsapp, perfis, notificacoes } from '../db/schema.js';
import { listarSessoesWaha, wahaConfigurado } from './waha.js';
import { notificar } from './notificar.js';

/** Aviso de "WhatsApp desconectado" (dono 01/12). O status da sessão já vem do webhook do WAHA
 *  (session.status), mas o webhook pode não chegar (WAHA caiu, reiniciou), então este vigia confere
 *  o WAHA a cada 2 min. Ficou desconectado por 5 min ou mais → notificação (sino + push) pro corretor
 *  dono do número e pra gestão. Os 5 min evitam alarme falso quando o WAHA só reinicia (passa por
 *  STOPPED/STARTING e volta sozinho em segundos). */
const MIN_DESCONECTADO = 5 * 60 * 1000;
const desconectadoDesde = new Map<string, number>();

const normalizar = (st: string) => {
  const s = (st || '').toUpperCase();
  return s === 'WORKING' ? 'conectada' as const : (s === 'SCAN_QR_CODE' || s === 'STARTING') ? 'conectando' as const : 'desconectada' as const;
};

export async function vigiarWhatsapp(io: SocketServer) {
  if (!wahaConfigurado()) return;
  let lista: { name: string; status: string }[];
  try { lista = await listarSessoesWaha(); } catch { return; } // WAHA fora do ar ≠ todo mundo desconectado
  const noWaha = new Map(lista.map(s => [s.name, normalizar(s.status)]));
  const sessoes = await db.select().from(sessoesWhatsapp);
  const agora = Date.now();
  for (const s of sessoes) {
    if (s.oficialAtiva) { desconectadoDesde.delete(s.id); continue; } // sai pela API oficial
    const novo = noWaha.get(s.sessionName) ?? 'desconectada';
    if (novo !== s.status) {
      await db.update(sessoesWhatsapp).set({ status: novo }).where(eq(sessoesWhatsapp.id, s.id));
      io.to('imobiliaria:' + s.imobiliariaId).emit('sessao:mudou', { sessionName: s.sessionName, status: novo });
    }
    if (novo === 'conectada') { desconectadoDesde.delete(s.id); continue; }
    const desde = desconectadoDesde.get(s.id) ?? agora;
    desconectadoDesde.set(s.id, desde);
    if (agora - desde >= MIN_DESCONECTADO) await avisar(s).catch(e => console.error('alerta whatsapp:', e.message));
  }
}

/** Uma notificação por número a cada 12 h (não enche o sino enquanto ninguém reconecta). */
async function avisar(s: typeof sessoesWhatsapp.$inferSelect) {
  const [corr] = s.corretorId
    ? await db.select({ id: perfis.id, nome: perfis.nome, removido: perfis.removidoEm, bloqueado: perfis.bloqueado }).from(perfis).where(eq(perfis.id, s.corretorId)).limit(1)
    : [];
  if (corr && (corr.removido || corr.bloqueado)) return; // número de quem saiu da equipe
  const nomeNumero = corr ? 'de ' + corr.nome : '"' + (s.rotulo || 'número central') + '"';
  const gestores = await db.select({ id: perfis.id }).from(perfis).where(and(
    eq(perfis.imobiliariaId, s.imobiliariaId), inArray(perfis.role, ['dono', 'gerente']), isNull(perfis.removidoEm), eq(perfis.bloqueado, false)));
  const alvos = [...new Set([...(corr ? [corr.id] : []), ...gestores.map(g => g.id)])];
  if (!alvos.length) return;
  const titulo = (id: string) => corr && id === corr.id
    ? 'Atenção: seu WhatsApp está desconectado'
    : 'Atenção: o WhatsApp ' + nomeNumero + ' está desconectado';
  const texto = 'Mensagens e follow-up não estão saindo por esse número. Reconecte em Meu WhatsApp (Integrações) lendo o QR code.';
  const recentes = await db.select({ perfilId: notificacoes.perfilId, titulo: notificacoes.titulo }).from(notificacoes).where(and(
    inArray(notificacoes.perfilId, alvos), eq(notificacoes.tipo, 'whatsapp_desconectado'), gte(notificacoes.criadoEm, new Date(Date.now() - 12 * 3600 * 1000))));
  const novos = alvos.filter(id => !recentes.some(r => r.perfilId === id && r.titulo === titulo(id)));
  if (novos.length) await notificar(novos.map(id => ({ perfilId: id, tipo: 'whatsapp_desconectado', titulo: titulo(id), texto })));
}

/** Números desconectados que quem está logado precisa ver na faixa do topo: o corretor vê o dele;
 *  dono/gerente veem todos (menos de quem saiu/está bloqueado). */
export async function alertasDesconectados(imobiliariaId: string, role: string, sub: string) {
  const rows = await db.select({
    id: sessoesWhatsapp.id, escopo: sessoesWhatsapp.escopo, rotulo: sessoesWhatsapp.rotulo, status: sessoesWhatsapp.status,
    corretorId: sessoesWhatsapp.corretorId, oficialAtiva: sessoesWhatsapp.oficialAtiva,
    nome: perfis.nome, removido: perfis.removidoEm, bloqueado: perfis.bloqueado,
  }).from(sessoesWhatsapp).leftJoin(perfis, eq(perfis.id, sessoesWhatsapp.corretorId))
    .where(eq(sessoesWhatsapp.imobiliariaId, imobiliariaId));
  const gestor = role === 'dono' || role === 'gerente';
  return rows
    .filter(r => r.status !== 'conectada' && !r.oficialAtiva && !r.removido && !r.bloqueado)
    .filter(r => gestor || r.corretorId === sub)
    .map(r => ({ id: r.id, proprio: r.corretorId === sub, nome: r.nome ?? r.rotulo ?? 'Número central', status: r.status }));
}
