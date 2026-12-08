import { useEffect, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { useAppStore } from '../store/appStore';
import { apiFetch } from '../lib/api';
import { IconeWhatsapp } from './IconesMarca';
import { QrWhatsappModal } from '../pages/Integracoes';
import { FileUpload } from './FileUpload';

/* Aba "Reativar Rebatidas" do Agente de IA: a IA chama sozinha, devagar e por um número separado,
 * os leads parados no bolsão. Backend: lib/reativacao.ts + /api/agente-ia/reativacao. */

type Pergunta = { chave?: string; rotulo: string; pergunta: string; obrigatoria: boolean; opcoes?: string[] };
type Config = {
  reativarAtivo: boolean; reativarLimiteDia: number; reativarSessaoId: string | null; reativarDiasParado: number;
  reativarHorasResposta: number; reativarMensagens: string[]; reativarPrompt: string; reativarPerguntas: Pergunta[];
  reativarImovelId: string | null; reativarFotosAbertura: number;
  reativarAberturaModo: 'texto' | 'foto_destaque' | 'arte'; reativarImagemUrl: string | null;
  reativarLembrete1Horas: number; reativarLembrete2Horas: number; reativarLembretesSemResposta: number; reativarLembretesConversa: number;
  reativarMsgCorretorAtiva: boolean; reativarMsgCorretor: string;
};
type Numero = { id: string; rotulo: string | null; numero: string | null; status: string };
type Imovel = { id: string; titulo: string; fotos: number; capa: string | null };
type Resposta = { agenteAtivo: boolean; precisaChave?: boolean; config: Config | null; mensagensPadrao: string[]; msgCorretorPadrao?: string; numeros: Numero[]; imoveis: Imovel[] };
type Relatorio = {
  hoje: number; elegiveis: number; chamados: number; aguardando: number; conversando: number; responderam: number; roleta: number;
  avancaram: number; semInteresse: number; semResposta: number; pararam?: number; descadastrou: number; semWhatsapp: number;
  ultimos: { id: string; nome: string; telefone: string; status: string; em: string; corretor: string | null; coluna: string | null }[];
};

const STATUS: Record<string, { t: string; cor: string }> = {
  aguardando: { t: 'Esperando resposta', cor: 'var(--muted)' },
  respondeu: { t: 'Conversando com a IA', cor: 'var(--terra)' },
  roleta: { t: 'Foi pra roleta', cor: 'var(--olive)' },
  sem_interesse: { t: 'Sem interesse', cor: 'var(--muted)' },
  desqualificado: { t: 'Desqualificado', cor: 'var(--muted)' },
  sem_resposta: { t: 'Não respondeu', cor: 'var(--muted)' },
  parou_de_responder: { t: 'Parou de responder', cor: 'var(--muted)' },
  descadastrou: { t: 'Pediu pra parar', cor: 'var(--terra)' },
  erro: { t: 'Erro no envio', cor: 'var(--terra)' },
};

const inp: React.CSSProperties = { width: '100%', padding: '9px 11px', border: '1px solid var(--line)', borderRadius: 8, background: 'var(--bg)', fontSize: 13, boxSizing: 'border-box' };
const lbl: React.CSSProperties = { display: 'block', fontSize: 11, letterSpacing: '.08em', textTransform: 'uppercase', color: 'var(--muted)', margin: '0 0 6px', fontWeight: 700 };
const card: React.CSSProperties = { border: '1px solid var(--line)', borderRadius: 12, background: 'var(--card)', padding: 18, marginBottom: 16, breakInside: 'avoid' };
const ajuda: React.CSSProperties = { margin: '8px 0 0', fontSize: 12, color: 'var(--muted)', lineHeight: 1.6 };
const btnLeve: React.CSSProperties = { display: 'inline-flex', alignItems: 'center', gap: 6, padding: '7px 12px', border: '1px solid var(--line)', borderRadius: 8, background: 'none', fontSize: 12.5, fontWeight: 600 };
const dataBr = (iso: string) => new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

const PADRAO: Config = {
  reativarAtivo: false, reativarLimiteDia: 30, reativarSessaoId: null, reativarDiasParado: 30, reativarHorasResposta: 48,
  reativarMensagens: [], reativarPrompt: '', reativarPerguntas: [], reativarImovelId: null, reativarFotosAbertura: 3,
  reativarAberturaModo: 'texto', reativarImagemUrl: null,
  reativarLembrete1Horas: 4, reativarLembrete2Horas: 24, reativarLembretesSemResposta: 1, reativarLembretesConversa: 2,
  reativarMsgCorretorAtiva: true, reativarMsgCorretor: '',
};

function Numero({ titulo, valor, sub, destaque }: { titulo: string; valor: number | string; sub?: string; destaque?: boolean }) {
  return (
    <div style={{ border: '1px solid var(--line)', borderRadius: 10, padding: '12px 14px', background: destaque ? 'var(--terraSoft)' : 'var(--bg)' }}>
      <div style={{ fontSize: 11, color: 'var(--muted)', fontWeight: 700, letterSpacing: '.06em', textTransform: 'uppercase' }}>{titulo}</div>
      <div style={{ fontSize: 24, fontWeight: 700, marginTop: 4, color: destaque ? 'var(--terra)' : 'var(--ink)' }}>{valor}</div>
      {sub && <div style={{ fontSize: 11.5, color: 'var(--muted)', marginTop: 2 }}>{sub}</div>}
    </div>
  );
}

export default function ReativacaoIa() {
  const token = useAppStore(s => s.token);
  const toast = useAppStore(s => s.toast);
  const openLead = useAppStore(s => s.openLead);
  const [dados, setDados] = useState<Resposta | null>(null);
  const [cfg, setCfg] = useState<Config | null>(null);
  const [rel, setRel] = useState<Relatorio | null>(null);
  const [dias, setDias] = useState(30);
  const [salvando, setSalvando] = useState(false);
  const [conectando, setConectando] = useState(false);
  const [qrPara, setQrPara] = useState<string | null>(null);
  const conectarWhatsapp = useAppStore(s => s.conectarWhatsapp);
  const desconectarWhatsapp = useAppStore(s => s.desconectarWhatsapp);

  const carregar = () => apiFetch<Resposta>('/api/agente-ia/reativacao', token).then(r => {
    setDados(r);
    setCfg(r.config ?? { ...PADRAO, reativarMensagens: r.mensagensPadrao, reativarMsgCorretor: r.msgCorretorPadrao ?? '' });
  }).catch(e => toast((e as Error).message));
  useEffect(() => { carregar(); }, [token]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const buscar = () => apiFetch<Relatorio>('/api/agente-ia/reativacao/relatorio?dias=' + dias, token).then(setRel).catch(() => {});
    buscar();
    const t = setInterval(buscar, 30000);
    return () => clearInterval(t);
  }, [dias, token]);

  if (!dados || !cfg) return <p style={{ color: 'var(--muted)', fontSize: 13 }}>Carregando…</p>;
  const set = <K extends keyof Config>(k: K, v: Config[K]) => setCfg(c => (c ? { ...c, [k]: v } : c));
  const numeroSel = dados.numeros.find(n => n.id === cfg.reativarSessaoId);
  const imovelSel = dados.imoveis.find(i => i.id === cfg.reativarImovelId);
  const outrosCentrais = dados.numeros.filter(n => n.id !== cfg.reativarSessaoId && n.status === 'conectada');

  /** Grava só o número (o resto da tela continua como o dono deixou, sem salvar). */
  async function gravarNumero(sessaoId: string | null) {
    if (!cfg) return;
    const base = dados?.config ?? { ...cfg };
    await apiFetch('/api/agente-ia/reativacao', token, {
      method: 'PUT', body: JSON.stringify({ ...base, reativarSessaoId: sessaoId, reativarAtivo: sessaoId ? base.reativarAtivo : false }),
    });
    set('reativarSessaoId', sessaoId);
  }
  async function conectarNumero() {
    setConectando(true);
    try {
      // já tem número da reativação: só lê o QR de novo; senão cria o chip "Reativação" (número central reservado)
      const id = numeroSel ? (await conectarWhatsapp('central', undefined, { id: numeroSel.id })) : await conectarWhatsapp('central', undefined, { rotulo: 'Reativação' });
      if (!id) return;
      if (!numeroSel) await gravarNumero(id);
      setQrPara(id);
    } catch (e) { toast((e as Error).message); } finally { setConectando(false); }
  }
  async function desconectarNumero() {
    if (!numeroSel || !window.confirm('Desconectar o número da reativação? A reativação para até conectar de novo.')) return;
    setConectando(true);
    try { await desconectarWhatsapp(numeroSel.id); await carregar(); } finally { setConectando(false); }
  }
  async function vincular(id: string) {
    try { await gravarNumero(id); await carregar(); toast('Número da reativação escolhido'); } catch (e) { toast((e as Error).message); }
  }
  const setMsg = (i: number, v: string) => set('reativarMensagens', cfg.reativarMensagens.map((m, j) => (j === i ? v : m)));
  const setPerg = (i: number, p: Partial<Pergunta>) => set('reativarPerguntas', cfg.reativarPerguntas.map((x, j) => (j === i ? { ...x, ...p } : x)));

  async function copiarPerguntasDoAgente() {
    try {
      const r = await apiFetch<{ config: { perguntas: Pergunta[] } | null; perguntasPadrao: Pergunta[] }>('/api/agente-ia', token);
      set('reativarPerguntas', (r.config?.perguntas?.length ? r.config.perguntas : r.perguntasPadrao).map(p => ({ ...p })));
    } catch (e) { toast((e as Error).message); }
  }

  async function salvar() {
    if (!cfg) return;
    setSalvando(true);
    try {
      await apiFetch('/api/agente-ia/reativacao', token, { method: 'PUT', body: JSON.stringify(cfg) });
      toast('Reativação salva');
      carregar();
    } catch (e) { toast((e as Error).message); } finally { setSalvando(false); }
  }

  return (
    <>
      {/* a reativação liga sozinha aqui (não precisa do "Agente de IA ligado" da Configuração); só precisa da chave */}
      {dados.precisaChave && (
        <div style={{ ...card, borderColor: 'var(--terra)', background: 'var(--terraSoft)' }}>
          <p style={{ margin: 0, fontSize: 13, lineHeight: 1.6 }}>
            Falta a <b>chave da OpenAI</b>. Cadastre ela na aba <b>Configuração</b> (quadro Chave da OpenAI) e volte aqui pra ligar a reativação.
          </p>
        </div>
      )}

      {/* Resultado */}
      <div style={card}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
          <p style={{ ...lbl, fontSize: 12, margin: 0 }}>Resultado da reativação</p>
          <select style={{ ...inp, width: 'auto' }} value={dias} onChange={e => setDias(Number(e.target.value))}>
            <option value={7}>Últimos 7 dias</option>
            <option value={30}>Últimos 30 dias</option>
            <option value={90}>Últimos 90 dias</option>
          </select>
        </div>
        {!rel ? <p style={{ fontSize: 13, color: 'var(--muted)' }}>Carregando…</p> : (
          <>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10 }}>
              <Numero titulo="Chamados hoje" valor={rel.hoje + ' / ' + cfg.reativarLimiteDia} destaque />
              <Numero titulo="Na fila pra chamar" valor={rel.elegiveis.toLocaleString('pt-BR')} sub="rebatidas que a IA pode chamar" />
              <Numero titulo="Chamados" valor={rel.chamados} sub={rel.aguardando + ' esperando resposta'} />
              <Numero titulo="Responderam" valor={rel.responderam} sub={rel.chamados ? Math.round(rel.responderam / rel.chamados * 100) + '% dos chamados' : undefined} />
              <Numero titulo="Foram pra roleta" valor={rel.roleta} sub={rel.conversando + ' conversando agora'} destaque />
              <Numero titulo="Visita / crédito / venda" valor={rel.avancaram} sub="dos que foram pra roleta" />
              <Numero titulo="Sem interesse" valor={rel.semInteresse} />
              <Numero titulo="Não responderam" valor={rel.semResposta} sub={rel.pararam ? rel.pararam + ' pararam no meio da conversa' : undefined} />
              <Numero titulo="Pediram pra parar" valor={rel.descadastrou} sub={rel.semWhatsapp ? rel.semWhatsapp + ' números sem WhatsApp' : undefined} />
            </div>
            {rel.ultimos.length > 0 && (
              <div style={{ marginTop: 14, maxHeight: 320, overflowY: 'auto', border: '1px solid var(--line)', borderRadius: 10 }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
                  <thead>
                    <tr style={{ textAlign: 'left', color: 'var(--muted)', fontSize: 11 }}>
                      <th style={{ padding: '8px 10px' }}>Lead</th><th style={{ padding: '8px 10px' }}>Chamado em</th>
                      <th style={{ padding: '8px 10px' }}>Como está</th><th style={{ padding: '8px 10px' }}>Corretor</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rel.ultimos.map(l => (
                      <tr key={l.id} onClick={() => openLead(l.id)} style={{ borderTop: '1px solid var(--line)', cursor: 'pointer' }}>
                        <td style={{ padding: '8px 10px', fontWeight: 600 }}>{l.nome || l.telefone}</td>
                        <td style={{ padding: '8px 10px', color: 'var(--muted)' }}>{dataBr(l.em)}</td>
                        <td style={{ padding: '8px 10px', color: STATUS[l.status]?.cor, fontWeight: 600 }}>{STATUS[l.status]?.t || l.status}</td>
                        <td style={{ padding: '8px 10px' }}>{l.corretor ? l.corretor + (l.coluna ? ' · ' + l.coluna : '') : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </div>

      <div style={{ columnWidth: 440, columnGap: 16 }}>
        <div style={card}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 14, fontWeight: 700 }}>
            <input type="checkbox" checked={cfg.reativarAtivo} onChange={e => set('reativarAtivo', e.target.checked)} />
            Reativação ligada
          </label>
          <p style={ajuda}>
            A IA chama sozinha as rebatidas paradas, <b>uma de cada vez, de 1 a 3 minutos entre uma e outra</b>, só enquanto a roleta está aberta e até 1 hora antes de ela fechar (seg a sex até 17h, sáb até 14h), pra quem responder ainda achar corretor online.
            Quem conversar e se qualificar vai pra <b>roleta normal</b> com a etiqueta <b>Reativado pela IA</b>. Quem não responder volta pro bolsão
            e só é chamado de novo depois de 90 dias. Quem pedir pra parar vai pra <b>Descadastrar</b>. A IA entende <b>texto e áudio</b>.
          </p>

          <label style={{ ...lbl, marginTop: 14 }}>Número do WhatsApp da reativação</label>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 14px', border: '1px solid var(--line)', borderRadius: 10, background: 'var(--bg)' }}>
            <IconeWhatsapp size={22} color={numeroSel?.status === 'conectada' ? '#25D366' : 'var(--muted)'} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 13.5, fontWeight: 700 }}>
                {numeroSel ? (numeroSel.rotulo || 'Reativação') : 'Nenhum número conectado'}
              </div>
              <div style={{ fontSize: 12, color: numeroSel && numeroSel.status !== 'conectada' ? 'var(--terra)' : 'var(--muted)', marginTop: 2 }}>
                {!numeroSel ? 'Conecte um chip só pra reativação lendo o QR code.'
                  : numeroSel.status === 'conectada' ? (numeroSel.numero ? '+' + numeroSel.numero + ' · conectado' : 'conectado')
                  : numeroSel.status === 'conectando' ? 'aguardando a leitura do QR code…' : 'desconectado: a reativação fica parada até reconectar'}
              </div>
            </div>
            {numeroSel?.status === 'conectada' ? (
              <button type="button" style={btnLeve} disabled={conectando} onClick={desconectarNumero}>Desconectar</button>
            ) : (
              <button type="button" disabled={conectando} onClick={conectarNumero}
                style={{ ...btnLeve, background: 'var(--terra)', color: '#fff', border: 'none', opacity: conectando ? 0.6 : 1 }}>
                {conectando ? 'Abrindo…' : numeroSel ? 'Reconectar' : 'Conectar número'}
              </button>
            )}
          </div>
          {outrosCentrais.length > 0 && (
            <select style={{ ...inp, marginTop: 8 }} value="" onChange={e => e.target.value && vincular(e.target.value)}>
              <option value="">Ou usar um número central já conectado…</option>
              {outrosCentrais.map(n => <option key={n.id} value={n.id}>{(n.rotulo || 'Número central') + (n.numero ? ' · ' + n.numero : '')}</option>)}
            </select>
          )}
          <p style={ajuda}>
            Use um <b>chip só pra isso</b>, separado dos WhatsApps dos corretores. Se ele for bloqueado, nenhum corretor é afetado.
            Esse número só faz a reativação: quem se qualificar vai pela roleta e o corretor continua a conversa pelo WhatsApp dele.
          </p>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 12, marginTop: 14 }}>
            <div>
              <label style={lbl}>Leads por dia</label>
              <input type="number" style={inp} min={1} max={200} value={cfg.reativarLimiteDia} onChange={e => set('reativarLimiteDia', Number(e.target.value))} />
            </div>
            <div>
              <label style={lbl}>Parado há (dias)</label>
              <input type="number" style={inp} min={1} max={365} value={cfg.reativarDiasParado} onChange={e => set('reativarDiasParado', Number(e.target.value))} />
            </div>

          </div>
          <p style={ajuda}>
            Comece com <b>30 por dia</b>. Depois de 1 ou 2 semanas sem bloqueio dá pra subir aos poucos. Só entram rebatidas sem nenhuma conversa
            nem movimentação nos últimos dias escolhidos, fora de Descadastrar e de "Já comprou". A ordem mistura antigos, médios e recentes.
          </p>
        </div>

        <div style={card}>
          <p style={{ ...lbl, fontSize: 12 }}>Quando o cliente para de responder</p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12 }}>
            <div>
              <label style={lbl}>1º lembrete depois de (h)</label>
              <input type="number" style={inp} min={1} max={72} value={cfg.reativarLembrete1Horas} onChange={e => set('reativarLembrete1Horas', Number(e.target.value))} />
            </div>
            <div>
              <label style={lbl}>2º lembrete depois de (h)</label>
              <input type="number" style={inp} min={1} max={120} value={cfg.reativarLembrete2Horas} onChange={e => set('reativarLembrete2Horas', Number(e.target.value))} />
            </div>
            <div>
              <label style={lbl}>Desiste depois de (h)</label>
              <input type="number" style={inp} min={6} max={168} value={cfg.reativarHorasResposta} onChange={e => set('reativarHorasResposta', Number(e.target.value))} />
            </div>
            <div>
              <label style={lbl}>Quem nunca respondeu</label>
              <select style={inp} value={cfg.reativarLembretesSemResposta} onChange={e => set('reativarLembretesSemResposta', Number(e.target.value))}>
                <option value={0}>Nenhum lembrete</option><option value={1}>1 lembrete</option><option value={2}>2 lembretes</option>
              </select>
            </div>
            <div>
              <label style={lbl}>Quem parou no meio</label>
              <select style={inp} value={cfg.reativarLembretesConversa} onChange={e => set('reativarLembretesConversa', Number(e.target.value))}>
                <option value={0}>Nenhum lembrete</option><option value={1}>1 lembrete</option><option value={2}>2 lembretes</option>
              </select>
            </div>
          </div>
          <p style={ajuda}>
            Os tempos contam da última mensagem. Exemplo com o padrão: o cliente ficou em silêncio → <b>4 h</b> depois a IA manda o 1º lembrete →
            mais <b>24 h</b> sem resposta, o 2º → mais <b>48 h</b> sem resposta, ele volta pro bolsão. A IA escreve cada lembrete olhando a conversa
            (retoma a pergunta que ficou sem resposta, sem repetir mensagem). Lembrete só sai no horário em que a reativação manda; se vencer à noite,
            sai na manhã seguinte. Se o cliente responder, a conversa continua normal e a contagem recomeça.
            Pra quem <b>nunca respondeu</b> o padrão é 1 lembrete: insistir com quem nunca falou é o que mais arrisca bloquear o chip.
          </p>
        </div>

        <div style={card}>
          <p style={{ ...lbl, fontSize: 12 }}>Primeira mensagem (a IA sorteia uma)</p>
          <p style={{ ...ajuda, marginTop: 0, marginBottom: 10 }}>
            Ter várias versões deixa a conversa mais natural e protege o número. Use <b>{'{nome}'}</b> (primeiro nome do cliente), <b>{'{agente}'}</b> e <b>{'{imobiliaria}'}</b>.
            Uma linha em branco separa em dois balões, como uma pessoa faria.
          </p>
          {cfg.reativarMensagens.map((m, i) => (
            <div key={i} style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
              <textarea style={{ ...inp, minHeight: 70, resize: 'vertical' }} value={m} onChange={e => setMsg(i, e.target.value)} />
              <button type="button" title="Remover" onClick={() => set('reativarMensagens', cfg.reativarMensagens.filter((_, j) => j !== i))}
                style={{ border: 'none', background: 'none', color: 'var(--muted)', alignSelf: 'flex-start', padding: 6 }}><Trash2 size={15} /></button>
            </div>
          ))}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {cfg.reativarMensagens.length < 10 && (
              <button type="button" style={btnLeve} onClick={() => set('reativarMensagens', [...cfg.reativarMensagens, ''])}><Plus size={14} /> Nova versão</button>
            )}
            <button type="button" style={btnLeve} onClick={() => set('reativarMensagens', [...dados.mensagensPadrao])}>Voltar às do sistema</button>
          </div>

          <label style={{ ...lbl, marginTop: 16 }}>Como sai a 1ª mensagem</label>
          <select style={inp} value={cfg.reativarAberturaModo} onChange={e => set('reativarAberturaModo', e.target.value as Config['reativarAberturaModo'])}>
            <option value="texto">Só o texto</option>
            <option value="foto_destaque">Foto do empreendimento em destaque + texto</option>
            <option value="arte">Imagem própria (arte, promoção) + texto</option>
          </select>
          {cfg.reativarAberturaModo === 'arte' && (
            <div style={{ marginTop: 10 }}>
              <FileUpload value={cfg.reativarImagemUrl} onChange={url => set('reativarImagemUrl', url)} accept="image/*" label="Enviar imagem" />
            </div>
          )}
          {cfg.reativarAberturaModo === 'foto_destaque' && !imovelSel && (
            <p style={{ ...ajuda, color: 'var(--terra)' }}>Escolha o empreendimento em destaque logo abaixo.</p>
          )}
          {(() => {
            const capa = cfg.reativarAberturaModo === 'arte' ? cfg.reativarImagemUrl : cfg.reativarAberturaModo === 'foto_destaque' ? imovelSel?.capa ?? null : null;
            if (!capa) return null;
            const exemplo = (cfg.reativarMensagens.find(m => m.trim()) ?? dados.mensagensPadrao[0] ?? '').split('{nome}').join('Maria');
            return (
              <div style={{ marginTop: 12, maxWidth: 280, background: '#d9fdd3', borderRadius: 10, padding: 4, boxShadow: '0 1px 2px rgba(0,0,0,.15)' }}>
                <img src={capa} alt="" style={{ width: '100%', maxHeight: 220, objectFit: 'cover', borderRadius: 8, display: 'block' }} />
                <p style={{ margin: '6px 6px 4px', fontSize: 13, color: '#111', whiteSpace: 'pre-wrap' }}>{exemplo}</p>
              </div>
            );
          })()}
          <p style={ajuda}>
            Com imagem, o texto vai como <b>legenda da foto</b>, num balão só: o cliente já vê de cara qual é o imóvel ou a promoção.
            Se a imagem falhar por algum motivo, a IA manda só o texto.
          </p>
        </div>

        <div style={card}>
          <p style={{ ...lbl, fontSize: 12 }}>Empreendimento em destaque (opcional)</p>
          <select style={inp} value={cfg.reativarImovelId ?? ''} onChange={e => set('reativarImovelId', e.target.value || null)}>
            <option value="">Nenhum: só a mensagem</option>
            {dados.imoveis.map(i => <option key={i.id} value={i.id}>{i.titulo + ' (' + i.fotos + ' foto' + (i.fotos === 1 ? '' : 's') + ')'}</option>)}
          </select>
          {imovelSel && (
            <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginTop: 10 }}>
              {imovelSel.capa && <img src={imovelSel.capa} alt="" style={{ width: 84, height: 60, objectFit: 'cover', borderRadius: 8 }} />}
              <div style={{ flex: 1 }}>
                <label style={lbl}>Fotos junto da 1ª mensagem</label>
                <input type="number" style={{ ...inp, width: 90 }} min={0} max={8} value={cfg.reativarFotosAbertura} onChange={e => set('reativarFotosAbertura', Number(e.target.value))} />
              </div>
            </div>
          )}
          <p style={ajuda}>
            Logo depois da primeira mensagem a IA manda as fotos e a ficha (preço, quartos, endereço) desse imóvel do catálogo, e fala dele na conversa se combinar com o cliente.
            Com 0 fotos, ela só conversa sobre ele. Cadastre e troque as fotos em <b>Imóveis</b>.
          </p>
        </div>

        <div style={card}>
          <p style={{ ...lbl, fontSize: 12 }}>Quando o lead vai pro corretor</p>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600, marginBottom: 10 }}>
            <input type="checkbox" checked={cfg.reativarMsgCorretorAtiva} onChange={e => set('reativarMsgCorretorAtiva', e.target.checked)} />
            Mandar uma apresentação pelo WhatsApp do corretor
          </label>
          {cfg.reativarMsgCorretorAtiva && (
            <>
              <textarea style={{ ...inp, minHeight: 80, resize: 'vertical' }} value={cfg.reativarMsgCorretor} onChange={e => set('reativarMsgCorretor', e.target.value)} />
              <button type="button" style={{ ...btnLeve, marginTop: 8 }} onClick={() => set('reativarMsgCorretor', dados.msgCorretorPadrao ?? '')}>Voltar ao texto do sistema</button>
            </>
          )}
          <p style={ajuda}>
            Quando a IA qualifica o cliente, o card vai pra coluna <b>IA REBATIDA</b> do Kanban (com o resumo da IA no topo) e cai pro corretor da vez
            na roleta. Na mesma hora sai essa mensagem <b>do número do corretor</b>: a conversa já aparece no WhatsApp dele, e o cliente sabe quem vai
            atender. Nesse caso o follow-up de "lead novo" não dispara (seria uma 2ª mensagem fora de contexto). Use <b>{'{nome}'}</b>, <b>{'{corretor}'}</b>,
            <b>{' {agente}'}</b>, <b>{'{imobiliaria}'}</b> e variações <b>{'{Oi|Olá}'}</b>. Se o WhatsApp do corretor estiver desconectado, ele recebe um aviso pra chamar o cliente.
          </p>
        </div>

        <div style={card}>
          <p style={{ ...lbl, fontSize: 12 }}>Como a IA deve conversar na reativação</p>
          <textarea style={{ ...inp, minHeight: 140, resize: 'vertical' }} value={cfg.reativarPrompt} onChange={e => set('reativarPrompt', e.target.value)}
            placeholder={'Ex.: Fale como uma corretora simpática de Belém, bem informal. Se a pessoa perguntar de entrada, diga que temos opções com entrada facilitada pelo Minha Casa Minha Vida. Não fale de valores exatos; o corretor passa. Se ela já comprou, dê os parabéns e encerre.'} />
          <p style={ajuda}>
            O sistema já avisa a IA de que é um <b>contato antigo</b> e pede pra ela ser curta, natural e fazer uma pergunta por vez. Aqui você coloca o jeito da imobiliária:
            promoções, o que pode ou não falar, como tratar quem já comprou. Isso vale junto com as instruções da aba Configuração.
          </p>
        </div>

        <div style={card}>
          <p style={{ ...lbl, fontSize: 12 }}>O que a IA pergunta na reativação</p>
          {cfg.reativarPerguntas.length === 0 ? (
            <p style={{ ...ajuda, marginTop: 0 }}>Usando as <b>mesmas perguntas do agente</b> (aba Configuração). Se quiser perguntas diferentes pra quem está voltando, monte aqui.</p>
          ) : cfg.reativarPerguntas.map((p, i) => (
            <div key={i} style={{ border: '1px solid var(--line)', borderRadius: 10, padding: 10, marginBottom: 8 }}>
              <div style={{ display: 'flex', gap: 8 }}>
                <input style={inp} value={p.rotulo} placeholder="Nome (ex.: Ainda procura?)" onChange={e => setPerg(i, { rotulo: e.target.value })} />
                <button type="button" title="Remover" onClick={() => set('reativarPerguntas', cfg.reativarPerguntas.filter((_, j) => j !== i))}
                  style={{ border: 'none', background: 'none', color: 'var(--muted)', padding: 6 }}><Trash2 size={15} /></button>
              </div>
              <input style={{ ...inp, marginTop: 6 }} value={p.pergunta} placeholder="O que a IA precisa descobrir" onChange={e => setPerg(i, { pergunta: e.target.value })} />
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, marginTop: 6 }}>
                <input type="checkbox" checked={p.obrigatoria} onChange={e => setPerg(i, { obrigatoria: e.target.checked })} /> Obrigatória antes de passar pro corretor
              </label>
            </div>
          ))}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 4 }}>
            <button type="button" style={btnLeve} onClick={() => set('reativarPerguntas', [...cfg.reativarPerguntas, { rotulo: '', pergunta: '', obrigatoria: false }])}><Plus size={14} /> Nova pergunta</button>
            {cfg.reativarPerguntas.length === 0
              ? <button type="button" style={btnLeve} onClick={copiarPerguntasDoAgente}>Copiar as do agente pra editar</button>
              : <button type="button" style={btnLeve} onClick={() => set('reativarPerguntas', [])}>Usar as do agente</button>}
          </div>
        </div>
      </div>

      <div style={{
        position: 'sticky', bottom: 0, zIndex: 5, display: 'flex', justifyContent: 'flex-end', gap: 12, alignItems: 'center',
        padding: '12px 0', background: 'var(--bg)', borderTop: '1px solid var(--line)',
      }}>
        <span style={{ fontSize: 12, color: 'var(--muted)' }}>As mudanças só valem depois de salvar.</span>
        <button onClick={salvar} disabled={salvando} style={{ padding: '11px 26px', border: 'none', borderRadius: 8, background: 'var(--terra)', color: '#fff', fontSize: 13.5, fontWeight: 600, opacity: salvando ? 0.6 : 1 }}>
          {salvando ? 'Salvando…' : 'Salvar'}
        </button>
      </div>
      {qrPara && <QrWhatsappModal sessaoId={qrPara} onClose={() => { setQrPara(null); carregar(); }} />}
    </>
  );
}
