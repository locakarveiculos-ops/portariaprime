// Decisão sugerida do pop-up: regra fixa, causa que mais pesa, sem inventar base.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { NOTES, planOf } from '../../src/ops/notes.ts';
import { decide, eventText, RULE, tone, waited, word } from '../../src/components/insight/logic.ts';

const NOW = '2026-12-29T13:00:00Z', d = (card, total, cause = {}, facts = {}, items = []) => ({ card, as_of: NOW, total, facts, items, groups: [{ key: 'cause', rows: Object.entries(cause).map(([k, n]) => ({ k, n })) }] });
test('E1 · causa que bloqueia vem antes de avisar de novo; destino leva o prazo do cartão', () => {
  const x = decide(d('stale', 9, { avisada: 6, sem_contato: 2, recusada: 1 }, { hours: 48 })); assert.equal(x.title, 'Completar o contato da unidade'); assert.equal(x.tone, 'danger'); assert.deepEqual(x.steps.map((s) => s.to), ['pessoas', 'portaria?aba=buscar', 'relatorios?status=PENDENTES&antigas=1&horas=48&em=2026-12-29T13%3A00%3A00Z']);
  assert.equal(decide(d('waiting', 3, { em_espera: 3 })).title, 'Aguardar o morador'); assert.equal(decide(d('stale', 0)).tone, 'success');
});
test('PP-49 · sem base, o texto diz que não há base; nunca trata ausência como normal', () => {
  assert.match(decide(d('occupancy', 5)).title, /Cadastrar a capacidade/); assert.equal(decide(d('a_received', 16, {}, { change: null, previous: 0 })).title, 'Sem base de comparação'); assert.match(decide(d('a_time', 0, {}, { median: null })).title, /Sem entregas/); assert.match(decide(d('a_rate', 0, {}, { rate: null })).title, /Sem base/);
});
test('PP-10 · canal caído pesa mais que contato errado; aceito não vira entregue', () => {
  assert.equal(decide(d('notification_failures', 9, { contato_invalido: 8, canal_desconectado: 1 })).title, 'Reconectar o canal'); assert.match(eventText('aviso:package_received:email:enviado'), /sem confirmação de entrega/); assert.match(eventText('aviso:package_reminder:whatsapp:criado', 2), /na fila \(2\)/);
});
test('todo cartão tem regra de cálculo; palavras sem código técnico; tempo decorrido', () => {
  for (const c of ['waiting', 'stale', 'rejected', 'unidentified', 'preregistered', 'location', 'occupancy', 'access_requests', 'notification_failures', 'receipt_failures', 'visits', 'denied', 'inside', 'passes', 'expected', 'incidents', 'today', 'a_received', 'a_rate', 'a_delivered', 'a_time', 'a_48h', 'a_units']) { assert.ok(RULE[c], c); const x = decide(d(c, 4)); assert.ok(x.title && x.why, c); assert.doesNotMatch(x.title + x.why, /undefined|NaN|null/); assert.doesNotMatch(decide(d(c, 0)).why, /undefined|NaN|null/); }
  assert.equal(word('sem_contato'), 'Sem contato para avisar'); assert.equal(tone('recusada'), 'danger'); assert.equal(waited('2026-12-26T13:00:00Z', NOW), 'há 3 dias'); assert.equal(waited('2026-12-29T12:30:00Z', NOW), 'há menos de 1 h');
});
test('PP-49 · todo número das áreas tem leitura própria, e o destino sugerido existe', () => {
  const dir = new URL('../../src/ops/', import.meta.url), files = readdirSync(dir, { recursive: true }).filter((f) => String(f).endsWith('.tsx')).map((f) => readFileSync(new URL(String(f).replace(/\\/g, '/'), dir), 'utf8')), keys = new Set(files.flatMap((s) => [...s.matchAll(/key: '([a-z0-9-]+)', area/g)].map((m) => m[1]))), labels = new Set();
  for (const s of files) for (const m of s.matchAll(/<Numbers [\s\S]*?\/>/g)) for (const l of m[0].matchAll(/\[+'([A-ZÀ-Ú][^']{2,60})',/g)) labels.add(l[1]);
  assert.ok(labels.size > 40, String(labels.size)); assert.deepEqual([...labels].filter((l) => !NOTES[l]), [], 'número sem leitura');
  for (const [l, x] of Object.entries(NOTES)) { assert.ok(x.calc.endsWith('.') && x.why.endsWith('.'), l); const a = x.go?.[1].match(/^areas\?a=(.+)$/)?.[1]; if (a) assert.ok(keys.has(a), `${l}: ${a}`); }
  assert.equal(planOf(NOTES.Vencidos, '0').tone, 'success'); assert.equal(planOf(NOTES.Vencidos, '3').tone, 'warning'); assert.equal(planOf(NOTES.Vencidos, 'Sem dados').title, 'Ainda sem base'); assert.equal(planOf(NOTES['Divergências por mil volumes'], '1.250,5').tone, 'warning');
});
