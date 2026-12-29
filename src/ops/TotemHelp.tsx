/** Visitante sozinho no totem: chama uma pessoa. Só aparece com a Entrada sem porteiro ligada. Nada aqui abre passagem.
 *  O telefone é texto, não link: no modo quiosque um link de chamada tiraria o aparelho da tela. */
import React, { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Alert, Button, Field, Input, Select } from '../components/ui';
import type { Row } from './kit';

const Assist = lazy(() => import('./e75/rotina').then((m) => ({ default: m.TotemAssist })));
type Props = { plan: Row; call: (action: string, body?: Row) => Promise<any>; units: { id: string; name: string }[] };
/** Com a Ajuda com retorno ligada, o pedido ganha protocolo e prazo. Sem ela, vale a chamada de contingência de sempre. */
export function TotemHelp(p: Props) { return p.plan.assist ? <Suspense fallback={null}><Assist {...p} /></Suspense> : <TotemCall {...p} />; }

function TotemCall({ plan, call, units }: { plan: Row; call: (action: string, body?: Row) => Promise<any>; units: { id: string; name: string }[] }) {
  const [open, setOpen] = useState(false), [d, set] = useState<Row>({ situation: 'sem_celular' }), [c, setC] = useState<Row | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(false), ask = useRef(call); ask.current = call;
  useEffect(() => { if (!c?.id || c.state !== 'chamando') return; const i = setInterval(() => void ask.current('help', { step: 'status', id: c.id }).then(setC).catch(() => setError('Sem conexão. Use o telefone de contingência.')), 5000); return () => clearInterval(i); }, [c?.id, c?.state]);
  const start = async (e: React.FormEvent) => { e.preventDefault(); setBusy(true); setError(''); try { setC(await call('help', { step: 'start', visitor: d.visitor, unitId: d.unit || null, situation: d.situation })); } catch (x: any) { setError(x.message); } finally { setBusy(false); } };
  const phone = plan.phone && <p className="text-base">Telefone: <strong>{plan.phone}</strong></p>;
  return <section className="border-t border-line pt-4 space-y-3" aria-label="Atendimento">{!open ? <Button type="button" variant="secondary" className="w-full min-h-12" onClick={() => setOpen(true)}>Preciso de atendimento</Button> : c ? <div className="space-y-3"><p role="status" aria-live="polite" className="text-lg font-semibold">{c.message}</p>{phone}<Button type="button" variant="ghost" onClick={() => { setC(null); setOpen(false); set({ situation: 'sem_celular' }); }}>Encerrar</Button></div> : <form onSubmit={start} className="space-y-3"><h2 className="font-semibold text-lg">Chamar uma pessoa</h2>{plan.human_hours && <p>Atendimento humano: {plan.human_hours}</p>}{plan.accessible && <p>{plan.accessible}</p>}{phone}
    <Field label="Seu nome"><Input required minLength={2} maxLength={120} value={d.visitor || ''} onChange={(e) => set({ ...d, visitor: e.target.value })} /></Field><Field label="Unidade que vai visitar (opcional)"><Select value={d.unit || ''} onChange={(e) => set({ ...d, unit: e.target.value })}><option value="">Não sei</option>{units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select></Field><Field label="O que aconteceu"><Select value={d.situation} onChange={(e) => set({ ...d, situation: e.target.value })}><option value="sem_celular">Estou sem celular</option><option value="sem_resposta">Ninguém atende</option><option value="entrega">Vim entregar</option><option value="equipamento">O equipamento não funciona</option><option value="outro">Outro</option></Select></Field>
    {d.situation === 'entrega' && plan.parcels && <Alert>{plan.parcels}</Alert>}<div className="flex gap-2"><Button type="submit" loading={busy}>Chamar</Button><Button type="button" variant="ghost" onClick={() => setOpen(false)}>Voltar</Button></div></form>}{error && <Alert tone="danger">{error}</Alert>}</section>;
}
