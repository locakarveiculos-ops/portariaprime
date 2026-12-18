// Foto na retirada (API): assinatura SigV4 (vetor oficial AWS), saneamento do JPEG (EXIF/GPS removidos, formatos
// falsos recusados), envio de uso único ligado à sessão, falhas do R2 sem afetar a retirada, consulta com hash
// conferido e cabeçalhos no-store, ativação bloqueada sem armazenamento e limpeza. Imagens sintéticas; R2 em memória.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sigV4, sanitizeJpeg, memoryStore, sha256, r2Config } from '../../api/_lib/pickup-photo.ts';
import { photoAction, cleanupPickupPhotos } from '../../api/_lib/pickup-photo-api.ts';

const T = '11111111-1111-4111-8111-111111111111';
const U = '22222222-2222-4222-8222-222222222222';
const KEY = `t/${T}/${'a'.repeat(32)}.jpg`;
const TOKEN = 'f'.repeat(64);

/** JPEG sintético baseline (estrutura válida; pixels irrelevantes): APP0, APP1 com "GPS", DQT, SOF0, DHT, SOS, dados, EOI. */
function fakeJpeg({ w = 640, h = 480, sof = 0xc0, exif = true, size = 9000 } = {}) {
  const seg = (m, payload) => [0xff, m, ((payload.length + 2) >> 8) & 255, (payload.length + 2) & 255, ...payload];
  const ascii = (s) => [...Buffer.from(s)];
  const parts = [0xff, 0xd8, ...seg(0xe0, ascii('JFIF\0\x01\x01\0\0\x01\0\x01\0\0'))];
  if (exif) parts.push(...seg(0xe1, ascii('Exif\0\0GPS-LATITUDE-23.5 Rua Fictícia 100')));
  parts.push(...seg(0xdb, [0, ...Array(64).fill(1)]));
  parts.push(...seg(sof, [8, h >> 8, h & 255, w >> 8, w & 255, 1, 1, 0x11, 0]));
  parts.push(...seg(0xc4, [0, ...Array(16).fill(0), 0]));
  parts.push(...seg(0xda, [1, 1, 0, 0, 63, 0]));
  while (parts.length < size - 2) parts.push(0x12, 0x34, 0x56);
  parts.push(0xff, 0xd9);
  return Uint8Array.from(parts);
}

test('SigV4 confere com o vetor oficial da AWS (GET IAM ListUsers)', () => {
  const auth = sigV4({ method: 'GET', url: new URL('https://iam.amazonaws.com/?Action=ListUsers&Version=2010-05-08'),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8', Host: 'iam.amazonaws.com', 'X-Amz-Date': '20150830T123600Z' },
    payloadHash: sha256(''), accessKey: 'AKIDEXAMPLE', secret: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY', region: 'us-east-1', service: 'iam', amzDate: '20150830T123600Z' });
  assert.match(auth, /Signature=5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7$/);
});

test('configuração do R2: só servidor, sem host do cliente; incompleta = indisponível', () => {
  assert.equal(r2Config({}), null);
  const base = { R2_PICKUP_ACCOUNT_ID: 'a'.repeat(32), R2_PICKUP_BUCKET: 'pp-retiradas-teste', R2_PICKUP_ACCESS_KEY_ID: 'k', R2_PICKUP_SECRET_ACCESS_KEY: 's' };
  assert.equal(r2Config(base).endpoint, `https://${'a'.repeat(32)}.r2.cloudflarestorage.com`);
  assert.equal(r2Config({ ...base, R2_PICKUP_ENDPOINT: 'https://evil.example.com' }), null);
  assert.equal(r2Config({ ...base, R2_PICKUP_ENDPOINT: `https://${'a'.repeat(32)}.eu.r2.cloudflarestorage.com` }).endpoint.includes('.eu.'), true);
});

test('saneamento: remove EXIF/GPS, recusa PNG, progressivo, truncado, enorme, minúsculo e dimensão acima do limite', () => {
  const src = fakeJpeg();
  const { bytes, width, height } = sanitizeJpeg(src);
  assert.deepEqual([width, height], [640, 480]);
  assert.equal(Buffer.from(bytes).includes(Buffer.from('GPS')), false, 'metadados removidos');
  assert.equal(bytes[0], 0xff); assert.equal(bytes[bytes.length - 1], 0xd9);
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, ...Array(9000).fill(0)]);
  assert.throws(() => sanitizeJpeg(png), /formato/);
  assert.throws(() => sanitizeJpeg(fakeJpeg({ sof: 0xc2 })), /codificação/);
  assert.throws(() => sanitizeJpeg(src.subarray(0, src.length - 2)), /truncado/);
  assert.throws(() => sanitizeJpeg(fakeJpeg({ size: 1500 })), /tamanho/);
  assert.throws(() => sanitizeJpeg(fakeJpeg({ size: 1024 * 1024 + 10 })), /tamanho/);
  assert.throws(() => sanitizeJpeg(fakeJpeg({ w: 4000, h: 3000 })), /dimensão/);
});

/** Supabase falso: registra chamadas e responde por RPC. */
function fakeSvc(handlers) {
  const calls = [];
  return { calls, client: { rpc: async (fn, args) => { calls.push([fn, args]); const h = handlers[fn]; return h ? h(args) : { data: null, error: null }; } } };
}
const req = (action, body, headers = {}) => new Request(`https://x.invalid/api/receipts/${action}`, {
  method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: body instanceof Uint8Array ? body : JSON.stringify(body) });
const deps = (store, user, svc) => ({ store: () => store, requireUser: async () => ({ client: user.client, user: { id: U } }), service: () => svc.client });

test('portaria: sem armazenamento pronto a oferta é sempre "sem foto", mesmo com o condomínio ativado', async () => {
  const user = fakeSvc({ pickup_photo_policy: () => ({ data: { enabled: true, notice: 'x' }, error: null }),
    pickup_photo_record: (a) => ({ data: { choice: a.p_choice, upload_token: null }, error: null }) });
  const svc = fakeSvc({});
  assert.deepEqual(await (await photoAction('photo-policy', req('photo-policy', { tenantId: T }), deps(null, user, svc))).json(), { enabled: false });
  const r = await (await photoAction('photo-record', req('photo-record', { tenantId: T, actId: U, packageIds: [U], choice: 'com_foto', termId: U }), deps(null, user, svc))).json();
  assert.equal(r.choice, 'sem_foto');
  assert.equal(user.calls.find(([f]) => f === 'pickup_photo_record')[1].p_choice, 'sem_foto');
});

test('envio: uso único da sessão do porteiro, grava sem metadados, confere no R2; replay e outro usuário recusados', async () => {
  const store = memoryStore();
  let begun = false;
  const svc = fakeSvc({
    pickup_photo_upload_begin: () => (begun ? { data: { ok: false, reason: 'token' }, error: null }
      : (begun = true, { data: { ok: true, id: 'act-1', tenant_id: T, operator_id: U, object_key: KEY }, error: null })),
    pickup_photo_upload_finish: (a) => ({ data: { ok: a.p_ok }, error: null }),
  });
  const user = fakeSvc({});
  const up = () => photoAction('photo-upload', req('photo-upload', fakeJpeg(), { 'content-type': 'image/jpeg', 'x-tenant-id': T, 'x-upload-token': TOKEN }), deps(store, user, svc));
  const r = await up();
  assert.equal(r.status, 200);
  const saved = store.objects.get(KEY);
  assert.ok(saved && !Buffer.from(saved).includes(Buffer.from('GPS')));
  const fin = svc.calls.find(([f]) => f === 'pickup_photo_upload_finish')[1];
  assert.deepEqual([fin.p_ok, fin.p_sha, fin.p_bytes], [true, sha256(saved), saved.byteLength]);
  assert.equal((await up().catch((e) => e)).status, 409, 'replay recusado');
  // Sessão de outro usuário com a autorização certa: recusado.
  const svc2 = fakeSvc({ pickup_photo_upload_begin: () => ({ data: { ok: true, id: 'a2', tenant_id: T, operator_id: '33333333-3333-4333-8333-333333333333', object_key: KEY }, error: null }) });
  const e2 = await photoAction('photo-upload', req('photo-upload', fakeJpeg(), { 'content-type': 'image/jpeg', 'x-tenant-id': T, 'x-upload-token': TOKEN }), deps(memoryStore(), user, svc2)).catch((e) => e);
  assert.equal(e2.status, 409);
  // Tipo declarado falso e PNG disfarçado.
  assert.equal((await photoAction('photo-upload', req('photo-upload', fakeJpeg(), { 'content-type': 'image/png', 'x-tenant-id': T, 'x-upload-token': TOKEN }), deps(store, user, svc)).catch((e) => e)).status, 415);
});

test('falhas: R2 fora do ar, falha depois do PUT e envio tardio não deixam foto disponível', async () => {
  const mk = (finishRes = (a) => ({ data: { ok: a.p_ok }, error: null })) => fakeSvc({
    pickup_photo_upload_begin: () => ({ data: { ok: true, id: 'act', tenant_id: T, operator_id: U, object_key: KEY }, error: null }),
    pickup_photo_upload_finish: finishRes });
  const body = () => req('photo-upload', fakeJpeg(), { 'content-type': 'image/jpeg', 'x-tenant-id': T, 'x-upload-token': TOKEN });
  const down = { put: async () => { throw new Error('R2 PUT 503'); }, head: async () => null, get: async () => null, delete: async () => {} };
  const s1 = mk();
  assert.equal((await photoAction('photo-upload', body(), deps(down, fakeSvc({}), s1)).catch((e) => e)).status, 503);
  assert.equal(s1.calls.find(([f]) => f === 'pickup_photo_upload_finish')[1].p_ok, false);
  // PUT ok mas HEAD não confirma: falha registrada.
  const ghost = { ...memoryStore(), head: async () => null };
  assert.equal((await photoAction('photo-upload', body(), deps(ghost, fakeSvc({}), mk())).catch((e) => e)).status, 503);
  // Coleta desligada entre o início e o fim: o objeto é apagado.
  const store = memoryStore();
  const late = mk((a) => (a.p_ok ? { data: { ok: false, reason: 'late' }, error: null } : { data: { ok: false }, error: null }));
  assert.equal((await photoAction('photo-upload', body(), deps(store, fakeSvc({}), late)).catch((e) => e)).status, 409);
  assert.equal(store.objects.size, 0);
  // Arquivo inválido: falha registrada, nada gravado.
  const s4 = mk(); const st4 = memoryStore();
  const bad = req('photo-upload', Uint8Array.from([0x89, 0x50, ...Array(9000).fill(1)]), { 'content-type': 'image/jpeg', 'x-tenant-id': T, 'x-upload-token': TOKEN });
  assert.equal((await photoAction('photo-upload', bad, deps(st4, fakeSvc({}), s4)).catch((e) => e)).status, 422);
  assert.equal(st4.objects.size, 0);
});

test('consulta: bytes só com hash conferido, no-store e nosniff; negativa registrada sem chave/URL', async () => {
  const store = memoryStore();
  const img = sanitizeJpeg(fakeJpeg()).bytes;
  await store.put(KEY, img, sha256(img));
  const svc = fakeSvc({});
  const ok = fakeSvc({ pickup_photo_reveal: () => ({ data: { object_key: KEY, sha256: sha256(img) }, error: null }) });
  const r = await photoAction('photo-view', req('photo-view', { tenantId: T, packageId: U, category: 'contestacao_retirada', reason: 'Morador contesta a retirada' }), deps(store, ok, svc));
  assert.equal(r.headers.get('cache-control'), 'private, no-store, max-age=0');
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('content-type'), 'image/jpeg');
  assert.deepEqual(new Uint8Array(await r.arrayBuffer()), img);
  // Hash divergente: não exibe.
  const bad = fakeSvc({ pickup_photo_reveal: () => ({ data: { object_key: KEY, sha256: 'b'.repeat(64) }, error: null }) });
  assert.equal((await photoAction('photo-view', req('photo-view', { tenantId: T, packageId: U }), deps(store, bad, svc)).catch((e) => e)).status, 409);
  // Negada pelo banco (porteiro, outro condomínio, sem senha recente…): registra e não devolve bytes.
  const denied = fakeSvc({ pickup_photo_reveal: () => ({ data: null, error: { code: '42501', message: 'Somente o síndico autorizado consulta a foto.' } }) });
  const svc2 = fakeSvc({});
  assert.equal((await photoAction('photo-view', req('photo-view', { tenantId: T, packageId: U, category: 'x' }), deps(store, denied, svc2)).catch((e) => e)).status, 403);
  const log = svc2.calls.find(([f]) => f === 'pickup_photo_log_denied');
  assert.ok(log && log[1].p_user === U && !JSON.stringify(log[1]).includes(KEY));
});

test('painel: ativar sem armazenamento recusa sem chamar o banco; desativar não depende do R2', async () => {
  const user = fakeSvc({ pickup_photo_deactivate: () => ({ data: { enabled: false }, error: null }) });
  const e = await photoAction('photo-activate', req('photo-activate', { tenantId: T, expectedVersion: 0 }), deps(null, user, fakeSvc({}))).catch((x) => x);
  assert.equal(e.status, 503);
  assert.match(e.message, /R2/);
  assert.equal(user.calls.length, 0);
  const d = await (await photoAction('photo-deactivate', req('photo-deactivate', { tenantId: T, expectedVersion: 1, idem: U }), deps(null, user, fakeSvc({})))).json();
  assert.equal(d.enabled, false);
  const conflict = fakeSvc({ pickup_photo_activate: () => ({ data: null, error: { code: '40001', message: 'A configuração foi alterada por outra pessoa.' } }) });
  assert.equal((await photoAction('photo-activate', req('photo-activate', { tenantId: T, expectedVersion: 0 }), deps(memoryStore(), conflict, fakeSvc({}))).catch((x) => x)).status, 409);
});

test('limpeza: apaga, confere a remoção e confirma; sem armazenamento deixa pendente; erro agenda nova tentativa', async () => {
  const store = memoryStore();
  await store.put(KEY, Uint8Array.from([1]), sha256(Uint8Array.from([1])));
  const svc = fakeSvc({ pickup_photo_cleanup_claim: () => ({ data: { expired: 1, stale: 0, items: [{ id: 'a1', object_key: KEY }] }, error: null }) });
  assert.deepEqual(await cleanupPickupPhotos(svc.client, store), { expired: 1, stale: 0, deleted: 1, failed: 0, pending_without_storage: 0 });
  assert.equal(store.objects.size, 0);
  assert.equal(svc.calls.find(([f]) => f === 'pickup_photo_cleanup_done')[1].p_ok, true);
  const none = await cleanupPickupPhotos(svc.client, null);
  assert.equal(none.pending_without_storage, 1);
  const broken = { ...memoryStore(), delete: async () => { throw new Error('R2 DELETE 500'); } };
  const svc3 = fakeSvc({ pickup_photo_cleanup_claim: () => ({ data: { expired: 0, stale: 0, items: [{ id: 'a1', object_key: KEY }] }, error: null }) });
  assert.equal((await cleanupPickupPhotos(svc3.client, broken)).failed, 1);
  assert.equal(svc3.calls.find(([f]) => f === 'pickup_photo_cleanup_done')[1].p_ok, false);
});
