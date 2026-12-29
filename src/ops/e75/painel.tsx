/** X4 · painel de continuidade: do condomínio, da carteira delegada e da plataforma. Só metadados; nenhum comando sai daqui. */
import React, { useEffect, useMemo, useState } from 'react';
import { Alert, Badge, Button, Card, Spinner } from '../../components/ui';
import { Panel } from '../../components/desk';
import { onLink } from '../../lib/router';
import { rpc } from '../../lib/api';
import { useRefreshWhileVisible, useTenant } from '../../lib/tenant';
import { useRemote } from '../bare';
import { ActionSpec, AreaSpec, Header, List, ListSpec, Row, state, team, Tone, tools, Tools, useDialog, useOps, Numbers, OpenCard } from '../kit';

const S: Record<string, [string, Tone]> = { ok: ['Normal', 'success'], atencao: ['Atenção', 'warning'], critico: ['Falha', 'danger'], incerto: ['Incerto', 'warning'], nao_usa: ['Não usa', 'neutral'] };
const ago = (sec: number) => (sec < 90 ? `${Math.round(sec)} s` : sec < 5400 ? `${Math.round(sec / 60)} min` : sec < 172800 ? `${Math.round(sec / 3600)} h` : `${Math.round(sec / 86400)} dias`);
const mins = (m: Row) => (m.n ? `${ago(Number(m.p50) * 60)} (${m.n} chamado${m.n > 1 ? 's' : ''})` : 'sem registro');
/** Valor com unidade. Sinal vencido não mostra número: mostra quando foi visto. */
export function signalText(s: Row, x: Tools): string {
  if (s.state === 'nao_usa') return 'Recurso não usado';
  if (s.value == null) return s.at ? `Último sinal em ${x.when(s.at)}` : 'Sem informação';
  if (s.key === 'imagem') return `Última imagem há ${ago(Number(s.value))}`;
  if (s.key === 'atendimento') return Number(s.value) < 1 ? 'Agora' : `Há ${ago(Number(s.value) * 60)}`;
  if (s.key === 'ensaio') return Number(s.value) < 1 ? 'Hoje' : `Há ${s.value} dia(s)`;
  if (s.key === 'autonomia') return `${s.value}${s.unit}`;
  return `${s.value} ${s.unit}`;
}
const PLAN: Record<string, any> = { ok: { title: 'Nada a fazer agora', why: 'O sinal está atual e dentro do esperado.', tone: 'success', steps: [] }, nao_usa: { title: 'Recurso não usado', why: 'Não conta como falha.', tone: 'neutral', steps: [] }, critico: { title: 'Assumir o chamado e seguir a contingência', why: 'Falha confirmada: coloque uma pessoa no local.', tone: 'danger', steps: [{ label: 'Abrir contingência', to: 'areas?a=contingencia' }] }, atencao: { title: 'Conferir antes que vire falha', why: 'O sinal saiu do normal.', tone: 'warning', steps: [{ label: 'Abrir alertas e plantão', to: 'areas?a=alertas' }] }, incerto: { title: 'Confirmar por telefone', why: 'O sinal venceu. Sem informação não quer dizer que está tudo bem.', tone: 'warning', steps: [{ label: 'Abrir contingência', to: 'areas?a=contingencia' }] } };
function Signals({ v, x }: { v: Row; x: Tools }) {
  const open = (v.tickets || []).filter((r: Row) => !r.closed_at);
  return <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="Sinais">{v.signals.map((s: Row) => <li key={s.key} data-signal={s.key} data-state={s.state}><OpenCard className="h-full space-y-1" title={s.label} value={signalText(s, x)} tone={s.state === 'critico' ? 'danger' : ['atencao', 'incerto'].includes(s.state) ? 'warning' : 'neutral'} note={{ plan: PLAN[s.state], calc: `${s.why ? `${s.why} ` : ''}${s.at ? `Último sinal em ${x.when(s.at)}.` : 'Nenhum sinal recebido.'}`, lines: { title: 'Chamados em aberto', rows: open.map((r: Row) => ({ title: `${r.number} · ${r.title}`, sub: when(r, x).filter(Boolean).join(' · '), tag: state(r.state) })) } }}><div className="flex flex-wrap justify-between gap-2"><h3 className="text-sm font-semibold">{s.label}</h3><Badge tone={S[s.state][1]}>{S[s.state][0]}</Badge></div><p className="font-semibold">{signalText(s, x)}</p>{s.why && <p className="text-sm text-muted">{s.why}</p>}</OpenCard></li>)}</ul>;
}
function Times({ t }: { t: Row }) {
  return <Numbers label="Tempos, metade dos casos" list={[['Tempo para detectar', mins(t.detect)], ['Tempo para assumir', mins(t.assume)], ['Tempo para recuperar', mins(t.recover)]]} />;
}
const when = (r: Row, x: Tools) => [`Começou em ${x.when(r.since)}, detectado em ${x.when(r.opened_at)}`, r.recovered_at && `Sinal voltou em ${x.when(r.recovered_at)}`, r.returns > 0 && `O problema voltou ${r.returns}x`];
const close: ActionSpec = { a: 'close', l: 'Encerrar', when: (r) => !!r.recovered_at && !r.closed_at, f: [{ n: 'note', l: 'O que foi feito', t: 'area', r: true, max: 300 }], ok: 'Chamado encerrado.' };
const LISTS: ListSpec[] = [{ k: 'chamados', l: 'Chamados', rows: (v) => v.tickets, empty: 'Nenhum chamado', title: (r) => `${r.number} · ${r.title}`, group: (r) => (r.closed_at ? [2, 'Encerrados'] : r.recovered_at ? [1, 'Recuperados, aguardando encerramento'] : [0, 'Em aberto']), badge: (r) => [state(r.state)], sub: (r, x) => [r.device, `Responsável: ${r.assumed_by || r.assignee || 'administração'}`, ...when(r, x), r.note],
  add: [{ a: 'check', l: 'Conferir agora', ask: 'Lê os sinais e atualiza os chamados. Nenhum comando é enviado a equipamento.', ok: 'Sinais conferidos.' }],
  actions: [{ a: 'take', l: 'Assumir', tone: 'primary', when: (r) => !r.closed_at && !r.assumed_at, ask: 'Você fica responsável por este chamado.', ok: 'Chamado assumido.' }, { a: 'assign', l: 'Passar para', when: (r) => !r.closed_at, f: [{ n: 'user_id', l: 'Pessoa', t: 'select', r: true, o: team }], ok: 'Chamado passado adiante.' }, close] }];

function BoardPage({ spec }: { spec: AreaSpec }) {
  const t = useTenant(), x = useMemo(() => tools(t.tenant.timezone), [t.tenant.timezone]), ops = useOps('continuity_board', undefined, 15000), dlg = useDialog(spec, ops), v = ops.view;
  if (ops.error || !v) return <div className="dk-page"><Header spec={spec} />{ops.error ? <Alert tone="danger">{ops.error} <button className="underline min-h-11" onClick={() => void ops.reload()}>Tentar novamente</button></Alert> : <Spinner />}</div>;
  if (v.tenant.id !== t.tenant.id) return <div className="dk-page"><Header spec={spec} /><Alert tone="danger">Os dados não são deste condomínio. Atualize a página.</Alert></div>;
  return <div className="dk-page"><Header spec={spec} ops={ops} />{v.worst === 'critico' && <Alert tone="danger">Há falha confirmada. Assuma o chamado e siga a contingência com uma pessoa no local.</Alert>}{v.worst === 'incerto' && <Alert tone="warning">Há sinal vencido. Sem informação não quer dizer que está tudo bem: confirme por telefone.</Alert>}
    <Signals v={v} x={x} /><List spec={LISTS[0]} view={v} x={x} open={dlg.open} area={spec.area} /><Times t={v.times} />
    <Panel title="Contingência humana"><div className="dk-pad text-sm space-y-2"><p>De plantão agora: <strong>{v.human.on_duty.filter(Boolean).join(', ') || 'ninguém definido'}</strong></p><p>Telefone de contingência: {v.human.phone ? <a className="underline font-semibold" href={`tel:${v.human.phone}`}>{v.human.phone}</a> : 'não cadastrado'}</p>{v.human.local && <p className="whitespace-pre-wrap">{v.human.local}</p>}<p>Procedimentos: {v.human.procedures.join(', ') || 'nenhum escrito'}</p><p className="text-muted">Quando o sinal volta, nenhum comando é repetido. Confira a posição de portas no local.</p><a className="underline font-semibold min-h-11 inline-flex items-center" href={`/c/${t.tenant.slug}/areas?a=contingencia`} onClick={onLink}>Abrir contingência</a></div></Panel>{dlg.node}</div>;
}

/* Várias portarias: a lista e, um condomínio por vez, o detalhe. Trocar ou perder a delegação apaga o que estava aberto. ---- */
function Portfolio({ title, info, empty, list, detail, every }: { title: string; info: string; empty: string; list: () => Promise<Row>; detail: (tenant: string) => Promise<Row>; every: number }) {
  const x = tools('America/Sao_Paulo'), ops = useRemote(list, async () => ({}), []), [on, setOn] = useState(''), v = ops.view;
  useRefreshWhileVisible(ops.reload, every);
  useEffect(() => { if (on && (ops.error || (v && !v.items.some((i: Row) => i.tenant_id === on && i.authorized !== false)))) setOn(''); }, [v, ops.error, on]);
  if (ops.error) return null;                       // servidor sem esta entrega ou papel sem acesso
  if (!v) return <Spinner />;
  return <section className="space-y-3" aria-label={title}><h2 className="font-semibold">{title}</h2><p className="text-sm text-muted">{info}</p>{!v.items.length ? <Alert>{empty}</Alert> : <ul className="grid gap-3 lg:grid-cols-2">{v.items.map((i: Row) => <li key={i.tenant_id}><Card className="h-full flex flex-wrap items-center justify-between gap-2"><div className="min-w-0"><p className="font-semibold break-words">{i.name}</p><p className="text-sm text-muted">{i.open ? `${i.open} chamado(s) em aberto${i.unassumed ? `, ${i.unassumed} sem ninguém` : ''}` : 'Nenhum chamado em aberto'}</p></div><span className="flex flex-wrap items-center gap-2"><Badge tone={S[i.worst][1]}>{S[i.worst][0]}</Badge>{i.authorized === false ? <span className="text-sm text-muted">Detalhe depende de autorização</span> : <Button variant="secondary" aria-pressed={on === i.tenant_id} onClick={() => setOn(on === i.tenant_id ? '' : i.tenant_id)}>{on === i.tenant_id ? 'Fechar' : 'Ver sinais'}</Button>}</span></Card></li>)}</ul>}
    {on && <Detail key={on} tenant={on} read={detail} x={x} every={every} onGone={() => { setOn(''); void ops.reload(); }} />}</section>;
}
function Detail({ tenant, read, x, every, onGone }: { tenant: string; read: (tenant: string) => Promise<Row>; x: Tools; every: number; onGone: () => void }) {
  const ops = useRemote(() => read(tenant), async () => ({}), [tenant]), v = ops.view;
  useRefreshWhileVisible(ops.reload, every);
  if (ops.error) return <Alert tone="danger">{ops.error} <button className="underline min-h-11" onClick={onGone}>Voltar à lista</button></Alert>;
  if (!v || v.tenant_id !== tenant) return <Spinner />;
  return <Card className="space-y-4"><h3 className="font-semibold text-lg">{v.name}</h3><Signals v={v} x={x} />{v.tickets.length > 0 && <ul className="divide-y divide-line text-sm">{v.tickets.map((r: Row) => <li key={r.number} className="py-2 flex flex-wrap justify-between gap-2"><div><strong>{r.number} · {r.title}</strong><p className="text-muted">{when(r, x).filter(Boolean).join(' · ')}</p></div><span className="flex gap-1 items-start"><Badge tone={state(r.state)[1]}>{state(r.state)[0]}</Badge>{!r.assigned && <Badge tone="danger">Sem responsável</Badge>}</span></li>)}</ul>}<Times t={v.times} /></Card>;
}
export function OrgContinuity({ org }: { org: string }) {
  return <Portfolio key={org} every={20000} title="Continuidade das portarias" info="Só situação, idade do sinal e chamado, de quem delegou a continuidade. Sem imagens, nomes ou telefones." empty="Nenhum condomínio delegou a continuidade. O síndico delega em Configurações, Recursos e acessos." list={() => rpc('org_continuity', { p_org: org })} detail={(p_tenant) => rpc('org_continuity', { p_org: org, p_tenant })} />;
}
export function PlatformContinuity() {
  return <Portfolio every={60000} title="Continuidade das portarias" info="Situação geral de quem contratou o painel. Os sinais de um condomínio dependem da autorização de suporte dele, com prazo." empty="Nenhum condomínio usa o painel de continuidade." list={() => rpc('platform_continuity', {})} detail={(p_tenant) => rpc('platform_continuity', { p_tenant })} />;
}

export const PAINEL: AreaSpec = {
  key: 'painel-continuidade', area: 'continuity_board', module: 'continuity_board', group: 'Continuidade', title: 'Painel de continuidade', who: ['admin'], page: BoardPage, lists: LISTS, info: 'Sinal, imagem, fila, canal de reserva, autonomia e ensaio em um lugar, com um chamado por incidente.',
  help: { how: ['Comece pelo que está em falha ou incerto.', 'Assuma o chamado: ele fica com você até o sinal voltar.', 'Siga a contingência com uma pessoa no local.', 'Encerre contando o que foi feito.'], example: 'O gateway estava ativo, mas a câmera da garagem parou há 7 minutos: um chamado só, com responsável.', train: ['Diferenciar sinal incerto de sinal normal.', 'Assumir e encerrar um chamado depois da volta.'] },
};
