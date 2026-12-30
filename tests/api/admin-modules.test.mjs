// Super Admin › Módulos: todo módulo do catálogo tem explicação, e as dependências mostradas são as do banco.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { allNeeds, inOrder, MODULE_GROUPS, MODULE_INFO } from '../../src/pages/admin/module-info.ts';

const dir = new URL('../../supabase/migrations/', import.meta.url), sql = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort().map((f) => readFileSync(new URL(f, dir), 'utf8')).join('\n');
const blocks = (table) => [...sql.matchAll(new RegExp(`insert into ${table}[^;]*?values([\\s\\S]*?);`, 'g'))].map((m) => m[1]).join('\n');
const catalog = [...blocks('public\\.module_catalog').matchAll(/\('([a-z_]+)', '[^']+', '[^']+', 'P\d'/g)].map((m) => m[1]);
const needs = [...blocks('app\\.module_needs').matchAll(/\('([a-z_]+)', '([a-z_]+)', '([^']+)'\)/g)].map((m) => m.slice(1));

test('cada módulo do catálogo tem explicação completa, sem sobra', () => {
  assert.equal(new Set(catalog).size, 51); assert.deepEqual(Object.keys(MODULE_INFO).sort(), [...new Set(catalog)].sort());
  const ids = MODULE_GROUPS.map(([id]) => id);
  for (const [key, i] of Object.entries(MODULE_INFO)) {
    assert.ok(ids.includes(i.group), key); assert.ok(i.what.length > 30 && i.who.length > 5 && i.limit.length > 15, `${key}: texto incompleto`); assert.ok(i.how.length >= 3 && i.how.every((h) => h.length > 15), `${key}: como funciona`);
    for (const s of [i.what, i.who, i.limit, i.before, ...i.how, ...Object.values(i.needs || {})].filter(Boolean)) { assert.match(s, /\.$/, `${key}: ${s}`); assert.doesNotMatch(s, /—|→|\bRPC\b|\bRLS\b/, `${key}: ${s}`); }
  }
});

test('dependências iguais às do banco', () => {
  assert.ok(needs.length >= 24);
  for (const [key, need, why] of needs) assert.equal(MODULE_INFO[key].needs?.[need], why, `${key} › ${need}`);
  const extra = Object.entries(MODULE_INFO).flatMap(([k, i]) => Object.keys(i.needs || {}).filter((n) => !needs.some(([a, b]) => a === k && b === n)).map((n) => `${k}:${n}`));
  assert.deepEqual(extra, ['incident:visitors'], 'só Ocorrências tem dependência de tela, fora da tabela do banco');
});

test('ordem: a base liga antes e desliga depois', () => {
  const all = Object.keys(MODULE_INFO), up = inOrder(all, true), down = inOrder(all, false);
  for (const k of all) for (const n of allNeeds(k)) { assert.ok(up.indexOf(n) < up.indexOf(k), `ligar ${n} antes de ${k}`); assert.ok(down.indexOf(k) < down.indexOf(n), `desligar ${k} antes de ${n}`); }
  assert.deepEqual([...allNeeds('shift_digest')].sort(), ['concierge', 'portaria_plus', 'visitors']);
});
