// Zero planos legados (migração para as faixas) e aparelhos em comodato (Admin Master, RLS, fotos, Termo e contrato).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb } from './harness.mjs';

const prov = (db, uid, slug, doc, plan, cycle = 'monthly') => db.rpc(uid, 'provision_tenant', { p_request_id: crypto.randomUUID(), p_name: `Cond ${slug}`, p_slug: slug,
  p_document: doc, p_timezone: 'America/Sao_Paulo', p_plan_code: plan, p_cycle: cycle }).then((r) => r.tenant_id);
const sub = (db, t) => db.sql('select s.*, p.code plan_code, np.code next_code from subscriptions s join plans p on p.id=s.plan_id left join plans np on np.id=s.next_plan_id where s.tenant_id=$1', [t]).then((r) => r[0]);
const units = (db, t, n) => db.sql("insert into units(tenant_id,label) select $1, 'U' || g from generate_series(1, $2::int) g", [t, n]);
const order = (db, t, status, extra = '') => db.sql(`insert into billing_orders(tenant_id,subscription_id,order_nsu,plan_id,price_id,cycle,amount_cents,snapshot,kind,status${extra ? ',' + extra.split('=')[0] : ''})
  select s.tenant_id, s.id, 'pp-' || replace(gen_random_uuid()::text,'-',''), s.plan_id, s.price_id, s.cycle, s.price_cents_snapshot, '{}'::jsonb, 'first_after_trial', $2${extra ? ',' + extra.split('=')[1] : ''}
  from subscriptions s where s.tenant_id=$1 returning id`, [t, status]).then((r) => r[0].id);

test('migração: assinaturas legadas vão para a faixa pelas unidades; pedidos não pagos cancelados; período pago preservado', async () => {
  const db = await createDb({ before: '20261216000400', legacyPlans: true });
  try {
    db.setNow('2026-12-16T12:00:00Z');
    await db.sql("update plans set published=true where code in ('essencial','profissional','prime')");
    const s1 = await db.createUser('s1@legado.invalid'), s2 = await db.createUser('s2@legado.invalid'), s3 = await db.createUser('s3@legado.invalid');
    const village = await prov(db, s1, 'village', '11444777000161', 'profissional', 'yearly');
    const milano = await prov(db, s2, 'milano', '11222333000181', 'profissional');
    const pago = await prov(db, s3, 'pago', '45723174000110', 'essencial');
    await units(db, village, 361); await units(db, milano, 40);
    await db.sql("update subscriptions set status='pending_payment', trial_ends_at='2026-12-09T13:28:00Z' where tenant_id in ($1,$2)", [village, milano]);
    const o1 = await order(db, village, 'pending'); await db.sql("update billing_orders set link_state='ambiguous', payment_provider='asaas' where id=$1", [o1]);
    const o2 = await order(db, milano, 'pending');
    // Período pago vigente + renovação com link já emitido: nada muda no período pago nem na cobrança emitida.
    await db.sql("update subscriptions set status='active', current_period_start=now() - interval '15 days', current_period_end=now() + interval '15 days' where tenant_id=$1", [pago]);
    await order(db, pago, 'paid');
    const o3 = await order(db, pago, 'pending'); await db.sql("update billing_orders set link_state='ready', checkout_url='https://pay.test/x' where id=$1", [o3]);
    await db.applyMigration('20261216000400_migrar_ativos_faixas.sql');
    const v = await sub(db, village), m = await sub(db, milano), p = await sub(db, pago);
    assert.deepEqual([v.plan_code, v.cycle, v.price_cents_snapshot, v.status], ['plano_400', 'yearly', 305800, 'pending_payment']);
    assert.deepEqual([m.plan_code, m.cycle, m.price_cents_snapshot], ['plano_100', 'monthly', 14990]);
    assert.deepEqual([p.plan_code, p.next_code, p.price_cents_snapshot], ['essencial', 'plano_100', 11900]);
    const st = Object.fromEntries((await db.sql('select id, status from billing_orders')).map((r) => [r.id, r.status]));
    assert.deepEqual([st[o1], st[o2], st[o3]], ['canceled', 'canceled', 'pending']);
    assert.equal((await db.sql("select count(*)::int n from billing_orders where status='paid'"))[0].n, 1);
    const ent = await db.sql('select (app.entitlements($1)).max_units, (app.entitlements($1)).ocr_monthly, (app.entitlements($1)).max_concierges', [village]);
    assert.deepEqual(ent[0], { max_units: 400, ocr_monthly: 4000, max_concierges: 2 });
    const audit = await db.sql("select data from audit_logs where action='subscription.legacy_migrated' and tenant_id=$1", [village]);
    assert.equal(audit[0].data.units, 361); assert.equal(audit[0].data.before_price_cents, 172300); assert.equal(audit[0].data.canceled_orders.length, 1);
    assert.equal((await db.sql("select count(*)::int n from notifications where kind='plan_reclassified' and tenant_id in ($1,$2)", [village, milano]))[0].n, 2);
    // Catálogo: legados fora de vez (nem com a flag de teste dá para contratar).
    assert.deepEqual((await db.sql("select bool_or(published) pub from plans where code in ('essencial','profissional','prime')"))[0], { pub: false });
    await assert.rejects(prov(db, await db.createUser('s4@legado.invalid'), 'novo-legado', '04252011000110', 'prime'), /Plano indisponível/);
    // Sem período pago, o próximo pedido sai com o valor da faixa.
    const next = await db.rpc(s1, 'prepare_proposal_billing', { p_tenant: village });
    assert.equal(next.amount_cents, 305800);
  } finally { await db.raw.close(); }
});

async function setup() {
  const db = await createDb();
  db.setNow('2026-12-16T12:00:00Z');
  const owner = await db.createUser('owner@comodato.invalid'), support = await db.createUser('support@comodato.invalid');
  const sindico = await db.createUser('sindico@comodato.invalid'), outro = await db.createUser('outro@comodato.invalid');
  await db.sql("insert into platform_admins(user_id,role) values($1,'owner'),($2,'support')", [owner, support]);
  const t = await prov(db, sindico, 'cond-comodato', '11444777000161', 'plano_100');
  const t2 = await prov(db, outro, 'cond-outro', '11222333000181', 'plano_200');
  const save = (who, data, device = null, tenant = t) => db.rpc(who, 'platform_comodato_save', { p_device: device, p_tenant: tenant, p_data: data, p_reason: 'Teste de cadastro' });
  return { db, owner, support, sindico, outro, t, t2, save };
}

test('comodato: só a plataforma (comodato_manage) grava; síndico lê o próprio aparelho sem link da Contratada; outro condomínio não vê', async () => {
  const s = await setup();
  try {
    await assert.rejects(s.save(s.sindico, { brand: 'Samsung', model: 'A15' }), /restrito/i);
    await assert.rejects(s.save(s.support, { brand: 'Samsung', model: 'A15' }), /restrito/i);
    const d = await s.save(s.owner, { brand: 'Samsung', model: 'Galaxy A15', accessories: ['Carregador', ' ', 'Capa'], market_value_cents: 129900 });
    assert.equal(d.status, 'aguardando_envio'); assert.deepEqual(d.accessories, ['Carregador', 'Capa']);
    await assert.rejects(s.save(s.owner, { imei1: '123' }, d.id), /15 dígitos/);
    await assert.rejects(s.save(s.owner, { status: 'entregue_ativo' }, d.id), /comodato_devices_id_ck|check/i); // entregue exige IMEI ou série
    const e = await s.save(s.owner, { imei1: '356938035643809', serial_number: 'R58X1', status: 'entregue_ativo', delivered_at: '2026-12-16T15:00:00Z' }, d.id);
    assert.equal(e.status, 'entregue_ativo'); assert.equal(e.imei1, '356938035643809');
    await s.db.sql("update comodato_devices set term_owner_url='https://assina.ae/dono', term_contractor_url='https://assina.ae/sind' where id=$1", [d.id]);
    // Síndico: sem acesso direto à tabela; RPC devolve o aparelho sem o link de assinatura da Contratada.
    assert.equal((await s.db.as(s.sindico, 'select count(*)::int n from comodato_devices'))[0].n, 0);
    const mine = await s.db.rpc(s.sindico, 'comodato_my_device', { p_tenant: s.t });
    assert.equal(mine.imei1, '356938035643809'); assert.equal(mine.term_owner_url, undefined); assert.equal(mine.term_contractor_url, 'https://assina.ae/sind');
    await assert.rejects(s.db.rpc(s.outro, 'comodato_my_device', { p_tenant: s.t }), /permiss|negad|restrit|acesso/i);
    await assert.rejects(s.db.rpc(s.outro, 'comodato_term_data', { p_device: d.id }), /permiss|negad|restrit|acesso/i);
    assert.equal((await s.db.rpc(s.sindico, 'comodato_term_data', { p_device: d.id })).device.model, 'Galaxy A15');
    await assert.rejects(s.db.as(s.sindico, "update comodato_devices set status='devolvido' where id=$1", [d.id]), /permission denied/);
    // Histórico e lista (plataforma; suporte só lê).
    const ev = await s.db.rpc(s.support, 'platform_comodato_events', { p_device: d.id });
    assert.deepEqual(ev.map((x) => x.action).reverse(), ['created', 'status_entregue_ativo']);
    assert.equal((await s.db.rpc(s.support, 'platform_comodato_list', { p_status: 'entregue_ativo', p_tenant: null })).length, 1);
    // Foto: caminho do mesmo condomínio/aparelho e objeto existente no bucket privado.
    const path = `${s.t}/${d.id}/entrega/1.jpg`;
    await assert.rejects(s.db.rpc(s.owner, 'platform_comodato_photo_add', { p_device: d.id, p_kind: 'entrega', p_path: path }), /Foto inválida/);
    await s.db.sql("insert into storage.objects(bucket_id,name) values ('comodato-devices',$1)", [path]);
    assert.deepEqual((await s.db.rpc(s.owner, 'platform_comodato_photo_add', { p_device: d.id, p_kind: 'entrega', p_path: path })).delivery_photos, [path]);
    await s.db.sql("insert into storage.objects(bucket_id,name) values ('comodato-devices',$1)", [`${s.t2}/${d.id}/entrega/2.jpg`]);
    await assert.rejects(s.db.rpc(s.owner, 'platform_comodato_photo_add', { p_device: d.id, p_kind: 'entrega', p_path: `${s.t2}/${d.id}/entrega/2.jpg` }), /Foto inválida/);
    // Termo: estado só pelo servidor; contrato recebe o aparelho vigente.
    await s.db.service("select public.comodato_term_sent($1,'docT1','pc','https://c','po','https://o','sindico@comodato.invalid')", [d.id]);
    assert.equal((await s.db.service("select public.comodato_term_by_document('docT1') id"))[0].id, d.id);
    await s.db.service("select public.comodato_term_state($1,'assinado','2026-12-16T16:00:00Z','x/termo.pdf')", [d.id]);
    assert.equal((await s.db.rpc(s.sindico, 'comodato_my_device', { p_tenant: s.t })).term_status, 'assinado');
    await assert.rejects(s.db.as(s.owner, "select public.comodato_term_state($1,'assinado')", [d.id]), /permission denied/);
    const cur = await s.db.sql("select jsonb_build_object('brand',c.brand,'imei1',c.imei1) j from app.comodato_current($1) c where c.id is not null", [s.t]);
    assert.deepEqual(cur[0].j, { brand: 'Samsung', imei1: '356938035643809' });
    assert.match((await s.db.sql("select pg_get_functiondef('public.contract_fill_data(uuid)'::regprocedure) d"))[0].d, /comodato_device/);
    assert.deepEqual(await s.db.sql("select c.id from app.comodato_current($1) c where c.id is not null", [s.t2]), []);
  } finally { await s.db.raw.close(); }
});
