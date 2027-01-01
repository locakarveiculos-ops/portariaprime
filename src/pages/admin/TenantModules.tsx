import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { friendly, newKey, rpc } from '../../lib/api';
import { dateTime } from '../../lib/format';
import { clock, useLive } from '../../lib/live-query';
import { Alert, Badge, Button, Field, Input, Select, Spinner } from '../../components/ui';
import { MODULE_GROUPS, MODULE_INFO } from './module-info';
import { ModuleHistory, ModulePlan, OperationResult, type Operation, type PlanData } from './ModuleOperations';

type Contract = 'vigente' | 'vencido' | 'futuro' | 'desligado';
interface Mod { key: string; name: string; phase: string; available: boolean; requires_hardware: boolean; enabled: boolean; explicit: boolean; version: number | null; valid_from?: string | null; valid_until?: string | null; reason: string | null; updated_at: string | null; contract?: Contract; paused?: boolean; limits?: Record<string, unknown> | null }
interface Data { modules: Mod[]; tenant_status?: string; open_operation?: Operation | null; audit: { module: string; enabled: boolean; reason: string; at: string }[] }

const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const GROUPS: [string, string][] = [...MODULE_GROUPS.map(([id, title]) => [id, title] as [string, string]), ['outros', 'Outros']];
const groupOf = (m: Mod) => MODULE_INFO[m.key]?.group || 'outros';
/** Contrato ligado, mesmo que vencido, pausado ou com o condomínio suspenso: é isso que se liga e desliga aqui. */
const contracted = (m: Mod) => (m.contract ? m.contract !== 'desligado' : m.enabled);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Caixa com o estado parcial (parte do grupo marcada). */
function Check({ label, some, ...p }: { label: string; some?: boolean } & React.InputHTMLAttributes<HTMLInputElement>) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { if (ref.current) ref.current.indeterminate = !!some; }, [some]);
  return <span className="inline-grid place-items-center w-11 h-11 shrink-0"><input ref={ref} type="checkbox" aria-label={label} className="w-5 h-5" {...p} /></span>;
}
function State({ m, suspended }: { m: Mod; suspended: boolean }) {
  const [tone, text] = m.key === 'parcels' ? ['success', 'Sempre ligado'] : m.contract === 'vencido' ? ['warning', 'Contrato vencido'] : m.contract === 'futuro' ? ['accent', 'Começa depois'] : contracted(m) && m.paused ? ['warning', 'Pausado pelo síndico']
    : contracted(m) && suspended ? ['warning', 'Condomínio suspenso'] : m.enabled ? ['success', 'Ligado'] : m.available ? ['neutral', 'Desligado'] : ['warning', 'Em desenvolvimento'];
  return <Badge tone={tone as 'success'}>{text}</Badge>;
}

function Explain({ m, byKey }: { m: Mod; byKey: Map<string, Mod> }) {
  const i = MODULE_INFO[m.key], limits = Object.entries(m.limits || {});
  return <div className="space-y-2 pb-2 text-sm">
    {i && <>
      <div><p className="font-semibold">Como funciona</p><ol className="list-decimal pl-5 space-y-0.5">{i.how.map((h) => <li key={h}>{h}</li>)}</ol></div>
      <p><strong className="font-semibold">Quem usa:</strong> {i.who}</p>
      {i.before && <p><strong className="font-semibold">Antes de usar:</strong> {i.before}</p>}
      <p><strong className="font-semibold">Limite:</strong> {i.limit}</p>
      {i.needs && <div><p className="font-semibold">Depende de</p><ul className="list-disc pl-5 space-y-0.5">{Object.entries(i.needs).map(([k, why]) => <li key={k}>{byKey.get(k)?.name || k} ({byKey.get(k)?.enabled ? 'ligado' : 'desligado'}). {why}</li>)}</ul></div>}
    </>}
    <p className="text-xs text-muted">Código <span className="font-mono">{m.key}</span> · fase {m.phase}{m.valid_until ? ` · válido até ${dateTime(m.valid_until)}` : ''}{limits.length ? ` · limites ${limits.map(([k, v]) => `${k}: ${v}`).join(', ')}` : ''}{m.updated_at ? ` · última mudança em ${dateTime(m.updated_at)}` : ''}{m.reason ? ` · ${m.reason}` : ''}</p>
  </div>;
}

/**
 * Módulos contratados do condomínio (superadmin). A mudança confirmada vira uma operação guardada no servidor: fechar a janela não perde
 * nem repete nada, e ao reabrir o que falta aparece para continuar. Validade, limites e pausa são preservados. O servidor confere
 * dependências, versão e permissão a cada item.
 */
export function TenantModules({ tenantId, tenantName, canManage }: { tenantId: string; tenantName: string; canManage: boolean }) {
  const live = useLive<Data>(`modulos:${tenantId}`, { load: () => rpc<Data>('platform_tenant_modules', { p_tenant: tenantId }), settled: () => true }), data = live.data;
  const [sel, setSel] = useState<Set<string>>(new Set()), [q, setQ] = useState(''), [show, setShow] = useState('todos'), [opened, setOpened] = useState<Set<string>>(new Set());
  const [plan, setPlan] = useState<{ on: boolean; keys: string[]; data: PlanData | null; request: string } | null>(null), [error, setError] = useState('');
  const [op, setOp] = useState<Operation | null>(null), [running, setRunning] = useState(false), [unsure, setUnsure] = useState('');
  const alive = useRef(true), working = useRef(false), panel = useRef<HTMLDivElement>(null);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  // Operação que ficou aberta (janela fechada, outra aba, outra pessoa): aparece com o ponto exato em que parou.
  useEffect(() => { const o = data?.open_operation; if (o && !working.current) { setOp(o); setPlan(null); } }, [data?.open_operation]);
  useEffect(() => { if (plan || (op && !running)) { panel.current?.focus({ preventScroll: true }); panel.current?.scrollIntoView({ block: 'nearest' }); } }, [!!plan, op?.id, op?.state]); // eslint-disable-line react-hooks/exhaustive-deps

  const byKey = useMemo(() => new Map((data?.modules || []).map((m) => [m.key, m])), [data]);
  if (!data) return <div className="rounded-xl border border-line p-3 space-y-2"><h3 className="font-semibold text-sm">Módulos contratados</h3>{live.error ? <><Alert tone="danger">{live.error}</Alert><Button variant="secondary" disabled={live.busy} onClick={() => void live.refresh()}>Tentar novamente</Button></> : <Spinner />}</div>;

  const can = (m: Mod) => canManage && m.key !== 'parcels' && (m.available || contracted(m));
  const wanted = plain(q.trim()), narrowed = !!wanted || show !== 'todos', suspended = !!data.tenant_status && data.tenant_status !== 'active';
  const visible = data.modules.filter((m) => (show === 'ligados' ? contracted(m) : show === 'desligados' ? !contracted(m) : show === 'marcados' ? sel.has(m.key) : true)
    && (!wanted || plain([m.name, m.key, MODULE_INFO[m.key]?.what, MODULE_INFO[m.key]?.how.join(' ')].join(' ')).includes(wanted)));
  const groups = GROUPS.map(([id, title]) => ({ id, title, list: visible.filter((m) => groupOf(m) === id) })).filter((g) => g.list.length);
  const picked = data.modules.filter((m) => sel.has(m.key) && can(m)), toOn = picked.filter((m) => !contracted(m) && m.available), toOff = picked.filter(contracted);
  const marks = (list: Mod[]) => { const a = list.filter(can), n = a.filter((m) => sel.has(m.key)).length; return { able: a, all: a.length > 0 && n === a.length, some: n > 0 && n < a.length }; };
  const mark = (list: Mod[], value: boolean) => { if (op && op.state !== 'aberta') setOp(null); setSel((s) => { const x = new Set(s); for (const m of list) if (value) x.add(m.key); else x.delete(m.key); return x; }); };
  const everyone = marks(visible), outside = picked.filter((m) => !visible.includes(m)).length, allOpen = groups.every((g) => opened.has(g.id)), openOp = op?.state === 'aberta', locked = !!plan || running || openOp;

  const review = async (on: boolean, keys: string[], request = newKey()) => {
    setOp(null); setError(''); setPlan({ on, keys, data: null, request });
    try { const d = await rpc<PlanData>('platform_module_plan', { p_tenant: tenantId, p_modules: keys, p_enabled: on }); if (alive.current) setPlan({ on, keys, data: d, request }); }
    catch (e) { if (alive.current) { setPlan(null); setError(friendly(e)); } }
  };
  /** Executa o que está pendente, um item por vez. Resposta perdida não repete nada: antes de seguir, pergunta ao servidor onde parou. */
  const advance = async (o: Operation) => {
    if (working.current) return; working.current = true; setRunning(true); setUnsure(''); let now = o, fails = 0;
    while (alive.current && now.state === 'aberta') {
      try { now = await rpc<Operation>('platform_module_op_step', { p_operation: o.id, p_limit: 1 }); fails = 0; if (alive.current) setOp(now); }
      catch (e) {
        if (++fails > 4) { if (alive.current) setUnsure(`Sem resposta do servidor. ${friendly(e)} O que já foi feito está guardado.`); break; }
        await pause(Math.min(4000, 500 * 2 ** fails)); if (!alive.current) break;
        try { now = await rpc<Operation>('platform_module_op_get', { p_operation: o.id }); if (alive.current) setOp(now); } catch { /* a próxima volta tenta de novo */ }
      }
    }
    working.current = false; if (!alive.current) return;
    setRunning(false); if (now.state !== 'aberta') setSel(new Set(now.items.filter((i) => ['falhou', 'bloqueado', 'conflito'].includes(i.state)).map((i) => i.module)));
    await live.refresh();
  };
  const confirm = async (reason: string) => {
    if (!plan?.data || working.current) return; setError('');
    const items = plan.keys.map((k) => ({ module: k, enabled: plan.on, expected_version: plan.data!.items.find((i) => i.module === k)?.version ?? 0 })), args = { p_request: plan.request, p_tenant: tenantId, p_reason: reason, p_items: items };
    // Mesmo identificador em qualquer repetição: uma confirmação cria uma operação.
    for (let i = 0; ; i++) {
      try { const o = await rpc<Operation>('platform_module_op_start', args); if (!alive.current) return; setPlan(null); setOp(o); await advance(o); return; }
      catch (e) { const m = friendly(e); if (i >= 2 || !/conex|demorou|indispon|fetch/i.test(m)) { if (alive.current) { setError(m); if (/em andamento/.test(m)) { setPlan(null); void live.refresh(); } } return; } await pause(800 * (i + 1)); }
    }
  };
  const act = async (fn: 'platform_module_op_retry' | 'platform_module_op_cancel') => { if (!op) return; setError(''); try { const o = await rpc<Operation>(fn, { p_operation: op.id }); setOp(o); if (fn === 'platform_module_op_retry') await advance(o); else await live.refresh(); } catch (e) { setError(friendly(e)); } };
  const on = data.modules.filter((m) => m.enabled).length;

  return (
    <section aria-label="Módulos contratados" className="rounded-xl border border-line p-3 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Módulos contratados</h3>
        <Badge tone={live.error ? 'warning' : 'accent'}>{on} de {data.modules.length} ligados{live.error ? ` · desatualizado, das ${clock(live.at)}` : ''}</Badge>
      </div>
      <p className="text-sm text-muted">{canManage ? 'Marque um, alguns ou todos e escolha Ligar ou Desligar. Nada muda antes da confirmação.' : 'Seu acesso permite consultar. Só quem gerencia módulos pode ligar ou desligar.'} Abra um módulo para ver o que é e como funciona.</p>
      {suspended && <Alert tone="warning">Este condomínio não está ativo. O contrato dos módulos pode ser ajustado, mas nenhum fica em uso até a reativação.</Alert>}
      {live.error && <Alert tone="warning"><div className="space-y-2"><p>{op && op.state !== 'aberta' ? 'Gravação aceita, conferência pendente. ' : ''}Não foi possível atualizar a lista. A consulta será repetida sozinha; nenhuma alteração é refeita.</p><Button type="button" variant="secondary" disabled={live.busy} onClick={() => void live.refresh()}>Consultar agora</Button></div></Alert>}
      {error && <Alert tone="danger">{error}</Alert>}
      <div className="grid gap-2 sm:grid-cols-[1fr_12rem]">
        <Input type="search" aria-label="Buscar módulo" placeholder="Buscar por nome ou função" value={q} onChange={(e) => setQ(e.target.value)} />
        <Select aria-label="Mostrar" value={show} onChange={(e) => setShow(e.target.value)}><option value="todos">Todos</option><option value="ligados">Ligados</option><option value="desligados">Desligados</option>{canManage && <option value="marcados">Marcados</option>}</Select>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-3 rounded-xl bg-surface-2 pr-2">
        {canManage && everyone.able.length > 0 ? <label className="flex items-center min-h-11 text-sm font-semibold cursor-pointer"><Check label={narrowed ? 'Selecionar todos os exibidos' : 'Selecionar todos os módulos'} checked={everyone.all} some={everyone.some} disabled={locked} onChange={(e) => mark(everyone.able, e.target.checked)} />{narrowed ? 'Selecionar os exibidos' : 'Selecionar todos'} ({everyone.able.length})</label> : <span />}
        {!narrowed && <button type="button" className="min-h-11 px-2 text-sm underline" onClick={() => setOpened(allOpen ? new Set() : new Set(groups.map((g) => g.id)))}>{allOpen ? 'Fechar grupos' : 'Abrir grupos'}</button>}
      </div>
      {!groups.length && <p className="text-sm text-muted py-4 text-center">Nenhum módulo com esse filtro.</p>}
      <div className="space-y-2">
        {groups.map((g) => { const k = marks(g.list), open = narrowed || opened.has(g.id); return (
          <section key={g.id} aria-label={g.title} className="rounded-xl border border-line">
            <div className="flex items-center">
              {k.able.length > 0 && <Check label={`Selecionar grupo ${g.title}`} checked={k.all} some={k.some} disabled={locked} onChange={(e) => mark(k.able, e.target.checked)} />}
              <button type="button" aria-expanded={open} disabled={narrowed} onClick={() => setOpened((s) => { const x = new Set(s); if (!x.delete(g.id)) x.add(g.id); return x; })} className={`flex-1 min-w-0 min-h-12 ${k.able.length ? 'pl-1' : 'pl-3'} pr-3 flex items-center justify-between gap-2 text-left`}>
                <span className="font-semibold">{g.title}</span><span className="flex items-center gap-2 text-xs text-muted">{g.list.filter((m) => m.enabled).length} de {g.list.length} ligados{!narrowed && <ChevronDown aria-hidden className={`w-4 h-4 ${open ? 'rotate-180' : ''}`} />}</span>
              </button>
            </div>
            {open && <ul className="border-t border-line divide-y divide-line" aria-label={`Módulos de ${g.title}`}>
              {g.list.map((m) => (
                <li key={m.key} data-module={m.key} className={`flex items-start pr-3 ${sel.has(m.key) ? 'bg-surface-2' : ''}`}>
                  {can(m) ? <Check label={`Selecionar ${m.name}`} checked={sel.has(m.key)} disabled={locked} onChange={(e) => mark([m], e.target.checked)} /> : <span className="w-3 shrink-0" />}
                  <div className="flex-1 min-w-0 pt-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1"><p className="font-medium text-sm">{m.name}</p><State m={m} suspended={suspended} /></div>
                    <p className="text-sm text-muted">{MODULE_INFO[m.key]?.what || 'Descrição ainda não cadastrada.'}{contracted(m) && m.requires_hardware ? ' Depende de equipamento avaliado no local.' : ''}</p>
                    <details><summary className="min-h-11 content-center cursor-pointer text-sm underline" aria-label={`Ver explicação de ${m.name}`}>Ver explicação</summary><Explain m={m} byKey={byKey} /></details>
                  </div>
                </li>))}
            </ul>}
          </section>); })}
      </div>

      <div ref={panel} tabIndex={-1} className="outline-none space-y-2">
        {op && <OperationResult op={op} running={running} unsure={unsure} canManage={canManage} onContinue={() => void advance(op)} onRetry={() => void act('platform_module_op_retry')} onCancel={() => void act('platform_module_op_cancel')} stuck={op.state === 'aberta' || live.error ? [] : op.items.filter((i) => i.state === 'feito' && byKey.get(i.module)?.enabled !== i.enabled)} />}
        {plan && (plan.data ? <ModulePlan plan={plan.data} tenantName={tenantName} outside={picked.filter((m) => plan.keys.includes(m.key) && !visible.includes(m)).length} onInclude={(keys) => { const all = [...new Set([...plan.keys, ...keys])]; setSel((s) => new Set([...s, ...keys])); void review(plan.on, all); }} onRemove={(keys) => { const left = plan.keys.filter((k) => !keys.includes(k)); setSel((s) => new Set([...s].filter((k) => !keys.includes(k)))); if (left.length) void review(plan.on, left); else setPlan(null); }} onConfirm={confirm} onBack={() => setPlan(null)} /> : <Spinner label="Conferindo dependências, validade e limites…" />)}
      </div>

      {canManage && !plan && !openOp && !running && picked.length > 0 && <div role="group" aria-label="Módulos selecionados" className="sticky bottom-0 z-10 rounded-xl border border-line bg-surface p-2 shadow-float flex flex-wrap items-center gap-2">
        <p className="text-sm font-semibold px-1 mr-auto" role="status">{picked.length} {picked.length === 1 ? 'selecionado' : 'selecionados'}{outside ? ` (${outside} fora do filtro)` : ''}</p>
        <Button variant="ghost" onClick={() => setSel(new Set())}>Limpar</Button>
        <Button variant="secondary" disabled={!toOff.length} onClick={() => void review(false, toOff.map((m) => m.key))}>Desligar {toOff.length}</Button>
        <Button disabled={!toOn.length} onClick={() => void review(true, toOn.map((m) => m.key))}>Ligar {toOn.length}</Button>
      </div>}
      <ModuleHistory tenantId={tenantId} canManage={canManage && !running && !openOp && !plan} version={`${op?.id}:${op?.state}:${live.at}`} onReverted={(o) => { setOp(o); void advance(o); }} />
    </section>
  );
}
