// Confirmação de retirada sem WhatsApp, por condomínio: só esse aviso e só esse canal deixam de sair.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb } from './harness.mjs';

const MIG = '20261223000100_whatsapp_pickup_toggle.sql';
const EVENTS = ['package_received', 'package_reminder', 'package_picked_up'];

test('chave desliga só o WhatsApp da retirada e só no condomínio escolhido', async () => {
  const db = await createDb();
  try {
    await db.sql('update plans set published = true');
    const setup = async (slug, doc) => {
      const [adm, mor] = await Promise.all([`adm@${slug}.invalid`, `mor@${slug}.invalid`].map((e) => db.createUser(e)));
      const T = (await db.rpc(adm, 'provision_tenant', { p_request_id: crypto.randomUUID(), p_name: slug, p_slug: slug, p_document: doc,
        p_timezone: 'America/Sao_Paulo', p_plan_code: 'prime', p_cycle: 'monthly' })).tenant_id;
      await db.sql('update tenant_settings set resident_release_minutes=0 where tenant_id=$1', [T]); // Cenário de liberação imediata.
      const [{ id: unit }] = await db.as(adm, "insert into units(tenant_id,block,label) values($1,'A','1') returning id", [T]);
      const inv = await db.rpc(adm, 'create_invitation', { p_tenant: T, p_email: `mor@${slug}.invalid`, p_role: 'morador', p_unit: unit, p_permissions: '{}' });
      await db.rpc(mor, 'accept_invitation', { p_token: inv.token });
      await db.sql("update resident_contacts set phone='+5511999990000', notify_whatsapp=true, notify_email=true where tenant_id=$1", [T]);
      return { T, adm, mor, unit };
    };
    const a = await setup('economia', '11444777000161'), b = await setup('padrao', '11222333000181');
    let n = 0;
    // Canais enfileirados para cada evento de uma encomenda nova.
    const channels = async ({ T, adm, unit }) => {
      const p = await db.rpc(adm, 'receive_package', { p_tenant: T, p_idempotency_key: `eco-key-${++n}`, p_unit: unit, p_tracking: `BR${n}`, p_carrier: 'Correios', p_courier: 'Entregador Teste' });
      const out = {};
      for (const e of EVENTS) {
        await db.sql('select app.enqueue_package_notifications_ref(p, $2, $3) from packages p where id=$1', [p.id, e, e === 'package_reminder' ? `${p.id}:1` : p.id]);
        out[e] = (await db.sql("select channel from notification_jobs where event=$1 and payload->>'package_id'=$2 order by channel", [e, p.id])).map((r) => r.channel).join();
      }
      return { id: p.id, out };
    };
    const todos = { package_received: 'email,push,whatsapp', package_reminder: 'email,push,whatsapp', package_picked_up: 'email,push,whatsapp' };
    assert.deepEqual((await channels(a)).out, todos, 'padrão preserva os três canais');

    await db.sql('update tenant_settings set notify_whatsapp_pickup=false where tenant_id=$1', [a.T]);
    const off = await channels(a);
    assert.deepEqual(off.out, { ...todos, package_picked_up: 'email,push' });
    assert.equal((await db.as(a.mor, "select 1 from notifications where package_id=$1 and kind='package_picked_up'", [off.id])).length, 1, 'central do app mantém a confirmação');
    assert.deepEqual((await channels(b)).out, todos, 'outro condomínio não muda');

    await db.applyMigration(MIG); // reaplicar não muda a escolha nem duplica a regra
    assert.deepEqual((await channels(a)).out, { ...todos, package_picked_up: 'email,push' });
    await db.sql('update tenant_settings set notify_whatsapp_pickup=true where tenant_id=$1', [a.T]);
    assert.deepEqual((await channels(a)).out, todos, 'reversível');
  } finally { await db.raw.close(); }
});
