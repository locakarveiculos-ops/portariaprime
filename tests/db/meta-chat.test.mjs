// Conversas do número oficial (20261215000600): grava só para o condomínio dono do número comercial;
// leitura com a permissão das Conversas; recibos só avançam; isolamento entre condomínios; sem acesso direto.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb } from './harness.mjs';

test('conversas Meta: gravação pelo número, isolamento, recibos e permissão', async () => {
  const db = await createDb();
  try {
    await db.sql('update plans set published = true');
    const sind = await db.createUser('s@metachat.invalid'), sindB = await db.createUser('b@metachat.invalid'), port = await db.createUser('p@metachat.invalid');
    const prov = (u, slug, doc) => db.rpc(u, 'provision_tenant', { p_request_id: crypto.randomUUID(), p_name: slug, p_slug: slug, p_document: doc,
      p_timezone: 'America/Sao_Paulo', p_plan_code: 'prime', p_cycle: 'monthly' }).then((r) => r.tenant_id);
    const A = await prov(sind, 'mchat-a', '11444777000161'), B = await prov(sindB, 'mchat-b', '04252011000110');
    await db.sql("insert into tenant_memberships (tenant_id, user_id, role, permissions, status) values ($1,$2,'porteiro','{}','active')", [A, port]);
    await db.sql("insert into app.meta_package_channels (tenant_id, phone_id, waba_id, consent_mode) values ($1,'111111','91111','registered'),($2,'222222','92222','registered')", [A, B]);
    const [{ id: unit }] = await db.sql("insert into units (tenant_id, block, label) values ($1,'A','101') returning id", [A]);
    await db.sql("insert into resident_contacts (tenant_id, unit_id, name, phone) values ($1,$2,'Ana Fictícia','+5511988887777')", [A, unit]);

    const log = (phoneId, id, phone, fromMe, text, kind = 'text', at = 'now()') =>
      db.service(`select public.meta_chat_log($1,$2,$3,$4,${at},$5,$6,'Ana WA')`, [phoneId, id, phone, fromMe, text, kind]);
    await log('111111', 'wamid.AAAAAAAAAA1', '5511988887777', false, 'oi', 'text', "now()-interval '2 minutes'");
    await log('111111', 'wamid.AAAAAAAAAA1', '5511988887777', false, 'duplicada');
    await log('111111', 'wamid.AAAAAAAAAA2', '551188887777', true, 'Aviso automático: lembrete', 'notice');
    await log('222222', 'wamid.BBBBBBBBBB1', '5511977776666', false, 'de B');
    await log('999999', 'wamid.CCCCCCCCCC1', '5511977776666', false, 'número sem canal');
    assert.equal((await db.sql('select count(*)::int n from meta_chat_messages where tenant_id=$1', [A]))[0].n, 2, 'duplicata ignorada; sem 9º dígito normalizado');
    assert.equal((await db.sql("select count(*)::int n from meta_chat_messages where id='wamid.CCCCCCCCCC1'"))[0].n, 0);

    const has = (await db.sql('select app.has_feature($1, $2) ok', [A, 'whatsapp']))[0].ok;
    const chats = (who, T) => db.as(who, 'select * from public.meta_chat_list($1)', [T]);
    for (const [who, T] of [[port, A], [sindB, A]]) await assert.rejects(chats(who, T), /configurações/);
    if (!has) return;
    const list = await chats(sind, A);
    assert.equal(list.length, 1);
    assert.equal(list[0].phone, '5511988887777'); assert.equal(list[0].full_name, 'Ana Fictícia'); assert.match(list[0].unit, /101/);
    assert.equal(list[0].text, 'Aviso automático: lembrete'); assert.ok(list[0].last_in);
    assert.equal((await chats(sindB, B))[0].phone, '5511977776666');

    // Recibos: só avança; falha é final; número de outro condomínio não altera.
    const st = async () => (await db.sql("select status from meta_chat_messages where id='wamid.AAAAAAAAAA2'"))[0].status;
    const rc = (pid, s) => db.service("select public.meta_chat_status($1,'wamid.AAAAAAAAAA2',$2)", [pid, s]);
    await rc('111111', 'read'); assert.equal(await st(), 'read');
    await rc('111111', 'delivered'); assert.equal(await st(), 'read', 'não regride');
    await rc('222222', 'failed'); assert.equal(await st(), 'read', 'outro número não altera');
    await rc('111111', 'failed'); assert.equal(await st(), 'failed');
    await rc('111111', 'read'); assert.equal(await st(), 'failed', 'falha é final');

    const page = await db.rpc(sind, 'meta_chat_messages_page', { p_tenant: A, p_phone: '+55 11 98888-7777', p_page: 1 });
    assert.equal(page.total, 2); assert.equal(page.messages[0].kind, 'notice'); assert.ok(page.last_in);
    await assert.rejects(db.rpc(sind, 'meta_chat_messages_page', { p_tenant: A, p_phone: 'x', p_page: 1 }), /inválida/);
    assert.equal((await db.rpc(sind, 'meta_chat_messages_page', { p_tenant: A, p_phone: '5511977776666', p_page: 1 })).total, 0, 'conversa de B não aparece em A');

    for (const fn of ['meta_chat_log(text,text,text,boolean,timestamptz,text,text,text)', 'meta_chat_status(text,text,text)', 'meta_channel_phone(uuid)', 'meta_chat_retention(int)'])
      for (const role of ['anon', 'authenticated']) assert.equal((await db.sql(`select has_function_privilege($1,'public.${fn}','execute') ok`, [role]))[0].ok, false, fn);
    assert.equal((await db.sql("select has_table_privilege('authenticated','public.meta_chat_messages','select') ok"))[0].ok, false);
    assert.equal((await db.service("select public.meta_channel_phone($1) p", [A]))[0].p, '111111');
  } finally { await db.raw.close(); }
});
