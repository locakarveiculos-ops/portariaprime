// Recebimento em lote no servidor: o porteiro só fotografa e envia; leitura e registro rodam fora da tela.
// Fila durável por item, isolamento entre condomínios, processamento COMO o porteiro (mesmas regras),
// pendências resolvidas depois, e avisos de chegada por WhatsApp espaçados (5 min + 1 por minuto por número).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb } from './harness.mjs';

const SHA = (n) => String(n).padStart(64, 'a');

async function setup() {
  const db = await createDb();
  await db.sql('update plans set published = true');
  const sind = await db.createUser('s@lote.invalid', { name: 'Síndica' });
  const sindB = await db.createUser('b@lote.invalid', { name: 'Síndico B' });
  const por = await db.createUser('p@lote.invalid', { name: 'Porteiro João' });
  const ana = await db.createUser('ana@lote.invalid', { name: 'Ana Souza' });
  const prov = (u, slug, doc) => db.rpc(u, 'provision_tenant', { p_request_id: crypto.randomUUID(), p_name: `C ${slug}`, p_slug: slug,
    p_document: doc, p_timezone: 'America/Sao_Paulo', p_plan_code: 'prime', p_cycle: 'monthly' }).then((r) => r.tenant_id);
  const A = await prov(sind, 'lote-a', '11444777000161');
  const B = await prov(sindB, 'lote-b', '11222333000181');
  await db.sql(`insert into tenant_memberships(tenant_id,user_id,role,status) values($1,$2,'porteiro','active')`, [A, por]);
  const [{ id: u101 }] = await db.sql(`insert into units(tenant_id,block,label) values($1,'A','101') returning id`, [A]);
  await db.sql(`insert into tenant_memberships(tenant_id,user_id,role,status) values($1,$2,'morador','active')`, [A, ana]);
  await db.sql(`insert into unit_memberships(tenant_id,unit_id,user_id,status) values($1,$2,$3,'active')`, [A, u101, ana]);
  await db.sql(`insert into resident_contacts(tenant_id,unit_id,user_id,name,phone,notify_whatsapp) values($1,$2,$3,'Ana Souza','+5511988887777',true)`, [A, u101, ana]);
  const svc = async (fn, args) => {
    const keys = Object.keys(args);
    const [row] = await db.service(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) as r`, keys.map((k) => args[k]));
    return row.r;
  };
  // Foto enviada pelo porteiro para o caminho do lote (o que o navegador faz antes de batch_add_item).
  const upload = (path, owner) => db.service(`insert into storage.objects (bucket_id,name,owner,metadata) values ('tenant-private',$1,$2,'{"mimetype":"image/jpeg","size":1000}')`, [path, owner]);
  return { db, svc, upload, A, B, sind, sindB, por, ana, u101 };
}

test('lote: cria, envia fotos, isola condomínios e só o dono/equipe enxerga', async () => {
  const { db, upload, A, B, por, sindB, ana } = await setup();
  const b = await db.rpc(por, 'batch_create', { p_tenant: A, p_courier: 'Carlos - Mercado Livre', p_carrier: null, p_received_by_name: 'Porteiro João' });
  assert.match(b.id, /^[0-9a-f-]{36}$/);
  assert.equal(b.status, 'open');
  await assert.rejects(db.rpc(ana, 'batch_create', { p_tenant: A, p_courier: 'X', p_carrier: null, p_received_by_name: 'Y' }), /permiss|42501|não autoriz/i, 'morador não cria lote');
  await assert.rejects(db.rpc(por, 'batch_create', { p_tenant: A, p_courier: ' ', p_carrier: null, p_received_by_name: 'Porteiro' }), /entregador/i);

  const path = `${A}/batches/${b.id}/${'1'.repeat(32)}.jpg`;
  await assert.rejects(db.rpc(por, 'batch_add_item', { p_batch: b.id, p_path: path, p_sha: SHA(1) }), /não foi enviad/i, 'exige o arquivo no Storage');
  await upload(path, por);
  const it = await db.rpc(por, 'batch_add_item', { p_batch: b.id, p_path: path, p_sha: SHA(1) });
  assert.equal(it.status, 'queued');
  const again = await db.rpc(por, 'batch_add_item', { p_batch: b.id, p_path: path, p_sha: SHA(1) });
  assert.equal(again.id, it.id, 'reenvio da mesma foto não duplica');
  await assert.rejects(db.rpc(sindB, 'batch_status', { p_batch: b.id }), /não encontrado|42501|permiss/i, 'outro condomínio não vê');
  const bad = `${B}/batches/${b.id}/${'2'.repeat(32)}.jpg`;
  await upload(bad, por);
  await assert.rejects(db.rpc(por, 'batch_add_item', { p_batch: b.id, p_path: bad, p_sha: SHA(2) }), /inválid/i, 'caminho de outro condomínio');

  const sub = await db.rpc(por, 'batch_submit', { p_batch: b.id });
  assert.deepEqual([sub.status, sub.total, sub.courier], ['processing', 1, 'Carlos - Mercado Livre']);
  await assert.rejects(db.rpc(por, 'batch_add_item', { p_batch: b.id, p_path: path, p_sha: SHA(3) }), /enviado|fechado/i, 'lote enviado não recebe foto nova');

  // Storage: a equipe lê a foto do lote; morador não.
  const [{ ok: staffRead }] = await db.as(por, `select app.can_read_package_file($1) ok`, [path]);
  const [{ ok: resRead }] = await db.as(ana, `select app.can_read_package_file($1) ok`, [path]);
  assert.deepEqual([staffRead, resRead], [true, false]);
});

test('lote: worker processa como o porteiro, registra só "matched", pendência resolvida depois', async () => {
  const { db, svc, upload, A, por, u101 } = await setup();
  const b = await db.rpc(por, 'batch_create', { p_tenant: A, p_courier: 'Carlos', p_carrier: 'Shopee', p_received_by_name: 'Porteiro João' });
  const paths = [1, 2, 3].map((n) => `${A}/batches/${b.id}/${String(n).repeat(32)}.jpg`);
  for (const [i, p] of paths.entries()) { await upload(p, por); await db.rpc(por, 'batch_add_item', { p_batch: b.id, p_path: p, p_sha: SHA(i + 1) }); }
  await db.rpc(por, 'batch_submit', { p_batch: b.id });

  const claimed = await svc('batch_claim_items', { p_limit: 10, p_batch: null });
  assert.equal(claimed.length, 3);
  assert.ok(claimed.every((c) => c.actor === por && c.tenant_id === A && c.courier === 'Carlos' && c.carrier === 'Shopee'));
  assert.equal((await svc('batch_claim_items', { p_limit: 10, p_batch: null })).length, 0, 'item em leitura não é pego de novo');

  // Registro como o porteiro: mesma receive_and_store (regras, idempotência, avisos).
  const [one, two, three] = claimed;
  const [{ r: pkg }] = await db.service(`select public.batch_receive(p_item => $1, p_unit => $2, p_recipient => 'Ana Souza', p_carrier => 'Shopee', p_tracking => 'BR1') r`, [one.id, u101]);
  assert.match(pkg.id, /^[0-9a-f-]{36}$/);
  const [{ r: pkgAgain }] = await db.service(`select public.batch_receive(p_item => $1, p_unit => $2, p_recipient => 'Ana Souza', p_carrier => 'Shopee', p_tracking => 'BR1') r`, [one.id, u101]);
  assert.equal(pkgAgain.id, pkg.id, 'idempotente por item');
  const [pk] = await db.sql(`select courier_name, received_by_name, notes from packages where id=$1`, [pkg.id]);
  assert.deepEqual([pk.courier_name, pk.received_by_name], ['Carlos', 'Porteiro João']);
  // Foto: o worker copia para a pasta da encomenda e vincula como etiqueta (posição 1), uma vez.
  const pend = await svc('batch_photo_pending', { p_limit: 10 });
  assert.deepEqual(pend.map((x) => x.id), [one.id]);
  const dest = `${A}/packages/${pkg.id}/label-1-${'b'.repeat(16)}.jpg`;
  await assert.rejects(svc('batch_attach_photo', { p_item: one.id, p_path: dest }), /inválid/i, 'exige o arquivo copiado');
  await upload(dest, por);
  await svc('batch_attach_photo', { p_item: one.id, p_path: dest });
  await svc('batch_attach_photo', { p_item: one.id, p_path: dest });
  const [{ n: photos }] = await db.sql(`select count(*)::int n from package_attachments where package_id=$1 and kind='label_photo'`, [pkg.id]);
  assert.equal(photos, 1, 'foto do lote vira a foto da etiqueta da encomenda');
  assert.equal((await svc('batch_photo_pending', { p_limit: 10 })).length, 0);

  await svc('batch_item_result', { p_item: two.id, p_status: 'review', p_reason: 'not_found', p_ocr: { recipientName: 'Fulano', unit: '999', trackingCode: 'BR2' }, p_unit: null });
  await svc('batch_item_result', { p_item: three.id, p_status: 'review', p_reason: 'ocr_failed', p_ocr: null, p_unit: null });
  const st = await db.rpc(por, 'batch_status', { p_batch: b.id });
  assert.equal(st.status, 'done', 'todos os itens tratados = lote concluído');
  assert.deepEqual([st.counts.done, st.counts.review], [1, 2]);
  assert.ok(st.items.find((x) => x.id === two.id).ocr.recipientName === 'Fulano');

  // Pendência: porteiro escolhe a unidade e registra; ou tira do lote.
  const fixed = await db.rpc(por, 'batch_resolve_item', { p_item: two.id, p_unit: u101, p_recipient: 'Ana Souza', p_storage_location: null });
  assert.match(fixed.package_id, /^[0-9a-f-]{36}$/);
  await db.rpc(por, 'batch_discard_item', { p_item: three.id });
  const end = await db.rpc(por, 'batch_status', { p_batch: b.id });
  assert.deepEqual([end.counts.done, end.counts.review, end.counts.discarded], [2, 0, 1]);
});

test('lote: item travado volta para a fila; tentativas esgotadas viram pendência', async () => {
  const { db, svc, upload, A, por } = await setup();
  const b = await db.rpc(por, 'batch_create', { p_tenant: A, p_courier: 'Carlos', p_carrier: null, p_received_by_name: 'Porteiro João' });
  const p = `${A}/batches/${b.id}/${'4'.repeat(32)}.jpg`;
  await upload(p, por); await db.rpc(por, 'batch_add_item', { p_batch: b.id, p_path: p, p_sha: SHA(4) });
  await db.rpc(por, 'batch_submit', { p_batch: b.id });
  for (let i = 0; i < 3; i++) {
    const [c] = await svc('batch_claim_items', { p_limit: 5, p_batch: b.id });
    assert.ok(c, `tentativa ${i + 1}`);
    await db.sql(`update package_batch_items set locked_until = now() - interval '1 second' where id=$1`, [c.id]);
  }
  assert.equal((await svc('batch_claim_items', { p_limit: 5, p_batch: b.id })).length, 0);
  const st = await db.rpc(por, 'batch_status', { p_batch: b.id });
  assert.equal(st.counts.review, 1, 'depois de 3 tentativas: pendência para o porteiro');
});

test('avisos: chegada após o prazo em todos os canais e no máximo 1 WhatsApp por minuto por número', async () => {
  const { db, svc, A, por, u101 } = await setup();
  await db.sql(`insert into resident_contacts(tenant_id,unit_id,name,email,notify_email) values($1,$2,'Ana E','ana.mail@lote.invalid',true)`, [A, u101]);
  const r = await db.rpc(por, 'receive_and_store', { p_tenant: A, p_idempotency_key: 'k-lote-1', p_unit: u101, p_tracking: 'T1', p_carrier: 'Shopee',
    p_recipient: 'Ana', p_notes: null, p_storage_location: null, p_label_sha256: null, p_courier: 'Carlos', p_received_by_name: 'Porteiro' });
  const jobs = await db.sql(`select channel, extract(epoch from (next_attempt_at - created_at))::int delay from notification_jobs where payload->>'package_id'=$1 order by channel`, [r.id]);
  const wa = jobs.find((j) => j.channel === 'whatsapp'); const mail = jobs.find((j) => j.channel === 'email');
  assert.ok(wa.delay >= 3599 && wa.delay <= 3601, `WhatsApp espera 60 min (${wa.delay}s)`);
  assert.ok(mail.delay === wa.delay, 'e-mail respeita o mesmo prazo');

  const inst = 'pp-11111111-aaaa';
  assert.equal(await svc('whatsapp_pace_claim', { p_instance: inst }), true, 'primeiro aviso do minuto sai');
  assert.equal(await svc('whatsapp_pace_claim', { p_instance: inst }), false, 'segundo no mesmo minuto espera');
  assert.equal(await svc('whatsapp_pace_claim', { p_instance: 'pp-22222222-bbbb' }), true, 'outro número não espera');
  // Mesmo relógio/transação para testar a fronteira sem depender de sleep nem da velocidade do CI.
  for (const [age, expected] of [['55 seconds', false], ['59.999 seconds', false], ['60 seconds', true]]) {
    await db.raw.transaction(async tx => {
      await tx.query(`update whatsapp_pacing set last_at = now() - $2::interval where instance=$1`, [inst, age]);
      assert.equal((await tx.query(`select public.whatsapp_pace_claim($1) ok`, [inst])).rows[0].ok, expected, age);
    });
  }
  await db.sql(`update whatsapp_pacing set last_at = now() - interval '61 seconds' where instance=$1`, [inst]);
  assert.equal(await svc('whatsapp_pace_claim', { p_instance: inst }), true, 'passado 1 min, libera');

  const begin = () => svc('package_whatsapp_slot_begin', { p_instance: inst });
  await db.sql(`update whatsapp_pacing set last_at = now() - interval '61 seconds' where instance=$1`, [inst]);
  const token = await begin(); assert.ok(token);
  for (let i = 0; i < 39; i++) assert.equal(await begin(), null, 'outros avisos do lote esperam');
  await svc('package_whatsapp_slot_finish', { p_instance: inst, p_token: crypto.randomUUID() });
  assert.equal((await db.sql(`select slot_token from whatsapp_pacing where instance=$1`, [inst]))[0].slot_token, token);
  await svc('package_whatsapp_slot_finish', { p_instance: inst, p_token: token });
  assert.equal(await begin(), null, 'terminado o envio, começa outro minuto completo');

  // Reagendar sem gastar tentativa nem marcar falha.
  const [job] = await db.sql(`select id from notification_jobs where channel='whatsapp' and payload->>'package_id'=$1`, [r.id]);
  await db.sql(`update notification_jobs set status='sending', attempts=1 where id=$1`, [job.id]);
  await svc('pace_notification_job', { p_job: job.id });
  const [after] = await db.sql(`select status, attempts, next_attempt_at > now() + interval '50 seconds' later from notification_jobs where id=$1`, [job.id]);
  assert.deepEqual([after.status, after.attempts, after.later], ['queued', 0, true]);

  for (const f of ['batch_claim_items(int,uuid)', 'batch_item_result(uuid,text,text,jsonb,uuid,int)', 'batch_receive(uuid,uuid,text,text,text)',
    'whatsapp_pace_claim(text)', 'pace_notification_job(uuid)']) {
    const [p] = await db.sql(`select has_function_privilege('authenticated', $1, 'execute') a, has_function_privilege('service_role', $1, 'execute') s`, [`public.${f}`]);
    assert.deepEqual([p.a, p.s], [false, true], f);
  }
});

test('storage: porteiro envia foto só para o próprio lote aberto; outro porteiro ou lote enviado não', async () => {
  const { db, A, por, sind } = await setup();
  const b = await db.rpc(por, 'batch_create', { p_tenant: A, p_courier: 'Carlos', p_carrier: null, p_received_by_name: 'Porteiro João' });
  const ins = (who, name) => db.as(who, `insert into storage.objects (bucket_id,name,owner) values ('tenant-private',$1,$2)`, [name, who]);
  await ins(por, `${A}/batches/${b.id}/${'5'.repeat(32)}.jpg`);
  await assert.rejects(ins(sind, `${A}/batches/${b.id}/${'6'.repeat(32)}.jpg`), /row-level|policy|permission/i, 'só quem criou o lote');
  await assert.rejects(ins(por, `${A}/batches/${crypto.randomUUID()}/${'7'.repeat(32)}.jpg`), /row-level|policy|permission/i, 'lote inexistente');
  await db.rpc(por, 'batch_add_item', { p_batch: b.id, p_path: `${A}/batches/${b.id}/${'5'.repeat(32)}.jpg`, p_sha: SHA(5) });
  await db.rpc(por, 'batch_submit', { p_batch: b.id });
  await assert.rejects(ins(por, `${A}/batches/${b.id}/${'8'.repeat(32)}.jpg`), /row-level|policy|permission/i, 'lote enviado fechado');
});
