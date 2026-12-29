// Cenário fictício de X3, X4 e X6. ctx = o mesmo de seedOps (act, recent, u, p, emails, parcels, camera); db só no banco em memória.
import assert from 'node:assert/strict';

const DAY = (n) => new Date(Date.now() + n * 864e5 - 3 * 3600e3).toISOString().slice(0, 10);

export async function seed(ctx, step) {
  const { act, db } = ctx, s = (action, data) => act('sind', 'site_survey', action, data), t = (id, fn, capability, extra = {}) => s('test', { id, fn, capability, channel: 1, origin: 'bancada', protocol: 'rtsp', ...extra });
  await step('laudo', async () => {
    const nvr = (await s('item_add', { kind: 'gravador', label: 'Gravador da guarita', vendor: 'Marca Exemplo', model: 'NVR 16', firmware: '4.1.0', channels: 16, authorized: true })).id;
    const ctl = (await s('item_add', { kind: 'controle', label: 'Portão social', vendor: 'Marca Exemplo', model: 'CT 2', firmware: '1.3', authorized: true })).id;
    if (ctx.done?.mapa) await s('from_gateway', { authorized: true });
    await t(nvr, 'ao_vivo', 'continua', { note: 'Canal do hall, ensaio de uma hora.' }); await t(nvr, 'reproducao', 'nenhuma', { protocol: 'onvif_gravacao', pending: 'licenca' }); await t(nvr, 'ptz', 'nao_suportado'); await t(nvr, 'eventos', 'atraso', { protocol: 'onvif_eventos', pending: 'versao' });
    await t(nvr, 'rede', 'volta', { protocol: 'outro', drop_seconds: 90, back_seconds: 25, stale_shown: true }); await t(nvr, 'ao_vivo', 'continua', { channel: 2 }); await s('remap', { id: nvr, what: 'imagem', from: 2, to: 6 }); await t(ctl, 'atuacao', 'sensor', { protocol: 'simulador' });
    await s('promise', { id: nvr, functions: ['ao_vivo', 'reproducao'] }); await s('promise', { id: ctl, functions: ['atuacao'] }); await s('visit', { id: nvr, done: false, why: 'licenca' }); await s('visit', { id: ctl, done: true }); await s('issue', {}); return { nvr, ctl };
  });
  await step('resultado', async () => {
    const r = (action, data) => act('sind', 'rollout_results', action, data); await r('mark_save', { starts_on: DAY(-56), weeks: 4 });
    await r('baseline_save', { metric: 'espera', day_kind: 'util', shift: 'manha', samples: 48, p50: 41, p95: 90, source: 'Caderno da portaria, dois meses antes' }); await r('cost_save', { month: DAY(0).slice(0, 7), kind: 'internet', amount_cents: 14990, source: 'Fatura fictícia do provedor' });
    if (db) await db.sql("update tenants set created_at = now() - interval '57 days' where id = (select tenant_id from units where id = $1)", [ctx.u.a101]);
  });
  // Gateway ativo com a câmera da garagem parada: só no banco em memória, para a demonstração ter um incidente.
  await step('painel', async () => { if (db && ctx.done?.mapa) await db.sql("update device_telemetry set decoded_at = now() - interval '7 minutes', frozen_since = now() - interval '7 minutes' where device_id = $1", [ctx.done.mapa.c2]); await act('sind', 'continuity_board', 'check', {}); });
}

// Disputas em conexões independentes (PostgreSQL real): lista de [nome, async (w) => {...}], w = condo() de stack-world.mjs.
const settle = async (calls) => { const r = await Promise.allSettled(calls.map((f) => f())); return { ok: r.filter((x) => x.status === 'fulfilled').map((x) => x.value), no: r.filter((x) => x.status === 'rejected').map((x) => x.reason.message) }; };
export const DISPUTES = [
  ['X4 · conferências simultâneas abrem um chamado só', async (w) => {
    await w.sind.rpc('prime_task', { p_tenant: w.T, p_module: 'remote_operations', p_action: 'create', p_id: crypto.randomUUID(), p_text: 'Conferir interfone', p_urgent: false });
    const r = await settle(Array.from({ length: 6 }, () => () => w.act(w.sind, 'continuity_board', 'check'))); assert.equal(r.no.length, 0, r.no.join(' | ')); const v = await w.view(w.sind, 'continuity_board'); assert.equal(v.tickets.filter((t) => t.root === 'fila').length, 1);
    const id = v.tickets[0].id, k = await settle(Array.from({ length: 4 }, () => () => w.act(w.sind, 'continuity_board', 'take', { id }))); assert.equal(k.no.length, 0, 'a mesma pessoa em dois aparelhos assume uma vez'); assert.equal((await w.view(w.sind, 'continuity_board')).tickets[0].state, 'em_atendimento');
  }],
  ['X3 · ensaios simultâneos da mesma função e canal: um vigente; laudos com número próprio', async (w) => {
    const { id } = await w.act(w.sind, 'site_survey', 'item_add', { kind: 'gravador', label: 'Gravador', vendor: 'Marca', model: 'NVR', firmware: '1.0', authorized: true });
    const r = await settle(['continua', 'pausas', 'parada', 'continua'].map((capability) => () => w.act(w.sind, 'site_survey', 'test', { id, fn: 'ao_vivo', capability, channel: 1, origin: 'campo', protocol: 'rtsp', pending: 'versao' }))); assert.equal(r.no.length, 0, r.no.join(' | '));
    assert.equal((await w.view(w.sind, 'site_survey')).items[0].rows.filter((x) => x.fn === 'ao_vivo').length, 1); const e = await settle(Array.from({ length: 4 }, () => () => w.act(w.sind, 'site_survey', 'issue'))); assert.deepEqual(e.ok.map((x) => x.number).sort(), [1, 2, 3, 4]);
  }],
  ['X6 · mesmo custo gravado em dois aparelhos: um registro', async (w) => {
    const month = DAY(0).slice(0, 7), r = await settle([100, 200, 300].map((amount_cents) => () => w.act(w.sind, 'rollout_results', 'cost_save', { month, kind: 'internet', amount_cents, source: 'Fatura fictícia' }))); assert.equal(r.no.length, 0, r.no.join(' | '));
    assert.equal((await w.view(w.sind, 'rollout_results')).costs.items.filter((i) => i.kind === 'internet').length, 1);
  }],
];
