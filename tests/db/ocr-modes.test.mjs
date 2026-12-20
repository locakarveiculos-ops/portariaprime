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
  await db.rpc(owner, 'platform_ocr_pilot_set', { p_tenant: A, p_reason: 'Piloto único do teste' });
  return { db, owner, sind, sindB, A, B, por, unit, setPolicy };
}

test('piloto: lista com UM condomínio no servidor; outro (mesma unidade 12B/23) nunca sai do atual, nem por gravação direta', async () => {
  const { db, owner, sind, sindB, A, B, por, setPolicy } = await setup();
  try {
    const porB = await db.createUser('pb@ocrm.invalid');
    await db.sql("insert into tenant_memberships (tenant_id, user_id, role, status) values ($1,$2,'porteiro','active')", [B, porB]);
    await db.sql("insert into units (tenant_id, block, label) values ($1,'12B','23')", [B]);
    const setB = (cfg) => db.rpc(owner, 'platform_ocr_policy_set', { p_tenant: B, p_cfg: JSON.stringify(cfg), p_reason: 'Tentativa fora do piloto' });
    await assert.rejects(setB({ mode: 'shadow', shadow_sample_pct: 100 }), /Somente o condomínio piloto/);
    assert.ok(await setB({ mode: 'current' }), 'voltar/ficar no atual é sempre permitido');
    // Gravação direta (fora da RPC) também não vale: a política efetiva é recalculada pela lista do servidor.
    await db.sql("update ocr_policies set mode = 'shadow', shadow_sample_pct = 100 where tenant_id = $1", [B]);
    assert.equal((await db.rpc(porB, 'ocr_policy_for', { p_tenant: B })).mode, 'current');
    assert.equal((await db.service("select public.ocr_shadow_enqueue($1,'batch','x',null) s", [B]))[0].s, 'off');
    await assert.rejects(db.rpc(porB, 'ocr_policy_for', { p_tenant: A }), /permissão|Acesso/i, 'acesso cruzado');
    await assert.rejects(db.rpc(sind, 'platform_ocr_pilot_set', { p_tenant: A, p_reason: 'síndico tentando' }), /permissão|platform|Acesso/i);
    await setPolicy({ mode: 'shadow', shadow_sample_pct: 10 });
    assert.deepEqual([(await db.rpc(por, 'ocr_policy_for', { p_tenant: A })).mode, (await db.rpc(por, 'ocr_policy_for', { p_tenant: A })).shadow_sample_pct], ['shadow', 10]);
    await assert.rejects(db.rpc(owner, 'platform_ocr_pilot_set', { p_tenant: B, p_reason: 'Troca sem voltar' }), /Volte o piloto atual/);
    const st = await db.rpc(owner, 'platform_ocr_policies', {});
    assert.equal(st.pilot.tenant_id, A);
    assert.equal(st.non_current_outside_pilot, 1, 'gravação indevida fica visível no painel');
    // Valor inválido, condomínio inativo ou piloto removido = ninguém fora do atual.
    await db.sql("update app.config set value = 'nao-e-uuid' where key = 'ocr_pilot_tenant'");
    assert.equal((await db.rpc(por, 'ocr_policy_for', { p_tenant: A })).mode, 'current', 'configuração inválida não concede acesso');
    await db.sql("update app.config set value = $1 where key = 'ocr_pilot_tenant'", [A]);
    await db.sql("update tenants set status = 'suspended' where id = $1", [A]);
    assert.equal((await db.sql('select (app.ocr_policy($1)).mode m', [A]))[0].m, 'current', 'piloto inativo volta ao atual');
    await db.sql("update tenants set status = 'active' where id = $1", [A]);
    assert.equal((await db.rpc(sindB, 'ocr_policy_for', { p_tenant: B })).mode, 'current');
  } finally { await db.raw.close(); }
});

test('Voltar ao Gemini: modo atual na hora, amostragem zero, comparação pendente invalidada, histórico e auditoria', async () => {
  const { db, owner, A, por, setPolicy } = await setup();
  try {
    await setPolicy({ mode: 'shadow', shadow_sample_pct: 100, shadow_max_pending: 50, shadow_max_per_hour: 100 });
    const { ids } = await batchWithItems(db, A, por, 2);
    for (const id of ids) await db.service("select public.ocr_shadow_enqueue($1,'batch',$2,$3)", [A, id, id]);
    await assert.rejects(db.rpc(por, 'platform_ocr_revert', { p_tenant: A, p_reason: 'porteiro tentando' }), /permissão|platform|Acesso/i);
    const r = await db.rpc(owner, 'platform_ocr_revert', { p_tenant: A, p_reason: 'Teste de reversão' });
    assert.deepEqual([r.mode, r.shadow_sample_pct, r.pending_dropped], ['current', 0, 2]);
    assert.equal((await db.sql("select count(*)::int n from ocr_shadow_jobs where status in ('queued','running')"))[0].n, 0);
    assert.equal((await db.sql("select count(*)::int n from ocr_shadow_jobs where drop_reason = 'reverted'"))[0].n, 2);
    assert.equal((await db.rpc(por, 'ocr_policy_for', { p_tenant: A })).mode, 'current');
    assert.equal((await db.sql("select count(*)::int n from audit_logs where action = 'ocr.policy_changed'"))[0].n, 2);
    // Chave geral desligada também invalida o pendente.
    await setPolicy({ mode: 'shadow', shadow_sample_pct: 100 });
    await db.service("select public.ocr_shadow_enqueue($1,'batch',$2,$3)", [A, `${ids[0]}x`, ids[0]]);
    await db.rpc(owner, 'platform_ocr_global_set', { p_on: false, p_reason: 'Emergência de teste' });
    assert.equal((await db.sql("select count(*)::int n from ocr_shadow_jobs where drop_reason = 'global_off'"))[0].n, 1);
  } finally { await db.raw.close(); }
});

test('lote de 40 (37 claras + 3 ambíguas): shadow sem nenhuma escrita operacional; confirmação gera só 37 encomendas únicas', async () => {
  const { db, A, por, unit, setPolicy } = await setup();
  try {
    const mor = await db.createUser('m@ocrm.invalid', { name: 'Ana Martins' });
    await db.sql("insert into tenant_memberships (tenant_id, user_id, role, status) values ($1,$2,'morador','active')", [A, mor]);
    await db.sql('insert into unit_memberships (tenant_id, unit_id, user_id) values ($1,$2,$3)', [A, unit, mor]);
    const count = async () => (await db.sql(`select (select count(*) from packages where tenant_id=$1)::int pk, (select count(*) from notification_jobs where tenant_id=$1)::int nj,
      (select count(*) from pickup_tokens where tenant_id=$1)::int qr, (select coalesce(sum(used),0) from usage_counters where tenant_id=$1 and metric='ocr')::int ocr`, [A]).catch(async () =>
      db.sql(`select (select count(*) from packages where tenant_id=$1)::int pk, (select count(*) from notification_jobs where tenant_id=$1)::int nj, 0 qr,
        (select coalesce(sum(used),0) from usage_counters where tenant_id=$1 and metric='ocr')::int ocr`, [A])))[0];
    await setPolicy({ mode: 'shadow', shadow_sample_pct: 100, shadow_max_pending: 50, shadow_max_per_hour: 100 });
    const { ids } = await batchWithItems(db, A, por, 40);
    const before = await count();
    for (const id of ids) await db.service("select public.ocr_shadow_enqueue($1,'batch',$2,$3)", [A, id, id]);
    await db.raw.exec('begin');
    try {
      await db.raw.exec('set local role ocr_eval');
      const jobs = (await db.raw.query('select public.ocr_shadow_claim(20) r')).rows[0].r;
      for (const j of jobs) await db.raw.query("select public.ocr_shadow_complete($1, 'done', $2)", [j.id, JSON.stringify({ decision: 'suggest', unit_id: unit })]);
      await db.raw.exec('commit');
    } catch (e) { await db.raw.exec('rollback'); throw e; }
    assert.deepEqual(await count(), before, 'comparação: zero encomendas, avisos, QR e débitos');
    // Híbrido de teste: 37 claras sugeridas para confirmação; 3 ambíguas em revisão.
    await setPolicy({ mode: 'hybrid' });
    for (let k = 0; k < 4; k++) await db.service('select public.batch_claim_items(10, null)');
    const res = (id, reason, ocr, u) => db.service('select public.batch_item_result($1, $2, $3, $4, $5)', [id, 'review', reason, JSON.stringify(ocr), u]);
    for (const [k, id] of ids.entries()) {
      if (k < 37) await res(id, 'ready_to_confirm', { recipientName: 'Ana Martins', carrier: 'Correios', trackingCode: `BR${String(k).padStart(9, '0')}BR`, suggestion: { decision: 'suggest', bulk: true } }, unit);
      else await res(id, 'needs_review', { recipientName: null, suggestion: { decision: 'review', bulk: false } }, null);
    }
    const sel = ids.map((id) => ({ id, unit_id: unit }));
    const r = await db.rpc(por, 'batch_confirm_items', { p_items: JSON.stringify(sel) });
    assert.equal(r.confirmed.length, 37);
    assert.equal(r.skipped.length, 3);
    const after = await count();
    assert.equal(after.pk - before.pk, 37, '37 encomendas');
    assert.equal(new Set(r.confirmed.map((x) => x.package_id)).size, 37, 'registros únicos');
    const again = await db.rpc(por, 'batch_confirm_items', { p_items: JSON.stringify(sel) });
    assert.equal(again.confirmed.filter((x) => x.replayed).length, 37, 'clique duplo: nenhum registro novo');
    assert.equal((await count()).pk, after.pk);
    const pend = await db.sql('select status, package_id from package_batch_items where id = any($1)', [ids.slice(37)]);
    assert.ok(pend.every((p) => p.package_id === null && p.status === 'review'), 'as 3 ambíguas seguem pendentes, sem encomenda');
    const nj = after.nj - before.nj;
    assert.ok(nj > 0 && nj % 37 === 0, `avisos só das 37 encomendas (mesma quantidade por encomenda): ${nj}`);
  } finally { await db.raw.close(); }
});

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

test('D2: consulta de servidor limitada ao piloto, operação debitada, contatos e unidades ativas, sem vazar cadastro', async () => {
  const { db, owner, A, B, por, unit, setPolicy } = await setup();
  try {
    await setPolicy({mode:'hybrid',hybrid_pct:100,hybrid_batch:true});
    const op=`single:${uuid()}`;
    const sql='select public.ocr_d_check($1,$2,$3,$4::jsonb) e';
    const args=[A,op,'Ana Fictícia',JSON.stringify([{block:'12B',unit:'23'}])];
    const check=async (params=args)=>(await db.service(sql,params))[0].e;
    assert.deepEqual(await check(),{enabled:false});
    await db.sql("insert into app.config values('ocr_d_tenant',$1)",[A]);
    await assert.rejects(db.as(por,sql,args),/permission denied/);
    await assert.rejects(db.as(null,sql,args),/permission denied/);
    await assert.rejects(check(),/permissão/);
    assert.deepEqual(await check([B,...args.slice(1)]),{enabled:false});
    assert.ok(await db.rpc(por,'consume_ocr_op',{p_tenant:A,p_op:op,p_mode:'hybrid'}));
    const empty=await check();assert.equal(empty.destinations,1);assert.equal(empty.peopleHere,0);
    await db.sql("insert into resident_contacts(tenant_id,unit_id,name,active,notify_email,notify_whatsapp) values ($1,$2,'Ana Fictícia',true,false,false)",[A,unit]);
    const e=await check();assert.deepEqual(e,{enabled:true,unit,nameUnits:1,peopleHere:1,destinations:1,paired:false});
    assert.equal((await check([A,op,'Ana',args[3]])).peopleHere,0);
    await db.sql('update resident_contacts set active=false where tenant_id=$1',[A]);
    assert.equal((await check()).peopleHere,0);
    const {ids}=await batchWithItems(db,A,por,1);
    await db.service('select public.batch_claim_items(10,null)');
    await db.service('select public.batch_item_mode($1)',[ids[0]]);
    await db.service("select public.batch_consume_ocr_op($1,'hybrid')",[ids[0]]);
    assert.equal((await check([A,`item:${ids[0]}`,...args.slice(2)])).enabled,true);
    await db.rpc(owner,'platform_ocr_global_set',{p_on:false,p_reason:'Teste desativação'});
    assert.deepEqual(await check(),{enabled:false});
  } finally {await db.raw.close()}
});

test('lote: modo congelado por item (chave geral prevalece); confirmação coletiva só de itens claros, sem dúvidas', async () => {
  const { db, owner, A, por, unit, setPolicy } = await setup();
  try {
    await setPolicy({ mode: 'hybrid' });
    const { ids } = await batchWithItems(db, A, por, 4);
    await db.service('select public.batch_claim_items(10, null)');
    const mode = (id) => db.service('select public.batch_item_mode($1) m', [id]).then((r) => r[0].m);
    assert.equal(await mode(ids[3]), 'current', 'híbrido sem liberação de lote: item segue o fluxo atual');
    await setPolicy({ hybrid_batch: true });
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
    const sel = ids.slice(0, 3).map((id) => ({ id, unit_id: unit }));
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
