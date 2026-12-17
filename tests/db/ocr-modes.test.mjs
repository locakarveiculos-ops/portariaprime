// OCR · modos por condomínio (20261218000100): padrão "current", chave geral, política só pela plataforma com histórico
// imutável, franquia por leitura lógica, orçamento externo atômico (limites, 1 por leitura, disjuntor), modo congelado
// por item, confirmação coletiva só de itens claros, e papel da comparação sem acesso às RPCs operacionais.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb } from './harness.mjs';

const uuid = () => crypto.randomUUID();
const SHA = (n) => String(n).padStart(64, 'b');

async function setup() {
  const db = await createDb();
  await db.sql('update plans set published = true');
  const owner = await db.createUser('owner@ocrm.invalid');
  await db.sql("insert into platform_admins (user_id, role) values ($1, 'owner')", [owner]);
  const sind = await db.createUser('s@ocrm.invalid'), sindB = await db.createUser('sb@ocrm.invalid');
  const prov = (u, slug, doc) => db.rpc(u, 'provision_tenant', { p_request_id: uuid(), p_name: `C ${slug}`, p_slug: slug, p_document: doc,
    p_timezone: 'America/Sao_Paulo', p_plan_code: 'prime', p_cycle: 'monthly' }).then((r) => r.tenant_id);
  const A = await prov(sind, 'ocrm-a', '11444777000161'), B = await prov(sindB, 'ocrm-b', '04252011000110');
  const por = await db.createUser('p@ocrm.invalid', { name: 'Porteiro Teste' });
  await db.sql("insert into tenant_memberships (tenant_id, user_id, role, status) values ($1,$2,'porteiro','active')", [A, por]);
  const [{ id: unit }] = await db.sql("insert into units (tenant_id, block, label) values ($1,'12B','23') returning id", [A]);
  await db.sql('update tenant_settings set resident_release_minutes=0 where tenant_id=$1', [A]);
  const setPolicy = (cfg, reason = 'Piloto autorizado em teste') => db.rpc(owner, 'platform_ocr_policy_set', { p_tenant: A, p_cfg: JSON.stringify(cfg), p_reason: reason });
  return { db, owner, sind, A, B, por, unit, setPolicy };
}

test('padrão = atual; só a plataforma muda a política, com motivo, histórico imutável e auditoria; chave geral prevalece', async () => {
  const { db, owner, sind, A, por, setPolicy } = await setup();
  try {
    assert.equal((await db.rpc(por, 'ocr_policy_for', { p_tenant: A })).mode, 'current', 'sem configuração = fluxo atual');
    await assert.rejects(db.rpc(sind, 'platform_ocr_policy_set', { p_tenant: A, p_cfg: '{"mode":"hybrid"}', p_reason: 'síndico tentando' }), /permissão|platform|Acesso/i);
    await assert.rejects(setPolicy({ mode: 'hybrid' }, 'x'), /motivo/);
    await assert.rejects(setPolicy({ mode: 'turbo' }), /fora do permitido/);
    await setPolicy({ mode: 'hybrid', gemini_daily_limit: 2, gemini_monthly_limit: 50 });
    assert.equal((await db.rpc(por, 'ocr_policy_for', { p_tenant: A })).mode, 'hybrid');
    assert.equal((await db.sql('select count(*)::int n from ocr_policy_history'))[0].n, 1);
    await assert.rejects(db.sql('update ocr_policy_history set reason = $1', ['alterado']), /imutável/);
    assert.equal((await db.sql("select count(*)::int n from audit_logs where action = 'ocr.policy_changed'"))[0].n, 1);
    await assert.rejects(db.rpc(por, 'platform_ocr_global_set', { p_on: false, p_reason: 'porteiro' }), /permissão|platform|Acesso/i);
    await db.rpc(owner, 'platform_ocr_global_set', { p_on: false, p_reason: 'Reversão geral de teste' });
    assert.equal((await db.rpc(por, 'ocr_policy_for', { p_tenant: A })).mode, 'current', 'chave geral desligada força o atual');
    await db.rpc(owner, 'platform_ocr_global_set', { p_on: true, p_reason: 'Religando após teste' });
    assert.equal((await db.rpc(por, 'ocr_policy_for', { p_tenant: A })).mode, 'hybrid');
    await assert.rejects(db.as(por, 'select * from public.ocr_policies'), /permission denied/);
  } finally { await db.raw.close(); }
});

test('franquia por leitura lógica: repetição de transporte não debita duas vezes; leitura nova debita', async () => {
  const { db, A, B, por } = await setup();
  try {
    const used = async () => (await db.sql("select coalesce(sum(used),0)::int n from usage_counters where tenant_id=$1 and metric='ocr'", [A]))[0].n;
    const has = (await db.sql('select app.has_feature($1, $2) ok', [A, 'ocr']))[0].ok;
    const op = `single:${uuid()}`;
    const a = await db.rpc(por, 'consume_ocr_op', { p_tenant: A, p_op: op, p_mode: 'hybrid' });
    const b = await db.rpc(por, 'consume_ocr_op', { p_tenant: A, p_op: op, p_mode: 'hybrid' });
    assert.equal(a, b);
    if (has) {
      assert.equal(await used(), 1, 'mesma leitura lógica: 1 débito');
      await db.rpc(por, 'consume_ocr_op', { p_tenant: A, p_op: `single:${uuid()}`, p_mode: 'hybrid' });
      assert.equal(await used(), 2);
    }
    await assert.rejects(db.rpc(por, 'consume_ocr_op', { p_tenant: B, p_op: `single:${uuid()}`, p_mode: 'hybrid' }), /permissão|Acesso/i, 'outro condomínio');
  } finally { await db.raw.close(); }
});

test('orçamento externo: só híbrido/econômico, limite diário, 1 consulta por leitura, disjuntor; despesa separada', async () => {
  const { db, A, setPolicy } = await setup();
  try {
    const reserve = (op) => db.service('select public.ocr_external_reserve($1, $2, $3, $4) r', [A, op, 'gemini-3.5-flash-lite', 'visual_doubt']).then((r) => r[0].r);
    assert.equal((await reserve('single:aaaaaaaa')).refused, 'mode', 'modo atual nunca reserva');
    await setPolicy({ mode: 'hybrid', gemini_daily_limit: 2, gemini_monthly_limit: 50, gemini_breaker_failures: 2 });
    const r1 = await reserve('single:op-0001');
    assert.ok(r1.id);
    assert.equal((await reserve('single:op-0001')).refused, 'already_used', 'uma consulta por leitura lógica');
    await db.service("select public.ocr_external_finish($1, 'ok', 'gemini-3.5-flash-lite-sim', 900, $2)", [r1.id, JSON.stringify({ promptTokenCount: 420, candidatesTokenCount: 31 })]);
    const r2 = await reserve('single:op-0002');
    assert.equal((await reserve('single:op-0003')).refused, 'daily_limit');
    const [u] = await db.sql('select prompt_tokens, candidates_tokens, thoughts_tokens, status from ocr_external_usage where id = $1', [r1.id]);
    assert.deepEqual(u, { prompt_tokens: 420, candidates_tokens: 31, thoughts_tokens: null, status: 'ok' }, 'ausente = desconhecido (null)');
    // Disjuntor: 2 falhas seguidas interrompem, mesmo com limite.
    await setPolicy({ gemini_daily_limit: 10 });
    await db.service("select public.ocr_external_finish($1, 'timeout_uncertain', null, 8000, null)", [r2.id]);
    const r3 = await reserve('single:op-0004');
    await db.service("select public.ocr_external_finish($1, 'error', null, 100, null)", [r3.id]);
    assert.equal((await reserve('single:op-0005')).refused, 'breaker');
    await assert.rejects(db.as((await db.sql('select user_id from tenant_memberships where tenant_id=$1 limit 1', [A]))[0].user_id,
      `select public.ocr_external_reserve($1, 'x:12345678', 'm', 'r')`, [A]), /permission denied/, 'só o servidor reserva');
  } finally { await db.raw.close(); }
});

async function batchWithItems(db, A, por, n) {
  const b = await db.rpc(por, 'batch_create', { p_tenant: A, p_courier: 'Entregador Teste', p_carrier: null, p_received_by_name: 'Portaria' });
  const ids = [];
  for (let i = 1; i <= n; i++) {
    const path = `${A}/batches/${b.id}/${String(i).padStart(32, '0')}.jpg`;
    await db.service(`insert into storage.objects (bucket_id,name,owner,metadata) values ('tenant-private',$1,$2,'{"mimetype":"image/jpeg","size":1000}')`, [path, por]);
    ids.push((await db.rpc(por, 'batch_add_item', { p_batch: b.id, p_path: path, p_sha: SHA(`${b.id.slice(0, 4)}${i}`) })).id);
  }
  await db.rpc(por, 'batch_submit', { p_batch: b.id });
  return { batch: b.id, ids };
}

test('lote: modo congelado por item (chave geral prevalece); confirmação coletiva só de itens claros, sem dúvidas', async () => {
  const { db, owner, A, por, unit, setPolicy } = await setup();
  try {
    await setPolicy({ mode: 'hybrid' });
    const { ids } = await batchWithItems(db, A, por, 3);
    await db.service('select public.batch_claim_items(10, null)');
    const mode = (id) => db.service('select public.batch_item_mode($1) m', [id]).then((r) => r[0].m);
    assert.equal(await mode(ids[0]), 'hybrid');
    await setPolicy({ mode: 'current' });
    assert.equal(await mode(ids[0]), 'hybrid', 'mudança de política não muda item em andamento');
    assert.equal(await mode(ids[1]), 'current', 'item novo segue a política atual');
    await db.rpc(owner, 'platform_ocr_global_set', { p_on: false, p_reason: 'Bloqueio de segurança' });
    assert.equal(await mode(ids[0]), 'current', 'bloqueio geral prevalece sobre o modo gravado');
    await db.rpc(owner, 'platform_ocr_global_set', { p_on: true, p_reason: 'Fim do bloqueio' });

    // Resultado do híbrido: 1 claro (bulk), 1 claro sem bulk (ordem invertida), 1 dúvida.
    const res = (id, reason, ocr, u) => db.service('select public.batch_item_result($1, $2, $3, $4, $5)', [id, 'review', reason, JSON.stringify(ocr), u]);
    const ocr = (bulk) => ({ recipientName: 'Ana Martins', carrier: 'Correios', trackingCode: null, suggestion: { decision: 'suggest', bulk } });
    await res(ids[0], 'ready_to_confirm', ocr(true), unit);
    await res(ids[1], 'ready_to_confirm', ocr(false), unit);
    await res(ids[2], 'needs_review', { recipientName: null, suggestion: { decision: 'review', bulk: false } }, null);
    const sel = ids.map((id) => ({ id, unit_id: unit }));
    const r = await db.rpc(por, 'batch_confirm_items', { p_items: JSON.stringify(sel) });
    assert.deepEqual(r.confirmed.map((x) => x.id), [ids[0]]);
    assert.deepEqual(r.skipped.map((x) => x.why).sort(), ['needs_individual_review', 'needs_individual_review']);
    assert.equal((await db.sql("select count(*)::int n from packages where tenant_id=$1", [A]))[0].n, 1, 'só o item claro virou encomenda');
    const again = await db.rpc(por, 'batch_confirm_items', { p_items: JSON.stringify(sel.slice(0, 1)) });
    assert.equal(again.confirmed[0].replayed, true, 'repetir o clique não duplica');
    assert.equal((await db.sql("select count(*)::int n from packages where tenant_id=$1", [A]))[0].n, 1);
    // Unidade diferente da exibida: não confirma.
    const [{ id: other }] = await db.sql("insert into units (tenant_id, block, label) values ($1,'1','11') returning id", [A]);
    assert.equal((await db.rpc(por, 'batch_confirm_items', { p_items: JSON.stringify([{ id: ids[1], unit_id: other }]) })).confirmed.length, 0);
  } finally { await db.raw.close(); }
});

test('comparação silenciosa: amostragem e capacidade; papel ocr_eval NÃO executa RPCs operacionais', async () => {
  const { db, A, por, setPolicy } = await setup();
  try {
    const enqueue = (flow, ref, item) => db.service('select public.ocr_shadow_enqueue($1,$2,$3,$4) s', [A, flow, ref, item]).then((r) => r[0].s);
    assert.equal(await enqueue('batch', 'x', null), 'off', 'fora do modo shadow: nada');
    await setPolicy({ mode: 'shadow', shadow_sample_pct: 100, shadow_max_pending: 2, shadow_max_per_hour: 100 });
    assert.equal(await enqueue('single', uuid(), null), 'unavailable', 'individual sem foto retida: perda contabilizada');
    const { ids } = await batchWithItems(db, A, por, 3);
    assert.deepEqual([await enqueue('batch', ids[0], ids[0]), await enqueue('batch', ids[1], ids[1]), await enqueue('batch', ids[2], ids[2])],
      ['queued', 'queued', 'dropped'], 'fila cheia descarta a comparação, nunca o oficial');
    const asEval = async (sql, params = []) => {
      await db.raw.exec('begin');
      try { await db.raw.exec('set local role ocr_eval'); return (await db.raw.query(sql, params)).rows; } finally { await db.raw.exec('rollback'); }
    };
    const claimed = await asEval('select public.ocr_shadow_claim(5) r');
    assert.equal(claimed[0].r.length, 2, 'papel da comparação reserva jobs');
    for (const fn of [`select public.batch_receive($1::uuid, $2::uuid, 'x', 'Outra', null)`, `select public.batch_item_result($1::uuid, 'review', 'x', null, $2::uuid)`,
                      `select public.batch_consume_ocr($1::uuid) where $2::uuid is not null`, `select public.batch_resolve_item($1::uuid, $2::uuid, 'x', null)`]) {
      await assert.rejects(asEval(fn, [ids[0], ids[0]]), /permission denied/, fn);
    }
    await assert.rejects(asEval('select public.consume_ocr($1::uuid)', [A]), /permission denied/);
    await assert.rejects(asEval('select * from public.packages'), /permission denied/);
    // Sem foto retida no individual e sem efeitos: nenhuma encomenda, nenhum aviso.
    assert.equal((await db.sql('select count(*)::int n from packages where tenant_id=$1', [A]))[0].n, 0);
  } finally { await db.raw.close(); }
});
