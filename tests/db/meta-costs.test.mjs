// Custo da Meta por condomínio: gravação só pelo servidor, leitura só com permissão de custos, erro preserva valores.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb } from './harness.mjs';

test('custos: papéis, substituição do período, falha sem perda, isolamento e franquia', async () => {
  const db = await createDb();
  try {
    await db.sql('update plans set published = true');
    const [owner, finance, support, auditor, adm] = await Promise.all(['owner', 'finance', 'support', 'auditor', 'sindico'].map((e) => db.createUser(`${e}@custos.invalid`)));
    await db.sql("insert into platform_admins(user_id,role) values($1,'owner'),($2,'finance'),($3,'support'),($4,'auditor')", [owner, finance, support, auditor]);
    const prov = async (slug, doc) => (await db.rpc(adm, 'provision_tenant', { p_request_id: crypto.randomUUID(), p_name: slug, p_slug: slug, p_document: doc,
      p_timezone: 'America/Sao_Paulo', p_plan_code: 'prime', p_cycle: 'monthly' })).tenant_id;
    const A = await prov('custo-a', '11444777000161');
    await db.sql("insert into app.meta_package_channels(tenant_id,phone_id,waba_id,display_phone,activated_at) values($1,'123456789','987654321','+55 11 3000-0626',now())", [A]);
    const due = () => db.service('select * from public.meta_costs_due()');
    const save = (rows, err = null, from = '2026-11-01') => db.service('select public.meta_costs_save($1,$2,$3::jsonb,$4)', [A, from, rows && JSON.stringify(rows), err]);
    const row = (day, volume, cost, category = 'UTILITY') => ({ day, category, pricing_type: 'REGULAR', volume, cost, currency: 'BRL' });
    const read = async (u = owner, m = '2026-12-10') => db.rpc(u, 'platform_meta_costs', { p_month: m });

    assert.deepEqual((await due()).map((r) => [r.tenant_id, r.waba_id]), [[A, '987654321']]);
    await save([row('2026-11-30', 10, 0.35), row('2026-12-15', 100, 3.5), row('2026-12-15', 5, null, 'SERVICE')]);
    assert.equal((await due()).length, 0, 'uma consulta por hora');
    let d = await read(), t = d.tenants[0];
    assert.equal(d.month, '2026-12-01'); assert.equal(d.tenants.length, 1); assert.equal(t.id, A);
    assert.deepEqual(t.rows.map((r) => [r.day, r.category, r.volume, r.cost]), [['2026-12-15', 'SERVICE', 5, null], ['2026-12-15', 'UTILITY', 100, 3.5]]);
    assert.deepEqual(t.previous, { BRL: 0.35 }); assert.equal(t.error, null); assert.ok(t.synced_at); assert.ok(Number.isInteger(t.quota_limit));

    await save([row('2026-12-15', 120, 4.2)], null, '2026-12-01'); // troca o período, preserva o mês fora dele
    t = (await read()).tenants[0]; assert.deepEqual(t.rows.map((r) => r.volume), [120]); assert.deepEqual(t.previous, { BRL: 0.35 });
    const ok = t.synced_at;
    await save(null, 'A Meta recusou a operação (HTTP 403, código 200).');
    t = (await read()).tenants[0]; assert.deepEqual(t.rows.map((r) => r.volume), [120], 'falha não apaga'); assert.match(t.error, /403/); assert.equal(t.synced_at, ok);
    await assert.rejects(save(null), /inválidos/);
    assert.equal((await read()).tenants[0].rows.length, 1, 'chamada inválida não apaga');

    for (const u of [finance, auditor]) assert.equal((await read(u)).tenants.length, 1);
    for (const u of [support, adm]) await assert.rejects(read(u), /restrito/);
    await assert.rejects(db.as(owner, 'select * from app.meta_cost_daily'), /permission denied/);
    for (const role of ['anon', 'authenticated']) for (const fn of ['meta_costs_due()', 'meta_costs_save(uuid,date,jsonb,text)'])
      assert.equal((await db.sql('select has_function_privilege($1,$2,\'execute\') ok', [role, `public.${fn}`]))[0].ok, false, `${role} ${fn}`);
    assert.equal((await db.sql("select has_function_privilege('anon','public.platform_meta_costs(date)','execute') ok"))[0].ok, false);
  } finally { await db.raw.close(); }
});
