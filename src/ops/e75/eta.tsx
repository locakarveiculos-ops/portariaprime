/** Estou chegando (A2) no aplicativo do morador. Desligado: nenhuma consulta e nada na tela. Nunca mostra o local de guarda. */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Footprints } from 'lucide-react';
import { Alert, Button } from '../../components/ui';
import { friendly, newKey, rpc } from '../../lib/api';
import { useRefreshWhileVisible, useTenant } from '../../lib/tenant';

export interface EtaRequest { id: string; unit_id: string; state: 'pedido' | 'aceito'; eta_at: string; expires_at: string; ready: boolean; packages: string[] }
interface EtaView { requests: EtaRequest[]; available: { id: string }[] }
export interface Eta { view: EtaView | null; reload: () => Promise<void> }

/** Um estado para a tela toda: vários cartões, uma consulta. */
export function useEta(): Eta | null {
  const t = useTenant(), on = t.hasModule('pickup_eta') && t.link.role === 'morador', tenant = t.tenant.id, [view, setView] = useState<EtaView | null>(null), gen = useRef(0);
  const reload = useCallback(async () => {
    if (!on) return;
    const g = ++gen.current;
    try { const v = await rpc<EtaView>('ops_view', { p_tenant: tenant, p_area: 'pickup_eta', p_args: {} }); if (g === gen.current) setView(v); } catch { if (g === gen.current) setView(null); }
  }, [on, tenant]);
  useEffect(() => { setView(null); void reload(); return () => { gen.current++; }; }, [reload]);
  useRefreshWhileVisible(reload, 20000);
  return on ? { view, reload } : null;
}

export function EtaAction({ pkg, eta }: { pkg: string; eta: Eta }) {
  const t = useTenant(), [busy, setBusy] = useState(false), [error, setError] = useState(''), request = useRef(newKey());
  const mine = eta.view?.requests.find((r) => r.packages.includes(pkg)), can = eta.view?.available.some((p) => p.id === pkg);
  const send = async (action: 'request' | 'give_up', data: Record<string, unknown>) => {
    setBusy(true); setError('');
    try { await rpc('ops_do', { p_tenant: t.tenant.id, p_area: 'pickup_eta', p_action: action, p_request: request.current, p_data: data }); request.current = newKey(); } catch (e) { setError(friendly(e)); } finally { await eta.reload(); setBusy(false); }
  };
  const hour = (iso: string) => new Date(iso).toLocaleTimeString('pt-BR', { timeZone: t.tenant.timezone, hour: '2-digit', minute: '2-digit' });
  if (!mine && !can && !error) return null;
  return <div className="w-full space-y-2" data-eta>
    {mine ? <div role="status" className="rounded-xl border border-line bg-surface-2 p-3 text-sm space-y-1"><p className="font-semibold">{mine.ready ? 'Separada para você' : mine.state === 'aceito' ? 'A portaria está separando' : 'Portaria avisada'}</p><p>Chegue até {hour(mine.expires_at)}. Leve o QR de retirada ou um documento.</p><Button type="button" variant="ghost" className="px-2" loading={busy} onClick={() => send('give_up', { id: mine.id })}>Não vou mais agora</Button></div>
      : can && <Button type="button" variant="secondary" className="w-full" loading={busy} onClick={() => send('request', { packages: [pkg], minutes: '10' })}><Footprints className="w-4 h-4" aria-hidden /> Vou retirar em 10 min</Button>}
    {error && <Alert tone="warning">{error}</Alert>}
  </div>;
}
