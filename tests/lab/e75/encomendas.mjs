// Cenário fictício de A1 a A4. ctx = o mesmo de seedOps (act, recent, u, p, emails, parcels, camera, db).
import assert from 'node:assert/strict';

const uuid = () => crypto.randomUUID();
export async function seed(ctx, step) {
  const { act, u, p, parcels, db } = ctx, por = (...x) => act('por', ...x), mor = (...x) => act('mor', ...x);
  await step('pre_aviso', async () => (await mor('pre_alert', 'add', { unit_id: u.a101, code: 'DM77788845BR', label: 'Tênis' })).id);
  if (parcels) await step('estou_chegando', async () => { const id = await parcels.receive(u.a101), r = await mor('pickup_eta', 'request', { packages: [id], minutes: '15' }); await por('pickup_eta', 'accept', { eta_id: r.id }); return r.id; });
  // O lote precisa da foto no armazenamento e do resultado do leitor: só na base descartável em memória (db).
  if (db) await step('recibo_e_etiquetas', async () => {
    const T = (await db.sql('select tenant_id from units where id=$1', [u.a101]))[0].tenant_id, b = await db.rpc(p.por, 'batch_create', { p_tenant: T, p_courier: 'Lia - Mercado Livre', p_carrier: 'Mercado Livre', p_received_by_name: 'José Santos' }), items = [];
    for (let i = 1; i <= 4; i++) { const path = `${T}/batches/${b.id}/${String(i).padStart(32, '0')}.jpg`; await db.service("insert into storage.objects (bucket_id,name,owner) values ('tenant-private',$1,$2)", [path, p.por]); items.push((await db.rpc(p.por, 'batch_add_item', { p_batch: b.id, p_path: path, p_sha: String(i).padStart(64, 'e') })).id); }
    await por('label_check', 'report', { batch_id: b.id, items: items.map((item_id, i) => ({ item_id, sharpness: i === 1 ? 60 : 380, glare: 0, cut: 0, issues: i === 1 ? ['sem_nitidez'] : [], shape: String(i + 1).repeat(64), code: i === 3 ? null : `EXEMPLO-${1000 + i}`, ms_check: 45, ms_prepare: 310, ms_queue: 20, ms_upload: 850, age_ms: 4000 + i * 900 })) });
    await db.rpc(p.por, 'batch_submit', { p_batch: b.id }); await db.service('select public.batch_claim_items(40, $1::uuid)', [b.id]);
    for (const [i, n] of [[0, 'Ana Exemplo'], [2, 'Rui Exemplo']]) await db.service("select public.batch_receive($1,$2,$3,'Mercado Livre',$4)", [items[i], u.a102, n, `ML${7000 + i}00BR`]);
    await db.service("select public.batch_item_result($1,'review','ocr_failed',null,null)", [items[1]]); await db.service("select public.batch_item_result($1,'review','not_found',$2,null)", [items[3], { recipientName: null, block: null, unit: null, trackingCode: 'DM77788845BR' }]);
    const r = await por('batch_receipt', 'issue', { batch_id: b.id, declared: 5, physical: 4, conditions: ['embalagem_avariada'] }); await por('pre_alert', 'check', { item_id: items[3] }); return { lote: b.id, protocolo: r.code };
  });
}

/** Todas ao mesmo tempo, cada uma na própria conexão HTTP. */
const all = async (calls) => { const r = await Promise.allSettled(calls.map((f) => f())); return { ok: r.filter((x) => x.status === 'fulfilled').map((x) => x.value), no: r.filter((x) => x.status === 'rejected').map((x) => x.reason.message) }; };
const noDeadlock = (r) => assert.ok(!r.no.some((m) => /deadlock/i.test(m)), r.no.join(' | '));
async function lot(w, n = 2) {
  const b = await w.por.rpc('batch_create', { p_tenant: w.T, p_courier: 'Entregador Exemplo', p_carrier: null, p_received_by_name: 'José Porteiro' }), items = [], jpg = Buffer.from('/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQH/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==', 'base64');
  for (let i = 0; i < n; i++) { const sha = (uuid() + uuid()).replace(/-/g, ''), path = `${w.T}/batches/${b.id}/${sha.slice(0, 32)}.jpg`, up = await w.por.client.storage.from('tenant-private').upload(path, jpg, { contentType: 'image/jpeg' }); if (up.error) throw new Error(up.error.message); items.push((await w.por.rpc('batch_add_item', { p_batch: b.id, p_path: path, p_sha: sha })).id); }
  await w.por.rpc('batch_submit', { p_batch: b.id }); return { id: b.id, items };
}
// Disputas em conexões independentes (PostgreSQL real): lista de [nome, async (w) => {...}], w = condo() de stack-world.mjs.
export const DISPUTES = [
  ['A1 dois porteiros emitem o protocolo do mesmo lote', async (w) => {
    const l = await lot(w), d = { batch_id: l.id, declared: 3, physical: 2 }, r = await all([w.por, w.por2, w.por, w.por2, w.sind].map((who) => () => w.act(who, 'batch_receipt', 'issue', d))); assert.deepEqual(r.no, []); assert.equal(new Set(r.ok.map((x) => x.code)).size, 1); assert.equal(r.ok.filter((x) => !x.repeated).length, 1); assert.ok(r.ok.every((x) => x.version === 1));
    const id = r.ok[0].id, q = await all([w.por, w.por2].map((who, i) => () => w.act(who, 'batch_receipt', 'resolve', { id, version: 1, outcome: 'chegou_depois', physical: 3, note: `Chegou, aviso ${i}` }))); assert.equal(q.ok.length, 1); assert.match(q.no[0], /outra tela/);
  }],
  ['A2 dois aparelhos da unidade pedem juntos: um pedido', async (w) => {
    const ids = [await w.receive(w.u.a101), await w.receive(w.u.a101)], r = await all(Array.from({ length: 8 }, (_, i) => () => w.act(w.mor, 'pickup_eta', 'request', { packages: [ids[i % 2]], minutes: '10' }))); assert.deepEqual(r.no, []); assert.equal(new Set(r.ok.map((x) => x.id)).size, 1); assert.equal(r.ok.filter((x) => !x.joined).length, 1);
    const v = await w.view(w.mor, 'pickup_eta'); assert.equal(v.requests.length, 1); assert.equal(v.requests[0].packages.length, 2); const a = await all([w.por, w.por2, w.sind].map((who) => () => w.act(who, 'pickup_eta', 'accept', { eta_id: r.ok[0].id }))); assert.equal(a.ok.length, 1); assert.ok(a.no.every((m) => /já aceito/.test(m)));
  }],
  ['A2 entrega, desistência, separação e novo pedido no mesmo instante: uma baixa e nenhum pedido preso', async (w) => {
    for (let i = 0; i < 5; i++) {
      const id = await w.receive(w.u.a101), e = await w.act(w.mor, 'pickup_eta', 'request', { packages: [id], minutes: '10' }), sig = await w.file(id, 'signature'), photo = await w.file(id, 'handover');
      const deliver = (who) => () => who.rpc('deliver_package', { p_tenant: w.T, p_package: id, p_request: uuid(), p_qr: null, p_picked_up_by: 'João Morador', p_recipient_kind: 'morador', p_signature_path: sig, p_item_photo_path: photo, p_manual_reason: 'Morador sem celular, documento conferido' });
      const r = await all([deliver(w.por), deliver(w.por2), () => w.act(w.mor, 'pickup_eta', 'give_up', { id: e.id }), () => w.act(w.por2, 'pickup_eta', 'prepare', { eta_id: e.id, id }), () => w.act(w.mor, 'pickup_eta', 'request', { packages: [id], minutes: '5' })]); noDeadlock(r); assert.equal(r.ok.filter((x) => x.pickup_request_id).length, 1, 'uma baixa só');
      const v = await w.view(w.mor, 'pickup_eta'); assert.ok(!v.requests.some((x) => x.packages.includes(id)), 'volume entregue não fica em pedido aberto'); assert.ok(!(await w.view(w.por, 'pickup_eta')).queue.some((x) => x.id === id));
    }
  }],
  ['A4 a mesma pessoa informa o rastreio em vários aparelhos: um pré-aviso; outra unidade recebe a mesma resposta', async (w) => {
    const code = `QB${String(Date.now()).slice(-9)}BR`, r = await all([...Array.from({ length: 5 }, () => () => w.act(w.mor, 'pre_alert', 'add', { unit_id: w.u.a101, code })), () => w.act(w.mor2, 'pre_alert', 'add', { unit_id: w.u.b101, code })]); assert.deepEqual(r.no, []); assert.equal(new Set(r.ok.map((x) => x.id)).size, 2); assert.equal(new Set(r.ok.map((x) => Object.keys(x).sort().join())).size, 1);
    assert.equal((await w.view(w.mor, 'pre_alert')).alerts.length, 1); assert.equal((await w.view(w.mor2, 'pre_alert')).alerts.length, 1);
  }],
  ['A3 medidas do mesmo lote enviadas em paralelo: uma linha por foto', async (w) => {
    const l = await lot(w, 3), items = l.items.map((item_id, i) => ({ item_id, sharpness: 300, glare: 0, cut: 0, issues: [], shape: String(i + 1).repeat(64), code: 'ETIQUETA-REPETIDA-1' })), r = await all([w.por, w.por2, w.por].map((who) => () => w.act(who, 'label_check', 'report', { batch_id: l.id, items }))); assert.deepEqual(r.no, []); assert.equal(r.ok.reduce((n, x) => n + x.saved, 0), 3); assert.equal(r.ok.at(-1).repeated.length, 2);
  }],
];
