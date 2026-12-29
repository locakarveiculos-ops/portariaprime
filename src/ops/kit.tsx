/**
 * Kit das áreas da entrega 51. Cada área é descrita por dados (listas, formulários, ajuda); a leitura e a gravação passam
 * só por ops_view / ops_do. O banco decide módulo, papel, vínculo e repetição: a tela apenas mostra o que ele devolve.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { CircleHelp, Inbox, Printer, RefreshCw } from 'lucide-react';
import { Alert, Badge, Button, Card, Field, Input, inputCls, Modal, Select, Spinner, toast } from '../components/ui';
import { EmptyState, NoResults, PageHead, Panel, SearchBox } from '../components/desk';
import { useSensitive } from '../components/Reauth';
import { QRCodeDisplay } from '../components/VisualCodes';
import { friendly, newKey, rpc } from '../lib/api';
import { supabase } from '../lib/supabase';
import { reencode } from '../lib/files';
import { TenantState, useRefreshWhileVisible, useTenant } from '../lib/tenant';
import { useSession } from '../lib/session';
import { DEMO } from '../demo/mode';
import { OpenCard, openNumber, plainText, useInsight } from '../components/insight/OpenCard';
import { type InsightRequest, insightReady, openInsight, watchInsight } from '../components/insight/open';
import { useQuery } from '../lib/router';

export type Row = Record<string, any>;
export type Tone = 'neutral' | 'success' | 'warning' | 'danger' | 'accent';
export type Opt = [string, string];
type Src<T> = T | ((view: Row, row: Row | undefined, values: Row) => T);
export interface FieldSpec {
  n: string; l: string; h?: string; r?: boolean;
  t?: 'text' | 'area' | 'number' | 'money' | 'date' | 'time' | 'moment' | 'select' | 'multi' | 'days' | 'check' | 'lines' | 'files' | 'tel' | 'email' | 'code';
  o?: Src<Opt[]>; d?: Src<any>; when?: (values: Row, row?: Row, view?: Row) => boolean; max?: number;
}
export interface ActionSpec {
  a: string; l: string | ((row: Row) => string); f?: FieldSpec[]; x?: (row: Row | undefined, view: Row) => Row; when?: (row: Row, view: Row) => boolean;
  ask?: string; tone?: 'primary' | 'secondary' | 'danger'; ok?: string | ((r: Row) => string); help?: string; area?: string; shape?: (v: Row) => Row;
}
export interface ListSpec {
  k: string; l: string; rows: (v: Row) => Row[]; title: (r: Row, v: Row) => React.ReactNode; sub?: (r: Row, x: Tools) => (string | null | undefined | false)[];
  badge?: (r: Row, x: Tools) => [string, Tone?][]; actions?: ActionSpec[]; add?: ActionSpec[]; empty: string; more?: (r: Row, x: Tools, v: Row) => React.ReactNode; when?: (v: Row) => boolean; intro?: string; search?: boolean;
  /** Separa a lista em blocos: ordem e título. Sem isso, a lista é uma só. A ordem dentro do bloco é a do servidor. */
  group?: (r: Row, x: Tools) => [number, string];
}
export interface AreaSpec {
  key: string; area: string; module: string; group: string; title: string; info: string; who: ('admin' | 'porteiro' | 'morador')[]; perm?: 'settings' | 'approve' | 'team';
  lists?: ListSpec[]; page?: React.ComponentType<{ spec: AreaSpec }>; top?: (v: Row, x: Tools, o: Ops) => React.ReactNode;
  help: { how: string[]; example: string; train: string[] };
}
export interface Tools { when: (iso?: string | null) => string; day: (iso?: string | null) => string; money: (c?: number | null) => string; tz: string }

/* Datas sempre no fuso do condomínio, dinheiro sempre em centavos ------------------------------------------------- */
export function tools(tz: string): Tools {
  return {
    tz, when: (s) => (s ? new Date(s).toLocaleString('pt-BR', { timeZone: tz, dateStyle: 'short', timeStyle: 'short' }) : ''),
    day: (s) => (s ? s.slice(0, 10).split('-').reverse().join('/') : ''), money: (c) => (c == null ? '' : (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })),
  };
}
/** "2027-01-05T14:30" no fuso do condomínio -> instante ISO. */
export function toInstant(local: string, tz: string) {
  const base = Date.parse(local + ':00Z');
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(local) || Number.isNaN(base)) return '';
  const shown = (t: number) => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(t).map((x) => [x.type, x.value])); return Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour === '24' ? '00' : p.hour}:${p.minute}:00Z`); };
  let t = base - (shown(base) - base);
  t = base - (shown(t) - t);            // segunda passada acerta a virada de horário de verão
  return new Date(t).toISOString();
}
export function toLocal(iso: string | number, tz: string) {
  return new Date(iso).toLocaleString('sv-SE', { timeZone: tz }).slice(0, 16).replace(' ', 'T');
}
export const cents = (s: string) => { const n = Math.round(Number(String(s).replace(/\./g, '').replace(',', '.')) * 100); return Number.isFinite(n) ? n : NaN; };

/* Dados da área ---------------------------------------------------------------------------------------------------- */
export interface Ops { view: Row | null; error: string; at: number; reload: () => Promise<void>; run: (action: string, data: Row, request: string, area?: string) => Promise<Row>; open: (a: ActionSpec, row?: Row) => void }

export function useOps(area: string, args?: Row, every = 20000): Omit<Ops, 'open'> {
  const t = useTenant(), { session } = useSession(), tenant = t.tenant.id, user = session?.user.id;
  const [state, set] = useState<{ view: Row | null; error: string; at: number }>({ view: null, error: '', at: 0 });
  const gen = useRef(0), key = JSON.stringify(args ?? {});
  const reload = useCallback(async () => {
    const g = ++gen.current;
    try { const view = await rpc<Row>('ops_view', { p_tenant: tenant, p_area: area, p_args: JSON.parse(key) }); if (g === gen.current) set({ view, error: '', at: Date.now() }); }
    catch (e) { if (g === gen.current) set((s) => ({ ...s, view: null, error: friendly(e) })); }
  }, [tenant, area, key]);
  // Trocar condomínio, pessoa ou área apaga os dados antes de buscar os novos.
  useEffect(() => { set({ view: null, error: '', at: 0 }); void reload(); return () => { gen.current++; }; }, [reload, user]);
  useRefreshWhileVisible(reload, every);
  const run = useCallback((action: string, data: Row, request: string, other?: string) => rpc<Row>('ops_do', { p_tenant: tenant, p_area: other ?? area, p_action: action, p_request: request, p_data: data }), [tenant, area]);
  return { ...state, reload, run };
}

/* Formulário ------------------------------------------------------------------------------------------------------- */
const DAYS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const FILE_TYPES: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf', 'text/csv': 'csv', 'text/plain': 'txt', 'video/mp4': 'mp4' };
async function upload(tenant: string, area: string, list: File[]) {
  if (list.length > 5) throw new Error('Envie no máximo 5 arquivos.');
  return Promise.all(list.map(async (f) => {
    const ext = FILE_TYPES[f.type];
    if (!ext) throw new Error('Formato não aceito. Use imagem, PDF, MP4, TXT ou CSV.');
    if (f.size > 20 * 1024 * 1024) throw new Error('Arquivo acima de 20 MB.');
    const image = f.type.startsWith('image/'), blob = image ? await reencode(f) : f;       // imagem perde metadados (local, aparelho)
    const path = `${tenant}/${area}/${newKey().replace(/-/g, '')}.${image ? 'jpg' : ext}`;
    if (DEMO) return { path, name: f.name };
    const { error } = await supabase.storage.from('ops-files').upload(path, blob, { contentType: image ? 'image/jpeg' : f.type, upsert: false });
    if (error) throw new Error('Falha ao enviar o arquivo. Tente novamente.');
    return { path, name: f.name.slice(0, 120) };
  }));
}
const val = <T,>(s: Src<T> | undefined, v: Row, row: Row | undefined, x: Row): T | undefined => (typeof s === 'function' ? (s as any)(v, row, x) : s);

function Input1({ f, value, set, view, row, values, ...a11y }: { f: FieldSpec; value: any; set: (v: any) => void; view: Row; row?: Row; values: Row; id?: string }) {
  const p = { ...a11y, required: f.r };
  const opts = val(f.o, view, row, values) || [];
  switch (f.t) {
    case 'area': return <textarea {...p} rows={4} maxLength={f.max} value={value ?? ''} onChange={(e) => set(e.target.value)} className={inputCls + ' py-2'} />;
    case 'lines': return <textarea {...p} rows={5} value={value ?? ''} onChange={(e) => set(e.target.value)} className={inputCls + ' py-2'} />;
    case 'select': return <Select {...p} value={value ?? ''} onChange={(e) => set(e.target.value)}><option value="">{f.r ? 'Escolha' : 'Nenhum'}</option>{opts.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>;
    case 'multi': case 'days': {
      const list: string[] = value || [], all: Opt[] = f.t === 'days' ? DAYS.map((d, i) => [String(i), d]) : opts;
      return <div {...a11y} role="group" className="flex flex-wrap gap-2 max-h-56 overflow-y-auto">{all.map(([k, l]) => {
        const on = list.includes(k);
        return <label key={k} className={`inline-flex items-center gap-2 min-h-11 px-3 rounded-xl border text-sm cursor-pointer ${on ? 'border-primary bg-surface-2 font-semibold' : 'border-line'}`}><input type="checkbox" checked={on} onChange={() => set(on ? list.filter((x) => x !== k) : [...list, k])} />{l}</label>;
      })}{!all.length && <span className="text-sm text-muted">Nenhuma opção disponível.</span>}</div>;
    }
    case 'files': return <input {...a11y} type="file" multiple accept={Object.keys(FILE_TYPES).join(',')} onChange={(e) => set(Array.from(e.target.files || []))} className={inputCls + ' py-2'} />;
    default: {
      const type = { number: 'number', date: 'date', time: 'time', moment: 'datetime-local', tel: 'tel', email: 'email' }[f.t as string] || 'text';
      return <Input {...p} type={type} maxLength={f.max} inputMode={f.t === 'money' ? 'decimal' : undefined} autoComplete="off" autoCapitalize={f.t === 'code' ? 'characters' : undefined} placeholder={f.t === 'money' ? '0,00' : undefined} value={value ?? ''} onChange={(e) => set(e.target.value)} />;
    }
  }
}

/** Valores da tela -> dados do banco (fuso, centavos, listas). Campo escondido não é enviado. */
export function encode(fields: FieldSpec[], values: Row, tz: string, row?: Row, view?: Row): Row {
  const out: Row = {};
  for (const f of fields) {
    if (f.when && !f.when(values, row, view)) continue;
    const v = values[f.n];
    if (f.t === 'check') { out[f.n] = !!v; continue; }
    if (v == null || v === '' || (Array.isArray(v) && !v.length && f.t !== 'multi')) { if (f.r) throw new Error(`Preencha: ${f.l}.`); continue; }
    if (f.t === 'money') { const c = cents(v); if (!Number.isFinite(c)) throw new Error(`Valor inválido em ${f.l}.`); out[f.n] = c; }
    else if (f.t === 'moment') out[f.n] = toInstant(v, tz);
    else if (f.t === 'lines') out[f.n] = String(v).split('\n').map((x) => x.trim()).filter(Boolean);
    else if (f.t === 'days') out[f.n] = v.map(Number);
    else out[f.n] = v;
  }
  return out;
}

function ActionForm({ spec, action, row, ops, onClose, guard }: { spec: { area: string }; action: ActionSpec; row?: Row; ops: Omit<Ops, 'open'>; onClose: () => void; guard: (fn: () => Promise<void>) => () => Promise<void> }) {
  const t = useTenant(), tz = t.tenant.timezone, view = ops.view || {}, fields = action.f || [];
  const [values, setValues] = useState<Row>(() => { const x: Row = {}; for (const f of fields) { const d = val(f.d, view, row, x); if (d !== undefined && d !== null) x[f.n] = d; } return x; });
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [secret, setSecret] = useState<Row | null>(null);
  const request = useRef(newKey());      // o mesmo pedido em nova tentativa nunca é gravado duas vezes
  const label = typeof action.l === 'function' ? action.l(row || {}) : action.l;
  const submit = async () => {
    setBusy(true); setError('');
    try {
      let data: Row = { ...encode(fields.filter((f) => f.t !== 'files'), values, tz, row, view), ...(row?.id ? { id: row.id } : {}), ...(action.x?.(row, view) || {}) };
      const up = fields.find((f) => f.t === 'files'); if (up && values[up.n]?.length) data.files = await upload(t.tenant.id, action.area ?? spec.area, values[up.n]);
      if (action.shape) data = action.shape(data);
      await guard(async () => {
        const r = await ops.run(action.a, data, request.current, action.area);
        request.current = newKey(); await ops.reload();
        const shown = secrets(r); if (shown.length) setSecret({ list: shown, note: r.note }); else { toast.success(DEMO ? 'Simulado na demonstração. Nada foi enviado.' : typeof action.ok === 'function' ? action.ok(r) : action.ok || r.note || 'Registrado.'); onClose(); }
      })();
    } catch (e) { setError(friendly(e)); } finally { setBusy(false); }
  };
  if (secret) return <Modal title={label} onClose={onClose}><Secrets list={secret.list} note={secret.note} /></Modal>;
  return (
    <Modal title={label} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        {action.ask && <p className="text-sm">{action.ask}</p>}{action.help && <p className="text-sm text-muted">{action.help}</p>}
        {fields.filter((f) => !f.when || f.when(values, row, view)).map((f) => f.t === 'check'
          ? <label key={f.n} className="flex items-start gap-3 min-h-11 text-sm"><input type="checkbox" className="mt-1" checked={!!values[f.n]} onChange={(e) => setValues((x) => ({ ...x, [f.n]: e.target.checked }))} /><span>{f.l}{f.h && <span className="block text-xs text-muted">{f.h}</span>}</span></label>
          : <Field key={f.n} label={f.l + (f.r ? '' : ' (opcional)')} hint={f.h}><Input1 f={f} view={view} row={row} values={values} value={values[f.n]} set={(v) => setValues((x) => ({ ...x, [f.n]: v }))} /></Field>)}
        {error && <Alert tone="danger">{error}</Alert>}
        <div className="dk-form-foot"><Button type="button" variant="secondary" onClick={onClose}>{/^Cancelar/.test(label) ? 'Voltar' : 'Cancelar'}</Button><Button type="submit" loading={busy} variant={action.tone === 'danger' ? 'danger' : 'primary'}>{label}</Button></div>
      </form>
    </Modal>
  );
}

/** Credenciais aparecem uma vez: QR para mostrar ou imprimir, ou chave para copiar. */
function secrets(r: Row): { name: string; qr?: string; text?: string }[] {
  if (Array.isArray(r.secret)) return r.secret.map((x: Row) => ({ name: x.name, qr: x.qr }));
  if (typeof r.secret === 'string') return [{ name: 'Chave de acesso', text: r.secret }];
  return r.qr ? [{ name: r.name || 'Convite', qr: r.qr }] : [];
}
function Secrets({ list, note }: { list: ReturnType<typeof secrets>; note?: string }) {
  return <div className="space-y-4"><Alert tone="warning">Guarde agora: por segurança, este código não volta a aparecer.</Alert>{note && <p className="text-sm">{note}</p>}
    <div className="print-area grid sm:grid-cols-2 gap-4">{list.map((x, i) => <figure key={i} className="rounded-xl border border-line p-3 text-center break-inside-avoid">{x.qr ? <div className="bg-white p-3 inline-block"><QRCodeDisplay value={x.qr} size={180} /></div> : <code className="block break-all text-sm select-all">{x.text}</code>}<figcaption className="mt-2 text-sm font-semibold">{x.name}</figcaption></figure>)}</div>
    <Button variant="secondary" onClick={() => window.print()}><Printer className="w-4 h-4" aria-hidden /> Imprimir</Button></div>;
}

/* Arquivos anexos: link curto, gerado só no toque ------------------------------------------------------------------- */
export function Files({ list }: { list?: Row[] }) {
  if (!list?.length) return null;
  const open = async (path: string) => { if (DEMO) return toast.info('Arquivo de exemplo da demonstração.'); const { data, error } = await supabase.storage.from('ops-files').createSignedUrl(path, 120); if (error) toast.error('Arquivo indisponível ou sem permissão.'); else window.open(data.signedUrl, '_blank', 'noopener'); };
  return <div className="flex flex-wrap gap-2">{list.map((f) => <button key={f.path} type="button" className="text-sm underline min-h-11 break-all text-left" onClick={() => open(f.path)}>{f.name}</button>)}</div>;
}

/* Tela -------------------------------------------------------------------------------------------------------------- */
export const enabledFor = (s: AreaSpec, t: TenantState) => t.hasModule(s.module) && s.who.includes(t.link.role as any) && (!s.perm || t.can(s.perm));

export function useDialog(spec: { area: string; title: string }, ops: Omit<Ops, 'open'>) {
  const [open, setOpen] = useState<{ action: ActionSpec; row?: Row } | null>(null);
  const { guard, dialog } = useSensitive('Esta ação é sensível. Digite sua senha para continuar.');
  return { open: (action: ActionSpec, row?: Row) => setOpen({ action, row }), node: <>{open && <ActionForm key={open.action.a + (open.row?.id || '')} spec={spec} action={open.action} row={open.row} ops={ops} guard={guard} onClose={() => setOpen(null)} />}{dialog}</> };
}

export function Actions({ list, row, view, open, small = true }: { list?: ActionSpec[]; row?: Row; view: Row; open: (a: ActionSpec, row?: Row) => void; small?: boolean }) {
  // A ação principal vem primeiro; as demais seguem a ordem da área.
  const shown = (list || []).filter((a) => !a.when || a.when(row || {}, view)).sort((a, b) => Number(b.tone === 'primary') - Number(a.tone === 'primary'));
  if (!shown.length) return null;
  return <div className="flex flex-wrap gap-2">{shown.map((a) => <Button key={a.a + (typeof a.l === 'string' ? a.l : '')} variant={a.tone === 'danger' ? 'ghost' : a.tone || 'secondary'} className={a.tone === 'danger' ? 'text-danger' : small ? 'px-3' : ''} onClick={() => open(a, row)}>{typeof a.l === 'function' ? a.l(row || {}) : a.l}</Button>)}</div>;
}

const norm = (s: unknown) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
/** Lista de uma seção: quem ou o quê, situação, detalhes e ações na mesma linha; no celular, um cartão por registro. */
export function List({ spec, view, x, open, area }: { spec: ListSpec; view: Row; x: Tools; open: (a: ActionSpec, row?: Row) => void; /** Com a área, o título abre o pop-up de detalhe para a administração. */ area?: string }) {
  const detailed = useSyncExternalStore(watchInsight, insightReady, () => false) && !!area;
  const [q, setQ] = useState(''), [all, setAll] = useState(false), [wide, setWide] = useState(false), ref = useQuery('ref');
  // Link para um registro (?ref=): mostra só ele, com volta para a lista inteira.
  const every = spec.rows(view) || [], only = ref && !wide ? every.find((r) => r.id === ref) : undefined, rows = only ? [only] : every, hit = q ? rows.filter((r) => norm(JSON.stringify(r)).includes(norm(q))) : rows, shown = all ? hit : hit.slice(0, 30);
  const find = spec.search || rows.length > 8, add = (spec.add || []).some((a) => !a.when || a.when({}, view)), blocks = new Map<string, { at: number; rows: Row[] }>();
  for (const r of shown) { const [at, name] = spec.group?.(r, x) || [0, '']; const b = blocks.get(name) || { at, rows: [] }; b.rows.push(r); blocks.set(name, b); }
  const line = (r: Row, i: number) => {
    const sub = (spec.sub?.(r, x) || []).filter(Boolean) as string[], tags = spec.badge?.(r, x) || [], more = spec.more?.(r, x, view);
    return <li key={r.id || i} className="dk-item" data-wide={sub.length > 4 || undefined}>
      <div><h3>{detailed ? <button type="button" className="in-open" aria-haspopup="dialog" onClick={(e) => openInsight({ title: plainText(spec.title(r, view)) || spec.l, tone: 'neutral', from: e.currentTarget.getBoundingClientRect(), record: { area: area!, id: /^[0-9a-f-]{36}$/.test(String(r.id || '')) ? r.id : undefined, facts: sub, tags: tags as [string, string?][], more, actions: (close) => <Actions list={spec.actions} row={r} view={view} open={(a, row) => close(() => open(a, row))} /> } })}>{spec.title(r, view)}</button> : spec.title(r, view)}</h3>{tags.length > 0 && <span className="dk-tags">{tags.map(([l, tone]) => <Badge key={l} tone={tone}>{l}</Badge>)}</span>}</div>
      <div className="dk-lines">{sub.map((s, j) => <p key={j}>{s}</p>)}</div><div className="dk-item-do"><Actions list={spec.actions} row={r} view={view} open={open} /></div>{more && <div className="dk-item-more">{more}</div>}</li>;
  };
  return <Panel title={spec.l} count={q ? `${hit.length} de ${rows.length}` : rows.length} tools={(find || add) && <>{find && <SearchBox label={`Buscar em ${spec.l}`} placeholder="Buscar" value={q} onChange={setQ} />}<Actions list={spec.add} view={view} open={open} small={false} /></>}>
    {spec.intro && <p className="dk-pad text-sm text-muted">{spec.intro}</p>}
    {only && every.length > 1 && <p className="dk-pad text-sm">Mostrando só o registro do link. <button type="button" className="underline min-h-11" onClick={() => setWide(true)}>Ver os {every.length}</button></p>}
    {!shown.length ? (q ? <NoResults text="Tente outra palavra." onClear={() => setQ('')} /> : <EmptyState icon={Inbox} title={spec.empty} />)
      : [...blocks].sort(([, a], [, b]) => a.at - b.at).map(([name, b]) => <React.Fragment key={name}>{name && <p className="dk-group">{name} <span className="font-normal">({b.rows.length})</span></p>}<ul className="dk-rows" aria-label={name || spec.l}>{b.rows.map(line)}</ul></React.Fragment>)}
    {hit.length > shown.length && <div className="dk-line"><Button variant="ghost" onClick={() => setAll(true)}>Mostrar todos ({hit.length})</Button></div>}
  </Panel>;
}

export function Header({ spec, ops }: { spec: AreaSpec; ops?: Omit<Ops, 'open'> }) {
  const t = useTenant(), [help, setHelp] = useState(false), age = ops?.at ? Math.round((Date.now() - ops.at) / 1000) : null;
  const [, tick] = useState(0); useEffect(() => { const i = setInterval(() => tick((n) => n + 1), 15000); return () => clearInterval(i); }, []);
  const train = async () => { try { if (!DEMO && t.hasModule('setup_guide') && t.isStaff) await rpc('ops_do', { p_tenant: t.tenant.id, p_area: 'setup', p_action: 'train', p_request: newKey(), p_data: { topic: spec.title.slice(0, 60) } }); toast.success('Treinamento marcado como concluído.'); setHelp(false); } catch (e) { toast.error(friendly(e)); } };
  return <>
    <PageHead title={spec.title} sub={spec.info} back={{ href: `/c/${t.tenant.slug}/areas`, label: t.isStaff ? 'Todas as áreas' : 'Serviços' }}
      actions={<><Button variant="ghost" onClick={() => setHelp(true)}><CircleHelp className="w-4 h-4" aria-hidden /> Como usar</Button>{ops && <Button variant="ghost" onClick={() => void ops.reload()} aria-label="Atualizar agora" title={ops.at ? `Atualizado ${age! < 60 ? 'agora' : `há ${Math.round(age! / 60)} min`}` : undefined}><RefreshCw className="w-4 h-4" aria-hidden /></Button>}</>} />
    {DEMO && <p className="text-sm text-muted" role="note">Demonstração com dados fictícios. Nenhum equipamento, mensagem ou cobrança real.</p>}
    {age != null && age > 60 && <Alert tone="warning">Dados de {Math.round(age / 60)} min atrás. Confira a conexão antes de decidir.</Alert>}
    {help && <Modal title={`Como usar: ${spec.title}`} onClose={() => setHelp(false)}><div className="space-y-4 text-sm"><section><h3 className="font-semibold">Passo a passo</h3><ol className="list-decimal pl-5 space-y-1 mt-1">{spec.help.how.map((s) => <li key={s}>{s}</li>)}</ol></section><section><h3 className="font-semibold">Exemplo</h3><p className="mt-1">{spec.help.example}</p></section><section><h3 className="font-semibold">Treinamento</h3><ul className="list-disc pl-5 space-y-1 mt-1">{spec.help.train.map((s) => <li key={s}>{s}</li>)}</ul></section><Button onClick={train}>Concluí o treinamento</Button></div></Modal>}
  </>;
}

export function Tabs({ list, value, set }: { list: Opt[]; value: string; set: (k: string) => void }) {
  if (list.length < 2) return null;
  const move = (e: React.KeyboardEvent) => { const i = list.findIndex(([k]) => k === value), n = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : -9; if (n === -9) return; e.preventDefault(); const k = list[(n + list.length) % list.length][0]; set(k); document.getElementById('ops-tab-' + k)?.focus(); };
  return <div role="tablist" aria-label="Seções" onKeyDown={move} className="dk-seg dk-sections">{list.map(([k, l]) => <button key={k} id={'ops-tab-' + k} role="tab" aria-selected={k === value} tabIndex={k === value ? 0 : -1} aria-controls="ops-panel" onClick={() => set(k)}>{l}</button>)}</div>;
}

export function OpsPage({ spec }: { spec: AreaSpec }) {
  const t = useTenant(), x = useMemo(() => tools(t.tenant.timezone), [t.tenant.timezone]), base = useOps(spec.area), dlg = useDialog(spec, base), ops: Ops = { ...base, open: dlg.open };
  const lists = (spec.lists || []).filter((l) => !l.when || (base.view && l.when(base.view))), [tab, setTab] = useState(lists[0]?.k || ''), cur = lists.find((l) => l.k === tab) || lists[0];
  return <div className="dk-page"><Header spec={spec} ops={base} />
    {base.error ? <Alert tone="danger">{base.error} <button className="underline min-h-11" onClick={() => void base.reload()}>Tentar novamente</button></Alert> : !base.view ? <Spinner /> : <>
      {spec.top?.(base.view, x, ops)}<Tabs list={lists.map((l) => [l.k, l.l])} value={cur?.k || ''} set={setTab} />{cur && <div id="ops-panel" role={lists.length > 1 ? 'tabpanel' : undefined} aria-labelledby={lists.length > 1 ? 'ops-tab-' + cur.k : undefined}><List key={cur.k} spec={cur} view={base.view} x={x} open={dlg.open} area={spec.area} /></div>}</>}
    {dlg.node}</div>;
}

export const CONTRACT: Record<string, [string, Tone]> = { contratado: ['Contratado', 'success'], nao_contratado: ['Não contratado', 'neutral'], vencido: ['Vencido', 'danger'], indisponivel: ['Em desenvolvimento', 'warning'] };
export function saveFile(name: string, body: BlobPart, type: string) { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([body], { type })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); }
/* Indicadores das áreas: para a administração, cada número abre o pop-up com leitura, decisão e registros em volta. ------- */
type Around = [ListSpec, Row, Tools];
const linesOf = ([spec, v, x]: Around) => ({ title: spec.l, rows: (spec.rows(v) || []).map((r) => ({ title: plainText(spec.title(r, v)) || spec.l, sub: ((spec.sub?.(r, x) || []).filter(Boolean) as string[]).slice(0, 2).join(' · '), tag: spec.badge?.(r, x)[0] as [string, string?] | undefined })) });
export { OpenCard };
export function Numbers({ list, label = 'Indicadores', around }: { list: [string, React.ReactNode][]; label?: string; around?: Around }) {
  const ready = useInsight();
  if (!ready) return <dl className="dk-numbers" aria-label={label}>{list.map(([l, v]) => <div key={l}><dt>{l}</dt><dd>{v}</dd></div>)}</dl>;
  return <div className="dk-numbers" role="group" aria-label={label}>{list.map(([l, v]) => <button key={l} type="button" data-insight="numero" aria-haspopup="dialog" onClick={(e) => void openNumber(e, l, v, { facts: list.filter(([k]) => k !== l), lines: around && linesOf(around) })}><span>{l}</span><strong>{v}</strong></button>)}</div>;
}
/** Métrica sem fonte é "Indisponível", nunca zero. */
const M: Record<string, [string, Tone]> = { ok: ['Normal', 'success'], atencao: ['Atenção', 'warning'], critico: ['Crítico', 'danger'], indisponivel: ['Indisponível', 'neutral'] };
const HEALTH: Record<string, NonNullable<InsightRequest['note']>['plan']> = {
  ok: { title: 'Nada a fazer agora', why: 'A última medida está dentro do esperado.', tone: 'success', steps: [] }, atencao: { title: 'Conferir antes que vire falha', why: 'A medida saiu do normal, mas ainda não parou o serviço.', tone: 'warning', steps: [{ label: 'Abrir alertas e plantão', to: 'areas?a=alertas' }] },
  critico: { title: 'Assumir o alerta', why: 'Alguém precisa responder por esta falha agora.', tone: 'danger', steps: [{ label: 'Abrir alertas e plantão', to: 'areas?a=alertas' }] }, indisponivel: { title: 'Confirmar no local', why: 'Sem informação não significa que está tudo bem.', tone: 'neutral', steps: [] },
};
export function Metrics({ list, x }: { list: Row[]; x: Tools }) {
  return <ul className="grid gap-4 grid-cols-1 sm:grid-cols-2 xl:grid-cols-3">{list.map((m) => <li key={m.key}><OpenCard className="h-full space-y-1" title={m.label} value={m.value == null ? undefined : `${Number(m.value).toLocaleString('pt-BR')} ${m.unit}`} tone={m.state === 'critico' ? 'danger' : m.state === 'atencao' ? 'warning' : 'neutral'} note={{ plan: HEALTH[m.state], calc: `${m.source}${m.at ? `, medido em ${x.when(m.at)}` : ''}.`, lines: { title: 'Outras medidas', rows: list.filter((o) => o.key !== m.key).map((o) => ({ title: o.label, sub: o.value == null ? 'Sem informação' : `${Number(o.value).toLocaleString('pt-BR')} ${o.unit}`, tag: M[o.state] })) } }}><div className="flex flex-wrap justify-between gap-2"><h3 className="text-sm font-semibold">{m.label}</h3><Badge tone={M[m.state][1]}>{M[m.state][0]}</Badge></div>{m.value == null ? <p className="text-lg text-muted">Sem informação</p> : <p className="text-2xl font-semibold">{Number(m.value).toLocaleString('pt-BR')} <span className="text-sm font-normal text-muted">{m.unit}</span></p>}<p className="text-xs text-muted">{m.source}{m.at ? ` · ${x.when(m.at)}` : ''}</p></OpenCard></li>)}</ul>;
}

/* Atalhos usados pelas áreas ----------------------------------------------------------------------------------------- */
export const opt = (rows?: Row[], id = 'id', name = 'name'): Opt[] => (rows || []).map((r) => [r[id], r[name]]);
export const units = (v: Row): Opt[] => opt(v.units);
export const team = (v: Row): Opt[] => opt(v.team);
export const unitField = (r = true): FieldSpec => ({ n: 'unit_id', l: 'Unidade', t: 'select', o: units, r, d: (v) => (v.units?.length === 1 ? v.units[0].id : undefined) });
export const reason = (l = 'Motivo', n = 'reason'): FieldSpec => ({ n, l, t: 'area', r: true, max: 300 });
export const attach: FieldSpec = { n: 'files', l: 'Anexos', t: 'files', h: 'Até 5 arquivos. As fotos perdem local e dados do aparelho.' };
const T: Record<string, Tone> = { ok: 'success', confirmada: 'success', aprovada: 'success', ativa: 'success', ativo: 'success', concluida: 'success', concluido: 'success', resolvido: 'success', em_atendimento: 'success', paga: 'success', publicado: 'success', conferida: 'success', disponivel: 'success', livre: 'success', dentro: 'success',
  aberta: 'warning', aberto: 'warning', pendente: 'warning', fila: 'warning', emprestado: 'warning', conferir: 'warning', atrasada: 'danger', vencida: 'danger', vencido: 'danger', divergente: 'danger', negada: 'danger', negado: 'danger', recusada: 'danger', perdido: 'danger', escalonada: 'danger', escalonado: 'danger', falha_final: 'danger', sem_confirmacao: 'danger', urgente: 'danger', critico: 'danger', atencao: 'warning', indisponivel: 'neutral' };
export const word = (s?: string | null) => { const x = String(s ?? '').replace(/_/g, ' '); const fix: Record<string, string> = { concluida: 'concluída', concluido: 'concluído', saida: 'saída', critico: 'crítico', atencao: 'atenção', disponivel: 'disponível', indisponivel: 'indisponível', 'sem confirmacao': 'sem confirmação', advertencia: 'advertência', reuniao: 'reunião', ocorrencia: 'ocorrência', 'em analise': 'em análise', manutencao: 'manutenção', espaco: 'espaço', acessivel: 'acessível', cartao: 'cartão', convencao: 'convenção', proprietario: 'proprietário', funcionario: 'funcionário', posicao: 'posição', violacao: 'violação', ordinario: 'ordinário', 'nao recebi': 'não recebi', 'nao e minha': 'não é minha', 'nao reconhecido': 'não reconhecido', 'nao lido': 'não lido', 'falha final': 'falha definitiva' }; const y = fix[x] || x; return y.charAt(0).toUpperCase() + y.slice(1); };
export const state = (s?: string | null): [string, Tone] => [word(s), T[String(s)] || 'neutral'];
