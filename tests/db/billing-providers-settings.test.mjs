// Meios de pagamento da assinatura controlados pela administração global.
// Padrão: só Asaas recebe. Owner e financeiro ligam/desligam com motivo e auditoria; suporte, auditor e síndico não.
// Sempre sobra um meio ligado. Link pronto de meio desligado não volta para o síndico.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb } from './harness.mjs';

async function setup() {
  const db = await createDb();
  await db.sql('update plans set published=true');
  db.setNow('2026-01-01T12:00:00Z');
  const sind = await db.createUser('sind@prov.invalid');
  const owner = await db.createUser('owner@prov.invalid');
  const finance = await db.createUser('fin@prov.invalid');
  const support = await db.createUser('sup@prov.invalid');
  const auditor = await db.createUser('aud@prov.invalid');
  await db.sql(`insert into platform_admins(user_id,role) values($1,'owner'),($2,'finance'),($3,'support'),($4,'auditor')`, [owner, finance, support, auditor]);
  const tenant = (await db.rpc(sind, 'provision_tenant', { p_request_id: crypto.randomUUID(), p_name: 'Cond Prov', p_slug: 'cond-prov',
    p_document: '12345678000190', p_timezone: 'America/Sao_Paulo', p_plan_code: 'profissional', p_cycle: 'monthly' })).tenant_id;
  db.setNow('2026-02-02T12:00:00Z');
  const order = await db.rpc(sind, 'prepare_checkout', { p_tenant: tenant });
  const set = (u, provider, enabled, isDefault, reason = 'Concentrar recebimentos no Asaas') =>
    db.rpc(u, 'platform_set_billing_provider', { p_provider: provider, p_enabled: enabled, p_default: isDefault, p_reason: reason });
  return { db, sind, owner, finance, support, auditor, tenant, order, set };
}

test('padrão: só Asaas recebe e é o padrão; síndico consegue ler a configuração', async () => {
  const s = await setup();
  try {
    assert.deepEqual(await s.db.rpc(s.sind, 'billing_provider_config', {}), { enabled: ['asaas'], default: 'asaas' });
  } finally { await s.db.raw.close(); }
});

test('owner e financeiro gerenciam com motivo e auditoria; suporte, auditor e síndico não', async () => {
  const s = await setup();
  try {
    for (const u of [s.support, s.auditor, s.sind]) await assert.rejects(s.set(u, 'infinitepay', true, false), /restrito|42501|permiss/i);
    await assert.rejects(s.set(s.owner, 'infinitepay', true, false, 'curto'), /motivo/i);
    assert.deepEqual(await s.set(s.finance, 'infinitepay', true, false), { enabled: ['asaas', 'infinitepay'], default: 'asaas' });
    assert.deepEqual(await s.set(s.owner, 'infinitepay', true, true), { enabled: ['asaas', 'infinitepay'], default: 'infinitepay' });
    const [a] = await s.db.sql(`select actor_id, data->>'reason' reason, data->'before'->>'default' antes, data->'after'->>'default' depois
      from audit_logs where action='platform.billing_provider' order by id desc limit 1`);
    assert.deepEqual([a.actor_id, a.reason, a.antes, a.depois], [s.owner, 'Concentrar recebimentos no Asaas', 'asaas', 'infinitepay']);
    const [ctx] = await s.db.as(s.auditor, `select public.platform_context()->'capabilities' ? 'billing_providers_manage' c`);
    assert.equal(ctx.c, false, 'auditor só vê');
  } finally { await s.db.raw.close(); }
});

test('nunca fica sem meio ligado; desligar o padrão passa o padrão para o outro', async () => {
  const s = await setup();
  try {
    await assert.rejects(s.set(s.owner, 'asaas', false, false), /pelo menos um/i);
    assert.deepEqual(await s.db.rpc(s.sind, 'billing_provider_config', {}), { enabled: ['asaas'], default: 'asaas' }, 'nada mudou');
    await s.set(s.owner, 'infinitepay', true, false);
    assert.equal((await s.set(s.owner, 'infinitepay', true, true)).default,'infinitepay');
    assert.equal((await s.set(s.owner, 'asaas', true, true)).default,'asaas');
    assert.deepEqual(await s.set(s.owner, 'asaas', false, false), { enabled: ['infinitepay'], default: 'infinitepay' });
    await assert.rejects(s.set(s.owner, 'asaas', false, true), /desligado não pode ser o padrão/i);
  } finally { await s.db.raw.close(); }
});

test('link pronto da InfinitePay com ela desligada: mantém a conciliação sem emitir segunda cobrança', async () => {
  const s = await setup();
  try {
    const [denied] = await s.db.service("select claim_checkout_provider($1,$2,'infinitepay') r", [s.order.order_id,crypto.randomUUID()]);
    assert.equal(denied.r.reason,'provider_disabled');
    await s.set(s.owner, 'infinitepay', true, false);
    const att = crypto.randomUUID();
    await s.db.service(`select claim_checkout_provider($1,$2,'infinitepay')`, [s.order.order_id, att]);
    await s.db.service(`select finish_checkout_provider($1,$2,'https://checkout.infinitepay.io/x/1','ready',null)`, [s.order.order_id, att]);
    // InfinitePay ligada: o mesmo link continua sendo reaproveitado (comportamento antigo).
    await s.set(s.owner, 'infinitepay', true, false);
    const [keep] = await s.db.service(`select claim_checkout_provider($1,$2,'asaas') r`, [s.order.order_id, crypto.randomUUID()]);
    assert.deepEqual([keep.r.reason, keep.r.provider], ['ready', 'infinitepay']);
    // Desligada: vínculo preservado, sem devolver URL nem criar nova cobrança.
    await s.set(s.owner, 'infinitepay', false, false);
    const [sw] = await s.db.service(`select claim_checkout_provider($1,$2,'asaas') r`, [s.order.order_id, crypto.randomUUID()]);
    assert.deepEqual(sw.r, {claimed:false, reason:'provider_locked'});
    const [o] = await s.db.sql('select payment_provider,link_state from billing_orders where id=$1',[s.order.order_id]);
    assert.deepEqual(o,{payment_provider:'infinitepay',link_state:'ready'});
    const [paid] = await s.db.service("select apply_verified_payment($1,'tx-old','slug',$2,$2,1,'pix',null) r",[s.order.order_nsu,s.order.amount_cents]);
    assert.equal(paid.r.result,'activated');
  } finally { await s.db.raw.close(); }
});

test('permissões das funções', async () => {
  const s = await setup();
  try {
    const [p] = await s.db.sql(`select has_function_privilege('anon','public.billing_provider_config()','execute') a,
      has_function_privilege('anon','public.platform_set_billing_provider(text,boolean,boolean,text)','execute') b,
      has_function_privilege('authenticated','public.claim_checkout_provider(uuid,uuid,text)','execute') c`);
    assert.deepEqual([p.a, p.b, p.c], [false, false, false]);
    await assert.rejects(s.db.as(s.sind, `select * from billing_provider_settings`), /permission denied/);
  } finally { await s.db.raw.close(); }
});
