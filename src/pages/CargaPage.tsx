/**
 * /carga#ficha · link público de UMA carga. O motorista informa a previsão de chegada e vê só o próprio atendimento.
 * A ficha fica depois do #: o navegador não a envia ao servidor nem a outros sites. Vai uma vez no corpo do pedido.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { PortariaPrimeLogo } from '../components/Brand';
import { Alert, Button, Card, Field, Input, Spinner } from '../components/ui';

export type Send = (action: 'peek' | 'eta', data?: { eta_at: string; request: string }) => Promise<Record<string, any>>;
const OVER: Record<string, string> = { invalid: 'Link inválido. Confira se ele foi copiado por inteiro.', revoked: 'Este link foi cancelado. Peça um novo à portaria.', expired: 'Este link venceu. Peça um novo à portaria.', closed: 'Este agendamento foi encerrado. Fale com a portaria.' };
const CARGO: Record<string, string> = { agendada: 'Aguardando chegada', atrasada: 'Atrasada', chegou: 'Chegada registrada', sem_documento: 'Aguardando a portaria', na_doca: 'Em atendimento', concluida: 'Concluída' };
/** "2027-01-05T14:30" no horário do local -> instante. Duas passadas acertam a virada de horário de verão. */
function instant(local: string, timeZone: string) {
  const base = Date.parse(local + ':00Z'), shown = (t: number) => Date.parse(new Date(t).toLocaleString('sv-SE', { timeZone }).replace(' ', 'T') + 'Z');
  let t = base - (shown(base) - base); t = base - (shown(t) - t); return new Date(t).toISOString();
}

const fresh = (eta_at: string) => ({ eta_at, request: crypto.randomUUID() });

export function CargoCard({ send }: { send: Send }) {
  const [v, setV] = useState<Record<string, any> | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(false), [done, setDone] = useState(''), [when, setWhen] = useState('');
  const [pending, setPending] = useState<{ eta_at: string; request: string } | null>(null);      // reenviar usa a mesma chave: rede ruim não grava duas vezes
  const load = useCallback(async () => { try { setV(await send('peek')); setError(''); } catch (e) { setError((e as Error).message); } }, [send]);
  useEffect(() => { void load(); const i = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, 60000); return () => clearInterval(i); }, [load]);
  const tz = v?.timezone || 'America/Sao_Paulo', show = (s?: string) => (s ? new Date(s).toLocaleString('pt-BR', { timeZone: tz, dateStyle: 'short', timeStyle: 'short' }) : 'sem previsão');
  const over = v && Object.keys(OVER).find((k) => v[k]);
  const save = async (p: { eta_at: string; request: string }) => {
    if (busy) return; setBusy(true); setError(''); setDone(''); setPending(p);
    try { const r = await send('eta', p); setPending(null); setV(r); setWhen(''); if (r.ok) setDone(`Previsão informada: ${new Date(r.eta_at).toLocaleString('pt-BR', { timeZone: r.timezone, dateStyle: 'short', timeStyle: 'short' })}.`); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  if (over) return <Alert tone="warning">{OVER[over]}</Alert>;
  if (!v) return error ? <div className="space-y-3"><Alert tone="danger">{error}</Alert><Button onClick={() => void load()}>Tentar novamente</Button></div> : <Spinner />;
  return <div className="space-y-4">
    <Card className="space-y-3"><div><h2 className="text-lg font-semibold">{v.dock}</h2><p className="text-sm text-muted">{v.place}</p></div>
      <dl className="grid gap-2 text-sm sm:grid-cols-2">{([['Horário reservado', `${show(v.starts_at)} a ${show(v.ends_at)}`], ['Situação', CARGO[v.cargo] || v.cargo], ['Sua previsão', show(v.eta_at)], ['Atendimento estimado', v.est_start ? show(v.est_start) : 'Aparece perto do horário'], ['Última atualização', show(v.updated_at)]] as const).map(([l, x]) => <div key={l}><dt className="text-muted">{l}</dt><dd className="font-semibold">{x}</dd></div>)}</dl>
      <p className="text-sm">A estimativa pode mudar. A entrada depende da portaria, que confere a carga e o documento.</p></Card>
    {v.can_update && <Card className="space-y-4"><h2 className="text-lg font-semibold">Quando você chega?</h2>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Chego em">{[[15, '15 min'], [30, '30 min'], [60, '1 hora'], [120, '2 horas']].map(([m, l]) => <Button key={m} type="button" variant="secondary" disabled={busy} onClick={() => void save(fresh(new Date(Date.now() + Number(m) * 60000).toISOString()))}>{l}</Button>)}</div>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (when) void save(fresh(instant(when, tz))); }}><Field label="Ou informe o dia e a hora" hint="No horário do local de entrega."><Input type="datetime-local" required value={when} onChange={(e) => setWhen(e.target.value)} /></Field><Button type="submit" loading={busy} className="w-full">Informar previsão</Button></form>
    </Card>}
    <div aria-live="polite" className="space-y-3">{done && <Alert tone="success">{done}</Alert>}{error && <Alert tone="danger">{error} Se continuar, ligue para a portaria.</Alert>}{error && pending && <Button variant="secondary" loading={busy} onClick={() => void save(pending)}>Tentar de novo</Button>}</div>
  </div>;
}

export default function CargaPage() {
  const [token] = useState(() => location.hash.slice(1).trim());
  const send = useCallback<Send>(async (action, data) => {
    if (!/^[0-9a-f]{64}$/.test(token)) return { invalid: true };
    let r: Response; try { r = await fetch('/api/public/dock-link', { method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store', referrerPolicy: 'no-referrer', body: JSON.stringify({ token, action, ...data }) }); } catch { throw new Error('Sem conexão agora. Tente de novo.'); }
    const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || 'Não foi possível atualizar agora.'); return d;
  }, [token]);
  useEffect(() => { document.title = 'Minha entrega · Portaria Prime'; }, []);
  return <main className="min-h-dvh bg-bg text-text px-4 py-8"><div className="max-w-lg mx-auto space-y-5"><PortariaPrimeLogo /><h1 className="text-2xl font-semibold">Minha entrega</h1><CargoCard send={send} /></div></main>;
}
