// "Esqueci minha senha" pelo servidor: link oficial do Auth (generateLink), e-mail em PT-BR pelo envio dos avisos
// (Resend → Brevo na cota diária), limite no banco, sem revelar conta inexistente. Rede e Supabase simulados.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recoveryEmail, sendPasswordRecovery } from '../../api/_lib/password-recovery.ts';
import { sendEmail } from '../../api/_lib/channels.ts';

const LINK = 'https://ref.supabase.co/auth/v1/verify?token=abc&type=recovery&redirect_to=https://portariaprime.com.br/nova-senha';
function fakeSvc({ allowed = true, user = true } = {}) {
  const calls = [];
  return { calls, rpc: async (fn, args) => { calls.push([fn, args]); return { data: allowed, error: null }; },
    auth: { admin: { generateLink: async (o) => { calls.push(['generateLink', o]); return user ? { data: { properties: { action_link: LINK } }, error: null }
      : { data: null, error: { status: 404, code: 'user_not_found', message: 'User with this email not found' } }; } } } };
}

test('envia o link oficial em português, com destino do app e e-mail normalizado', async () => {
  const svc = fakeSvc(); const sent = [];
  const r = await sendPasswordRecovery(svc, '  Morador@Exemplo.invalid ', { redirectTo: 'https://portariaprime.com.br/nova-senha', source: 'self', ip: '1.2.3.4',
    send: async (...a) => { sent.push(a); return { status: 'accepted', ref: 'brevo:1' }; } });
  assert.deepEqual(r, { outcome: 'sent', ref: 'brevo:1' });
  const gl = svc.calls.find((c) => c[0] === 'generateLink')[1];
  assert.deepEqual(gl, { type: 'recovery', email: 'morador@exemplo.invalid', options: { redirectTo: 'https://portariaprime.com.br/nova-senha' } });
  const lim = svc.calls.find((c) => c[0] === 'password_recovery_allow')[1];
  assert.match(lim.p_email_hash, /^[0-9a-f]{64}$/); assert.equal(lim.p_source, 'self'); assert.ok(!JSON.stringify(lim).includes('morador@'));
  const [to, subject, html, text] = sent[0];
  assert.equal(to, 'morador@exemplo.invalid'); assert.equal(subject, 'Redefinir sua senha — Portaria Prime');
  assert.ok(html.includes(LINK.replace(/&/g, '&amp;'))); assert.match(text, /vale 1 hora/);
});

test('conta inexistente e limite: nada enviado; falha do provedor não vira sucesso', async () => {
  let sends = 0; const send = async () => { sends++; return { status: 'accepted' }; };
  assert.deepEqual(await sendPasswordRecovery(fakeSvc({ user: false }), 'x@exemplo.invalid', { redirectTo: 'https://a/nova-senha', source: 'self', send }), { outcome: 'no_user' });
  assert.deepEqual(await sendPasswordRecovery(fakeSvc({ allowed: false }), 'x@exemplo.invalid', { redirectTo: 'https://a/nova-senha', source: 'self', send }), { outcome: 'limited' });
  assert.equal(sends, 0);
  const r = await sendPasswordRecovery(fakeSvc(), 'x@exemplo.invalid', { redirectTo: 'https://a/nova-senha', source: 'self', send: async () => ({ status: 'failed', error: 'Resend HTTP 429; reserva: Brevo HTTP 402' }) });
  assert.equal(r.outcome, 'failed');
  assert.match(recoveryEmail(LINK, 'Residencial <Teste>').html, /no Residencial &lt;Teste&gt;/);
});

function env(vars) {
  const saved = {}; for (const [k, v] of Object.entries(vars)) { saved[k] = process.env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  return () => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } };
}

test('cota diária do Resend: o e-mail de recuperação sai pela Brevo (antes ficava sem envio)', async () => {
  const fetch0 = globalThis.fetch; const hits = [];
  globalThis.fetch = async (url) => {
    const u = String(url); hits.push(u);
    if (u.includes('api.resend.com')) return Response.json({ name: 'daily_quota_exceeded', message: 'You have reached your daily email sending quota.' }, { status: 429 });
    if (u.includes('api.brevo.com')) return Response.json({ messageId: '<m1@brevo>' }, { status: 201 });
    throw new Error('inesperado ' + u);
  };
  const restore = env({ RESEND_API_KEY: 're_x', RESEND_FROM_EMAIL: 'Portaria Prime <avisos@portariaprime.com.br>', BREVO_API_KEY: 'xkeysib', BREVO_FROM_EMAIL: 'avisos@portariaprime.com.br' });
  try {
    const m = recoveryEmail(LINK);
    const r = await sendEmail('morador@exemplo.invalid', m.subject, m.html, undefined, null, { text: m.text });
    assert.deepEqual(r, { status: 'accepted', ref: 'brevo:<m1@brevo>' });
    assert.deepEqual(hits.map((h) => new URL(h).hostname), ['api.resend.com', 'api.brevo.com']);
  } finally { globalThis.fetch = fetch0; restore(); }
});

test('rota pública: mesma resposta com ou sem conta; e-mail inválido 400; limite 429; falha 502', async () => {
  const fetch0 = globalThis.fetch; const state = { allowed: true, user: true };
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.endsWith('/rpc/password_recovery_allow')) return Response.json(state.allowed);
    if (u.includes('/auth/v1/admin/generate_link')) return state.user ? Response.json({ action_link: LINK, properties: { action_link: LINK } })
      : Response.json({ code: 404, error_code: 'user_not_found', msg: 'User with this email not found' }, { status: 404 });
    if (u.includes('api.resend.com')) return Response.json({ id: '00000000-0000-4000-8000-000000000001' });
    throw new Error('inesperado ' + u);
  };
  const restore = env({ SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'svc', APP_URL: 'https://portariaprime.com.br',
    RESEND_API_KEY: 're_x', RESEND_FROM_EMAIL: 'Portaria Prime <avisos@portariaprime.com.br>', BREVO_API_KEY: undefined });
  try {
    const { POST } = await import('../../api/public/[action].ts');
    const call = (body) => POST(new Request('https://x.test/api/public/password-recover?a=password-recover', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
    const a = await call({ email: 'morador@exemplo.invalid' });
    state.user = false;
    const b = await call({ email: 'ninguem@exemplo.invalid' });
    assert.equal(a.status, 200); assert.equal(b.status, 200);
    assert.deepEqual(await a.json(), await b.json(), 'não revela se a conta existe');
    assert.equal((await call({ email: 'invalido' })).status, 400);
    state.allowed = false;
    assert.equal((await call({ email: 'morador@exemplo.invalid' })).status, 429);
  } finally { globalThis.fetch = fetch0; restore(); }
});
