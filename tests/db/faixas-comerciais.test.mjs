// Tabela por faixa de unidades: catálogo, venda nova só nas faixas, grandfathering dos planos antigos,
// serviços adicionais (pedido avulso que nunca toca a assinatura) e reenquadramento por unidades.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb } from './harness.mjs';

const TIERS = [[100, 14990], [200, 19990], [300, 24990], [400, 29990], [500, 34990], [600, 39990], [700, 44990], [800, 49990], [900, 54990], [1000, 59990]];
let docN = 0;
const DOCS = ['11444777000161', '11222333000181', '45723174000110', '04252011000110', '33000167000101', '60701190000104'];

async function setup({ legacyPlans = false } = {}) {
  const db = await createDb({ legacyPlans });
  db.setNow('2026-12-16T12:00:00Z');
  // Produção: planos antigos seguem publicados (assinantes atuais), só fora da venda.
  await db.sql("update plans set published=true where code in ('essencial','profissional','prime')");
  const sindico = await db.createUser(`sindico${docN}@faixa.invalid`);
  const provision = (plan, cycle = 'monthly', who = sindico) => db.rpc(who, 'provision_tenant', {
    p_request_id: crypto.randomUUID(), p_name: `Cond ${docN}`, p_slug: `cond-faixa-${docN}`, p_document: DOCS[docN++ % DOCS.length],
    p_timezone: 'America/Sao_Paulo', p_plan_code: plan, p_cycle: cycle,
  }).then((r) => r.tenant_id);
  const sub = (t) => db.sql('select s.*, p.code plan_code, np.code next_code from subscriptions s join plans p on p.id=s.plan_id left join plans np on np.id=s.next_plan_id where s.tenant_id=$1', [t]).then((r) => r[0]);
  const addUnits = (t, n, from = 1) => db.sql("insert into units(tenant_id,label) select $1, 'U' || g from generate_series($2::int, $3::int) g", [t, from, from + n - 1]);
  return { db, sindico, provision, sub, addUnits };
}

test('catálogo: 10 faixas com preços (5%/15%), franquias proporcionais e planos antigos fora da venda', async () => {
  const s = await setup();
  try {
    const rows = await s.db.sql(`select p.code, p.name, p.published, p.sellable, e.max_units, e.max_concierges, e.ocr_monthly, e.whatsapp_monthly,
      e.feature_ocr and e.feature_whatsapp and e.feature_totem and e.feature_reports_plus all_features,
      jsonb_object_agg(pr.cycle, pr.amount_cents) prices
      from plans p join plan_entitlements e on e.plan_id=p.id join plan_prices pr on pr.plan_id=p.id and pr.active
      where p.code ~ '^plano_' group by 1,2,3,4,5,6,7,8,9 order by e.max_units`);
    assert.equal(rows.length, 10);
    rows.forEach((r, i) => {
      const [n, m] = TIERS[i];
      assert.equal(r.code, `plano_${n}`); assert.equal(r.name, `PLANO ${n}`);
      assert.ok(r.published && r.sellable && r.all_features);
      assert.equal(r.max_units, n); assert.equal(r.max_concierges, Math.max(1, Math.floor(n / 200)));
      assert.equal(r.ocr_monthly, n * 10); assert.equal(r.whatsapp_monthly, n * 10);
      assert.deepEqual(r.prices, { monthly: m, quarterly: Math.floor(m * 3 * 0.95 / 100) * 100, yearly: Math.floor(m * 12 * 0.85 / 100) * 100 });
    });
    assert.equal(rows[3].max_concierges, 2); assert.equal(rows[3].ocr_monthly, 4000); // PLANO 400
    const legacy = await s.db.sql("select code, published, sellable from plans where code in ('essencial','profissional','prime') order by code");
    assert.deepEqual(legacy.map((r) => [r.code, r.published, r.sellable]), [['essencial', true, false], ['prime', true, false], ['profissional', true, false]]);
    const addons = await s.db.as(null, 'select code, pricing, amount_cents from addon_services order by sort_order');
    assert.deepEqual(addons.map((a) => [a.code, a.pricing, a.amount_cents]), [['implantacao_inicial', 'fixed', 25000], ['treinamento_presencial', 'fixed', 25000],
      ['personalizacao_sistema', 'quote', null], ['integracoes_externas', 'quote', null], ['migracao_dados', 'quote', null]]);
  } finally { await s.db.raw.close(); }
});

test('venda nova só nas faixas; plano antigo recusado no cadastro, na troca e no contrato', async () => {
  const s = await setup();
  try {
    await assert.rejects(s.provision('profissional'), /Plano indisponível/);
    const t = await s.provision('plano_400', 'yearly');
    const v = await s.sub(t);
    assert.equal(v.plan_code, 'plano_400'); assert.equal(v.price_cents_snapshot, 305800); assert.equal(v.status, 'trialing');
    await assert.rejects(s.db.rpc(s.sindico, 'change_plan', { p_tenant: t, p_plan_code: 'essencial', p_cycle: 'monthly' }), /Plano indisponível/);
    await assert.rejects(s.db.rpc(s.sindico, 'contract_quote', { p_tenant: t, p_plan_code: 'prime', p_cycle: 'monthly', p_proposal: null }), /Plano indisponível/);
    const q = await s.db.rpc(s.sindico, 'contract_quote', { p_tenant: t, p_plan_code: 'plano_400', p_cycle: 'monthly', p_proposal: null });
    assert.equal(q.terms.amount_cents, 29990); assert.equal(q.terms.limits.max_units, 400);
    assert.deepEqual(q.terms.addons.map((a) => [a.code, a.amount_cents, a.status]), [['implantacao_inicial', 25000, 'nao_contratado'], ['treinamento_presencial', 25000, 'nao_contratado']]);
  } finally { await s.db.raw.close(); }
});

test('grandfathering: assinatura em plano antigo mantém valor, pagamento e troca de ciclo', async () => {
  const s = await setup({ legacyPlans: true });
  try {
    const t = await s.provision('profissional', 'yearly');
    await s.db.sql("delete from app.config where key='test_legacy_plans'"); // a partir daqui, regra real de produção
    await s.db.sql("update subscriptions set status='pending_payment', trial_ends_at='2026-12-15T12:00:00Z' where tenant_id=$1", [t]);
    const before = await s.sub(t);
    assert.equal(before.price_cents_snapshot, 172300);
    assert.equal((await s.db.sql('select app.price_purchasable($1) ok', [before.price_id]))[0].ok, true);
    const q = await s.db.rpc(s.sindico, 'contract_quote', { p_tenant: t, p_plan_code: 'profissional', p_cycle: 'yearly', p_proposal: null });
    assert.equal(q.terms.price_kept, true); assert.equal(q.terms.amount_cents, 172300);
    const order = await s.db.rpc(s.sindico, 'prepare_proposal_billing', { p_tenant: t });
    assert.equal(order.amount_cents, 172300);
    await assert.rejects(s.db.rpc(s.sindico, 'change_plan', { p_tenant: t, p_plan_code: 'prime', p_cycle: 'yearly' }), /Plano indisponível/);
    const r = await s.db.rpc(s.sindico, 'change_plan', { p_tenant: t, p_plan_code: 'profissional', p_cycle: 'monthly' });
    assert.equal(r.effective, 'next_cycle');
    const after = await s.sub(t);
    assert.equal(after.price_cents_snapshot, 172300); assert.equal(after.plan_code, 'profissional');
    // Plano antigo não ganha reenquadramento automático nem cadastro além do limite.
    await s.addUnits(t, 400);
    await assert.rejects(s.addUnits(t, 1, 401), /Limite de 400 unidades/);
    assert.deepEqual(await s.db.service('select public.tier_reclassify_tick() r').then((x) => x[0].r), { reclassified: 0 });
  } finally { await s.db.raw.close(); }
});

test('serviços adicionais: total no servidor, pedido avulso, pagamento conferido sem tocar a assinatura', async () => {
  const s = await setup();
  try {
    const t = await s.provision('plano_100');
    const before = await s.sub(t);
    await assert.rejects(s.db.rpc(s.sindico, 'addon_order_prepare', { p_tenant: t, p_codes: ['migracao_dados'] }), /orçamento/);
    await assert.rejects(s.db.rpc(s.sindico, 'addon_order_prepare', { p_tenant: t, p_codes: [] }), /ao menos um/);
    const outsider = await s.db.createUser('outro@faixa.invalid');
    await assert.rejects(s.db.rpc(outsider, 'addon_order_prepare', { p_tenant: t, p_codes: ['implantacao_inicial'] }), /faturamento/);
    const one = await s.db.rpc(s.sindico, 'addon_order_prepare', { p_tenant: t, p_codes: ['implantacao_inicial'] });
    assert.equal(one.amount_cents, 25000);
    const both = await s.db.rpc(s.sindico, 'addon_order_prepare', { p_tenant: t, p_codes: ['treinamento_presencial', 'implantacao_inicial', 'implantacao_inicial'] });
    assert.equal(both.amount_cents, 50000); assert.equal(both.items.length, 2); assert.notEqual(both.order_id, one.order_id);
    const again = await s.db.rpc(s.sindico, 'addon_order_prepare', { p_tenant: t, p_codes: ['implantacao_inicial', 'treinamento_presencial'] });
    assert.equal(again.order_id, both.order_id); assert.equal(again.reused, true);
    assert.deepEqual((await s.db.sql('select status from addon_orders where tenant_id=$1 order by created_at', [t])).map((r) => r.status), ['canceled', 'pending']);
    // Link (servidor) e pagamento conferido.
    const attempt = crypto.randomUUID();
    assert.equal((await s.db.service('select public.addon_checkout_claim($1,$2) r', [both.order_id, attempt]))[0].r.claimed, true);
    assert.equal((await s.db.service("select public.addon_checkout_finish($1,$2,'ready','https://sandbox.asaas.com/checkoutSession/show?id=x','00000000-0000-4000-8000-00000000c0de') r", [both.order_id, attempt]))[0].r, true);
    const pay = (amount, id = 'pay_add1', checkout = '00000000-0000-4000-8000-00000000c0de') => s.db.service('select public.apply_verified_addon_payment($1,$2,$3,$4,$5) r', [checkout, both.order_nsu, id, amount, 'PIX']).then((x) => x[0].r);
    assert.equal((await pay(50000, 'pay_x', 'outro-checkout')).reason, 'provider_mismatch');
    await s.db.sql("update addon_orders set status='pending', review_reason=null where id=$1", [both.order_id]);
    assert.equal((await pay(49999, 'pay_low')).reason, 'amount_mismatch');
    await s.db.sql("update addon_orders set status='pending', review_reason=null where id=$1", [both.order_id]);
    assert.equal((await pay(50000)).result, 'paid');
    assert.equal((await pay(50000)).result, 'duplicate_ignored');
    const after = await s.sub(t);
    for (const k of ['status', 'plan_id', 'price_id', 'price_cents_snapshot', 'trial_ends_at', 'current_period_end', 'next_plan_id']) assert.deepEqual(after[k], before[k], k);
    assert.equal((await s.db.sql('select count(*)::int n from billing_orders where tenant_id=$1', [t]))[0].n, 0);
    assert.equal((await s.db.sql("select count(*)::int n from notification_jobs where tenant_id=$1 and event='addon_paid'", [t]))[0].n, 1);
    await assert.rejects(s.db.rpc(s.sindico, 'addon_order_prepare', { p_tenant: t, p_codes: ['implantacao_inicial'] }), /já foi contratado/);
    const q = await s.db.rpc(s.sindico, 'contract_quote', { p_tenant: t, p_plan_code: 'plano_100', p_cycle: 'monthly', p_proposal: null });
    assert.deepEqual(q.terms.addons.map((a) => a.status), ['contratado', 'contratado']);
    // Orçamento: registro + contato para o comercial, sem duplicar no mesmo dia.
    const r1 = await s.db.rpc(s.sindico, 'addon_interest_register', { p_tenant: t, p_codes: ['migracao_dados'], p_note: 'Planilha antiga' });
    const r2 = await s.db.rpc(s.sindico, 'addon_interest_register', { p_tenant: t, p_codes: ['migracao_dados'], p_note: null });
    assert.equal(r2.id, r1.id); assert.equal(r2.replayed, true);
    assert.equal((await s.db.sql("select count(*)::int n from contact_requests where source='adicionais:orcamento'"))[0].n, 1);
    await assert.rejects(s.db.as(s.sindico, "insert into addon_orders(tenant_id,order_nsu,items,amount_cents) values ($1,'ad-x','[{}]',1)", [t]), /permission denied/);
  } finally { await s.db.raw.close(); }
});

test('reenquadramento: faixa permite exceder; teste troca na hora; pago agenda próximo ciclo; acima de 1000 é orçamento', async () => {
  const s = await setup();
  try {
    const t = await s.provision('plano_100');
    await s.addUnits(t, 101); // antes: "Limite de 100 unidades"
    assert.deepEqual(await s.db.service('select public.tier_reclassify_tick() r').then((x) => x[0].r), { reclassified: 1 });
    let v = await s.sub(t);
    assert.equal(v.plan_code, 'plano_200'); assert.equal(v.price_cents_snapshot, 19990); assert.equal(v.next_plan_id, null);
    assert.deepEqual(await s.db.service('select public.tier_reclassify_tick() r').then((x) => x[0].r), { reclassified: 0 }); // idempotente
    // Período pago: agenda a faixa correta para o próximo ciclo; pedido emitido não muda.
    await s.db.sql("update subscriptions set status='active', current_period_start=now(), current_period_end=now()+interval '20 days' where tenant_id=$1", [t]);
    const [o] = await s.db.sql(`insert into billing_orders(tenant_id,subscription_id,order_nsu,plan_id,price_id,cycle,amount_cents,snapshot,kind)
      select s.tenant_id, s.id, 'pp-teste-faixa', s.plan_id, s.price_id, s.cycle, s.price_cents_snapshot, '{}'::jsonb, 'renewal' from subscriptions s where s.tenant_id=$1 returning id, amount_cents`, [t]);
    await s.addUnits(t, 150, 102); // 251 unidades
    assert.deepEqual(await s.db.service('select public.tier_reclassify_tick() r').then((x) => x[0].r), { reclassified: 1 });
    v = await s.sub(t);
    assert.equal(v.plan_code, 'plano_200'); assert.equal(v.price_cents_snapshot, 19990); assert.equal(v.next_code, 'plano_300');
    const [same] = await s.db.sql('select status, amount_cents from billing_orders where id=$1', [o.id]);
    assert.deepEqual(same, { status: 'pending', amount_cents: o.amount_cents });
    assert.equal((await s.db.sql("select count(*)::int n from notification_jobs where tenant_id=$1 and event='plan_reclassified'", [t]))[0].n, 2);
    assert.equal((await s.db.sql("select count(*)::int n from notifications where tenant_id=$1 and kind='plan_reclassified'", [t]))[0].n, 2);
    assert.equal((await s.db.sql("select count(*)::int n from audit_logs where tenant_id=$1 and action='subscription.tier_reclassified'", [t]))[0].n, 2);
    // Teto da maior faixa: 1.000 unidades; a 1.001ª exige orçamento.
    const big = await s.provision('plano_1000');
    await s.addUnits(big, 1000);
    await assert.rejects(s.addUnits(big, 1, 1001), /sob orçamento/);
  } finally { await s.db.raw.close(); }
});

test('contrato v1.2 (comodato): publica sobre a v1.1 sem alterá-la; termo registra mensalidade de tabela', async () => {
  const db = await createDb({ before: '20261216000300' });
  try {
    const v11 = (await db.sql("insert into legal_documents (kind, version, status, content_md, content_sha256, material_change, effective_from, published_at) values ('contrato_saas', '1.1', 'published', 'Contrato v1.1 de teste com texto suficiente.', '', false, now(), now()) returning id, content_sha256"))[0];
    await db.applyMigration('20261216000300_contrato_v1_2_comodato.sql');
    await db.applyMigration('20261216000300_contrato_v1_2_comodato.sql'); // idempotente
    const docs = await db.sql("select version, status, content_sha256, material_change, position('CLÁUSULA 7ª-A' in content_md) > 0 comodato from legal_documents where kind='contrato_saas' order by version");
    assert.deepEqual(docs.map((d) => [d.version, d.status]), [['1.1', 'archived'], ['1.2', 'published']]);
    assert.equal(docs[0].content_sha256, v11.content_sha256);
    assert.equal(docs[1].material_change, false); assert.equal(docs[1].comodato, true);
    db.setNow('2026-12-16T12:00:00Z');
    const sindico = await db.createUser('sindico-v12@faixa.invalid');
    const t = (await db.rpc(sindico, 'provision_tenant', { p_request_id: crypto.randomUUID(), p_name: 'Cond v12', p_slug: 'cond-v12',
      p_document: '11444777000161', p_timezone: 'America/Sao_Paulo', p_plan_code: 'plano_400', p_cycle: 'yearly' })).tenant_id;
    const q = await db.rpc(sindico, 'contract_quote', { p_tenant: t, p_plan_code: 'plano_400', p_cycle: 'yearly', p_proposal: null });
    assert.equal(q.document.version, '1.2');
    assert.equal(q.terms.amount_cents, 305800); assert.equal(q.terms.monthly_amount_cents, 29990);
  } finally { await db.raw.close(); }
});
