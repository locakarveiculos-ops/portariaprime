// Tabela PLANO 99 … PLANO 1000 só para novas contratações: cadastro → contrato → aceite → pedido com o mesmo nome e faixa
// da simulação; assinaturas anteriores, catálogo, preços, limites e contratos existentes intactos.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createDb } from './harness.mjs';
import { OFFERS, offerForUnits } from '../../api/_lib/commercial-tiers.ts';
import { parseDraft } from '../../src/lib/legal-text.ts';

const M1 = '20261224000100_faixas_novas_contratacoes.sql', M2 = '20261224000200_contrato_v1_3.sql';
const DOCS = ['11444777000161', '11222333000181', '45723174000110', '04252011000110', '33000167000101', '60701190000104'];
const catalog = (db) => db.sql(`select p.*, to_jsonb(e) ent, (select jsonb_agg(to_jsonb(x) order by x.cycle, x.version) from plan_prices x where x.plan_id=p.id) prices from plans p left join plan_entitlements e on e.plan_id=p.id order by p.code`);
let n = 0;
/** Cadastro real: rascunho com as unidades e ativação com o mesmo request_id. */
async function signup(db, units, plan, cycle = 'monthly') {
  const uid = await db.createUser(`sindico-novo${n}@faixa.invalid`);
  const d = await db.rpc(uid, 'onboarding_save', { p_step: 3, p_data: { name: `Cond ${n}`, slug: `cond-novo-${n}`, plan, cycle, units: String(units) } });
  const r = await db.rpc(uid, 'provision_tenant', { p_request_id: d.request_id, p_name: `Cond ${n}`, p_slug: `cond-novo-${n}`, p_document: DOCS[n++ % DOCS.length], p_timezone: 'America/Sao_Paulo', p_plan_code: plan, p_cycle: cycle });
  return { uid, t: r.tenant_id };
}
const quote = (db, uid, t, plan, cycle = 'monthly') => db.rpc(uid, 'contract_quote', { p_tenant: t, p_plan_code: plan, p_cycle: cycle, p_proposal: null });
const accept = (db, uid, t, plan, cycle, sha) => db.service(`select public.contract_accept($1,$2,$3,true,$4,$5,null,'Condomínio Teste','11444777000161','Pessoa Teste','52998224725','teste@exemplo.invalid','11999990000','Síndica','Eleita em assembleia',null,null) r`, [uid, t, sha, plan, cycle]).then((r) => r[0].r);

test('banco e site têm a mesma tabela em todas as quantidades de 1 a 1.000', async () => {
  const db = await createDb({ legacyPlans: false });
  try {
    const rows = await db.sql(`select g n, app.offer_code(g) code, app.tier_offer(app.offer_code(g), g) o from generate_series(-1, 1002) g order by g`);
    for (const { n: u, code, o } of rows) {
      const e = offerForUnits(u); assert.equal(code, e?.code ?? null, `${u}`);
      assert.deepEqual(o, e ? { name: e.name, min: e.min, max: e.max } : null, `${u}`);
    }
    for (const c of ['profissional', 'sob-medida', 'plano_150', 'plano_2000', null]) assert.equal((await db.sql('select app.tier_offer($1, 300) o', [c]))[0].o, null);
    assert.equal((await db.sql("select app.tier_offer('plano_400', null) o"))[0].o, null, 'contratação anterior não usa a tabela nova');
    for (const f of ["app.tier_offer('plano_400', 301)", 'app.offer_code(301)', "app.contract_document(gen_random_uuid(), null)"]) await assert.rejects(db.as(null, `select ${f}`), /permission denied/);
    assert.equal(OFFERS.length, 11);
  } finally { await db.raw.close(); }
});

test('nova contratação de ponta a ponta em cada faixa e ciclo: cadastro, contrato, aceite e pedido iguais à simulação', async () => {
  const db = await createDb({ legacyPlans: false, before: M1 });
  try {
    await db.sql("insert into legal_documents (kind, version, status, content_md, content_sha256, material_change, effective_from, published_at) values ('contrato_saas', '1.2', 'published', $1, '', false, now(), now())",
      [readFileSync('supabase/migrations/20261216000300_contrato_v1_2_comodato.sql', 'utf8').replace(/\r\n/g, '\n').split('$ctr$')[1]]);
    const before = await catalog(db);
    for (const m of [M1, M2, M1, M2]) await db.applyMigration(m); // idempotentes
    assert.deepEqual(await catalog(db), before, 'catálogo, preços e franquias intactos');
    db.setNow('2026-12-26T12:00:00Z');
    const md = parseDraft(readFileSync('docs/legal/contrato-saas.md', 'utf8')).body;
    for (const [units, name, min, max, code] of [[1, 'PLANO 99', 1, 99, 'plano_100'], [99, 'PLANO 99', 1, 99, 'plano_100'], [120, 'PLANO 100', 100, 199, 'plano_200'], [301, 'PLANO 300', 300, 399, 'plano_400'],
      [400, 'PLANO 400', 400, 499, 'plano_500'], [999, 'PLANO 900', 900, 999, 'plano_1000'], [1000, 'PLANO 1000', 1000, 1000, 'plano_1000']]) for (const cycle of units === 301 ? ['monthly', 'quarterly', 'yearly'] : ['monthly']) {
      await db.sql('delete from trial_eligibility');
      const { uid, t } = await signup(db, units, code, cycle), who = `${units} ${cycle}`;
      const [price] = await db.sql('select x.id, x.amount_cents from plan_prices x join plans p on p.id=x.plan_id where p.code=$1 and x.cycle=$2 and x.active', [code, cycle]);
      const [s] = await db.sql('select s.*, p.code from subscriptions s join plans p on p.id=s.plan_id where tenant_id=$1', [t]);
      assert.deepEqual([s.offer_units, s.code, s.price_cents_snapshot, s.price_id], [units, code, price.amount_cents, price.id], who);
      assert.equal((await db.rpc(uid, 'onboarding_state', {})).tenant.plan, name, who);
      const ov = await db.rpc(uid, 'subscription_overview', { p_tenant: t }); assert.deepEqual([ov.plan, ov.offer_units, ov.price_cents], [{ code, name }, max, price.amount_cents], who);
      const q = await quote(db, uid, t, code, cycle);
      assert.deepEqual([q.terms.plan_name, q.terms.plan_code, q.terms.limits.min_units, q.terms.limits.max_units, q.terms.amount_cents], [name, code, min, max, price.amount_cents], who);
      assert.equal(q.document.version, '1.3'); assert.equal(q.document.content_md.trim(), md.trim(), 'modelo publicado = docs/legal');
      const a = await accept(db, uid, t, code, cycle, q.document.sha256); assert.deepEqual(a.terms, q.terms, who); assert.equal(a.document_version, '1.3');
      const [o] = await db.sql("select (app.ensure_open_order_before_proposal(id, 'renewal', null)).* from subscriptions where tenant_id=$1", [t]);
      assert.deepEqual([o.snapshot.plan_name, o.snapshot.plan_code, o.amount_cents, o.plan_id, o.price_id], [name, code, price.amount_cents, s.plan_id, price.id], who);
    }
  } finally { await db.raw.close(); }
});

test('contratação anterior: nome, faixa, limite, contrato 1.2, pedido e reenquadramento iguais antes e depois', async () => {
  const db = await createDb({ legacyPlans: false, before: M1 });
  try {
    await db.sql("insert into legal_documents (kind, version, status, content_md, content_sha256, material_change, effective_from, published_at) values ('contrato_saas', '1.2', 'published', $1, '', false, now(), now())",
      [readFileSync('supabase/migrations/20261216000300_contrato_v1_2_comodato.sql', 'utf8').replace(/\r\n/g, '\n').split('$ctr$')[1]]);
    db.setNow('2026-12-20T12:00:00Z');
    const { uid, t } = await signup(db, 301, 'plano_400'), signed = await signup(db, 250, 'plano_300', 'yearly');
    const q0 = await quote(db, uid, t, 'plano_400'), ov0 = await db.rpc(uid, 'subscription_overview', { p_tenant: t });
    await accept(db, signed.uid, signed.t, 'plano_300', 'yearly', q0.document.sha256);
    const snap = () => db.sql(`select (select jsonb_agg(to_jsonb(s) - 'offer_units' order by id) from subscriptions s) subs, (select jsonb_agg(to_jsonb(a) order by id) from contract_acceptances a) acc, (select jsonb_agg(to_jsonb(b) order by id) from billing_orders b) orders`);
    const before = await snap();
    await db.applyMigration(M1); await db.applyMigration(M2);
    assert.deepEqual(await snap(), before, 'nenhuma assinatura, aceite ou pedido alterado');
    assert.equal((await db.sql('select count(*)::int n from subscriptions where offer_units is not null'))[0].n, 0);
    const q1 = await quote(db, uid, t, 'plano_400'), ov1 = await db.rpc(uid, 'subscription_overview', { p_tenant: t });
    assert.deepEqual(q1.terms, q0.terms); assert.equal(q1.terms.plan_name, 'PLANO 400'); assert.equal(q1.terms.limits.max_units, 400); assert.ok(!('min_units' in q1.terms.limits));
    assert.equal(q1.document.version, '1.2'); assert.equal(q1.document.sha256, q0.document.sha256); assert.equal(q1.document.content_md, q0.document.content_md);
    const { offer_units, ...same } = ov1; // null = tabela anterior
    assert.equal(offer_units, null); assert.deepEqual(same, ov0);
    assert.equal((await accept(db, uid, t, 'plano_400', 'monthly', q1.document.sha256)).document_version, '1.2');
    assert.equal((await db.rpc(null, 'legal_document_current', { p_kind: 'contrato_saas' })).version, '1.3', 'página pública mostra o modelo novo');
    const [o] = await db.sql("select (app.ensure_open_order_before_proposal(id, 'renewal', null)).* from subscriptions where tenant_id=$1", [t]);
    assert.equal(o.snapshot.plan_name, 'PLANO 400'); assert.equal(o.amount_cents, 29990);
    // Reenquadramento: mesma regra para as duas gerações; só o nome no aviso acompanha a tabela contratada.
    const novo = await signup(db, 301, 'plano_400');
    for (const x of [t, novo.t]) await db.sql("insert into units(tenant_id,label) select $1, 'U' || g from generate_series(1, 400) g", [x]);
    assert.deepEqual((await db.service('select public.tier_reclassify_tick() r'))[0].r, { reclassified: 0 }, '400 unidades: limite interno preservado');
    for (const x of [t, novo.t]) await db.sql("insert into units(tenant_id,label) values ($1, 'U401')", [x]);
    assert.deepEqual((await db.service('select public.tier_reclassify_tick() r'))[0].r, { reclassified: 2 });
    const notes = Object.fromEntries((await db.sql("select tenant_id, title from notifications where kind='plan_reclassified'")).map((r) => [r.tenant_id, r.title]));
    assert.equal(notes[t], 'Plano reenquadrado: PLANO 500'); assert.equal(notes[novo.t], 'Plano reenquadrado: PLANO 400');
    assert.deepEqual((await db.sql('select p.code from subscriptions s join plans p on p.id=s.plan_id where tenant_id = any($1)', [[t, novo.t]])).map((r) => r.code), ['plano_500', 'plano_500']);
  } finally { await db.raw.close(); }
});

test('cadastro sem quantidade ou com quantidade que não corresponde ao plano fica na leitura original', async () => {
  const db = await createDb({ legacyPlans: false });
  try {
    for (const [units, plan] of [[400, 'plano_400'], [0, 'plano_100'], [1001, 'plano_1000'], ['abc', 'plano_200'], ['', 'plano_300']]) {
      await db.sql('delete from trial_eligibility');
      const { uid, t } = await signup(db, units, plan);
      assert.equal((await db.sql('select offer_units u from subscriptions where tenant_id=$1', [t]))[0].u, null, `${units}`);
      assert.equal((await db.rpc(uid, 'subscription_overview', { p_tenant: t })).plan.name, plan.replace('plano_', 'PLANO '));
    }
  } finally { await db.raw.close(); }
});

/** Dono da plataforma com segunda etapa e custos preenchidos (exigência do envio de proposta). */
async function ownerOf(db) {
  const owner = await db.createUser(`dono${n++}@faixa.invalid`);
  await db.sql("insert into platform_admins (user_id, role, active) values ($1, 'owner', true)", [owner]);
  await db.sql("update commercial_costs set value = case when unit = 'percent' then 1 else 0.01 end, source = 'teste', updated_at = now()");
  return owner;
}
const newQuote = (db, units, concierges = 1) => db.sql("insert into quote_requests (protocol, contact_name, email, org_kind, org_name, units, concierges) values ('ORC-' || gen_random_uuid(), 'Pessoa Teste', 'teste@exemplo.invalid', 'condominio', 'Condomínio Proposta', $1, $2) returning *", [units, concierges]).then((r) => r[0]);
const draftOf = (db, owner, q, data) => db.rpc(owner, 'quote_action', { p_action: 'proposal_draft', p_quote: q.id, p_reason: 'Proposta de teste', p_data: { cycle: 'monthly', amount_cents: 1000000, valid_days: 15, conditions: 'Condições de teste da proposta.', ...data } }).then((r) => r.data.proposal_id);

test('propostas: sugestão, rascunho, envio e contrato com a tabela nova; proposta anterior mantém nome, faixa e modelo', async () => {
  const db = await createDb({ legacyPlans: false, before: M1 });
  try {
    await db.sql("insert into legal_documents (kind, version, status, content_md, content_sha256, material_change, effective_from, published_at) values ('contrato_saas', '1.2', 'published', $1, '', false, now(), now())",
      [readFileSync('supabase/migrations/20261216000300_contrato_v1_2_comodato.sql', 'utf8').replace(/\r\n/g, '\n').split('$ctr$')[1]]);
    db.setNow('2026-12-20T12:00:00Z');
    const owner = await ownerOf(db), detail = (q) => db.rpc(owner, 'quote_detail', { p_quote: q.id });
    const send = async (id) => { await db.rpc(owner, 'quote_proposal_send', { p_proposal: id, p_reason: 'Envio autorizado de teste' }); return (await db.sql("select payload from notification_jobs where event='quote_sent' and payload->>'proposal_id'=$1", [id]))[0].payload; };
    const q0 = await newQuote(db, 301), old = await draftOf(db, owner, q0, { plan: 'plano_400' }), oldMail = await send(old), oldDraft = await draftOf(db, owner, q0, { plan: 'plano_400' });
    const { t, uid } = await signup(db, 301, 'plano_400'); const pq = (token) => db.rpc(uid, 'contract_quote', { p_tenant: t, p_plan_code: null, p_cycle: null, p_proposal: token });
    const frozen = () => db.sql('select to_jsonb(p) p from quote_proposals p order by created_at, id'), before = await frozen(), terms0 = (await pq(oldMail.token)).terms, view0 = await db.rpc(null, 'proposal_view', { p_token: oldMail.token });
    await db.applyMigration(M1); await db.applyMigration(M2);
    assert.deepEqual(await frozen(), before, 'propostas existentes intactas'); assert.deepEqual(await db.rpc(null, 'proposal_view', { p_token: oldMail.token }), view0);
    const o1 = await pq(oldMail.token); assert.deepEqual(o1.terms, terms0); assert.equal(o1.terms.plan_name, 'PLANO 400'); assert.equal(o1.document.version, '1.2');
    assert.equal((await send(oldDraft)).plan_name, 'PLANO 400', 'rascunho anterior sai como foi feito');
    for (const [units, code, name, max] of [[1, 'plano_100', 'PLANO 99', 99], [100, 'plano_200', 'PLANO 100', 199], [299, 'plano_300', 'PLANO 200', 299], [300, 'plano_400', 'PLANO 300', 399], [999, 'plano_1000', 'PLANO 900', 999], [1000, 'plano_1000', 'PLANO 1000', 1000]]) {
      const s = (await detail(await newQuote(db, units))).suggestion; assert.deepEqual([s.plan, s.plan_name], [code, name], `${units}`);
      const q = await newQuote(db, units), id = await draftOf(db, owner, q, { plan: code }), p = (await detail(q)).proposals[0], min = offerForUnits(units).min;
      assert.deepEqual([p.plan_name, p.limits.min_units, p.limits.max_units], [name, min, max]); assert.equal((await db.rpc(owner, 'quote_proposal_pdf_data', { p_proposal: id })).plan_name, name);
      const mail = await send(id); assert.equal(mail.plan_name, name); assert.equal((await db.rpc(null, 'proposal_view', { p_token: mail.token })).plan_name, name);
      const c = await pq(mail.token); assert.deepEqual([c.terms.plan_name, c.terms.plan_code, c.terms.limits.min_units, c.terms.limits.max_units, c.document.version], [name, code, min, max, '1.3']);
    }
    assert.equal((await detail(await newQuote(db, 1001))).suggestion.plan, 'sob-medida');
    assert.equal((await detail(await newQuote(db, 120, 3))).suggestion.plan_name, 'PLANO 500', 'mais portarias: mesma linha de antes (plano_600), com o nome novo');
    // A equipe escolhe outra faixa da mesma linha de preço; sob medida não ganha faixa.
    const q9 = await newQuote(db, 950); await draftOf(db, owner, q9, { plan: 'plano_1000', offer_units: 1000 }); assert.equal((await detail(q9)).proposals[0].plan_name, 'PLANO 1000');
    const qc = await newQuote(db, 2000); await draftOf(db, owner, qc, { plan: 'sob-medida' }); assert.ok(!('min_units' in (await detail(qc)).proposals[0].limits));
  } finally { await db.raw.close(); }
});

test('Super Admin: lista e detalhe distinguem as duas tabelas; preço negociado segue a tabela da proposta', async () => {
  const db = await createDb({ legacyPlans: false });
  try {
    db.setNow('2026-12-26T12:00:00Z'); const owner = await ownerOf(db), novo = await signup(db, 301, 'plano_400'), velho = await signup(db, 301, 'plano_400');
    await db.sql('update subscriptions set offer_units = null where tenant_id = $1', [velho.t]);
    for (const section of ['tenants', 'trials']) {
      const rows = Object.fromEntries((await db.rpc(owner, 'platform_list', { p_section: section })).rows.map((r) => [r.tenant_id, [r.plan_code, r.plan_name, r.offer_units]]));
      assert.deepEqual(rows[novo.t], ['plano_400', 'PLANO 300', 399]); assert.deepEqual(rows[velho.t], ['plano_400', 'PLANO 400', null]);
      assert.equal((await db.rpc(owner, 'platform_list', { p_section: section, p_query: 'PLANO 300' })).total, 1);
    }
    const sub = async (t) => { const s = (await db.rpc(owner, 'platform_tenant_detail', { p_tenant: t })).subscription; return [s.plan_code, s.offer_units]; };
    assert.deepEqual(await sub(novo.t), ['plano_400', 399]); assert.deepEqual(await sub(velho.t), ['plano_400', null]);
    // Vínculo de proposta simulado direto na tabela (o fluxo completo até o pagamento está em commercial.test.mjs).
    const bind = async (t, limits) => {
      await db.sql('set session_replication_role = replica');
      const [p] = await db.sql("insert into plan_prices (plan_id, cycle, amount_cents, version, active) select plan_id, 'monthly', 12345, 90 + (select count(*) from plan_prices)::int, false from subscriptions where tenant_id=$1 returning id", [t]);
      await db.sql("insert into app.proposal_billing_terms values (gen_random_uuid(), gen_random_uuid(), $1, $2, $3, 'x')", [t, p.id, limits]);
      await db.sql('update subscriptions set price_id=$2 where tenant_id=$1', [t, p.id]); await db.sql('set session_replication_role = origin');
    };
    await bind(velho.t, { max_units: 399, min_units: 300 }); await bind(novo.t, { max_units: 400 });
    assert.deepEqual(await sub(velho.t), ['plano_400', 399]); assert.deepEqual(await sub(novo.t), ['plano_400', null]);
    assert.equal((await db.rpc(velho.uid, 'subscription_overview', { p_tenant: velho.t })).plan.name, 'PLANO 300'); assert.equal((await db.rpc(novo.uid, 'subscription_overview', { p_tenant: novo.t })).plan.name, 'PLANO 400');
  } finally { await db.raw.close(); }
});
