import { create } from 'zustand';
import {
  type Role, type ColId, type Lead, type ChatMsg, type AnexoTipo,
} from '../lib/data';
import { apiFetch, quandoSessaoExpirar, type ApiError } from '../lib/api';
import { diasAtras } from '../lib/format';

/** Equipe sempre em ordem alfabética (dono 13/11: as listas de corretor vinham fora de ordem). */
const alfa = <T extends { nome: string }>(arr: T[]): T[] => [...arr].sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR', { sensitivity: 'base' }));
import { isBusinessHoursOpen, expedienteRoletaAberto, HORARIO_ATENDIMENTO_PADRAO, type DiaAtendimento } from '../lib/schedule';
import { connectSocket, disconnectSocket } from '../lib/socket';
import { foraDoKanban, mapRemoteLead, slugToColunaId, type RemoteColuna, type RemotePerfil, type RemoteLead } from '../lib/remoteLeads';

interface RemoteFilaRow { corretorId: string; posicao: number; nome: string; emPlantao: boolean; bloqueado: boolean }
export interface RemoteTag { id: string; nome: string; cor: string; ordem: number }
export type ModoWhatsapp = 'central' | 'corretor';
export interface IntegracaoFacebook {
  id: string; nomeConta: string; pageId: string; formId: string | null; origem: 'manual' | 'oauth';
  ativo: boolean; ultimaSyncEm: string | null; ultimoErro: string | null; criadoEm: string; tokenFinal: string;
}
export interface IntegracaoFacebookInput { nomeConta: string; pageId: string; formId: string; accessToken: string }
export interface SessaoWhatsapp {
  id: string; escopo: 'central' | 'corretor'; corretorId: string | null; status: 'desconectada' | 'conectando' | 'conectada'; numero: string | null; rotulo?: string | null; iaAtende?: boolean;
  // API oficial (híbrido com o QR code no mesmo número)
  oficialAtiva?: boolean; oficialNumero?: string | null; oficialErro?: string | null; oficialTemplate?: string | null; oficialTemplateIdioma?: string | null;
}
export interface NumeroCentral { id: string; rotulo: string | null; numero: string | null }

export type RoletaFinalidade = 'venda' | 'locacao' | 'ambos';
export interface RoletaMembro { corretorId: string; nome: string; posicao: number; emPlantao: boolean; bloqueado: boolean; emAlmoco?: boolean; ativoNoTurno?: boolean; advertencias?: number; checkinEm?: string | null; liberadoForaHorario?: boolean }
export interface RemoteRoleta {
  id: string; nome: string; ativa: boolean; ordem: number; padrao: boolean;
  canais: string[]; finalidade: RoletaFinalidade; sessaoWhatsappId: string | null; ultimoCorretorId?: string | null; numeroPrimeiroContatoId?: string | null;
  membros: RoletaMembro[];
}
export interface RemoteTemplate { id: string; titulo: string; texto: string; anexoUrl: string | null; anexos?: { url: string; nome?: string; tipo?: string }[]; criadoPor?: string; autorNome?: string | null }
export type SituacaoImovel = 'Pronto para morar' | 'Em obras' | 'Lançamento';
export interface RemoteImovel {
  id: string; tipo: string; finalidade: string; titulo: string;
  endereco: string | null; cidade: string | null; estado: string | null;
  preco: string; area: string | null; quartos: number | null; suites: number | null; banheiros: number | null; vagas: number | null;
  amenidades: string[]; descricao: string | null; imagens: string[]; videoUrl: string | null; nomesCampanha?: string[];
  situacao: SituacaoImovel; previsaoEntrega: string | null; aceitaFinanciamento: boolean;
  valorCondominio: string | null; valorIptu: string | null; publicarNoSite?: boolean;
}

export interface SiteConfig {
  nomeExibicao: string; logoUrl: string; corPrimaria: string;
  heroTitulo: string; heroSubtitulo: string; heroImagemUrl: string;
  sobreTitulo: string; sobreTexto: string; sobreImagemUrl: string;
  telefone: string; whatsapp: string; email: string; endereco: string;
  instagram: string; facebook: string;
  destaques: { titulo: string; texto: string }[];
  depoimentos: { nome: string; texto: string; cargo: string }[];
  rodapeTexto: string;
}
export interface SiteState { slug: string; publicado: boolean; config: SiteConfig }
export interface RebatidasStatus { limite: number; porClique?: number; puxadasHoje: number; tarefasAtrasadas: number; disponiveis: number }
export interface ImovelInput {
  tipo: string; finalidade: string; titulo: string;
  endereco?: string | null; cidade?: string | null; estado?: string | null;
  preco: number; area?: number | null; quartos?: number; suites?: number; banheiros?: number; vagas?: number;
  amenidades?: string[]; descricao?: string | null; imagens?: string[]; videoUrl?: string | null; nomesCampanha?: string[];
  situacao?: SituacaoImovel; previsaoEntrega?: string | null; aceitaFinanciamento?: boolean;
  valorCondominio?: number | null; valorIptu?: number | null;
}

export interface RemoteLinkUtil { id: string; categoria: string; titulo: string; url: string }
export interface LinkUtilInput { categoria: string; titulo: string; url: string }
export interface RemoteTreinamento { id: string; titulo: string; descricao: string | null; duracaoTexto: string | null; categoria: string | null; videoUrl: string | null }
export interface TreinamentoInput { titulo: string; descricao?: string | null; duracaoTexto?: string | null; categoria?: string | null; videoUrl?: string | null }

export interface RemoteNotificacao { id: string; tipo: string; titulo: string; texto: string | null; lida: boolean; criadoEm: string; leadId?: string | null }
/** Compromisso da equipe (reunião, treinamento) — aparece pra todos. */
export interface Compromisso { id: string; titulo: string; tipo: string; inicio: string; fim: string | null; local: string | null; observacao: string | null; criadoPor: string | null; autorNome: string | null }
/** Pedido esperando o dono/gerente: descarte extremo ou venda registrada. */
export interface Aprovacao {
  id: string; nome: string; telefone: string; campanha: string | null; corretorNome: string | null;
  motivoDescarte: string | null; observacao: string | null; descartePendente: boolean; vendaPendente: boolean;
  valorVenda: string | null; empreendimento: string | null; unidade: string | null; torre: string | null;
  dataVendaInformada: string | null; ultimaAcaoEm: string | null;
}

export interface RemoteTarefa {
  id: string; titulo: string; descricao: string | null; venceEm: string;
  concluida: boolean; concluidaEm: string | null;
  leadId: string | null; corretorId: string | null;
  leadNome: string | null; corretorNome: string | null; criadoEm: string;
}
export interface RemoteEvento {
  id: string; tipo: string; descricao: string; atorNome: string | null; criadoEm: string;
}

export interface RemoteMensagem {
  id: string; leadId: string; direcao: 'in' | 'out'; texto: string | null;
  anexoUrl: string | null; anexoTipo: AnexoTipo | null; anexoNome?: string | null; canal: 'corretor' | 'followup' | 'ia'; enviadoEm: string;
  ackStatus?: number | null;
  transcricao?: string | null;
  respostaA?: string | null;
  reacoes?: { emoji: string; de: 'lead' | 'equipe' }[];
}

/** Resumo da última mensagem de um lead — usado só pra saber QUAIS leads já tiveram interação
 * de verdade (Conversas não pode listar todo mundo da base, com 10k+ leads isso é inviável). */
export interface RemoteConversa {
  leadId: string; texto: string | null; anexoTipo: AnexoTipo | null; direcao: 'in' | 'out'; enviadoEm: string;
  naoLidas?: number;
}

function mapRemoteMensagem(r: RemoteMensagem): ChatMsg {
  const dt = new Date(r.enviadoEm);
  const off = diasAtras(dt);
  return {
    id: r.id, side: r.direcao, texto: r.texto ?? '', hora: dt.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
    bot: r.canal === 'followup', ia: r.canal === 'ia', off, anexoUrl: r.anexoUrl, anexoTipo: r.anexoTipo, anexoNome: r.anexoNome ?? undefined, ack: r.ackStatus ?? undefined, transcricao: r.transcricao ?? undefined,
    respostaA: r.respostaA ?? null, reacoes: r.reacoes ?? [],
  };
}

export interface AuthUser { id: string; nome: string; email: string; role: 'dono' | 'gerente' | 'corretor'; telefone?: string | null; emPlantao: boolean; senhaProvisoria?: boolean }

export const roleLabel: Record<AuthUser['role'], Role> = { dono: 'Dono', gerente: 'Gerente', corretor: 'Corretor' };

export type LeadTab = 'detalhes' | 'chat' | 'followup' | 'historico';
export type BolsaoTab = 'novos' | 'rebatidas' | 'presos' | 'descartados' | 'descadastrar' | 'roletalog';
export type AlertKind = 'lead' | 'visita' | 'credito' | 'plantao' | 'tarefa' | 'fora-horario' | null;

export interface ConfirmState { titulo: string; texto: string; ok: string; fn: () => void }

// Régua de follow-up (backend real). Cada corretor monta quantas quiser; a que estiver marcada
// como "dispara em lead novo" começa sozinha quando um lead cai pra ele.
export type PassoTipo = 'texto' | 'audio' | 'imagem' | 'video' | 'pdf';
/** Quando o passo sai (v1): 'inscricao' = na hora (1º passo); 'proxima_leva'; 'passo_anterior' + N dias. */
export type BaseAtraso = 'inscricao' | 'passo_anterior' | 'proxima_leva';
export interface RemotePassoFluxo {
  tipo: PassoTipo; conteudo: string; atrasoMinutos: number; atrasoTexto: string;
  cadenciaLabel: string | null; anexoUrl: string | null; anexoNome: string | null;
  baseAtraso?: BaseAtraso; soHorarioComercial?: boolean;
  /** Hora escolhida ("HH:MM", Brasília). Vazio = sai nas levas. */
  horaEnvio?: string | null;
}
export interface RemoteFluxo {
  id: string; corretorId: string | null; nome: string; ativo: boolean; disparaEmLeadNovo: boolean;
  janelaInicioMin: number; janelaFimMin: number; janelaDias: boolean[];
  aoEsgotar: 'nada' | 'descartar' | 'mover'; aoEsgotarColunaId: string | null;
  motivoDescarteEsgotar?: string; campanha?: string | null; arquivadoEm?: string | null; ativoNaV1?: boolean | null;
  passos: RemotePassoFluxo[];
  /** leads com a régua rodando / pausada nesse fluxo (aviso antes de excluir) */
  rodando?: number; pausados?: number;
}
export interface RemoteExecucao {
  id: string; leadId: string; leadNome: string; fluxoId: string; fluxoNome: string;
  passoAtual: number; totalPassos: number; status: 'ativa' | 'pausada' | 'encerrada';
  proximoEnvioEm: string | null; motivoFim: string | null; corretorId: string | null; corretorNome: string | null;
}
export interface Toast { id: number; msg: string }

interface AppState {
  token: string | null;
  me: AuthUser | null;
  authLoading: boolean;
  /** "Meu perfil" (dados + alterar senha) aberto — qualquer papel abre clicando no próprio nome. */
  meuPerfilAberto: boolean;
  setMeuPerfilAberto: (v: boolean) => void;
  /** Trocou a senha provisória: libera o uso do CRM. */
  senhaCriada: () => void;
  authError: string | null;

  theme: 'light' | 'dark';
  sidebarOpen: boolean;
  menuOpen: boolean;
  mobileNavOpen: boolean;

  colunasRemotas: RemoteColuna[];
  perfisRemotos: RemotePerfil[];
  kanbanLoading: boolean;

  tags: RemoteTag[];
  kbTag: string | null;
  horarioAtendimento: DiaAtendimento[];
  modoWhatsapp: ModoWhatsapp;
  // "Modo direto por WhatsApp": lead atribuído já sai avisado no celular pessoal do corretor
  // (fora do CRM) — quando ligado, o front pula o popup de Aceitar/Recusar.
  notificarCorretorWhatsapp: boolean;
  setNotificarCorretorWhatsapp: (v: boolean) => Promise<void>;
  integracoesFacebook: IntegracaoFacebook[];
  siteWebhook: { url: string | null; token: string | null };
  regenerarSiteWebhook: () => Promise<void>;
  site: SiteState | null;
  fetchSite: () => Promise<void>;
  salvarSite: (config: SiteConfig, publicado?: boolean) => Promise<boolean>;
  mudarSlugSite: (slug: string) => Promise<boolean>;
  toggleImovelNoSite: (id: string, publicar: boolean) => Promise<void>;
  sessoesWhatsapp: SessaoWhatsapp[];
  /** WhatsApp desconectado (faixa vermelha no topo): o corretor vê o dele, a gestão vê todos. */
  alertasWhatsapp: { id: string; proprio: boolean; nome: string; status: string }[];
  fetchAlertasWhatsapp: () => Promise<void>;
  /** Números centrais da imobiliária (id + rótulo) — visível até pro corretor, pra rotular as conversas. */
  numerosCentrais: NumeroCentral[];
  naoOficialDisponivel: boolean;

  leads: Lead[];
  /** leadId -> corretorId conhecido (pra detectar quando um lead é atribuído a mim). */
  leadsCorretorIds: Record<string, string | null>;
  leadId: string | null;
  leadTab: LeadTab;
  chats: Record<string, ChatMsg[]>;
  conversas: RemoteConversa[];
  draft: string;
  typing: boolean;

  fila: { corretorId: string; nome: string; ativo: boolean }[];
  fluxos: RemoteFluxo[];
  execucoesFollowup: RemoteExecucao[];

  kbCorretor: string;
  bolsaoTab: BolsaoTab;

  convId: string | null;
  convDraft: string;
  convQuery: string;
  convCorretor: string;
  convTyping: boolean;
  /** "Responder" igual ao WhatsApp: mensagem escolhida (2 cliques no balão) pra citar no próximo envio. */
  respondendo: { leadId: string; msgId: string } | null;
  setRespondendo: (v: { leadId: string; msgId: string } | null) => void;

  discardOpen: boolean;
  discardWarn: string | null;

  // --- regras da v1 (CRM OKA) no card ---
  /** Mudança de coluna barrada pelo servidor, esperando a data (próximo contato ou compromisso). */
  moverPendente: { leadId: string; colunaId: string; motivo: 'proximo_contato' | 'agendamento' | 'aprovado'; titulo: string } | null;
  vendaLeadId: string | null;
  descarteLeadId: string | null;
  aprovacoes: Aprovacao[];

  conn: Record<string, boolean>;
  qrFor: string | null;
  importOpen: boolean;
  newLeadOpen: boolean;
  templates: RemoteTemplate[];
  imoveis: RemoteImovel[];
  linksUteis: RemoteLinkUtil[];
  treinamentos: RemoteTreinamento[];

  alert: AlertKind;
  alertCount: number;
  alertMenu: boolean;
  faqOpen: string | null;
  confirm: ConfirmState | null;
  toasts: Toast[];
  notificacoes: RemoteNotificacao[];
  notifOpen: boolean;
  day: number;

  tarefas: RemoteTarefa[];
  eventosLead: Record<string, RemoteEvento[]>;

  // actions
  login: (email: string, senha: string) => Promise<boolean>;
  logout: () => void;
  hydrateAuth: () => void;
  toggleTheme: () => void;
  toggleSidebar: () => void;
  toggleMenu: () => void;
  setMobileNav: (open: boolean) => void;

  toast: (msg: string) => void;
  ask: (titulo: string, texto: string, ok: string, fn: () => void) => void;
  closeConfirm: () => void;
  confirmOk: () => void;

  fetchHorario: () => Promise<void>;
  salvarHorario: (dias: DiaAtendimento[]) => Promise<boolean>;
  fetchIntegracoes: () => Promise<void>;
  setModoWhatsapp: (modo: ModoWhatsapp) => Promise<void>;
  criarIntegracaoFb: (input: IntegracaoFacebookInput) => Promise<boolean>;
  atualizarIntegracaoFb: (id: string, patch: Partial<IntegracaoFacebookInput> & { ativo?: boolean }) => Promise<void>;
  excluirIntegracaoFb: (id: string) => Promise<void>;
  testarIntegracaoFb: (id: string) => Promise<{ ok: boolean; msg: string }>;
  /** Leva o dono pro login do Facebook ("Conectar com Facebook"); volta em /integracoes. */
  conectarFacebook: () => Promise<void>;
  /** Páginas autorizadas no login (quando há mais de uma) pra escolher quais são desta imobiliária. */
  listarPaginasFb: (sel: string) => Promise<{ id: string; nome: string; bm: string | null; situacao: 'livre' | 'nesta' | 'outra' }[]>;
  /** Conecta só as páginas marcadas; devolve o resumo no mesmo formato da volta do login. */
  confirmarPaginasFb: (sel: string, pageIds: string[]) => Promise<Record<string, string>>;
  fetchSessoesWhatsapp: () => Promise<void>;
  conectarWhatsapp: (escopo: 'central' | 'corretor', corretorId?: string, extra?: { rotulo?: string; id?: string }) => Promise<string | null>;
  renomearSessaoWhatsapp: (id: string, rotulo: string) => Promise<void>;
  setIaAtendeSessao: (id: string, iaAtende: boolean) => Promise<void>;
  fetchNumerosCentrais: () => Promise<void>;
  qrWhatsapp: (id: string) => Promise<{ status: string; numero: string | null; qr: string | null }>;
  desconectarWhatsapp: (id: string) => Promise<void>;
  setKbTag: (tagId: string | null) => void;
  fetchTags: () => Promise<void>;
  createTag: (nome: string, cor?: string) => Promise<RemoteTag | null>;
  renameTag: (id: string, patch: { nome?: string; cor?: string }) => Promise<void>;
  deleteTag: (id: string) => Promise<void>;
  toggleLeadTag: (leadId: string, tagId: string) => Promise<void>;

  move: (id: string, colunaId: string) => void;
  moverPorSlug: (id: string, slug: ColId) => void;
  criarColuna: (titulo: string) => Promise<void>;
  renomearColuna: (id: string, titulo: string) => Promise<void>;
  excluirColuna: (id: string) => Promise<void>;
  reordenarColunas: (ids: string[]) => Promise<void>;
  fetchColunas: () => Promise<void>;
  openLead: (id: string, tab?: LeadTab) => void;
  closeLead: () => void;
  setLeadTab: (tab: LeadTab) => void;
  setDraft: (v: string) => void;
  sendMsg: () => void;
  fetchMensagens: (leadId: string) => void;
  enviarMensagem: (leadId: string, input: { texto?: string; anexoUrl?: string; anexoTipo?: AnexoTipo; anexoNome?: string }) => Promise<void>;
  fetchConversas: () => void;

  pickConv: (id: string) => void;
  sendConv: () => void;
  setConvDraft: (v: string) => void;
  setConvQuery: (v: string) => void;
  setConvCorretor: (v: string) => void;
  backToList: () => void;

  setKbCorretor: (v: string) => void;
  toggleFila: (index: number, canToggle: boolean) => Promise<boolean>;
  toggleMeuPlantao: () => Promise<void>;
  enforceHorarioComercial: (meNome: string) => void;
  connectRealtime: () => void;
  fetchKanbanData: () => Promise<void>;

  setBolsaoTab: (t: BolsaoTab) => void;
  bolsaoAssume: (id: string) => Promise<void>;
  bolsaoDiscard: (id: string, nome: string) => void;
  shuffle: () => void;
  distribuirPendentes: () => Promise<void>;
  roletaLog: Array<{ tipo?: 'entrega' | 'recusa'; criadoEm: string; origem: string; roletaNome?: string | null; leadNome: string; leadId?: string; leadTelefone?: string | null; corretorNome: string; paraNome?: string | null }>;
  fetchRoletaLog: () => Promise<void>;
  roletas: RemoteRoleta[];
  fetchRoletas: () => Promise<void>;
  criarRoleta: (nome: string) => Promise<void>;
  atualizarRoleta: (id: string, patch: Partial<Pick<RemoteRoleta, 'nome' | 'ativa' | 'padrao' | 'canais' | 'finalidade' | 'sessaoWhatsappId' | 'numeroPrimeiroContatoId'>>) => Promise<void>;
  excluirRoleta: (id: string) => Promise<void>;
  setMembrosRoleta: (id: string, corretorIds: string[]) => Promise<void>;
  rebatidasStatus: RebatidasStatus | null;
  fetchRebatidasStatus: () => Promise<void>;
  puxarRebatida: (cidade?: string) => Promise<void>;
  reativarLead: (id: string) => Promise<void>;
  cidadesBolsao: string[];
  fetchCidadesBolsao: () => Promise<void>;
  limiteRebatidasDia: number;
  fetchLimiteRebatidas: () => Promise<void>;
  salvarLimiteRebatidas: (valor: number) => Promise<void>;

  fetchFollowup: () => Promise<void>;
  criarFluxo: (nome: string, corretorId?: string) => Promise<RemoteFluxo | null>;
  atualizarFluxo: (id: string, patch: Partial<Pick<RemoteFluxo, 'nome' | 'ativo' | 'disparaEmLeadNovo' | 'janelaInicioMin' | 'janelaFimMin' | 'janelaDias' | 'aoEsgotar' | 'aoEsgotarColunaId' | 'motivoDescarteEsgotar' | 'campanha'>> & { arquivado?: boolean }) => Promise<void>;
  copiarFluxo: (id: string) => Promise<RemoteFluxo | null>;
  fluxosArquivados: RemoteFluxo[];
  fetchFluxosArquivados: () => Promise<void>;
  followupAutomaticoAtivo: boolean;
  setFollowupAutomatico: (v: boolean) => Promise<void>;
  salvarPassos: (fluxoId: string, passos: RemotePassoFluxo[]) => Promise<void>;
  excluirFluxo: (id: string) => Promise<void>;
  iniciarFollowupLead: (leadId: string, fluxoId: string, passoInicial?: number) => Promise<boolean>;
  mudarExecucao: (id: string, status: 'ativa' | 'pausada' | 'encerrada', passo?: number) => Promise<void>;
  setCadenciaLead: (leadId: string, valor: string) => Promise<void>;
  setColByTitle: (leadId: string, title: string) => void;
  openDiscard: () => void;
  closeDiscard: () => void;
  pickMotivoDescarte: (motivo: string) => void;
  requestApproval: () => void;

  /** Avisos que abrem modal bloqueante (v1: nova pasta / pendência / lembrete do crédito). */
  alertasModal: RemoteNotificacao[];
  fecharAlertaModal: (id: string) => void;
  toggleAlmoco: (corretorId: string) => Promise<void>;
  /** Dono/gerente liga ou desliga um corretor da roleta (o dono também fora do expediente). */
  alternarPlantao: (corretorId: string) => Promise<void>;
  compromissos: Compromisso[];
  fetchCompromissos: () => Promise<void>;
  salvarCompromisso: (dados: Partial<Compromisso> & { titulo: string; inicio: string }, id?: string) => Promise<boolean>;
  cancelarCompromisso: (id: string) => Promise<void>;
  creditoVisto: (leadId: string) => Promise<void>;
  creditoPendencia: (leadId: string, observacao: string) => Promise<boolean>;
  setMoverPendente: (v: AppState['moverPendente']) => void;
  setVendaLeadId: (id: string | null) => void;
  setDescarteLeadId: (id: string | null) => void;
  /** Mover com a data que a regra pediu (próximo contato / compromisso). */
  moverComData: (leadId: string, colunaId: string, extra: { proximoContatoEm?: string; dataVisita?: string; tipoVisita?: 'VISITA' | 'FID'; valorFinanciamento?: number; valorSubsidio?: number; valorFgts?: number }) => Promise<boolean>;
  patchLead: (leadId: string, patch: Record<string, unknown>) => Promise<boolean>;
  registrarCadencia: (leadId: string, cadencia: number) => Promise<void>;
  descartarLead: (leadId: string, motivo: string, observacao: string) => Promise<boolean>;
  registrarVenda: (leadId: string, dados: { valor: number; dataVenda: string; empreendimento?: string; unidade?: string; torre?: string; observacao?: string }) => Promise<boolean>;
  removerCompromisso: (leadId: string) => Promise<void>;
  transferirLeads: (leadIds: string[], corretorId: string, modo?: 'manter' | 'rebatida') => Promise<boolean>;
  fetchAprovacoes: () => Promise<void>;
  decidirAprovacao: (leadId: string, tipo: 'descarte' | 'venda', decisao: 'aprovar' | 'rejeitar') => Promise<void>;

  setQrFor: (nome: string) => void;
  closeQr: () => void;
  confirmQr: () => void;
  disconnect: (nome: string) => void;

  fetchTemplates: () => void;
  newTpl: () => void;
  updateTpl: (id: string, patch: { titulo?: string; texto?: string; anexoUrl?: string | null }) => void;
  delTpl: (id: string) => void;

  fetchImoveis: () => void;
  createImovel: (input: ImovelInput) => Promise<boolean>;
  updateImovel: (id: string, input: ImovelInput) => Promise<boolean>;
  deleteImovel: (id: string) => void;

  fetchLinksUteis: () => void;
  createLinkUtil: (input: LinkUtilInput) => Promise<boolean>;
  updateLinkUtil: (id: string, input: LinkUtilInput) => Promise<boolean>;
  deleteLinkUtil: (id: string) => void;

  fetchTreinamentos: () => void;
  createTreinamento: (input: TreinamentoInput) => Promise<boolean>;
  updateTreinamento: (id: string, input: TreinamentoInput) => Promise<boolean>;
  deleteTreinamento: (id: string) => void;

  setImportOpen: (v: boolean) => void;
  confirmImport: () => void;

  setAlertMenu: (v: boolean) => void;
  fireAlert: (kind: AlertKind) => void;
  closeAlert: () => void;
  alertOk: () => void;
  alertAlt: () => void;
  leadsPendentes: Array<{ id: string; nome: string; canal: string }>;
  recusarLeadPendente: (porTempo: boolean) => Promise<void>;

  blockMember: (id: string) => void;
  revokeMember: (nome: string) => void;
  removeMember: (id: string, nome: string) => void;
  createMember: (input: { nome: string; email: string; telefone?: string; role: 'gerente' | 'corretor'; roletaIds?: string[] }) => Promise<boolean>;
  updateMember: (id: string, patch: { nome?: string; telefone?: string; email?: string; role?: 'gerente' | 'corretor'; roletaIds?: string[] }) => Promise<boolean>;

  setFaqOpen: (id: string | null) => void;
  toggleNotifMenu: () => void;
  fetchNotificacoes: () => void;
  marcarNotifLida: (id: string) => void;
  marcarTodasNotifsLidas: () => void;
  savePerfil: (input: { nome: string; email: string; telefone: string }) => Promise<boolean>;
  invite: () => void;
  exportCsv: () => void;
  addColumn: () => void;
  newLead: () => void;
  setNewLeadOpen: (v: boolean) => void;
  criarLeadManual: (input: { nome: string; telefone: string; email?: string; canal: string; corretorId?: string; finalidade?: 'venda' | 'locacao' }) => Promise<boolean>;
  excluirLead: (id: string) => Promise<boolean>;
  limparConversa: (id: string) => Promise<boolean>;
  advance: (id: string) => void;
  askDiscard: (id: string, nome: string) => void;
  goDay: (n: number) => void;

  fetchTarefas: () => Promise<void>;
  criarTarefa: (input: { titulo: string; descricao?: string; venceEm: string; leadId?: string; corretorId?: string }) => Promise<boolean>;
  toggleTarefa: (id: string, concluida: boolean) => Promise<void>;
  excluirTarefa: (id: string) => Promise<void>;
  fetchEventosLead: (leadId: string) => Promise<void>;
  addNotaLead: (leadId: string, texto: string) => Promise<boolean>;
  importarLeads: (linhas: Array<{ nome: string; telefone: string; email?: string; campanha?: string; corretorId?: string }>) => Promise<{ criados: number; ignorados: number }>;
}

let alertTimer: ReturnType<typeof setInterval> | undefined;
/** v1: estes avisos abrem um modal no meio da tela (não só o sino). */
const TIPOS_MODAL = ['nova_analise_credito', 'analise_credito_pendencia', 'analise_credito_lembrete'];
let notifTimer: ReturnType<typeof setInterval> | undefined;

function beep() {
  try {
    const C = (window as any).AudioContext || (window as any).webkitAudioContext;
    if (!C) return;
    const ctx = new C();
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'sine'; o.frequency.value = 880; g.gain.value = 0.09;
    o.connect(g); g.connect(ctx.destination); o.start();
    setTimeout(() => { o.frequency.value = 660; }, 160);
    setTimeout(() => { o.stop(); ctx.close(); }, 340);
  } catch { /* audio not available */ }
}

/** Toque mais chamativo (3 notas) pra "lead novo caiu pra você". */
function toqueLeadNovo() {
  try {
    const C = (window as any).AudioContext || (window as any).webkitAudioContext;
    if (!C) return;
    const ctx = new C();
    [880, 1175, 1568].forEach((f, i) => {
      const o = ctx.createOscillator(); const g = ctx.createGain();
      o.type = 'sine'; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, ctx.currentTime + i * 0.16);
      g.gain.exponentialRampToValueAtTime(0.13, ctx.currentTime + i * 0.16 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + i * 0.16 + 0.22);
      o.connect(g); g.connect(ctx.destination);
      o.start(ctx.currentTime + i * 0.16); o.stop(ctx.currentTime + i * 0.16 + 0.24);
    });
    setTimeout(() => ctx.close(), 900);
  } catch { /* ignore */ }
  try { navigator.vibrate?.([120, 60, 120]); } catch { /* ignore */ }
}

/** Notificação do navegador (desktop/celular). Pede permissão e registra Web Push
 *  (pra notificar mesmo com o CRM fechado). */
export async function pedirPermissaoNotificacao() {
  try {
    if (typeof Notification !== 'undefined' && Notification.permission === 'default') await Notification.requestPermission();
    const token = useAppStore.getState().token;
    if (token && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      const { registrarPush } = await import('../lib/push');
      registrarPush(token).catch(() => {});
    }
  } catch { /* ignore */ }
}

function notificarNavegador(titulo: string, corpo: string) {
  try {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    const n = new Notification(titulo, { body: corpo, icon: '/icon-192.png', tag: 'lead-novo' });
    n.onclick = () => { window.focus(); n.close(); };
  } catch { /* ignore */ }
}

export const useAppStore = create<AppState>((set, get) => ({
  token: null,
  me: null,
  authLoading: false,
  meuPerfilAberto: false,
  setMeuPerfilAberto: v => set({ meuPerfilAberto: v }),
  senhaCriada: () => set(s => ({ me: s.me ? { ...s.me, senhaProvisoria: false } : s.me })),
  authError: null,

  theme: 'light',
  sidebarOpen: true,
  menuOpen: false,
  mobileNavOpen: false,
  tags: [],
  kbTag: null,
  horarioAtendimento: HORARIO_ATENDIMENTO_PADRAO,
  modoWhatsapp: 'corretor',
  integracoesFacebook: [],
  siteWebhook: { url: null, token: null },
  site: null,
  sessoesWhatsapp: [],
  alertasWhatsapp: [],
  fetchAlertasWhatsapp: async () => {
    const token = get().token;
    if (!token) return;
    try { set({ alertasWhatsapp: await apiFetch<AppState['alertasWhatsapp']>('/api/whatsapp/alerta', token) }); } catch { /* mantém o último */ }
  },
  numerosCentrais: [],
  naoOficialDisponivel: false,

  colunasRemotas: [],
  perfisRemotos: [],
  kanbanLoading: false,

  leads: [],
  leadsCorretorIds: {},
  roletaLog: [],
  roletas: [],
  rebatidasStatus: null,
  limiteRebatidasDia: 0,
  leadId: null,
  leadTab: 'detalhes',
  chats: {},
  conversas: [],
  draft: '',
  typing: false,

  // Ninguém entra "No Plantão" sozinho — igual ao CRM original, cada um liga manualmente ao começar a trabalhar.
  fila: [],
  fluxos: [],
  execucoesFollowup: [],

  kbCorretor: 'Todos os corretores',
  bolsaoTab: 'rebatidas',

  convId: null, convDraft: '', convQuery: '', convCorretor: 'Todos os corretores', convTyping: false,
  respondendo: null,
  setRespondendo: v => set({ respondendo: v }),

  discardOpen: false, discardWarn: null,
  moverPendente: null, vendaLeadId: null, descarteLeadId: null, aprovacoes: [], alertasModal: [], compromissos: [],

  conn: { 'Camila Rocha': true, 'Diego Antunes': true, 'Fernanda Lopes': false, 'Marcelo Braga': false, 'Priscila Nunes': true, 'Rafael Teixeira': false },
  qrFor: null, importOpen: false, newLeadOpen: false, templates: [], imoveis: [], linksUteis: [], treinamentos: [],

  alert: null, alertCount: 45, alertMenu: false, faqOpen: 'kanban', confirm: null, toasts: [], notificacoes: [], notifOpen: false, day: 17, leadsPendentes: [],
  notificarCorretorWhatsapp: false,
  tarefas: [], eventosLead: {},

  login: async (email, senha) => {
    set({ authLoading: true, authError: null });
    try {
      const data = await apiFetch<{ token: string; perfil: AuthUser }>('/api/auth/login', null, {
        method: 'POST',
        body: JSON.stringify({ email, senha }),
      });
      localStorage.setItem('nova_token', data.token);
      set({ token: data.token, me: data.perfil, authLoading: false });
      get().connectRealtime();
      get().fetchKanbanData();
      get().fetchTemplates();
      get().fetchImoveis();
      get().fetchLinksUteis();
      get().fetchTreinamentos();
      get().fetchNotificacoes();
      get().fetchConversas();
      get().fetchTarefas();
      get().fetchFollowup();
      get().fetchRoletas();
      get().fetchIntegracoes();
      return true;
    } catch (e) {
      set({ authError: (e as ApiError).message || 'Não foi possível entrar', authLoading: false });
      return false;
    }
  },
  logout: () => {
    localStorage.removeItem('nova_token');
    disconnectSocket();
    set({ token: null, me: null, leads: [], leadsCorretorIds: {}, colunasRemotas: [], perfisRemotos: [], tags: [], kbTag: null, horarioAtendimento: HORARIO_ATENDIMENTO_PADRAO, modoWhatsapp: 'corretor', notificarCorretorWhatsapp: false, integracoesFacebook: [], siteWebhook: { url: null, token: null }, sessoesWhatsapp: [], alertasWhatsapp: [], naoOficialDisponivel: false, templates: [], imoveis: [], linksUteis: [], treinamentos: [], notificacoes: [], conversas: [], tarefas: [], eventosLead: {}, fluxos: [], execucoesFollowup: [], site: null, roletas: [], rebatidasStatus: null, leadsPendentes: [] });
  },
  hydrateAuth: () => {
    const token = localStorage.getItem('nova_token');
    if (!token) return;
    set({ token, authLoading: true });
    apiFetch<Omit<AuthUser, 'emPlantao'> & { emPlantao: boolean }>('/api/auth/me', token)
      .then(perfil => {
        const novo = (perfil as { token?: string }).token;
        if (novo) { localStorage.setItem('nova_token', novo); ultimaRenovacao = Date.now(); }
        set({ me: perfil as AuthUser, authLoading: false, ...(novo ? { token: novo } : {}) });
        get().connectRealtime();
        get().fetchKanbanData();
        get().fetchTemplates();
        get().fetchImoveis();
        get().fetchLinksUteis();
        get().fetchTreinamentos();
      get().fetchNotificacoes();
      get().fetchConversas();
      get().fetchTarefas();
      get().fetchFollowup();
      get().fetchRoletas();
      get().fetchHorario();
      get().fetchIntegracoes();
      if ((perfil as AuthUser).role === 'corretor') pedirPermissaoNotificacao();
      })
      .catch((e: ApiError) => {
        // sem internet / servidor reiniciando (deploy): mantém a sessão e tenta de novo daqui a pouco
        if (!e?.status || e.status >= 500) { set({ authLoading: false }); setTimeout(() => { if (!get().me) get().hydrateAuth(); }, 5000); return; }
        localStorage.removeItem('nova_token');
        const suspenso = /ACESSO_SUSPENSO|suspenso/i.test(e?.message || '');
        set({
          token: null, me: null, authLoading: false,
          authError: suspenso ? 'Acesso suspenso. Fale com o suporte da Hinode Imóveis.' : null,
        });
      });
  },
  connectRealtime: () => {
    const token = get().token;
    if (!token) return;
    const socket = connectSocket(token);
    const upsert = (raw: RemoteLead) => {
      const { colunasRemotas, perfisRemotos, me, leadsCorretorIds } = get();
      if (!colunasRemotas.length) return; // ainda carregando colunas/perfis — o fetch inicial já vai trazer esse lead

      // "caiu um lead pra mim agora" — antes não era meu (ou não existia), agora é.
      const eraMeuAntes = leadsCorretorIds[raw.id] === me?.id;
      const agoraEhMeu = !!me && raw.corretorId === me.id;
      if (agoraEhMeu && !eraMeuAntes && me.role === 'corretor' && !get().leadsPendentes.some(p => p.id === raw.id)) {
        toqueLeadNovo();
        notificarNavegador('Novo lead pra você', raw.nome + (raw.canal ? ' · ' + raw.canal : ''));
        // Modo direto por WhatsApp: o aviso já foi pro celular pessoal do corretor, a
        // atribuição é definitiva — não empilha no popup de Aceitar/Recusar (sem timeout
        // que devolveria o lead pra roleta e duplicaria o aviso pro próximo corretor).
        if (!get().notificarCorretorWhatsapp) {
          set(s => ({ leadsPendentes: [...s.leadsPendentes, { id: raw.id, nome: raw.nome, canal: raw.canal || 'WhatsApp' }] }));
          if (get().alert !== 'lead') get().fireAlert('lead');
        }
      }

      // O broadcast do socket chega pra imobiliária inteira, não só pra quem é dono do lead.
      // Corretor só pode ter EM MEMÓRIA os próprios leads (e os sem dono — Bolsão/rebatidas,
      // fila compartilhada de propósito). Um lead de OUTRO corretor específico nunca entra em
      // s.leads, senão o nome/telefone/valor dele fica exposto no estado local de outro
      // corretor mesmo que a tela filtre a exibição.
      const naoEhMeu = me?.role === 'corretor' && raw.corretorId !== null && raw.corretorId !== me.id;
      // dono/gerente: pedido de aprovação novo (ou decidido em outra aba) atualiza a fila de Aprovações
      if (me && me.role !== 'corretor' && (raw.descartePendenteAprovacao || raw.vendaPendenteAprovacao || get().aprovacoes.some(a => a.id === raw.id))) {
        void get().fetchAprovacoes();
      }

      set(s => {
        if (naoEhMeu) {
          const semEsse = s.leads.some(l => l.id === raw.id) ? s.leads.filter(l => l.id !== raw.id) : s.leads;
          return { leads: semEsse, leadsCorretorIds: { ...s.leadsCorretorIds, [raw.id]: raw.corretorId } };
        }
        const anterior = s.leads.find(l => l.id === raw.id);
        // o payload do socket não traz etiquetas — preserva as que já estão em memória
        const mapped = { ...mapRemoteLead(raw, colunasRemotas, perfisRemotos), tags: raw.tagIds ?? anterior?.tags ?? [] };
        return {
          leads: anterior ? s.leads.map(l => (l.id === mapped.id ? mapped : l)) : [...s.leads, mapped],
          leadsCorretorIds: { ...s.leadsCorretorIds, [raw.id]: raw.corretorId },
        };
      });
    };
    socket.off('lead:created').on('lead:created', upsert);
    socket.off('lead:updated').on('lead:updated', upsert);
    socket.off('compromissos:mudou').on('compromissos:mudou', () => { void get().fetchCompromissos(); });
    socket.off('notificacao:nova').on('notificacao:nova', (n: RemoteNotificacao) => {
      set(s => ({
        notificacoes: [n, ...s.notificacoes.filter(x => x.id !== n.id)].slice(0, 50),
        alertasModal: TIPOS_MODAL.includes(n.tipo) && !s.alertasModal.some(a => a.id === n.id) ? [...s.alertasModal, n] : s.alertasModal,
      }));
      if (TIPOS_MODAL.includes(n.tipo)) toqueLeadNovo();
      notificarNavegador(n.titulo, n.texto ?? '');
    });
    socket.off('lead:tags').on('lead:tags', (msg: { leadId: string; tagIds: string[] }) => {
      set(s => ({ leads: s.leads.map(l => (l.id === msg.leadId ? { ...l, tags: msg.tagIds } : l)) }));
    });
    socket.off('tag:changed').on('tag:changed', () => { get().fetchTags(); });
    socket.off('colunas:mudou').on('colunas:mudou', () => { get().fetchColunas(); });
    socket.off('fila:atualizada').on('fila:atualizada', (msg: { corretorId: string; emPlantao: boolean }) => {
      set(s => ({ fila: s.fila.map(f => (f.corretorId === msg.corretorId ? { ...f, ativo: msg.emPlantao } : f)) }));
    });
    socket.off('fila:embaralhada').on('fila:embaralhada', () => {
      apiFetch<RemoteFilaRow[]>('/api/filas', token)
        .then(rows => set({ fila: rows.map(f => ({ corretorId: f.corretorId, nome: f.nome, ativo: f.emPlantao })) }))
        .catch(() => {});
    });
    socket.off('perfil:criado').on('perfil:criado', (row: RemotePerfil) => {
      set(s => (s.perfisRemotos.some(p => p.id === row.id) ? s : { perfisRemotos: alfa([...s.perfisRemotos, row]) }));
    });
    socket.off('perfil:atualizado').on('perfil:atualizado', (row: RemotePerfil) => {
      set(s => ({
        perfisRemotos: alfa(s.perfisRemotos.map(p => (p.id === row.id ? { ...p, ...row } : p))),
        // o dono mudou o MEU cargo (corretor ⇄ gerente): a tela já se ajusta sem precisar sair e entrar
        ...(s.me && s.me.id === row.id && s.me.role !== row.role ? { me: { ...s.me, role: row.role as AuthUser['role'] } } : {}),
      }));
    });
    socket.off('perfil:removido').on('perfil:removido', (msg: { id: string }) => {
      set(s => ({ perfisRemotos: s.perfisRemotos.filter(p => p.id !== msg.id), fila: s.fila.filter(f => f.corretorId !== msg.id) }));
    });
    socket.off('mensagem:created').on('mensagem:created', (row: RemoteMensagem) => {
      const { me, colunasRemotas, leads } = get();
      if (!colunasRemotas.length) return; // ainda carregando — o fetch inicial de conversas já traz o que é meu
      // Mesmo raciocínio do upsert de lead: mensagem de um lead que não é meu não entra em
      // memória (nem no resumo da lista de Conversas, nem no chat), mesmo que o evento chegue
      // pra imobiliária inteira.
      if (me?.role === 'corretor' && !leads.some(l => l.id === row.leadId)) return;
      set(s => {
        const abertaAgora = s.leadId === row.leadId;
        const anterior = s.conversas.find(c => c.leadId === row.leadId);
        const naoLidas = row.direcao === 'in' && !abertaAgora ? (anterior?.naoLidas ?? 0) + 1 : (abertaAgora ? 0 : anterior?.naoLidas ?? 0);
        const resumo: RemoteConversa = { leadId: row.leadId, texto: row.texto, anexoTipo: row.anexoTipo, direcao: row.direcao, enviadoEm: row.enviadoEm, naoLidas };
        const semEsse = s.conversas.filter(c => c.leadId !== row.leadId);
        const conversas = [resumo, ...semEsse];

        const lista = s.chats[row.leadId];
        if (!lista) return { conversas }; // conversa não está aberta agora — não precisa manter em memória
        if (lista.some(m => m.id === row.id)) return { conversas };
        return { conversas, chats: { ...s.chats, [row.leadId]: [...lista, mapRemoteMensagem(row)] } };
      });
    });
    socket.off('conversa:lida').on('conversa:lida', (msg: { leadId: string }) => {
      set(s => ({ conversas: s.conversas.map(c => (c.leadId === msg.leadId ? { ...c, naoLidas: 0 } : c)) }));
    });
    socket.off('horario:mudou').on('horario:mudou', (dias: DiaAtendimento[]) => {
      if (Array.isArray(dias) && dias.length === 7) set({ horarioAtendimento: dias });
    });
    socket.off('mensagem:ack').on('mensagem:ack', (msg: { id: string; ackStatus: number }) => {
      set(s => {
        const next: typeof s.chats = {};
        let mudou = false;
        for (const [lid, lista] of Object.entries(s.chats)) {
          next[lid] = lista.map(m => {
            if (m.id !== msg.id) return m;
            mudou = true;
            return { ...m, ack: msg.ackStatus };
          });
        }
        return mudou ? { chats: next } : {};
      });
    });
    socket.off('mensagem:reacao').on('mensagem:reacao', (msg: { id: string; leadId: string; reacoes: { emoji: string; de: 'lead' | 'equipe' }[] }) => {
      set(s => {
        const lista = s.chats[msg.leadId];
        if (!lista?.some(m => m.id === msg.id)) return {};
        return { chats: { ...s.chats, [msg.leadId]: lista.map(m => (m.id === msg.id ? { ...m, reacoes: msg.reacoes } : m)) } };
      });
    });
    socket.off('lead:removido').on('lead:removido', (msg: { id: string }) => {
      set(s => {
        const chats = { ...s.chats }; delete chats[msg.id];
        return {
          leads: s.leads.filter(l => l.id !== msg.id),
          conversas: s.conversas.filter(c => c.leadId !== msg.id),
          chats,
          leadId: s.leadId === msg.id ? null : s.leadId,
        };
      });
    });
    socket.off('tarefa:mudou').on('tarefa:mudou', () => { get().fetchTarefas(); });
    socket.off('followup:mudou').on('followup:mudou', () => { get().fetchFollowup(); });
    socket.off('sessao:mudou').on('sessao:mudou', () => { get().fetchAlertasWhatsapp(); });
    socket.off('roletas:mudou').on('roletas:mudou', () => { get().fetchRoletas(); });
    socket.off('config:rebatidas').on('config:rebatidas', (m: { limiteRebatidasDia: number }) => { set({ limiteRebatidasDia: m.limiteRebatidasDia }); get().fetchRebatidasStatus(); });
    socket.off('tarefa:venceu').on('tarefa:venceu', (msg: { id: string; titulo: string; corretorId: string | null }) => {
      get().fetchTarefas();
      const me = get().me;
      if (me && (me.role !== 'corretor' || msg.corretorId === me.id)) {
        get().toast('Tarefa venceu: ' + msg.titulo);
        toqueLeadNovo();
        notificarNavegador('Tarefa venceu', msg.titulo);
      }
    });
    socket.off('conversa:limpa').on('conversa:limpa', (msg: { leadId: string }) => {
      set(s => {
        const chats = { ...s.chats }; delete chats[msg.leadId];
        return { chats, conversas: s.conversas.filter(c => c.leadId !== msg.leadId) };
      });
    });
  },
  fetchKanbanData: async () => {
    const token = get().token;
    if (!token) return;
    set({ kanbanLoading: true });
    try {
      const [colunas, perfis, leadsRaw, filaRaw, tagsRaw] = await Promise.all([
        apiFetch<RemoteColuna[]>('/api/colunas', token),
        apiFetch<RemotePerfil[]>('/api/perfis', token),
        // 1ª etapa: só os leads em atendimento — a tela aparece rápido
        apiFetch<RemoteLead[]>('/api/leads?parte=principal', token),
        apiFetch<RemoteFilaRow[]>('/api/filas', token),
        apiFetch<RemoteTag[]>('/api/tags', token),
      ]);
      const leads = leadsRaw.map(r => mapRemoteLead(r, colunas, perfis));
      const leadsCorretorIds = Object.fromEntries(leadsRaw.map(r => [r.id, r.corretorId]));
      const fila = filaRaw.map(f => ({ corretorId: f.corretorId, nome: f.nome, ativo: f.emPlantao }));
      set({ colunasRemotas: colunas, perfisRemotos: alfa(perfis), leads, leadsCorretorIds, fila, tags: tagsRaw, kanbanLoading: false });
      if (get().me?.role !== 'corretor') void get().fetchAprovacoes();
      // 2ª etapa, em segundo plano: o arquivo (sem dono / descartados — milhares) completa Bolsão e REBATIDA
      if (get().me?.role !== 'corretor') {
        apiFetch<RemoteLead[]>('/api/leads?parte=arquivo', token).then(resto => {
          const { colunasRemotas, perfisRemotos } = get();
          const extra = resto.map(r => mapRemoteLead(r, colunasRemotas, perfisRemotos));
          set(s => {
            const ja = new Set(s.leads.map(l => l.id));
            return {
              leads: [...s.leads, ...extra.filter(l => !ja.has(l.id))],
              leadsCorretorIds: { ...s.leadsCorretorIds, ...Object.fromEntries(resto.map(r => [r.id, r.corretorId])) },
            };
          });
        }).catch(() => {});
      }
    } catch (e) {
      get().toast('Não foi possível carregar os leads do servidor');
      set({ kanbanLoading: false });
    }
  },

  setKbTag: tagId => set(s => ({ kbTag: s.kbTag === tagId ? null : tagId })),
  fetchTags: async () => {
    const token = get().token;
    if (!token) return;
    try { set({ tags: await apiFetch<RemoteTag[]>('/api/tags', token) }); } catch { /* ignore */ }
  },
  createTag: async (nome, cor) => {
    const token = get().token;
    if (!token) return null;
    try {
      const row = await apiFetch<RemoteTag>('/api/tags', token, { method: 'POST', body: JSON.stringify({ nome, ...(cor ? { cor } : {}) }) });
      set(s => ({ tags: [...s.tags, row] }));
      return row;
    } catch (e) {
      get().toast((e as ApiError).message || 'Não foi possível criar a etiqueta');
      return null;
    }
  },
  renameTag: async (id, patch) => {
    const token = get().token;
    if (!token) return;
    try {
      const row = await apiFetch<RemoteTag>('/api/tags/' + id, token, { method: 'PATCH', body: JSON.stringify(patch) });
      set(s => ({ tags: s.tags.map(t => (t.id === id ? row : t)) }));
    } catch (e) { get().toast((e as ApiError).message || 'Não foi possível editar a etiqueta'); }
  },
  deleteTag: async id => {
    const token = get().token;
    if (!token) return;
    try {
      await apiFetch('/api/tags/' + id, token, { method: 'DELETE' });
      set(s => ({
        tags: s.tags.filter(t => t.id !== id),
        kbTag: s.kbTag === id ? null : s.kbTag,
        leads: s.leads.map(l => (l.tags.includes(id) ? { ...l, tags: l.tags.filter(x => x !== id) } : l)),
      }));
    } catch (e) { get().toast((e as ApiError).message || 'Não foi possível excluir a etiqueta'); }
  },
  toggleLeadTag: async (leadId, tagId) => {
    const token = get().token;
    if (!token) return;
    const lead = get().leads.find(l => l.id === leadId);
    if (!lead) return;
    const tinha = lead.tags.includes(tagId);
    // otimista
    set(s => ({ leads: s.leads.map(l => (l.id === leadId ? { ...l, tags: tinha ? l.tags.filter(x => x !== tagId) : [...l.tags, tagId] } : l)) }));
    try {
      const url = '/api/tags/' + tagId + '/lead/' + leadId;
      const { tagIds } = await apiFetch<{ tagIds: string[] }>(url, token, { method: tinha ? 'DELETE' : 'POST' });
      set(s => ({ leads: s.leads.map(l => (l.id === leadId ? { ...l, tags: tagIds } : l)) }));
    } catch (e) {
      // reverte
      set(s => ({ leads: s.leads.map(l => (l.id === leadId ? { ...l, tags: lead.tags } : l)) }));
      get().toast((e as ApiError).message || 'Não foi possível atualizar a etiqueta');
    }
  },

  toggleTheme: () => set(s => ({ theme: s.theme === 'dark' ? 'light' : 'dark' })),
  toggleSidebar: () => set(s => ({ sidebarOpen: !s.sidebarOpen })),
  toggleMenu: () => set(s => ({ menuOpen: !s.menuOpen })),
  setMobileNav: (open: boolean) => set({ mobileNavOpen: open }),

  toast: msg => {
    const id = Date.now() + Math.random();
    set(s => ({ toasts: [...s.toasts, { id, msg }] }));
    setTimeout(() => set(s => ({ toasts: s.toasts.filter(t => t.id !== id) })), 3200);
  },
  ask: (titulo, texto, ok, fn) => set({ confirm: { titulo, texto, ok, fn } }),
  closeConfirm: () => set({ confirm: null }),
  confirmOk: () => { const c = get().confirm; set({ confirm: null }); c?.fn(); },

  // move(leadId, colunaId) — colunaId é o id REAL da coluna do banco.
  move: (id, colunaId) => {
    const { leads, colunasRemotas, token } = get();
    const l = leads.find(x => x.id === id);
    const destino = colunasRemotas.find(c => c.id === colunaId);
    if (!l || !destino || l.colunaId === colunaId) return;
    const antes = { colunaId: l.colunaId, col: l.col };
    const semantico = destino.slug ?? destino.id;
    set(s => ({ leads: s.leads.map(x => (x.id === id ? { ...x, colunaId, col: semantico, dias: 0 } : x)) }));
    get().toast(l.nome + ' → ' + destino.titulo);
    if (!token) return;
    apiFetch('/api/leads/' + id + '/mover', token, { method: 'PATCH', body: JSON.stringify({ colunaId }) })
      .catch((e: ApiError) => {
        set(s => ({ leads: s.leads.map(x => (x.id === id ? { ...x, ...antes } : x)) }));
        // regras da v1: a coluna pede uma data, ou VENDA só pelo registro de venda
        if (e.motivo === 'proximo_contato' || e.motivo === 'agendamento' || e.motivo === 'aprovado') {
          set({ moverPendente: { leadId: id, colunaId, motivo: e.motivo, titulo: destino.titulo } });
          return;
        }
        if (e.motivo === 'registrar_venda') { set({ vendaLeadId: id }); get().toast(e.message); return; }
        get().toast(e.status === 409 ? e.message : 'Não deu pra salvar (' + (e.message || 'erro') + ') — ' + l.nome + ' voltou pra coluna anterior');
      });
  },
  fetchCompromissos: async () => {
    const token = get().token;
    if (!token) return;
    try { set({ compromissos: await apiFetch<Compromisso[]>('/api/compromissos', token) }); } catch { /* */ }
  },
  salvarCompromisso: async (dados, id) => {
    const token = get().token;
    if (!token) return false;
    try {
      await apiFetch('/api/compromissos' + (id ? '/' + id : ''), token, { method: id ? 'PATCH' : 'POST', body: JSON.stringify(dados) });
      await get().fetchCompromissos();
      get().toast(id ? 'Compromisso atualizado' : 'Compromisso criado — todo mundo vê e recebe aviso 1h antes');
      return true;
    } catch (e) { get().toast((e as ApiError).message || 'Não foi possível salvar'); return false; }
  },
  cancelarCompromisso: async id => {
    const token = get().token;
    if (!token) return;
    try { await apiFetch('/api/compromissos/' + id, token, { method: 'DELETE' }); await get().fetchCompromissos(); get().toast('Compromisso cancelado'); }
    catch (e) { get().toast((e as ApiError).message || 'Não foi possível cancelar'); }
  },
  alternarPlantao: async corretorId => {
    const token = get().token;
    if (!token) return;
    try {
      const atual = get().fila.find(f => f.corretorId === corretorId);
      const r = await apiFetch<{ corretorId: string; emPlantao: boolean; aviso?: string | null }>('/api/filas/disponibilidade', token, { method: 'PATCH', body: JSON.stringify(atual ? { corretorId, ligar: !atual.ativo } : { corretorId }) });
      const nome = get().perfisRemotos.find(p => p.id === corretorId)?.nome ?? 'Corretor';
      set(s => ({ fila: s.fila.map(f => (f.corretorId === corretorId ? { ...f, ativo: r.emPlantao } : f)) }));
      get().toast(r.aviso || nome + (r.emPlantao ? ' está online na roleta' : ' saiu da roleta'));
      await get().fetchRoletas();
    } catch (e) { get().toast((e as ApiError).message || 'Não foi possível mudar o status na roleta'); }
  },
  toggleAlmoco: async corretorId => {
    const token = get().token;
    if (!token) return;
    try {
      const r = await apiFetch<{ emAlmoco: boolean }>('/api/filas/almoco', token, { method: 'PATCH', body: JSON.stringify({ corretorId }) });
      get().toast(r.emAlmoco ? 'Em almoço — não recebe lead até voltar' : 'Voltou do almoço');
      await get().fetchRoletas();
    } catch (e) { get().toast((e as ApiError).message || 'Não foi possível mudar o almoço'); }
  },
  fecharAlertaModal: id => {
    set(s => ({ alertasModal: s.alertasModal.filter(a => a.id !== id) }));
    get().marcarNotifLida(id);
  },
  creditoVisto: async leadId => {
    const token = get().token;
    if (!token) return;
    try {
      await apiFetch('/api/leads/' + leadId + '/credito/visto', token, { method: 'POST' });
      get().toast('Visto registrado — documentação auditada');
    } catch (e) { get().toast((e as ApiError).message || 'Não foi possível dar o visto'); }
  },
  creditoPendencia: async (leadId, observacao) => {
    const token = get().token;
    if (!token) return false;
    try {
      await apiFetch('/api/leads/' + leadId + '/credito/pendencia', token, { method: 'POST', body: JSON.stringify({ observacao }) });
      get().toast('Devolvido ao corretor como Pendente');
      return true;
    } catch (e) { get().toast((e as ApiError).message || 'Não foi possível devolver'); return false; }
  },
  setMoverPendente: v => set({ moverPendente: v }),
  setVendaLeadId: id => set({ vendaLeadId: id }),
  setDescarteLeadId: id => set({ descarteLeadId: id }),
  moverComData: async (leadId, colunaId, extra) => {
    const token = get().token;
    if (!token) return false;
    try {
      await apiFetch('/api/leads/' + leadId + '/mover', token, { method: 'PATCH', body: JSON.stringify({ colunaId, ...extra }) });
      set({ moverPendente: null });
      const destino = get().colunasRemotas.find(c => c.id === colunaId);
      get().toast('Movido para ' + (destino?.titulo ?? 'a nova coluna'));
      return true;
    } catch (e) {
      get().toast((e as ApiError).message || 'Não foi possível mover');
      return false;
    }
  },
  patchLead: async (leadId, patch) => {
    const token = get().token;
    if (!token) return false;
    try {
      await apiFetch('/api/leads/' + leadId, token, { method: 'PATCH', body: JSON.stringify(patch) });
      return true; // o socket (lead:updated) atualiza a tela
    } catch (e) {
      get().toast((e as ApiError).message || 'Não foi possível salvar');
      return false;
    }
  },
  registrarCadencia: async (leadId, cadencia) => {
    const token = get().token;
    if (!token) return;
    try {
      const row = await apiFetch<RemoteLead>('/api/leads/' + leadId + '/cadencia', token, { method: 'POST', body: JSON.stringify({ cadencia }) });
      get().toast('Cadência atualizada — próximo contato ' + new Date(row.proximoContatoEm!).toLocaleString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }));
    } catch (e) { get().toast((e as ApiError).message || 'Não foi possível atualizar a cadência'); }
  },
  descartarLead: async (leadId, motivo, observacao) => {
    const token = get().token;
    if (!token) return false;
    try {
      const row = await apiFetch<RemoteLead>('/api/leads/' + leadId + '/descartar', token, { method: 'POST', body: JSON.stringify({ motivo, observacao: observacao || undefined }) });
      set({ descarteLeadId: null, leadId: null });
      get().toast(row.descartePendenteAprovacao ? 'Pedido de descarte enviado pra aprovação do gerente/dono' : 'Lead devolvido ao bolsão — ' + motivo);
      return true;
    } catch (e) {
      get().toast((e as ApiError).message || 'Não foi possível descartar');
      return false;
    }
  },
  registrarVenda: async (leadId, dados) => {
    const token = get().token;
    if (!token) return false;
    try {
      await apiFetch('/api/leads/' + leadId + '/venda', token, { method: 'POST', body: JSON.stringify(dados) });
      set({ vendaLeadId: null });
      get().toast('Venda enviada pra aprovação do gerente/dono');
      return true;
    } catch (e) {
      get().toast((e as ApiError).message || 'Não foi possível registrar a venda');
      return false;
    }
  },
  removerCompromisso: async leadId => {
    const token = get().token;
    if (!token) return;
    try {
      await apiFetch('/api/leads/' + leadId + '/remover-compromisso', token, { method: 'POST' });
      get().toast('Compromisso removido do card');
    } catch (e) { get().toast((e as ApiError).message || 'Não foi possível remover'); }
  },
  transferirLeads: async (leadIds, corretorId, modo) => {
    const token = get().token;
    if (!token) return false;
    try {
      // em lotes de 500 (limite da rota) — "marcar todos" na Lista pode passar disso
      const r = { total: 0 };
      for (let i = 0; i < leadIds.length; i += 500) {
        const x = await apiFetch<{ total: number }>('/api/leads/transferir', token, { method: 'POST', body: JSON.stringify({ leadIds: leadIds.slice(i, i + 500), corretorId, ...(modo ? { modo } : {}) }) });
        r.total += x.total;
      }
      const nome = get().perfisRemotos.find(p => p.id === corretorId)?.nome ?? 'corretor';
      get().toast(r.total === 1 ? 'Lead transferido para ' + nome : r.total + ' leads transferidos para ' + nome);
      return true;
    } catch (e) {
      get().toast((e as ApiError).message || 'Não foi possível transferir');
      return false;
    }
  },
  fetchAprovacoes: async () => {
    const token = get().token;
    if (!token) return;
    try { set({ aprovacoes: await apiFetch<Aprovacao[]>('/api/aprovacoes', token) }); } catch { /* sem permissão / offline */ }
  },
  decidirAprovacao: async (leadId, tipo, decisao) => {
    const token = get().token;
    if (!token) return;
    try {
      await apiFetch('/api/aprovacoes/' + leadId + '/' + tipo + '/' + decisao, token, { method: 'POST' });
      set(s => ({ aprovacoes: s.aprovacoes.filter(a => !(a.id === leadId && (tipo === 'venda' ? a.vendaPendente : a.descartePendente))) }));
      get().toast(tipo === 'venda' ? (decisao === 'aprovar' ? 'Venda aprovada' : 'Venda rejeitada — voltou pro corretor')
        : (decisao === 'aprovar' ? 'Descarte aprovado — lead foi pra LEAD DESCADASTRAR' : 'Descarte rejeitado — voltou pro corretor'));
    } catch (e) { get().toast((e as ApiError).message || 'Não foi possível concluir'); }
  },
  moverPorSlug: (id, slug) => {
    const cid = slugToColunaId(slug, get().colunasRemotas);
    if (cid) get().move(id, cid);
  },

  openLead: (id, tab = 'detalhes') => {
    const l = get().leads.find(x => x.id === id);
    set({ leadId: id, leadTab: tab, typing: false });
    if (l && !get().chats[id]) get().fetchMensagens(id);
  },
  closeLead: () => {
    // Oka 04/12: card do próprio corretor, de TAREFAS em diante, sem próximo contato marcado → não fecha.
    // Robô de follow-up rodando conta como tarefa; AGENDADO/FID com a data do compromisso também.
    const s = get();
    const l = s.leads.find(x => x.id === s.leadId);
    const meu = !!l && !!s.me && (l.corretorId ? l.corretorId === s.me.id : l.corretor === s.me.nome);
    if (l && meu && !s.discardOpen && !foraDoKanban(l) && !l.proximoContatoEm) {
      const exige = ['atend', 'credito', 'conversando', 'visitou', 'cobrar_doc', 'pendente', 'aprovado', 'reprovado', 'restricao', 'futuros'].includes(l.col)
        || (['visita', 'fid'].includes(l.col) && !l.dataVisita);
      const comRobo = s.execucoesFollowup.some(e => e.leadId === l.id && e.status === 'ativa');
      if (exige && !comRobo) { s.toast('Marque a data e o horário do próximo contato antes de fechar o card.'); return; }
    }
    set({ leadId: null, discardOpen: false, discardWarn: null });
  },
  setLeadTab: tab => set({ leadTab: tab }),
  setDraft: v => set({ draft: v }),
  fetchMensagens: leadId => {
    const token = get().token;
    if (!token) return;
    apiFetch<RemoteMensagem[]>('/api/mensagens/' + leadId, token)
      .then(rows => set(s => ({
        chats: { ...s.chats, [leadId]: rows.map(mapRemoteMensagem) },
        // abrir a conversa zera o contador de não lidas (o backend também marca no banco)
        conversas: s.conversas.map(c => (c.leadId === leadId ? { ...c, naoLidas: 0 } : c)),
      })))
      .catch(() => get().toast('Não foi possível carregar a conversa'));
  },
  fetchConversas: () => {
    const token = get().token;
    if (!token) return;
    apiFetch<RemoteConversa[]>('/api/mensagens', token)
      .then(conversas => set({ conversas }))
      .catch(() => {});
  },
  enviarMensagem: async (leadId, input) => {
    const token = get().token;
    if (!token) return;
    const tempId = 'temp-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6);
    const hora = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    // respondendo uma mensagem desta conversa? vai citada (texto, anexo, áudio ou mensagem pronta)
    const resp = get().respondendo;
    const respostaA = resp && resp.leadId === leadId && !resp.msgId.startsWith('temp-') ? resp.msgId : null;
    if (resp && resp.leadId === leadId) set({ respondendo: null });
    const otimista: ChatMsg = { id: tempId, side: 'out', texto: input.texto ?? '', hora, off: 0, anexoUrl: input.anexoUrl ?? null, anexoTipo: input.anexoTipo ?? null, anexoNome: input.anexoNome ?? null, respostaA };
    set(s => ({ chats: { ...s.chats, [leadId]: [...(s.chats[leadId] || []), otimista] } }));
    try {
      const row = await apiFetch<RemoteMensagem>('/api/mensagens/' + leadId, token, { method: 'POST', body: JSON.stringify(respostaA ? { ...input, respostaA } : input) });
      set(s => {
        const lista = s.chats[leadId] || [];
        const jaVeio = lista.some(m => m.id === row.id);
        const semTemp = lista.filter(m => m.id !== tempId);
        return { chats: { ...s.chats, [leadId]: jaVeio ? semTemp : [...semTemp, mapRemoteMensagem(row)] } };
      });
    } catch (e) {
      set(s => ({ chats: { ...s.chats, [leadId]: (s.chats[leadId] || []).filter(m => m.id !== tempId) } }));
      get().toast((e as ApiError).message || 'Não foi possível enviar a mensagem');
    }
  },
  sendMsg: () => {
    const t = get().draft.trim();
    const id = get().leadId;
    if (!t || !id) return;
    set({ draft: '' });
    get().enviarMensagem(id, { texto: t });
  },

  pickConv: id => {
    set({ convId: id, convDraft: '', convTyping: false });
    if (!get().chats[id]) get().fetchMensagens(id);
  },
  sendConv: () => {
    const t = (get().convDraft || '').trim();
    const id = get().convId;
    if (!t || !id || t === '/') return;
    set({ convDraft: '' });
    get().enviarMensagem(id, { texto: t });
  },
  setConvDraft: v => set({ convDraft: v }),
  setConvQuery: v => set({ convQuery: v }),
  setConvCorretor: v => set({ convCorretor: v, convId: null }),
  backToList: () => set({ convId: null }),

  setKbCorretor: v => { set({ kbCorretor: v }); get().toast('Kanban filtrado: ' + v); },
  toggleFila: async (index, canToggle) => {
    if (!canToggle) { get().toast('Só o gerente altera a disponibilidade de outro corretor'); return false; }
    const f = get().fila[index];
    if (!f) return false;
    // Checagem otimista local (feedback instantâneo) — o backend valida de novo e manda de verdade.
    const bloqueado = get().perfisRemotos.find(p => p.id === f.corretorId)?.bloqueado ?? false;
    if (bloqueado) { get().toast(f.nome + ' está com acesso bloqueado — não pode entrar na roleta'); return false; }
    if (!f.ativo && !isBusinessHoursOpen(get().horarioAtendimento)) {
      // pode ser horário desatualizado (o dono acabou de mudar) — revalida com o servidor antes de barrar
      await get().fetchHorario();
    }

    const token = get().token;
    if (!token) return false;
    try {
      const res = await apiFetch<{ corretorId: string; emPlantao: boolean; aviso?: string | null }>('/api/filas/disponibilidade', token, {
        method: 'PATCH',
        body: JSON.stringify({ corretorId: f.corretorId, ligar: !f.ativo }),
      });
      set(s => ({ fila: s.fila.map((x, i) => (i === index ? { ...x, ativo: res.emPlantao } : x)) }));
      get().toast(res.aviso || f.nome + (res.emPlantao ? ' entrou na roleta' : ' saiu da roleta'));
      if (res.emPlantao && f.corretorId === get().me?.id) pedirPermissaoNotificacao();
      return true;
    } catch (e) {
      get().toast((e as ApiError).message || 'Não foi possível alterar a disponibilidade');
      return false;
    }
  },

  // Liga/desliga o MEU plantão — funciona pra qualquer papel. Dono/gerente não estão na fila
  // por padrão; o backend cria a posição deles ao ligar (aí passam a receber leads da roleta).
  toggleMeuPlantao: async () => {
    const { token, me } = get();
    if (!token || !me) return;
    const naFila = get().fila.find(f => f.corretorId === me.id);
    const ativoAgora = naFila ? naFila.ativo : !!me.emPlantao;

    try {
      const res = await apiFetch<{ corretorId: string; emPlantao: boolean; aviso?: string | null }>('/api/filas/disponibilidade', token, {
        method: 'PATCH',
        body: JSON.stringify({ corretorId: me.id, ligar: !ativoAgora }),
      });
      if (res.aviso) get().toast(res.aviso);
      set(s => ({
        me: s.me ? { ...s.me, emPlantao: res.emPlantao } : s.me,
        fila: s.fila.some(f => f.corretorId === me.id)
          ? s.fila.map(f => (f.corretorId === me.id ? { ...f, ativo: res.emPlantao } : f))
          : s.fila,
      }));
      if (res.emPlantao && !get().fila.some(f => f.corretorId === me.id)) {
        // o backend acabou de criar a posição na fila — recarrega pra refletir
        apiFetch<RemoteFilaRow[]>('/api/filas', token)
          .then(rows => set({ fila: rows.map(r => ({ corretorId: r.corretorId, nome: r.nome, ativo: r.emPlantao })) }))
          .catch(() => {});
      }
      if (res.emPlantao) { pedirPermissaoNotificacao(); get().fireAlert('plantao'); }
      else get().toast('Você saiu do plantão');
    } catch (e) {
      get().toast((e as ApiError).message || 'Não foi possível alterar seu plantão');
    }
  },

  // Espelha o cron `auto-offline-fim-de-expediente` do CRM original: fora do horário, todo
  // mundo que estava "No Plantão" é desligado automaticamente (sem religamento sozinho de manhã).
  // O backend só recusa LIGAR fora do horário — desligar sempre é permitido — então aqui é seguro
  // desligar "eu mesmo" de verdade no servidor; os outros corretores são atualizados via realtime
  // quando o próprio cliente deles rodar essa mesma checagem.
  fetchHorario: async () => {
    const token = get().token;
    if (!token) return;
    try {
      const dias = await apiFetch<DiaAtendimento[]>('/api/config/horario', token);
      if (Array.isArray(dias) && dias.length === 7) set({ horarioAtendimento: dias });
    } catch { /* mantém o padrão */ }
  },
  salvarHorario: async dias => {
    const token = get().token;
    if (!token) return false;
    try {
      const salvo = await apiFetch<DiaAtendimento[]>('/api/config/horario', token, { method: 'PUT', body: JSON.stringify(dias) });
      set({ horarioAtendimento: salvo });
      get().toast('Horário de atendimento atualizado');
      return true;
    } catch (e) {
      get().toast((e as ApiError).message || 'Não foi possível salvar o horário');
      return false;
    }
  },

  fetchIntegracoes: async () => {
    const token = get().token;
    if (!token) return;
    try {
      const [{ modo }, { notificarCorretorWhatsapp }, lista] = await Promise.all([
        apiFetch<{ modo: ModoWhatsapp }>('/api/config/whatsapp', token),
        apiFetch<{ notificarCorretorWhatsapp: boolean }>('/api/config/notificar-corretor', token).catch(() => ({ notificarCorretorWhatsapp: false })),
        apiFetch<IntegracaoFacebook[]>('/api/integracoes/facebook', token).catch(() => [] as IntegracaoFacebook[]),
      ]);
      set({ modoWhatsapp: modo, notificarCorretorWhatsapp, integracoesFacebook: lista });
      get().fetchSessoesWhatsapp();
      apiFetch<{ url: string | null; token: string | null }>('/api/integracoes/site', token)
        .then(w => set({ siteWebhook: w })).catch(() => {});
    } catch { /* provável corretor sem permissão — mantém o padrão */ }
  },
  regenerarSiteWebhook: async () => {
    const token = get().token;
    if (!token) return;
    try {
      const w = await apiFetch<{ url: string; token: string }>('/api/integracoes/site/regenerar', token, { method: 'POST' });
      set({ siteWebhook: w });
      get().toast('Link novo gerado — o link antigo parou de funcionar');
    } catch (e) {
      get().toast((e as ApiError).message || 'Não foi possível gerar o link');
    }
  },
  fetchSite: async () => {
    const token = get().token;
    if (!token) return;
    try { set({ site: await apiFetch<SiteState>('/api/sites', token) }); } catch { /* corretor sem permissão */ }
  },
  salvarSite: async (config, publicado) => {
    const token = get().token;
    if (!token) return false;
    try {
      const s = await apiFetch<SiteState>('/api/sites', token, {
        method: 'PUT', body: JSON.stringify({ config, ...(publicado !== undefined ? { publicado } : {}) }),
      });
      set({ site: s });
      get().toast(publicado === true ? 'Site publicado' : publicado === false ? 'Site despublicado' : 'Site salvo');
      return true;
    } catch (e) {
      get().toast((e as ApiError).message || 'Não foi possível salvar o site');
      return false;
    }
  },
  mudarSlugSite: async slug => {
    const token = get().token;
    if (!token) return false;
    try {
      const r = await apiFetch<{ slug: string }>('/api/sites/slug', token, { method: 'POST', body: JSON.stringify({ slug }) });
      set(s => (s.site ? { site: { ...s.site, slug: r.slug } } : s));
      get().toast('Endereço do site atualizado');
      return true;
    } catch (e) {
      get().toast((e as ApiError).message || 'Não foi possível mudar o endereço');
      return false;
    }
  },
  toggleImovelNoSite: async (id, publicar) => {
    const token = get().token;
    if (!token) return;
    set(s => ({ imoveis: s.imoveis.map(im => (im.id === id ? { ...im, publicarNoSite: publicar } : im)) }));
    try {
      await apiFetch('/api/sites/imoveis/' + id, token, { method: 'PATCH', body: JSON.stringify({ publicarNoSite: publicar }) });
    } catch { get().fetchImoveis(); }
  },
  setModoWhatsapp: async modo => {
    const token = get().token;
    if (!token) return;
    const anterior = get().modoWhatsapp;
    set({ modoWhatsapp: modo });
    try {
      await apiFetch('/api/config/whatsapp', token, { method: 'PUT', body: JSON.stringify({ modo }) });
      get().toast(modo === 'central' ? 'Modo: número central da imobiliária' : 'Modo: WhatsApp de cada corretor');
    } catch (e) {
      set({ modoWhatsapp: anterior });
      get().toast((e as ApiError).message || 'Não foi possível trocar o modo');
    }
  },
  setNotificarCorretorWhatsapp: async v => {
    const token = get().token;
    if (!token) return;
    const anterior = get().notificarCorretorWhatsapp;
    set({ notificarCorretorWhatsapp: v });
    try {
      await apiFetch('/api/config/notificar-corretor', token, { method: 'PUT', body: JSON.stringify({ notificarCorretorWhatsapp: v }) });
      get().toast(v ? 'Corretor será avisado por WhatsApp, sem popup de aceitar/recusar' : 'Voltou ao aviso normal dentro do CRM');
    } catch (e) {
      set({ notificarCorretorWhatsapp: anterior });
      get().toast((e as ApiError).message || 'Não foi possível trocar essa opção');
    }
  },
  criarIntegracaoFb: async input => {
    const token = get().token;
    if (!token) return false;
    try {
      const row = await apiFetch<IntegracaoFacebook>('/api/integracoes/facebook', token, { method: 'POST', body: JSON.stringify(input) });
      set(s => ({ integracoesFacebook: [...s.integracoesFacebook, row] }));
      get().toast('Conexão do Facebook adicionada');
      return true;
    } catch (e) {
      get().toast((e as ApiError).message || 'Não foi possível salvar a conexão');
      return false;
    }
  },
  atualizarIntegracaoFb: async (id, patch) => {
    const token = get().token;
    if (!token) return;
    try {
      const row = await apiFetch<IntegracaoFacebook>('/api/integracoes/facebook/' + id, token, { method: 'PATCH', body: JSON.stringify(patch) });
      set(s => ({ integracoesFacebook: s.integracoesFacebook.map(x => (x.id === id ? row : x)) }));
    } catch (e) { get().toast((e as ApiError).message || 'Não foi possível atualizar a conexão'); }
  },
  excluirIntegracaoFb: async id => {
    const token = get().token;
    if (!token) return;
    try {
      await apiFetch('/api/integracoes/facebook/' + id, token, { method: 'DELETE' });
      set(s => ({ integracoesFacebook: s.integracoesFacebook.filter(x => x.id !== id) }));
      get().toast('Conexão removida');
    } catch (e) { get().toast((e as ApiError).message || 'Não foi possível remover a conexão'); }
  },
  listarPaginasFb: async sel => {
    const token = get().token;
    if (!token) return [];
    return apiFetch('/api/integracoes/facebook/oauth/paginas?sel=' + encodeURIComponent(sel), token);
  },
  confirmarPaginasFb: async (sel, pageIds) => {
    const token = get().token;
    if (!token) return { facebook: 'erro', msg: 'Sessão expirada' };
    const r = await apiFetch<Record<string, string>>('/api/integracoes/facebook/oauth/confirmar', token, { method: 'POST', body: JSON.stringify({ sel, pageIds }) });
    get().fetchIntegracoes();
    return r;
  },
  conectarFacebook: async () => {
    const token = get().token;
    if (!token) return;
    try {
      const { url } = await apiFetch<{ url: string }>('/api/integracoes/facebook/oauth/url', token);
      window.location.href = url;
    } catch (e) { get().toast((e as ApiError).message || 'Não foi possível abrir o login do Facebook'); }
  },
  testarIntegracaoFb: async id => {
    const token = get().token;
    if (!token) return { ok: false, msg: 'Sem sessão' };
    try {
      const r = await apiFetch<{ ok: boolean; formulario?: string; erro?: string }>('/api/integracoes/facebook/' + id + '/testar', token, { method: 'POST' });
      get().fetchIntegracoes();
      return r.ok ? { ok: true, msg: 'OK — "' + (r.formulario || '') + '"' } : { ok: false, msg: r.erro || 'Falhou' };
    } catch (e) {
      return { ok: false, msg: (e as ApiError).message || 'Falhou' };
    }
  },

  fetchSessoesWhatsapp: async () => {
    const token = get().token;
    if (!token) return;
    try {
      const r = await apiFetch<{ naoOficialDisponivel: boolean; sessoes: SessaoWhatsapp[] }>('/api/whatsapp/sessoes', token);
      set({ naoOficialDisponivel: r.naoOficialDisponivel, sessoesWhatsapp: r.sessoes });
    } catch { /* provável corretor sem permissão */ }
  },
  conectarWhatsapp: async (escopo, corretorId, extra) => {
    const token = get().token;
    if (!token) return null;
    try {
      const row = await apiFetch<SessaoWhatsapp>('/api/whatsapp/sessoes', token, {
        method: 'POST',
        body: JSON.stringify({ escopo, ...(corretorId ? { corretorId } : {}), ...(extra || {}) }),
      });
      await get().fetchSessoesWhatsapp();
      return row.id;
    } catch (e) {
      get().toast((e as ApiError).message || 'Não foi possível iniciar a conexão');
      return null;
    }
  },
  renomearSessaoWhatsapp: async (id, rotulo) => {
    const token = get().token;
    if (!token) return;
    set(s => ({ sessoesWhatsapp: s.sessoesWhatsapp.map(x => (x.id === id ? { ...x, rotulo } : x)) }));
    try { await apiFetch('/api/whatsapp/sessoes/' + id, token, { method: 'PATCH', body: JSON.stringify({ rotulo }) }); }
    catch { get().fetchSessoesWhatsapp(); }
  },
  fetchNumerosCentrais: async () => {
    const token = get().token;
    if (!token) return;
    try { set({ numerosCentrais: await apiFetch<NumeroCentral[]>('/api/whatsapp/numeros-centrais', token) }); } catch { /* sem WhatsApp ainda */ }
  },
  setIaAtendeSessao: async (id, iaAtende) => {
    const token = get().token;
    if (!token) return;
    set(s => ({ sessoesWhatsapp: s.sessoesWhatsapp.map(x => (x.id === id ? { ...x, iaAtende } : x)) }));
    try { await apiFetch('/api/whatsapp/sessoes/' + id, token, { method: 'PATCH', body: JSON.stringify({ iaAtende }) }); }
    catch (e) { get().toast((e as ApiError).message || 'Não foi possível salvar'); get().fetchSessoesWhatsapp(); }
  },
  qrWhatsapp: async id => {
    const token = get().token;
    if (!token) return { status: 'desconectada', numero: null, qr: null };
    try {
      const r = await apiFetch<{ status: string; numero: string | null; qr: string | null }>('/api/whatsapp/sessoes/' + id + '/qr', token);
      if (r.status === 'conectada') get().fetchSessoesWhatsapp();
      return r;
    } catch {
      return { status: 'desconectada', numero: null, qr: null };
    }
  },
  desconectarWhatsapp: async id => {
    const token = get().token;
    if (!token) return;
    try {
      await apiFetch('/api/whatsapp/sessoes/' + id, token, { method: 'DELETE' });
      set(s => ({ sessoesWhatsapp: s.sessoesWhatsapp.filter(x => x.id !== id) }));
      get().toast('WhatsApp desconectado');
    } catch (e) { get().toast((e as ApiError).message || 'Não foi possível desconectar'); }
  },
  enforceHorarioComercial: meNome => {
    // Quem desliga a roleta no fim do expediente é o SERVIDOR (avisa todo mundo pelo tempo real).
    // Aqui só ajusta a tela, e pela MESMA regra dele (expediente da roleta, não o horário de
    // atendimento da equipe). Antes o navegador usava o horário de atendimento e ainda mandava
    // um "alternar" pro servidor — quem o dono ligava caía na hora (pedido do dono 11-11).
    if (expedienteRoletaAberto()) return;
    // quem o dono colocou online fora do expediente continua (o servidor desliga quando vencer)
    const liberados = new Set(get().roletas.flatMap(r => r.membros.filter(m => m.liberadoForaHorario).map(m => m.corretorId)));
    const me = get().fila.find(f => f.nome === meNome);
    const algumOnline = get().fila.some(f => f.ativo && !liberados.has(f.corretorId));
    if (!algumOnline) return;
    set(s => ({ fila: s.fila.map(f => (f.ativo && !liberados.has(f.corretorId) ? { ...f, ativo: false } : f)) }));
    if (me?.ativo && !liberados.has(me.corretorId)) get().toast('Você saiu da roleta automaticamente — fim do expediente');
  },

  setBolsaoTab: t => set({ bolsaoTab: t }),
  bolsaoAssume: async id => {
    const token = get().token;
    const me = get().me;
    if (!token || !me) return;
    try {
      // corretor assume pra si; dono/gerente devolve pro funil pra roleta pegar
      if (me.role === 'corretor') {
        await apiFetch('/api/leads/' + id, token, { method: 'PATCH', body: JSON.stringify({ corretorId: me.id }) });
        get().setColByTitle(id, 'Em Atendimento');
        get().toast('Lead assumido');
      } else {
        get().moverPorSlug(id, 'novo');
        get().toast('Lead devolvido ao funil');
      }
    } catch (e) { get().toast((e as ApiError).message || 'Não foi possível assumir'); }
  },
  bolsaoDiscard: (id, nome) => get().ask(
    'Descadastrar ' + nome + '?',
    'O lead sai do bolsão e vai para a base de descadastrados. Esta ação não pode ser desfeita.',
    'Descadastrar',
    async () => {
      const token = get().token;
      const cid = slugToColunaId('rebatida', get().colunasRemotas);
      set(s => ({ leads: s.leads.map(x => (x.id === id ? { ...x, motivo: 'Descadastrar', col: 'rebatida', corretor: '', ...(cid ? { colunaId: cid } : {}) } : x)) }));
      if (token) await apiFetch('/api/leads/' + id, token, { method: 'PATCH', body: JSON.stringify({ motivoDescarte: 'Descadastrar' }) }).catch(() => {});
      get().toast(nome + ' descadastrado');
    },
  ),
  shuffle: () => {
    const token = get().token;
    if (!token) return;
    apiFetch('/api/filas/embaralhar', token, { method: 'POST' })
      .then(() => apiFetch<RemoteFilaRow[]>('/api/filas', token))
      .then(rows => set({ fila: rows.map(f => ({ corretorId: f.corretorId, nome: f.nome, ativo: f.emPlantao })) }))
      .then(() => { get().fetchRoletas(); get().toast('Ordem das roletas embaralhada'); })
      .catch(() => get().toast('Não foi possível embaralhar a roleta'));
  },
  distribuirPendentes: async () => {
    const token = get().token;
    if (!token) return;
    try {
      const r = await apiFetch<{ distribuidos: number }>('/api/filas/distribuir', token, { method: 'POST' });
      get().toast(r.distribuidos ? r.distribuidos + ' lead(s) distribuído(s) na roleta' : 'Nenhum lead pendente para distribuir');
      get().fetchRoletaLog();
    } catch (e) {
      get().toast((e as ApiError).message || 'Não foi possível distribuir');
    }
  },
  fetchRoletaLog: async () => {
    const token = get().token;
    if (!token) return;
    try { set({ roletaLog: await apiFetch('/api/filas/log', token) }); } catch { /* ignore */ }
  },
  fetchRoletas: async () => {
    const token = get().token;
    if (!token) return;
    try { set({ roletas: await apiFetch<RemoteRoleta[]>('/api/roletas', token) }); } catch { /* corretor sem permissão vê via /filas */ }
  },
  criarRoleta: async nome => {
    const token = get().token;
    if (!token) return;
    const limpo = (nome || '').trim();
    if (!limpo) { get().toast('Dê um nome pra roleta (ex: Equipe Locação)'); return; }
    try {
      const nova = await apiFetch<RemoteRoleta>('/api/roletas', token, { method: 'POST', body: JSON.stringify({ nome: limpo }) });
      set(s => ({ roletas: [...s.roletas.filter(r => r.id !== nova.id), nova] }));
      get().fetchRoletas();
      get().toast('Roleta "' + limpo + '" criada');
    } catch (e) { get().toast((e as ApiError).message || 'Não foi possível criar a roleta'); }
  },
  atualizarRoleta: async (id, patch) => {
    const token = get().token;
    if (!token) return;
    set(s => ({ roletas: s.roletas.map(r => (r.id === id ? { ...r, ...patch } : r)) }));
    try {
      await apiFetch('/api/roletas/' + id, token, { method: 'PATCH', body: JSON.stringify(patch) });
      get().fetchRoletas();
    } catch (e) { get().toast((e as ApiError).message || 'Não foi possível salvar'); get().fetchRoletas(); }
  },
  excluirRoleta: async id => {
    const token = get().token;
    if (!token) return;
    try {
      await apiFetch('/api/roletas/' + id, token, { method: 'DELETE' });
      get().fetchRoletas();
      get().toast('Roleta excluída');
    } catch (e) { get().toast((e as ApiError).message || 'Não foi possível excluir'); }
  },
  setMembrosRoleta: async (id, corretorIds) => {
    const token = get().token;
    if (!token) return;
    set(s => ({ roletas: s.roletas.map(r => (r.id === id ? { ...r, membros: corretorIds.map((cid, i) => r.membros.find(m => m.corretorId === cid) ?? { corretorId: cid, nome: get().perfisRemotos.find(p => p.id === cid)?.nome ?? '', posicao: i, emPlantao: false, bloqueado: false }) } : r)) }));
    try {
      await apiFetch('/api/roletas/' + id + '/membros', token, { method: 'PUT', body: JSON.stringify({ corretorIds }) });
      get().fetchRoletas();
    } catch (e) { get().toast((e as ApiError).message || 'Não foi possível salvar'); get().fetchRoletas(); }
  },
  fetchRebatidasStatus: async () => {
    const token = get().token;
    if (!token) return;
    try { set({ rebatidasStatus: await apiFetch('/api/leads/rebatidas/status', token) }); } catch { /* ignora */ }
  },
  puxarRebatida: async cidade => {
    const token = get().token;
    if (!token) return;
    try {
      const r = await apiFetch<{ leads: RemoteLead[]; total: number; status: RebatidasStatus }>('/api/leads/rebatidas/puxar', token, { method: 'POST', body: JSON.stringify(cidade ? { cidade } : {}) });
      set({ rebatidasStatus: r.status });
      const novos = r.leads.map(x => mapRemoteLead(x, get().colunasRemotas, get().perfisRemotos));
      set(s => ({ leads: [...s.leads.filter(l => !novos.some(n => n.id === l.id)), ...novos] }));
      get().toast(r.total === 1 ? r.leads[0].nome + ' veio pra sua carteira (REBATIDA)' : r.total + ' rebatidas vieram pra sua carteira (coluna REBATIDA)');
    } catch (e) {
      get().toast((e as ApiError).message || 'Não foi possível puxar');
      get().fetchRebatidasStatus();
    }
  },
  reativarLead: async id => {
    const token = get().token;
    if (!token) return;
    try {
      await apiFetch('/api/leads/' + id + '/reativar', token, { method: 'POST' });
      get().toast('Lead reativado — voltou pro bolsão');
    } catch (e) { get().toast((e as ApiError).message || 'Não foi possível reativar'); }
  },
  cidadesBolsao: [],
  fetchCidadesBolsao: async () => {
    const token = get().token;
    if (!token) return;
    try { set({ cidadesBolsao: await apiFetch<string[]>('/api/leads/rebatidas/cidades', token) }); } catch { /* */ }
  },
  fetchLimiteRebatidas: async () => {
    const token = get().token;
    if (!token) return;
    try { const r = await apiFetch<{ limiteRebatidasDia: number }>('/api/config/rebatidas', token); set({ limiteRebatidasDia: r.limiteRebatidasDia }); } catch { /* ignora */ }
  },
  salvarLimiteRebatidas: async valor => {
    const token = get().token;
    if (!token) return;
    set({ limiteRebatidasDia: valor });
    try {
      await apiFetch('/api/config/rebatidas', token, { method: 'PUT', body: JSON.stringify({ limiteRebatidasDia: valor }) });
      get().toast('Limite de rebatidas: ' + (valor === 0 ? 'ilimitado' : valor + ' por dia'));
      get().fetchRebatidasStatus();
    } catch (e) { get().toast((e as ApiError).message || 'Não foi possível salvar'); }
  },

  fetchFollowup: async () => {
    const token = get().token;
    if (!token) return;
    try {
      const [fluxos, execucoesFollowup, cfg] = await Promise.all([
        apiFetch<RemoteFluxo[]>('/api/followup/fluxos', token),
        apiFetch<RemoteExecucao[]>('/api/followup/execucoes', token),
        apiFetch<{ followupAutomaticoAtivo: boolean }>('/api/followup/config', token),
      ]);
      set({ fluxos, execucoesFollowup, followupAutomaticoAtivo: cfg.followupAutomaticoAtivo });
    } catch { /* silencioso */ }
  },
  fluxosArquivados: [],
  fetchFluxosArquivados: async () => {
    const token = get().token;
    if (!token) return;
    try { set({ fluxosArquivados: await apiFetch<RemoteFluxo[]>('/api/followup/fluxos?arquivados=1', token) }); } catch { /* */ }
  },
  copiarFluxo: async id => {
    const token = get().token;
    if (!token) return null;
    try {
      const f = await apiFetch<RemoteFluxo>('/api/followup/fluxos/' + id + '/copiar', token, { method: 'POST' });
      set(s => ({ fluxos: [...s.fluxos, f] }));
      get().toast('Cópia criada (desativada) — ajuste o texto e ative');
      return f;
    } catch (e) {
      get().toast((e as ApiError).message || 'Não foi possível copiar');
      return null;
    }
  },
  followupAutomaticoAtivo: false,
  setFollowupAutomatico: async v => {
    const token = get().token;
    if (!token) return;
    try {
      await apiFetch('/api/followup/config', token, { method: 'PUT', body: JSON.stringify({ followupAutomaticoAtivo: v }) });
      set({ followupAutomaticoAtivo: v });
      get().toast(v ? 'Follow-up automático LIGADO pra imobiliária' : 'Follow-up automático desligado');
    } catch (e) { get().toast((e as ApiError).message || 'Só o dono pode mudar isso'); }
  },
  criarFluxo: async (nome, corretorId) => {
    const token = get().token;
    if (!token) return null;
    try {
      const f = await apiFetch<RemoteFluxo>('/api/followup/fluxos', token, {
        method: 'POST', body: JSON.stringify({ nome, ...(corretorId ? { corretorId } : {}) }),
      });
      set(s => ({ fluxos: [...s.fluxos, f] }));
      return f;
    } catch (e) {
      get().toast((e as ApiError).message || 'Não foi possível criar o fluxo');
      return null;
    }
  },
  atualizarFluxo: async (id, patch) => {
    const token = get().token;
    if (!token) return;
    set(s => ({ fluxos: s.fluxos.map(f => (f.id === id ? { ...f, ...patch } : f)) }));
    try {
      const row = await apiFetch<RemoteFluxo>('/api/followup/fluxos/' + id, token, { method: 'PATCH', body: JSON.stringify(patch) });
      set(s => ({ fluxos: s.fluxos.map(f => (f.id === id ? { ...f, ...row } : f)) }));
      // arquivar/restaurar muda em qual lista o fluxo aparece
      if ('arquivado' in patch) { await get().fetchFollowup(); await get().fetchFluxosArquivados(); }
    } catch (e) {
      get().toast((e as ApiError).message || 'Não foi possível salvar');
      get().fetchFollowup();
    }
  },
  salvarPassos: async (fluxoId, passos) => {
    const token = get().token;
    if (!token) return;
    try {
      const row = await apiFetch<RemoteFluxo>('/api/followup/fluxos/' + fluxoId + '/passos', token, { method: 'PUT', body: JSON.stringify({ passos }) });
      set(s => ({ fluxos: s.fluxos.map(f => (f.id === fluxoId ? { ...f, ...row } : f)) }));
      get().toast('Fluxo salvo');
    } catch (e) {
      get().toast((e as ApiError).message || 'Não foi possível salvar os passos');
    }
  },
  excluirFluxo: async id => {
    const token = get().token;
    if (!token) return;
    const antes = get().fluxos;
    set(s => ({ fluxos: s.fluxos.filter(f => f.id !== id) }));
    try {
      await apiFetch('/api/followup/fluxos/' + id, token, { method: 'DELETE' });
    } catch {
      set({ fluxos: antes });
      get().toast('Não foi possível excluir');
    }
  },
  iniciarFollowupLead: async (leadId, fluxoId, passoInicial) => {
    const token = get().token;
    if (!token) return false;
    try {
      await apiFetch('/api/followup/execucoes', token, { method: 'POST', body: JSON.stringify({ leadId, fluxoId, ...(passoInicial ? { passoInicial } : {}) }) });
      get().fetchFollowup();
      get().toast(passoInicial ? 'Follow-up iniciado a partir do passo ' + (passoInicial + 1) : 'Follow-up iniciado');
      return true;
    } catch (e) {
      get().toast((e as ApiError).message || 'Não foi possível iniciar');
      return false;
    }
  },
  mudarExecucao: async (id, status, passo) => {
    const token = get().token;
    if (!token) return;
    set(s => ({ execucoesFollowup: s.execucoesFollowup.map(e => (e.id === id ? { ...e, status, ...(passo != null ? { passoAtual: passo } : {}) } : e)) }));
    try {
      await apiFetch('/api/followup/execucoes/' + id, token, { method: 'PATCH', body: JSON.stringify(passo != null ? { status, passo } : { status }) });
      get().fetchFollowup();
    } catch (e) {
      get().toast((e as ApiError).message || 'Não foi possível mudar o follow-up');
      get().fetchFollowup();
    }
  },
  setCadenciaLead: async (leadId, valor) => {
    const token = get().token;
    if (!token) return;
    set(s => ({ leads: s.leads.map(l => (l.id === leadId ? { ...l, cadencia: valor } : l)) }));
    try {
      await apiFetch('/api/leads/' + leadId, token, { method: 'PATCH', body: JSON.stringify({ cadencia: valor }) });
    } catch { get().fetchKanbanData(); }
  },
  setColByTitle: (leadId, title) => { const c = get().colunasRemotas.find(x => x.titulo === title); if (c) get().move(leadId, c.id); },
  openDiscard: () => set(s => ({ discardOpen: !s.discardOpen, discardWarn: null })),
  closeDiscard: () => set({ discardOpen: false, discardWarn: null }),
  pickMotivoDescarte: motivo => {
    const APROVACAO = ['Descadastrar', 'Já Comprou'];
    const leadId = get().leadId;
    const l = get().leads.find(x => x.id === leadId);
    if (APROVACAO.includes(motivo)) { set({ discardWarn: motivo }); return; }
    set({ discardOpen: false, discardWarn: null });
    get().ask(
      'Descartar ' + (l ? l.nome : 'lead') + '?',
      'Motivo: ' + motivo + '. O lead vai para o bolsão de rebatidas e a sequência de follow-up é interrompida.',
      'Descartar',
      async () => {
        if (!l) return;
        const token = get().token;
        const cid = slugToColunaId('rebatida', get().colunasRemotas);
        set(s => ({ leads: s.leads.map(x => (x.id === l.id ? { ...x, motivo, col: 'rebatida', corretor: '', ...(cid ? { colunaId: cid } : {}) } : x)), leadId: null }));
        if (token) await apiFetch('/api/leads/' + l.id, token, { method: 'PATCH', body: JSON.stringify({ motivoDescarte: motivo }) }).catch(() => {});
        get().toast('Lead descartado — ' + motivo);
      },
    );
  },
  requestApproval: () => { set({ discardOpen: false, discardWarn: null }); get().toast('Solicitação enviada ao gerente para aprovação'); },

  setQrFor: nome => set({ qrFor: nome }),
  closeQr: () => set({ qrFor: null }),
  confirmQr: () => { const n = get().qrFor; set(s => ({ qrFor: null, conn: { ...s.conn, [n as string]: true } })); get().toast(n + ' conectado ao WhatsApp'); },
  disconnect: nome => get().ask(
    'Desconectar ' + nome + '?',
    'As mensagens automáticas e o chat deste número param até uma nova conexão.',
    'Desconectar',
    () => { set(s => ({ conn: { ...s.conn, [nome]: false } })); get().toast(nome + ' desconectado do WhatsApp'); },
  ),

  fetchTemplates: () => {
    const token = get().token;
    if (!token) return;
    apiFetch<RemoteTemplate[]>('/api/templates', token)
      .then(templates => set({ templates }))
      .catch(() => get().toast('Nao foi possivel carregar os templates'));
  },
  newTpl: () => {
    const token = get().token;
    if (!token) return;
    apiFetch<RemoteTemplate>('/api/templates', token, {
      method: 'POST',
      body: JSON.stringify({ titulo: 'Novo template', texto: 'Ola {nome}, aqui e {corretor} sobre o {imovel}.' }),
    })
      .then(row => { set(s => ({ templates: [...s.templates, row] })); get().toast('Template criado'); })
      .catch(e => get().toast((e as ApiError).message || 'Nao foi possivel criar o template'));
  },
  updateTpl: (id, patch) => {
    const token = get().token;
    if (!token) return;
    apiFetch<RemoteTemplate>('/api/templates/' + id, token, { method: 'PATCH', body: JSON.stringify(patch) })
      .then(row => set(s => ({ templates: s.templates.map(t => (t.id === id ? row : t)) })))
      .catch(e => get().toast((e as ApiError).message || 'Nao foi possivel salvar'));
  },
  delTpl: id => {
    const t = get().templates.find(x => x.id === id);
    if (!t) return;
    get().ask('Excluir "' + t.titulo + '"?', 'O template sai da sua biblioteca pessoal.', 'Excluir', () => {
      const token = get().token;
      if (!token) return;
      apiFetch('/api/templates/' + id, token, { method: 'DELETE' })
        .then(() => { set(s => ({ templates: s.templates.filter(x => x.id !== id) })); get().toast('Template excluido'); })
        .catch(e => get().toast((e as ApiError).message || 'Nao foi possivel excluir'));
    });
  },

  fetchImoveis: () => {
    const token = get().token;
    if (!token) return;
    apiFetch<RemoteImovel[]>('/api/imoveis', token)
      .then(imoveis => set({ imoveis }))
      .catch(() => get().toast('Nao foi possivel carregar os imoveis'));
  },
  createImovel: async input => {
    const token = get().token;
    if (!token) return false;
    try {
      const row = await apiFetch<RemoteImovel>('/api/imoveis', token, { method: 'POST', body: JSON.stringify(input) });
      set(s => ({ imoveis: [...s.imoveis, row] }));
      get().toast('Imovel cadastrado');
      return true;
    } catch (e) {
      get().toast((e as ApiError).message || 'Nao foi possivel cadastrar');
      return false;
    }
  },
  updateImovel: async (id, input) => {
    const token = get().token;
    if (!token) return false;
    try {
      const row = await apiFetch<RemoteImovel>('/api/imoveis/' + id, token, { method: 'PATCH', body: JSON.stringify(input) });
      set(s => ({ imoveis: s.imoveis.map(i => (i.id === id ? row : i)) }));
      get().toast('Imovel atualizado');
      return true;
    } catch (e) {
      get().toast((e as ApiError).message || 'Nao foi possivel salvar');
      return false;
    }
  },
  deleteImovel: id => {
    const im = get().imoveis.find(x => x.id === id);
    if (!im) return;
    get().ask('Excluir "' + im.titulo + '"?', 'O imóvel sai do catálogo da imobiliária. Esta ação não pode ser desfeita.', 'Excluir', () => {
      const token = get().token;
      if (!token) return;
      apiFetch('/api/imoveis/' + id, token, { method: 'DELETE' })
        .then(() => { set(s => ({ imoveis: s.imoveis.filter(x => x.id !== id) })); get().toast('Imovel excluido'); })
        .catch(e => get().toast((e as ApiError).message || 'Nao foi possivel excluir'));
    });
  },

  fetchLinksUteis: () => {
    const token = get().token;
    if (!token) return;
    apiFetch<RemoteLinkUtil[]>('/api/links-uteis', token)
      .then(linksUteis => set({ linksUteis }))
      .catch(() => get().toast('Nao foi possivel carregar os links uteis'));
  },
  createLinkUtil: async input => {
    const token = get().token;
    if (!token) return false;
    try {
      const row = await apiFetch<RemoteLinkUtil>('/api/links-uteis', token, { method: 'POST', body: JSON.stringify(input) });
      set(s => ({ linksUteis: [...s.linksUteis, row] }));
      get().toast('Link adicionado');
      return true;
    } catch (e) {
      get().toast((e as ApiError).message || 'Nao foi possivel adicionar');
      return false;
    }
  },
  updateLinkUtil: async (id, input) => {
    const token = get().token;
    if (!token) return false;
    try {
      const row = await apiFetch<RemoteLinkUtil>('/api/links-uteis/' + id, token, { method: 'PATCH', body: JSON.stringify(input) });
      set(s => ({ linksUteis: s.linksUteis.map(l => (l.id === id ? row : l)) }));
      get().toast('Link atualizado');
      return true;
    } catch (e) {
      get().toast((e as ApiError).message || 'Nao foi possivel salvar');
      return false;
    }
  },
  deleteLinkUtil: id => {
    const l = get().linksUteis.find(x => x.id === id);
    if (!l) return;
    get().ask('Excluir "' + l.titulo + '"?', 'O link sai da biblioteca da imobiliária.', 'Excluir', () => {
      const token = get().token;
      if (!token) return;
      apiFetch('/api/links-uteis/' + id, token, { method: 'DELETE' })
        .then(() => { set(s => ({ linksUteis: s.linksUteis.filter(x => x.id !== id) })); get().toast('Link excluido'); })
        .catch(e => get().toast((e as ApiError).message || 'Nao foi possivel excluir'));
    });
  },

  fetchTreinamentos: () => {
    const token = get().token;
    if (!token) return;
    apiFetch<RemoteTreinamento[]>('/api/treinamentos', token)
      .then(treinamentos => set({ treinamentos }))
      .catch(() => get().toast('Nao foi possivel carregar os treinamentos'));
  },
  createTreinamento: async input => {
    const token = get().token;
    if (!token) return false;
    try {
      const row = await apiFetch<RemoteTreinamento>('/api/treinamentos', token, { method: 'POST', body: JSON.stringify(input) });
      set(s => ({ treinamentos: [...s.treinamentos, row] }));
      get().toast('Treinamento adicionado');
      return true;
    } catch (e) {
      get().toast((e as ApiError).message || 'Nao foi possivel adicionar');
      return false;
    }
  },
  updateTreinamento: async (id, input) => {
    const token = get().token;
    if (!token) return false;
    try {
      const row = await apiFetch<RemoteTreinamento>('/api/treinamentos/' + id, token, { method: 'PATCH', body: JSON.stringify(input) });
      set(s => ({ treinamentos: s.treinamentos.map(t => (t.id === id ? row : t)) }));
      get().toast('Treinamento atualizado');
      return true;
    } catch (e) {
      get().toast((e as ApiError).message || 'Nao foi possivel salvar');
      return false;
    }
  },
  deleteTreinamento: id => {
    const t = get().treinamentos.find(x => x.id === id);
    if (!t) return;
    get().ask('Excluir "' + t.titulo + '"?', 'O treinamento sai da biblioteca da imobiliária.', 'Excluir', () => {
      const token = get().token;
      if (!token) return;
      apiFetch('/api/treinamentos/' + id, token, { method: 'DELETE' })
        .then(() => { set(s => ({ treinamentos: s.treinamentos.filter(x => x.id !== id) })); get().toast('Treinamento excluido'); })
        .catch(e => get().toast((e as ApiError).message || 'Nao foi possivel excluir'));
    });
  },

  setImportOpen: v => set({ importOpen: v }),
  confirmImport: () => { set({ importOpen: false }); get().toast('24 leads importados para "Lead Novo"'); },

  setAlertMenu: v => set({ alertMenu: v }),
  fireAlert: kind => {
    clearInterval(alertTimer);
    // v1: aviso de lead novo com contagem de 20s e som — não existe "recusar": o lead é do corretor.
    // Quem tira o lead dele é o SLA (5 min sem nenhum contato → próximo da fila), no servidor.
    set({ alert: kind, alertCount: 20, alertMenu: false });
    beep();
    if (kind === 'lead') {
      alertTimer = setInterval(() => {
        const c = get().alertCount;
        if (c <= 1) {
          clearInterval(alertTimer);
          set(s => ({ leadsPendentes: s.leadsPendentes.slice(1) }));
          if (get().leadsPendentes.length > 0) get().fireAlert('lead'); else set({ alert: null, alertCount: 20 });
          return;
        }
        set({ alertCount: c - 1 });
      }, 1000);
    }
  },
  closeAlert: () => { clearInterval(alertTimer); set({ alert: null, alertCount: 45 }); },
  alertOk: () => {
    const k = get().alert;
    if (k === 'lead') {
      const lp = get().leadsPendentes[0];
      set(s => ({ leadsPendentes: s.leadsPendentes.slice(1) }));
      if (get().leadsPendentes.length > 0) get().fireAlert('lead'); else get().closeAlert();
      if (lp) get().openLead(lp.id, 'detalhes');
      return;
    }
    get().closeAlert();
    if (k === 'visita') get().toast('Lembrete enviado no WhatsApp');
    else if (k === 'credito') get().toast('Fila de crédito aberta');
    else if (k === 'tarefa') get().toast('Agenda aberta');
  },
  alertAlt: () => {
    const k = get().alert;
    if (k === 'lead') {
      set(s => ({ leadsPendentes: s.leadsPendentes.slice(1) }));
      if (get().leadsPendentes.length > 0) get().fireAlert('lead'); else get().closeAlert();
      return;
    }
    get().closeAlert();
    if (k === 'visita') get().toast('Visita marcada como confirmada');
    else if (k === 'credito') get().toast('Lembrete adiado por 1 hora');
    else if (k === 'tarefa') get().toast('Lembrete adiado por 30 minutos');
  },
  recusarLeadPendente: async (porTempo: boolean) => {
    const lp = get().leadsPendentes[0];
    const token = get().token;
    set(s => ({ leadsPendentes: s.leadsPendentes.slice(1) }));
    if (get().leadsPendentes.length > 0) get().fireAlert('lead'); else get().closeAlert();
    if (!lp || !token) return;
    try {
      await apiFetch('/api/leads/' + lp.id + '/recusar', token, { method: 'POST', body: JSON.stringify({ porTempo }) });
      get().toast(porTempo ? 'Tempo esgotado — ' + lp.nome + ' voltou pra roleta' : lp.nome + ' recusado — voltou pra roleta');
    } catch { /* já pode ter sido reatribuído */ }
  },

  blockMember: id => {
    const perfil = get().perfisRemotos.find(p => p.id === id);
    if (!perfil) return;
    const token = get().token;
    if (!token) return;
    const executar = () =>
      apiFetch<RemotePerfil>('/api/perfis/' + id + '/bloquear', token, { method: 'PATCH' })
        .then(row => {
          set(s => ({
            perfisRemotos: alfa(s.perfisRemotos.map(p => (p.id === id ? row : p))),
            fila: s.fila.map(f => (f.corretorId === id ? { ...f, ativo: row.emPlantao } : f)),
          }));
          get().toast(row.nome + (row.bloqueado ? ' bloqueado (férias/afastado) — saiu da roleta' : ' desbloqueado'));
        })
        .catch(e => get().toast((e as ApiError).message || 'Não foi possível alterar o acesso'));

    if (perfil.bloqueado) { executar(); return; }
    get().ask(
      'Bloquear ' + perfil.nome + '?',
      'O acesso é suspenso e o corretor sai da roleta até ser desbloqueado. Os leads seguem atribuídos a ele.',
      'Bloquear acesso',
      executar,
    );
  },
  revokeMember: nome => get().ask(
    'Remover acesso de ' + nome + '?',
    'O login é revogado, mas o histórico e os leads permanecem no CRM. Ação reversível pelo Dono.',
    'Remover acesso',
    () => get().toast('Acesso de ' + nome + ' removido'),
  ),
  removeMember: (id, nome) => get().ask(
    'Excluir ' + nome + ' definitivamente?',
    'Todo o cadastro é apagado e os leads em atendimento ficam sem corretor atribuído. Esta ação não pode ser desfeita.',
    'Excluir definitivamente',
    () => {
      const token = get().token;
      if (!token) return;
      apiFetch('/api/perfis/' + id, token, { method: 'DELETE' })
        .then(() => {
          set(s => ({ perfisRemotos: s.perfisRemotos.filter(p => p.id !== id), fila: s.fila.filter(f => f.corretorId !== id) }));
          get().toast(nome + ' excluído definitivamente');
        })
        .catch(e => get().toast((e as ApiError).message || 'Não foi possível excluir'));
    },
  ),
  createMember: async input => {
    const token = get().token;
    if (!token) return false;
    try {
      const row = await apiFetch<RemotePerfil>('/api/perfis', token, { method: 'POST', body: JSON.stringify(input) });
      // O próprio socket já pode ter adicionado esse perfil (o servidor emite antes de responder o POST) —
      // por isso os dois lados checam se o id já existe antes de inserir, pra não duplicar.
      set(s => ({
        perfisRemotos: s.perfisRemotos.some(p => p.id === row.id) ? s.perfisRemotos : alfa([...s.perfisRemotos, row]),
        fila: row.role === 'corretor' && !s.fila.some(f => f.corretorId === row.id) ? [...s.fila, { corretorId: row.id, nome: row.nome, ativo: false }] : s.fila,
      }));
      if (input.roletaIds?.length) get().fetchRoletas();
      get().toast(row.nome + ' convidado — senha padrão 123456');
      return true;
    } catch (e) {
      get().toast((e as ApiError).message || 'Não foi possível convidar');
      return false;
    }
  },
  updateMember: async (id, patch) => {
    const token = get().token;
    if (!token) return false;
    try {
      const row = await apiFetch<RemotePerfil>('/api/perfis/' + id, token, { method: 'PATCH', body: JSON.stringify(patch) });
      set(s => ({
        perfisRemotos: alfa(s.perfisRemotos.map(p => (p.id === id ? { ...p, ...row } : p))),
        fila: s.fila.map(f => (f.corretorId === id ? { ...f, nome: row.nome } : f)),
      }));
      if (patch.roletaIds || patch.role) { get().fetchRoletas(); void get().fetchKanbanData(); }
      get().toast(row.nome + ' atualizado');
      return true;
    } catch (e) {
      get().toast((e as ApiError).message || 'Não foi possível atualizar');
      return false;
    }
  },

  setFaqOpen: id => set(s => ({ faqOpen: s.faqOpen === id ? null : id })),
  toggleNotifMenu: () => set(s => ({ notifOpen: !s.notifOpen })),
  fetchNotificacoes: () => {
    const token = get().token;
    if (!token) return;
    if (!notifTimer) notifTimer = setInterval(() => { if (get().token) get().fetchNotificacoes(); else { clearInterval(notifTimer); notifTimer = undefined; } }, 30000);
    apiFetch<RemoteNotificacao[]>('/api/notificacoes', token)
      .then(notificacoes => set({ notificacoes }))
      .catch(() => {});
  },
  marcarNotifLida: id => {
    const token = get().token;
    if (!token) return;
    set(s => ({ notificacoes: s.notificacoes.map(n => (n.id === id ? { ...n, lida: true } : n)) }));
    apiFetch('/api/notificacoes/' + id, token, { method: 'PATCH' }).catch(() => {});
  },
  marcarTodasNotifsLidas: () => {
    const token = get().token;
    if (!token) return;
    set(s => ({ notificacoes: s.notificacoes.map(n => ({ ...n, lida: true })) }));
    apiFetch('/api/notificacoes/marcar-todas', token, { method: 'PATCH' }).catch(() => {});
  },
  savePerfil: async input => {
    const token = get().token;
    if (!token) return false;
    try {
      const data = await apiFetch<{ token: string; perfil: AuthUser }>('/api/auth/me', token, { method: 'PATCH', body: JSON.stringify(input) });
      localStorage.setItem('nova_token', data.token);
      set({ token: data.token, me: data.perfil });
      get().toast('Perfil atualizado');
      get().fetchKanbanData(); // nome novo aparece nos leads/equipe
      return true;
    } catch (e) {
      get().toast((e as ApiError).message || 'Não foi possível salvar o perfil');
      return false;
    }
  },
  invite: () => get().toast('Convite enviado por e-mail'),
  exportCsv: () => get().toast('Relatório exportado — relatorio-nova-set-2026.csv'),
  addColumn: () => get().toast('Use o botão "Nova coluna" no Kanban'),
  fetchColunas: async () => {
    const token = get().token;
    if (!token) return;
    try {
      const colunas = await apiFetch<RemoteColuna[]>('/api/colunas', token);
      set(s => ({
        colunasRemotas: colunas,
        // reavalia o slug/id de cada lead com as colunas novas
        leads: s.leads.map(l => {
          const c = colunas.find(x => x.id === l.colunaId);
          return c ? { ...l, col: c.slug ?? c.id } : l;
        }),
      }));
    } catch { /* ignore */ }
  },
  criarColuna: async titulo => {
    const token = get().token;
    if (!token || !titulo.trim()) return;
    try {
      const row = await apiFetch<RemoteColuna>('/api/colunas', token, { method: 'POST', body: JSON.stringify({ titulo: titulo.trim() }) });
      set(s => ({ colunasRemotas: [...s.colunasRemotas, row] }));
      get().toast('Coluna "' + row.titulo + '" criada');
    } catch (e) { get().toast((e as ApiError).message || 'Não foi possível criar a coluna'); }
  },
  renomearColuna: async (id, titulo) => {
    const token = get().token;
    if (!token || !titulo.trim()) return;
    try {
      const row = await apiFetch<RemoteColuna>('/api/colunas/' + id, token, { method: 'PATCH', body: JSON.stringify({ titulo: titulo.trim() }) });
      set(s => ({ colunasRemotas: s.colunasRemotas.map(c => (c.id === id ? row : c)) }));
    } catch (e) { get().toast((e as ApiError).message || 'Não foi possível renomear'); }
  },
  excluirColuna: async id => {
    const token = get().token;
    if (!token) return;
    try {
      await apiFetch('/api/colunas/' + id, token, { method: 'DELETE' });
      await get().fetchColunas();
      await get().fetchKanbanData();
      get().toast('Coluna removida — os leads foram pra primeira coluna');
    } catch (e) { get().toast((e as ApiError).message || 'Não foi possível excluir a coluna'); }
  },
  reordenarColunas: async ids => {
    const token = get().token;
    if (!token) return;
    const antes = get().colunasRemotas;
    set({ colunasRemotas: ids.map(id => antes.find(c => c.id === id)).filter(Boolean) as RemoteColuna[] });
    try {
      await apiFetch('/api/colunas', token, { method: 'PATCH', body: JSON.stringify({ ordem: ids }) });
    } catch (e) {
      set({ colunasRemotas: antes });
      get().toast((e as ApiError).message || 'Não foi possível reordenar');
    }
  },
  newLead: () => set({ newLeadOpen: true }),
  setNewLeadOpen: v => set({ newLeadOpen: v }),
  criarLeadManual: async input => {
    const token = get().token;
    if (!token) return false;
    try {
      const colunaId = slugToColunaId('novo', get().colunasRemotas);
      const raw = await apiFetch<RemoteLead>('/api/leads', token, {
        method: 'POST',
        body: JSON.stringify({
          nome: input.nome.trim(),
          telefone: input.telefone.trim(),
          ...(input.email?.trim() ? { email: input.email.trim() } : {}),
          canal: input.canal,
          ...(input.finalidade ? { finalidade: input.finalidade } : {}),
          ...(colunaId ? { colunaId } : {}),
          ...(input.corretorId ? { corretorId: input.corretorId } : {}),
        }),
      });
      const mapped = mapRemoteLead(raw, get().colunasRemotas, get().perfisRemotos);
      set(s => ({ leads: s.leads.some(l => l.id === mapped.id) ? s.leads : [...s.leads, mapped], newLeadOpen: false }));
      get().toast(input.nome.trim() + ' adicionado em "Lead Novo"');
      return true;
    } catch (e) {
      get().toast((e as ApiError).message || 'Não foi possível criar o lead');
      return false;
    }
  },
  excluirLead: async id => {
    const token = get().token;
    if (!token) return false;
    const nome = get().leads.find(l => l.id === id)?.nome || 'Lead';
    try {
      await apiFetch('/api/leads/' + id, token, { method: 'DELETE' });
      set(s => ({
        leads: s.leads.filter(l => l.id !== id),
        conversas: s.conversas.filter(c => c.leadId !== id),
        leadId: s.leadId === id ? null : s.leadId,
      }));
      get().toast(nome + ' excluído do CRM');
      return true;
    } catch (e) {
      get().toast((e as ApiError).message || 'Não foi possível excluir');
      return false;
    }
  },
  limparConversa: async id => {
    const token = get().token;
    if (!token) return false;
    try {
      await apiFetch('/api/leads/' + id + '/conversa', token, { method: 'DELETE' });
      set(s => {
        const chats = { ...s.chats }; delete chats[id];
        return { chats, conversas: s.conversas.filter(c => c.leadId !== id) };
      });
      get().toast('Conversa apagada');
      return true;
    } catch (e) {
      get().toast((e as ApiError).message || 'Não foi possível apagar a conversa');
      return false;
    }
  },
  advance: id => {
    const { leads, colunasRemotas } = get();
    const l = leads.find(x => x.id === id);
    if (!l) return;
    const i = colunasRemotas.findIndex(c => c.id === l.colunaId);
    const proxima = colunasRemotas[i + 1];
    // não avança pra "rebatida" automaticamente (é descarte, não progresso)
    if (proxima && proxima.slug !== 'rebatida') get().move(id, proxima.id);
  },
  askDiscard: (id, nome) => get().ask(
    'Descartar ' + nome + '?',
    'O lead vai para o bolsão de rebatidas e a sequência de follow-up é interrompida.',
    'Descartar lead',
    () => { get().moverPorSlug(id, 'rebatida'); set({ leadId: null }); },
  ),
  goDay: n => set({ day: n }),

  fetchTarefas: async () => {
    const token = get().token;
    if (!token) return;
    try {
      const tarefas = await apiFetch<RemoteTarefa[]>('/api/tarefas', token);
      set({ tarefas });
    } catch { /* silencioso */ }
  },
  criarTarefa: async input => {
    const token = get().token;
    if (!token) return false;
    try {
      const t = await apiFetch<RemoteTarefa>('/api/tarefas', token, { method: 'POST', body: JSON.stringify(input) });
      set(s => ({ tarefas: [...s.tarefas.filter(x => x.id !== t.id), t] }));
      if (input.leadId) get().fetchEventosLead(input.leadId);
      get().toast('Tarefa criada');
      return true;
    } catch (e) {
      get().toast((e as ApiError).message || 'Não foi possível criar a tarefa');
      return false;
    }
  },
  toggleTarefa: async (id, concluida) => {
    const token = get().token;
    if (!token) return;
    set(s => ({ tarefas: s.tarefas.map(t => (t.id === id ? { ...t, concluida, concluidaEm: concluida ? new Date().toISOString() : null } : t)) }));
    try {
      await apiFetch('/api/tarefas/' + id, token, { method: 'PATCH', body: JSON.stringify({ concluida }) });
    } catch {
      get().fetchTarefas();
    }
  },
  excluirTarefa: async id => {
    const token = get().token;
    if (!token) return;
    const antes = get().tarefas;
    set(s => ({ tarefas: s.tarefas.filter(t => t.id !== id) }));
    try {
      await apiFetch('/api/tarefas/' + id, token, { method: 'DELETE' });
    } catch {
      set({ tarefas: antes });
      get().toast('Não foi possível excluir a tarefa');
    }
  },
  fetchEventosLead: async leadId => {
    const token = get().token;
    if (!token) return;
    try {
      const eventos = await apiFetch<RemoteEvento[]>('/api/leads/' + leadId + '/eventos', token);
      set(s => ({ eventosLead: { ...s.eventosLead, [leadId]: eventos } }));
    } catch { /* silencioso */ }
  },
  addNotaLead: async (leadId, texto) => {
    const token = get().token;
    if (!token) return false;
    try {
      await apiFetch('/api/leads/' + leadId + '/eventos', token, { method: 'POST', body: JSON.stringify({ texto }) });
      get().fetchEventosLead(leadId);
      return true;
    } catch (e) {
      get().toast((e as ApiError).message || 'Não foi possível salvar a nota');
      return false;
    }
  },
  importarLeads: async linhas => {
    const token = get().token;
    if (!token) return { criados: 0, ignorados: linhas.length };
    const colunaId = slugToColunaId('novo', get().colunasRemotas);
    let criados = 0, ignorados = 0;
    for (const linha of linhas) {
      const nome = (linha.nome || '').trim();
      const telefone = (linha.telefone || '').trim();
      if (nome.length < 1 || telefone.replace(/\D/g, '').length < 8) { ignorados++; continue; }
      try {
        const raw = await apiFetch<RemoteLead>('/api/leads', token, {
          method: 'POST',
          body: JSON.stringify({
            nome, telefone,
            ...(linha.email?.trim() ? { email: linha.email.trim() } : {}),
            ...(linha.campanha?.trim() ? { campanha: linha.campanha.trim() } : {}),
            canal: 'Manual',
            ...(colunaId ? { colunaId } : {}),
            ...(linha.corretorId ? { corretorId: linha.corretorId } : {}),
          }),
        });
        const mapped = mapRemoteLead(raw, get().colunasRemotas, get().perfisRemotos);
        set(s => ({ leads: s.leads.some(l => l.id === mapped.id) ? s.leads : [...s.leads, mapped] }));
        criados++;
      } catch {
        ignorados++;
      }
    }
    if (criados) get().toast(criados + ' lead' + (criados > 1 ? 's' : '') + ' importado' + (criados > 1 ? 's' : '') + ' para "Lead Novo"');
    return { criados, ignorados };
  },
}));

// ---- Sessão: renova sozinha e, se vencer, volta pro login com aviso ----
let ultimaRenovacao = 0;
quandoSessaoExpirar(() => {
  const st = useAppStore.getState();
  if (!st.token) return;
  st.logout();
  useAppStore.setState({ authError: 'Sua sessão expirou. Entre de novo pra continuar.' });
});
async function renovarSessao() {
  const token = useAppStore.getState().token;
  if (!token || Date.now() - ultimaRenovacao < 60 * 60 * 1000) return;
  ultimaRenovacao = Date.now();
  try {
    const r = await apiFetch<{ token?: string }>('/api/auth/me', token);
    if (r.token && useAppStore.getState().token === token) { localStorage.setItem('nova_token', r.token); useAppStore.setState({ token: r.token }); }
  } catch { /* 401 já cai no quandoSessaoExpirar; erro de rede tenta na próxima */ }
}
if (typeof window !== 'undefined') {
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void renovarSessao(); });
  window.addEventListener('focus', () => void renovarSessao());
  setInterval(() => void renovarSessao(), 30 * 60 * 1000);
}
