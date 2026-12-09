// Fila de avisos: condomínio com número no motor Whaileys (assistant_channels) envia TODOS os avisos de WhatsApp por lá,
// nunca pela Evolution. Só texto: comprovante e vídeo vão como link. Sessão fechada = aviso espera (sem gastar tentativa).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GET as tick } from '../../api/jobs/tick.ts';

const ENV = { SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'svc', CRON_SECRET: 'c'.repeat(40),
  APP_URL: 'https://portariaprime.com.br', EVOLUTION_API_URL: 'https://evo.test', EVOLUTION_API_KEY: 'k', WHAILEYS_API_URL: 'https://wh.test' };
const INST = 'ppia-304f1cc1-828d-4672-b64c-dc47998978a4';
const job = (id, event) => ({ id, tenant_id: 'T1', event, channel: 'whatsapp', recipient: '5519988887777', ref_id: 'P1', payload: { package_id: 'P1' }, attempts: 1 });
const ctx = { tenant_name: 'Cond A', tenant_slug: 'cond-a', timezone: 'America/Sao_Paulo', unit: { label: '101' },
  package: { carrier: 'Shopee', received_at: '2026-12-08T12:00:00Z', picked_up_at: '2026-12-08T13:00:00Z', picked_up_by: 'Ana', protocol: 'PX1', pdf_path: 'r/x.pdf' },
  whatsapp: { instance: 'pp-11111111-aaaa', enabled: true } };

async function run({ events = ['package_received', 'package_received'], state = 'open', sendStatus = 200, channel = true, paceFree = 99 } = {}) {
  const saved = { ...process.env }; Object.assign(process.env, ENV);
  const fetch0 = globalThis.fetch; const log = { rpc: [], sent: [], evo: 0, storage: 0, checks: 0 };
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url); const body = init.body ? JSON.parse(init.body) : {};
    if (u.startsWith('https://evo.test')) { log.evo++; return Response.json({ instance: { state: 'open' }, key: { id: 'EVO' } }); }
    if (u === `https://wh.test/sessions/${INST}`) { log.checks++; return Response.json({ state, qr: null, me: null }); }
    if (u === `https://wh.test/sessions/${INST}/send`) {
      log.sent.push({ key: init.headers?.['x-api-key'], ...body });
      return sendStatus === 200 ? Response.json({ messageId: `WH${log.sent.length}` }) : Response.json({ error: 'x' }, { status: sendStatus });
    }
    if (u.includes('/storage/v1/')) { log.storage++; return new Response(new Uint8Array([37, 80, 68, 70])); }
    if (u.includes('/rest/v1/assistant_channels')) return Response.json(channel ? [{ instance: INST, token: 'tok-condominio' }] : []);
    const m = /\/rpc\/([a-z_]+)$/.exec(u);
    if (m) {
      log.rpc.push([m[1], body]);
      if (m[1] === 'claim_notification_jobs_paced') return Response.json(events.map((e, i) => job(`J${i + 1}`, e)));
      if (m[1] === 'notification_is_authorized') return Response.json(true);
      if (m[1] === 'notification_context') return Response.json(structuredClone(ctx));
      if (m[1] === 'consume_whatsapp') return Response.json(true);
      if (m[1] === 'defer_notification_job') return Response.json('waiting');
      if (m[1] === 'package_whatsapp_slot_begin') return Response.json(paceFree-- > 0 ? 'aaaaaaaa-1111-4222-8333-123456789012' : null);
      return Response.json(null);
    }
    return Response.json([]);
  };
  try {
    const r = await tick(new Request('https://portariaprime.com.br/api/jobs/tick?fila=1', { headers: { authorization: `Bearer ${'c'.repeat(40)}` } }));
    return { ...log, status: r.status };
  } finally { globalThis.fetch = fetch0; process.env = saved; }
}
const calls = (log, fn) => log.rpc.filter(([f]) => f === fn).map(([, a]) => a);

test('avisos de encomenda saem pelo número Whaileys do condomínio, com o token dele, nunca pela Evolution', async () => {
  const r = await run();
  assert.equal(r.status, 200);
  assert.equal(r.evo, 0, 'Evolution não é chamada');
  assert.deepEqual(r.sent.map((s) => [s.key, s.to]), [['tok-condominio', '5519988887777'], ['tok-condominio', '5519988887777']]);
  assert.match(r.sent[0].text, /Chegou uma encomenda/);
  assert.equal(calls(r, 'consume_whatsapp').length, 2, 'franquia contada por aviso');
  assert.deepEqual(calls(r, 'complete_notification_job').map((c) => [c.p_status, c.p_provider_ref]), [['accepted', 'WH1'], ['accepted', 'WH2']]);
  assert.equal(r.status, 200);
  assert.equal(r.checks, 1, 'estado da sessão consultado uma vez por rodada');
  assert.ok(calls(r, 'package_whatsapp_slot_begin').every((c) => c.p_instance === INST), 'ritmo por número do Whaileys');
});

test('ritmo: sem vaga no minuto, o segundo aviso volta para a fila sem gastar franquia', async () => {
  const r = await run({ paceFree: 1 });
  assert.equal(r.sent.length, 1);
  assert.deepEqual(calls(r, 'package_whatsapp_requeue'), [{ p_job: 'J2', p_instance: INST }]);
  assert.equal(calls(r, 'consume_whatsapp').length, 1);
});

test('retirada: só texto com o link do comprovante, sem baixar o PDF', async () => {
  const r = await run({ events: ['package_picked_up'] });
  assert.equal(r.storage, 0, 'PDF não é baixado');
  assert.equal(r.sent.length, 1);
  assert.match(r.sent[0].text, /Comprovante \(requer login\): https:\/\/portariaprime\.com\.br\//);
});

test('número do Whaileys desconectado: avisos esperam a reconexão, sem enviar nem gastar franquia', async () => {
  const r = await run({ state: 'disconnected' });
  assert.equal(r.sent.length, 0);
  assert.equal(r.evo, 0);
  assert.equal(r.status, 200);
  assert.equal(calls(r, 'defer_notification_job').length, 2);
  assert.equal(calls(r, 'consume_whatsapp').length, 0);
  assert.equal(calls(r, 'ops_alert_whatsapp').length >= 1, true, 'síndico é avisado');
});

test('sessão cai no meio da rodada (409): o aviso e os seguintes esperam, sem marcar falha', async () => {
  const r = await run({ sendStatus: 409 });
  assert.equal(r.sent.length, 1, 'só uma tentativa até confirmar a queda');
  assert.equal(calls(r, 'defer_notification_job').length, 2);
  assert.equal(calls(r, 'complete_notification_job').length, 0);
});

test('número inválido (400): falha final, sem repetir', async () => {
  const r = await run({ events: ['package_received'], sendStatus: 400 });
  assert.deepEqual(calls(r, 'complete_notification_job').map((c) => [c.p_status, c.p_final]), [['failed', true]]);
});

test('condomínio sem número no Whaileys continua no caminho antigo (Evolution)', async () => {
  const r = await run({ channel: false, events: ['package_received'] });
  assert.equal(r.sent.length, 0);
  assert.ok(r.evo >= 1);
});
