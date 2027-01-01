// C08 e M04 · foto da etiqueta: várias execuções ao mesmo tempo, interrupção em cada etapa e conflito de conteúdo.
// Banco com todas as migrations, armazenamento simulado e fotos fictícias. O mesmo arquivo roda na versão anterior para mostrar o defeito.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDb } from '../db/harness.mjs';
import { condos, lot, restDb, serial } from '../lab/rest-db.mjs';
import { runBatches } from '../../api/_lib/batch-worker.ts';

const db = await createDb(), rules = {}, lab = restDb(serial(db), { copyMs: 60, fault: (x) => rules.fault?.(x), after: (x) => rules.after?.(x) }), [A, B] = await condos(db, 2);
const deps = { read: async () => ({ carrier: 'Loja', recipientName: 'Ana Souza', block: 'A', unit: '101', trackingCode: 'TX' + crypto.randomUUID().slice(0, 8).toUpperCase() + '9', alerts: [] }) }, idle = { read: async () => { throw new Error('sem leitura'); } };
/** Item já registrado como encomenda, com a foto ainda no temporário do lote. */
const ready = async (c, n = 1) => { const l = await lot(db, lab, c, n); for (const id of l.items) { await db.service('select public.batch_claim_items(40, $1::uuid)', [l.id]); await db.service(`select public.batch_receive($1, $2, 'Ana Souza', 'Loja', $3)`, [id, c.U, 'TX' + crypto.randomUUID().slice(0, 13).toUpperCase().replace('-', '')]); } lab.objects.stats.copies = 0; lab.objects.stats.removed.length = 0; return l; };
const items = (l) => db.sql('select * from package_batch_items where batch_id = $1 order by position', [l.id]);
const finals = (pkg) => [...lab.files.keys()].filter((p) => p.includes(`/packages/${pkg}/`)), links = async (pkg) => (await db.sql(`select count(*)::int n from package_attachments where package_id = $1 and kind = 'label_photo'`, [pkg]))[0].n;
const go = (n, batch) => Promise.all(Array.from({ length: n }, (_, i) => runBatches(lab.svc, idle, { budgetMs: 1, batchId: i % 2 ? batch : null }))), expire = () => db.sql(`update package_batch_items set photo_locked_until = now() - interval '1 second' where photo_locked_until is not null`).catch(() => {});
const photos = (rs) => rs.reduce((s, r) => s + r.photos, 0);

test('duas e dez execuções ao mesmo tempo: uma cópia, um vínculo, um sucesso por item', async () => {
  for (const n of [2, 10]) for (const c of [A, B]) {
    const l = await ready(c), total = photos(await go(n, l.id)), [it] = await items(l);
    assert.equal(finals(it.package_id).length, 1, `${n} execuções: ${finals(it.package_id).length} cópias`); assert.equal(await links(it.package_id), 1); assert.equal(total, 1, 'um sucesso contado'); assert.equal(it.photo_done, true); assert.ok(it.photo_path.startsWith(`${c.T}/packages/${it.package_id}/`)); assert.equal(lab.objects.stats.copies, 1);
  }
  const l = await ready(A, 6), total = photos(await go(5, l.id)); assert.equal(total, 6); for (const it of await items(l)) { assert.equal(finals(it.package_id).length, 1); assert.equal(await links(it.package_id), 1); }
});

test('disparo do lote e agendador juntos, com leitura: cada etiqueta vira uma encomenda e uma foto', async () => {
  const l = await lot(db, lab, B, 1); await Promise.all([runBatches(lab.svc, deps, { budgetMs: 16_000, batchId: l.id }), runBatches(lab.svc, deps, { budgetMs: 16_000 })]); await expire(); await go(2, l.id);
  const [it] = await items(l); assert.ok(it.package_id); assert.equal(finals(it.package_id).length, 1); assert.equal(await links(it.package_id), 1);
});

test('interrupção antes da cópia, depois da cópia, depois do vínculo e na confirmação: a retomada conclui sem duplicar', async () => {
  for (const [where, set] of [['antes da cópia', { fault: (x) => x.fn === 'storage.copy' && new Error('processo encerrado') }], ['depois da cópia', { after: (x) => x.fn === 'storage.copy' && new Error('resposta perdida') }],
    ['antes do vínculo', { fault: (x) => x.fn === 'batch_photo_attach' && new Error('banco indisponível') }], ['depois do vínculo', { after: (x) => x.fn === 'batch_photo_attach' && new Error('resposta perdida') }],
    ['na leitura da cópia', { fault: (x) => x.fn === 'storage.download' && x.args.p.includes('/packages/') && new Error('tempo esgotado') }]]) {
    const l = await ready(A); Object.assign(rules, set); const first = photos(await go(1, l.id)); rules.fault = rules.after = undefined;
    const [mid] = await items(l); if (!mid.photo_done) assert.ok(lab.files.has(mid.photo_path), `${where}: original preservado`); await expire(); await go(2, l.id); await expire(); await go(1, l.id);
    const [it] = await items(l); assert.equal(it.photo_done, true, where); assert.equal(finals(it.package_id).length, 1, where); assert.equal(await links(it.package_id), 1, where); assert.ok(first <= 1); assert.equal(it.photo_state, null);
  }
});

test('arquivo final com outro conteúdo: para, aponta o conflito, não sobrescreve e não apaga', async () => {
  const l = await ready(A), [it] = await items(l), dest = `${A.T}/packages/${it.package_id}/label-1-${it.id}.jpg`; await lab.objects.put(dest, Buffer.from('outra foto')); const r = await go(2, l.id), [now] = await items(l);
  assert.equal(now.photo_state, 'conflito'); assert.match(now.photo_note, /conteúdo diferente/); assert.equal(photos(r), 0); assert.equal(lab.files.get(dest).toString(), 'outra foto'); assert.ok(lab.files.has(now.photo_path)); assert.equal(await links(it.package_id), 0);
  await expire(); await go(2, l.id); assert.equal((await items(l))[0].photo_state, 'conflito', 'não fica tentando sozinho');
});

test('encomenda que já tem outra foto de etiqueta: o vínculo existente vale e o item vai para revisão', async () => {
  const l = await ready(B), [it] = await items(l), other = `${B.T}/packages/${it.package_id}/label-1-aaaaaaaaaaaaaaaa.jpg`; await lab.objects.put(other, Buffer.from('foto anterior')); await db.sql(`insert into package_attachments (tenant_id, package_id, kind, object_path, position) values ($1, $2, 'label_photo', $3, 1)`, [B.T, it.package_id, other]);
  await go(1, l.id); const [now] = await items(l); assert.equal(now.photo_state, 'conflito'); assert.ok(lab.files.has(now.photo_path)); assert.equal(await links(it.package_id), 1);
});

test('falha repetida: espera crescente, limite e fila de revisão; agendador anterior respeita a reserva', async () => {
  const l = await ready(A); rules.fault = (x) => x.fn === 'storage.download' && new Error('fora do ar'); for (let i = 0; i < 9; i++) { await expire(); await go(1, l.id); } rules.fault = undefined; const [it] = await items(l); assert.equal(it.photo_state, 'revisar'); assert.equal(it.photo_done, false); assert.ok(lab.files.has(it.photo_path));
  const k = await ready(B), claimed = (await lab.rpc('batch_photo_claim', { p_limit: 10 })).data; assert.ok(claimed.some((x) => x.id === k.items[0])); assert.deepEqual((await lab.rpc('batch_photo_pending', { p_limit: 10 })).data, [], 'a versão anterior não pega item reservado'); await expire();
  const old = (await lab.rpc('batch_photo_pending', { p_limit: 10 })).data; assert.equal(old.length, 1); assert.deepEqual((await lab.rpc('batch_photo_claim', { p_limit: 10 })).data, [], 'nem a nova pega o da anterior'); assert.equal((await lab.rpc('batch_photo_attach', { p_item: k.items[0], p_token: claimed[0].token, p_path: claimed[0].dest })).data, 'perdido', 'reserva vencida não conclui');
});
