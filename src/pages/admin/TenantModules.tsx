import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { friendly, rpc } from '../../lib/api';
import { dateTime } from '../../lib/format';
import { Alert, Badge, Button, Field, Input, Select, Spinner } from '../../components/ui';
import { allNeeds, inOrder, MODULE_GROUPS, MODULE_INFO } from './module-info';

interface Mod { key: string; name: string; phase: string; available: boolean; requires_hardware: boolean; enabled: boolean; explicit: boolean; version: number | null; valid_until?: string | null; reason: string | null; updated_at: string | null }
interface Data { modules: Mod[]; audit: { module: string; enabled: boolean; reason: string; at: string }[] }
interface Plan { on: boolean; keys: string[] }
interface Outcome { on: boolean; done: string[]; failed: { key: string; why: string }[]; left: string[]; reason: string }

const count = (n: number) => `${n} ${n === 1 ? 'módulo' : 'módulos'}`;
const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const GROUPS: [string, string][] = [...MODULE_GROUPS.map(([id, title]) => [id, title] as [string, string]), ['outros', 'Outros']];
const groupOf = (m: Mod) => MODULE_INFO[m.key]?.group || 'outros';

/** Caixa com o estado parcial (parte do grupo marcada). */
function Check({ label, some, ...p }: { label: string; some?: boolean } & React.InputHTMLAttributes<HTMLInputElement>) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { if (ref.current) ref.current.indeterminate = !!some; }, [some]);
  return <span className="inline-grid place-items-center w-11 h-11 shrink-0"><input ref={ref} type="checkbox" aria-label={label} className="w-5 h-5" {...p} /></span>;
}

function Explain({ m, byKey }: { m: Mod; byKey: Map<string, Mod> }) {
  const i = MODULE_INFO[m.key];
  return <div className="space-y-2 pb-2 text-sm">
    {i && <>
      <div><p className="font-semibold">Como funciona</p><ol className="list-decimal pl-5 space-y-0.5">{i.how.map((h) => <li key={h}>{h}</li>)}</ol></div>
      <p><strong className="font-semibold">Quem usa:</strong> {i.who}</p>
      {i.before && <p><strong className="font-semibold">Antes de usar:</strong> {i.before}</p>}
      <p><strong className="font-semibold">Limite:</strong> {i.limit}</p>
      {i.needs && <div><p className="font-semibold">Depende de</p><ul className="list-disc pl-5 space-y-0.5">{Object.entries(i.needs).map(([k, why]) => <li key={k}>{byKey.get(k)?.name || k} ({byKey.get(k)?.enabled ? 'ligado' : 'desligado'}). {why}</li>)}</ul></div>}
    </>}
    <p className="text-xs text-muted">Código <span className="font-mono">{m.key}</span> · fase {m.phase}{m.valid_until ? ` · válido até ${dateTime(m.valid_until)}` : ''}{m.updated_at ? ` · última mudança em ${dateTime(m.updated_at)}` : ''}{m.reason ? ` · ${m.reason}` : ''}</p>
  </div>;
}

/**
 * Módulos contratados do condomínio (superadmin): marca um, alguns ou todos e liga ou desliga com uma justificativa.
 * Cada módulo é uma chamada própria ao servidor, com permissão e trilha próprias; o que falhar pode ser repetido sozinho.
 * Desligar não apaga dados e não afeta encomendas; módulo sem implementação ("em desenvolvimento") não liga.
 */
export function TenantModules({ tenantId, tenantName, canManage }: { tenantId: string; tenantName: string; canManage: boolean }) {
  const [data, setData] = useState<Data | null>(null), [error, setError] = useState('');
  const [sel, setSel] = useState<Set<string>>(new Set()), [q, setQ] = useState(''), [show, setShow] = useState('todos');
  const [opened, setOpened] = useState<Set<string>>(new Set());
  const [plan, setPlan] = useState<Plan | null>(null), [reason, setReason] = useState('');
  const [step, setStep] = useState<{ n: number; total: number; name: string } | null>(null), [out, setOut] = useState<Outcome | null>(null);
  const alive = useRef(true), working = useRef(false), panel = useRef<HTMLDivElement>(null);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const load = useCallback(async () => {
    try { const d = await rpc<Data>('platform_tenant_modules', { p_tenant: tenantId }); if (alive.current) { setData(d); setError(''); } return d; }
    catch (e) { if (alive.current) setError(friendly(e)); return null; }
  }, [tenantId]);
  useEffect(() => { void load(); }, [load]);
  // Confirmação e resultado aparecem no fim da lista: o foco vai até lá.
  useEffect(() => { if (plan || out) { panel.current?.focus({ preventScroll: true }); panel.current?.scrollIntoView({ block: 'nearest' }); } }, [!!plan, out]);

  const byKey = useMemo(() => new Map((data?.modules || []).map((m) => [m.key, m])), [data]);
  if (!data) return <div className="rounded-xl border border-line p-3 space-y-2"><h3 className="font-semibold text-sm">Módulos contratados</h3>{error ? <><Alert tone="danger">{error}</Alert><Button variant="secondary" onClick={() => { setError(''); void load(); }}>Tentar novamente</Button></> : <Spinner />}</div>;

  const name = (k: string) => byKey.get(k)?.name || k, on = (k: string) => !!byKey.get(k)?.enabled;
  const can = (m: Mod) => canManage && m.key !== 'parcels' && (m.available || m.enabled);
  const wanted = plain(q.trim()), narrowed = !!wanted || show !== 'todos';
  const visible = data.modules.filter((m) => (show === 'ligados' ? m.enabled : show === 'desligados' ? !m.enabled : show === 'marcados' ? sel.has(m.key) : true)
    && (!wanted || plain([m.name, m.key, MODULE_INFO[m.key]?.what, MODULE_INFO[m.key]?.how.join(' ')].join(' ')).includes(wanted)));
  const groups = GROUPS.map(([id, title]) => ({ id, title, list: visible.filter((m) => groupOf(m) === id) })).filter((g) => g.list.length);
  const picked = data.modules.filter((m) => sel.has(m.key) && can(m)), toOn = picked.filter((m) => !m.enabled && m.available), toOff = picked.filter((m) => m.enabled);
  const marks = (list: Mod[]) => { const a = list.filter(can), n = a.filter((m) => sel.has(m.key)).length; return { able: a, all: a.length > 0 && n === a.length, some: n > 0 && n < a.length }; };
  const mark = (list: Mod[], value: boolean) => { setOut(null); setSel((s) => { const x = new Set(s); for (const m of list) if (value) x.add(m.key); else x.delete(m.key); return x; }); };
  const everyone = marks(visible), hidden = picked.filter((m) => !visible.includes(m)).length, allOpen = groups.every((g) => opened.has(g.id)), locked = !!plan || !!step;

  // Ligar sem a base ou desligar a base de outro: avisa e oferece incluir, nunca inclui sozinho.
  const extra = !plan ? [] : plan.on
    ? [...new Set(plan.keys.flatMap((k) => [...allNeeds(k)]))].filter((k) => !on(k) && !plan.keys.includes(k) && byKey.get(k)?.available)
    : data.modules.filter((m) => m.enabled && !plan.keys.includes(m.key) && [...allNeeds(m.key)].some((k) => plan.keys.includes(k))).map((m) => m.key);
  const prepare = plan?.on ? plan.keys.filter((k) => MODULE_INFO[k]?.before) : [], dated = plan ? plan.keys.filter((k) => byKey.get(k)?.valid_until) : [];

  const run = async (p: Plan, why: string) => {
    if (working.current) return;
    working.current = true; setError(''); setOut(null); setPlan(p);
    const keys = inOrder(p.keys, p.on), done: string[] = [], failed: Outcome['failed'] = [];
    for (const [i, key] of keys.entries()) {
      if (!alive.current) return;
      setStep({ n: i + 1, total: keys.length, name: name(key) });
      try { await rpc('platform_module_set', { p_tenant: tenantId, p_module: key, p_enabled: p.on, p_reason: why }); done.push(key); } catch (e) { failed.push({ key, why: friendly(e) }); }
    }
    working.current = false;
    const now = await load(); if (!alive.current) return;
    setStep(null); setPlan(null); setSel(new Set(failed.map((f) => f.key))); if (!failed.length) setReason('');
    setOut({ on: p.on, done, failed, reason: why, left: now ? done.filter((k) => now.modules.find((m) => m.key === k)?.enabled !== p.on) : [] });
  };
  const verb = plan?.on ? 'Ligar' : 'Desligar';

  return (
    <section aria-label="Módulos contratados" className="rounded-xl border border-line p-3 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Módulos contratados</h3>
        <Badge tone="accent">{data.modules.filter((m) => m.enabled).length} de {data.modules.length} ligados</Badge>
      </div>
      <p className="text-sm text-muted">{canManage ? 'Marque um, alguns ou todos e escolha Ligar ou Desligar. Nada muda antes da confirmação.' : 'Seu acesso permite consultar. Só quem gerencia módulos pode ligar ou desligar.'} Abra um módulo para ver o que é e como funciona.</p>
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
                    <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1"><p className="font-medium text-sm">{m.name}</p><Badge tone={m.enabled ? 'success' : m.available ? 'neutral' : 'warning'}>{m.key === 'parcels' ? 'Sempre ligado' : m.enabled ? 'Ligado' : m.available ? 'Desligado' : 'Em desenvolvimento'}</Badge></div>
                    <p className="text-sm text-muted">{MODULE_INFO[m.key]?.what || 'Descrição ainda não cadastrada.'}</p>
                    <details><summary className="min-h-11 content-center cursor-pointer text-sm underline" aria-label={`Ver explicação de ${m.name}`}>Ver explicação</summary><Explain m={m} byKey={byKey} /></details>
                  </div>
                </li>))}
            </ul>}
          </section>); })}
      </div>

      <div ref={panel} tabIndex={-1} className="outline-none space-y-2">
        {out && <Alert tone={out.failed.length ? 'warning' : 'success'}><div className="space-y-2">
          <p>{out.done.length ? `${count(out.done.length)} ${out.on ? (out.done.length === 1 ? 'ligado' : 'ligados') : (out.done.length === 1 ? 'desligado' : 'desligados')}.` : 'Nenhuma mudança foi confirmada.'}</p>
          {out.failed.length > 0 && <><p>Não confirmados:</p><ul className="list-disc pl-5">{out.failed.map((f) => <li key={f.key}>{name(f.key)}: {f.why}</li>)}</ul><Button variant="secondary" loading={!!step} onClick={() => void run({ on: out.on, keys: out.failed.map((f) => f.key) }, out.reason)}>Tentar de novo só {out.failed.length === 1 ? 'este' : `estes ${out.failed.length}`}</Button></>}
          {out.left.length > 0 && <p>O contrato foi registrado, mas a situação não mudou em: {out.left.map(name).join(', ')}. Confira se o condomínio está suspenso ou se o síndico pausou o módulo.</p>}
        </div></Alert>}
        {plan && <form onSubmit={(e) => { e.preventDefault(); void run(plan, reason.trim()); }} className="rounded-xl border border-line bg-surface-2 p-3 space-y-3" aria-label="Confirmar mudança">
          <p className="font-semibold">{verb} {count(plan.keys.length)} em {tenantName}</p>
          <ul className="flex flex-wrap gap-1.5" aria-label="Módulos desta mudança">{inOrder(plan.keys, plan.on).map((k) => <li key={k} className="rounded-lg border border-line bg-surface px-2 py-1 text-sm">{name(k)}</li>)}</ul>
          {extra.length > 0 && <Alert tone="warning"><div className="space-y-2">
            <p>{plan.on ? 'Faltam módulos de que estes dependem. Sem eles, parte das telas não funciona:' : 'Estes módulos continuam ligados e dependem do que será desligado:'}</p>
            <ul className="list-disc pl-5">{extra.map((k) => <li key={k}>{name(k)}</li>)}</ul>
            {!step && <Button type="button" variant="secondary" onClick={() => { setPlan({ ...plan, keys: [...plan.keys, ...extra] }); setSel((s) => new Set([...s, ...extra])); }}>{extra.length === 1 ? 'Incluir este também' : `Incluir estes ${extra.length} também`}</Button>}
          </div></Alert>}
          {prepare.length > 0 && <details open={prepare.length < 4}><summary className="min-h-11 content-center cursor-pointer text-sm font-semibold">Precisam de preparo antes do uso ({prepare.length})</summary><ul className="list-disc pl-5 text-sm space-y-0.5">{prepare.map((k) => <li key={k}><strong className="font-semibold">{name(k)}:</strong> {MODULE_INFO[k].before}</li>)}</ul></details>}
          {dated.length > 0 && <p className="text-sm text-warning">A data de validade registrada será retirada de: {dated.map(name).join(', ')}.</p>}
          <p className="text-sm text-muted">{plan.on ? 'Vale apenas para este condomínio. Ligar libera as telas; equipamento e cadastro continuam sendo feitos à parte.' : 'Os dados dos módulos ficam guardados; nada é apagado. Encomendas não são afetadas.'}</p>
          <Field label="Justificativa (fica na auditoria de cada módulo)"><Input value={reason} onChange={(e) => setReason(e.target.value)} minLength={5} maxLength={300} required disabled={!!step} placeholder="Ex.: contrato assinado em 18/11" /></Field>
          {step && <div role="status" className="text-sm space-y-1"><p>{step.n} de {step.total}: {step.name}. Mantenha esta janela aberta.</p><div className="h-1.5 rounded-full bg-surface overflow-hidden" aria-hidden><div className="h-full bg-primary" style={{ width: `${(step.n / step.total) * 100}%` }} /></div></div>}
          <div className="flex flex-wrap gap-2"><Button type="submit" loading={!!step} disabled={reason.trim().length < 5}>{verb} {count(plan.keys.length)}</Button><Button type="button" variant="ghost" disabled={!!step} onClick={() => setPlan(null)}>Voltar à seleção</Button></div>
        </form>}
      </div>

      {canManage && !plan && picked.length > 0 && <div role="group" aria-label="Módulos selecionados" className="sticky bottom-0 z-10 rounded-xl border border-line bg-surface p-2 shadow-float flex flex-wrap items-center gap-2">
        <p className="text-sm font-semibold px-1 mr-auto" role="status">{picked.length} {picked.length === 1 ? 'selecionado' : 'selecionados'}{hidden ? ` (${hidden} fora do filtro)` : ''}</p>
        <Button variant="ghost" onClick={() => setSel(new Set())}>Limpar</Button>
        <Button variant="secondary" disabled={!toOff.length || !!step} onClick={() => { setOut(null); setPlan({ on: false, keys: toOff.map((m) => m.key) }); }}>Desligar {toOff.length}</Button>
        <Button disabled={!toOn.length || !!step} onClick={() => { setOut(null); setPlan({ on: true, keys: toOn.map((m) => m.key) }); }}>Ligar {toOn.length}</Button>
      </div>}
      {!!data.audit.length && (
        <details className="text-sm text-muted"><summary className="cursor-pointer min-h-11 content-center">Histórico ({data.audit.length})</summary>
          <ul className="mt-1 space-y-1">{data.audit.map((a, i) => <li key={i}>{dateTime(a.at)} · {name(a.module)}: {a.enabled ? 'ligado' : 'desligado'} · {a.reason}</li>)}</ul>
        </details>
      )}
    </section>
  );
}
