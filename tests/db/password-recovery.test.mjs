// Limite da recuperação de senha (só servidor): por e-mail e por IP, origem administrativa com limite próprio.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb } from './harness.mjs';

test('password_recovery_allow: 3 por e-mail/hora (morador), 10 por IP, administração 5; só service_role', async () => {
  const db = await createDb();
  try {
    const h = (c) => c.repeat(64);
    const allow = (e, ip, src = 'self') => db.service('select public.password_recovery_allow($1,$2,$3) ok', [e, ip, src]).then((r) => r[0].ok);
    for (let i = 0; i < 3; i++) assert.equal(await allow(h('a'), h('1')), true);
    assert.equal(await allow(h('a'), h('1')), false, '4º pedido do mesmo e-mail');
    for (const c of 'bcde07') assert.equal(await allow(h(c), h('1')), true);
    assert.equal(await allow(h('9'), h('1')), true); // 10º do IP
    assert.equal(await allow(h('8'), h('1')), false, '11º pedido do mesmo IP');
    for (let i = 0; i < 6; i++) assert.equal(await allow(h('f'), h('2'), 'tenant_admin'), i < 5, `admin ${i}`);
    const u = await db.createUser('anon@rec.invalid');
    await assert.rejects(db.as(u, "select public.password_recovery_allow($1,$2,'self')", [h('c'), h('3')]), /permission denied/);
    await assert.rejects(db.as(u, 'select count(*) from app.password_recovery_requests'), /permission denied/);
  } finally { await db.raw.close(); }
});
