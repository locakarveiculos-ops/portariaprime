import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { POST } from '../../api/platform/users.ts';

const userId = '11111111-1111-4111-8111-111111111111';
const request = (token, extra = {}) => new Request('http://localhost/api/platform/users', {
  method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
  body: JSON.stringify({ action: 'password_reset', userId, reason: 'Recuperação solicitada pelo usuário', ...extra }),
});

test('recuperação administrativa usa Auth oficial, autorização persistente e não expõe token', async () => {
  let allowed = false, sent = 0, cooldown = false, fail = false;
  const server = createServer(async (req, res) => {
    let raw = ''; for await (const c of req) raw += c;
    const body = raw ? JSON.parse(raw) : {};
    res.setHeader('content-type', 'application/json');
    if (req.url === '/auth/v1/user') return res.end(JSON.stringify({ id: userId, email: 'operator@example.invalid' }));
    if (req.url === '/rest/v1/rpc/platform_authorize_user_action') {
      assert.equal(body.p_user, userId);
      assert.equal(body.p_action, 'password_reset');
      if (!allowed || cooldown) {
        res.statusCode = 403;
        return res.end(JSON.stringify({ code: !allowed ? '42501' : 'P0001', message: !allowed ? 'Acesso negado.' : 'Aguarde cinco minutos.' }));
      }
      cooldown = true;
      return res.end(JSON.stringify({ email: 'target@example.invalid' }));
    }
    if (req.url === '/rest/v1/rpc/password_recovery_allow') {
      assert.equal(body.p_source, 'platform'); assert.match(body.p_email_hash, /^[0-9a-f]{64}$/);
      return res.end('true');
    }
    if (req.url.startsWith('/auth/v1/admin/generate_link')) {
      assert.equal(body.type, 'recovery'); assert.equal(body.email, 'target@example.invalid');
      assert.equal(body.redirect_to ?? body.options?.redirectTo ?? new URL(req.url, 'http://x').searchParams.get('redirect_to'), 'http://127.0.0.1:3017/nova-senha');
      const link = 'https://ref.supabase.co/auth/v1/verify?token=t&type=recovery';
      return res.end(JSON.stringify({ action_link: link, properties: { action_link: link } }));
    }
    res.statusCode = 404; res.end('{}');
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  // E-mail (Resend) simulado: o link oficial sai pelo envio dos avisos, nunca na resposta.
  const fetch0 = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (!String(url).includes('api.resend.com')) return fetch0(url, init);
    sent++;
    const mail = JSON.parse(init.body);
    assert.deepEqual([].concat(mail.to), ['target@example.invalid']);
    return fail ? Response.json({ name: 'rate_limit_exceeded', message: 'rate limited' }, { status: 429 }) : Response.json({ id: '00000000-0000-4000-8000-000000000002' });
  };
  const keys = ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'APP_URL', 'RESEND_API_KEY', 'RESEND_FROM_EMAIL', 'BREVO_API_KEY'];
  const previous = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  Object.assign(process.env, { SUPABASE_URL: `http://127.0.0.1:${server.address().port}`, SUPABASE_ANON_KEY: 'public-test', SUPABASE_SERVICE_ROLE_KEY: 'service-test', APP_URL: 'http://127.0.0.1:3017',
    RESEND_API_KEY: 're_test', RESEND_FROM_EMAIL: 'Portaria Prime <avisos@portariaprime.com.br>' });
  delete process.env.BREVO_API_KEY;
  try {
    assert.equal((await POST(request(null))).status, 401);
    assert.equal((await POST(request('fixture'))).status, 403);
    assert.equal(sent, 0);
    allowed = true;
    assert.equal((await POST(request('fixture', { userId: 'bad' }))).status, 400);
    assert.equal((await POST(request('fixture', { reason: 'curto' }))).status, 400);
    const ok = await POST(request('fixture'));
    assert.equal(ok.status, 200);
    assert.deepEqual(Object.keys(await ok.json()).sort(), ['message', 'ok']);
    assert.equal(sent, 1);
    assert.equal((await POST(request('fixture'))).status, 409);
    assert.equal(sent, 1, 'cooldown impede segundo envio');
    cooldown = false; fail = true;
    assert.equal((await POST(request('fixture'))).status, 502, 'provedor recusou: não vira sucesso');
  } finally {
    globalThis.fetch = fetch0;
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }
});
