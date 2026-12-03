// Conferência da leitura com os moradores (casos reais do Azaléia, dez/2026):
// etiqueta "5A / 3" para a unidade cadastrada "5A 03"; bloco e unidade trocados ("2 / 3B" = "3B 02").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb } from './harness.mjs';

test('match_recipient: zero à esquerda e bloco/unidade trocados viram "matched" quando o nome confere', async () => {
  const db = await createDb();
  await db.sql('update plans set published = true');
  const sind = await db.createUser('s@z.invalid', { name: 'Síndica' });
  const por = await db.createUser('p@z.invalid', { name: 'Porteiro' });
  const wag = await db.createUser('w@z.invalid', { name: 'Wagner Luis de Paula Rosa' });
  const jul = await db.createUser('j@z.invalid', { name: 'Julie Rigon Rodrigues' });
  const T = (await db.rpc(sind, 'provision_tenant', { p_request_id: crypto.randomUUID(), p_name: 'C Z', p_slug: 'c-zero',
    p_document: '11444777000161', p_timezone: 'America/Sao_Paulo', p_plan_code: 'prime', p_cycle: 'monthly' })).tenant_id;
  await db.sql(`insert into tenant_memberships(tenant_id,user_id,role,status) values($1,$2,'porteiro','active')`, [T, por]);
  const unit = async (block, label) => (await db.sql(`insert into units(tenant_id,block,label) values($1,$2,$3) returning id`, [T, block, label]))[0].id;
  const u5a03 = await unit('5A', '03'); const u5a13 = await unit('5A', '13'); const u3b02 = await unit('3B', '02'); await unit('2', '3');
  for (const [u, who] of [[u5a03, wag], [u3b02, jul]]) {
    await db.sql(`insert into tenant_memberships(tenant_id,user_id,role,status) values($1,$2,'morador','active')`, [T, who]);
    await db.sql(`insert into unit_memberships(tenant_id,unit_id,user_id,status) values($1,$2,$3,'active')`, [T, u, who]);
  }
  const m = (name, block, unitL) => db.rpc(por, 'match_recipient', { p_tenant: T, p_name: name, p_block: block, p_unit: unitL });

  let r = await m('Wagner Luis de Paula Rosa', '5A', '3');
  assert.deepEqual([r.status, r.unit_id], ['matched', u5a03], '"3" = "03" no mesmo bloco');
  r = await m('Wagner Luis de Paula Rosa', '5A', '03');
  assert.deepEqual([r.status, r.unit_id], ['matched', u5a03], 'continua igual ao que já funcionava');
  r = await m('Fulano Sem Cadastro', '5A', '3');
  assert.equal(r.status, 'unit_only', 'unidade achada, nome não confere: continua pendência');
  r = await m('Wagner Luis de Paula Rosa', '5A', '1');
  assert.notEqual(r.status, 'matched', '"1" não vira "13" (só zero à esquerda conta)');

  r = await m('Julie Rigon Rodrigues', '2', '3B');
  assert.deepEqual([r.status, r.unit_id], ['matched', u3b02], 'bloco e unidade trocados, nome confirma a unidade');
  r = await m('Outra Pessoa', '2', '3B');
  assert.notEqual(r.status, 'matched', 'troca sem o nome confirmar não registra sozinha');
});
