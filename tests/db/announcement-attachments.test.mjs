// Anexos de comunicado: até 5 arquivos de 20 MB (PDF, Office, texto/CSV, imagens). Só o próprio condomínio,
// só a pasta de anexos, extensão e tipo conferidos; leitura só pela equipe e por quem recebeu. Bucket próprio.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb } from './harness.mjs';

test('comunicado com anexos: tipos, limite, isolamento e leitura', async () => {
  const db = await createDb();
  await db.sql('update plans set published = true');
  const sind = await db.createUser('s@anx.invalid', { name: 'Síndica' });
  const sindB = await db.createUser('b@anx.invalid', { name: 'Síndico B' });
  const [ana, bia] = await Promise.all(['ana', 'bia'].map((n) => db.createUser(`${n}@anx.invalid`, { name: n })));
  const prov = (u, slug, doc) => db.rpc(u, 'provision_tenant', { p_request_id: crypto.randomUUID(), p_name: `C ${slug}`, p_slug: slug,
    p_document: doc, p_timezone: 'America/Sao_Paulo', p_plan_code: 'prime', p_cycle: 'monthly' }).then((r) => r.tenant_id);
  const A = await prov(sind, 'anx-a', '11444777000161');
  const B = await prov(sindB, 'anx-b', '11222333000181');
  const unit = async (t, label) => (await db.sql(`insert into units(tenant_id,block,label) values($1,'A',$2) returning id`, [t, label]))[0].id;
  const a1 = await unit(A, '1'); const a2 = await unit(A, '2');
  for (const [u, who] of [[a1, ana], [a2, bia]]) {
    await db.sql(`insert into tenant_memberships(tenant_id,user_id,role,status) values($1,$2,'morador','active')`, [A, who]);
    await db.sql(`insert into unit_memberships(tenant_id,unit_id,user_id,status) values($1,$2,$3,'active')`, [A, u, who]);
  }
  const hex = () => crypto.randomUUID().replace(/-/g, '');
  const put = (path, mime, size = 3000, owner = sind) => db.service(
    `insert into storage.objects (bucket_id,name,owner,metadata) values ('announcement-files',$1,$2,$3)`, [path, owner, JSON.stringify({ mimetype: mime, size })]);
  const file = async (ext, mime, name, size) => { const p = `${A}/announcement-files/${hex()}.${ext}`; await put(p, mime, size); return { path: p, name, mime }; };

  // Upload no armazenamento: equipe do próprio condomínio, pasta e extensão certas.
  const up = (who, name) => db.as(who, `insert into storage.objects (bucket_id,name,owner) values ('announcement-files',$1,$2)`, [name, who]);
  await up(sind, `${A}/announcement-files/${hex()}.pdf`);
  for (const [who, name, why] of [[sindB, `${A}/announcement-files/${hex()}.pdf`, 'outro condomínio'],
    [ana, `${A}/announcement-files/${hex()}.pdf`, 'morador'], [sind, `${A}/announcement-files/${hex()}.exe`, 'executável'],
    [sind, `${A}/outra-pasta/${hex()}.pdf`, 'outra pasta']]) {
    await assert.rejects(up(who, name), /row-level|policy|permission/i, why);
  }

  const pdf = await file('pdf', 'application/pdf', 'Edital assembleia.pdf');
  const xlsx = await file('xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Prestação de contas.xlsx');
  const docx = await file('docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'Regimento.docx');
  const send = (files, units = [a1]) => db.rpc(sind, 'announcement_send_v2', { p_tenant: A, p_title: 'Assembleia', p_body: 'Documentos anexos.',
    p_scope: 'units', p_blocks: null, p_units: units, p_files: files });

  const r = await send([pdf, xlsx, docx]);
  assert.equal(r.recipients, 1);
  const [n] = (await db.rpc(ana, 'my_notifications', { p_tenant: A, p_unread: false, p_before: null, p_limit: 5 })).items;
  assert.deepEqual(n.attachments.map((x) => [x.name, x.kind]), [['Edital assembleia.pdf', 'pdf'], ['Prestação de contas.xlsx', 'sheet'], ['Regimento.docx', 'doc']]);
  const pend = await db.rpc(ana, 'resident_pending_announcement', { p_tenant: A });
  assert.equal(pend.attachments.length, 3);

  // Leitura: destinatário e equipe sim; morador de outra unidade não.
  const can = async (who, p) => (await db.as(who, `select app.can_read_announcement_file($1) ok`, [p]))[0].ok;
  assert.deepEqual([await can(ana, pdf.path), await can(sind, pdf.path), await can(bia, pdf.path), await can(sindB, pdf.path)], [true, true, false, false]);

  // Validações.
  const big = await file('pdf', 'application/pdf', 'Grande.pdf', 21 * 1024 * 1024);
  await assert.rejects(send([big]), /20 MB/);
  const many = await Promise.all([1, 2, 3, 4, 5, 6].map((i) => file('pdf', 'application/pdf', `Doc ${i}.pdf`)));
  await assert.rejects(send(many), /5 arquivos/);
  const fake = await file('pdf', 'application/x-msdownload', 'Falso.pdf');
  await assert.rejects(send([fake]), /tipo/i, 'extensão .pdf com conteúdo de executável');
  await assert.rejects(send([{ path: `${B}/announcement-files/${hex()}.pdf`, name: 'x.pdf', mime: 'application/pdf' }]), /anexo/i);
  await assert.rejects(send([{ ...pdf, name: '../../etc.pdf' }]), /nome/i);
  await assert.rejects(send([pdf]), /já foi usado/i, 'mesmo arquivo em dois comunicados');

  // Vídeo: MP4/MOV/WebM até 50 MB; upload na pasta do condomínio; vídeo acima de 50 MB e AVI recusados.
  await up(sind, `${A}/announcement-files/${hex()}.mp4`);
  await assert.rejects(up(sind, `${A}/announcement-files/${hex()}.avi`), /row-level|policy|permission/i, 'avi');
  const mp4 = await file('mp4', 'video/mp4', 'Aviso da reforma.mp4', 45 * 1024 * 1024);
  const mov = await file('mov', 'video/quicktime', 'Gravado no iPhone.mov');
  const rv = await send([mp4, mov]);
  const [nv] = (await db.rpc(ana, 'my_notifications', { p_tenant: A, p_unread: false, p_before: null, p_limit: 5 })).items;
  assert.equal(nv.id && rv.attachments, 2);
  assert.deepEqual(nv.attachments.map((x) => [x.name, x.kind]), [['Aviso da reforma.mp4', 'video'], ['Gravado no iPhone.mov', 'video']]);
  await assert.rejects(send([await file('mp4', 'video/mp4', 'Enorme.mp4', 51 * 1024 * 1024)]), /50 MB/);
  await assert.rejects(send([await file('mp4', 'application/pdf', 'Falso.mp4')]), /tipo/i);
  await assert.rejects(send([await file('png', 'image/png', 'Grande.png', 25 * 1024 * 1024)]), /20 MB/, 'imagem segue até 20 MB');

  // Compatibilidade: o envio antigo com p_image_path continua funcionando.
  const img = `${A}/announcements/${hex()}.jpg`;
  await db.service(`insert into storage.objects (bucket_id,name,owner,metadata) values ('tenant-private',$1,$2,'{"mimetype":"image/jpeg","size":2000}')`, [img, sind]);
  const old = await db.rpc(sind, 'announcement_send', { p_tenant: A, p_title: 'Foto', p_body: 'Imagem.', p_scope: 'all', p_blocks: null, p_units: null, p_image_path: img });
  assert.equal(old.recipients, 3);
  const hist = await db.rpc(sind, 'announcement_list', { p_tenant: A });
  assert.equal(hist.find((h) => h.id === r.id).attachments.length, 3);

  // Privilégios.
  const [g] = await db.sql(`select has_function_privilege('anon','public.announcement_send_v2(uuid,text,text,text,text[],uuid[],jsonb)','execute') anon`);
  assert.equal(g.anon, false);
});
