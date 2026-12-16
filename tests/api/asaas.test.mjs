// Testes Asaas + coexistência InfinitePay com fetch simulado (zero chamadas externas).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crc32 } from 'node:zlib';

const TOKEN = 't'.repeat(40);
Object.assign(process.env, {
  SUPABASE_URL: 'http://127.0.0.1:9',
  SUPABASE_ANON_KEY: 'anon',
  SUPABASE_SERVICE_ROLE_KEY: 'svc',
  APP_URL: 'https://app.example',
  INFINITEPAY_HANDLE: 'loja-teste',
  ASAAS_ENV: 'sandbox',
  ASAAS_API_KEY: '$aact_hmlg_chave_ficticia',
  ASAAS_WEBHOOK_TOKEN: TOKEN,
});

const calls = [];
let checkoutResponse;
let asaasPaymentStatus = 'RECEIVED';
let asaasPaymentValue = 169;
// Configuração da administração global (tabela billing_provider_settings).
let providerConfig = { enabled: ['asaas', 'infinitepay'], default: 'asaas' };
const CHK_ID = '131ca662-56c8-4479-b5b3-fd61a413fce7';

globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : null;
  calls.push({ u, method: init.method || 'GET', headers: init.headers, body });
  if (u.endsWith('/auth/v1/user')) return Response.json({ id: 'u1', email: 'gestor@cond.invalid' });
  if (u.endsWith('/rpc/prepare_proposal_billing')) {
    return Response.json({ order_id: 'o1', order_nsu: 'pp-asaas-1', amount_cents: 16900, description: 'Portaria Prime — Profissional (monthly)' });
  }
  if (u.endsWith('/rpc/billing_provider_config')) return Response.json(providerConfig);
  if (u.endsWith('/rpc/claim_checkout_provider')) return Response.json({ claimed: true, provider: body.p_provider });
  if (u.endsWith('/rpc/finish_checkout_provider')) return Response.json(true);
  if (u === 'https://api-sandbox.asaas.com/v3/checkouts') {
    return Response.json(checkoutResponse ?? { id: CHK_ID, link: `https://sandbox.asaas.com/checkoutSession/show/${CHK_ID}` });
  }
  if (u === 'https://api.checkout.infinitepay.io/links') {
    return Response.json({ url: 'https://checkout.infinitepay.io/loja-teste/abc' });
  }
  if (u.includes('/rest/v1/payment_events')) return Response.json([{ id: 'ev-1' }]);
  if (u === 'https://api-sandbox.asaas.com/v3/payments/pay_ok_1') {
    return Response.json({ id: 'pay_ok_1', status: asaasPaymentStatus, value: asaasPaymentValue, checkoutSession: CHK_ID, externalReference: 'pp-asaas-1', billingType: 'PIX' });
  }
  if (u.endsWith('/rpc/apply_verified_asaas_payment')) return Response.json({ result: 'activated' });
  if (u.endsWith('/rpc/finish_payment_event')) return Response.json(null);
  throw new Error(`fetch inesperado: ${u}`);
};

const { POST: billingPost, GET: billingGet } = await import('../../api/billing/[action].ts');
const { POST: webhookPost } = await import('../../api/webhooks/infinitepay.ts');
const { asaasEnabled } = await import('../../api/_lib/asaas.ts');

test('Profissional anual: nome de até 30 caracteres, descrição completa e PNG íntegro no checkout', async () => {
  const { createAsaasCheckout } = await import('../../api/_lib/asaas.ts');
  const description = 'Portaria Prime — Profissional (annual)';
  calls.length = 0;
  await createAsaasCheckout({ orderNsu: 'pp-annual', amountCents: 12345, description, redirectUrl: 'https://app.example/checkout/retorno' });
  const [item] = calls.find(c => c.u.endsWith('/v3/checkouts')).body.items;
  assert.ok(item.name.length > 0 && item.name.length <= 30, `Nome enviado: ${item.name.length} caracteres`);
  assert.equal(item.description, description);
  assert.equal(item.value, 123.45);
  const png = Buffer.from(item.imageBase64, 'base64');
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  for (let pos = 8; pos < png.length;) {
    const end = pos + 8 + png.readUInt32BE(pos);
    assert.equal(crc32(png.subarray(pos + 4, end)), png.readUInt32BE(end));
    pos = end + 4;
  }
});

test('providers lista Asaas como padrão e mantém InfinitePay disponível', async () => {
  const r = await billingGet(new Request('http://x/api/billing/providers'));
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { providers: ['asaas', 'infinitepay'], defaultProvider: 'asaas' });
});

test('checkout padrão usa Asaas com valor do servidor; provider=infinitepay continua funcionando', async () => {
  calls.length = 0;
  const r1 = await billingPost(new Request('http://x/api/billing/checkout', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer jwt' },
    body: JSON.stringify({ tenantId: '11111111-2222-4333-8444-555555555555', amount_cents: 1 }),
  }));
  assert.equal(r1.status, 200, await r1.clone().text());
  const d1 = await r1.json();
  assert.equal(d1.provider, 'asaas');
  assert.equal(d1.checkoutUrl, `https://sandbox.asaas.com/checkoutSession/show/${CHK_ID}`);
  const chkCall = calls.find((c) => c.u.endsWith('/v3/checkouts'));
  assert.equal(chkCall.body.items[0].value, 169);
  assert.equal(chkCall.body.externalReference, 'pp-asaas-1');

  calls.length = 0;
  const r2 = await billingPost(new Request('http://x/api/billing/checkout', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer jwt' },
    body: JSON.stringify({ tenantId: '11111111-2222-4333-8444-555555555555', provider: 'infinitepay' }),
  }));
  assert.equal(r2.status, 200, await r2.clone().text());
  const d2 = await r2.json();
  assert.equal(d2.provider, 'infinitepay');
  assert.match(d2.checkoutUrl, /infinitepay\.io/);
});

test('webhook Asaas exige token, reconsulta /payments/{id} e ignora valor falsificado no payload', async () => {
  const bad = await webhookPost(new Request('http://x/api/webhooks/asaas', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'asaas-access-token': 'errado' },
    body: JSON.stringify({ id: 'evt_1', event: 'PAYMENT_RECEIVED', payment: { id: 'pay_ok_1', value: 1 } }),
  }));
  assert.equal(bad.status, 401);

  calls.length = 0;
  asaasPaymentStatus = 'RECEIVED';
  asaasPaymentValue = 169;
  const ok = await webhookPost(new Request('http://x/api/webhooks/asaas', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'asaas-access-token': TOKEN },
    body: JSON.stringify({ id: 'evt_1', event: 'PAYMENT_RECEIVED', payment: { id: 'pay_ok_1', value: 0.01 } }),
  }));
  assert.equal(ok.status, 200);
  const queued = calls.find((c) => c.u.includes('/rest/v1/payment_events')).body;
  assert.deepEqual(queued.payload, { provider: 'asaas', event: 'PAYMENT_RECEIVED', event_id: 'evt_1', payment_id: 'pay_ok_1' });
  assert.equal(calls.some((c) => c.u.includes('/v3/payments/')), false, 'webhook responde após persistir; worker consulta o provedor');
  const fetchMock = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.endsWith('/rpc/claim_payment_events')) return Response.json([{ id: 'ev-1', ...queued }]);
    if (u.endsWith('/rpc/billing_tick')) return Response.json({});
    if (u.endsWith('/rpc/finish_payment_event') || u.includes('/v3/payments/') || u.endsWith('/rpc/apply_verified_asaas_payment')) return fetchMock(url, init);
    if (u.includes('/rest/v1/')) return Response.json([]);
    throw Error('URL inesperada no worker');
  };
  const savedSecret = process.env.CRON_SECRET;
  process.env.CRON_SECRET = 'c'.repeat(40);
  try {
    const { GET } = await import('../../api/jobs/tick.ts');
    const response = await GET(new Request('http://x/api/jobs/tick', { headers: {authorization: `Bearer ${process.env.CRON_SECRET}`} }));
    assert.equal(response.status, 200, await response.clone().text());
  } finally {
    globalThis.fetch = fetchMock;
    if (savedSecret === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = savedSecret;
  }
  const completed = calls.find((c) => c.u.endsWith('/rpc/finish_payment_event'));
  assert.equal(completed?.body.p_status, 'processed');
  const apply = calls.find((c) => c.u.endsWith('/rpc/apply_verified_asaas_payment'));
  assert.equal(apply.body.p_amount_cents, 16900, 'usa o valor retornado por GET /payments/{id}, nunca o do webhook');
  assert.equal(apply.body.p_checkout_id, CHK_ID);
});

test('trava de ambiente bloqueia chave sandbox quando VERCEL_ENV=production', () => {
  process.env.VERCEL_ENV = 'production';
  try {
    assert.equal(asaasEnabled(), false);
  } finally {
    delete process.env.VERCEL_ENV;
  }
});

const checkout = (body) => billingPost(new Request('http://x/api/billing/checkout', {
  method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer jwt' },
  body: JSON.stringify({ tenantId: '11111111-2222-4333-8444-555555555555', ...body }),
}));

test('administração liga só o Asaas: InfinitePay some da lista e é recusada mesmo se pedida', async () => {
  providerConfig = { enabled: ['asaas'], default: 'asaas' };
  try {
    const r = await billingGet(new Request('http://x/api/billing/providers'));
    assert.deepEqual(await r.json(), { providers: ['asaas'], defaultProvider: 'asaas' });
    calls.length = 0;
    const blocked = await checkout({ provider: 'infinitepay' });
    assert.equal(blocked.status, 400);
    assert.match((await blocked.json()).error, /InfinitePay não está habilitado/);
    assert.equal(calls.some((c) => c.u.includes('infinitepay.io')), false, 'nenhum link InfinitePay criado');
    assert.equal(calls.some((c) => c.u.endsWith('/rpc/claim_checkout_provider')), false, 'nada reservado');
    const ok = await checkout({});
    assert.equal((await ok.json()).provider, 'asaas');
  } finally { providerConfig = { enabled: ['asaas', 'infinitepay'], default: 'asaas' }; }
});

test('meio ligado na administração mas sem chave no servidor não aparece', async () => {
  providerConfig = { enabled: ['asaas', 'infinitepay'], default: 'infinitepay' };
  const saved = process.env.INFINITEPAY_HANDLE; delete process.env.INFINITEPAY_HANDLE;
  try {
    const r = await billingGet(new Request('http://x/api/billing/providers'));
    assert.deepEqual(await r.json(), { providers: ['asaas'], defaultProvider: 'asaas' });
  } finally { process.env.INFINITEPAY_HANDLE = saved; providerConfig = { enabled: ['asaas', 'infinitepay'], default: 'asaas' }; }
});

test('nenhum meio disponível: checkout recusa sem criar link', async () => {
  providerConfig = { enabled: [], default: null };
  try {
    calls.length = 0;
    const r = await checkout({});
    assert.equal(r.status, 503);
    assert.equal(calls.some((c) => c.u.includes('/v3/checkouts') || c.u.includes('infinitepay.io')), false);
  } finally { providerConfig = { enabled: ['asaas', 'infinitepay'], default: 'asaas' }; }
});

test('checkout: resposta só com UUID ou com link por parâmetro produz URL oficial; inconsistências não liberam retry', async () => {
  const { createAsaasCheckout } = await import('../../api/_lib/asaas.ts');
  const create = () => createAsaasCheckout({ orderNsu:'pedido-ficticio', amountCents:12345, description:'Plano anual', redirectUrl:'https://app.example/retorno' });
  const url = 'https://sandbox.asaas.com/checkoutSession/show?id=' + CHK_ID;
  try {
    for (const response of [{id:CHK_ID},{id:CHK_ID,link:url}]) {
      checkoutResponse = response;
      assert.deepEqual(await create(), {id:CHK_ID,url});
    }
    // Formato real de produção (16/12/2026): prefixo numérico antes de /checkoutSession.
    const prefixed = `https://sandbox.asaas.com/000/checkoutSession/show/${CHK_ID}`;
    checkoutResponse = { id: CHK_ID, link: prefixed };
    assert.deepEqual(await create(), { id: CHK_ID, url: prefixed });
    for (const response of [{id:'-'.repeat(36)},{id:CHK_ID,link:'https://example.invalid/'},{id:CHK_ID,link:url.replace(CHK_ID,crypto.randomUUID())},
      {id:CHK_ID,link:`https://sandbox.asaas.com/x/checkoutSession/show/${CHK_ID}`},{id:CHK_ID,link:`https://sandbox.asaas.com/000/outra/checkoutSession/show/${CHK_ID}`}]) {
      checkoutResponse = response;
      await assert.rejects(create(), e => e.ambiguous === true);
    }
  } finally { checkoutResponse = undefined; }
});
