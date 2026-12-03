// Fila de envio das fotos do lote: nunca prende o lote. Poucos envios ao mesmo tempo (rede do celular),
// limite de tempo por tentativa, nova tentativa automática e erro claro no fim (Reenviar/Remover).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createUploadQueue } from '../src/lib/upload-queue.ts';

const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
function harness(run, opts = {}) {
  const states = new Map();
  const q = createUploadQueue({ run, onState: (k, s, err) => states.set(k, { s, err }), concurrency: 2, timeoutMs: 60, retries: 2, backoffMs: 5, ...opts });
  return { q, states };
}

test('no máximo 2 envios ao mesmo tempo; todos terminam', async () => {
  let live = 0, peak = 0;
  const { q, states } = harness(async () => { live++; peak = Math.max(peak, live); await wait(10); live--; });
  for (let i = 0; i < 8; i++) q.add(`f${i}`);
  await q.idle();
  assert.equal(peak, 2);
  assert.ok([...states.values()].every((x) => x.s === 'sent'));
});

test('envio que não responde vira erro (não fica "Enviando" para sempre) e libera a fila', async () => {
  const calls = [];
  const { q, states } = harness(async (k) => { calls.push(k); if (k === 'trava') await new Promise(() => {}); await wait(5); });
  q.add('trava'); q.add('ok1'); q.add('ok2');
  await q.idle();
  assert.equal(states.get('trava').s, 'error');
  assert.match(states.get('trava').err, /demorou/i);
  assert.equal(calls.filter((c) => c === 'trava').length, 3, '1 tentativa + 2 automáticas');
  assert.equal(states.get('ok1').s, 'sent'); assert.equal(states.get('ok2').s, 'sent');
});

test('falha passageira é repetida sozinha; reenviar manual funciona depois do erro', async () => {
  let n = 0;
  const { q, states } = harness(async () => { if (n++ < 1) throw new Error('rede caiu'); });
  q.add('a');
  await q.idle();
  assert.equal(states.get('a').s, 'sent', 'segunda tentativa automática enviou');
  let fail = true;
  const h = harness(async () => { if (fail) throw new Error('sem rede'); });
  h.q.add('b'); await h.q.idle();
  assert.equal(h.states.get('b').s, 'error');
  fail = false; h.q.retry('b'); await h.q.idle();
  assert.equal(h.states.get('b').s, 'sent');
});

test('removida antes de enviar não é enviada; idle resolve sem nada na fila', async () => {
  const calls = [];
  const { q } = harness(async (k) => { calls.push(k); await wait(20); });
  q.add('a'); q.add('b'); q.add('c');
  q.remove('c');
  await q.idle();
  assert.deepEqual(calls.sort(), ['a', 'b']);
  await q.idle();
});
