/** Simulação de A1 a A4 na demonstração. Vive na aba (sessionStorage), para o pedido do morador aparecer na portaria ao trocar de perfil. */
import { nowIso, STORAGE, store, type Pkg } from '../store';
import { HANDLERS, myUnits, unitText, WAITING } from '../rpc';
import type { AreaSim, AreaView, SimHandler } from './types';

type R = Record<string, any>;
interface Mem { receipts: R[]; etas: R[]; rechecks: R[]; alerts: R[]; hits: R[]; checks: R[] }
const fail = (m: string): never => { throw new Error(m); }, MIN = 60e3, ago = (ms: number) => new Date(Date.now() - ms).toISOString(), norm = (s: unknown) => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const staff = () => store.user.role !== 'morador', me = () => store.user.full_name;
const example = (): Mem => ({ etas: [], rechecks: [], hits: [], checks: [], alerts: [{ id: 'demo-pre-aviso', user: '00000000-0000-4000-8000-000000000020', unit_id: '00000000-0000-4000-8000-000000000001', code: 'DM77788845BR', label: 'Tênis', state: 'ativo', created_at: ago(26 * 60 * MIN), expires_at: new Date(Date.now() + 29 * 1440 * MIN).toISOString() }],
  receipts: [{ id: 'demo-recibo', batch_id: null, code: 'L4C1A09B7E2', version: 1, state: 'divergente', declared: 20, physical: 19, conditions: ['embalagem_avariada'], issued_at: ago(4 * 60 * MIN), updated_at: ago(4 * 60 * MIN), by: 'José Santos', courier: 'Lia - Mercado Livre', counts: { photos: 20, identified: 18, repeated: 1, repeated_open: 0, review: 1, reading: 0, removed: 0 }, versions: [{ version: 1, outcome: 'emissao', declared: 20, physical: 19, note: null, by: 'José Santos', at: ago(4 * 60 * MIN) }] }] });
const mem = (): Mem => ((store.s as any).e75Encomendas ??= example());

/* A1 */
const batchCounts = (id: string) => { const s: R = HANDLERS.batch_status({ p_batch: id }), own = new Set(s.items.map((i: R) => i.package_id).filter(Boolean)), dup = (i: R) => i.reason === 'possible_duplicate' && ['review', 'discarded'].includes(i.status) && own.has(i.ocr?.duplicateOf), n = (f: (i: R) => boolean) => s.items.filter(f).length;
  return { photos: s.total, identified: s.counts.done, repeated: n(dup), repeated_open: n((i) => dup(i) && i.status === 'review'), review: n((i) => ['review', 'error'].includes(i.status) && !dup(i)), reading: s.counts.queued + s.counts.reading, removed: n((i) => i.status === 'discarded' && !dup(i)) }; };
const safeCounts = (r: R) => { try { return r.batch_id ? batchCounts(r.batch_id) : r.counts; } catch { return r.counts; } };
const receiptJson = (r: R): R => { const now = safeCounts(r), used = now.identified + now.review + now.reading, missing = Math.max(r.declared - r.physical, 0), extra = Math.max(r.physical - r.declared, 0);
  return { ...r, custody: r.physical, missing, extra, now, without_photo: Math.max(r.physical - used, 0), over: Math.max(used - r.physical, 0), versions: [...r.versions].reverse(),
    public: { code: r.code, version: r.version, condo: 'Jardins Prime', issued_at: r.issued_at, updated_at: r.updated_at, declared: r.declared, received: r.physical, missing, extra, photos: r.counts.photos, repeated: r.counts.repeated, review: r.counts.review, reading: r.counts.reading, conditions: r.conditions, state: r.state } }; };
const num = (v: unknown) => { const n = Number(v); return v === '' || v == null || !Number.isInteger(n) || n < 0 || n > 500 ? fail('Informe o total declarado e os volumes que você contou.') : n; };

/* A2 */
const ref = (p: Pkg) => p.ref, shelf = (p: Pkg) => { const s = STORAGE.find((x) => x.id === p.storage_location_id); return s ? `${s.rack} › ${s.shelf}` : null; }, order = (p: Pkg) => STORAGE.find((x) => x.id === p.storage_location_id)?.sort_order ?? 99;
const free = (p?: Pkg) => !!p && WAITING.includes(p.status) && !p.rejected_at && store.released(p);
/** Mesmo efeito dos gatilhos e da rotina do banco: tira o que saiu da portaria e vence o que passou do prazo. */
function settle() {
  const m = mem(), close = (e: R, state: string, why: string) => { const out = e.items.filter((i: R) => i.prepared && WAITING.includes(store.pkg(i.id)?.status || '')); e.state = state; e.items = []; e.closed_at = nowIso(); if (out.length) m.rechecks.push({ id: e.id, title: 'Reconferir local de guarda', why, at: nowIso(), due_at: new Date(Date.now() + 60 * MIN).toISOString(), packages: out.map((i: R) => i.id) }); };
  for (const e of m.etas.filter((x) => !x.closed_at)) {
    for (const i of [...e.items]) { const p = store.pkg(i.id); if (p && WAITING.includes(p.status) && !p.rejected_at && p.unit_id === e.unit_id) continue; e.items = e.items.filter((x: R) => x !== i); if (p?.status === 'RETIRADA') e.picked = true; else if (i.prepared && p && WAITING.includes(p.status)) m.rechecks.push({ id: `${e.id}:${i.id}`, title: 'Reconferir local de guarda', why: 'A encomenda saiu do pedido.', at: nowIso(), due_at: new Date(Date.now() + 60 * MIN).toISOString(), packages: [i.id] }); }
    if (!e.items.length) close(e, e.picked ? 'concluido' : 'cancelado', 'Pedido concluído.'); else if (e.expires_at <= nowIso()) close(e, 'expirado', 'Prazo encerrado sem retirada.');
  }
  store.save(); return m;
}
const open = (m: Mem) => m.etas.filter((e) => !e.closed_at);

export const VIEW: Record<string, AreaView> = {
  batch_receipt: (a) => {
    if (!staff()) fail('Sem permissão para esta área.'); const m = mem();
    if (a.batch_id) { const r = m.receipts.find((x) => x.batch_id === a.batch_id), s: R = HANDLERS.batch_status({ p_batch: a.batch_id }); return { batch: { id: s.id, status: s.status, counts: batchCounts(s.id) }, receipt: r ? receiptJson(r) : null }; }
    const vol = m.receipts.reduce((n, r) => n + r.physical, 0), gaps = m.receipts.reduce((n, r) => n + Math.abs(r.versions[0].declared - r.versions[0].physical), 0);
    return { waiting: (HANDLERS.batch_list({}) as R[]).filter((b) => !m.receipts.some((r) => r.batch_id === b.id)).map((b) => ({ id: b.id, courier: b.courier, carrier: null, at: b.created_at, counts: batchCounts(b.id) })), receipts: m.receipts.map(receiptJson).sort((x, y) => Number(y.state === 'divergente') - Number(x.state === 'divergente') || y.issued_at.localeCompare(x.issued_at)),
      stats: { receipts: m.receipts.length, volumes: vol, gaps, per_thousand: vol ? Math.round((gaps * 10000) / vol) / 10 : null, median_minutes: 6.5 } };
  },
  pickup_eta: () => {
    const m = settle();
    if (staff()) return { staff: true, queue: open(m).flatMap((e) => e.items.map((i: R) => { const p = store.pkg(i.id)!; return { id: p.id, eta_id: e.id, state: e.state, prepared: !!i.prepared, shelf: shelf(p), sort: order(p), ref: ref(p), carrier: p.carrier, unit: unitText(p.unit_id), eta_at: e.eta_at, expires_at: e.expires_at, accepted_by: e.by || null, post: null }; })).sort((x, y) => x.sort - y.sort),
      rechecks: m.rechecks.map(({ packages, ...r }) => ({ ...r, volumes: packages.map((id: string) => { const p = store.pkg(id)!; return { ref: ref(p), shelf: shelf(p) }; }) })), stats: { total: 14 + m.etas.length, picked: 11 + m.etas.filter((e) => e.state === 'concluido').length, gave_up: 2 + m.etas.filter((e) => e.state === 'desistiu').length, expired: 1 + m.etas.filter((e) => e.state === 'expirado').length, median_minutes: 9 } };
    const mine = open(m).filter((e) => myUnits().includes(e.unit_id)), busy = new Set(mine.flatMap((e) => e.items.map((i: R) => i.id)));
    return { staff: false, requests: mine.map((e) => ({ id: e.id, unit_id: e.unit_id, unit: unitText(e.unit_id), state: e.state, eta_at: e.eta_at, expires_at: e.expires_at, ready: e.items.every((i: R) => i.prepared), packages: e.items.map((i: R) => i.id), refs: e.items.map((i: R) => ref(store.pkg(i.id)!)).join(', ') })),
      available: store.s.packages.filter((p) => myUnits().includes(p.unit_id!) && free(p) && !busy.has(p.id)).map((p) => ({ id: p.id, name: `${ref(p)} · ${p.carrier}`, unit: unitText(p.unit_id) })) };
  },
  label_check: () => {
    if (!staff()) fail('Sem permissão para esta área.'); const c = mem().checks, of = (k: string, a: number, b: number) => { const l = c.map((x) => Number(x[k])).filter((x) => x > 0).sort((x, y) => x - y); return { n: l.length + 40, p50: l[Math.floor(l.length / 2)] ?? a, p95: l[Math.floor(l.length * 0.95)] ?? b }; }, bad = c.filter((x) => x.issues.length).length;
    const batches = [...new Set(c.map((x) => x.batch_id))].map((id) => { const l = c.filter((x) => x.batch_id === id), n = (k: string) => l.filter((x) => x.issues.includes(k)).length; return { id, courier: 'Lote desta demonstração', at: l[0].at, photos: l.length, blur: n('sem_nitidez'), cut: n('cortada'), glare: n('reflexo'), repeated: n('repetida') }; });
    return { summary: { photos: 40 + c.length, flagged: 6 + bad, flagged_doubt: 5, flagged_done: 6, clean_doubt: 3, clean_done: 34, repeated: 1 + c.filter((x) => x.issues.includes('repetida')).length, repeated_confirmed: 1, coded: 28, reviews_per_thousand: 200, paid_per_thousand: 1000 },
      times: [['conferencia', 'Conferência no aparelho', of('ms_check', 45, 160)], ['preparo', 'Do toque à foto pronta', of('ms_prepare', 310, 620)], ['fila', 'Espera para enviar', of('ms_queue', 20, 900)], ['envio', 'Envio da foto', of('ms_upload', 850, 3100)], ['servidor', 'Espera no servidor', { n: 40, p50: 900, p95: 4200 }], ['motor', 'Leitura da etiqueta', { n: 40, p50: 2700, p95: 5200 }], ['total', 'Do toque à sugestão', { n: 40, p50: 21000, p95: 64000 }]].map(([id, label, x]) => ({ id, label, ...(x as R) })),
      batches: [...batches, { id: 'demo-lote', courier: 'Lia - Mercado Livre', at: ago(4 * 60 * MIN), photos: 20, blur: 2, cut: 1, glare: 0, repeated: 1 }] };
  },
  pre_alert: () => {
    const m = mem();
    if (staff()) return { staff: true, stats: { shown: 5 + m.hits.filter((h) => h.state === 'confira').length, conflicts: 1, confirmed: 4, wrong: 1, median_minutes: 3 }, reviews: (HANDLERS.batch_list({}) as R[]).flatMap((b) => (HANDLERS.batch_status({ p_batch: b.id }) as R).items.filter((i: R) => ['review', 'error'].includes(i.status)).map((i: R) => { const h = m.hits.find((x) => x.id === i.id); return { id: i.id, position: i.position, courier: b.courier, at: b.created_at, coded: norm(i.ocr?.trackingCode).length >= 8, state: h?.state ?? null, unit: h?.unit ?? null }; })) };
    return { staff: false, units: myUnits().map((id) => ({ id, name: unitText(id) })), alerts: m.alerts.filter((a) => a.user === store.userId).map(({ user, code, unit_id, ...a }) => { void user; return { ...a, last4: norm(code).slice(-4), unit: unitText(unit_id), state: a.state === 'ativo' && a.expires_at <= nowIso() ? 'vencido' : a.state }; }) };
  },
};

export const DO: Record<string, AreaSim> = {
  batch_receipt: (action, d, ctx) => {
    const m = mem();
    if (action === 'issue') {
      const declared = num(d.declared), physical = num(d.physical), conditions = [...(d.conditions || [])].sort(), had = m.receipts.find((r) => r.batch_id === d.batch_id);
      if (had) return had.declared === declared && had.physical === physical ? { ...receiptJson(had), repeated: true } : fail(`Este lote já tem o protocolo ${had.code}. Use Corrigir ou resolver.`);
      const s: R = HANDLERS.batch_status({ p_batch: d.batch_id }), at = nowIso(), r: R = { id: ctx.id, batch_id: d.batch_id, code: `L${ctx.id.replace(/-/g, '').slice(0, 10).toUpperCase()}`, version: 1, state: declared === physical ? 'conferido' : 'divergente', declared, physical, conditions, issued_at: at, updated_at: at, by: me(), courier: s.courier, counts: batchCounts(d.batch_id), versions: [{ version: 1, outcome: 'emissao', declared, physical, note: null, by: me(), at }] };
      m.receipts.unshift(r); store.save(); return receiptJson(r);
    }
    if (action === 'resolve') {
      const r = m.receipts.find((x) => x.id === d.id) || fail('Protocolo não encontrado.')!, k = d.outcome, declared = d.declared == null ? r.declared : num(d.declared), physical = d.physical == null ? r.physical : num(d.physical);
      if (Number(d.version) !== r.version) fail('Este protocolo mudou em outra tela. Confira a versão atual e tente de novo.');
      if ((k === 'chegou_depois' && physical <= r.physical) || (k === 'excesso_devolvido' && physical >= r.physical) || (k === 'declaracao_corrigida' && declared === r.declared) || (k === 'contagem_corrigida' && physical === r.physical) || (k === 'falta_confirmada' && physical >= declared) || (k === 'excesso_confirmado' && physical <= declared)) fail('Os números não combinam com o motivo escolhido.');
      Object.assign(r, { declared, physical, version: r.version + 1, updated_at: nowIso(), counts: safeCounts(r), state: ['falta_confirmada', 'excesso_confirmado'].includes(k) || declared === physical ? 'resolvido' : 'divergente' }); r.versions.push({ version: r.version, outcome: k, declared, physical, note: d.note, by: me(), at: r.updated_at }); store.save(); return receiptJson(r);
    }
  },
  pickup_eta: (action, d, ctx) => {
    const m = settle(), no = 'Esta encomenda não está disponível para separar.', e = m.etas.find((x) => x.id === (d.eta_id || d.id) && !x.closed_at);
    if (action === 'request') {
      const list = ((d.packages || []) as string[]).map((id) => store.pkg(id)), unit = list[0]?.unit_id; if (!list.length || !unit || list.some((p) => !free(p) || p!.unit_id !== unit) || !myUnits().includes(unit)) fail(no);
      let x = open(m).find((y) => y.unit_id === unit); const joined = !!x, min = Number(d.minutes || 10);
      if (!x) m.etas.push(x = { id: ctx.id, unit_id: unit, state: 'pedido', created_at: nowIso(), eta_at: new Date(Date.now() + min * MIN).toISOString(), expires_at: new Date(Date.now() + (min + 10) * MIN).toISOString(), items: [] });
      for (const p of list) if (!x.items.some((i: R) => i.id === p!.id)) x.items.push({ id: p!.id, prepared: false }); store.save(); return { id: x.id, state: x.state, eta_at: x.eta_at, expires_at: x.expires_at, joined };
    }
    if (action === 'recheck') { if (String(d.note || '').trim().length < 4) fail('O que foi conferido: informe de 4 a 300 caracteres.'); m.rechecks = m.rechecks.filter((r) => r.id !== d.id); store.save(); return { id: d.id, state: 'conferida' }; }
    if (!e) return fail('Este pedido já foi encerrado ou venceu.');
    if (action === 'give_up') { const out = e.items.filter((i: R) => i.prepared).map((i: R) => i.id); Object.assign(e, { state: 'desistiu', closed_at: nowIso(), items: [] }); if (out.length) m.rechecks.push({ id: e.id, title: 'Reconferir local de guarda', why: 'O morador desistiu.', at: nowIso(), due_at: new Date(Date.now() + 60 * MIN).toISOString(), packages: out }); store.save(); return { id: e.id, state: 'desistiu' }; }
    if (action === 'accept' && e.state === 'aceito') fail(`Pedido já aceito por ${e.by}.`);
    if (e.state === 'pedido') Object.assign(e, { state: 'aceito', by: me() });
    if (action === 'prepare') { const i = e.items.find((x: R) => x.id === d.id) || fail('Este volume saiu do pedido. Deixe-o no local de guarda.'); i.prepared = true; }
    store.save(); return { id: e.id, state: 'aceito' };
  },
  label_check: (_, d) => { const m = mem(), s: R = HANDLERS.batch_status({ p_batch: d.batch_id }), pos = (id: string) => s.items.find((i: R) => i.id === id)?.position;
    for (const x of d.items || []) if (!m.checks.some((c) => c.item_id === x.item_id)) { const same = m.checks.find((c) => c.batch_id === d.batch_id && x.code && c.code === x.code); const { code, shape, ...n } = x; void shape; m.checks.push({ ...n, code, batch_id: d.batch_id, at: nowIso(), issues: [...x.issues, ...(same ? ['repetida'] : [])], of: same ? pos(same.item_id) : null }); }
    store.save(); return { id: d.batch_id, state: 'observado', saved: (d.items || []).length, repeated: m.checks.filter((c) => c.batch_id === d.batch_id && c.of).map((c) => ({ position: pos(c.item_id), of: c.of, by: 'codigo' })) }; },
  pre_alert: (action, d, ctx) => {
    const m = mem();
    if (action === 'add') { const code = norm(d.code); if (code.length < 8 || code.length > 40 || !/\d/.test(code)) fail('Confira o rastreio: use de 8 a 40 letras e números.'); if (!myUnits().includes(d.unit_id)) fail('Sem vínculo ativo com esta unidade.'); let a = m.alerts.find((x) => x.user === store.userId && x.unit_id === d.unit_id && x.code === code && x.state === 'ativo'); if (!a) m.alerts.unshift(a = { id: ctx.id, user: store.userId, unit_id: d.unit_id, code, label: d.label || null, state: 'ativo', created_at: nowIso(), expires_at: new Date(Date.now() + Number(d.days || 30) * 1440 * MIN).toISOString() }); store.save(); return { id: a.id, state: 'ativo', last4: code.slice(-4), expires_at: a.expires_at }; }
    if (action === 'remove') { const a = m.alerts.find((x) => x.id === d.id && x.user === store.userId && x.state === 'ativo') || fail('Pré-aviso não encontrado ou já encerrado.')!; a.state = 'retirado'; store.save(); return { id: a.id, state: 'retirado' }; }
    if (action === 'check') {
      const item = (HANDLERS.batch_list({}) as R[]).flatMap((b) => (HANDLERS.batch_status({ p_batch: b.id }) as R).items as R[]).find((i) => i.id === d.item_id); if (!item || !['review', 'error'].includes(item.status)) fail('A coincidência só aparece para um volume que já chegou e está em conferência.');
      const code = norm(d.code || item!.ocr?.trackingCode); if (code.length < 8) return { id: d.item_id, state: 'sem_codigo' };
      const units = [...new Set(m.alerts.filter((a) => a.state === 'ativo' && a.expires_at > nowIso() && a.code === code).map((a) => a.unit_id))], state = !units.length ? 'sem_coincidencia' : units.length > 1 ? 'conflito' : 'confira', unit = state === 'confira' ? unitText(units[0]) : undefined;
      if (units.length) { m.hits = m.hits.filter((h) => h.id !== d.item_id).concat({ id: d.item_id, state, unit }); store.save(); } return { id: d.item_id, state, ...(unit ? { unit } : {}) };
    }
  },
};
/** RPCs públicas próprias do grupo. */
export const RPC: Record<string, SimHandler> = {};
