/** Entrega 75 · A5 resumo do turno, A6 meu dia, S1 previsão de lotação e S7 ajuda com retorno humano. */
import React, { useEffect, useRef, useState } from 'react';
import { CalendarCheck2, ChevronRight, HandHelping, Inbox, Phone, Printer } from 'lucide-react';
import { Alert, Badge, Button, Field, Input, Modal, Select, Spinner, toast } from '../../components/ui';
import { EmptyState, Panel } from '../../components/desk';
import { friendly, newKey, rpc } from '../../lib/api';
import { navigate, onLink, useQuery } from '../../lib/router';
import { useSession } from '../../lib/session';
import { useTenant } from '../../lib/tenant';
import { useResident } from '../../pages/resident/ResidentShell';
import { Actions, ActionSpec, AreaSpec, Header, List, ListSpec, Opt, reason, Row, team, Tone, Tools, tools, unitField, units, useDialog, useOps, word, Numbers } from '../kit';

const G = 'Rotina', staff: AreaSpec['who'] = ['admin', 'porteiro'];
/** Última resposta boa desta pessoa: sem conexão a tela continua legível e avisa que está parada. */
function useKept(ops: { view: Row | null }) {
  const user = useSession().session?.user.id, kept = useRef<{ user?: string; view: Row } | null>(null);
  if (ops.view) kept.current = { user, view: ops.view };
  return ops.view || (kept.current?.user === user ? kept.current!.view : null);
}
const Stale = ({ error, reload }: { error: string; reload: () => void }) => <Alert tone="warning">{error} Mostrando a última consulta. <button className="underline min-h-11" onClick={reload}>Tentar novamente</button></Alert>;
const Failed = ({ error, reload }: { error: string; reload: () => void }) => <Alert tone="danger">{error} <button className="underline min-h-11" onClick={reload}>Tentar novamente</button></Alert>;

/* A5 ----------------------------------------------------------------------------------------------------------------- */
const CHANGE: Record<string, [string, Tone]> = { novo: ['Novo', 'accent'], mudou: ['Mudou de situação', 'accent'], responsavel: ['Mudou o responsável', 'accent'], encerrado: ['Encerrado', 'success'] };
const said = (s?: string | null) => ({ contingencia: 'Contingência', concluida: 'Concluída', manha: 'Manhã', na_fila: 'Na fila', balcao: 'Balcão', saiu: 'Saiu', dentro: 'No condomínio' } as Record<string, string>)[String(s)] || word(s);
const DIGEST: ListSpec = {
  k: 'fatos', l: 'Fatos do turno', rows: (v) => v.items, empty: 'Nada em aberto e nada novo desde o último aceite', title: (r) => r.title,
  group: (r) => (!r.open ? [4, 'Encerrados desde o último aceite'] : r.unowned ? [0, 'Sem responsável'] : r.urgent || r.late ? [1, 'Urgente ou fora do prazo'] : r.change !== 'segue' ? [2, 'Novidades desde o último aceite'] : [3, 'Continuam em aberto']),
  badge: (r) => [[word(r.kind), 'neutral'], ...(CHANGE[r.change] ? [CHANGE[r.change]] : []), ...(r.urgent ? [['Urgente', 'danger']] : []), ...(r.late ? [['Fora do prazo', 'danger']] : [])] as [string, Tone][],
  sub: (r, x) => [r.from ? `Situação: ${said(r.from)}, agora ${said(r.state).toLowerCase()}` : `Situação: ${said(r.state)}`, r.open ? (r.unowned ? 'Sem responsável' : `Responsável: ${r.owner}${r.before ? `, antes ${r.before}` : ''}`) + (r.due_at ? ` · prazo ${x.when(r.due_at)}` : '') : r.owner && `Encerrado por ${r.owner}`, r.open ? r.since && `Desde ${x.when(r.since)}` : r.at && `Em ${x.when(r.at)}`, r.post && `Posto: ${r.post}`],
  actions: [{ a: 'open', l: 'Ver registro' }, { a: 'assign', l: 'Definir responsável', when: (r) => r.open, x: (r) => ({ ref: r!.ref }), f: [{ n: 'user_id', l: 'Responsável', t: 'select', o: team, r: true, d: (_, r) => r?.owner_id }, { n: 'due_at', l: 'Prazo', t: 'moment' }], ok: 'Responsável definido. A pendência continua a mesma.' }],
};
function DigestPage({ spec }: { spec: AreaSpec }) {
  const t = useTenant(), x = tools(t.tenant.timezone), ops = useOps(spec.area), v = useKept(ops), dlg = useDialog(spec, ops), [mine, setMine] = useState(false), [rec, setRec] = useState<Row | null>(null);
  const base = `/c/${t.tenant.slug}`, away = v?.post ? v.items.filter((i: Row) => i.here === false).length : 0, shown = v && mine ? { ...v, items: v.items.filter((i: Row) => i.here !== false) } : v;
  const see = async (r: Row) => { setRec({ loading: true, title: r.title }); try { setRec((await rpc<Row>('ops_view', { p_tenant: t.tenant.id, p_area: spec.area, p_args: { ref: r.ref } })).record); } catch (e) { setRec({ title: r.title, error: friendly(e) }); } };
  const open = (a: ActionSpec, r?: Row) => (a.a === 'open' ? void see(r!) : dlg.open(a, r));
  // O que vale como lido é o que estava na tela no momento do toque, não o que a atualização automática trouxer depois.
  const accept = () => dlg.open({ a: 'ack', l: 'Confirmar aceite', ask: `Confirmo que li os ${v!.items.length} fatos deste resumo. O que não está nesta tela fica no próximo.`, x: (r) => ({ seen: r!.seen }), ok: (r) => r.note || (r.repeated ? 'Esta passagem já tinha aceite.' : 'Aceite registrado.') }, { id: v!.last.id, seen: Object.fromEntries(v!.items.map((i: Row) => [i.ref, i.stamp])) });
  const waits = v?.last && !v.last.received_at;
  return <div className="dk-page"><Header spec={spec} ops={ops} />
    {ops.error && (v ? <Stale error={ops.error} reload={() => void ops.reload()} /> : <Failed error={ops.error} reload={() => void ops.reload()} />)}
    {!v ? !ops.error && <Spinner /> : <>
      <section className="dk-panel p-4 space-y-3" aria-label="Situação do turno">
        <p className="text-sm">{v.since ? <>Desde o aceite de <strong>{v.since_by || 'Equipe'}</strong>, {x.when(v.since)}.</> : 'Primeiro resumo: ainda não há aceite registrado.'}{v.post ? ` Você está em ${v.post}.` : ''}</p>
        <Numbers list={[['Em aberto', v.counts.open], ['Sem responsável', v.counts.unowned], ['Novidades', v.counts.news], ['Encerrados', v.counts.closed], ['Volumes recebidos', v.parcels.received], ['Volumes entregues', v.parcels.picked]]} around={[DIGEST, v, x]} />
        {v.last && <p className="text-sm"><strong>Última passagem:</strong> {v.last.by || 'Equipe'}, {x.when(v.last.closed_at)}. {v.last.note || 'Sem nota.'}{v.last.received_at ? ` Aceite de ${v.last.received_by || 'equipe'}.` : ''}</p>}
        {waits && (v.shift?.mine ? <Button onClick={accept} disabled={!!ops.error}>Confirmar aceite</Button> : <p className="text-sm">Assuma o turno na <a className="underline inline-flex min-h-11 items-center" href={`${base}/central`} onClick={onLink}>Central da portaria</a> para confirmar o aceite.</p>)}
      </section>
      {away > 0 && <div className="dk-seg" role="group" aria-label="Posto"><button type="button" aria-pressed={!mine} onClick={() => setMine(false)}>Todos os postos</button><button type="button" aria-pressed={mine} onClick={() => setMine(true)}>Só {v.post}</button></div>}
      {mine && away > 0 && <p className="text-sm" role="status">{away === 1 ? '1 fato de outro posto não aparece neste filtro.' : `${away} fatos de outros postos não aparecem neste filtro.`}</p>}
      <List spec={DIGEST} view={shown!} x={x} open={open} area={spec.area} />{v.more > 0 && <Alert>Mostrando os 40 encerramentos mais recentes. {v.more === 1 ? 'Outro 1 fica' : `Outros ${v.more} ficam`} para o próximo resumo, depois deste aceite.</Alert>}
      {v.metrics && <Panel title="Últimos 30 dias"><p className="dk-pad text-sm">{v.metrics.reads ? `${v.metrics.reads} aceites. Tempo mediano entre a passagem e o aceite: ${Number(v.metrics.median_minutes).toLocaleString('pt-BR')} min. Fatos sem responsável no aceite: ${v.metrics.unowned}. Pendências que atravessaram a troca sem mudança: ${v.metrics.carried}.` : 'Ainda não há aceites para medir.'}</p></Panel>}
    </>}
    {rec && <Modal title={rec.title || 'Registro'} onClose={() => setRec(null)}>{rec.loading ? <Spinner /> : rec.error ? <Alert tone="danger">{rec.error}</Alert> : <div className="space-y-3 text-sm"><p><Badge tone={rec.open ? 'warning' : 'success'}>{said(rec.state)}</Badge></p>{[rec.unit, rec.post && `Posto: ${rec.post}`, rec.text, rec.at && `Última mudança: ${x.when(rec.at)}`, rec.by && `Encerrado por ${rec.by}`].filter(Boolean).map((s) => <p key={s} className="break-words">{s}</p>)}<Button onClick={() => navigate(`${base}/areas?a=${rec.area}`)}>Abrir na tela de origem</Button></div>}</Modal>}
    {dlg.node}</div>;
}

/* A6 ----------------------------------------------------------------------------------------------------------------- */
const DAY: Record<string, [string, string, Tone]> = { decidir: ['Precisa da sua resposta', 'Responder', 'warning'], liberado: ['Para retirar', 'Liberado', 'success'], aguardando: ['Em andamento', 'Aguardando', 'neutral'], hoje: ['Hoje', 'Hoje', 'accent'], respondido: ['Respondidos', 'Respondido', 'success'], vencido: ['Prazo vencido', 'Vencido', 'danger'] };
const dueText = (r: Row, x: Tools) => { const at = r.due_at || r.at; if (!at) return ''; const same = x.when(at).slice(0, 10) === x.when(new Date().toISOString()).slice(0, 10), when = same ? x.when(at).slice(-5) : x.when(at); return r.state === 'vencido' ? `Venceu ${same ? 'às ' : 'em '}${when}` : r.due_at ? `Responder até ${when}` : r.state === 'liberado' ? `Desde ${when}` : r.state === 'hoje' ? `Às ${x.when(at).slice(-5)}` : when; };
function DayLink({ r, x, base }: { r: Row; x: Tools; base: string }) {
  return <a href={`${base}/${r.go}`} onClick={onLink} className="dk-area flex-1 min-w-0" data-day={r.source}><span className="dk-area-text"><strong className="break-words">{r.title}</strong><span>{[dueText(r, x), r.unit].filter(Boolean).join(' · ')}</span>{r.detail && <span>{r.detail}</span>}</span><Badge tone={DAY[r.state][2]}>{DAY[r.state][1]}</Badge><ChevronRight aria-hidden /></a>;
}
function DayPage({ spec }: { spec: AreaSpec }) {
  const t = useTenant(), res = useResident(), x = tools(t.tenant.timezone), ops = useOps(spec.area, res?.unit ? { unit_id: res.unit } : {}), base = `/c/${t.tenant.slug}`, v = ops.view, [busy, setBusy] = useState('');
  const dismiss = async (r: Row) => { setBusy(r.ref); try { await ops.run('dismiss', { ref: r.ref }, newKey()); await ops.reload(); } catch (e) { toast.error(friendly(e)); } finally { setBusy(''); } };
  return <div className="dk-page"><Header spec={spec} ops={ops} />
    {ops.error ? <Failed error={`Não foi possível verificar suas tarefas agora. Isso não quer dizer que não há nada. ${ops.error}`} reload={() => void ops.reload()} /> : !v ? <Spinner />
      : !v.items.length ? <Panel><EmptyState icon={CalendarCheck2} title="Nada pendente agora" text="Quando houver uma decisão, um volume liberado ou uma atividade de hoje, aparece aqui." /></Panel>
      : Object.keys(DAY).filter((k) => v.items.some((i: Row) => i.state === k)).map((k) => <section key={k} aria-label={DAY[k][0]} className="space-y-3"><h2 className="font-semibold">{DAY[k][0]}</h2><ul className="space-y-3">{v.items.filter((i: Row) => i.state === k).map((r: Row) => <li key={r.ref} className="flex flex-col sm:flex-row sm:items-center gap-2"><DayLink r={r} x={x} base={base} />{r.can_dismiss && <Button variant="ghost" loading={busy === r.ref} onClick={() => void dismiss(r)} aria-label={`Tirar da lista: ${r.title}`}>Tirar da lista</Button>}</li>)}</ul></section>)}
    <p className="text-sm text-muted">Esta lista só lembra e leva à tela certa. Prazo vencido não autoriza nada. Balcão e interfone continuam disponíveis.</p></div>;
}
/** Início do morador: até três tarefas além das encomendas, que já aparecem na própria tela. */
export function DayBlock() {
  const t = useTenant(), r = useResident(), x = tools(t.tenant.timezone), ops = useOps('my_day', r.unit ? { unit_id: r.unit } : {}, 30000), base = `/c/${t.tenant.slug}`;
  if (ops.error) return <p className="text-sm" role="status">Não foi possível verificar o seu dia agora. <button className="underline min-h-11" onClick={() => void ops.reload()}>Tentar novamente</button></p>;
  if (!ops.view) return null;
  const list = ops.view.items.filter((i: Row) => i.source !== 'encomenda'), first = list.slice(0, 3);
  return <section className="pr-section" aria-labelledby="meu-dia-h" data-e75="meu-dia"><div className="pr-section-head"><h2 id="meu-dia-h">Meu dia</h2><a href={`${base}/areas?a=meu-dia`} onClick={onLink}>{list.length > first.length ? `Ver tudo (${ops.view.items.length})` : 'Abrir meu dia'}</a></div>
    {first.length ? <ul className="space-y-3">{first.map((i: Row) => <li key={i.ref} className="flex"><DayLink r={i} x={x} base={base} /></li>)}</ul> : <p className="text-sm text-muted">Nenhuma decisão pendente e nenhuma atividade para hoje.</p>}</section>;
}

/* S1 ----------------------------------------------------------------------------------------------------------------- */
const LEVEL: Record<string, [string, Tone]> = { acima: ['Acima da capacidade', 'danger'], risco: ['Pode lotar', 'warning'], folga: ['Com folga', 'success'] };
const WEEK = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'], num = (n: unknown) => Number(n).toLocaleString('pt-BR');
const hour = (iso: string, tz: string) => new Date(iso).toLocaleTimeString('pt-BR', { timeZone: tz, hour: '2-digit', minute: '2-digit' });
const dayName = (d: string) => `${WEEK[new Date(d + 'T12:00:00Z').getUTCDay()]}, ${d.slice(8, 10)}/${d.slice(5, 7)}`;
function Range({ d, cap, top }: { d: Row; cap: number; top: number }) {
  const at = (n: number) => `${Math.min(100, (100 * n) / top)}%`;
  return <div className="relative h-6 mt-1" aria-hidden title={`Mínimo ${d.low}, provável ${d.likely}, máximo ${d.high}. Capacidade ${cap}.`}><span className="absolute inset-x-0 top-1/2 -translate-y-1/2 h-2 rounded bg-surface-2" /><span className="absolute top-1/2 -translate-y-1/2 h-2 rounded bg-line" style={{ left: at(d.low), width: `calc(${at(d.high)} - ${at(d.low)})`, minWidth: 4 }} /><span className="absolute top-1/2 h-3.5 w-3.5 rounded-full bg-primary ring-2 ring-surface" style={{ left: at(d.likely), transform: 'translate(-50%, -50%)' }} /><span className="absolute inset-y-0 border-l-2 border-danger" style={{ left: at(cap) }} /></div>;
}
function Flow({ l }: { l: Row }) {
  const days = WEEK.map((name, i) => ({ name, rows: l.flow.filter((f: Row) => f.dow === i) as Row[] })).filter((d) => d.rows.length);
  return <details className="text-sm"><summary className="cursor-pointer min-h-11 content-center font-semibold">Entradas e saídas por dia e horário</summary><div className="overflow-x-auto"><table className="w-full text-left"><thead><tr>{['Dia', 'Entram', 'Saem', 'Maior movimento'].map((h) => <th key={h} scope="col" className="py-2 pr-3 font-semibold">{h}</th>)}</tr></thead><tbody>{days.map((d) => { const best = [...d.rows].sort((a, b) => b.in + b.out - a.in - a.out)[0], sum = (k: string) => num(d.rows.reduce((s, f) => s + Number(f[k]), 0).toFixed(1)); return <tr key={d.name} className="border-t border-line"><th scope="row" className="py-2 pr-3 font-normal">{d.name}</th><td className="pr-3">{sum('in')}</td><td className="pr-3">{sum('out')}</td><td>{best.hour}h ({num(best.in)} entram, {num(best.out)} saem)</td></tr>; })}</tbody></table></div><p className="text-muted mt-2">Média por semana observada, no horário do condomínio.</p></details>;
}
function ForecastPage({ spec }: { spec: AreaSpec }) {
  const t = useTenant(), ops = useOps(spec.area, {}, 600000), v = ops.view, x = tools(t.tenant.timezone), tz = t.tenant.timezone, dlg = useDialog(spec, ops);
  return <div className="dk-page"><Header spec={spec} ops={ops} />
    {ops.error ? <Failed error={ops.error} reload={() => void ops.reload()} /> : !v ? <Spinner label="Calculando com o histórico da guarita" /> : !v.locations.length ? <Panel><EmptyState icon={Inbox} title="Nenhuma guarita ativa" /></Panel> : v.locations.map((l: Row) => {
      const cap = l.capacity || 0, top = Math.max(cap * 1.2, ...l.days.map((d: Row) => d.high)), s = l.suggestion, planned = s && v.plans.includes(`capacity:${l.id}:${s.day}`);
      return <Panel key={l.id} title={l.name}><div className="dk-pad space-y-4">
        <Numbers list={[['Guardados agora', num(l.now)], ['Capacidade', cap ? num(cap) : 'Não cadastrada'], ['Estantes cheias', num(l.full)], ...(l.hours_over != null ? [['Horas acima da capacidade em 28 dias', num(l.hours_over)] as [string, string]] : [])]} label={l.name} />
        {l.reason && <Alert tone="warning"><strong>Falta base para prever.</strong> {l.reason === 'sem_capacidade' ? 'Cadastre as estantes desta guarita e quantos volumes cabem em cada uma, em Configurações.' : `Há ${l.sample.weeks} semana(s) e ${l.sample.in} entrada(s) registradas. São necessárias pelo menos ${l.sample.min_weeks} semanas e ${l.sample.min_entries} entradas.`}</Alert>}
        {s && <section className="rounded-xl border border-line p-4 space-y-2" aria-label="Sugestão"><h3 className="font-semibold">Prepare {dayName(s.day).toLowerCase()}</h3><p className="text-sm">Pico previsto às {hour(s.peak_at, tz)}. Reforce o atendimento a partir das {hour(s.help_from, tz)}{s.missing > 0 ? `. No pior caso faltam ${s.missing} lugar(es)` : ''}.</p><p className="text-sm">{s.areas.length ? `Área alternativa: ${s.areas.map((a: Row) => `${a.name} (${a.free} livres agora${a.contingency ? ', contingência' : ''})`).join(', ')}.` : 'Nenhuma área alternativa com espaço cadastrada.'}</p>{v.can_plan && (planned ? <p className="text-sm font-semibold">Tarefa já criada no plantão.</p> : <Button variant="secondary" onClick={() => dlg.open({ a: 'plan', l: 'Criar tarefa no plantão', ask: 'O plantão recebe o horário do pico e do reforço. Nenhum volume é movido.', x: () => ({ location_id: l.id }), ok: (r) => r.note })}>Criar tarefa no plantão</Button>)}<p className="text-xs text-muted">É uma previsão, com margem de erro. Nada é movido automaticamente.</p></section>}
        {l.days.length > 0 && <section aria-label="Próximos dias" className="space-y-3"><h3 className="font-semibold">Pico de cada dia</h3><p className="text-xs text-muted">O ponto é o valor provável, a faixa vai do mínimo ao máximo e a linha vertical é a capacidade.</p><ul className="space-y-3">{l.days.map((d: Row) => <li key={d.day}><div className="flex flex-wrap items-center justify-between gap-2 text-sm"><strong>{dayName(d.day)}</strong><Badge tone={LEVEL[d.level][1]}>{LEVEL[d.level][0]}</Badge></div><p className="text-sm">Às {hour(d.peak_at, tz)}: provável {d.likely}, de {d.low} a {d.high}, em {cap} lugares.</p><Range d={d} cap={cap} top={top} /></li>)}</ul></section>}
        {l.check && <p className="text-sm"><strong>Conferência:</strong> de {x.day(l.check.test_from)} a {x.day(l.check.test_until)}, sem usar esses dias no cálculo, a previsão errou {num(l.check.error)} volume(s) em média e a média histórica errou {num(l.check.mean_error)}. {l.check.result === 'melhor' ? 'A previsão acertou mais.' : l.check.result === 'pior' ? 'A média histórica acertou mais: a rotina mudou, use a faixa com cautela.' : 'As duas acertaram igual.'} O valor real ficou dentro da faixa em {num(l.check.inside_pct)}% das horas.</p>}
        {!l.reason && <p className="text-xs text-muted">Base: {l.sample.weeks} semanas, {num(l.sample.in)} entradas e {num(l.sample.out)} saídas, de {x.when(l.sample.from)} a {x.when(l.sample.until)}. A faixa mostra a menor e a maior variação vista no mesmo dia da semana e horário.{!l.check ? ' Ainda não há período posterior suficiente para conferir o acerto.' : ''}</p>}
        {l.shelves.length > 0 && <details className="text-sm"><summary className="cursor-pointer min-h-11 content-center font-semibold">Estantes ({l.shelves.length})</summary><ul className="space-y-1">{l.shelves.map((k: Row) => <li key={k.id} className="flex flex-wrap gap-2 items-center"><span>{k.name}: {k.used} de {k.capacity}</span>{k.full && <Badge tone="danger">Cheia</Badge>}{k.contingency && <Badge>Contingência</Badge>}</li>)}</ul></details>}
        {l.flow.length > 0 && <Flow l={l} />}
      </div></Panel>;
    })}{dlg.node}</div>;
}

/* S7 ----------------------------------------------------------------------------------------------------------------- */
export const NEEDS: Opt[] = [['retirada', 'Retirar encomenda'], ['visita', 'Visita ou convite'], ['acesso', 'Entrada ou portão'], ['informacao', 'Informação'], ['outro', 'Outro assunto']];
const need = (k: string) => NEEDS.find(([n]) => n === k)?.[1] || k;
const HELP: Record<string, [string, Tone]> = { na_fila: ['Na fila', 'warning'], assumido: ['Alguém assumiu', 'success'], em_contato: ['Em atendimento', 'success'], contingencia: ['Procure uma pessoa', 'danger'], concluido: ['Encerrado', 'neutral'], cancelado: ['Cancelado', 'neutral'] };
/** Alternativa humana, sempre visível. No totem o telefone é só texto: um link de chamada tiraria o aparelho da tela. */
export function HumanWay({ info, dial = true, big }: { info?: Row | null; dial?: boolean; big?: boolean }) {
  const p = info || {};
  return <section className="rounded-xl border-2 border-line p-4 space-y-2" aria-label="Fale com uma pessoa"><h2 className={`font-semibold ${big ? 'text-xl' : 'text-lg'}`}>Fale com uma pessoa</h2><p className="text-lg">{p.place ? `Procure: ${p.place}` : 'Procure a portaria ou a administração.'}</p>
    {p.phone && (dial ? <a href={`tel:${p.phone}`} className="inline-flex items-center gap-2 min-h-12 text-xl font-semibold underline"><Phone className="w-5 h-5" aria-hidden />{p.phone}</a> : <p className="text-xl">Telefone: <strong>{p.phone}</strong></p>)}
    {p.human_hours && <p>Atendimento humano: {p.human_hours}</p>}{p.accessible && <p>{p.accessible}</p>}<p className="text-sm">A entrada só é aberta por uma pessoa, depois de conferir. Falta de resposta não libera ninguém.</p></section>;
}
/** Confere só a permissão e desliga na hora: nada é gravado. */
export async function micState(): Promise<'permitida' | 'recusada' | 'indisponivel'> {
  if (!navigator.mediaDevices?.getUserMedia) return 'indisponivel';
  try { (await navigator.mediaDevices.getUserMedia({ audio: true })).getTracks().forEach((k) => k.stop()); return 'permitida'; }
  catch (e: any) { return e?.name === 'NotAllowedError' || e?.name === 'SecurityError' ? 'recusada' : 'indisponivel'; }
}
const store = { get: (k: string): Row | null => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } }, set: (k: string, v: Row) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* sem armazenamento: a tela funciona igual */ } } };
/** Envio que não se perde: guarda o mesmo pedido e tenta de novo quando a rede volta. */
function useSend(send: (d: Row, request: string) => Promise<void>) {
  const [error, setError] = useState(''), [busy, setBusy] = useState(false), wait = useRef<{ d: Row; request: string } | null>(null), fn = useRef(send); fn.current = send;
  const go = async (d?: Row) => { if (d) wait.current = { d, request: wait.current?.request || newKey() }; const w = wait.current; if (!w) return; setBusy(true); setError(''); try { if (!navigator.onLine) throw new Error('Sem conexão.'); await fn.current(w.d, w.request); wait.current = null; } catch (e) { setError(friendly(e)); } finally { setBusy(false); } };
  const again = useRef(go); again.current = go;
  useEffect(() => { const on = () => void again.current(); addEventListener('online', on); return () => removeEventListener('online', on); }, []);
  return { error, busy, go, drop: () => { wait.current = null; setError(''); } };
}
const NotSent = ({ error, retry }: { error: string; retry: () => void }) => <Alert tone="danger"><strong>Seu pedido ainda não foi enviado.</strong> {error} Tentamos de novo quando a conexão voltar. Se for urgente, fale com uma pessoa. <button type="button" className="underline min-h-11" onClick={retry}>Tentar agora</button></Alert>;
/** O texto vem do servidor; com o fuso em mãos, a hora mostrada sai do próprio prazo. */
function Ticket({ r, tz, children }: { r: Row; tz?: string; children?: React.ReactNode }) {
  const text = tz && r.due_at ? String(r.message).replace(/\d\d:\d\d/, hour(r.due_at, tz)) : r.message;
  return <section className="dk-panel p-5 space-y-3" aria-label={`Protocolo ${r.code}`}><div className="flex flex-wrap items-center justify-between gap-2"><p className="text-sm">Protocolo<strong className="block text-3xl tracking-wide">{r.code}</strong></p><Badge tone={HELP[r.state][1]}>{HELP[r.state][0]}</Badge></div><p role="status" aria-live="polite" className="text-xl font-semibold">{text}</p>{r.voice === 'recusada' && !r.closed_at && <p>O microfone foi recusado. Tudo bem: o pedido seguiu sem voz e uma pessoa vai procurar você.</p>}{r.voice === 'indisponivel' && !r.closed_at && <p>Este aparelho não tem microfone disponível. O pedido seguiu sem voz.</p>}{r.outcome && <p>Resultado: {r.outcome}</p>}{children}</section>;
}
function Pick({ value, set }: { value: string; set: (k: string) => void }) {
  return <fieldset className="space-y-2"><legend className="text-lg font-semibold mb-2">Com o que podemos ajudar?</legend><div className="grid gap-2 sm:grid-cols-2">{NEEDS.map(([k, l]) => <label key={k} className={`flex items-center gap-3 min-h-14 px-4 rounded-xl border-2 text-lg cursor-pointer ${value === k ? 'border-primary bg-surface-2 font-semibold' : 'border-line'}`}><input type="radio" name="ajuda" className="w-5 h-5" checked={value === k} onChange={() => set(k)} />{l}</label>)}</div></fieldset>;
}
const Big = ({ children, ...p }: React.ComponentProps<typeof Button>) => <Button {...p} className="w-full text-xl" style={{ minHeight: 64 }}>{children}</Button>;
function ResidentHelp({ ops, view }: { ops: ReturnType<typeof useOps>; view: Row | null }) {
  const t = useTenant(), res = useResident(), key = `pp_ajuda:${t.tenant.id}`, [open, setOpen] = useState(useQuery('nova') === '1'), [d, set] = useState<Row>({ need: 'outro' }), info = view?.public || store.get(key), base = `/c/${t.tenant.slug}`;
  useEffect(() => { if (view?.public) store.set(key, view.public); }, [view, key]);
  const send = useSend(async (x, request) => { await ops.run('ask', x, request); setOpen(false); set({ need: 'outro' }); await ops.reload(); });
  const submit = async (e: React.FormEvent) => { e.preventDefault(); const voice = d.voice ? await micState() : 'sem_voz'; await send.go({ need: d.need, voice, contact: d.contact || undefined, unit_id: d.unit_id || res?.unit || (res?.units.length === 1 ? res.units[0].id : undefined) }); };
  const quick = async (a: string, r: Row) => { try { await ops.run(a, { id: r.id }, newKey()); await ops.reload(); } catch (e) { toast.error(friendly(e)); } };
  const list: Row[] = view?.items || [], live = list.filter((r) => !r.closed_at), past = list.filter((r) => r.closed_at);
  return <div className="space-y-4 max-w-2xl">
    {ops.error && !view && <Alert tone="warning">Não foi possível carregar seus pedidos. {ops.error} <button className="underline min-h-11" onClick={() => void ops.reload()}>Tentar novamente</button></Alert>}
    {live.map((r) => <Ticket key={r.id} r={r} tz={t.tenant.timezone}><div className="flex flex-wrap gap-2">{r.voice === 'permitida' && t.hasModule('intercom') && <Button onClick={() => navigate(`${base}/interfonia`)}>Falar pelo interfone</Button>}<Button variant="secondary" onClick={() => void quick('cancel', r)}>Não preciso mais</Button></div></Ticket>)}
    {!open ? <Big onClick={() => setOpen(true)}><HandHelping className="w-7 h-7" aria-hidden /> Preciso de ajuda</Big> : <form onSubmit={submit} className="dk-panel p-5 space-y-4"><Pick value={d.need} set={(k) => set({ ...d, need: k })} />
      {(res?.units.length || 0) > 1 && !res?.unit && <Field label="Unidade"><Select required value={d.unit_id || ''} onChange={(e) => set({ ...d, unit_id: e.target.value })}><option value="">Escolha</option>{units(view || {}).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></Field>}
      <Field label="Telefone para retorno (opcional)" hint="Só a portaria vê."><Input type="tel" inputMode="tel" maxLength={20} value={d.contact || ''} onChange={(e) => set({ ...d, contact: e.target.value })} /></Field>
      {t.hasModule('intercom') && <label className="flex items-start gap-3 min-h-11"><input type="checkbox" className="mt-1 w-5 h-5" checked={!!d.voice} onChange={(e) => set({ ...d, voice: e.target.checked })} /><span>Quero falar por voz<span className="block text-sm text-muted">Pede o microfone. Se não puder usar, o pedido segue do mesmo jeito.</span></span></label>}
      {send.error && <NotSent error={send.error} retry={() => void send.go()} />}
      <div className="space-y-2"><Big type="submit" loading={send.busy}>Pedir ajuda</Big><Button type="button" variant="ghost" onClick={() => { send.drop(); setOpen(false); }}>Voltar</Button></div></form>}
    <HumanWay info={info} />
    {past.length > 0 && <Panel title="Pedidos dos últimos 7 dias" count={past.length}><ul className="dk-rows">{past.map((r) => <li key={r.id} className="dk-line"><div><p className="font-semibold">{r.code} · {need(r.need)}</p><p className="text-sm text-muted">{r.outcome || r.message}</p></div>{r.can_again && <Button variant="secondary" onClick={() => void quick('again', r)}>Ainda preciso</Button>}</li>)}</ul></Panel>}
  </div>;
}
const QUEUE: ListSpec = {
  k: 'fila', l: 'Pedidos', rows: (v) => v.items, empty: 'Nenhum pedido de ajuda', search: true, title: (r) => `${r.code} · ${need(r.need)}`,
  group: (r) => (r.closed_at ? [3, 'Encerrados'] : r.state === 'contingencia' ? [0, 'Ninguém assumiu: atenda agora'] : r.state === 'na_fila' ? [1, 'Na fila'] : [2, 'Com alguém']),
  badge: (r) => [HELP[r.state][0] === 'Procure uma pessoa' ? ['Em contingência', 'danger'] : HELP[r.state], ...(r.called ? [['Chamando você', 'accent']] : []), ...(r.requeued ? [[`Voltou ${r.requeued}x`, 'warning']] : []), ...(r.off_duty && !r.closed_at ? [['Fora da escala', 'warning']] : [])] as [string, Tone][],
  sub: (r, x) => [[r.person, r.unit].filter(Boolean).join(' · ') || 'Sem identificação', `${said(r.channel)} · ${x.when(r.at)}${r.post ? ` · ${r.post}` : ''}`, r.owner ? `Com ${r.owner}, retorno até ${x.when(r.due_at)}` : r.target && r.due_at ? `Chamando ${r.target} até ${x.when(r.due_at)}` : '', r.contact && `Telefone: ${r.contact}`, r.voice === 'recusada' || r.voice === 'indisponivel' ? 'Sem microfone: vá até a pessoa ou ligue.' : '', r.detail, r.mine && r.state === 'assumido' && 'Mantenha esta tela aberta ou toque em Já estou com a pessoa. Sem sinal por 3 minutos, o pedido volta para a fila.', r.outcome && `Resultado: ${r.outcome}`],
  more: (r, x) => r.log?.length > 0 && <details className="text-sm"><summary className="cursor-pointer min-h-11 content-center">Histórico ({r.log.length})</summary><ul className="space-y-1">{r.log.map((l: Row, i: number) => <li key={i}>{x.when(l.at)} · {said(l.kind)}{l.by ? ` · ${l.by}` : ''}{l.note ? `: ${l.note}` : ''}</li>)}</ul></details>,
  add: [{ a: 'ask', l: 'Registrar pedido', tone: 'primary', f: [{ n: 'person', l: 'Nome da pessoa', r: true, max: 120 }, { n: 'need', l: 'Assunto', t: 'select', r: true, d: 'outro', o: NEEDS }, { n: 'channel', l: 'Como chegou', t: 'select', r: true, d: 'balcao', o: [['balcao', 'Balcão'], ['telefone', 'Telefone'], ['interfone', 'Interfone']] }, unitField(false), { n: 'contact', l: 'Telefone para retorno', t: 'tel' }, { n: 'detail', l: 'Detalhe', t: 'area', max: 300 }], ok: (r) => `Protocolo ${r.code}. ${r.message}` }],
  actions: [
    { a: 'take', l: 'Assumir', tone: 'primary', when: (r) => ['na_fila', 'contingencia'].includes(r.state), f: [{ n: 'minutes', l: 'Retorno em', t: 'select', r: true, d: '10', o: [['5', '5 minutos'], ['10', '10 minutos'], ['15', '15 minutos'], ['30', '30 minutos']] }], ok: 'Pedido com você. Quem pediu já vê o prazo.' },
    { a: 'contact', l: 'Já estou com a pessoa', tone: 'primary', when: (r) => r.mine && r.state === 'assumido', ask: 'Confirma que você já está atendendo esta pessoa?' },
    { a: 'finish', l: 'Encerrar', when: (r) => r.mine, f: [{ n: 'outcome', l: 'O que foi feito', t: 'area', r: true, max: 300, h: 'Quem pediu lê este texto. Entrada e retirada seguem nas telas de sempre, com conferência.' }] },
    { a: 'requeue', l: 'Devolver à fila', when: (r) => r.mine, f: [reason()] }, { a: 'cancel', l: 'Cancelar pedido', tone: 'danger', when: (r) => !r.closed_at && !r.mine, f: [reason()] }],
};
const SETUP: ActionSpec[] = [
  { a: 'settings_save', l: 'Editar orientação', when: (_, v) => v.can_manage, f: [{ n: 'place', l: 'Onde encontrar uma pessoa', max: 200, d: (v) => v.public.place, h: 'Aparece para moradores e no totem. Não escreva senha nem instrução interna.' }, { n: 'print_note', l: 'Texto extra do cartaz', t: 'area', max: 400, d: (v) => v.public.print_note }] },
  { a: 'phone_check', l: 'Confirmar telefone', when: (_, v) => v.can_manage && !!v.public.phone, help: 'Ligue agora para o telefone de contingência. Confirme só depois que uma pessoa atender.', f: [{ n: 'answered', l: 'Uma pessoa atendeu esta ligação', t: 'check' }] }];
/** Cartaz para imprimir e deixar no balcão, no elevador e ao lado do totem. */
function Poster({ info, name, onClose }: { info: Row; name: string; onClose: () => void }) {
  return <Modal title="Instrução impressa" onClose={onClose} wide footer={<Button onClick={() => window.print()}><Printer className="w-4 h-4" aria-hidden /> Imprimir</Button>}><div className="print-area space-y-5 bg-white text-[#18283A] p-6 rounded-xl"><p className="text-lg">{name}</p><h2 className="text-4xl font-bold">Precisa de ajuda?</h2><ol className="list-decimal pl-8 space-y-3 text-2xl"><li>Peça no balcão, no totem ou no aplicativo, em Preciso de ajuda.</li><li>Guarde o protocolo, que começa com AJ.</li><li>Veja até que horas alguém deve responder.</li><li>Se ninguém vier no prazo, {info.place ? <>procure: <strong>{info.place}</strong></> : 'procure a administração'}{info.phone && <> ou ligue para <strong>{info.phone}</strong></>}.</li></ol>{info.human_hours && <p className="text-xl">Atendimento humano: {info.human_hours}</p>}{info.accessible && <p className="text-xl">{info.accessible}</p>}{info.print_note && <p className="text-xl">{info.print_note}</p>}<p className="text-xl font-semibold">Não precisa de celular. A entrada só é aberta por uma pessoa, depois de conferir.</p></div></Modal>;
}
function StaffHelp({ ops, view, spec }: { ops: ReturnType<typeof useOps>; view: Row; spec: AreaSpec }) {
  const t = useTenant(), x = tools(t.tenant.timezone), dlg = useDialog(spec, ops), [poster, setPoster] = useState(false), m: Row[] = view.metrics || [];
  return <><section className="dk-panel p-4 space-y-3" aria-label="Escala e orientação"><p className="text-sm">{view.scheduled ? 'De plantão agora: ' : 'Fora do horário da escala. Os pedidos vão para: '}<strong>{view.on_duty.filter(Boolean).join(', ') || 'ninguém definido'}</strong></p>{view.gaps.length > 0 && <Alert tone="warning"><ul className="list-disc pl-5">{view.gaps.map((g: string) => <li key={g}>{g}</li>)}</ul></Alert>}<div className="flex flex-wrap gap-2"><Actions list={SETUP} view={view} open={dlg.open} /><Button variant="secondary" onClick={() => setPoster(true)}><Printer className="w-4 h-4" aria-hidden /> Imprimir instrução</Button></div></section>
    <List spec={QUEUE} view={view} x={x} open={dlg.open} area={spec.area} />
    {view.metrics && <Panel title="Últimos 30 dias"><div className="dk-pad text-sm">{!m.length ? 'Ainda não há pedidos para medir.' : <div className="overflow-x-auto"><table className="w-full text-left"><thead><tr>{['Canal e período', 'Pedidos', 'Desistências', 'Tempo até assumir'].map((h) => <th key={h} scope="col" className="py-2 pr-3 font-semibold">{h}</th>)}</tr></thead><tbody>{m.map((r) => <tr key={r.channel + r.period} className="border-t border-line"><th scope="row" className="py-2 pr-3 font-normal">{said(r.channel)}, {said(r.period).toLowerCase()}</th><td>{r.total}</td><td>{num(r.abandon_pct)}%</td><td>{r.median_minutes == null ? 'Ninguém assumiu' : `${num(r.median_minutes)} min`}</td></tr>)}</tbody></table></div>}</div></Panel>}
    {poster && <Poster info={view.public} name={t.branding?.display_name || t.tenant.name} onClose={() => setPoster(false)} />}{dlg.node}</>;
}
function HelpPage({ spec }: { spec: AreaSpec }) {
  const t = useTenant(), ops = useOps(spec.area, {}, 10000), v = useKept(ops);
  return <div className="dk-page"><Header spec={spec} ops={ops} />{!t.isStaff ? <ResidentHelp ops={ops} view={v} /> : <>{ops.error && (v ? <Stale error={ops.error} reload={() => void ops.reload()} /> : <Failed error={ops.error} reload={() => void ops.reload()} />)}{v ? <StaffHelp ops={ops} view={v} spec={spec} /> : !ops.error && <Spinner />}</>}</div>;
}
/** Totem pareado: mesma ajuda, sem conta e sem celular. O microfone nunca é pedido aqui. */
export function TotemAssist({ plan, call, units: list }: { plan: Row; call: (action: string, body?: Row) => Promise<any>; units: { id: string; name: string }[] }) {
  const [open, setOpen] = useState(false), [d, set] = useState<Row>({ need: 'outro' }), [r, setR] = useState<Row | null>(null), [info, setInfo] = useState<Row>(plan), [lost, setLost] = useState(false), ask = useRef(call); ask.current = call;
  const help = (b: Row) => ask.current('help', { kind: 'ajuda', ...b }), live = r && !r.closed_at;
  const send = useSend(async (x, request) => { const y = await help({ step: 'ask', request, ...x }); if (!y.enabled) throw new Error('Atendimento pelo totem indisponível agora.'); setR(y); if (y.public) setInfo(y.public); });
  useEffect(() => { if (open) void help({ step: 'plan' }).then((x) => x.public && setInfo(x.public)).catch(() => setLost(true)); }, [open]);
  useEffect(() => { if (!live) return; const i = setInterval(() => void help({ step: 'status', id: r!.id }).then((x) => { if (x.id) setR(x); setLost(false); }).catch(() => setLost(true)), 5000); return () => clearInterval(i); }, [r?.id, live]);
  const reset = () => { send.drop(); setR(null); setOpen(false); setLost(false); set({ need: 'outro' }); };
  return <section className="border-t border-line pt-4 space-y-4" aria-label="Atendimento">
    {!open ? <Big type="button" onClick={() => setOpen(true)}><HandHelping className="w-7 h-7" aria-hidden /> Preciso de ajuda</Big>
      : r ? <><Ticket r={r}><p>Anote o protocolo. Seu pedido continua valendo mesmo se você sair desta tela.</p></Ticket>{lost && <Alert tone="warning">O totem está sem conexão. O pedido já foi registrado e segue na fila.</Alert>}<HumanWay info={info} dial={false} big /><div className="flex flex-wrap gap-2">{live && <Button type="button" variant="secondary" onClick={() => void help({ step: 'cancel', id: r.id }).then(reset).catch(() => setLost(true))}>Não preciso mais</Button>}<Button type="button" variant="ghost" onClick={reset}>Voltar ao início</Button></div></>
      : <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void send.go({ person: d.person, need: d.need, unitId: d.unit || null }); }}><Pick value={d.need} set={(k) => set({ ...d, need: k })} /><Field label="Seu nome"><Input required minLength={2} maxLength={120} className="min-h-14 text-lg" value={d.person || ''} onChange={(e) => set({ ...d, person: e.target.value })} /></Field><Field label="Unidade (opcional)"><Select value={d.unit || ''} onChange={(e) => set({ ...d, unit: e.target.value })}><option value="">Não sei</option>{list.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select></Field>{send.error && <NotSent error={send.error} retry={() => void send.go()} />}{(send.error || lost) && <HumanWay info={info} dial={false} big />}<Big type="submit" loading={send.busy}>Chamar uma pessoa</Big><Button type="button" variant="ghost" onClick={reset}>Voltar</Button></form>}</section>;
}

export const ROTINA: AreaSpec[] = [
  { key: 'resumo-turno', area: 'shift_digest', module: 'shift_digest', group: G, title: 'Resumo do turno', who: staff, page: DigestPage, info: 'O que mudou desde o último aceite, o que continua aberto e o que está sem responsável.',
    help: { how: ['Assuma o turno na Central da portaria.', 'Comece pelo que está sem responsável e defina quem cuida.', 'Toque em Ver registro para conferir a origem.', 'Confirme o aceite. O que chegar durante a leitura fica no próximo resumo.'], example: 'Rita assume às 14h: um visitante sem saída está sem responsável, uma ocorrência mudou para em atendimento e outra foi encerrada.', train: ['Definir responsável para uma pendência.', 'Confirmar o aceite e conferir o próximo resumo.'] } },
  { key: 'meu-dia', area: 'my_day', module: 'my_day', group: G, title: 'Meu dia', who: ['morador'], page: DayPage, info: 'Decisões com prazo, volumes liberados e atividades de hoje, com um toque para abrir.',
    help: { how: ['Comece pelo que precisa da sua resposta.', 'Toque na linha para abrir a tela certa.', 'O que você resolver em outro aparelho sai desta lista.'], example: 'Uma visita espera sua autorização até 15h10, há dois volumes liberados e o salão está reservado para as 18h.', train: ['Abrir uma tarefa e voltar para a lista.', 'Trocar de unidade e conferir a lista.'] } },
  { key: 'previsao-lotacao', area: 'capacity_forecast', module: 'capacity_forecast', group: G, title: 'Previsão de lotação', who: ['admin'], page: ForecastPage, info: 'Pico provável de cada guarita nos próximos dias, com faixa de erro e sugestão de reforço.',
    help: { how: ['Cadastre as estantes e quantos volumes cabem em cada uma.', 'Veja o dia com maior risco e a faixa entre mínimo e máximo.', 'Se fizer sentido, crie a tarefa no plantão.'], example: 'Sexta às 11h: provável 17 volumes, de 14 a 20, em 14 lugares. Reforce às 10h e separe a estante de contingência.', train: ['Ler a faixa de um dia.', 'Comparar o acerto da previsão com a média histórica.'] } },
  { key: 'ajuda-humana', area: 'assisted_help', module: 'assisted_help', group: G, title: 'Ajuda com retorno', who: ['admin', 'porteiro', 'morador'], page: HelpPage, info: 'Peça ajuda com protocolo e prazo. Se ninguém assumir, a tela mostra com quem falar.',
    help: { how: ['Toque em Preciso de ajuda e escolha o assunto.', 'Guarde o protocolo e veja o prazo.', 'Sem resposta, o pedido passa para a próxima pessoa da escala e continua aberto.'], example: 'Dona Lúcia, sem celular, pede ajuda no balcão. O protocolo AJ12345 vai para o plantão, que assume com retorno em 10 minutos.', train: ['Registrar um pedido no balcão.', 'Assumir, avisar que está com a pessoa e encerrar.', 'Imprimir a instrução do balcão.'] } },
];
