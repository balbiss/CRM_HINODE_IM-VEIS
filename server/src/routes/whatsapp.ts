import { Router } from 'express';
import { z } from 'zod';
import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { sessoesWhatsapp, imobiliarias, perfis, leads, colunasKanban, mensagensWhatsapp, contatosIgnorados } from '../db/schema.js';
import { requireAuth } from '../middleware/auth.js';
import { wahaConfigurado, criarSessao, pararSessao, statusSessao, qrSessao, webhookSecret, fotoPerfil, baixarMidiaMensagem, lidParaTelefone } from '../lib/waha.js';
import { alertasDesconectados } from '../lib/alertaWhatsapp.js';
import { uploadFile } from '../lib/storage.js';
import { distribuirLead } from '../lib/roleta.js';
import { configIa, iniciarIa, ehEcoDaIa, pausarIa, mensagemDoCliente, clienteAguardandoCorretor, transcreverAudio } from '../lib/agenteIa.js';
import { enviarPush } from '../lib/push.js';
import { registrarEvento } from '../lib/eventos.js';
import { marcarForaDoHorario } from '../lib/foraDoHorario.js';
import { pausarPorResposta } from '../lib/followup.js';
import { notificar } from '../lib/notificar.js';
import { chaveDaMensagem, enviarAoLead, hubLiberarNumero, publica, reservarChave } from '../lib/whatsappOficial.js';
import { numeroCentralDoLead } from '../lib/numeros.js';
import type { Server as SocketServer } from 'socket.io';

const soDigitos = (s: string) => (s || '').replace(/[^0-9]/g, '');

/** Reinício automático de sessão travada ao abrir o QR: no máximo 1x a cada 20s por sessão. */
const ultimoReinicio = new Map<string, number>();
function podeReiniciar(sessionName: string) {
  const agora = Date.now();
  if (agora - (ultimoReinicio.get(sessionName) ?? 0) < 20000) return false;
  ultimoReinicio.set(sessionName, agora);
  return true;
}

/** 5591982935558 -> (91) 98293-5558 ; formata BR quando dá, senão devolve o número cru. */
export function formatarTelefone(num: string): string {
  const d = soDigitos(num);
  const semPais = d.startsWith('55') && d.length >= 12 ? d.slice(2) : d;
  const m = semPais.match(/^(\d{2})(\d{4,5})(\d{4})$/);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : (d || num);
}
/** telefone do lead casa com o número do WhatsApp? compara os últimos 8 dígitos (número local). */
function mesmoNumero(a: string, b: string) {
  const x = soDigitos(a), y = soDigitos(b);
  if (!x || !y) return false;
  return x.slice(-8) === y.slice(-8);
}

export function whatsappRouter(io: SocketServer) {
  const router = Router();

  // ---------------------------------------------------------------
  // WEBHOOK do WAHA — sem JWT (o WAHA chama), protegido por ?secret=
  // ---------------------------------------------------------------
  router.post('/webhook', async (req, res) => {
    if (req.query.secret !== webhookSecret()) return res.status(401).json({ error: 'segredo inválido' });
    res.json({ ok: true }); // responde rápido, processa depois

    try {
      const ev = req.body as { event?: string; session?: string; payload?: any };
      if (!ev.session) return;

      // --- session.status: mantém o status da sessão em dia (WAHA não empurra QR sempre) ---
      if (ev.event === 'session.status') {
        const st = String(ev.payload?.status || '').toUpperCase();
        const novo = st === 'WORKING' ? 'conectada' : (st === 'SCAN_QR_CODE' || st === 'STARTING') ? 'conectando' : 'desconectada';
        await db.update(sessoesWhatsapp).set({ status: novo }).where(eq(sessoesWhatsapp.sessionName, ev.session));
        if (novo === 'conectada') {
          const stf = await statusSessao(ev.session).catch(() => null);
          if (stf?.numero) await db.update(sessoesWhatsapp).set({ numero: stf.numero }).where(eq(sessoesWhatsapp.sessionName, ev.session));
        }
        // avisa as telas (faixa de WhatsApp desconectado some/aparece na hora)
        io.emit('sessao:mudou', { sessionName: ev.session, status: novo });
        return;
      }

      // --- message.ack: "visto" do WhatsApp (entregue/lido) ---
      if (ev.event === 'message.ack') {
        const pa = ev.payload || {};
        const id: string | undefined = pa.id;
        const ack: number = Number(pa.ack) || 0;
        if (id && ack > 0) {
          const [row] = await db.update(mensagensWhatsapp)
            .set({ ackStatus: ack })
            .where(eq(mensagensWhatsapp.waMessageId, id))
            .returning({ id: mensagensWhatsapp.id, leadId: mensagensWhatsapp.leadId });
          if (row) {
            const [l] = await db.select({ imob: leads.imobiliariaId }).from(leads).where(eq(leads.id, row.leadId)).limit(1);
            if (l) io.to('imobiliaria:' + l.imob).emit('mensagem:ack', { id: row.id, ackStatus: ack });
          }
        }
        return;
      }

      // --- reação (👍❤️...) a uma mensagem: evento próprio do WAHA, ou reactionMessage dentro do message.any ---
      {
        const pr = ev.payload || {};
        const reacaoMsg = pr._data?.Message?.reactionMessage;
        if (ev.event === 'message.reaction' || reacaoMsg) {
          const alvo: string = pr.reaction?.messageId || reacaoMsg?.key?.ID || reacaoMsg?.key?.id || '';
          const emoji: string = pr.reaction?.text ?? reacaoMsg?.text ?? '';
          const deMim = !!(pr.fromMe ?? pr._data?.Info?.IsFromMe);
          if (alvo) await aplicarReacao(io, alvo, emoji, deMim ? 'equipe' : 'lead');
          return;
        }
      }

      if (ev.event !== 'message' && ev.event !== 'message.any') return;
      const p = ev.payload || {};
      const info = p._data?.Info || p._data?.info || {};
      const fromMe: boolean = !!(p.fromMe ?? info.IsFromMe);
      if (info.IsGroup || info.IsNewsletterStatus) return;

      // Endereço do contato. Rejeita grupo / canal / lista de transmissão / status.
      const enderecoRaw: string = (fromMe ? p.to : p.from) || info.Sender || info.Chat || p._data?.id?.remote || '';
      if (/@g\.us|@newsletter|@broadcast|status@broadcast/i.test(enderecoRaw)) return;

      // @lid = id interno do WhatsApp (não é telefone). Resolve pro número real:
      //  - GOWS: _data.Info.SenderAlt / RecipientAlt (@s.whatsapp.net)
      //  - WEBJS/NOWEB: _data.key.remoteJidAlt / _data.author
      let numeroRaw = enderecoRaw;
      if (/@lid$/i.test(enderecoRaw)) {
        let alt: string = (fromMe ? info.RecipientAlt : info.SenderAlt)
          || info.SenderAlt || info.RecipientAlt
          || p._data?.key?.remoteJidAlt || p._data?.author || '';
        // Evento sem o número junto (aconteceu com lead da Mariana 24/11: todas as respostas
        // sumiam) → pergunta pro WAHA qual telefone é esse @lid em vez de descartar.
        if (!/@s\.whatsapp\.net|@c\.us/i.test(alt) && ev.session) {
          alt = (await lidParaTelefone(ev.session, enderecoRaw)) || '';
        }
        if (!/@s\.whatsapp\.net|@c\.us/i.test(alt)) {
          console.warn('webhook WAHA: @lid sem telefone, mensagem ignorada', ev.session, enderecoRaw);
          return;
        }
        numeroRaw = alt;
      }
      // JID com aparelho ("5512...:99@s.whatsapp.net" — ex.: robô de IA da Meta de conta Business responde
      // pelo aparelho 99): o ":99" virava dígito, o número passava de 13 e a mensagem era descartada (10/12).
      const numero = soDigitos(numeroRaw.replace(/:\d+(?=@)/, ''));
      const texto: string | null = p.body || p._data?.Message?.conversation || null;
      const waId: string | undefined = p.id;
      // Número de verdade tem no máximo 13 dígitos (55 + DDD + 9 + 8). Acima disso é lixo (LID não resolvido).
      if (!numero || numero.length > 13) return;

      // WAHA re-emite histórico recente como eventos "message" ao conectar — só processa msg dos últimos 10 min.
      const tsSeg: number = Number(p.timestamp) || 0;
      if (tsSeg && Date.now() / 1000 - tsSeg > 600) return;

      const [sessao] = await db.select().from(sessoesWhatsapp).where(eq(sessoesWhatsapp.sessionName, ev.session)).limit(1);
      if (!sessao) return;

      // dedup
      if (waId) {
        const [existe] = await db.select({ id: mensagensWhatsapp.id }).from(mensagensWhatsapp).where(eq(mensagensWhatsapp.waMessageId, waId)).limit(1);
        if (existe) return;
      }

      // Nome do perfil do WhatsApp (quando não veio de formulário de campanha).
      const pushName: string = (fromMe ? '' : (p.notifyName || p._data?.notifyName || info.PushName || p._data?.pushName || '')).trim();

      // Tipo do anexo pelo shape do GOWS (_data.Message.xxxMessage) ou pelo mimetype/type.
      const msgKeys = Object.keys(p._data?.Message || {});
      const mimeHint: string = p.media?.mimetype || info.MediaType || p.type || '';
      const anexoTipo = (p.hasMedia || msgKeys.some(k => /Message$/.test(k) && k !== 'extendedTextMessage'))
        ? (msgKeys.includes('imageMessage') || /image/i.test(mimeHint) ? 'imagem'
          : msgKeys.includes('videoMessage') || /video/i.test(mimeHint) ? 'video'
          : msgKeys.includes('audioMessage') || /audio|ptt|voice/i.test(mimeHint) ? 'audio'
          : msgKeys.includes('documentMessage') || msgKeys.includes('stickerMessage') ? 'documento'
          : /image|video|audio/i.test(mimeHint) ? (/image/i.test(mimeHint) ? 'imagem' : /video/i.test(mimeHint) ? 'video' : 'audio')
          : msgKeys.length ? 'documento' : null)
        : null;
      const anexoNome: string | null = p.media?.filename || p._data?.Message?.documentMessage?.fileName || p._data?.Message?.documentMessage?.title || null;
      const chatIdMidia = String((fromMe ? p.to || info.Chat : p.from || info.Chat) || '');
      // "responder" do WhatsApp: id da mensagem citada (WAHA normalizado ou contextInfo cru do GOWS)
      const ctxInfo = (Object.values(p._data?.Message || {}) as any[]).find(x => x && typeof x === 'object' && x.contextInfo)?.contextInfo;
      const citadoId: string | null = p.replyTo?.id || ctxInfo?.stanzaID || ctxInfo?.stanzaId || null;

      await processarMensagem(io, sessao, {
        fromMe, numero, texto, waId: waId ?? null, pushName, anexoTipo, anexoNome, citadoId,
        // a URL do WAHA (media.url) exige X-Api-Key — baixa aqui e sobe pro MinIO
        baixarMidia: () => (waId ? baixarMidiaMensagem(ev.session!, chatIdMidia, waId) : Promise.resolve(null)),
      });
    } catch (e) {
      console.error('webhook WAHA:', (e as Error).message);
    }
  });

  // ---------------------------------------------------------------
  // Sessões — Dono/Gerente
  // ---------------------------------------------------------------
  router.use(requireAuth);

  router.get('/status', async (req, res) => {
    const rows = await db.select().from(sessoesWhatsapp).where(eq(sessoesWhatsapp.imobiliariaId, req.auth!.imobiliariaId));
    res.json({ naoOficialDisponivel: wahaConfigurado(), conectadas: rows.filter(r => r.status === 'conectada').length, total: rows.length });
  });

  // Dono/Gerente mexem em qualquer sessão. Corretor só mexe no PRÓPRIO número,
  // e apenas quando a imobiliária está no modo "WhatsApp de cada corretor".
  const gestaoSessoes: import('express').RequestHandler = async (req, res, next) => {
    const { role, imobiliariaId, sub } = req.auth!;
    if (role === 'dono' || role === 'gerente') return next();
    const [imob] = await db.select({ modo: imobiliarias.modoWhatsapp }).from(imobiliarias)
      .where(eq(imobiliarias.id, imobiliariaId)).limit(1);
    if ((imob?.modo ?? 'corretor') !== 'corretor') {
      return res.status(403).json({ error: 'A imobiliária não usa número por corretor.' });
    }
    // Rotas com :id checam a posse da sessão no próprio handler (router.use não
    // enxerga req.params). Aqui só tratamos o POST /sessoes.
    if (req.method === 'POST') {
      if (req.body?.id) {
        const [s] = await db.select().from(sessoesWhatsapp)
          .where(and(eq(sessoesWhatsapp.id, req.body.id), eq(sessoesWhatsapp.imobiliariaId, imobiliariaId))).limit(1);
        if (!s || s.escopo !== 'corretor' || s.corretorId !== sub) {
          return res.status(403).json({ error: 'Sem acesso a essa sessão.' });
        }
      } else {
        req.body = { ...req.body, escopo: 'corretor', corretorId: sub };
      }
    }
    next();
  };
  // Rótulo dos números centrais, liberado até pro corretor: a tela de Conversas mostra por qual
  // número (caixa de entrada) cada lead fala. Só id/rótulo/número — nada de gestão.
  router.get('/numeros-centrais', async (req, res) => {
    res.json(await db.select({ id: sessoesWhatsapp.id, rotulo: sessoesWhatsapp.rotulo, numero: sessoesWhatsapp.numero })
      .from(sessoesWhatsapp)
      .where(and(eq(sessoesWhatsapp.imobiliariaId, req.auth!.imobiliariaId), eq(sessoesWhatsapp.escopo, 'central')))
      .orderBy(asc(sessoesWhatsapp.criadoEm)));
  });

  // Faixa vermelha "WhatsApp desconectado" no topo do CRM (dono 01/12) — liberada pra todo mundo:
  // o corretor vê o próprio número, dono/gerente veem todos.
  router.get('/alerta', async (req, res) => {
    const { imobiliariaId, role, sub } = req.auth!;
    res.json(await alertasDesconectados(imobiliariaId, role, sub));
  });

  router.use(gestaoSessoes);

  async function refrescar(sessionName: string, id: string) {
    if (!wahaConfigurado()) return;
    const st = await statusSessao(sessionName);
    await db.update(sessoesWhatsapp).set({ status: st.status, numero: st.numero }).where(eq(sessoesWhatsapp.id, id));
  }

  router.get('/sessoes', async (req, res) => {
    const ehCorretor = req.auth!.role === 'corretor';
    const escopoSessoes = ehCorretor
      ? and(eq(sessoesWhatsapp.imobiliariaId, req.auth!.imobiliariaId), eq(sessoesWhatsapp.corretorId, req.auth!.sub))
      : eq(sessoesWhatsapp.imobiliariaId, req.auth!.imobiliariaId);
    const rows = await db.select().from(sessoesWhatsapp).where(escopoSessoes);
    // atualiza status de cada uma no WAHA (em paralelo)
    await Promise.all(rows.map(r => refrescar(r.sessionName, r.id).catch(() => {})));
    const atualizados = await db.select().from(sessoesWhatsapp).where(escopoSessoes);
    res.json({ naoOficialDisponivel: wahaConfigurado(), sessoes: atualizados.map(publica) });
  });

  router.post('/sessoes', async (req, res) => {
    if (!wahaConfigurado()) return res.status(400).json({ error: 'O WhatsApp não oficial ainda não está disponível neste servidor.' });
    const parsed = z.object({
      escopo: z.enum(['central', 'corretor']),
      corretorId: z.string().uuid().optional(),
      rotulo: z.string().max(40).optional(),
      id: z.string().uuid().optional(), // reconectar uma sessão existente
    }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Dados inválidos' });
    const { imobiliariaId } = req.auth!;

    // Reconectar uma sessão que já existe.
    if (parsed.data.id) {
      const [ex] = await db.select().from(sessoesWhatsapp)
        .where(and(eq(sessoesWhatsapp.id, parsed.data.id), eq(sessoesWhatsapp.imobiliariaId, imobiliariaId))).limit(1);
      if (!ex) return res.status(404).json({ error: 'Sessão não encontrada' });
      await db.update(sessoesWhatsapp).set({ status: 'conectando', ...(parsed.data.rotulo !== undefined ? { rotulo: parsed.data.rotulo } : {}) }).where(eq(sessoesWhatsapp.id, ex.id));
      try { await criarSessao(ex.sessionName); } catch (e) { console.error('conexão não oficial:', (e as Error).message); return res.status(502).json({ error: 'Não deu pra iniciar a conexão do WhatsApp. Tente de novo em instantes.' }); }
      const [row] = await db.select().from(sessoesWhatsapp).where(eq(sessoesWhatsapp.id, ex.id));
      return res.status(200).json(publica(row));
    }

    if (parsed.data.escopo === 'corretor') {
      if (!parsed.data.corretorId) return res.status(400).json({ error: 'Escolha o corretor' });
      const [c] = await db.select({ id: perfis.id }).from(perfis).where(and(eq(perfis.id, parsed.data.corretorId), eq(perfis.imobiliariaId, imobiliariaId))).limit(1);
      if (!c) return res.status(404).json({ error: 'Corretor não encontrado' });
      // uma sessão por corretor
      const nome = 'cor-' + parsed.data.corretorId;
      const [ja] = await db.select().from(sessoesWhatsapp).where(eq(sessoesWhatsapp.sessionName, nome)).limit(1);
      let row = ja;
      if (!row) {
        [row] = await db.insert(sessoesWhatsapp).values({ imobiliariaId, escopo: 'corretor', corretorId: parsed.data.corretorId, sessionName: nome, status: 'conectando', rotulo: parsed.data.rotulo ?? null }).returning();
      } else {
        await db.update(sessoesWhatsapp).set({ status: 'conectando' }).where(eq(sessoesWhatsapp.id, row.id));
      }
      try { await criarSessao(nome); } catch (e) { console.error('conexão não oficial:', (e as Error).message); return res.status(502).json({ error: 'Não deu pra iniciar a conexão do WhatsApp. Tente de novo em instantes.' }); }
      return res.status(201).json(publica(row));
    }

    // Central: a imobiliária pode ter vários números. O 1º usa o nome legado; os demais têm sufixo.
    const centrais = await db.select({ id: sessoesWhatsapp.id }).from(sessoesWhatsapp)
      .where(and(eq(sessoesWhatsapp.imobiliariaId, imobiliariaId), eq(sessoesWhatsapp.escopo, 'central')));
    const sessionName = centrais.length === 0 ? 'imob-' + imobiliariaId : 'imob-' + imobiliariaId + '-' + Date.now().toString(36);
    const [row] = await db.insert(sessoesWhatsapp).values({
      imobiliariaId, escopo: 'central', corretorId: null, sessionName, status: 'conectando', rotulo: parsed.data.rotulo ?? null,
    }).returning();
    try {
      await criarSessao(sessionName);
    } catch (e) {
      console.error('conexão não oficial:', (e as Error).message);
      return res.status(502).json({ error: 'Não deu pra iniciar a conexão do WhatsApp. Tente de novo em instantes.' });
    }
    res.status(201).json(publica(row));
  });

  // Corretor só toca na própria sessão (o middleware de :id não enxerga req.params
  // em router.use, então a checagem de dono fica aqui em cada rota).
  const donoDaSessao = (req: import('express').Request, row: { escopo: string; corretorId: string | null }) =>
    req.auth!.role !== 'corretor' || (row.escopo === 'corretor' && row.corretorId === req.auth!.sub);

  // Renomear o rótulo de uma sessão.
  router.patch('/sessoes/:id', async (req, res) => {
    const parsed = z.object({ rotulo: z.string().max(40).optional(), iaAtende: z.boolean().optional() }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Dados inválidos' });
    const [alvo] = await db.select().from(sessoesWhatsapp)
      .where(and(eq(sessoesWhatsapp.id, req.params.id), eq(sessoesWhatsapp.imobiliariaId, req.auth!.imobiliariaId))).limit(1);
    if (!alvo) return res.status(404).json({ error: 'Sessão não encontrada' });
    if (!donoDaSessao(req, alvo)) return res.status(403).json({ error: 'Sem acesso a essa sessão.' });
    const patch: { rotulo?: string; iaAtende?: boolean } = {};
    if (parsed.data.rotulo !== undefined) patch.rotulo = parsed.data.rotulo;
    // liga/desliga da IA por número: coisa de gestor, não do corretor dono do número
    if (parsed.data.iaAtende !== undefined && req.auth!.role !== 'corretor') patch.iaAtende = parsed.data.iaAtende;
    if (!Object.keys(patch).length) return res.status(400).json({ error: 'Nada pra alterar' });
    const [row] = await db.update(sessoesWhatsapp).set(patch).where(eq(sessoesWhatsapp.id, alvo.id)).returning();
    res.json(publica(row));
  });

  router.get('/sessoes/:id/qr', async (req, res) => {
    const [row] = await db.select().from(sessoesWhatsapp)
      .where(and(eq(sessoesWhatsapp.id, req.params.id), eq(sessoesWhatsapp.imobiliariaId, req.auth!.imobiliariaId))).limit(1);
    if (!row) return res.status(404).json({ error: 'Sessão não encontrada' });
    if (!donoDaSessao(req, row)) return res.status(403).json({ error: 'Sem acesso a essa sessão.' });
    await refrescar(row.sessionName, row.id).catch(() => {});
    let [atual] = await db.select().from(sessoesWhatsapp).where(eq(sessoesWhatsapp.id, row.id)).limit(1);
    // Sessão parada/travada (FAILED/STOPPED no WAHA — ex.: o QR anterior expirou sem ninguém ler): o "Conectar"
    // de quem já tinha sessão só abre esta janela, então reinicia daqui (no máx. 1x a cada 20s por sessão) —
    // antes o QR ficava girando pra sempre (Bárbara/Melissa 13/11).
    if (atual.status === 'desconectada' && !atual.oficialAtiva && wahaConfigurado() && podeReiniciar(row.sessionName)) {
      await criarSessao(row.sessionName).catch(e => console.error('reiniciar sessão (QR):', (e as Error).message));
      [atual] = await db.update(sessoesWhatsapp).set({ status: 'conectando' }).where(eq(sessoesWhatsapp.id, row.id)).returning();
    }
    const qr = atual.status === 'conectada' ? null : await qrSessao(row.sessionName).catch(() => null);
    res.json({ status: atual.status, numero: atual.numero, qr });
  });

  router.delete('/sessoes/:id', async (req, res) => {
    const [row] = await db.select().from(sessoesWhatsapp)
      .where(and(eq(sessoesWhatsapp.id, req.params.id), eq(sessoesWhatsapp.imobiliariaId, req.auth!.imobiliariaId))).limit(1);
    if (!row) return res.status(404).json({ error: 'Sessão não encontrada' });
    if (!donoDaSessao(req, row)) return res.status(403).json({ error: 'Sem acesso a essa sessão.' });
    await pararSessao(row.sessionName).catch(() => {});
    // número híbrido: tira só o QR code (WAHA); a API oficial continua (pra tirar ela, 'Desligar' na oficial)
    if (row.oficialAtiva) {
      const [atual] = await db.update(sessoesWhatsapp).set({ status: 'desconectada' }).where(eq(sessoesWhatsapp.id, row.id)).returning();
      return res.json({ ok: true, sessao: publica(atual) });
    }
    // número com API oficial: libera no hub (as mensagens dele voltam pro destino padrão do app)
    if (row.oficialPhoneNumberId) await hubLiberarNumero(row.oficialPhoneNumberId);
    await db.delete(sessoesWhatsapp).where(eq(sessoesWhatsapp.id, row.id));
    res.json({ ok: true });
  });

  return router;
}

/** Mensagem do WhatsApp já normalizada — vem do WAHA ou da API oficial (número híbrido). */
export type MensagemWhatsapp = {
  fromMe: boolean;
  numero: string;
  texto: string | null;
  waId: string | null;
  pushName: string;
  anexoTipo: 'imagem' | 'video' | 'audio' | 'documento' | null;
  anexoNome: string | null;
  /** id (WAHA ou wamid) da mensagem que esta responde, se o contato usou o "responder". */
  citadoId?: string | null;
  baixarMidia: () => Promise<{ buffer: Buffer; mimetype: string; filename: string | null } | null>;
};


/** Tudo o que acontece com uma mensagem do WhatsApp: acha/cria o lead, IA, roleta, mídia, push. */
/** Um aviso de "possível duplicidade" por lead por dia (memória do processo basta). */
const avisosDuplicidade = new Map<string, string>();
function avisouDuplicidadeHoje(leadId: string) {
  const hoje = new Date().toISOString().slice(0, 10);
  if (avisosDuplicidade.get(leadId) === hoje) return true;
  avisosDuplicidade.set(leadId, hoje);
  return false;
}

/** Guarda a reação na mensagem certa (uma por lado; emoji vazio = tirou a reação) e avisa a tela.
 *  O id que o WAHA manda pode vir completo (true_5511...@c.us_3EB0...) ou só o final (3EB0...) — casa pelos dois. */
async function aplicarReacao(io: SocketServer, alvo: string, emoji: string, de: 'lead' | 'equipe') {
  const final = alvo.split('_').pop() || alvo;
  if (final.length < 8) return;
  const [msg] = await db.select({ id: mensagensWhatsapp.id, leadId: mensagensWhatsapp.leadId, reacoes: mensagensWhatsapp.reacoes })
    .from(mensagensWhatsapp)
    .where(or(eq(mensagensWhatsapp.waMessageId, alvo), sql`${mensagensWhatsapp.waMessageId} like ${'%' + final}`))
    .orderBy(sql`${mensagensWhatsapp.enviadoEm} desc`).limit(1);
  if (!msg) return;
  const reacoes = (msg.reacoes ?? []).filter(r => r.de !== de);
  if (emoji) reacoes.push({ emoji, de });
  await db.update(mensagensWhatsapp).set({ reacoes }).where(eq(mensagensWhatsapp.id, msg.id));
  const [l] = await db.select({ imob: leads.imobiliariaId }).from(leads).where(eq(leads.id, msg.leadId)).limit(1);
  if (l) io.to('imobiliaria:' + l.imob).emit('mensagem:reacao', { id: msg.id, leadId: msg.leadId, reacoes });
}

export async function processarMensagem(io: SocketServer, sessao: typeof sessoesWhatsapp.$inferSelect, m: MensagemWhatsapp) {
  const { fromMe, numero, texto, waId, pushName, anexoTipo } = m;
  const waChave = chaveDaMensagem(waId);
  // no híbrido a mesma mensagem chega pelo WAHA e pela oficial quase juntas: só a 1ª passa
  if (waChave && !reservarChave(numero, waChave)) return;
  // acha o lead pelo telefone dentro da imobiliária (do corretor, se a sessão é de um corretor)
  const escopoLeads = sessao.escopo === 'corretor' && sessao.corretorId
    ? and(eq(leads.imobiliariaId, sessao.imobiliariaId), eq(leads.corretorId, sessao.corretorId))
    : eq(leads.imobiliariaId, sessao.imobiliariaId);
  const nomePlaceholder = 'Contato ' + formatarTelefone(numero);

  const espelhoDeCorretor = sessao.escopo === 'corretor' && !!sessao.corretorId;
  if (espelhoDeCorretor) {
    const ignorados = await db.select({ telefone: contatosIgnorados.telefone }).from(contatosIgnorados)
      .where(eq(contatosIgnorados.corretorId, sessao.corretorId!));
    if (ignorados.some(i => mesmoNumero(i.telefone, numero))) return;
  }

  // Igual à v1 (buscar_lead_por_telefone): o número é procurado na imobiliária INTEIRA. Primeiro um
  // lead de quem conectou o WhatsApp; senão o lead que já existe com outro corretor, sem corretor ou
  // descartado — a conversa entra NESSE card (dono 13/11: virava card duplicado "de WhatsApp" sem a
  // campanha quando o lead era de outra pessoa ou estava no bolsão). Card novo só pra número que não existe.
  const fim8 = soDigitos(numero).slice(-8);
  const candidatos = fim8.length === 8
    ? (await db.select().from(leads).where(and(eq(leads.imobiliariaId, sessao.imobiliariaId),
        // dono 16/11: o lead do formulário tem 2 números; o follow-up saiu pelo alternativo e a resposta
        // de lá virava card novo ("Doceria Das Gemeas" sem campanha). Procura nos DOIS telefones do lead.
        sql`(right(regexp_replace(${leads.telefone}, '\\D', '', 'g'), 8) = ${fim8}
          or right(regexp_replace(coalesce(${leads.telefoneAlternativo}, ''), '\\D', '', 'g'), 8) = ${fim8})`)))
      .filter(l => mesmoNumero(l.telefone, numero) || mesmoNumero(l.telefoneAlternativo ?? '', numero))
      .sort((a, b) => Number(!!a.descartadoEm) - Number(!!b.descartadoEm) || +(b.ultimaAcaoEm ?? b.criadoEm) - +(a.ultimaAcaoEm ?? a.criadoEm))
    : [];
  void escopoLeads;
  let lead = (espelhoDeCorretor ? candidatos.find(l => l.corretorId === sessao.corretorId) : undefined) ?? candidatos[0];

  // WhatsApp de corretor/gerente/dono: quem escreve e não é lead de ninguém vira card na carteira de
  // quem conectou o número, sem roleta — igual a campanha de WhatsApp da v1 (pedido do dono 11-03).
  // Número marcado como pessoal segue ignorado (acima).
  // Oka 13/12 (Andrea): lead SEM corretor (Rebatida/descartado) que volta escrevendo no WhatsApp de um
  // corretor (campanha de WhatsApp) = cadastrou de novo → selo "Cadastrou de novo", volta pro Lead Novo e
  // fica com quem recebeu a mensagem. Descadastrar/Já comprou/Contato errado e IA atendendo seguem como antes.
  if (lead && espelhoDeCorretor && !fromMe && !lead.corretorId && lead.iaStatus !== 'atendendo'
    && !lead.descartePendenteAprovacao && !/^Descadastrar|^Já Comprou|^Contato Errado/.test(lead.motivoDescarte ?? '')) {
    const [colNova] = await db.select({ id: colunasKanban.id }).from(colunasKanban)
      .where(and(eq(colunasKanban.imobiliariaId, sessao.imobiliariaId), eq(colunasKanban.slug, 'novo'))).limit(1);
    const agora = new Date();
    const [voltou] = await db.update(leads).set({
      corretorId: sessao.corretorId!, colunaId: colNova?.id ?? lead.colunaId, entrouNaColunaEm: agora,
      dataAtribuicao: agora, ultimaAcaoEm: agora, segundoCadastro: true, recadastroEm: agora, recadastroOrigem: 'WhatsApp',
      motivoDescarte: null, descartadoEm: null, descartadoPor: null, sessaoWhatsappId: sessao.id,
    }).where(and(eq(leads.id, lead.id), isNull(leads.corretorId))).returning();
    if (voltou) {
      const [corr] = await db.select({ nome: perfis.nome }).from(perfis).where(eq(perfis.id, sessao.corretorId!)).limit(1);
      registrarEvento(sessao.imobiliariaId, voltou.id, 'recadastro',
        'Cadastrou de novo pelo WhatsApp (mandou mensagem pro número de ' + (corr?.nome ?? 'corretor') + ') — voltou pro Lead Novo com ' + (corr?.nome ?? 'o corretor'), voltou.nome);
      io.to('imobiliaria:' + sessao.imobiliariaId).emit('lead:updated', voltou);
      await notificar({ perfilId: sessao.corretorId!, leadId: voltou.id, tipo: 'lead_novo_atribuido', titulo: 'Lead voltou pelo WhatsApp: ' + (voltou.nome || voltou.telefone), texto: 'Estava no bolsão e cadastrou de novo — o card voltou pro Lead Novo com você.' });
      lead = voltou;
    }
  }
  if (lead && espelhoDeCorretor && !fromMe && lead.corretorId !== sessao.corretorId) {
    // v1 "possível duplicidade": quem escreveu já é lead de OUTRO corretor (ou está sem dono / rebatida)
    // → a conversa fica no card que já existe e dono e gerente decidem se transferem. Um aviso por lead por dia.
    const outro = lead;
    if (!avisouDuplicidadeHoje(outro.id)) {
      const [corr] = await db.select({ nome: perfis.nome }).from(perfis).where(eq(perfis.id, sessao.corretorId!)).limit(1);
      const gestores = await db.select({ id: perfis.id }).from(perfis)
        .where(and(eq(perfis.imobiliariaId, sessao.imobiliariaId), inArray(perfis.role, ['dono', 'gerente']), eq(perfis.bloqueado, false)));
      await notificar(gestores.map(g => ({
        perfilId: g.id, leadId: outro.id, tipo: 'possivel_duplicidade',
        titulo: 'Possível duplicidade: ' + (outro.nome || outro.telefone) + ' mandou mensagem pro WhatsApp de ' + (corr?.nome ?? 'outro corretor'),
        texto: outro.corretorId ? 'O lead é de outro corretor — veja se transfere.' : 'O lead está sem corretor (bolsão) — veja se entrega pra quem ele procurou.',
      })));
    }
  }

  // sem lead e é mensagem RECEBIDA -> cria um lead novo na coluna "Lead Novo"
  if (!lead && !fromMe) {
    const [colNova] = await db.select().from(colunasKanban)
      .where(and(eq(colunasKanban.imobiliariaId, sessao.imobiliariaId), eq(colunasKanban.slug, 'novo'))).limit(1);
    const [novo] = await db.insert(leads).values({
      imobiliariaId: sessao.imobiliariaId,
      nome: pushName || nomePlaceholder,
      telefone: numero,
      canal: 'WhatsApp',
      colunaId: colNova?.id,
      sessaoWhatsappId: sessao.id,
      corretorId: sessao.escopo === 'corretor' ? sessao.corretorId : null,
    }).returning();
    lead = novo;
    registrarEvento(sessao.imobiliariaId, novo.id, 'criado', 'Lead criado pela primeira mensagem no WhatsApp', novo.nome);
    const tagIds = await marcarForaDoHorario(io, sessao.imobiliariaId, novo.id).catch(() => null);
    io.to('imobiliaria:' + sessao.imobiliariaId).emit('lead:created', tagIds ? { ...novo, tagIds } : novo);
    // modo central: sem corretor fixo -> Agente de IA (se ligado) ou roleta.
    // modo corretor: já nasceu com o dono da sessão.
    if (!novo.corretorId) {
      const conf = sessao.escopo === 'central' ? await configIa(sessao.imobiliariaId) : null;
      // com várias caixas de entrada, a imobiliária escolhe em quais números a IA atende
      const comIa = conf?.cfg.atenderWhatsapp && sessao.iaAtende ? await iniciarIa(io, sessao.imobiliariaId, novo.id, 'whatsapp') : null;
      if (comIa) lead = comIa;
      else void distribuirLead(io, sessao.imobiliariaId, novo.id).catch(e => console.error('roleta wa:', (e as Error).message));
    }
  }
  // Lead guardado de planilha que mandou mensagem: está ativo — sai da espera e vai pra roleta.
  if (lead && lead.importacaoPendente && !fromMe) {
    const [liberado] = await db.update(leads).set({ importacaoPendente: false }).where(eq(leads.id, lead.id)).returning();
    lead = liberado;
    registrarEvento(sessao.imobiliariaId, lead.id, 'importacao', 'Lead da planilha mandou mensagem — saiu da espera e foi pra roleta', 'Sistema');
    io.to('imobiliaria:' + sessao.imobiliariaId).emit('lead:created', lead);
    if (!lead.corretorId) void distribuirLead(io, sessao.imobiliariaId, lead.id).catch(e => console.error('roleta planilha:', (e as Error).message));
  }
  if (!lead) return;

  // Já está no CRM com essa chave? (o CRM mandou por uma via e o eco voltou pela outra, ou a
  // mesma mensagem recebida chegou pelo WAHA e pela oficial)
  if (waChave) {
    const [ja] = await db.select({ id: mensagensWhatsapp.id }).from(mensagensWhatsapp)
      .where(and(eq(mensagensWhatsapp.leadId, lead.id), eq(mensagensWhatsapp.waChave, waChave))).limit(1);
    if (ja) return;
  }

  // Eco de mensagem que a própria IA mandou: ela já gravou a dela, e não é "humano respondendo".
  if (fromMe && ehEcoDaIa(lead.id, texto)) return;
  if (fromMe && lead.iaStatus === 'atendendo') void pausarIa(io, lead.id, 'alguém respondeu pelo celular');

  // Carimba por qual número o lead entrou (se ainda não tiver).
  // só "prende" o card no número quando o número é de quem cuida dele (a conversa pode ter chegado
  // pelo WhatsApp de outro corretor e cair no card que já existia)
  if (!lead.sessaoWhatsappId && (sessao.escopo !== 'corretor' || lead.corretorId === sessao.corretorId)) {
    await db.update(leads).set({ sessaoWhatsappId: sessao.id }).where(eq(leads.id, lead.id)).catch(() => {});
    lead = { ...lead, sessaoWhatsappId: sessao.id };
  }

  // Lead já existia com nome-placeholder e agora temos o nome do perfil -> atualiza.
  if (pushName && lead.nome !== pushName && /^(Contato |WhatsApp )/.test(lead.nome)) {
    const [atualizado] = await db.update(leads).set({ nome: pushName }).where(eq(leads.id, lead.id)).returning();
    if (atualizado) {
      lead = atualizado;
      io.to('imobiliaria:' + sessao.imobiliariaId).emit('lead:updated', atualizado);
    }
  }

  // Foto de perfil do WhatsApp — busca uma vez (fire-and-forget) se o lead ainda não tem.
  // A URL do WhatsApp expira, então baixa e guarda no MinIO (cai de volta na URL crua se o upload falhar).
  if (!lead.fotoUrl && !fromMe) {
    const leadId = lead.id, imobId = sessao.imobiliariaId, sn = sessao.sessionName, tel = numero;
    void (async () => {
      const urlWa = await fotoPerfil(sn, tel);
      if (!urlWa) return;
      let fotoUrl = urlWa;
      try {
        const img = await fetch(urlWa);
        if (img.ok) {
          const buf = Buffer.from(await img.arrayBuffer());
          const ct = img.headers.get('content-type') || 'image/jpeg';
          fotoUrl = await uploadFile(`perfis-wa/${leadId}.jpg`, buf, ct);
        }
      } catch { /* usa a URL crua do WhatsApp */ }
      const [row] = await db.update(leads).set({ fotoUrl }).where(and(eq(leads.id, leadId), isNull(leads.fotoUrl))).returning();
      if (row) io.to('imobiliaria:' + imobId).emit('lead:updated', row);
    })().catch(() => {});
  }

  // SEMPRE baixa a mídia e sobe pro MinIO — a URL do WAHA (media.url) exige X-Api-Key,
  // então o navegador não consegue abrir direto (img/audio/pdf davam 401).
  let anexoUrl: string | null = null;
  let anexoNome = m.anexoNome;
  if (anexoTipo) {
    const arq = await m.baixarMidia().catch(() => null);
    if (arq) {
      const ext = (arq.filename?.match(/\.[a-z0-9]{1,6}$/i)?.[0])
        || ({ 'image/jpeg': '.jpg', 'image/jpg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'video/mp4': '.mp4', 'audio/ogg': '.ogg', 'audio/opus': '.ogg', 'audio/mpeg': '.mp3', 'audio/mp4': '.m4a', 'application/pdf': '.pdf' } as Record<string, string>)[arq.mimetype]
        || '.bin';
      const nomeArquivo = (anexoTipo === 'documento' && arq.filename) ? arq.filename : ((waId || String(Date.now())).replace(/[^a-z0-9]/gi, '').slice(-24) + ext);
      anexoUrl = await uploadFile(`wa/${lead.id}/${nomeArquivo}`, arq.buffer, arq.mimetype).catch(() => null);
      if (!anexoNome && anexoTipo === 'documento') anexoNome = arq.filename;
    }
  }

  // Áudio do cliente num lead que o Agente de IA está atendendo: transcreve antes de gravar
  // (a IA precisa do conteúdo, e a transcrição também aparece pro corretor no CRM).
  const transcricao = !fromMe && anexoTipo === 'audio' && anexoUrl && lead.iaStatus === 'atendendo'
    ? await transcreverAudio(sessao.imobiliariaId, anexoUrl)
    : null;

  // Citou uma mensagem? Acha ela nesta conversa pelo id ou pela chave interna (vale entre WAHA e oficial).
  let respostaA: string | null = null;
  if (m.citadoId) {
    const chaveCitada = chaveDaMensagem(m.citadoId);
    const [citada] = await db.select({ id: mensagensWhatsapp.id }).from(mensagensWhatsapp).where(and(
      eq(mensagensWhatsapp.leadId, lead.id),
      chaveCitada ? or(eq(mensagensWhatsapp.waMessageId, m.citadoId), eq(mensagensWhatsapp.waChave, chaveCitada)) : eq(mensagensWhatsapp.waMessageId, m.citadoId),
    )).limit(1);
    respostaA = citada?.id ?? null;
  }

  const inseridas = await db.insert(mensagensWhatsapp).values({
    leadId: lead.id,
    respostaA,
    direcao: fromMe ? 'out' : 'in',
    canal: 'corretor',
    waMessageId: waId ?? null,
    waChave,
    ackStatus: fromMe ? 2 : null,
    enviadoPor: fromMe ? (sessao.corretorId ?? null) : null,
    texto,
    anexoUrl,
    anexoTipo,
    anexoNome,
    transcricao,
  }).onConflictDoNothing().returning(); // ON CONFLICT DO NOTHING (sem target — casa com o índice parcial)

  const msg = inseridas[0];
  if (!msg) return; // era duplicada (webhook 2x) — ignora em silêncio
  io.to('imobiliaria:' + sessao.imobiliariaId).emit('mensagem:created', msg);

  // lead respondeu -> pausa a régua de follow-up (o corretor assume)
  if (!fromMe) void pausarPorResposta(io, sessao.imobiliariaId, lead.id);
  // mandou mensagem → tem WhatsApp (tira o aviso "sem WhatsApp" se estava marcado)
  if (!fromMe && lead.semWhatsappEm) void db.update(leads).set({ semWhatsappEm: null }).where(eq(leads.id, lead.id)).catch(() => {});
  if (!fromMe && lead.iaStatus === 'atendendo') void mensagemDoCliente(io, lead.id);
  if (!fromMe && lead.iaStatus === 'transferido') void clienteAguardandoCorretor(io, lead, texto);

  // mensagem RECEBIDA -> push pro corretor dono do lead (mesmo com o CRM fechado)
  if (!fromMe && lead.corretorId) {
    const previa = texto ? texto.slice(0, 80)
      : anexoTipo === 'imagem' ? 'Enviou uma foto'
      : anexoTipo === 'audio' ? 'Enviou um áudio'
      : anexoTipo === 'video' ? 'Enviou um vídeo'
      : anexoTipo ? 'Enviou um arquivo' : 'Nova mensagem';
    enviarPush(lead.corretorId, {
      title: lead.nome,
      body: previa,
      url: '/conversas',
      tag: 'msg-' + lead.id,
    }).catch(() => {});
  }
}

/** Usado pelo chat e pelo follow-up: manda a mensagem pelo WhatsApp certo (central ou do corretor).
 *  Número central híbrido: janela de 24h aberta → API oficial; fechada → WAHA. Devolve o id da
 *  mensagem e a chave, que quem chamou grava (o eco que volta do WhatsApp é reconhecido por ela). */
export async function despacharPeloWhatsapp(opts: {
  imobiliariaId: string;
  leadId: string;
  telefone: string;
  corretorId: string | null;
  sessaoWhatsappId?: string | null;
  texto?: string | null;
  anexoUrl?: string | null;
  anexoTipo?: 'imagem' | 'video' | 'documento' | 'audio' | null;
  anexoNome?: string | null;
  /** "Responder": mensagem citada (vai como resposta no WhatsApp do lead). */
  citar?: { waId: string | null; chave: string | null; deMim: boolean } | null;
}): Promise<{ enviado: boolean; erro?: string; waMessageId?: string | null; waChave?: string | null; via?: string }> {
  const [imob] = await db.select({ modo: imobiliarias.modoWhatsapp }).from(imobiliarias).where(eq(imobiliarias.id, opts.imobiliariaId)).limit(1);

  let sessao: typeof sessoesWhatsapp.$inferSelect | null | undefined;
  if (imob?.modo === 'central') {
    // Sai pelo MESMO número que o lead usou pra falar; se não souber / não estiver no ar, cai no 1º central no ar.
    sessao = await numeroCentralDoLead({ imobiliariaId: opts.imobiliariaId, sessaoWhatsappId: opts.sessaoWhatsappId ?? null });
  } else if (opts.corretorId) {
    if (!wahaConfigurado()) return { enviado: false, erro: 'NAO_OFICIAL_INDISPONIVEL' };
    [sessao] = await db.select().from(sessoesWhatsapp)
      .where(and(eq(sessoesWhatsapp.corretorId, opts.corretorId), eq(sessoesWhatsapp.status, 'conectada'))).limit(1);
  }
  if (!sessao) return { enviado: false, erro: 'nenhuma sessão conectada' };

  try {
    const r = await enviarAoLead(sessao, { id: opts.leadId, telefone: opts.telefone }, opts);
    return { enviado: true, waMessageId: r.id, waChave: r.chave, via: r.via };
  } catch (e) {
    return { enviado: false, erro: (e as Error).message };
  }
}
