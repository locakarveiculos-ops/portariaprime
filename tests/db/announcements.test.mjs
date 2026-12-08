// Comunicados do síndico pelo app (sem WhatsApp/e-mail): para todos, por bloco ou por unidade, com imagem opcional.
// Cada morador ativo do destino recebe na central (sino/Notificações) e um push; ninguém de fora recebe; imagem só
// para quem é destinatário; morador e porteiro não enviam.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb } from './harness.mjs';

test('comunicados: destino, central, push, imagem e permissões', async () => {
  const db = await createDb();
  await db.sql('update plans set published = true');
  const sind = await db.createUser('s@com.invalid', { name: 'Síndica' });
  const sindB = await db.createUser('b@com.invalid', { name: 'Síndico B' });
  const por = await db.createUser('p@com.invalid', { name: 'Porteiro' });
  const [ana, bia, caio, dan] = await Promise.all(['ana', 'bia', 'caio', 'dan'].map((n) => db.createUser(`${n}@com.invalid`, { name: n })));
  const prov = (u, slug, doc) => db.rpc(u, 'provision_tenant', { p_request_id: crypto.randomUUID(), p_name: `C ${slug}`, p_slug: slug,
    p_document: doc, p_timezone: 'America/Sao_Paulo', p_plan_code: 'prime', p_cycle: 'monthly' }).then((r) => r.tenant_id);
  const A = await prov(sind, 'com-a', '11444777000161');
  const B = await prov(sindB, 'com-b', '11222333000181');
  await db.sql(`insert into tenant_memberships(tenant_id,user_id,role,status) values($1,$2,'porteiro','active')`, [A, por]);
  const unit = async (t, block, label) => (await db.sql(`insert into units(tenant_id,block,label) values($1,$2,$3) returning id`, [t, block, label]))[0].id;
  const a1 = await unit(A, '5A', '01'); const a2 = await unit(A, '5A', '02'); const b1 = await unit(A, '6B', '11'); const x1 = await unit(B, 'X', '1');
  const live = async (t, u, who, status = 'active') => {
    await db.sql(`insert into tenant_memberships(tenant_id,user_id,role,status) values($1,$2,'morador',$3)`, [t, who, status]);
    await db.sql(`insert into unit_memberships(tenant_id,unit_id,user_id,status) values($1,$2,$3,'active')`, [t, u, who]);
  };
  await live(A, a1, ana); await live(A, a2, bia); await live(A, b1, caio); await live(B, x1, dan);
  const inbox = async (who, t = A) => (await db.rpc(who, 'my_notifications', { p_tenant: t, p_unread: false, p_before: null, p_limit: 20 })).items;
  const pushes = async (id) => (await db.sql(`select recipient from notification_jobs where event='announcement' and ref_id=$1 order by recipient`, [id])).map((r) => r.recipient);

  // Todos: moradores e equipe ativa de A, inclusive o autor; nunca outro condomínio.
  const all = await db.rpc(sind, 'announcement_send', { p_tenant: A, p_title: 'Falta de água', p_body: 'Amanhã das 8h às 12h.',
    p_scope: 'all', p_blocks: null, p_units: null, p_image_path: null });
  assert.equal(all.recipients, 5);
  assert.deepEqual(await pushes(all.id), [ana, bia, caio, sind, por].sort());
  assert.ok((await inbox(por)).some(n => n.announcement_id === all.id));
  const [staffJob] = await db.sql("select id from notification_jobs where event='announcement' and ref_id=$1 and recipient=$2", [all.id, por]);
  assert.equal((await db.service('select notification_is_authorized($1) ok', [staffJob.id]))[0].ok, true);
  await db.sql("update tenant_memberships set status='revoked' where tenant_id=$1 and user_id=$2", [A, por]);
  assert.equal((await db.service('select notification_is_authorized($1) ok', [staffJob.id]))[0].ok, false);
  const n = (await inbox(ana))[0];
  assert.deepEqual([n.kind, n.title, n.body], ['announcement', 'Falta de água', 'Amanhã das 8h às 12h.']);
  assert.equal(n.announcement_id, all.id);
  assert.equal((await inbox(dan, B)).length, 0, 'outro condomínio não recebe');

  // Bloco: só 5A. Unidade: só 6B 11.
  const blk = await db.rpc(sind, 'announcement_send', { p_tenant: A, p_title: 'Vazamento', p_body: 'Bloco 5A sem água quente.',
    p_scope: 'blocks', p_blocks: ['5a'], p_units: null, p_image_path: null });
  assert.deepEqual(await pushes(blk.id), [ana, bia].sort(), 'bloco casa sem diferenciar maiúscula');
  const one = await db.rpc(sind, 'announcement_send', { p_tenant: A, p_title: 'Correspondência', p_body: 'Retire na administração.',
    p_scope: 'units', p_blocks: null, p_units: [b1], p_image_path: null });
  assert.deepEqual(await pushes(one.id), [caio]);
  await assert.rejects(db.rpc(sind, 'announcement_send', { p_tenant: A, p_title: 'Aviso', p_body: 'Unidade de outro condomínio.',
    p_scope: 'units', p_blocks: null, p_units: [x1], p_image_path: null }), /unidade|inválid/i);
  await assert.rejects(db.rpc(sind, 'announcement_send', { p_tenant: A, p_title: 'Sem ninguém', p_body: 'Bloco vazio aqui.',
    p_scope: 'blocks', p_blocks: ['ZZ'], p_units: null, p_image_path: null }), /nenhum morador/i);

  // Validações e permissão.
  await assert.rejects(db.rpc(sind, 'announcement_send', { p_tenant: A, p_title: '', p_body: 'Corpo', p_scope: 'all', p_blocks: null, p_units: null, p_image_path: null }), /título/i);
  for (const who of [por, ana]) {
    await assert.rejects(db.rpc(who, 'announcement_send', { p_tenant: A, p_title: 'Tentativa', p_body: 'Tentativa.', p_scope: 'all', p_blocks: null, p_units: null, p_image_path: null }),
      /permiss|42501|Somente o síndico/i);
  }

  // Imagem: só do próprio condomínio, na pasta de comunicados, enviada pelo síndico; leitura só por destinatário.
  const img = `${A}/announcements/${'a'.repeat(32)}.jpg`;
  await db.service(`insert into storage.objects (bucket_id,name,owner,metadata) values ('tenant-private',$1,$2,'{"mimetype":"image/jpeg","size":2000}')`, [img, sind]);
  await assert.rejects(db.rpc(sind, 'announcement_send', { p_tenant: A, p_title: 'Img', p_body: 'Foto errada.', p_scope: 'all', p_blocks: null, p_units: null,
    p_image_path: `${B}/announcements/${'b'.repeat(32)}.jpg` }), /imagem/i);
  const pic = await db.rpc(sind, 'announcement_send', { p_tenant: A, p_title: 'Assembleia', p_body: 'Veja o edital.', p_scope: 'units', p_blocks: null,
    p_units: [a1], p_image_path: img });
  assert.equal((await inbox(ana))[0].image_path, img);
  const can = async (who) => (await db.as(who, `select app.can_read_package_file($1) ok`, [img]))[0].ok;
  assert.deepEqual([await can(ana), await can(bia), await can(sind), await can(dan)], [true, false, true, false], 'imagem: destinatário e equipe');

  // Uma página cheia de avisos de encomenda não pode ocultar o comunicado com imagem.
  const newest = (await inbox(ana))[0];
  await db.as(ana, 'update notifications set read_at=now() where id <> $1', [newest.id]);
  await db.sql(`insert into notifications(tenant_id,user_id,kind,title,body) select $1,$2,'package_received','Nova encomenda','Retirada' from generate_series(1,25)`, [A, ana]);
  const pending = () => db.rpc(ana, 'resident_pending_announcement', { p_tenant: A });
  assert.equal((await pending()).image_path, img);
  assert.equal((await pending()).id, newest.id);
  assert.equal(await db.rpc(dan, 'resident_pending_announcement', { p_tenant: A }), null);
  await db.as(ana, 'update notifications set read_at=now() where id=$1', [newest.id]);
  assert.equal(await pending(), null);

  // Histórico do síndico.
  const hist = await db.rpc(sind, 'announcement_list', { p_tenant: A });
  assert.equal(hist[0].id, pic.id);
  assert.equal(hist[0].recipients, 1);
  await assert.rejects(db.rpc(ana, 'announcement_list', { p_tenant: A }), /permiss|42501|Somente o síndico/i);

  // Push autorizado só para destinatário ativo; morador desligado depois deixa de receber.
  const [job] = await db.sql(`select id from notification_jobs where event='announcement' and ref_id=$1`, [pic.id]);
  assert.equal((await db.service('select public.notification_is_authorized($1) ok', [job.id]))[0].ok, true);
  await db.sql(`update tenant_memberships set status='revoked' where tenant_id=$1 and user_id=$2`, [A, ana]);
  assert.equal((await db.service('select public.notification_is_authorized($1) ok', [job.id]))[0].ok, false);
});
