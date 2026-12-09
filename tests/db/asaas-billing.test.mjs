import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb } from './harness.mjs';

async function setup() {
  const db = await createDb();
  await db.sql('update plans set published=true');
  await db.sql("update billing_provider_settings set enabled=true where provider='infinitepay'"); // Cenários de coexistência.
  db.setNow('2026-01-01T12:00:00Z');
  const admin = await db.createUser('owner@asaas.invalid');
  const tenant = (await db.rpc(admin, 'provision_tenant', {
    p_request_id: crypto.randomUUID(), p_name: 'Cond Asaas', p_slug: 'cond-asaas',
    p_document: '12345678000190', p_timezone: 'America/Sao_Paulo', p_plan_code: 'profissional', p_cycle: 'monthly',
  })).tenant_id;
  db.setNow('2026-02-02T12:00:00Z');
  const order = await db.rpc(admin, 'prepare_checkout', { p_tenant: tenant });
  return { db, admin, tenant, order };
}

test('Asaas ativa assinatura com valor conferido, idempotência e provedor registrado', async () => {
  const s = await setup();
  try {
    const attempt = crypto.randomUUID();
    const chk = '131ca662-56c8-4479-b5b3-fd61a413fce7';
    const [claimed] = await s.db.service("select claim_checkout_provider($1,$2,'asaas') r", [s.order.order_id, attempt]);
    assert.equal(claimed.r.claimed, true);
    assert.equal(claimed.r.provider, 'asaas');
    await s.db.service("select finish_checkout_provider($1,$2,'https://sandbox.asaas.com/checkoutSession/show/'||$3,'ready',$3)", [s.order.order_id, attempt, chk]);

    const [reuse] = await s.db.service("select claim_checkout_provider($1,$2,'infinitepay') r", [s.order.order_id, crypto.randomUUID()]);
    assert.equal(reuse.r.claimed, false);
    assert.equal(reuse.r.reason, 'ready');
    assert.equal(reuse.r.provider, 'asaas');

    const [wrongRail] = await s.db.service("select apply_verified_payment($1,'tx-infinite','slug',$2,$2,1,'pix',null) r", [s.order.order_nsu,s.order.amount_cents]);
    assert.equal(wrongRail.r.reason, 'provider_mismatch');
    const [core] = await s.db.sql("select has_function_privilege('service_role','public.apply_verified_payment_core(text,text,text,int,int,int,text,text)','EXECUTE') allowed");
    assert.equal(core.allowed, false);
    const [act] = await s.db.service("select apply_verified_asaas_payment($1,$2,'pay_123456',$3,'PIX') r", [chk, s.order.order_nsu, s.order.amount_cents]);
    assert.equal(act.r.result, 'activated');

    const [dup] = await s.db.service("select apply_verified_asaas_payment($1,$2,'pay_123456',$3,'PIX') r", [chk, s.order.order_nsu, s.order.amount_cents]);
    assert.equal(dup.r.result, 'duplicate_ignored');

    const [pay] = await s.db.sql('select payment_provider, verified_via, amount_cents from payments where order_id=$1', [s.order.order_id]);
    assert.equal(pay.payment_provider, 'asaas');
    assert.equal(pay.verified_via, 'asaas_payment');
    assert.equal(pay.amount_cents, s.order.amount_cents);
  } finally {
    await s.db.raw.close();
  }
});

test('Asaas bloqueia mistura de provedor, valor divergente e chamada sem service_role', async () => {
  const s = await setup();
  try {
    await assert.rejects(
      s.db.as(s.admin, "select apply_verified_asaas_payment('chk','nsu','pay_1',100,'PIX')"),
      /permission denied/,
    );
    const attempt = crypto.randomUUID();
    await s.db.service("select claim_checkout_provider($1,$2,'infinitepay')", [s.order.order_id, attempt]);
    const [locked] = await s.db.service("select claim_checkout_provider($1,$2,'asaas') r", [s.order.order_id, crypto.randomUUID()]);
    assert.equal(locked.r.claimed, false);
    assert.equal(locked.r.reason, 'provider_locked');

    await s.db.service("select finish_checkout_provider($1,$2,null,'failed',null)", [s.order.order_id, attempt]);
    const attempt2 = crypto.randomUUID();
    const chk = '356eb0c4-9eb7-4b7f-8a11-fd61a413fce7';
    const [unlocked] = await s.db.service("select claim_checkout_provider($1,$2,'asaas') r", [s.order.order_id, attempt2]);
    assert.equal(unlocked.r.claimed, true);
    await s.db.service("select finish_checkout_provider($1,$2,'https://sandbox.asaas.com/checkoutSession/show/'||$3,'ready',$3)", [s.order.order_id, attempt2, chk]);

    const [wrongCheckout] = await s.db.service("select apply_verified_asaas_payment('outro-chk',$1,'pay_wrong',$2,'PIX') r", [s.order.order_nsu, s.order.amount_cents]);
    assert.equal(wrongCheckout.r.result, 'review');
    assert.equal(wrongCheckout.r.reason, 'provider_mismatch');
    assert.equal((await s.db.sql('select id from payments')).length, 0);
  } finally {
    await s.db.raw.close();
  }
});

test('valor recebido no Asaas divergente não ativa a assinatura', async () => {
  const s = await setup();
  try {
    const attempt = crypto.randomUUID(), checkout = crypto.randomUUID();
    await s.db.service("select claim_checkout_provider($1,$2,'asaas')", [s.order.order_id,attempt]);
    await s.db.service("select finish_checkout_provider($1,$2,'https://sandbox.asaas.com/checkoutSession/show/'||$3,'ready',$3)", [s.order.order_id,attempt,checkout]);
    const [row] = await s.db.service("select apply_verified_asaas_payment($1,$2,'pay_minor',$3,'PIX') r", [checkout,s.order.order_nsu,s.order.amount_cents-1]);
    assert.deepEqual(row.r,{result:'review',reason:'amount_mismatch'});
    assert.equal((await s.db.sql('select id from payments')).length,0);
  } finally { await s.db.raw.close(); }
});

test('InfinitePay permanece idêntico para pedidos existentes e novos', async () => {
  const s = await setup();
  try {
    const attempt = crypto.randomUUID();
    await s.db.service('select claim_checkout_link($1,$2)', [s.order.order_id, attempt]);
    await s.db.service("select finish_checkout_link($1,$2,'https://checkout.infinitepay.io/x/abc','ready')", [s.order.order_id, attempt]);
    const [rec] = await s.db.service('select order_for_reconcile($1) r', [s.order.order_id]);
    assert.equal(rec.r.provider, 'infinitepay');
    const [paid] = await s.db.service("select apply_verified_payment($1,'tx-inf-1','slug-1',$2,$2,1,'pix',null) r", [s.order.order_nsu, s.order.amount_cents]);
    assert.equal(paid.r.result, 'activated');
    const [pay] = await s.db.sql('select payment_provider, verified_via from payments where order_id=$1', [s.order.order_id]);
    assert.equal(pay.payment_provider, 'infinitepay');
    assert.equal(pay.verified_via, 'payment_check');
  } finally {
    await s.db.raw.close();
  }
});
