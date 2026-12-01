import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAppStore } from '../store/appStore';

/** Faixa vermelha no topo quando o WhatsApp está desconectado (dono 01/12). O corretor vê o próprio
 *  número; dono/gerente veem todos os desconectados da equipe. Atualiza na hora pelo socket
 *  (sessao:mudou) e, por garantia, a cada 2 min. Além da faixa, o servidor manda notificação no sino
 *  (e push) quando o número fica 5 min fora. */
export function WhatsappAlerta() {
  const token = useAppStore(s => s.token);
  const alertas = useAppStore(s => s.alertasWhatsapp);
  const fetchAlertas = useAppStore(s => s.fetchAlertasWhatsapp);
  const navigate = useNavigate();

  useEffect(() => {
    if (!token) return;
    fetchAlertas();
    const t = setInterval(fetchAlertas, 2 * 60 * 1000);
    return () => clearInterval(t);
  }, [token, fetchAlertas]);

  if (!alertas.length) return null;
  const meu = alertas.find(a => a.proprio);
  const outros = alertas.filter(a => !a.proprio);
  const conectando = meu?.status === 'conectando';

  return (
    <div role="alert" style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', padding: '10px 34px', background: 'rgba(220,38,38,.10)', borderBottom: '1px solid #DC2626', color: 'var(--ink)' }}>
      <span style={{ fontWeight: 800, color: '#DC2626', fontSize: 15 }}>⚠</span>
      <span style={{ flex: 1, minWidth: 220, fontSize: 13, lineHeight: 1.5 }}>
        {meu && (
          <>
            <strong style={{ color: '#B91C1C' }}>Atenção: seu WhatsApp está {conectando ? 'aguardando a leitura do QR code' : 'desconectado'}.</strong>{' '}
            Mensagens e follow-up não estão saindo pelo seu número. Clique em Reconectar e leia o QR code.
          </>
        )}
        {outros.length > 0 && (
          <span style={{ display: meu ? 'block' : 'inline', marginTop: meu ? 3 : 0 }}>
            <strong style={{ color: '#B91C1C' }}>WhatsApp desconectado:</strong> {outros.map(o => o.nome).join(', ')}.
            {!meu && ' Mensagens e follow-up não estão saindo por esse(s) número(s).'}
          </span>
        )}
      </span>
      <button onClick={() => navigate('/integracoes')} style={{ padding: '7px 14px', border: 'none', borderRadius: 7, background: '#DC2626', color: '#fff', fontSize: 12.5, fontWeight: 600, flex: 'none' }}>
        {meu ? 'Reconectar' : 'Ver conexões'}
      </button>
    </div>
  );
}
