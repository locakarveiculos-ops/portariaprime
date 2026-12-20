import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { importJWK, jwtVerify } from 'jose';
import { publicKeys, mediaTicket } from '../../api/totem/_media.ts';
import { GET, POST } from '../../api/totem/[action].ts';

test('vídeo • falha fechada, JWT de uma fonte, somente leitura, validade restrita e JWKS pública', async () => {
  const t = randomUUID(),
    d = randomUUID(),
    u = randomUUID();
  delete process.env.PRIME_MEDIA_PRIVATE_KEY;
  process.env.PRIME_MEDIA_ORIGIN = 'https://midia.invalid';
  await assert.rejects(mediaTicket(t, d, u));
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  process.env.PRIME_MEDIA_PRIVATE_KEY = privateKey.export({ format: 'pem', type: 'pkcs8' });
  const {
    keys: [pub],
  } = await (await publicKeys()).json();
  assert.equal(pub.d, undefined);
  const res = await mediaTicket(t, d, u);
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
  const { token, url } = await res.json();
  assert.equal(url, 'https://midia.invalid/prime/' + t + '/' + d + '/index.m3u8');
  const key = await importJWK(pub, 'RS256');
  const { payload } = await jwtVerify(token, key, { issuer: 'portaria-prime', audience: 'prime-video' });
  assert.equal(payload.exp - payload.iat, 60);
  assert.deepEqual(payload.mediamtx_permissions, [{ action: 'read', path: 'prime/' + t + '/' + d }]);
  await assert.rejects(jwtVerify(token, key, { currentDate: new Date((payload.exp + 1) * 1000) }));
  await assert.rejects(mediaTicket(t, 'x', u));
  process.env.PRIME_MEDIA_ORIGIN = 'http://host.invalid';
  await assert.rejects(mediaTicket(t, d, u));
});
test('vídeo e voz • autenticação obrigatória, somente a chave pública usa GET', async () => {
  for (const a of ['media-ticket', 'intercom-ice']) {
    const url = 'https://prime.invalid/api/totem/' + a;
    assert.equal((await POST(new Request(url, { method: 'POST' }))).status, 401);
    assert.equal((await GET(new Request(url))).status, 404);
  }
});
