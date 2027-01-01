import React, { useEffect, useRef, useState } from 'react';
import { friendly, newKey, rpc } from '../../lib/api';
import { dateTime } from '../../lib/format';
import { Alert, Badge, Button, Field, Input, Spinner } from '../../components/ui';
import { MODULE_INFO } from './module-info';

export type ItemState = 'pendente' | 'feito' | 'igual' | 'falhou' | 'bloqueado' | 'conflito' | 'cancelado';
interface Snapshot { enabled: boolean; valid_until: string | null; limits: Record<string, unknown>; version: number }
export interface Operation {
  id: string; tenant_id: string; kind: 'mudanca' | 'reversao'; reverts: string | null; reverted_by: string | null; reason: string; state: 'aberta' | 'concluida' | 'parcial' | 'encerrada'; by: string; created_at: string; finished_at: string | null;
  items: { module: string; name: string; enabled: boolean; state: ItemState; error: string | null; before: Snapshot | null; after: Snapshot | null; updated_at: string }[];
}
interface Need { module: string; name: string; why?: string; kind?: 'obrigatoria' | 'recomendada'; included: boolean; contract?: string }
export interface PlanData {
  tenant: { id: string; name: string; status: string }; enabled: boolean; open_operation: string | null;
  items: { module: string; name: string; contract: string; version: number; valid_until: string | null; limits: Record<string, unknown>; paused: boolean; hardware: boolean; available: boolean; missing: Need[]; dependents: Need[]; block: string | null; final: boolean }[];
}
const count = (n: number) => `${n} ${n === 1 ? 'módulo' : 'módulos'}`;
const STATE: Record<ItemState, [string, 'neutral' | 'success' | 'warning' | 'danger']> = { pendente: ['Pendente', 'neutral'], feito: ['Feito', 'success'], igual: ['Já estava assim', 'success'], falhou: ['Falhou', 'danger'], bloqueado: ['Bloqueado', 'warning'], conflito: ['Mudou no meio', 'warning'], cancelado: ['Não executado', 'neutral'] };
const unique = (l: Need[]) => [...new Map(l.map((n) => [n.module, n])).values()];
const Names = ({ list, label }: { list: string[]; label: string }) => <ul className="flex flex-wrap gap-1.5" aria-label={label}>{list.map((n) => <li key={n} className="rounded-lg border border-line bg-surface px-2 py-1 text-sm">{n}</li>)}</ul>;

/** Antes de confirmar: o que muda, o que é preservado e o que impede. Nenhuma inclusão é automática. */
export function ModulePlan({ plan, tenantName, outside, onInclude, onRemove, onConfirm, onBack }: { plan: PlanData; tenantName: string; outside: number; onInclude: (k: string[]) => void; onRemove: (k: string[]) => void; onConfirm: (reason: string) => Promise<void>; onBack: () => void }) {
  const [reason, setReason] = useState(''), [sure, setSure] = useState(false), [busy, setBusy] = useState(false);
  const verb = plan.enabled ? 'Ligar' : 'Desligar', items = plan.items, need = unique(items.flatMap((i) => (plan.enabled ? i.missing : i.dependents)).filter((n) => !n.included)), must = need.filter((n) => n.kind !== 'recomendada'), tips = need.filter((n) => n.kind === 'recomendada');
  const barred = items.filter((i) => !i.final), expired = items.filter((i) => i.final && i.block), prepare = plan.enabled ? items.filter((i) => MODULE_INFO[i.module]?.before || i.hardware) : [], kept = items.filter((i) => i.valid_until || Object.keys(i.limits).length), paused = items.filter((i) => i.paused);
  // Quem depende do que falta: é o que sai se a pessoa preferir não incluir.
  const waiting = plan.enabled ? items.filter((i) => i.missing.some((n) => !n.included && n.kind !== 'recomendada')).map((i) => i.module) : items.filter((i) => i.dependents.some((n) => !n.included)).map((i) => i.module);
  const blocked = must.length > 0 || barred.length > 0 || !!plan.open_operation;
  return <form onSubmit={async (e) => { e.preventDefault(); if (busy || blocked || !sure || reason.trim().length < 5) return; setBusy(true); try { await onConfirm(reason.trim()); } finally { setBusy(false); } }} className="rounded-xl border border-line bg-surface-2 p-3 space-y-3" aria-label="Confirmar mudança">
    <p className="font-semibold">{verb} {count(items.length)} em {tenantName}</p>
    <Names list={items.map((i) => i.name)} label="Módulos desta mudança" />
    {outside > 0 && <p className="text-sm">{outside === 1 ? 'Um destes módulos está' : `${outside} destes módulos estão`} fora do filtro atual e também {outside === 1 ? 'muda' : 'mudam'}.</p>}
    {plan.open_operation && <Alert tone="warning">Já existe uma alteração em andamento neste condomínio. Conclua ou encerre antes de começar outra.</Alert>}
    {must.length > 0 && <Alert tone="warning"><div className="space-y-2">
      <p>{plan.enabled ? 'Faltam módulos obrigatórios. Sem eles, o servidor não liga os que dependem:' : 'Estes módulos dependem do que será desligado e precisam sair antes:'}</p>
      <ul className="list-disc pl-5">{must.map((n) => <li key={n.module}>{n.name}{n.contract === 'vencido' ? ' (contrato vencido)' : ''}{n.why ? `. ${n.why}` : ''}</li>)}</ul>
      <div className="flex flex-wrap gap-2"><Button type="button" variant="secondary" onClick={() => onInclude(must.map((n) => n.module))}>{must.length === 1 ? 'Incluir este também' : `Incluir estes ${must.length} também`}</Button><Button type="button" variant="ghost" onClick={() => onRemove(waiting)}>{waiting.length === 1 ? 'Tirar o que depende dele' : plan.enabled ? `Tirar os ${waiting.length} que dependem` : `Manter ${waiting.length} ligados`}</Button></div>
    </div></Alert>}
    {barred.length > 0 && <Alert tone="warning"><div className="space-y-2"><ul className="list-disc pl-5">{barred.map((i) => <li key={i.module}>{i.name}: {i.block || 'não pode ser alterado agora.'}</li>)}</ul><Button type="button" variant="secondary" onClick={() => onRemove(barred.map((i) => i.module))}>Tirar da seleção</Button></div></Alert>}
    {expired.length > 0 && <Alert tone="warning"><ul className="list-disc pl-5">{expired.map((i) => <li key={i.module}>{i.name}: {i.block}</li>)}</ul></Alert>}
    {tips.length > 0 && <div className="flex flex-wrap items-center gap-2 text-sm"><p>Recomendado junto: {tips.map((n) => n.name).join(', ')}.</p><Button type="button" variant="ghost" onClick={() => onInclude(tips.map((n) => n.module))}>Incluir</Button></div>}
    {prepare.length > 0 && <details open={prepare.length < 4}><summary className="min-h-11 content-center cursor-pointer text-sm font-semibold">Precisam de preparo antes do uso ({prepare.length})</summary><ul className="list-disc pl-5 text-sm space-y-0.5">{prepare.map((i) => <li key={i.module}><strong className="font-semibold">{i.name}:</strong> {MODULE_INFO[i.module]?.before || 'Equipamento avaliado no local.'}</li>)}</ul></details>}
    {kept.length > 0 && <div className="text-sm"><p className="font-semibold">Preservado do contrato</p><ul className="list-disc pl-5">{kept.map((i) => <li key={i.module}>{i.name}: {[i.valid_until && `validade até ${dateTime(i.valid_until)}`, Object.keys(i.limits).length && `limites ${Object.entries(i.limits).map(([k, v]) => `${k}: ${v}`).join(', ')}`].filter(Boolean).join(' · ')}</li>)}</ul></div>}
    {paused.length > 0 && <p className="text-sm">Pausados pelo síndico, e assim continuam: {paused.map((i) => i.name).join(', ')}.</p>}
    <p className="text-sm text-muted">{plan.enabled ? 'Vale apenas para este condomínio. Ligar libera as telas; equipamento e cadastro continuam sendo feitos à parte.' : 'Os dados dos módulos ficam guardados; nada é apagado. Encomendas não são afetadas.'}</p>
    <Field label="Justificativa (fica na auditoria de cada módulo)"><Input value={reason} onChange={(e) => setReason(e.target.value)} minLength={5} maxLength={300} required disabled={busy} placeholder="Ex.: contrato assinado em 18/11" /></Field>
    <label className="flex items-center gap-2 min-h-11 text-sm cursor-pointer"><input type="checkbox" className="w-5 h-5 shrink-0" checked={sure} disabled={busy} onChange={(e) => setSure(e.target.checked)} /><span>Confirmo a mudança em <strong>{plan.tenant.name}</strong>.</span></label>
    <div className="flex flex-wrap gap-2"><Button type="submit" loading={busy} disabled={blocked || !sure || reason.trim().length < 5}>{verb} {count(items.length)}</Button><Button type="button" variant="ghost" disabled={busy} onClick={onBack}>Voltar à seleção</Button></div>
  </form>;
}

/** Andamento e resultado, sempre com o que o servidor guardou. */
export function OperationResult({ op, running, unsure, canManage, stuck, onContinue, onRetry, onCancel }: { op: Operation; running: boolean; unsure: string; canManage: boolean; stuck: Operation['items']; onContinue: () => void; onRetry: () => void; onCancel: () => void }) {
  const by = (s: ItemState[]) => op.items.filter((i) => s.includes(i.state)), ok = by(['feito', 'igual']), left = by(['pendente']), bad = by(['falhou', 'bloqueado', 'conflito']), retry = by(['falhou', 'bloqueado']), total = op.items.length;
  const turnedOn = ok.filter((i) => i.enabled).length, turnedOff = ok.length - turnedOn, words = [turnedOn && `${count(turnedOn)} ${turnedOn === 1 ? 'ligado' : 'ligados'}`, turnedOff && `${count(turnedOff)} ${turnedOff === 1 ? 'desligado' : 'desligados'}`].filter(Boolean).join(' e ');
  if (op.state === 'aberta') return <div role="region" aria-label="Alteração em andamento" className="rounded-xl border border-line bg-surface-2 p-3 space-y-3">
    <p className="font-semibold">{op.kind === 'reversao' ? 'Reversão em andamento' : 'Alteração em andamento'}</p>
    <p className="text-sm" role="status">{ok.length + bad.length} de {total} processados{left.length ? `, ${left.length} ${left.length === 1 ? 'pendente' : 'pendentes'}` : ''}. {running ? `Agora: ${left[0]?.name ?? 'concluindo'}. Pode fechar a janela: o que falta fica guardado para continuar.` : `Iniciada por ${op.by} em ${dateTime(op.created_at)}. Motivo: ${op.reason}`}</p>
    <div className="h-1.5 rounded-full bg-surface overflow-hidden" aria-hidden><div className="h-full bg-primary" style={{ width: `${((ok.length + bad.length) / total) * 100}%` }} /></div>
    {unsure && <Alert tone="warning">{unsure}</Alert>}
    <Items op={op} />
    {canManage && !running && <div className="flex flex-wrap gap-2"><Button type="button" onClick={onContinue}>Continuar os {left.length} pendentes</Button><Button type="button" variant="ghost" onClick={onCancel}>Encerrar sem executar o que falta</Button></div>}
  </div>;
  return <Alert tone={bad.length || stuck.length || op.state === 'encerrada' ? 'warning' : 'success'}><div className="space-y-2">
    <p>{ok.length ? `${words}.` : 'Nenhuma mudança foi confirmada.'}{op.state === 'encerrada' ? ` ${by(['cancelado']).length} não executados.` : ''}</p>
    {bad.length > 0 && <><p>Não confirmados:</p><ul className="list-disc pl-5">{bad.map((i) => <li key={i.module}>{i.name}: {i.error || STATE[i.state][0]}</li>)}</ul></>}
    {retry.length > 0 && canManage && <Button type="button" variant="secondary" loading={running} onClick={onRetry}>Tentar de novo só {retry.length === 1 ? 'este' : `estes ${retry.length}`}</Button>}
    {bad.some((i) => i.state === 'conflito') && <p>O que mudou no meio do caminho pede nova seleção, para você ver a situação atual.</p>}
    {stuck.length > 0 && <p>O contrato foi registrado, mas a situação não mudou em: {stuck.map((i) => i.name).join(', ')}. Confira a validade, se o condomínio está suspenso ou se o síndico pausou o módulo.</p>}
  </div></Alert>;
}
function Items({ op }: { op: Operation }) {
  return <details><summary className="min-h-11 content-center cursor-pointer text-sm underline">Ver item por item</summary><ul className="divide-y divide-line text-sm">{op.items.map((i) => <li key={i.module} className="py-2 flex flex-wrap items-center justify-between gap-2"><span>{i.name}: {i.enabled ? 'ligar' : 'desligar'}{i.error ? <span className="block text-muted">{i.error}</span> : null}</span><Badge tone={STATE[i.state][1]}>{STATE[i.state][0]}</Badge></li>)}</ul></details>;
}

const word = (v: boolean | null | undefined) => (v ? 'ligado' : 'desligado');
interface Single { module: string; name: string; enabled: boolean; was: boolean | null; reason: string; at: string; by: string }
interface RevertItem { module: string; name: string; from: boolean; to: boolean; can: boolean; why: string | null }
/** Quem mudou, quando, por quê e o que era antes. Reverter é outra alteração: simula primeiro, confere de novo no servidor e fica registrada. */
export function ModuleHistory({ tenantId, canManage, version, onReverted }: { tenantId: string; canManage: boolean; version: string; onReverted: (o: Operation) => void }) {
  const [open, setOpen] = useState(false), [data, setData] = useState<{ operations: Operation[]; total: number; single: Single[] } | null>(null), [page, setPage] = useState(0), [error, setError] = useState('');
  const [sim, setSim] = useState<{ op: Operation; items: RevertItem[]; picked: Set<string>; request: string } | null>(null), [reason, setReason] = useState(''), [busy, setBusy] = useState(false), gen = useRef(0);
  useEffect(() => { if (!open) return; const g = ++gen.current; setError(''); rpc('platform_module_history', { p_tenant: tenantId, p_page: page }).then((d) => { if (g === gen.current) setData(d); }, (e) => { if (g === gen.current) setError(friendly(e)); }); }, [open, tenantId, page, version]);
  const simulate = async (op: Operation) => { setError(''); try { const d = await rpc<{ items: RevertItem[] }>('platform_module_revert_plan', { p_operation: op.id }); setReason(''); setSim({ op, items: d.items, picked: new Set(d.items.filter((i) => i.can).map((i) => i.module)), request: newKey() }); } catch (e) { setError(friendly(e)); } };
  const revert = async (e: React.FormEvent) => { e.preventDefault(); if (!sim || busy) return; setBusy(true); setError(''); try { const o = await rpc<Operation>('platform_module_revert', { p_request: sim.request, p_operation: sim.op.id, p_modules: [...sim.picked], p_reason: reason.trim() }); setSim(null); onReverted(o); } catch (x) { setError(friendly(x)); } finally { setBusy(false); } };
  return <details className="text-sm" onToggle={(e) => { if (e.target === e.currentTarget) setOpen(e.currentTarget.open); }}><summary className="cursor-pointer min-h-11 content-center">Histórico de alterações</summary>
    {error && <Alert tone="danger">{error}</Alert>}
    {!data ? open && !error && <Spinner /> : <div className="space-y-3">
      {!data.operations.length && !data.single.length && <p className="text-muted">Nenhuma alteração registrada.</p>}
      <ul className="space-y-2" aria-label="Alterações em lote">{data.operations.map((o) => <li key={o.id} className="rounded-xl border border-line p-3 space-y-2">
        <p className="flex flex-wrap items-center gap-2"><strong className="font-semibold">{o.kind === 'reversao' ? 'Reversão' : 'Alteração'} de {count(o.items.length)}</strong><Badge tone={o.state === 'concluida' ? 'success' : 'warning'}>{{ aberta: 'Em andamento', concluida: 'Concluída', parcial: 'Com pendência', encerrada: 'Encerrada' }[o.state]}</Badge>{o.reverted_by && <Badge>Teve reversão</Badge>}</p>
        <p className="text-muted">{dateTime(o.created_at)} · {o.by} · {o.reason}</p>
        <details><summary className="min-h-11 content-center cursor-pointer underline">Antes e depois</summary><ul className="divide-y divide-line">{o.items.map((i) => <li key={i.module} className="py-2 flex flex-wrap items-center justify-between gap-2"><span>{i.name}: {i.after ? `${i.before ? word(i.before.enabled) : 'sem contrato'} para ${word(i.after.enabled)} (versão ${i.after.version})` : `pedido: ${word(i.enabled)}`}{i.after?.valid_until ? <span className="block text-muted">Validade mantida até {dateTime(i.after.valid_until)}</span> : null}</span><Badge tone={STATE[i.state][1]}>{STATE[i.state][0]}</Badge></li>)}</ul></details>
        {o.state !== 'aberta' && o.items.some((i) => i.state === 'feito') && <Button type="button" variant="secondary" onClick={() => void simulate(o)}>Simular reversão</Button>}
        {sim?.op.id === o.id && <form onSubmit={revert} aria-label="Simulação da reversão" className="rounded-xl border border-line bg-surface-2 p-3 space-y-2">
          <p className="font-semibold">Como ficaria</p>
          <ul className="space-y-1">{sim.items.map((i) => <li key={i.module}><label className={`flex items-start gap-2 min-h-11 ${i.can ? 'cursor-pointer' : ''}`}><input type="checkbox" className="w-5 h-5 mt-1 shrink-0" disabled={!i.can || !canManage || busy} checked={sim.picked.has(i.module)} onChange={(e) => { const p = new Set(sim.picked); if (e.target.checked) p.add(i.module); else p.delete(i.module); setSim({ ...sim, picked: p, request: newKey() }); }} /><span>{i.name}: {i.can ? `${word(i.from)} para ${word(i.to)}` : <span className="text-muted">não volta sozinho. {i.why}</span>}</span></label></li>)}</ul>
          {canManage ? <>{sim.picked.size > 0 && <Field label="Justificativa da reversão"><Input value={reason} minLength={5} maxLength={300} required disabled={busy} onChange={(e) => setReason(e.target.value)} /></Field>}
            <div className="flex flex-wrap gap-2"><Button type="submit" loading={busy} disabled={!sim.picked.size || reason.trim().length < 5}>Reverter {count(sim.picked.size)}</Button><Button type="button" variant="ghost" disabled={busy} onClick={() => setSim(null)}>Fechar simulação</Button></div></> : <p className="text-muted">Só a simulação está disponível para o seu acesso agora.</p>}
        </form>}
      </li>)}</ul>
      {data.total > 10 && <div className="flex justify-between gap-2"><Button type="button" variant="secondary" disabled={!page} onClick={() => setPage(page - 1)}>Mais recentes</Button><Button type="button" variant="secondary" disabled={(page + 1) * 10 >= data.total} onClick={() => setPage(page + 1)}>Mais antigas</Button></div>}
      {data.single.length > 0 && <div><p className="font-semibold">Feitas uma a uma</p><p className="text-muted">Só consulta: não há registro suficiente para reverter sozinho.</p><ul className="divide-y divide-line">{data.single.map((a, i) => <li key={i} className="py-2">{dateTime(a.at)} · {a.name}: {a.was === null ? '' : `${word(a.was)} para `}{word(a.enabled)} · {a.by} · {a.reason}</li>)}</ul></div>}
    </div>}
  </details>;
}
