/** Entrega 75 · A1 a A4. As peças menores daqui também aparecem no lote e na portaria, sempre atrás do recurso ligado. */
import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MapPin, Printer } from 'lucide-react';
import { Alert, Badge, Button, Field, Input, Modal, toast } from '../../components/ui';
import { Panel } from '../../components/desk';
import { usePortalHost } from '../../components/portal-host';
import { friendly, newKey, rpc } from '../../lib/api';
import { useTenant } from '../../lib/tenant';
import { ActionSpec, AreaSpec, Row, state, tools, Tools, Tone, unitField, useDialog, useOps, Numbers } from '../kit';

const staff: ('admin' | 'porteiro')[] = ['admin', 'porteiro'], G = 'Encomendas';
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const none = (v: unknown, unit = '') => (v == null ? 'Sem dados' : `${Number(v).toLocaleString('pt-BR')}${unit}`);

/* A1 · recibo de lote ---------------------------------------------------------------------------------------------- */
const CONDITION: [string, string][] = [['embalagem_avariada', 'Embalagem avariada'], ['embalagem_aberta', 'Embalagem aberta'], ['volume_molhado', 'Volume molhado'], ['sem_contagem_conjunta', 'Entregador não conferiu junto']];
const OUTCOME: Record<string, string> = { emissao: 'Protocolo emitido', chegou_depois: 'Volume que faltava chegou', declaracao_corrigida: 'Total declarado corrigido', contagem_corrigida: 'Contagem corrigida', excesso_devolvido: 'Volume a mais devolvido', falta_confirmada: 'Falta confirmada', excesso_confirmado: 'Volume a mais confirmado', leitura_concluida: 'Leitura das fotos concluída' };
const RECEIPT: Record<string, [string, Tone]> = { conferido: ['Sem divergência', 'success'], divergente: ['Com divergência', 'warning'], resolvido: ['Divergência resolvida', 'success'] };
const gap = (r: Row) => (r.missing ? `Falta: ${r.missing}` : r.extra ? `A mais: ${r.extra}` : 'Total conferido');
const issue: ActionSpec = { a: 'issue', l: 'Gerar protocolo', tone: 'primary', x: (r) => ({ batch_id: r!.id }), ok: (r) => `Protocolo ${r.code} gerado.`, help: 'Conte os volumes no balcão. Foto repetida não soma volume.',
  f: [{ n: 'declared', l: 'Total declarado pelo entregador', t: 'number', r: true }, { n: 'physical', l: 'Volumes que você contou', t: 'number', r: true }, { n: 'conditions', l: 'Ressalvas', t: 'multi', o: CONDITION }] };
const resolve: ActionSpec = { a: 'resolve', l: 'Corrigir ou resolver', x: (r) => ({ version: r!.version }), ok: (r) => `Versão ${r.version} guardada.`, help: 'A versão anterior continua no histórico.',
  f: [{ n: 'outcome', l: 'O que aconteceu', t: 'select', r: true, o: Object.entries(OUTCOME).filter(([k]) => !['emissao', 'leitura_concluida'].includes(k)) as [string, string][] },
    { n: 'physical', l: 'Volumes sob custódia agora', t: 'number', r: true, d: (_, r) => r?.physical, when: (v) => ['chegou_depois', 'contagem_corrigida', 'excesso_devolvido'].includes(v.outcome) }, { n: 'declared', l: 'Total declarado correto', t: 'number', r: true, d: (_, r) => r?.declared, when: (v) => v.outcome === 'declaracao_corrigida' },
    { n: 'note', l: 'O que foi apurado', t: 'area', r: true, max: 300, h: 'Nota interna. Não sai no protocolo.' }] };

/** Protocolo para o entregador: só números, data e ressalvas fixas. Usa apenas o bloco público que o banco devolve. */
export function Protocol({ p, onClose }: { p: Row; onClose: () => void }) {
  const t = useTenant(), x = tools(t.tenant.timezone), soft = { color: '#526174' };
  const line = (l: string, v: React.ReactNode, strong = false) => <><dt style={soft}>{l}</dt><dd className={`text-right ${strong ? 'font-semibold' : ''}`}>{v}</dd></>;
  return <Modal title="Protocolo do lote" onClose={onClose}><div className="space-y-4">
    <div className="print-area rounded-xl border border-line p-4 bg-white text-[#18283A] space-y-3" data-protocol>
      <div className="border-b pb-3" style={{ borderColor: '#DED9CE' }}><p className="font-semibold">{p.condo}</p><p className="text-xs" style={soft}>Protocolo de recebimento de volumes</p><p className="font-mono text-lg font-semibold mt-1">{p.code}{p.version > 1 && <span className="text-sm"> · versão {p.version}</span>}</p></div>
      <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-2 text-sm">
        {line('Emitido em', x.when(p.issued_at))}{p.version > 1 && line('Atualizado em', x.when(p.updated_at))}{line('Volumes declarados', p.declared)}{line('Volumes recebidos e contados', p.received, true)}{line('Falta declarada', p.missing, p.missing > 0)}{line('Volumes a mais', p.extra, p.extra > 0)}
        {line('Fotos da conferência', p.photos)}{line('Fotos repetidas, sem contar volume', p.repeated)}{line('Em conferência interna', p.review)}{p.reading > 0 && line('Leitura em andamento', p.reading)}
      </dl>
      <p className="text-sm"><strong>Ressalvas:</strong> {[p.missing > 0 && plural(p.missing, 'volume declarado não entregue', 'volumes declarados não entregues'), p.extra > 0 && plural(p.extra, 'volume além do declarado', 'volumes além do declarado'), ...(p.conditions || []).map((c: string) => CONDITION.find(([k]) => k === c)?.[1].toLowerCase())].filter(Boolean).join('; ') || 'nenhuma'}.</p>
      {p.state === 'resolvido' && <p className="text-sm">Divergência tratada pela portaria.</p>}
      <p className="text-xs" style={soft}>Vale a contagem feita no balcão. Este protocolo não identifica destinatários.</p>
    </div>
    <Button variant="secondary" onClick={() => window.print()}><Printer className="w-4 h-4" aria-hidden /> Imprimir</Button></div></Modal>;
}
function ProtocolButton({ p }: { p: Row }) {
  const [open, setOpen] = useState(false), host = usePortalHost();
  return <><Button type="button" variant="secondary" onClick={() => setOpen(true)}>Ver protocolo</Button>{open && createPortal(<Protocol p={p} onClose={() => setOpen(false)} />, host)}</>;
}
function ReceiptWarnings({ r }: { r: Row }) {
  return <>{r.over > 0 && <p className="text-sm">{plural(r.over, 'foto a mais que os volumes contados', 'fotos a mais que os volumes contados')}. Confira se há foto repetida nas pendências do lote.</p>}{r.without_photo > 0 && <p className="text-sm">{plural(r.without_photo, 'volume contado ainda sem foto', 'volumes contados ainda sem foto')}. Fotografe em um novo lote ou registre um a um.</p>}{r.now.repeated_open > 0 && <p className="text-sm">{plural(r.now.repeated_open, 'foto parece repetida', 'fotos parecem repetidas')} e aguarda sua confirmação nas pendências.</p>}{r.now.review > 0 && <p className="text-sm">{plural(r.now.review, 'volume em conferência', 'volumes em conferência')}: nenhum aviso sai até você definir o destino.</p>}</>;
}
const reconcile = (r: Row): [string, React.ReactNode][] => [['Declarados', r.declared], ['Sob custódia', r.custody], [r.extra ? 'A mais' : 'Falta', r.extra || r.missing], ['Identificados', r.now.identified], ['Em conferência', r.now.review + r.now.reading], ['Fotos repetidas', r.now.repeated]];

/** No encerramento do lote: total declarado, contagem física e protocolo, sem sair do relatório. */
export function ReceiptBox({ batchId, rev, draft, onDraft }: { batchId: string; rev: string; draft?: { declared: string; physical: string; conditions: string[] } | null; onDraft?: (d: { declared: string; physical: string; conditions: string[] } | null) => void }) {
  const t = useTenant(), x = tools(t.tenant.timezone), ops = useOps('batch_receipt', { batch_id: batchId }), dlg = useDialog({ area: 'batch_receipt', title: 'Recibo do lote' }, ops), host = usePortalHost();
  const [declared, setDeclared] = useState(draft?.declared ?? ''), [physical, setPhysical] = useState(draft?.physical ?? ''), [cond, setCond] = useState<string[]>(draft?.conditions ?? []), [busy, setBusy] = useState(false), [error, setError] = useState(''), request = useRef(newKey()), { reload } = ops;
  // useOps carrega o lote inicial. O avanço do OCR só atualiza os indicadores.
  const previousRev = useRef(rev);
  useEffect(() => {
    if (rev === previousRev.current) return;
    previousRev.current = rev;
    void reload();
  }, [rev, reload]);
  const r = ops.view?.receipt as Row | null | undefined;
  // A contagem digitada fica guardada até o protocolo sair; campo vazio continua vazio, nunca zero.
  const first = useRef(true);
  useEffect(() => { if (first.current) { first.current = false; return; } onDraft?.({ declared, physical, conditions: cond }); }, [declared, physical, cond]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = async (e: React.FormEvent) => { e.preventDefault(); e.stopPropagation(); if (busy || r) return; setBusy(true); setError(''); try { const x = await ops.run('issue', { batch_id: batchId, declared, physical, conditions: cond }, request.current); onDraft?.(null); await reload(); toast.success(`Protocolo ${x.code} gerado.`); } catch (e) { setError(friendly(e)); } finally { setBusy(false); } };
  return <section aria-label="Recibo do lote com ressalvas" className="rounded-xl border border-line p-3 space-y-3">
    <h3 className="font-semibold">Recibo do lote</h3>
    {ops.error ? <Alert tone="warning">Não foi possível abrir o recibo. {ops.error} <button type="button" className="underline min-h-11" onClick={() => void reload()}>Tentar novamente</button></Alert> : !ops.view ? <p role="status" className="text-sm text-muted">Carregando o recibo…</p> : r ? <>
      <p className="flex flex-wrap items-center gap-2 text-sm"><strong className="font-mono">{r.code}</strong><Badge tone={RECEIPT[r.state][1]}>{RECEIPT[r.state][0]}</Badge><span className="text-muted">Versão {r.version} · {x.when(r.updated_at)}</span></p>
      <dl className="dk-numbers">{reconcile(r).map(([l, n]) => <div key={l}><dt>{l}</dt><dd>{n}</dd></div>)}</dl>
      {r.state === 'divergente' && <Alert tone="warning">Confira a diferença com o entregador e mostre a ressalva no protocolo.</Alert>}
      <ReceiptWarnings r={r} />
      <div className="flex flex-wrap gap-2"><ProtocolButton p={r.public} /><Button type="button" variant="ghost" onClick={() => dlg.open(resolve, r)}>Corrigir ou resolver</Button></div>
    </> : <form onSubmit={save} className="space-y-3">
      <p className="text-sm text-muted">Conte os volumes com o entregador. Informe a quantidade física, mesmo que seja diferente do número de fotos.</p>
      <div className="grid gap-3 sm:grid-cols-2"><Field label="Total declarado pelo entregador"><Input type="number" inputMode="numeric" min={0} max={500} required value={declared} onChange={(e) => setDeclared(e.target.value)} /></Field><Field label="Volumes que você contou"><Input type="number" inputMode="numeric" min={0} max={500} required value={physical} onChange={(e) => setPhysical(e.target.value)} /></Field></div>
      {declared !== '' && physical !== '' && Number(declared) !== Number(physical) && <p role="status" className="text-sm font-semibold">{Number(declared) > Number(physical) ? `Falta: ${Number(declared) - Number(physical)}` : `A mais: ${Number(physical) - Number(declared)}`}</p>}
      <div role="group" aria-label="Ressalvas" className="flex flex-wrap gap-2">{CONDITION.map(([k, l]) => <label key={k} className={`inline-flex items-center gap-2 min-h-11 px-3 rounded-xl border text-sm cursor-pointer ${cond.includes(k) ? 'border-primary bg-surface-2 font-semibold' : 'border-line'}`}><input type="checkbox" checked={cond.includes(k)} onChange={() => setCond((a) => (a.includes(k) ? a.filter((y) => y !== k) : [...a, k]))} />{l}</label>)}</div>
      {error && <Alert tone="danger">{error}</Alert>}<Button type="submit" loading={busy}>Gerar protocolo</Button>
    </form>}
    {createPortal(dlg.node, host)}
  </section>;
}

/* A2 · estou chegando ---------------------------------------------------------------------------------------------- */
const accept: ActionSpec = { a: 'accept', l: 'Aceitar', tone: 'primary', when: (r) => r.state === 'pedido', x: (r) => ({ eta_id: r!.eta_id }), ask: 'O morador vê que a portaria está separando. A entrega continua com QR ou identificação e assinatura.', ok: 'Pedido aceito.' };
const prepare: ActionSpec = { a: 'prepare', l: 'Separei', when: (r) => !r.prepared, x: (r) => ({ eta_id: r!.eta_id }), ask: 'Marque só depois de tirar o volume da estante. Se o morador não vier, a portaria reconfere o local.', ok: 'Volume separado.' };
const recheck: ActionSpec = { a: 'recheck', l: 'Registrar reconferência', tone: 'primary', f: [{ n: 'note', l: 'O que foi conferido', t: 'area', r: true, max: 300, h: 'Exemplo: volume de volta à estante A1.' }], ok: 'Local reconferido.' };
const hour = (iso: string, x: Tools) => new Date(iso).toLocaleTimeString('pt-BR', { timeZone: x.tz, hour: '2-digit', minute: '2-digit' });
const queueRow = { title: (r: Row) => `${r.shelf || 'Sem local'} · #${r.ref}`, badge: (r: Row): [string, Tone?][] => [r.prepared ? ['Separado', 'success'] : r.state === 'aceito' ? ['Em separação', 'accent'] : ['Aguardando aceite', 'warning']], sub: (r: Row, x: Tools) => [`${r.unit} · ${r.carrier}`, `Chega por volta de ${hour(r.eta_at, x)}. Vale até ${hour(r.expires_at, x)}`, r.accepted_by && `Aceito por ${r.accepted_by}${r.post ? ` em ${r.post}` : ''}`] };
const where = (r: Row) => (r.volumes || []).map((v: Row) => `#${v.ref} em ${v.shelf || 'sem local'}`).join('; ');

/** Lista curta na portaria, na ordem das estantes. Sem pedido aberto não ocupa a tela. */
export function EtaDesk() {
  const t = useTenant(), x = tools(t.tenant.timezone), ops = useOps('pickup_eta', undefined, 15000), dlg = useDialog({ area: 'pickup_eta', title: 'Estou chegando' }, ops), v = ops.view;
  if (!v?.staff || (!v.queue.length && !v.rechecks.length)) return null;
  const act = (a: ActionSpec, r: Row, variant: 'primary' | 'secondary') => (!a.when || a.when(r, v)) && <Button type="button" variant={variant} onClick={() => dlg.open(a, r)}>{a.l as string}</Button>;
  return <Panel title="A caminho para retirar" count={v.queue.length} label="A caminho para retirar" link={{ href: `/c/${t.tenant.slug}/areas?a=estou-chegando`, label: 'Ver tudo' }}>
    <ul className="dk-rows">{v.queue.slice(0, 6).map((r: Row) => <li key={r.id} className="dk-line"><div><p className="font-semibold flex flex-wrap items-center gap-2"><MapPin className="w-4 h-4" aria-hidden />{queueRow.title(r)} {queueRow.badge(r).map(([l, tone]) => <Badge key={l} tone={tone}>{l}</Badge>)}</p><p className="text-sm text-muted">{r.unit} · {r.carrier} · chega por volta de {hour(r.eta_at, x)}</p></div><span className="dk-end">{act(accept, r, 'secondary')}{r.state === 'aceito' && act(prepare, r, 'secondary')}</span></li>)}
      {v.rechecks.map((r: Row) => <li key={r.id} className="dk-line"><div><p className="font-semibold">Reconferir local de guarda</p><p className="text-sm text-muted">{r.why} {where(r)}</p></div><span className="dk-end"><Button type="button" variant="secondary" onClick={() => dlg.open(recheck, r)}>Registrar</Button></span></li>)}</ul>{dlg.node}</Panel>;
}

/* A4 · pré-aviso --------------------------------------------------------------------------------------------------- */
/** Na conferência do lote: diz só “confira o endereço”. Não escolhe unidade, não registra e não avisa. */
export function PreAlertHint({ item }: { item: { id: string; ocr: { trackingCode?: string | null } | null } }) {
  const t = useTenant(), [r, setR] = useState<Row | null>(null), [code, setCode] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState(''), first = useRef(newKey()), gen = useRef(0);
  const check = async (typed?: string, request = newKey()) => { const g = ++gen.current; setBusy(true); setError(''); try { const x = await rpc<Row>('ops_do', { p_tenant: t.tenant.id, p_area: 'pre_alert', p_action: 'check', p_request: request, p_data: { item_id: item.id, ...(typed ? { code: typed } : {}) } }); if (g === gen.current) setR(x); } catch (e) { if (g === gen.current) setError(friendly(e)); } finally { if (g === gen.current) setBusy(false); } };
  useEffect(() => { if (item.ocr?.trackingCode) void check(undefined, first.current); return () => { gen.current++; }; }, [item.id]); // eslint-disable-line react-hooks/exhaustive-deps
  return <section aria-label="Pré-aviso do morador" className="space-y-2">
    {r?.state === 'confira' && <Alert tone="warning"><strong>Confira o endereço.</strong> Há um pré-aviso da unidade {r.unit} com este rastreio. Compare com a etiqueta antes de escolher.</Alert>}
    {r?.state === 'conflito' && <Alert tone="warning"><strong>Rastreio informado por mais de uma unidade.</strong> Decida só pelo endereço da etiqueta. Na dúvida, deixe em conferência.</Alert>}
    {r?.state === 'sem_coincidencia' && <p role="status" className="text-sm text-muted">Nenhum pré-aviso com este rastreio.</p>}
    {error && <Alert tone="warning">{error}</Alert>}
    {(!item.ocr?.trackingCode || r?.state === 'sem_codigo') && r?.state !== 'confira' && <div className="flex flex-wrap items-end gap-2"><div className="flex-1 min-w-44"><Field label="Rastreio legível no volume (opcional)"><Input value={code} onChange={(e) => setCode(e.target.value)} maxLength={60} autoComplete="off" autoCapitalize="characters" onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (code.trim()) void check(code); } }} /></Field></div><Button type="button" variant="secondary" loading={busy} disabled={code.trim().length < 8} onClick={() => check(code)}>Procurar pré-aviso</Button></div>}
  </section>;
}
const HIT: Record<string, [string, Tone]> = { confira: ['Confira o endereço', 'warning'], conflito: ['Unidades em conflito', 'danger'] };
const check: ActionSpec = { a: 'check', l: 'Procurar pré-aviso', x: (r) => ({ item_id: r!.id }), f: [{ n: 'code', l: 'Rastreio lido no volume', t: 'code', max: 60, r: true, h: 'Digite o que está na etiqueta deste volume.' }], ok: (r) => (r.state === 'confira' ? `Confira o endereço: ${r.unit}.` : r.state === 'conflito' ? 'Mais de uma unidade informou este rastreio. Decida pelo endereço.' : 'Nenhum pré-aviso com este rastreio.') };

/* A3 · tempos ------------------------------------------------------------------------------------------------------ */
const secs = (ms: unknown) => (ms == null ? 'Sem dados' : Number(ms) < 1000 ? `${Number(ms)} ms` : `${(Number(ms) / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} s`);
const share = (a: number, b: number) => (b ? `${a} de ${b}` : 'Sem dados');

export const ENCOMENDAS: AreaSpec[] = [
  {
    key: 'recibo-lote', area: 'batch_receipt', module: 'batch_receipt', group: G, title: 'Recibo de lote', who: staff, info: 'Compare o total declarado com os volumes contados e entregue um protocolo com as ressalvas.',
    help: { how: ['Conclua o lote de fotos.', 'Informe o total que o entregador declarou e conte os volumes no balcão.', 'Toque em Gerar protocolo e mostre ou imprima para o entregador.', 'Se a falta chegar depois, use Corrigir ou resolver.'], example: 'Declarados 20, contados 19, 20 fotos e uma repetida: 19 ficam sob custódia e o protocolo registra uma falta.', train: ['Gerar o protocolo de um lote com uma falta.', 'Registrar a chegada do volume que faltava.'] },
    top: (v) => <Numbers list={[['Protocolos em 30 dias', v.stats.receipts], ['Volumes contados', v.stats.volumes], ['Divergências por mil volumes', none(v.stats.per_thousand)], ['Tempo de balcão (mediana)', none(v.stats.median_minutes, ' min')]]} />,
    lists: [{ k: 'lotes', l: 'Sem protocolo', rows: (v) => v.waiting, empty: 'Todos os lotes recentes têm protocolo', title: (r) => r.courier, sub: (r, x) => [`Enviado em ${x.when(r.at)}`, `${plural(r.counts.photos, 'foto', 'fotos')} · ${r.counts.identified} identificadas · ${r.counts.review} em conferência`], actions: [issue] },
      { k: 'protocolos', l: 'Protocolos', rows: (v) => v.receipts, empty: 'Nenhum protocolo emitido', group: (r) => (r.state === 'divergente' ? [0, 'Com divergência aberta'] : [1, 'Concluídos']), title: (r) => r.code, badge: (r) => [RECEIPT[r.state], ...(r.conditions.length ? [['Com ressalva', 'neutral'] as [string, Tone]] : [])],
        sub: (r, x) => [`Declarados ${r.declared} · sob custódia ${r.custody} · ${gap(r)}`, `Emitido em ${x.when(r.issued_at)}${r.by ? ` por ${r.by}` : ''}`, r.courier && `Entregador: ${r.courier}`], actions: [resolve],
        more: (r, x) => <div className="space-y-2"><ReceiptWarnings r={r} /><ProtocolButton p={r.public} />{r.versions?.length > 1 && <details className="text-sm"><summary className="cursor-pointer min-h-11 content-center">Versões ({r.versions.length})</summary><ul className="space-y-1 mt-1">{r.versions.map((h: Row) => <li key={h.version}>Versão {h.version}: {OUTCOME[h.outcome]}. Declarados {h.declared}, contados {h.physical}. <span className="text-muted">{x.when(h.at)}{h.by ? ` · ${h.by}` : ''}{h.note ? ` · ${h.note}` : ''}</span></li>)}</ul></details>}</div> }],
  },
  {
    key: 'estou-chegando', area: 'pickup_eta', module: 'pickup_eta', group: G, title: 'Estou chegando', who: ['admin', 'porteiro', 'morador'], info: 'O morador avisa que está a caminho e a portaria separa os volumes. A entrega continua com QR e assinatura.',
    help: { how: ['O morador toca em Vou retirar em 10 min na encomenda liberada.', 'A portaria aceita e separa seguindo a ordem das estantes.', 'Se ninguém vier no prazo, o pedido vence e a portaria reconfere o local.'], example: 'João avisa às 18h que chega em 10 minutos. Os volumes dele são separados. Às 18h20 o pedido vence se ele não vier.', train: ['Aceitar um pedido e separar um volume.', 'Reconferir a estante depois de um pedido vencido.'] },
    top: (v) => (v.staff ? <Numbers list={[['Pedidos em 30 dias', v.stats.total], ['Retirados', v.stats.picked], ['Desistências', v.stats.gave_up], ['Vencidos', v.stats.expired], ['Do pedido à retirada (mediana)', none(v.stats.median_minutes, ' min')]]} /> : null),
    lists: [{ k: 'fila', l: 'A caminho', when: (v) => v.staff, rows: (v) => v.queue, empty: 'Ninguém a caminho agora', intro: 'Na ordem das estantes. O pedido não autoriza a entrega.', ...queueRow, actions: [accept, prepare] },
      { k: 'reconferir', l: 'Reconferir local', when: (v) => v.staff, rows: (v) => v.rechecks, empty: 'Nada para reconferir', title: (r) => r.title, sub: (r, x) => [r.why, where(r), `Prazo: ${x.when(r.due_at)}`], actions: [recheck] },
      { k: 'pedidos', l: 'Meus pedidos', when: (v) => !v.staff, rows: (v) => v.requests, empty: 'Nenhum pedido aberto', title: (r) => r.unit, badge: (r) => [r.ready ? ['Separada', 'success'] : r.state === 'aceito' ? ['Portaria separando', 'accent'] : ['Portaria avisada', 'warning']], sub: (r, x) => [`Encomendas ${String(r.refs || '').split(', ').map((s) => `#${s}`).join(', ')}`, `Previsão ${hour(r.eta_at, x)}. A separação vale até ${hour(r.expires_at, x)}`, 'Leve o QR de retirada ou um documento.'],
        add: [{ a: 'request', l: 'Vou retirar', tone: 'primary', when: (_, v) => v.available?.length > 0, f: [{ n: 'packages', l: 'Encomendas', t: 'multi', r: true, o: (v) => (v.available || []).map((p: Row) => [p.id, `${p.name} · ${p.unit}`]), d: (v) => { const a = v.available || []; return a.filter((p: Row) => p.unit === a[0]?.unit).map((p: Row) => p.id); }, h: 'Uma unidade por pedido.' }, { n: 'minutes', l: 'Chego em', t: 'select', r: true, d: '10', o: ['5', '10', '15', '20', '30'].map((m) => [m, `${m} minutos`]) }], ok: 'Portaria avisada. Leve o QR ou um documento.' }],
        actions: [{ a: 'give_up', l: 'Desistir', tone: 'danger', ask: 'A portaria deixa de separar. A encomenda continua guardada.', ok: 'Pedido cancelado.' }] }],
  },
  {
    key: 'etiqueta-conferida', area: 'label_check', module: 'label_check', group: G, title: 'Etiqueta conferida', who: staff, info: 'Qualidade das fotos do lote medida no aparelho, em observação. A leitura oficial não muda.',
    help: { how: ['Fotografe o lote como sempre.', 'Se aparecer um aviso na foto, refaça de perto e sem reflexo ou digite os dados na conferência.', 'Acompanhe aqui se as fotos avisadas geram mais revisões.'], example: 'A foto 3 saiu tremida: o aviso aparece em segundos e você fotografa de novo antes de dispensar o entregador.', train: ['Refazer uma foto com aviso de reflexo.', 'Seguir o lote mesmo com um aviso.'] },
    top: (v) => <Numbers list={[['Fotos medidas em 30 dias', v.summary.photos], ['Com aviso', v.summary.flagged], ['Com aviso que foram à revisão', share(v.summary.flagged_doubt, v.summary.flagged_done)], ['Sem aviso que foram à revisão', share(v.summary.clean_doubt, v.summary.clean_done)], ['Repetição provável', v.summary.repeated], ['Repetição confirmada', v.summary.repeated_confirmed], ['Revisões por mil', none(v.summary.reviews_per_thousand)], ['Leituras pagas por mil', none(v.summary.paid_per_thousand)]]} />,
    lists: [{ k: 'tempos', l: 'Tempos', rows: (v) => (v.times || []).filter((r: Row) => r.n > 0), empty: 'Nenhum tempo medido ainda', intro: 'Cada etapa separada, do toque até a sugestão.', title: (r) => r.label, sub: (r) => [`Metade das fotos em até ${secs(r.p50)}`, `95 de cada 100 em até ${secs(r.p95)}`, plural(r.n, 'foto medida', 'fotos medidas')] },
      { k: 'lotes', l: 'Lotes', rows: (v) => v.batches, empty: 'Nenhum lote medido nos últimos 30 dias', title: (r) => r.courier, badge: (r) => (r.blur + r.cut + r.glare + r.repeated ? [['Com aviso', 'warning']] : [['Sem aviso', 'success']]), sub: (r, x) => [`${x.when(r.at)} · ${plural(r.photos, 'foto medida', 'fotos medidas')}`, [r.blur && `${r.blur} sem nitidez`, r.cut && `${r.cut} com corte`, r.glare && `${r.glare} com reflexo`, r.repeated && `${r.repeated} com repetição provável`].filter(Boolean).join(' · ')] }],
  },
  {
    key: 'pre-aviso', area: 'pre_alert', module: 'pre_alert', group: G, title: 'Pré-aviso de encomenda', who: ['admin', 'porteiro', 'morador'], info: 'O rastreio informado pelo morador ajuda a conferir uma etiqueta difícil depois que o volume chega.',
    help: { how: ['O morador informa o rastreio e por quanto tempo ele vale.', 'Quando o volume chega e a etiqueta fica em dúvida, a portaria vê apenas “confira o endereço”.', 'O registro continua sendo feito pela portaria, com a etiqueta na mão.'], example: 'A etiqueta chegou rasgada, mas o rastreio está legível. O pré-aviso indica qual endereço conferir.', train: ['Informar um rastreio e depois retirar o pré-aviso.', 'Procurar um pré-aviso para um volume em conferência.'] },
    top: (v) => (v.staff ? <><Numbers list={[['Sugestões em 30 dias', v.stats.shown], ['Endereço confirmado', v.stats.confirmed], ['Era outra unidade', v.stats.wrong], ['Conflitos', v.stats.conflicts], ['Tempo para resolver (mediana)', none(v.stats.median_minutes, ' min')]]} /><p className="text-sm text-muted">A lista de pré-avisos é privada. Só aparecem aqui volumes que já chegaram.</p></> : <p className="text-sm text-muted">Outros moradores não veem seus pré-avisos. A portaria só descobre que a sua unidade informou o rastreio se um volume com dúvida já tiver chegado. Informar o rastreio não registra a chegada.</p>),
    lists: [{ k: 'conferencia', l: 'Volumes em conferência', when: (v) => v.staff, rows: (v) => v.reviews, empty: 'Nenhum volume em conferência', title: (r) => `Etiqueta ${r.position} · ${r.courier}`, badge: (r) => (r.state ? [HIT[r.state]] : []), sub: (r, x) => [`Chegou em ${x.when(r.at)}`, r.unit && `Compare com a etiqueta: ${r.unit}`, !r.coded && 'Rastreio não lido na foto'], actions: [check] },
      { k: 'meus', l: 'Meus pré-avisos', when: (v) => !v.staff, rows: (v) => v.alerts, empty: 'Nenhum pré-aviso', title: (r) => r.label || `Final ${r.last4}`, badge: (r) => [r.state === 'sem_vinculo' ? ['Sem vínculo com a unidade', 'neutral'] : state(r.state)], sub: (r, x) => [r.unit, `Rastreio com final ${r.last4}`, r.state === 'ativo' && `Vale até ${x.when(r.expires_at)}`],
        add: [{ a: 'add', l: 'Informar rastreio', tone: 'primary', f: [unitField(), { n: 'code', l: 'Código de rastreio', t: 'code', r: true, max: 60, h: 'Guardamos cifrado. Depois você vê só os 4 últimos caracteres.' }, { n: 'label', l: 'Apelido', max: 60, h: 'Só você vê. Exemplo: tênis.' }, { n: 'days', l: 'Vale por', t: 'select', r: true, d: '30', o: ['7', '15', '30', '60'].map((d) => [d, `${d} dias`]) }], ok: 'Pré-aviso guardado.' }],
        actions: [{ a: 'remove', l: 'Retirar', tone: 'danger', when: (r) => r.state === 'ativo', ask: 'O rastreio é apagado e deixa de ajudar na conferência.', ok: 'Pré-aviso retirado.' }] }],
  },
];
