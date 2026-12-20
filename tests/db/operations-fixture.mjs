import { createHash } from 'node:crypto';
import { createDb } from './harness.mjs';

const uuid = () => crypto.randomUUID();
const sha = (s) => createHash('sha256').update(s).digest('hex');

export async function setup() {
  const db = await createDb();
  await db.sql('update plans set published = true');
  const owner = await db.createUser('owner@pp.invalid');
  await db.sql("insert into platform_admins (user_id, role) values ($1, 'owner')", [owner]);
  const sindA = await db.createUser('sa@pm.invalid'),
    sindB = await db.createUser('sb@pm.invalid');
  const prov = (u, slug, doc) =>
    db
      .rpc(u, 'provision_tenant', {
        p_request_id: uuid(),
        p_name: `Cond ${slug}`,
        p_slug: slug,
        p_document: doc,
        p_timezone: 'America/Sao_Paulo',
        p_plan_code: 'prime',
        p_cycle: 'monthly',
      })
      .then((r) => r.tenant_id);
  const A = await prov(sindA, 'pm-a', '11444777000161'),
    B = await prov(sindB, 'pm-b', '04252011000110');
  const unit = async (T) =>
    (await db.sql("insert into units (tenant_id, block, label) values ($1, 'A', '101') returning id", [T]))[0].id;
  const uA = await unit(A),
    uB = await unit(B);
  const member = async (T, role, email, u = null) => {
    const id = await db.createUser(email);
    await db.sql("insert into tenant_memberships (tenant_id, user_id, role, status) values ($1,$2,$3,'active')", [
      T,
      id,
      role,
    ]);
    if (u)
      await db.sql('insert into unit_memberships (tenant_id, unit_id, user_id) values ($1,$2,$3)', [T, u, id]);
    return id;
  };
  const porA = await member(A, 'porteiro', 'pa@pm.invalid'),
    porB = await member(B, 'porteiro', 'pb@pm.invalid');
  const morA = await member(A, 'morador', 'ma@pm.invalid', uA),
    morB = await member(B, 'morador', 'mb@pm.invalid', uB);
  // Como o PostgREST: claims com login recente (amr) para ações sensíveis.
  const asRecent = async (uid, sql, params = []) => {
    await db.raw.exec('begin');
    try {
      await db.raw.query(
        "select set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claims', $2, true)",
        [
          uid,
          JSON.stringify({ sub: uid, amr: [{ method: 'password', timestamp: Math.floor(Date.now() / 1000) }] }),
        ],
      );
      await db.raw.exec('set local role authenticated');
      const r = await db.raw.query(sql, params);
      await db.raw.exec('commit');
      return r.rows;
    } catch (e) {
      await db.raw.exec('rollback');
      throw e;
    }
  };
  const setModule = (T, key, on, reason = 'Contrato piloto assinado') =>
    db.rpc(owner, 'platform_module_set', { p_tenant: T, p_module: key, p_enabled: on, p_reason: reason });
  return { db, owner, sindA, sindB, A, B, uA, uB, porA, porB, morA, morB, asRecent, setModule };
}
