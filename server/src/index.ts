import 'dotenv/config';
import express from 'express';
import 'express-async-errors';
// Express 4 não pega erro de rota async: sem isto, um erro em qualquer tela derrubava o servidor inteiro.
process.on('unhandledRejection', err => console.error('Erro não tratado (servidor continua no ar):', (err as Error)?.message ?? err));
import cors from 'cors';
import http from 'node:http';
import { Server } from 'socket.io';
import { authRouter } from './routes/auth.js';
import { leadsRouter } from './routes/leads.js';
import { aprovacoesRouter } from './routes/aprovacoes.js';
import { setIoNotificacoes } from './lib/notificar.js';
import compression from 'compression';
import { lembretesCreditoDaHora } from './lib/credito.js';
import { avisarCompromissosEquipe, avisarAniversarios, avisarPosVenda } from './lib/agendaOka.js';
import { compromissosRouter } from './routes/compromissos.js';
import { relatoriosOkaRouter } from './routes/relatoriosOka.js';
import { desligarFimDeExpediente, reatribuirSlaVencido, distribuirRecadastrosPendentes } from './lib/roletaOka.js';
import { vigiarWhatsapp } from './lib/alertaWhatsapp.js';
import { colunasRouter } from './routes/colunas.js';
import { filasRouter } from './routes/filas.js';
import { perfisRouter } from './routes/perfis.js';
import { templatesRouter } from './routes/templates.js';
import { imoveisRouter } from './routes/imoveis.js';
import { uploadsRouter } from './routes/uploads.js';
import { linksUteisRouter } from './routes/linksUteis.js';
import { conhecimentoRouter } from './routes/conhecimento.js';
import { treinamentosRouter } from './routes/treinamentos.js';
import { notificacoesRouter } from './routes/notificacoes.js';
import { mensagensRouter } from './routes/mensagens.js';
import { captacaoRouter } from './routes/captacao.js';
import { tagsRouter } from './routes/tags.js';
import { configRouter } from './routes/config.js';
import { integracoesRouter } from './routes/integracoes.js';
import { whatsappRouter } from './routes/whatsapp.js';
import { sincronizarWebhooks } from './lib/waha.js';
import { db as dbBoot } from './db/client.js';
import { sessoesWhatsapp as sessoesBoot } from './db/schema.js';
import { isNotNull as isNotNullBoot } from 'drizzle-orm';
import { whatsappOficialRouter } from './routes/whatsappOficial.js';
import { assistenteRouter } from './routes/assistente.js';
import { plataformaRouter } from './routes/plataforma.js';
import { pushRouter } from './routes/push.js';
import { tarefasRouter } from './routes/tarefas.js';
import { followupRouter } from './routes/followup.js';
import { sitesRouter } from './routes/sites.js';
import { roletasRouter } from './routes/roletas.js';
import { avisosCorretorRouter } from './routes/avisosCorretor.js';
import { contatosWhatsappRouter } from './routes/contatosWhatsapp.js';
import { verifyToken } from './lib/jwt.js';
import { ensureBucket } from './lib/storage.js';
import { bootstrapAdminPlataforma, varrerInadimplencia } from './lib/bootstrapPlataforma.js';
import { varrerTarefasVencidas } from './lib/tarefas.js';
import { varrerFollowups } from './lib/followup.js';
import { varrerIa } from './lib/agenteIa.js';
import { reativarRebatidas } from './lib/reativacao.js';
import { relatoriosRouter } from './routes/relatorios.js';
import { criativosRouter } from './routes/criativos.js';
import { atualizarCriativosDeTodas } from './lib/criativos.js';
import { importacoesRouter } from './routes/importacoes.js';
import { agenteIaRouter } from './routes/agenteIa.js';
import { facebookWebhookRouter } from './routes/facebookWebhook.js';
import { verificarConexoesFacebook } from './lib/facebookSaude.js';
import { mcpRouter } from './routes/mcp.js';

const app = express();
// O webhook do formulário de site é público (token na URL) e a página fica em domínio de
// terceiro (Lovable etc.) — CORS liberado nesse caminho; restrito no resto.
const corsPublico = cors({ origin: '*', methods: ['GET', 'POST', 'OPTIONS'], allowedHeaders: ['Content-Type'] });
const corsRestrito = cors({ origin: process.env.CORS_ORIGIN || 'http://localhost:5173' });
const publico = (p: string) => p.startsWith('/api/captacao/site') || p.startsWith('/api/sites/publico');
// gzip: com 11 mil leads a resposta de /api/leads passava de 20 MB sem compressão
app.use(compression());
app.use((req, res, next) => (publico(req.path) ? corsPublico : corsRestrito)(req, res, next));
// Webhook da Meta: guarda o corpo bruto pra conferir a assinatura (x-hub-signature-256).
// limit: webhook do WAHA com miniatura (anúncio clique-pro-WhatsApp, foto, vídeo) passa de 100 KB (o padrão);
// o Express recusava (413), o WAHA desistia depois de 16 tentativas e a mensagem sumia sem abrir card (dono 04/12)
app.use(express.json({
  limit: '25mb',
  verify: (req, _res, buf) => { if (/^\/api\/(webhooks\/facebook|whatsapp-oficial\/webhook)/.test((req as express.Request).originalUrl || '')) (req as unknown as { rawBody: Buffer }).rawBody = buf; },
}));

app.get('/health', (_req, res) => res.json({ ok: true }));

// Conector do Claude (MCP + login OAuth) no domínio próprio (MCP_PUBLIC_URL) — ver routes/mcp.ts
app.use(mcpRouter);

app.use('/api/auth', authRouter);
app.use('/api/templates', templatesRouter);
app.use('/api/imoveis', imoveisRouter);
app.use('/api/uploads', uploadsRouter);
app.use('/api/links-uteis', linksUteisRouter);
app.use('/api/conhecimento', conhecimentoRouter);
app.use('/api/treinamentos', treinamentosRouter);
app.use('/api/notificacoes', notificacoesRouter);
app.use('/api/integracoes', integracoesRouter);
app.use('/api/plataforma', plataformaRouter);
app.use('/api/push', pushRouter);

const httpServer = http.createServer(app);
const io = new Server(httpServer, { cors: { origin: process.env.CORS_ORIGIN || 'http://localhost:5173' } });

// Cada socket entra na "sala" da própria imobiliária — todo broadcast de dado usa esse escopo.
io.use((socket, next) => {
  const token = socket.handshake.auth?.token;
  if (!token) return next(new Error('Token ausente'));
  try {
    socket.data.claims = verifyToken(token);
    next();
  } catch {
    next(new Error('Token inválido'));
  }
});
io.on('connection', socket => {
  socket.join('imobiliaria:' + socket.data.claims.imobiliariaId);
  // sala pessoal: notificações que são só dessa pessoa chegam na hora (lib/notificar)
  socket.join('perfil:' + socket.data.claims.sub);
});
setIoNotificacoes(io);

app.use('/api/config', configRouter(io));
app.use('/api/colunas', colunasRouter(io));
app.use('/api/leads', leadsRouter(io));
app.use('/api/aprovacoes', aprovacoesRouter(io));
app.use('/api/compromissos', compromissosRouter(io));
app.use('/api/relatorios-oka', relatoriosOkaRouter());
app.use('/api/filas', filasRouter(io));
app.use('/api/roletas', roletasRouter(io));
app.use('/api/perfis', perfisRouter(io));
app.use('/api/mensagens', mensagensRouter(io));
app.use('/api/captacao', captacaoRouter(io));
app.use('/api/tags', tagsRouter(io));
app.use('/api/whatsapp', whatsappRouter(io));
app.use('/api/whatsapp-oficial', whatsappOficialRouter(io));
app.use('/api/assistente', assistenteRouter);
app.use('/api/tarefas', tarefasRouter(io));
app.use('/api/followup', followupRouter(io));
app.use('/api/sites', sitesRouter(io));
app.use('/api/avisos-corretor', avisosCorretorRouter());
app.use('/api/contatos-whatsapp', contatosWhatsappRouter(io));
app.use('/api/agente-ia', agenteIaRouter(io));
app.use('/api/importacoes', importacoesRouter(io));
app.use('/api/relatorios', relatoriosRouter());
app.use('/api/criativos', criativosRouter());
app.use('/api/webhooks/facebook', facebookWebhookRouter(io));

const port = Number(process.env.PORT) || 3001;

// Painel Dono do SaaS: cria o admin inicial (env) e varre inadimplência agora + de hora em hora.
bootstrapAdminPlataforma().catch(err => console.error('Plataforma: bootstrap falhou —', err.message));
varrerInadimplencia().catch(err => console.error('Plataforma: varredura falhou —', err.message));
setInterval(() => {
  varrerInadimplencia().catch(err => console.error('Plataforma: varredura falhou —', err.message));
}, 60 * 60 * 1000);

// Tarefas vencidas + régua de follow-up: varre a cada minuto.
const varrerMinuto = () => {
  varrerTarefasVencidas(io).catch(err => console.error('Tarefas: varredura falhou —', err.message));
  varrerFollowups(io).catch(err => console.error('Follow-up: varredura falhou —', err.message));
  varrerIa(io).catch(err => console.error('Agente IA: varredura falhou —', err.message));
  reativarRebatidas(io).catch(err => console.error('Reativação: falhou —', err.message));
  lembretesCreditoDaHora().catch(err => console.error('Crédito: lembrete falhou —', err.message));
  desligarFimDeExpediente(io).catch(err => console.error('Roleta: fim de expediente falhou —', err.message));
  reatribuirSlaVencido(io).catch(err => console.error('Roleta: SLA falhou —', err.message));
  distribuirRecadastrosPendentes(io).catch(err => console.error('Roleta: recadastros falhou —', err.message));
  avisarCompromissosEquipe().catch(err => console.error('Agenda: compromissos falhou —', err.message));
  avisarAniversarios().catch(err => console.error('Agenda: aniversários falhou —', err.message));
  avisarPosVenda().catch(err => console.error('Agenda: pós-venda falhou —', err.message));
};
varrerMinuto();
setInterval(varrerMinuto, 60 * 1000);

// Conexões 'Conectar com Facebook': confere se as páginas continuam mandando leads (a cada 6 h).
const vigiarFacebook = () => verificarConexoesFacebook().catch(err => console.error('Facebook: verificação falhou —', err.message));
setTimeout(vigiarFacebook, 60 * 1000);
setInterval(vigiarFacebook, 6 * 60 * 60 * 1000);

// WhatsApp desconectado (dono 01/12): confere o WAHA a cada 2 min e avisa corretor + gestão (sino/push).
const vigiarZap = () => vigiarWhatsapp(io).catch(err => console.error('WhatsApp: vigia falhou —', err.message));
setTimeout(vigiarZap, 90 * 1000);
setInterval(vigiarZap, 2 * 60 * 1000);

// Criativos do Drive: relê as pastas e guarda as miniaturas novas toda meia-noite (Brasília) e
// 2 min depois de ligar. No dia a dia a lista também se renova sozinha a cada 10 min de uso.
let ultimaAtualizacaoCriativos = '';
const atualizarCriativos = (motivo: string) => atualizarCriativosDeTodas()
  .then(r => { if (r.imobiliarias) console.log(`Criativos (${motivo}): ${r.arquivos} arquivos, ${r.novas} miniaturas novas`); })
  .catch(err => console.error('Criativos: atualização falhou —', err.message));
setTimeout(() => atualizarCriativos('início'), 2 * 60 * 1000);
setInterval(() => {
  const agora = new Date().toLocaleString('sv-SE', { timeZone: 'America/Sao_Paulo' }); // "2026-11-03 00:00:12"
  const dia = agora.slice(0, 10);
  if (agora.slice(11, 13) === '00' && ultimaAtualizacaoCriativos !== dia) {
    ultimaAtualizacaoCriativos = dia;
    void atualizarCriativos('meia-noite');
  }
}, 60 * 1000);

// erro em rota: responde 500 (e registra) em vez de deixar a tela esperando
app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error('Erro na rota:', err.message);
  if (!res.headersSent) res.status(500).json({ error: 'Erro interno — tente de novo' });
});

ensureBucket()
  .catch(err => console.error('MinIO: não foi possível preparar o bucket —', err.message))
  .finally(() => httpServer.listen(port, () => {
    console.log('NOVA backend rodando em http://localhost:' + port);
    // sessões antigas passam a receber os eventos novos do WhatsApp (ex.: reações) — 1 vez, 30s após subir
    setTimeout(() => {
      dbBoot.select({ n: sessoesBoot.sessionName }).from(sessoesBoot).where(isNotNullBoot(sessoesBoot.sessionName))
        .then(rows => sincronizarWebhooks(rows.map(r => r.n!).filter(Boolean)))
        .catch(e => console.error('[waha] sync webhooks:', (e as Error).message));
    }, 30000);
  }));
