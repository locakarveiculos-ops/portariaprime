// Prova obrigatória do lote (dados fictícios, banco local isolado, leitor SIMULADO — não é medida de desempenho):
//  1) Híbrido: 40 fotos = 37 claras + 3 problemáticas → 37 "prontas para conferir" + 3 pendências; nada registrado
//     antes do operador; lote maior que uma invocação retoma sem perder item; confirmação coletiva → 37 encomendas
//     únicas; as 3 pendências seguem sem encomenda/aviso e podem ser resolvidas depois.
//  2) Shadow: 40 itens com comparação → zero efeitos operacionais adicionais vs. a linha de base sem comparação.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb } from '../db/harness.mjs';
import { runBatches } from '../../api/_lib/batch-worker.ts';
import { runShadow, shadowDb } from '../../api/_lib/ocr/shadow-worker.ts';

const uuid = () => crypto.randomUUID();
/** Rastreio Correios (S10) fictício e válido, único por etiqueta (a regra de duplicidade recusa rastreio repetido). */
const s10 = (n) => { const d = String(10000000 + n).slice(-8).split('').map(Number);
  const r = d.reduce((a, x, i) => a + x * [8, 6, 4, 2, 3, 5, 9, 7][i], 0) % 11; return `QB${d.join('')}${r === 0 ? 5 : r === 1 ? 0 : 11 - r}BR`; };

/** Cliente "service_role" sobre o PGlite: só rpc + storage mínimos usados pelo worker. */
function svcOver(db, files) {
  return {
    async rpc(fn, args = {}) {
      const keys = Object.keys(args);
      try {
        const rows = await db.service(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) as r`,
          keys.map((k) => (args[k] !== null && typeof args[k] === 'object' ? JSON.stringify(args[k]) : args[k])));
        return { data: rows[0].r, error: null };
      } catch (e) { return { data: null, error: { message: e.message, code: e.code } }; }
    },
    storage: { from: () => ({
      download: async (p) => (files.has(p) ? { data: new Blob([files.get(p)]), error: null } : { data: null, error: { message: 'not found' } }),
      copy: async (from, to) => { await db.service(`insert into storage.objects (bucket_id,name,metadata) values ('tenant-private',$1,'{}')`, [to]); files.set(to, files.get(from)); return { error: null }; },
      remove: async () => ({ error: null }),
    }) },
  };
}

const linesFor = (name, complement, tr) => ['CORREIOS', 'LSP-105', tr, 'DESTINATÁRIO', ...(name ? [name] : []), 'Rua das Acácias, 250', complement,
  'CEP 01234-567 São Paulo/SP', 'REMETENTE', 'Loja Exemplo Ltda'];
const regions = (lines) => ({ regions: lines.map((text, i) => ({ text, score: 0.98, box: [0.05, 0.05 + i * 0.06, 0.9, 0.09 + i * 0.06] })),
  barcodes: [{ format: 'Code128', text: lines[2], box: [0, 0, 1, 0.04] }], quality: { warnings: [] } });

async function setup(slug, doc) {
  const db = await createDb();
  await db.sql('update plans set published = true');
  const owner = await db.createUser(`owner-${slug}@b40.invalid`);
  await db.sql("insert into platform_admins (user_id, role) values ($1, 'owner')", [owner]);
  const sind = await db.createUser(`s-${slug}@b40.invalid`);
  const { tenant_id: A } = await db.rpc(sind, 'provision_tenant', { p_request_id: uuid(), p_name: `C ${slug}`, p_slug: slug, p_document: doc,
    p_timezone: 'America/Sao_Paulo', p_plan_code: 'prime', p_cycle: 'monthly' });
  const por = await db.createUser(`p-${slug}@b40.invalid`, { name: 'Porteiro Lote' });
  await db.sql("insert into tenant_memberships (tenant_id, user_id, role, status) values ($1,$2,'porteiro','active')", [A, por]);
  await db.sql('update tenant_settings set resident_release_minutes=0 where tenant_id=$1', [A]);
  // 37 moradores fictícios em unidades distintas + o caso das duas orientações (12B/23 e 23/12B).
  const people = [];
  const add = async (name, block, label) => {
    const [{ id: u }] = await db.sql('insert into units (tenant_id, block, label) values ($1,$2,$3) returning id', [A, block, label]);
    const id = await db.createUser(`${name.replace(/\W/g, '').toLowerCase()}-${slug}@b40.invalid`, { name });
    await db.sql("insert into tenant_memberships (tenant_id, user_id, role, status) values ($1,$2,'morador','active')", [A, id]);
    await db.sql('insert into unit_memberships (tenant_id, unit_id, user_id) values ($1,$2,$3)', [A, u, id]);
    await db.sql("insert into resident_contacts (tenant_id, unit_id, user_id, name, email, active) values ($1,$2,$3,$4,$5,true) on conflict do nothing", [A, u, id, name, `${id.slice(0, 8)}@b40.invalid`]).catch(() => {});
    return u;
  };
  const FIRST = ['Bia', 'Caio', 'Davi', 'Edu', 'Fabi', 'Gil', 'Hugo', 'Iara', 'Jade', 'Kiko', 'Lia', 'Mel', 'Nina'];
  for (let i = 0; i < 37; i++) {
    const name = `${FIRST[i % FIRST.length]} Teste${String.fromCharCode(65 + Math.floor(i / 26))}${String.fromCharCode(97 + (i % 26))}`; // só letras
    people.push({ name, block: String(1 + (i % 9)), unit: String(100 + i), unitId: await add(name, String(1 + (i % 9)), String(100 + i)) });
  }
  await add('Ana Martins', '12B', '23'); await add('Carlos Souza', '23', '12B');
  await db.rpc(owner, 'platform_ocr_pilot_set', { p_tenant: A, p_reason: 'Piloto único do ensaio' });
  const on = (cfg) => db.rpc(owner, 'platform_ocr_policy_set', { p_tenant: A, p_cfg: JSON.stringify(cfg), p_reason: 'Ensaio local do lote de 40' });
  return { db, A, por, people, on };
}

async function makeBatch(db, A, por, specs, files) {
  const b = await db.rpc(por, 'batch_create', { p_tenant: A, p_courier: 'Entregador Lote', p_carrier: null, p_received_by_name: 'Portaria' });
  const byPath = new Map();
  for (let i = 0; i < specs.length; i++) {
    const path = `${A}/batches/${b.id}/${String(i + 1).padStart(32, '0')}.jpg`;
    await db.service(`insert into storage.objects (bucket_id,name,owner,metadata) values ('tenant-private',$1,$2,'{"mimetype":"image/jpeg","size":1000}')`, [path, por]);
    await db.rpc(por, 'batch_add_item', { p_batch: b.id, p_path: path, p_sha: (b.id.replace(/-/g, '') + String(i).padStart(4, '0')).padStart(64, 'c').slice(-64) });
    files.set(path, Buffer.from(path));
    byPath.set(path, { ...specs[i], tr: s10(i + 1) });
  }
  await db.rpc(por, 'batch_submit', { p_batch: b.id });
  return { batch: b.id, byPath };
}

const effects = async (db, A) => ({
  packages: (await db.sql('select count(*)::int n from packages where tenant_id=$1', [A]))[0].n,
  notifications: (await db.sql('select count(*)::int n from notification_jobs where tenant_id=$1', [A]))[0].n,
  ocrUsage: (await db.sql("select coalesce(sum(used),0)::int n from usage_counters where tenant_id=$1 and metric='ocr'", [A]))[0].n,
});

test('híbrido: 40 = 37 prontos + 3 pendências; retomada entre invocações; confirmação coletiva → 37 únicas', async () => {
  const { db, A, por, people, on } = await setup('b40-h', '11444777000161');
  try {
    await on({ mode: 'hybrid', hybrid_batch: true });
    const files = new Map();
    const specs = [...people.map((p) => ({ name: p.name, comp: `Bloco ${p.block} Apto ${p.unit}`, unitId: p.unitId })),
      { name: null, comp: '23 12B', problem: 'sem nome, duas orientações' }, { name: 'Ana Martins', comp: '23 12B', problem: 'duas orientações válidas' },
      { name: people[0].name, comp: 'Bloco 23 Apto 12B', problem: 'nome de outra unidade' }];
    const { batch, byPath } = await makeBatch(db, A, por, specs, files);
    let reads = 0;
    const reader = { read: async (bytes) => { reads++; const s = byPath.get(bytes.toString()); return regions(linesFor(s.name, s.comp, s.tr)); }, crop: async () => Buffer.from('') };
    const svc = svcOver(db, files);
    const deps = { read: async () => { throw new Error('caminho atual não deve ser usado no híbrido'); },
      modeFor: async (id) => (await svc.rpc('batch_item_mode', { p_item: id })).data, local: () => ({ reader, gemini: null, budget: null }) };
    const before = await effects(db, A);
    // Invocações curtas (folga de 15 s do worker): cada uma pega no máximo uma rodada; retomada durável pelo banco.
    let invocations = 0;
    for (; invocations < 20; invocations++) {
      const st = (await db.sql("select count(*)::int n from package_batch_items where batch_id=$1 and status in ('queued','reading')", [batch]))[0].n;
      if (!st) break;
      await runBatches(svc, deps, { budgetMs: 15_050, batchId: batch });
    }
    assert.ok(invocations > 1, `o lote precisou de mais de uma invocação (${invocations})`);
    assert.equal(reads, 40, 'cada item lido uma vez');
    const rows = await db.sql("select reason, count(*)::int n from package_batch_items where batch_id=$1 group by reason order by reason", [batch]);
    assert.deepEqual(rows, [{ reason: 'needs_review', n: 3 }, { reason: 'ready_to_confirm', n: 37 }]);
    assert.deepEqual(await effects(db, A), { ...before, ocrUsage: before.ocrUsage + ((await db.sql('select app.has_feature($1,$2) ok', [A, 'ocr']))[0].ok ? 40 : 0) },
      'nada registrado nem avisado antes da conferência; 1 débito por item');
    assert.equal((await db.sql("select status from package_batches where id=$1", [batch]))[0].status, 'done');

    const ready = await db.sql("select id, unit_id from package_batch_items where batch_id=$1 and reason='ready_to_confirm' order by position", [batch]);
    const all = await db.sql("select id, unit_id from package_batch_items where batch_id=$1 order by position", [batch]);
    const r = await db.rpc(por, 'batch_confirm_items', { p_items: JSON.stringify(all.map((x) => ({ id: x.id, unit_id: x.unit_id }))) });
    assert.equal(r.confirmed.length, 37, JSON.stringify(r.skipped.slice(0, 3)));
    assert.equal(r.skipped.length, 3, 'dúvidas nunca entram na confirmação coletiva');
    const after = await effects(db, A);
    assert.equal(after.packages, 37, '37 registros únicos');
    assert.equal(new Set((await db.sql("select unit_id from packages where tenant_id=$1", [A])).map((x) => x.unit_id)).size, 37);
    assert.deepEqual((await db.sql("select count(*)::int n from packages p join package_batch_items i on i.package_id=p.id where i.reason='needs_review'"))[0].n, 0,
      'pendências sem registro definitivo');
    const pendingNotif = (await db.sql(`select count(*)::int n from notification_jobs j join packages p on p.id::text = j.payload->>'package_id'
      join package_batch_items i on i.package_id = p.id where i.reason = 'needs_review'`))[0].n;
    assert.equal(pendingNotif, 0, 'nenhum aviso das pendências');
    // Repetir a confirmação (clique duplo) não duplica.
    await db.rpc(por, 'batch_confirm_items', { p_items: JSON.stringify(ready.map((x) => ({ id: x.id, unit_id: x.unit_id }))) });
    assert.equal((await effects(db, A)).packages, 37);
    // As 3 dúvidas podem ser resolvidas depois pelo operador (caminho transacional atual).
    const pend = await db.sql("select id from package_batch_items where batch_id=$1 and reason='needs_review' order by position", [batch]);
    const [{ id: ana }] = await db.sql("select u.id from units u where tenant_id=$1 and block='12B' and label='23'", [A]);
    const solved = await db.rpc(por, 'batch_resolve_item', { p_item: pend[1].id, p_unit: ana, p_recipient: 'Ana Martins', p_storage_location: null });
    assert.match(solved.package_id, /^[0-9a-f-]{36}$/);
    assert.equal((await effects(db, A)).packages, 38);
  } finally { await db.raw.close(); }
});

test('híbrido em lote: local sem resposta → Gemini ATUAL como segunda opção (1 por item); conflito nunca chama; uma foto local por vez', async () => {
  const { db, A, por, people, on } = await setup('b40-s', '11222333000181');
  try {
    await on({ mode: 'hybrid', hybrid_batch: true });
    const files = new Map();
    const P = people.slice(0, 5);
    const specs = [
      { name: P[0].name, comp: `Bloco ${P[0].block} Apto ${P[0].unit}` },            // claro no local
      { name: P[1].name, comp: `Bloco ${P[1].block} Apto ${P[1].unit}` },            // claro no local
      { fail: true, g: { name: P[2].name, block: P[2].block, unit: P[2].unit } },     // local falha → Gemini casa
      { fail: true, g: { name: P[3].name, block: P[3].block, unit: P[3].unit, alerts: ['Complemento cortado.'] } }, // casa, com alerta
      { fail: true, g: { name: 'Pessoa Inexistente', block: '9', unit: '999' } },      // local falha → Gemini não casa
      { name: 'Ana Martins', comp: '23 12B' },                                         // conflito: duas orientações
    ];
    const { batch, byPath } = await makeBatch(db, A, por, specs, files);
    let inFlight = 0, maxInFlight = 0;
    const reader = { read: async (bytes) => {
      inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 15));
      inFlight--;
      const s = byPath.get(bytes.toString());
      if (s.fail) throw new Error('serviço local indisponível');
      return regions(linesFor(s.name, s.comp, s.tr));
    }, crop: async () => Buffer.from('') };
    const secondCalls = [];
    const second = async (tenantId, op, mime, b64, reason) => {
      secondCalls.push({ tenantId, op, mime, reason });
      const s = byPath.get(Buffer.from(b64, 'base64').toString());
      return { carrier: 'Correios', recipientName: s.g.name, block: s.g.block, unit: s.g.unit, trackingCode: s.tr, alerts: s.g.alerts || [] };
    };
    const svc = svcOver(db, files);
    const deps = { read: async () => { throw new Error('caminho atual não deve ser usado no híbrido'); },
      modeFor: async (id) => (await svc.rpc('batch_item_mode', { p_item: id })).data,
      local: (_s, _i, _t, mode) => { assert.equal(mode, 'local', 'no lote híbrido o pipeline roda sem Gemini interno'); return { reader, gemini: null, budget: null }; },
      second };
    const before = await effects(db, A);
    for (let i = 0; i < 5; i++) await runBatches(svc, deps, { budgetMs: 40_000, batchId: batch });

    assert.equal(maxInFlight, 1, 'o lote envia uma foto por vez ao serviço local');
    const items = await db.sql(`select i.id, i.position, i.reason, i.unit_id, i.ocr->'suggestion'->>'engine' engine,
      (i.ocr->'suggestion'->>'bulk')::boolean bulk from package_batch_items i where batch_id=$1 order by position`, [batch]);
    assert.deepEqual(items.map((x) => [x.reason, x.engine, x.bulk]), [
      ['ready_to_confirm', 'paddle', true], ['ready_to_confirm', 'paddle', true],
      ['ready_to_confirm', 'gemini', true], ['ready_to_confirm', 'gemini', false],
      ['not_found', 'gemini', false], ['needs_review', 'paddle', false]]);
    assert.equal(items[2].unit_id, P[2].unitId);
    assert.equal(items[3].unit_id, P[3].unitId);
    assert.equal(items[4].unit_id, null, 'fora de "casou" nada vem pré-selecionado');
    assert.deepEqual(secondCalls.map((c) => [c.tenantId, c.op, c.reason]),
      [2, 3, 4].map((k) => [A, `item:${items[k].id}`, 'local_failure']), 'segunda opção só nos 3 itens sem leitura local, uma vez cada');
    assert.deepEqual(await effects(db, A), { ...before, ocrUsage: before.ocrUsage + ((await db.sql('select app.has_feature($1,$2) ok', [A, 'ocr']))[0].ok ? 6 : 0) },
      'nada registrado nem avisado antes da conferência; 1 débito por item (a segunda opção não debita de novo)');

    const all = await db.sql("select id, unit_id from package_batch_items where batch_id=$1 order by position", [batch]);
    const r = await db.rpc(por, 'batch_confirm_items', { p_items: JSON.stringify(all.map((x) => ({ id: x.id, unit_id: x.unit_id }))) });
    assert.equal(r.confirmed.length, 3, 'coletiva: só os claros sem alerta (2 locais + 1 Gemini)');
    assert.equal((await effects(db, A)).packages, 3);
  } finally { await db.raw.close(); }
});

test('shadow: 40 itens com comparação = zero efeito operacional adicional vs. linha de base', async () => {
  const run = async (mode) => {
    const { db, A, por, people, on } = await setup(`b40-${mode}`, '04252011000110');
    try {
      await on({ mode, shadow_sample_pct: 100, shadow_max_pending: 100, shadow_max_per_hour: 500 });
      const files = new Map();
      const specs = [...people.map((p) => ({ name: p.name, block: p.block, unit: p.unit })), { name: null, block: '23', unit: '12B' },
        { name: 'Ana Martins', block: '23', unit: '12B' }, { name: people[0].name, block: '23', unit: '12B' }];
      const { batch, byPath } = await makeBatch(db, A, por, specs, files);
      // Caminho ATUAL com leitura simulada (o Gemini real nunca é chamado em teste).
      const legacy = async (_m, b64) => { const s = byPath.get(Buffer.from(b64, 'base64').toString());
        return { carrier: 'Correios', recipientName: s.name, block: s.block, unit: s.unit, trackingCode: s.tr, alerts: [] }; };
      const svc = svcOver(db, files);
      const deps = { read: legacy, modeFor: async (id) => (await svc.rpc('batch_item_mode', { p_item: id })).data };
      for (let i = 0; i < 10; i++) await runBatches(svc, deps, { budgetMs: 40_000, batchId: batch });
      const official = await effects(db, A);
      const itemStates = await db.sql('select position, status, reason, unit_id, package_id is not null registered from package_batch_items where batch_id=$1 order by position', [batch]);
      let shadow = null;
      if (mode === 'shadow') {
        let calls = 0;
        const reader = { read: async (bytes) => { calls++; const s = byPath.get(bytes.toString()) || [...byPath.values()][0];
          return regions(linesFor(s.name, `${s.block} ${s.unit}`, s.tr)); }, crop: async () => Buffer.from('') };
        for (let i = 0; i < 30; i++) {
          const r = await runShadow(svc, async (p) => files.get(p) || null, reader, { budgetMs: 60_000, limit: 10 });
          if (!r.done && !r.failed) break;
        }
        shadow = { calls, jobs: await db.sql("select status, count(*)::int n from ocr_shadow_jobs group by status order by status") };
      }
      return { official, itemStates: itemStates.map((x) => ({ ...x, unit_id: !!x.unit_id })), after: await effects(db, A), shadow };
    } finally { await db.raw.close(); }
  };
  const base = await run('current');
  const sh = await run('shadow');
  assert.deepEqual(sh.official, base.official, 'resultado oficial idêntico com a comparação ligada');
  assert.deepEqual(sh.itemStates, base.itemStates, 'mesmos estados de item');
  assert.deepEqual(sh.after, sh.official, 'a comparação não criou encomenda, aviso nem débito de franquia');
  assert.equal(sh.shadow.calls, 40, 'comparação leu as 40 fotos existentes');
  assert.deepEqual(sh.shadow.jobs, [{ status: 'done', n: 40 }]);
  // Acesso restrito do consumidor: qualquer RPC fora da lista é negada antes de sair do processo.
  await assert.rejects(shadowDb({ rpc: async () => ({ data: null, error: null }) })('batch_receive', {}), /não permitida/);
});
