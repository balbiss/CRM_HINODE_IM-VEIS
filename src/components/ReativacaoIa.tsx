import { useEffect, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { useAppStore } from '../store/appStore';
import { apiFetch } from '../lib/api';

/* Aba "Reativar Rebatidas" do Agente de IA: a IA chama sozinha, devagar e por um número separado,
 * os leads parados no bolsão. Backend: lib/reativacao.ts + /api/agente-ia/reativacao. */

type Pergunta = { chave?: string; rotulo: string; pergunta: string; obrigatoria: boolean; opcoes?: string[] };
type Config = {
  reativarAtivo: boolean; reativarLimiteDia: number; reativarSessaoId: string | null; reativarDiasParado: number;
  reativarHorasResposta: number; reativarMensagens: string[]; reativarPrompt: string; reativarPerguntas: Pergunta[];
  reativarImovelId: string | null; reativarFotosAbertura: number;
};
type Numero = { id: string; rotulo: string | null; numero: string | null; status: string };
type Imovel = { id: string; titulo: string; fotos: number; capa: string | null };
type Resposta = { agenteAtivo: boolean; config: Config | null; mensagensPadrao: string[]; numeros: Numero[]; imoveis: Imovel[] };
type Relatorio = {
  hoje: number; elegiveis: number; chamados: number; aguardando: number; conversando: number; responderam: number; roleta: number;
  avancaram: number; semInteresse: number; semResposta: number; descadastrou: number; semWhatsapp: number;
  ultimos: { id: string; nome: string; telefone: string; status: string; em: string; corretor: string | null; coluna: string | null }[];
};

const STATUS: Record<string, { t: string; cor: string }> = {
  aguardando: { t: 'Esperando resposta', cor: 'var(--muted)' },
  respondeu: { t: 'Conversando com a IA', cor: 'var(--terra)' },
  roleta: { t: 'Foi pra roleta', cor: 'var(--olive)' },
  sem_interesse: { t: 'Sem interesse', cor: 'var(--muted)' },
  desqualificado: { t: 'Desqualificado', cor: 'var(--muted)' },
  sem_resposta: { t: 'Não respondeu', cor: 'var(--muted)' },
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

  const carregar = () => apiFetch<Resposta>('/api/agente-ia/reativacao', token).then(r => {
    setDados(r);
    setCfg(r.config ?? { ...PADRAO, reativarMensagens: r.mensagensPadrao });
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
      {!dados.agenteAtivo && (
        <div style={{ ...card, borderColor: 'var(--terra)', background: 'var(--terraSoft)' }}>
          <p style={{ margin: 0, fontSize: 13, lineHeight: 1.6 }}>
            O <b>Agente de IA está desligado</b>. A reativação usa o mesmo agente (a mesma chave da OpenAI), então ligue ele na aba <b>Configuração</b> primeiro.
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
              <Numero titulo="Não responderam" valor={rel.semResposta} />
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
          <select style={inp} value={cfg.reativarSessaoId ?? ''} onChange={e => set('reativarSessaoId', e.target.value || null)}>
            <option value="">Escolha…</option>
            {dados.numeros.map(n => (
              <option key={n.id} value={n.id}>{(n.rotulo || 'Número central') + (n.numero ? ' · ' + n.numero : '') + (n.status === 'conectada' ? '' : ' (desconectado)')}</option>
            ))}
          </select>
          <p style={ajuda}>
            Use um <b>chip só pra isso</b> (conecte em Integrações → WhatsApp, com o nome "Reativação"). Se esse número for bloqueado, o número principal continua funcionando.
            Esse número fica reservado: a roleta e a IA do dia a dia não usam ele.
          </p>
          {numeroSel && numeroSel.status !== 'conectada' && (
            <p style={{ ...ajuda, color: 'var(--terra)', fontWeight: 600 }}>Esse número está desconectado: a reativação fica parada até reconectar.</p>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 12, marginTop: 14 }}>
            <div>
              <label style={lbl}>Leads por dia</label>
              <input type="number" style={inp} min={1} max={200} value={cfg.reativarLimiteDia} onChange={e => set('reativarLimiteDia', Number(e.target.value))} />
            </div>
            <div>
              <label style={lbl}>Parado há (dias)</label>
              <input type="number" style={inp} min={1} max={365} value={cfg.reativarDiasParado} onChange={e => set('reativarDiasParado', Number(e.target.value))} />
            </div>
            <div>
              <label style={lbl}>Esperar resposta (h)</label>
              <input type="number" style={inp} min={6} max={168} value={cfg.reativarHorasResposta} onChange={e => set('reativarHorasResposta', Number(e.target.value))} />
            </div>
          </div>
          <p style={ajuda}>
            Comece com <b>30 por dia</b>. Depois de 1 ou 2 semanas sem bloqueio dá pra subir aos poucos. Só entram rebatidas sem nenhuma conversa
            nem movimentação nos últimos dias escolhidos, fora de Descadastrar e de "Já comprou". A ordem mistura antigos, médios e recentes.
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
    </>
  );
}
