import React, { useEffect, useState } from 'react';
import { friendly, rpc } from '../../lib/api';
import { Alert, Badge, Button, Card, Field, Input, Spinner } from '../../components/ui';

type Provider = 'asaas' | 'infinitepay';
interface Config { enabled: Provider[]; default: Provider | null }
const NAME: Record<Provider, string> = { asaas: 'Asaas', infinitepay: 'InfinitePay' };

/**
 * Meios de pagamento da assinatura dos condomínios. Ligar/desligar e escolher o padrão exige a capacidade
 * 'billing_providers_manage' (owner e finance), motivo e MFA quando cadastrado. Vale para checkouts NOVOS;
 * pedidos já pagos não mudam. O servidor ainda exige a chave configurada para o meio receber.
 */
export default function BillingProvidersPanel({ canManage }: { canManage: boolean }) {
  const [config, setConfig] = useState<Config | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { rpc<Config>('billing_provider_config').then(setConfig).catch((e) => setError(friendly(e))); }, []);

  const change = async (provider: Provider, enabled: boolean, isDefault: boolean, label: string) => {
    if (busy) return;
    if (reason.trim().length < 10) { setError('Informe o motivo (mínimo 10 caracteres).'); return; }
    if (!confirm(`${label}? Vale para os próximos pagamentos dos condomínios.`)) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const next = await rpc<Config>('platform_set_billing_provider', { p_provider: provider, p_enabled: enabled, p_default: isDefault, p_reason: reason.trim() });
      setConfig(next); setReason(''); setNotice(`${label}: feito.`);
    } catch (e) { setError(friendly(e)); } finally { setBusy(false); }
  };

  return <Card className="space-y-4" data-tour="platform-billing-providers">
    <div className="space-y-1">
      <h2 className="font-semibold">Recebimento das assinaturas</h2>
      <p className="text-sm text-muted">Define por onde os condomínios pagam a assinatura. Vale para os próximos pagamentos; pedidos já pagos não mudam. Chaves e segredos continuam fora deste painel.</p>
    </div>
    {error && <Alert tone="danger">{error}</Alert>}{notice && <Alert tone="success">{notice}</Alert>}
    {!config ? (!error && <Spinner />) : <>
      <ul className="space-y-3">
        {(['asaas', 'infinitepay'] as Provider[]).map((p) => {
          const on = config.enabled.includes(p), def = config.default === p;
          return <li key={p} className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-3">
            <div className="flex items-center gap-2">
              <span className="font-medium">{NAME[p]}</span>
              <Badge tone={on ? 'success' : 'neutral'}>{on ? 'Recebendo' : 'Desligado'}</Badge>
              {def && <Badge tone="accent">Padrão</Badge>}
            </div>
            {canManage && <div className="flex flex-wrap gap-2">
              {on
                ? <Button variant="secondary" disabled={busy || config.enabled.length === 1} onClick={() => change(p, false, false, `Desligar ${NAME[p]}`)}>Desligar</Button>
                : <Button variant="secondary" disabled={busy} onClick={() => change(p, true, false, `Ligar ${NAME[p]}`)}>Ligar</Button>}
              {on && !def && <Button variant="ghost" disabled={busy} onClick={() => change(p, true, true, `Tornar ${NAME[p]} o padrão`)}>Tornar padrão</Button>}
            </div>}
          </li>;
        })}
      </ul>
      {config.enabled.length === 1 && canManage && <p className="text-xs text-muted">Pelo menos um meio precisa ficar ligado.</p>}
      {canManage
        ? <Field label="Motivo da alteração" hint="Fica registrado na auditoria."><Input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="Ex.: concentrar recebimentos no Asaas" /></Field>
        : <Alert>Somente owner ou financeiro alteram os meios de pagamento.</Alert>}
    </>}
  </Card>;
}
