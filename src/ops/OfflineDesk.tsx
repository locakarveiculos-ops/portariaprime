/** Mesa de contingência: anotações cifradas no aparelho e procedimentos guardados. Não abre porta, não paga, não vota e não usa QR. */
import React, { useCallback, useEffect, useState } from 'react';
import { Printer } from 'lucide-react';
import { Alert, Badge, Button, Card, Field, inputCls, Select } from '../components/ui';
import { friendly } from '../lib/api';
import { addNote, Desk, dropNotes, Kept, NOTE_KINDS, readKept } from './offline';
import { Row, tools } from './kit';

export function useKept(user: string, tenant: string) {
  const [kept, set] = useState<Kept | null>(null);
  const reload = useCallback(async () => { try { set(await readKept(user, tenant)); } catch { set({ notes: [], guide: null, guide_at: null }); } }, [user, tenant]);
  useEffect(() => { set(null); void reload(); }, [reload]);
  return { kept, reload };
}

export function Notes({ user, tenant, tz, kept, reload, units }: { user: string; tenant: string; tz: string; kept: Kept; reload: () => Promise<void>; units: Row[] }) {
  const [kind, setKind] = useState('ocorrencia'), [body, setBody] = useState(''), [unit, setUnit] = useState(''), [error, setError] = useState(''), [saved, setSaved] = useState(false), x = tools(tz);
  const save = async (e: React.FormEvent) => { e.preventDefault(); setError(''); setSaved(false); try { if (body.trim().length < 3) throw new Error('Escreva o que aconteceu.'); await addNote(user, tenant, { kind, body: body.trim().slice(0, 1000), unit_id: unit || undefined }); setBody(''); setUnit(''); setSaved(true); await reload(); } catch (er) { setError(friendly(er)); } };
  return <Card className="space-y-3"><h2 className="font-semibold">Anotar sem internet</h2><p className="text-sm text-muted">Fica protegido neste aparelho e segue para conferência quando a conexão voltar. Abertura de portão, pagamento, voto e QR não entram aqui.</p>
    <form onSubmit={save} className="space-y-3"><div className="grid sm:grid-cols-2 gap-3"><Field label="Tipo"><Select value={kind} onChange={(e) => setKind(e.target.value)}>{NOTE_KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></Field><Field label="Unidade (opcional)"><Select value={unit} onChange={(e) => setUnit(e.target.value)}><option value="">Nenhuma</option>{units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select></Field></div>
      <Field label="O que aconteceu"><textarea rows={3} maxLength={1000} className={inputCls + ' py-2'} value={body} onChange={(e) => setBody(e.target.value)} /></Field>{error && <Alert tone="danger">{error}</Alert>}{saved && <p role="status" className="text-sm text-success">Anotação guardada neste aparelho.</p>}<Button type="submit">Guardar anotação</Button></form>
    <h3 className="font-semibold text-sm">Neste aparelho ({kept.notes.length})</h3>{!kept.notes.length ? <p className="text-sm text-muted">Nenhuma anotação esperando.</p> : <ul className="space-y-2">{kept.notes.map((n) => <li key={n.id} className="rounded-xl border border-line p-3 text-sm space-y-1"><div className="flex flex-wrap justify-between gap-2"><strong>{NOTE_KINDS.find(([k]) => k === n.kind)?.[1]}</strong><Badge tone={n.refused ? 'danger' : 'warning'}>{n.refused ? 'Recusada' : 'Esperando envio'}</Badge></div><p className="whitespace-pre-wrap break-words">{n.body}</p><p className="text-muted">{x.when(n.taken_at)}{n.refused ? ` · ${n.refused}` : ''}</p>{n.refused && <Button variant="ghost" className="text-danger" onClick={async () => { await dropNotes(user, tenant, [n.id]); await reload(); }}>Apagar do aparelho</Button>}</li>)}</ul>}</Card>;
}

/** Folha para imprimir e deixar na guarita: vale sem internet, sem energia e sem o sistema. */
export function Guide({ guide, name, at, tz }: { guide: Row; name: string; at?: string | null; tz: string }) {
  const x = tools(tz), f = guide.fallback;
  return <Card className="space-y-3"><div className="flex flex-wrap justify-between gap-2"><h2 className="font-semibold">Procedimentos e contatos</h2><Button variant="secondary" onClick={() => window.print()}><Printer className="w-4 h-4" aria-hidden /> Imprimir para a guarita</Button></div>
    <div className="print-area space-y-4 text-sm"><h3 className="font-semibold text-lg">{name}</h3><p>Sem internet ou energia: use os controles locais dos portões, o interfone e estes contatos. As saídas de emergência não dependem deste sistema.</p>
      {(f?.phone || f?.local || f?.accessible) && <section><h4 className="font-semibold">Atendimento humano</h4><p>{f.phone ? `Telefone: ${f.phone}` : ''}</p><p className="whitespace-pre-wrap">{f.local}</p>{f.parcels && <p className="whitespace-pre-wrap">Encomendas: {f.parcels}</p>}{f.accessible && <p className="whitespace-pre-wrap">Atendimento acessível: {f.accessible}</p>}</section>}
      <section><h4 className="font-semibold">Plantão</h4>{guide.duty?.length ? <ul className="list-disc pl-5">{guide.duty.map((d: Row, i: number) => <li key={i}>{d.name}{d.phone ? `: ${d.phone}` : ''}{d.window ? ` (${d.window})` : ''}</li>)}</ul> : <p>Sem escala cadastrada. Avise a administração.</p>}</section>
      {guide.procedures?.length ? guide.procedures.map((p: Row) => <section key={p.id || p.title} className="break-inside-avoid"><h4 className="font-semibold">{p.title}</h4><p className="whitespace-pre-wrap">{p.steps}</p></section>) : <p>Nenhum procedimento cadastrado.</p>}
      <section className="hidden print:block"><h4 className="font-semibold">Anotações à mão</h4><table className="w-full border-collapse text-left"><thead><tr>{['Hora', 'Tipo', 'Unidade', 'O que aconteceu', 'Quem'].map((h) => <th key={h} className="border border-line p-2">{h}</th>)}</tr></thead><tbody>{[1, 2, 3, 4, 5, 6].map((i) => <tr key={i}>{[1, 2, 3, 4, 5].map((j) => <td key={j} className="border border-line p-4" />)}</tr>)}</tbody></table></section>{at && <p className="text-muted">Cópia de {x.when(at)}.</p>}</div></Card>;
}

export default function OfflineDesk({ desk }: { desk: Desk }) {
  const { kept, reload } = useKept(desk.user, desk.tenant);
  return <main className="max-w-3xl mx-auto px-4 py-6 space-y-4"><h1 className="text-2xl font-semibold">Modo de contingência</h1><Alert tone="warning">Sem conexão com o servidor. {desk.name}: consultas, liberações e retiradas pelo sistema estão suspensas. Use os controles locais e anote abaixo.</Alert>
    <Button variant="secondary" onClick={() => location.reload()}>Tentar reconectar</Button>{kept && <><Notes user={desk.user} tenant={desk.tenant} tz={desk.timezone} kept={kept} reload={reload} units={kept.guide?.units || []} />{kept.guide ? <Guide guide={kept.guide} name={desk.name} at={kept.guide_at} tz={desk.timezone} /> : <Alert>A cópia dos procedimentos venceu. Use a folha impressa da guarita.</Alert>}</>}</main>;
}
