// Recebimento em lote: o mesmo volume fotografado de novo (outro lote, outro porteiro, foto diferente) não vira
// uma segunda encomenda. Vai para conferência; o porteiro confirma "é outro volume" ou tira do lote.
// Pacotes diferentes da mesma pessoa (rastreios diferentes) continuam sendo registrados direto.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb } from './harness.mjs';

const SHA = (n) => String(n).padStart(64, 'a');

async function setup() {
  const db = await createDb();
  await db.sql('update plans set published = true');
  const sind = await db.createUser('s@dup.invalid', { name: 'Síndica' });
  const por = await db.createUser('p@dup.invalid', { name: 'Porteiro João' });
  const por2 = await db.createUser('p2@dup.invalid', { name: 'Porteira Mariana' });
  const { tenant_id: A } = await db.rpc(sind, 'provision_tenant', { p_request_id: crypto.randomUUID(), p_name: 'C dup', p_slug: 'dup',
    p_document: '11444777000161', p_timezone: 'America/Sao_Paulo', p_plan_code: 'prime', p_cycle: 'monthly' });
  for (const u of [por, por2]) await db.sql(`insert into tenant_memberships(tenant_id,user_id,role,status) values($1,$2,'porteiro','active')`, [A, u]);
  const [{ id: u21 }] = await db.sql(`insert into units(tenant_id,block,label) values($1,'7B','21') returning id`, [A]);
  await db.sql('update tenant_settings set resident_release_minutes=0 where tenant_id=$1', [A]);
  const upload = (path, owner) => db.service(`insert into storage.objects (bucket_id,name,owner,metadata) values ('tenant-private',$1,$2,'{"mimetype":"image/jpeg","size":1000}')`, [path, owner]);
  let n = 0;
  // Um lote com uma foto, já enviado e com o item "em leitura" (o que o worker vê).
  const item = async (porter) => {
    const b = await db.rpc(porter, 'batch_create', { p_tenant: A, p_courier: 'Antony', p_carrier: null, p_received_by_name: 'Portaria' });
    const path = `${A}/batches/${b.id}/${String(++n).padStart(32, '0')}.jpg`;
    await upload(path, porter);
    const it = await db.rpc(porter, 'batch_add_item', { p_batch: b.id, p_path: path, p_sha: SHA(n) });
    await db.rpc(porter, 'batch_submit', { p_batch: b.id });
    const [c] = await db.service(`select * from jsonb_to_recordset(public.batch_claim_items(5, $1::uuid)) as x(id uuid)`, [b.id]);
    assert.equal(c.id, it.id);
    return it.id;
  };
  const receive = async (id, tracking, name = 'Victor') => (await db.service(
    `select public.batch_receive(p_item => $1, p_unit => $2, p_recipient => $3, p_carrier => 'Outra', p_tracking => $4) r`, [id, u21, name, tracking]))[0].r;
  const pkgs = async () => (await db.sql(`select id, tracking_code from packages where tenant_id=$1 and status in ('RECEBIDA','ARMAZENADA') order by received_at`, [A]));
  return { db, A, u21, por, por2, item, receive, pkgs };
}

test('mesma caixa em outro lote (OCR leu o rastreio com um dígito a menos): vai para conferência, sem 2ª encomenda', async () => {
  const s = await setup();
  try {
    const first = await s.receive(await s.item(s.por), 'MTM4346394479');
    assert.match(first.id, /^[0-9a-f-]{36}$/);
    const second = await s.item(s.por2);
    const r = await s.receive(second, 'MTM434639447');
    assert.deepEqual(r, { review: true, reason: 'possible_duplicate' });
    assert.equal((await s.pkgs()).length, 1, 'nenhuma encomenda nova');
    const [it] = await s.db.sql(`select status, reason, ocr->>'duplicateOf' dup from package_batch_items where id=$1`, [second]);
    assert.deepEqual([it.status, it.reason, it.dup], ['review', 'possible_duplicate', first.id]);
    const [{ n }] = await s.db.sql(`select count(*)::int n from notification_jobs where tenant_id=$1 and event='package_received'`, [s.A]);
    const [{ n: before }] = await s.db.sql(`select count(*)::int n from notification_jobs where tenant_id=$1 and event='package_received' and payload->>'package_id'=$2`, [s.A, first.id]);
    assert.equal(n, before, 'nenhum aviso da cópia');
  } finally { await s.db.raw.close(); }
});

test('mesma caixa, rastreio não lido: mesmo destinatário na mesma unidade em 24 h vai para conferência', async () => {
  const s = await setup();
  try {
    await s.receive(await s.item(s.por), 'TXAQ653392563TX', 'FERNANDO SERGIO DE OLIVEIRA');
    const r = await s.receive(await s.item(s.por2), null, 'Fernando Sérgio de Oliveira');
    assert.equal(r.reason, 'possible_duplicate');
    assert.equal((await s.pkgs()).length, 1);
  } finally { await s.db.raw.close(); }
});

test('pacotes diferentes da mesma pessoa (rastreios diferentes) registram direto', async () => {
  const s = await setup();
  try {
    await s.receive(await s.item(s.por), '48703781417', 'Cristiane Oliveira Macena');
    const r = await s.receive(await s.item(s.por), '48704151994', 'Cristiane Oliveira Macena');
    assert.match(r.id, /^[0-9a-f-]{36}$/, 'segunda encomenda real');
    assert.equal((await s.pkgs()).length, 2);
  } finally { await s.db.raw.close(); }
});

test('porteiro confere: "é outro volume" registra; "Tirar do lote" não gera nada; confirmar outro candidato não passa', async () => {
  const s = await setup();
  try {
    const first = await s.receive(await s.item(s.por), 'MTM4346394479');
    const second = await s.item(s.por2);
    await s.receive(second, 'MTM434639447');
    // Cliente antigo (sem confirmação) não consegue registrar por cima da suspeita.
    const old = await s.db.rpc(s.por2, 'batch_resolve_item', { p_item: second, p_unit: s.u21, p_recipient: 'Victor', p_storage_location: null });
    assert.equal(old.reason, 'possible_duplicate');
    assert.equal((await s.pkgs()).length, 1);
    // Confirmação apontando para outra encomenda não vale.
    const wrong = await s.db.rpc(s.por2, 'batch_resolve_checked', { p_item: second, p_unit: s.u21, p_recipient: 'Victor', p_storage_location: null, p_candidate: crypto.randomUUID() });
    assert.equal(wrong.reason, 'possible_duplicate');
    const ok = await s.db.rpc(s.por2, 'batch_resolve_checked', { p_item: second, p_unit: s.u21, p_recipient: 'Victor', p_storage_location: null, p_candidate: first.id });
    assert.match(ok.package_id, /^[0-9a-f-]{36}$/);
    assert.equal((await s.pkgs()).length, 2, 'confirmado como outro volume');
    const third = await s.item(s.por2);
    await s.receive(third, 'MTM4346394479');
    await s.db.rpc(s.por2, 'batch_discard_item', { p_item: third });
    assert.equal((await s.pkgs()).length, 2, 'tirado do lote: nada registrado');
  } finally { await s.db.raw.close(); }
});

test('mesmo rastreio já retirado na unidade: segundo cadastro no lote vai para conferência', async () => {
  const s = await setup();
  try {
    const first = await s.receive(await s.item(s.por), 'BR263213137215K', 'Edileusa');
    await s.db.sql(`update packages set status='RETIRADA', picked_up_at=now(), picked_up_by_name='Edileusa', pickup_method='qr' where id=$1`, [first.id]);
    const r = await s.receive(await s.item(s.por2), 'BR263213137215K', 'Edileusa');
    assert.equal(r.reason, 'possible_duplicate');
  } finally { await s.db.raw.close(); }
});

test('permissões: só a equipe resolve; morador e anônimo não executam', async () => {
  const s = await setup();
  try {
    for (const f of ['public.batch_resolve_checked(uuid,uuid,text,uuid,uuid)', 'public.batch_receive(uuid,uuid,text,text,text)']) {
      const [p] = await s.db.sql(`select has_function_privilege('anon',$1,'execute') a`, [f]);
      assert.equal(p.a, false, f);
    }
    const [r] = await s.db.sql(`select has_function_privilege('authenticated','public.batch_receive(uuid,uuid,text,text,text)','execute') a`);
    assert.equal(r.a, false, 'worker só como service_role');
  } finally { await s.db.raw.close(); }
});
