// Entrega 75 · núcleo: capacidades novas nascem desligadas, dependem do contrato do condomínio e não mudam o que já existia.
import { world, item, denied, assert, E75, BASE, NEW } from './ops-fixture.mjs';

item('PP-01', 'as 20 capacidades novas nascem desligadas, recusam no servidor e a pausa com a tela aberta nega sem apagar histórico', async () => {
  const w = await world({ modules: [...BASE, ...NEW] }); const { db, A, B, sindA, porA, morA, view } = w;
  const rows = await db.sql('select key, default_on, available from module_catalog where key = any($1)', [E75]);
  assert.equal(rows.length, 20); assert.ok(rows.every((r) => !r.default_on && r.available));
  for (const m of E75) for (const T of [A, B]) assert.equal((await w.one('select app.module_enabled($1,$2) ok', [T, m])).ok, false, m);
  const areas = await db.sql('select area, module_key, audience from app.ops_areas where module_key = any($1)', [E75]);
  for (const a of areas) await denied(view(a.audience === 'admin' ? sindA : porA, a.area), /não contratado/);
  // Contratar em A não liga em B; pausar nega na RPC; retomar devolve o acesso.
  for (const a of areas) {
    await w.setModule(A, a.module_key, true);
    const who = a.audience === 'admin' ? sindA : porA;
    await view(who, a.area);
    await denied(view(w.sindB, a.area, {}, B), /não contratado/);
    await denied(view(who, a.area, {}, B));
    if (a.audience !== 'member') await denied(view(morA, a.area));
    await db.rpc(sindA, 'module_configure', { p_tenant: A, p_module: a.module_key, p_paused: true, p_reason: 'Ensaio de pausa' });
    await denied(view(who, a.area), /não contratado|pausad/);
    await db.rpc(sindA, 'module_configure', { p_tenant: A, p_module: a.module_key, p_paused: false });
    await view(who, a.area);
  }
});
item('PP-05', 'tabelas e funções da entrega 75 não ficam abertas a anon nem a authenticated', async () => {
  const { db } = await world({ modules: [] });
  const open = await db.sql(`select c.relname, c.relrowsecurity rls, has_table_privilege('anon', c.oid, 'select') a, has_table_privilege('authenticated', c.oid, 'select, insert, update, delete') b
    from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and c.relname like 'e75\\_%'`);
  assert.deepEqual(open.filter((t) => !t.rls || t.a || t.b), []);
  const fn = await db.sql(`select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace join app.ops_areas a on p.proname in (a.area || '_view', a.area || '_do')
    where n.nspname = 'app' and a.module_key = any($1) and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))`, [E75]);
  assert.deepEqual(fn, []);
});
