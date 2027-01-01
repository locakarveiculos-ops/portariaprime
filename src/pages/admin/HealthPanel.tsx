import React, { useEffect, useRef, useState } from 'react';
import { friendly, newKey, rpc } from '../../lib/api';
import { dateTime, download, toCsv } from '../../lib/format';
import { clock, LiveState, useLive } from '../../lib/live-query';
import { EVENT_LABEL, money } from '../../lib/meta-costs';
import { Alert, Badge, Button, Card, Field, Input, Modal, Select, Spinner } from '../../components/ui';
import type { Row } from './platform-model';

type Tone = 'neutral' | 'success' | 'warning' | 'danger';
type View = 'saude' | 'avisos' | 'leitura' | 'arquivos';
const int = (n: number | null | undefined) => (n == null ? '—' : Number(n).toLocaleString('pt-BR'));
const size = (b: number | null | undefined) => (b == null ? '—' : b >= 1073741824 ? `${(b / 1073741824).toLocaleString('pt-BR', { maximumFractionDigits: 2 })} GB` : b >= 1048576 ? `${(b / 1048576).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} MB` : `${Math.ceil(b / 1024).toLocaleString('pt-BR')} KB`);
const ms = (v: number | null | undefined) => (v == null ? '—' : v >= 1000 ? `${(v / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} s` : `${int(v)} ms`);
const Stat = ({ label, value, note }: { label: string; value: string; note?: string }) => <div className="rounded-xl border border-line p-3 min-w-0"><p className="text-sm text-muted">{label}</p><p className="text-xl font-semibold tabular-nums break-words">{value}</p>{note && <p className="text-xs text-muted">{note}</p>}</div>;
/** Resposta vazia é falha de consulta, não tela em branco. */
const ask = async <T,>(fn: string, args?: Record<string, unknown>) => { const d = await rpc<T | null>(fn, args); if (!d) throw new Error('O servidor respondeu sem dados.'); return d; };
const since = (days: number) => new Date(Date.now() - days * 864e5).toISOString();

/** Falha de consulta nunca vira zero: o dado antigo fica com a hora dele e o erro aparece. */
function Live<T>({ q, children }: { q: LiveState<T> & { refresh: () => Promise<void> }; children: (d: T) => React.ReactNode }) {
  return <>
    {q.error && <Alert tone={q.data ? 'warning' : 'danger'}><div className="flex flex-wrap items-center justify-between gap-2"><span>{q.data ? `Não foi possível atualizar. Os dados abaixo são das ${clock(q.at)}.` : q.error}</span><Button type="button" variant="secondary" loading={q.busy} onClick={() => void q.refresh()}>Tentar novamente</Button></div></Alert>}
    {q.data ? children(q.data) : !q.error && <Spinner />}
  </>;
}

interface Item { key: string; label: string; source: string; at: string | null; state: 'normal' | 'degradado' | 'indisponivel' | 'sem_dados'; oldest: string | null; errors: number | null; ms: number | null; metrics: Record<string, number | null>; cause: string | null; next: string | null; view: View | null }
interface Health { as_of: string; items: Item[]; hours: { hour: string; name: string; runs: number; errors: number; degraded: number; ms: number | null }[] }
const STATE: Record<Item['state'], [string, Tone]> = { normal: ['Normal', 'success'], degradado: ['Atenção', 'warning'], indisponivel: ['Indisponível', 'danger'], sem_dados: ['Sem dados', 'neutral'] };
const METRIC: Record<string, string> = { execucoes_24h: 'execuções em 24 h', degradadas_24h: 'com pendência em 24 h', maior_ms_24h: 'ms na mais demorada', conexoes: 'conexões', limite: 'de limite', ativas: 'em uso', tamanho_mb: 'MB no banco', vencidos: 'na hora de sair', reservados: 'em processamento', nova_tentativa: 'aguardando nova tentativa', confirmacao_pendente: 'sem confirmação', envios_24h: 'envios em 24 h', aceitos_24h: 'aceitos', na_fila: 'na fila', fotos_a_guardar: 'fotos a guardar', fotos_em_revisao: 'fotos em revisão', chamadas_24h: 'chamadas em 24 h', externas_24h: 'pelo leitor externo', pendentes: 'pendentes', arquivos: 'arquivos', mb: 'MB', pareados: 'pareados', em_contato: 'em contato' };
const WEIGHT = { indisponivel: 0, degradado: 1, sem_dados: 2, normal: 3 };

function Situation({ views, onOpen }: { views: View[]; onOpen: (v: View) => void }) {
  const q = useLive<Health>('saude', { load: () => ask<Health>('platform_health'), every: 30_000 });
  return <Live q={q}>{(d) => {
    const items = [...d.items].sort((a, b) => WEIGHT[a.state] - WEIGHT[b.state]), n = (s: Item['state']) => items.filter((i) => i.state === s).length, hours = Object.values(d.hours.filter((h) => h.name === 'tick').reduce<Record<string, Health['hours'][number]>>((a, h) => ({ ...a, [h.hour]: h }), {})).slice(-12);
    return <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-sm" role="status">{n('indisponivel') + n('degradado') ? `${n('indisponivel') + n('degradado')} ${n('indisponivel') + n('degradado') === 1 ? 'item pede' : 'itens pedem'} atenção.` : 'Nenhum problema medido.'}{n('sem_dados') ? ` ${n('sem_dados')} sem dados suficientes.` : ''} Conferido às {clock(Date.parse(d.as_of))}.</p><Button type="button" variant="secondary" loading={q.busy} onClick={() => void q.refresh()}>Atualizar</Button></div>
      <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3" aria-label="Itens acompanhados">{items.map((i) => <li key={i.key} data-health={i.key} data-state={i.state} className="rounded-2xl border border-line bg-surface p-4 space-y-2 min-w-0">
        <div className="flex items-start justify-between gap-2"><h3 className="font-semibold">{i.label}</h3><Badge tone={STATE[i.state][1]}>{STATE[i.state][0]}</Badge></div>
        <p className="text-xs text-muted">{i.source} · {i.at ? `última medição ${dateTime(i.at)}` : 'sem medição'}</p>
        {Object.entries(i.metrics).some(([, v]) => v != null) && <p className="text-sm tabular-nums">{Object.entries(i.metrics).filter(([, v]) => v != null).map(([k, v]) => `${int(v)} ${METRIC[k] || k}`).join(' · ')}</p>}
        {(i.oldest || i.errors != null || i.ms != null) && <p className="text-sm">{[i.oldest && `Mais antigo desde ${dateTime(i.oldest)}`, i.errors != null && `${int(i.errors)} ${i.key === 'arquivos' ? 'para conferir' : i.errors === 1 ? 'erro' : 'erros'}`, i.ms != null && `média ${ms(i.ms)}`].filter(Boolean).join(' · ')}</p>}
        {i.cause && <p className="text-sm"><strong className="font-semibold">Causa provável:</strong> {i.cause}</p>}{i.next && <p className="text-sm"><strong className="font-semibold">O que fazer:</strong> {i.next}</p>}
        {i.view && views.includes(i.view) && i.state !== 'normal' && <Button type="button" variant="ghost" onClick={() => onOpen(i.view!)}>Abrir {TABS.find(([v]) => v === i.view)![1].toLowerCase()}</Button>}
      </li>)}</ul>
      <Card className="space-y-2"><h3 className="font-semibold">Rotina completa nas últimas horas</h3>{hours.length ? <div className="overflow-x-auto"><table className="w-full text-sm"><caption className="sr-only">Execuções por hora</caption><thead><tr className="text-left text-muted"><th className="py-2 pr-3">Hora</th><th className="pr-3 text-right">Execuções</th><th className="pr-3 text-right">Erros</th><th className="text-right">Média</th></tr></thead><tbody>{hours.map((h) => <tr key={h.hour} className="border-t border-line"><td className="py-2 pr-3">{dateTime(h.hour)}</td><td className="pr-3 text-right tabular-nums">{int(h.runs)}</td><td className="pr-3 text-right tabular-nums">{int(h.errors)}</td><td className="text-right tabular-nums">{ms(h.ms)}</td></tr>)}</tbody></table></div> : <p className="text-sm text-muted">O histórico por hora começa com a próxima execução da rotina.</p>}</Card>
    </div>;
  }}</Live>;
}

interface Notice { id: string; event: string; channel: string; state: string; attempts: number; tries: number; created_at: string; updated_at: string; next_attempt_at: string | null; reason: string | null; can_settle: boolean; can_retry: boolean }
interface Notices { as_of: string; total: number; events: number; tries: number; states: Record<string, number>; channels: Record<string, { total: number; errors: number }>; oldest_pending: string | null; rows: Notice[] }
const NOTICE: Record<string, [string, Tone, string]> = {
  pendente: ['Pendente', 'neutral', 'Aguardando a vez.'], reservado: ['Em preparo', 'neutral', 'Reservado por um processador, ainda sem envio.'], enviado: ['Enviado, aguardando resposta', 'neutral', 'Saiu e ainda não teve resposta do provedor.'],
  aceito: ['Aceito pelo provedor', 'success', 'O provedor aceitou. Não prova que chegou ao aparelho.'], entregue: ['Entregue', 'success', 'O provedor informou a entrega.'], confirmacao_pendente: ['Confirmação pendente', 'warning', 'Pode ter sido enviado. Não é repetido sozinho, para não duplicar.'],
  falha_temporaria: ['Nova tentativa marcada', 'warning', 'Falhou antes de sair; o sistema tenta de novo.'], falha_final: ['Falha final', 'danger', 'As tentativas terminaram.'], sem_autorizacao: ['Sem autorização', 'neutral', 'A pessoa não autorizou este canal.'], bloqueado_regra: ['Não enviado por regra', 'neutral', 'Turno, prazo, limite ou canal desligado.'],
};
const CHANNEL: Record<string, string> = { email: 'E-mail', whatsapp: 'WhatsApp', push: 'Notificação do aplicativo' };
const eventName = (e: string) => EVENT_LABEL[e] || e.replace(/_/g, ' ');

function Notices({ canRetry, onRetry, version }: { canRetry: boolean; onRetry: (row: Row) => void; version: number }) {
  const [days, setDays] = useState('1'), [channel, setChannel] = useState(''), [state, setState] = useState(''), [page, setPage] = useState(0), [settle, setSettle] = useState<Notice | null>(null), [done, setDone] = useState('');
  const q = useLive<Notices>(`avisos:${days}:${channel}:${state}:${page}:${version}`, { load: () => ask<Notices>('platform_notification_monitor', { p_from: since(Number(days)), p_channel: channel || null, p_state: state || null, p_page: page }), every: 30_000 });
  const pick = (f: () => void) => { setPage(0); f(); };
  return <div className="space-y-3">
    <Card><div className="grid sm:grid-cols-3 gap-3"><Field label="Período"><Select value={days} onChange={(e) => pick(() => setDays(e.target.value))}><option value="1">Últimas 24 horas</option><option value="7">Últimos 7 dias</option><option value="30">Últimos 30 dias</option></Select></Field><Field label="Canal"><Select value={channel} onChange={(e) => pick(() => setChannel(e.target.value))}><option value="">Todos</option>{Object.entries(CHANNEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field><Field label="Situação"><Select value={state} onChange={(e) => pick(() => setState(e.target.value))}><option value="">Todas</option>{Object.entries(NOTICE).map(([k, [v]]) => <option key={k} value={k}>{v}</option>)}</Select></Field></div></Card>
    {done && <Alert tone="success">{done}</Alert>}
    <Live q={q}>{(d) => <>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3"><Stat label="Avisos no período" value={int(d.events)} note="Um por pessoa, encomenda e canal" /><Stat label="Tentativas de envio" value={int(d.tries)} note="Um aviso pode ter mais de uma" /><Stat label="Confirmação pendente" value={int(d.states.confirmacao_pendente ?? 0)} /><Stat label="Mais antigo na fila" value={d.oldest_pending ? dateTime(d.oldest_pending) : 'Fila em dia'} /></div>
      <ul className="flex flex-wrap gap-2 text-sm" aria-label="Avisos por situação">{Object.entries(NOTICE).filter(([k]) => d.states[k]).map(([k, [v, tone]]) => <li key={k}><Badge tone={tone}>{v}: {int(d.states[k])}</Badge></li>)}</ul>
      <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-sm text-muted">{int(d.total)} {d.total === 1 ? 'aviso' : 'avisos'} neste filtro · atualizado às {clock(Date.parse(d.as_of))}. Sem nome, telefone, e-mail ou texto.</p><Button type="button" variant="secondary" disabled={!d.rows.length} onClick={() => download('avisos-situacao.csv', toCsv(d.rows.map((r) => ({ ...r, state: NOTICE[r.state]?.[0] || r.state, channel: CHANNEL[r.channel] || r.channel, event: eventName(r.event) })), [['id', 'Aviso'], ['event', 'Tipo'], ['channel', 'Canal'], ['state', 'Situação'], ['tries', 'Tentativas'], ['created_at', 'Criação'], ['updated_at', 'Última mudança'], ['reason', 'Motivo técnico']]))}>Exportar esta página</Button></div>
      {d.rows.length ? <ul className="space-y-2" aria-label="Avisos">{d.rows.map((r) => <li key={r.id} data-notice={r.id} className="rounded-xl border border-line bg-surface p-3 space-y-1 text-sm min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-2"><strong className="font-semibold">{eventName(r.event)} · {CHANNEL[r.channel] || r.channel}</strong><Badge tone={NOTICE[r.state]?.[1]}>{NOTICE[r.state]?.[0] || r.state}</Badge></div>
        <p>{NOTICE[r.state]?.[2]}</p><p className="text-muted">Criado em {dateTime(r.created_at)} · {int(r.tries)} {r.tries === 1 ? 'tentativa' : 'tentativas'}{r.next_attempt_at ? ` · próxima em ${dateTime(r.next_attempt_at)}` : ` · última mudança ${dateTime(r.updated_at)}`}</p>{r.reason && <p className="text-muted break-words">Motivo técnico: {r.reason}</p>}
        {canRetry && (r.can_settle || r.can_retry) && <div className="flex flex-wrap gap-2 pt-1">{r.can_settle && <Button type="button" variant="secondary" onClick={() => { setDone(''); setSettle(r); }}>Registrar conferência</Button>}{r.can_retry && <Button type="button" variant="secondary" onClick={() => onRetry({ id: r.id, event: eventName(r.event), status: 'failed', retryable: true })}>Repetir aviso</Button>}</div>}
      </li>)}</ul> : <Card>Nenhum aviso neste filtro.</Card>}
      {d.total > 25 && <Pager page={page} total={d.total} onPage={setPage} />}
    </>}</Live>
    {settle && <Settle notice={settle} onClose={() => setSettle(null)} onDone={(m) => { setSettle(null); setDone(m); void q.refresh(); }} />}
  </div>;
}
const Pager = ({ page, total, onPage }: { page: number; total: number; onPage: (p: number) => void }) => <div className="flex items-center justify-between gap-2"><Button type="button" variant="secondary" disabled={!page} onClick={() => onPage(page - 1)}>Anterior</Button><span className="text-sm">Página {page + 1} de {Math.ceil(total / 25)}</span><Button type="button" variant="secondary" disabled={(page + 1) * 25 >= total} onClick={() => onPage(page + 1)}>Próxima</Button></div>;

/** Conferência humana de um envio sem resposta. Só registra o que a pessoa viu no provedor; não envia nada. */
function Settle({ notice, onClose, onDone }: { notice: Notice; onClose: () => void; onDone: (m: string) => void }) {
  const [outcome, setOutcome] = useState(''), [reason, setReason] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState(''), request = useRef({ id: '', print: '' });
  const save = async (e: React.FormEvent) => { e.preventDefault(); if (busy || !outcome || reason.trim().length < 10) return; setBusy(true); setError(''); const print = `${outcome}:${reason.trim()}`; if (request.current.print !== print) request.current = { id: newKey(), print };
    try { await rpc('platform_notification_settle', { p_job: notice.id, p_outcome: outcome, p_reason: reason.trim(), p_request: request.current.id }); onDone(outcome === 'aceito' ? 'Registrado como aceito pelo provedor. Nada foi reenviado.' : 'Registrado como não enviado. Nada foi reenviado; repetir continua sendo uma escolha separada.'); } catch (x) { setError(friendly(x)); } finally { setBusy(false); } };
  return <Modal title="Registrar conferência do aviso" onClose={() => { if (!busy) onClose(); }}><form onSubmit={save} className="space-y-4">
    <p className="text-sm">{eventName(notice.event)} · {CHANNEL[notice.channel]} · criado em {dateTime(notice.created_at)}. Procure este envio no painel do provedor antes de responder.</p>
    <fieldset className="space-y-1"><legend className="text-sm font-medium">O que o provedor mostra?</legend>{[['aceito', 'O provedor recebeu o envio'], ['nao_enviado', 'O provedor não recebeu o envio']].map(([v, t]) => <label key={v} className="flex items-center gap-2 min-h-11 cursor-pointer"><input type="radio" name="resultado" className="w-5 h-5" checked={outcome === v} disabled={busy} onChange={() => setOutcome(v)} />{t}</label>)}</fieldset>
    <Field label="Como você conferiu (fica na auditoria)" hint="Mínimo de 10 caracteres. Não inclua nome, telefone ou e-mail."><Input value={reason} minLength={10} maxLength={1000} required disabled={busy} onChange={(e) => setReason(e.target.value)} /></Field>
    {error && <Alert tone="danger">{error} Tentar de novo usa o mesmo identificador.</Alert>}
    <div className="flex flex-wrap gap-2"><Button type="submit" loading={busy} disabled={!outcome || reason.trim().length < 10}>Registrar</Button><Button type="button" variant="ghost" disabled={busy} onClick={onClose}>Cancelar</Button></div>
  </form></Modal>;
}

type Engine = 'local' | 'gemini';
interface Reading {
  from: string; to: string; as_of: string; since: string | null; photos: number; labels: number; repeated: number; calls: number; local: { photos: number; calls: number }; external: { photos: number; calls: number };
  fallback: { photos: number; reasons: Record<string, number> }; failed_both: number; status: Partial<Record<Engine, Record<string, number>>>; latency: Partial<Record<Engine, { n: number; p50: number; p95: number }>>;
  tokens: { in: number | null; out: number | null; think: number | null; cache: number | null; calls_measured: number; calls: number }; batch: { items: number; review: number };
  cost: { measured: Record<string, number>; calls_priced: number; calls_external: number; models_without_price: string[] }; models: { engine: Engine; model: string | null; calls: number; errors: number }[];
  prices: { id: string; model: string; currency: string; unit: string; in: number; out: number; from: string; until: string | null; source: string }[];
}
const ENGINE: Record<Engine, string> = { local: 'Leitor próprio (Paddle)', gemini: 'Leitor externo (Gemini)' };
const CALL: Record<string, string> = { ok: 'respondeu', erro: 'com erro', tempo: 'passou do tempo', invalida: 'resposta inválida' };
/** Por que a foto passou também pelo leitor externo. */
const WHY: Record<string, string> = { local_failure: 'O leitor próprio falhou ou passou do tempo', visual_doubt: 'Dúvida visual na etiqueta', segundo_modelo: 'Segundo modelo do leitor externo', releitura: 'Nova leitura pedida pelo porteiro' };
const photos = (n: number) => `${int(n)} ${n === 1 ? 'foto' : 'fotos'}`;
const share = (n: number, t: number) => (t ? `${Math.round((n / t) * 100)}%` : '—');

function Reading({ canManage }: { canManage: boolean }) {
  const [days, setDays] = useState('7'), q = useLive<Reading>(`leitura:${days}`, { load: () => ask<Reading>('platform_ai_monitor', { p_from: since(Number(days)) }), every: 60_000 });
  return <div className="space-y-3">
    <Card className="flex flex-wrap items-end justify-between gap-3"><Field label="Período"><Select value={days} onChange={(e) => setDays(e.target.value)}><option value="1">Últimas 24 horas</option><option value="7">Últimos 7 dias</option><option value="30">Últimos 30 dias</option><option value="90">Últimos 90 dias</option></Select></Field><p className="text-sm text-muted max-w-xl">Só medição: a escolha do leitor, a tentativa reserva e a revisão do porteiro não mudam aqui.</p></Card>
    <Live q={q}>{(d) => { const external = Object.keys(d.cost.measured), partial = d.cost.calls_priced < d.cost.calls_external; return <>
      {(!d.since || Date.parse(d.since) > Date.parse(d.from) + 36e5) && <Alert>{d.since ? `A medição começou em ${dateTime(d.since)}. Antes disso não há dados; nada foi estimado.` : 'Nenhuma leitura medida ainda. Os números aparecem com as próximas leituras.'}</Alert>}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3"><Stat label="Etiquetas diferentes" value={int(d.labels)} /><Stat label="Fotos lidas" value={int(d.photos)} note={`${int(d.repeated)} ${d.repeated === 1 ? 'repetição' : 'repetições'} da mesma foto`} /><Stat label="Chamadas aos leitores" value={int(d.calls)} note="Uma foto pode usar os dois leitores" /><Stat label="Sem leitura em nenhum" value={int(d.failed_both)} /></div>
      <div className="grid md:grid-cols-2 gap-3">{(['local', 'gemini'] as Engine[]).map((e) => { const use = e === 'local' ? d.local : d.external, st = d.status[e] || {}, l = d.latency[e]; return <Card key={e} className="space-y-1" data-engine={e}><h3 className="font-semibold">{ENGINE[e]}</h3>{use.calls ? <><p className="text-sm">{photos(use.photos)} ({share(use.photos, d.photos)}) em {int(use.calls)} chamadas</p><p className="text-sm">{Object.entries(st).map(([k, n]) => `${int(n)} ${CALL[k] || k}`).join(' · ')}</p><p className="text-sm">{l ? `Metade em até ${ms(l.p50)}; 95% em até ${ms(l.p95)}` : 'Tempo não medido'}</p></> : <p className="text-sm text-muted">Não foi usado neste período.</p>}</Card>; })}</div>
      <Card className="space-y-2"><h3 className="font-semibold">Uso do leitor reserva</h3>{d.fallback.photos ? <><p className="text-sm">{photos(d.fallback.photos)} ({share(d.fallback.photos, d.local.photos)} das lidas pelo leitor próprio) {d.fallback.photos === 1 ? 'passou' : 'passaram'} também pelo externo.</p><ul className="text-sm list-disc pl-5">{Object.entries(d.fallback.reasons).sort((a, b) => b[1] - a[1]).map(([k, n]) => <li key={k}>{WHY[k] || k.replace(/_/g, ' ')}: {int(n)}</li>)}</ul></> : <p className="text-sm text-muted">Nenhuma foto precisou do leitor reserva neste período.</p>}<p className="text-sm">{d.batch.items ? `Nos lotes, ${int(d.batch.review)} de ${int(d.batch.items)} etiquetas (${share(d.batch.review, d.batch.items)}) pediram revisão.` : 'Nenhum lote neste período.'} Na leitura individual, o porteiro sempre confere.</p></Card>
      <Card className="space-y-3"><h3 className="font-semibold">Consumo e valor calculado</h3>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3"><Stat label="Tokens de entrada" value={int(d.tokens.in)} /><Stat label="Tokens de saída" value={int(d.tokens.out)} /><Stat label="Tokens de raciocínio" value={int(d.tokens.think)} /><Stat label={partial ? 'Valor parcial' : 'Valor calculado'} value={external.length ? external.map((c) => money(d.cost.measured[c], c, 4)).join(' + ') : 'Sem preço cadastrado'} note={d.cost.calls_external ? `${int(d.cost.calls_priced)} de ${int(d.cost.calls_external)} chamadas com preço` : 'Nenhuma chamada externa'} /></div>
        {d.cost.models_without_price.length > 0 && <p className="text-sm">Sem preço vigente para: {d.cost.models_without_price.join(', ')}. O valor dessas chamadas fica em aberto, não é zero.</p>}
        <p className="text-sm text-muted">O leitor próprio roda em servidor já contratado: o custo por leitura não é medido. O valor é um cálculo com o preço cadastrado; a fatura do provedor é a referência. Inclui a leitura de documento quando usada.</p>
        {d.prices.length > 0 && <details className="text-sm"><summary className="min-h-11 content-center cursor-pointer font-medium">Preços usados no cálculo</summary><ul className="divide-y divide-line">{d.prices.map((p) => <li key={p.id} className="py-2 break-words">{p.model}: entrada {money(Number(p.in), p.currency, 4)}, saída {money(Number(p.out), p.currency, 4)} {p.unit} · de {dateTime(p.from)}{p.until ? ` até ${dateTime(p.until)}` : ''} · fonte: {p.source}</li>)}</ul></details>}
        {canManage && <PriceForm models={d.models.filter((m) => m.engine === 'gemini' && m.model).map((m) => m.model!)} onDone={() => void q.refresh()} />}
      </Card>
      <p className="text-sm text-muted">Atualizado às {clock(Date.parse(d.as_of))}. Nenhuma foto, texto lido ou dado de morador é guardado nesta medição.</p>
    </>; }}</Live>
  </div>;
}
function PriceForm({ models, onDone }: { models: string[]; onDone: () => void }) {
  const empty = { model: models[0] || '', currency: 'USD', in: '', out: '', from: '', source: '', reason: '' }, [v, setV] = useState(empty), [busy, setBusy] = useState(false), [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const f = (k: keyof typeof empty) => ({ value: v[k], disabled: busy, onChange: (e: React.ChangeEvent<HTMLInputElement>) => setV({ ...v, [k]: e.target.value }) }), num = (s: string) => Number(s.replace(',', '.'));
  const save = async (e: React.FormEvent) => { e.preventDefault(); if (busy) return; if (!(num(v.in) >= 0) || !(num(v.out) >= 0) || !v.in || !v.out) return setMsg({ tone: 'danger', text: 'Informe os dois preços em números.' }); setBusy(true); setMsg(null);
    try { await rpc('platform_ai_price_set', { p_model: v.model, p_currency: v.currency, p_in: num(v.in), p_out: num(v.out), p_from: v.from, p_source: v.source, p_reason: v.reason }); setMsg({ tone: 'success', text: 'Preço registrado. Vale só para o cálculo mostrado aqui.' }); setV(empty); onDone(); } catch (x) { setMsg({ tone: 'danger', text: friendly(x) }); } finally { setBusy(false); } };
  return <details className="text-sm"><summary className="min-h-11 content-center cursor-pointer font-medium">Registrar preço publicado pelo provedor</summary><form onSubmit={save} className="grid sm:grid-cols-2 gap-3 pt-2" aria-label="Registrar preço">
    <Field label="Modelo"><Input required minLength={2} maxLength={80} {...f('model')} /></Field><Field label="Moeda (sigla)"><Input required pattern="[A-Za-z]{3}" maxLength={3} {...f('currency')} /></Field><Field label="Entrada, por 1 milhão de tokens"><Input required inputMode="decimal" {...f('in')} /></Field><Field label="Saída, por 1 milhão de tokens"><Input required inputMode="decimal" {...f('out')} /></Field><Field label="Vale a partir de"><Input required type="date" {...f('from')} /></Field><Field label="Fonte (página oficial e data)"><Input required minLength={5} maxLength={300} {...f('source')} /></Field><div className="sm:col-span-2"><Field label="Justificativa (fica na auditoria)"><Input required minLength={10} maxLength={500} {...f('reason')} /></Field></div>
    {msg && <div className="sm:col-span-2"><Alert tone={msg.tone}>{msg.text}</Alert></div>}<div><Button type="submit" loading={busy}>Registrar preço</Button></div></form></details>;
}

interface Inventory { running: { id: string; started_at: string; scanned: number } | null; trend: { at: string; files: number; bytes: number }[]; last: { id: string; finished_at: string; as_of: string; scanned: number; totals: { bucket: string; kind: string; files: number; bytes: number }[]; findings: Record<string, { n: number; bytes: number | null }>; rows: { kind: string; bucket: string; file_kind: string; ref: string; bytes: number | null; at: string | null }[] } | null }
const FINDING: Record<string, [string, string]> = {
  sem_vinculo: ['Sem vínculo conhecido', 'Nenhum cadastro aponta para o arquivo. Pode ser sobra de envio interrompido.'], temporario_parado: ['Temporário parado', 'Foto de lote que já devia ter ido para o lugar definitivo.'], repetido_sem_vinculo: ['Cópia sem uso', 'Mesmo conteúdo de outro arquivo, sem cadastro apontando para ela.'],
  repetido_em_uso: ['Cópia em uso', 'Mesmo conteúdo de outro arquivo, mas com cadastro próprio. É normal; não é sobra.'], vinculo_sem_arquivo: ['Cadastro sem arquivo', 'O cadastro existe e o arquivo não foi encontrado. Últimos 60 dias.'], foto_em_revisao: ['Foto em revisão', 'A cópia parou por conflito e ficou como estava.'],
};
function Files({ canManage }: { canManage: boolean }) {
  const [kind, setKind] = useState(''), [page, setPage] = useState(0), [run, setRun] = useState(false), [error, setError] = useState(''), stop = useRef(false);
  const q = useLive<Inventory>(`arquivos:${kind}:${page}`, { load: () => ask<Inventory>('platform_storage_inventory', { p_kind: kind || null, p_page: page }) });
  useEffect(() => { stop.current = false; return () => { stop.current = true; }; }, []);
  // Uma parte por vez, com folga entre elas. Sair da tela pausa; o servidor guarda o ponto.
  const scan = async () => { if (run) return; setRun(true); setError(''); stop.current = false; try { for (let i = 0; i < 2000 && !stop.current; i++) { const d = await ask<Inventory>('platform_storage_scan', { p_action: 'passo', p_limit: 500 }); if (stop.current) return; if (!kind && !page) q.accept(d); if (!d.running) break; await new Promise((r) => setTimeout(r, 150)); } if (kind || page) await q.refresh(); } catch (x) { setError(friendly(x)); await q.refresh(); } finally { setRun(false); } };
  const close = async () => { setError(''); try { await rpc('platform_storage_scan', { p_action: 'encerrar' }); await q.refresh(); } catch (x) { setError(friendly(x)); } };
  return <div className="space-y-3">
    <Alert>Esta análise só lê. Nenhum arquivo é apagado, movido ou reprocessado por aqui.</Alert>{error && <Alert tone="danger">{error} O ponto da análise ficou guardado.</Alert>}
    <Live q={q}>{(d) => <>
      <Card className="flex flex-wrap items-center justify-between gap-3"><p className="text-sm" role="status">{d.running ? `Análise em andamento: ${int(d.running.scanned)} arquivos conferidos desde ${dateTime(d.running.started_at)}.${run ? ' Pode sair; o ponto fica guardado.' : ' Está parada e pode continuar de onde ficou.'}` : d.last ? `Última análise em ${dateTime(d.last.finished_at)}: ${int(d.last.scanned)} arquivos.` : 'Nenhuma análise foi feita ainda.'}</p>
        {canManage ? <div className="flex flex-wrap gap-2">{run ? <Button type="button" variant="secondary" onClick={() => { stop.current = true; }}>Pausar</Button> : <Button type="button" onClick={() => void scan()}>{d.running ? 'Continuar análise' : 'Analisar agora'}</Button>}{d.running && !run && <Button type="button" variant="ghost" onClick={() => void close()}>Encerrar sem concluir</Button>}</div> : <p className="text-sm text-muted">Seu acesso só consulta.</p>}</Card>
      {d.last && <>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3"><Stat label="Espaço usado" value={size(d.last.totals.reduce((a, t) => a + Number(t.bytes), 0))} /><Stat label="Arquivos" value={int(d.last.totals.reduce((a, t) => a + t.files, 0))} /><Stat label="Sem vínculo conhecido" value={int(d.last.findings.sem_vinculo?.n ?? 0)} note={size(d.last.findings.sem_vinculo?.bytes ?? 0)} /><Stat label="Cadastro sem arquivo" value={int(d.last.findings.vinculo_sem_arquivo?.n ?? 0)} /></div>
        <Card><div className="overflow-x-auto"><table className="w-full text-sm"><caption className="pb-1 text-left font-semibold">Por tipo de arquivo</caption><thead><tr className="text-left text-muted"><th className="py-2 pr-3">Tipo</th><th className="pr-3 text-right">Arquivos</th><th className="text-right">Espaço</th></tr></thead><tbody>{d.last.totals.map((t) => <tr key={`${t.bucket}:${t.kind}`} className="border-t border-line"><td className="py-2 pr-3">{t.kind[0].toUpperCase() + t.kind.slice(1)}</td><td className="pr-3 text-right tabular-nums">{int(t.files)}</td><td className="text-right tabular-nums">{size(Number(t.bytes))}</td></tr>)}</tbody></table></div></Card>
        {d.trend.length > 1 && <Card><h3 className="font-semibold">Evolução nas últimas análises</h3><ul className="text-sm divide-y divide-line">{d.trend.map((t) => <li key={t.at} className="py-2 flex flex-wrap justify-between gap-2"><span>{dateTime(t.at)}</span><span className="tabular-nums">{int(t.files)} arquivos · {size(Number(t.bytes))}</span></li>)}</ul></Card>}
        <Card className="space-y-3"><Field label="O que conferir"><Select value={kind} onChange={(e) => { setPage(0); setKind(e.target.value); }}><option value="">Todos os achados</option>{Object.entries(FINDING).map(([k, [v]]) => <option key={k} value={k}>{v} ({int(d.last!.findings[k]?.n ?? 0)})</option>)}</Select></Field>{kind && <p className="text-sm">{FINDING[kind][1]}</p>}
          {d.last.rows.length ? <ul className="divide-y divide-line text-sm" aria-label="Achados">{d.last.rows.map((r, i) => <li key={i} className="py-2 flex flex-wrap justify-between gap-2"><span><strong className="font-semibold">{FINDING[r.kind][0]}</strong> · {r.file_kind}<span className="block text-muted font-mono text-xs">ref. {r.ref}</span></span><span className="tabular-nums">{r.bytes == null ? '' : `${size(r.bytes)} · `}{r.at ? dateTime(r.at) : ''}</span></li>)}</ul> : <p className="text-sm">Nada para conferir neste item.</p>}
          {(kind ? d.last.findings[kind]?.n ?? 0 : Object.values(d.last.findings).reduce((a, f) => a + f.n, 0)) > 25 && <Pager page={page} total={kind ? d.last.findings[kind].n : Object.values(d.last.findings).reduce((a, f) => a + f.n, 0)} onPage={setPage} />}
          <p className="text-sm text-muted">Arquivos com menos de 48 horas ficam de fora. A referência é uma impressão do caminho: não abre nem identifica o arquivo.</p></Card>
      </>}
    </>}</Live>
  </div>;
}

const TABS: [View, string, string][] = [['saude', 'Situação', 'notifications'], ['avisos', 'Avisos', 'notifications'], ['leitura', 'Leitura de etiquetas', 'costs'], ['arquivos', 'Arquivos', 'support']];
/** Super Admin › Saúde do sistema. Cada aba pede a própria permissão; o servidor confere de novo. */
export default function HealthPanel({ capabilities, onRetry, version }: { capabilities: string[]; onRetry: (row: Row) => void; version: number }) {
  const tabs = TABS.filter(([, , c]) => capabilities.includes(c)), views = tabs.map(([v]) => v), [view, setView] = useState<View>(views[0] || 'saude'), can = (c: string) => capabilities.includes(c);
  if (!tabs.length) return <Alert>Seu acesso não inclui esta área.</Alert>;
  const key = (e: React.KeyboardEvent) => { const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (!step) return; e.preventDefault(); const next = views[(views.indexOf(view) + step + views.length) % views.length]; setView(next); document.getElementById(`saude-${next}`)?.focus(); };
  return <section className="space-y-4" aria-label="Saúde do sistema">
    <div role="tablist" aria-label="Partes da saúde do sistema" className="flex flex-wrap gap-2" onKeyDown={key}>{tabs.map(([v, t]) => <Button key={v} id={`saude-${v}`} role="tab" type="button" aria-selected={view === v} aria-controls="saude-conteudo" tabIndex={view === v ? 0 : -1} variant={view === v ? 'primary' : 'secondary'} onClick={() => setView(v)}>{t}</Button>)}</div>
    <div role="tabpanel" id="saude-conteudo" aria-labelledby={`saude-${view}`}>{view === 'saude' ? <Situation views={views} onOpen={setView} /> : view === 'avisos' ? <Notices canRetry={can('notification_retry')} onRetry={onRetry} version={version} /> : view === 'leitura' ? <Reading canManage={can('costs_manage')} /> : <Files canManage={can('support_manage')} />}</div>
  </section>;
}
