// Worker do lote: OCR fora da tela, registra só "matched", pendência para o resto, foto movida para a encomenda.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { processItem, runBatches } from '../../api/_lib/batch-worker.ts';

const item = (id, extra = {}) => ({ id, batch_id: 'B', tenant_id: 'T', position: 1, photo_path: `T/batches/B/${id}.jpg`, attempts: 1, carrier: null, ...extra });
const label = (extra = {}) => ({ carrier: 'Shopee', recipientName: 'Ana Souza', block: 'A', unit: '101', trackingCode: 'BR1', alerts: [], ...extra });

function fake({ match = { status: 'matched', unit_id: 'U1' }, ocrAllowed = true, receiveError = null, photo = true, queue = [] } = {}) {
  const log = { rpc: [], copied: [], removed: [] };
  let claimed = false;
  const svc = {
    rpc: async (fn, args) => {
      log.rpc.push([fn, args]);
      if (fn === 'batch_claim_items') { const r = claimed ? [] : queue; claimed = true; return { data: r, error: null }; }
      if (fn === 'batch_consume_ocr') return { data: ocrAllowed, error: null };
      if (fn === 'batch_match') return { data: match, error: null };
      if (fn === 'batch_receive') return receiveError ? { data: null, error: { message: receiveError } } : { data: { id: 'P1' }, error: null };
      if (fn === 'batch_photo_claim') return { data: log.rpc.some(([f]) => f === 'batch_receive') && !log.rpc.some(([f]) => f === 'batch_photo_attach') ? [{ id: 'I1', tenant_id: 'T', package_id: 'P1', photo_path: 'T/batches/B/I1.jpg', token: 'K1', dest: 'T/packages/P1/label-1-I1.jpg', attempts: 1 }] : [], error: null };
      if (fn === 'batch_photo_attach') return { data: 'criado', error: null };
      return { data: null, error: null };
    },
    storage: { from: () => ({
      download: async () => (photo ? { data: new Blob([new Uint8Array([1, 2, 3])]), error: null } : { data: null, error: { message: 'x' } }),
      copy: async (from, to) => { log.copied.push([from, to]); return { error: null }; },
      remove: async (p) => { log.removed.push(...p); return { error: null }; },
    }) },
  };
  return { svc, log };
}
const deps = (l = label(), fail = false) => ({ read: async () => { if (fail) throw new Error('ocr'); return l; } });
const calls = (log, fn) => log.rpc.filter(([f]) => f === fn).map(([, a]) => a);

test('morador confirmado: registra como o porteiro, sem pendência', async () => {
  const { svc, log } = fake();
  assert.equal(await processItem(svc, deps(), item('I1')), 'done');
  assert.deepEqual(calls(log, 'batch_receive')[0], { p_item: 'I1', p_unit: 'U1', p_recipient: 'Ana Souza', p_carrier: 'Shopee', p_tracking: 'BR1' });
  assert.equal(calls(log, 'batch_item_result').length, 0);
});

test('lote híbrido: reserva que lê 5B com 15B existente não entra na confirmação coletiva', async () => {
  const { svc, log } = fake();
  const original = svc.rpc;
  svc.rpc = async (fn, args) => {
    if (fn === 'batch_consume_ocr_op') return { data: true };
    if (fn === 'batch_match_hypotheses') return { data: args.p_hyps.map(({ block }, idx) => ({ idx, unit_exists: true,
      match: { status: block === '15B' ? 'matched' : 'conflict', unit_id: block } })) };
    return original(fn, args);
  };
  const d = { ...deps(), modeFor: async () => 'hybrid', local: () => ({ reader: { read: async () => { throw new Error('offline'); } } }),
    second: async () => label({ block: '5B', unit: '12' }) };
  assert.equal(await processItem(svc, d, item('I1')), 'review');
  const result = calls(log, 'batch_item_result')[0];
  assert.deepEqual([result.p_reason, result.p_unit, result.p_ocr.block, result.p_ocr.suggestion.bulk, result.p_ocr.suggestion.candidate_unit],
    ['needs_review', null, null, false, '15B']);
  assert.equal(calls(log, 'batch_receive').length, 0);
});

test('lote D2 com o leitor local fora do ar: reserva = fluxo atual (cadastro + trava 5/15), nada registrado sozinho', async () => {
  // Incidente 21/12/2026: sem leitura local a D não tem o que conferir e descartava a unidade lida pelo Gemini.
  for(const paired of [true,false]){
    const {svc,log}=fake(); const prev=svc.rpc;
    svc.rpc=async(fn,args)=>fn==='batch_consume_ocr_op'?{data:true}:fn==='batch_match_hypotheses'?{data:args.p_hyps.map(({block},idx)=>({idx,unit_exists:true,
      match:{status:block==='15B'?'matched':'conflict',unit_id:block}}))}:prev(fn,args);
    let callsSecond=0, checks=0;
    const d={...deps(),modeFor:async()=>'hybrid',local:()=>({reader:{read:async()=>{throw Error('offline')}}}),
      verifyD:()=>async()=>{checks++;return {enabled:true,paired:false,unit:'U9',destinations:1,nameUnits:0,peopleHere:0}},
      second:async()=>{callsSecond++;return label({block:paired?'5B':'3B',unit:'12',confidence:97})}};
    assert.equal(await processItem(svc,d,item('I1')),'review');
    const r=calls(log,'batch_item_result')[0];
    assert.deepEqual([checks,callsSecond,r.p_reason,r.p_unit,r.p_ocr.block,r.p_ocr.suggestion.candidate_unit??null,calls(log,'batch_receive').length],
      paired?[0,1,'needs_review',null,null,'15B',0]:[0,1,'ready_to_confirm','U1','3B',null,0]);
  }
});

test('lote D2 com leitura local: a D continua decidindo (conflito nunca vira confirmação coletiva)', async () => {
  const {svc,log}=fake(); const prev=svc.rpc;
  svc.rpc=async(fn,args)=>fn==='batch_consume_ocr_op'?{data:true}:fn==='batch_match_hypotheses'?{data:[]}:prev(fn,args);
  let checks=0;
  const read={ version:{rec:'x'}, barcodes:[], quality:{warnings:[]}, regions:['DESTINATÁRIO','Ana Souza','Bloco 3B Apto 12'].map((text,i)=>({text,score:0.98,box:[0.1,0.1+i*0.1,0.9,0.15+i*0.1]})) };
  const d={...deps(),modeFor:async()=>'hybrid',local:()=>({reader:{read:async()=>read}}),
    verifyD:()=>async()=>{checks++;return {enabled:true,paired:false,unit:'U1',destinations:2,nameUnits:1,peopleHere:1}}};
  assert.equal(await processItem(svc,d,item('I1')),'review');
  const r=calls(log,'batch_item_result')[0];
  assert.deepEqual([checks>=1,r.p_unit,r.p_ocr?.suggestion?.bulk??false,calls(log,'batch_receive').length],[true,null,false,0]);
});

test('transportadora do lote prevalece sobre a lida na etiqueta', async () => {
  const { svc, log } = fake();
  await processItem(svc, deps(), item('I1', { carrier: 'Mercado Livre' }));
  assert.equal(calls(log, 'batch_receive')[0].p_carrier, 'Mercado Livre');
});

test('dúvida de morador, OCR falhou, sem franquia, foto sumiu ou erro ao registrar: vira pendência e nada é registrado', async () => {
  for (const [opts, d, status, reason] of [
    [{ match: { status: 'ambiguous', unit_id: null } }, deps(), 'review', 'ambiguous'],
    [{ match: { status: 'not_found' } }, deps(), 'review', 'not_found'],
    [{}, deps(label(), true), 'review', 'ocr_failed'],
    [{ ocrAllowed: false }, deps(), 'review', 'ocr_unavailable'],
    [{ photo: false }, deps(), 'error', 'photo_missing'],
    [{ receiveError: 'Todos os locais desta portaria estão lotados.' }, deps(), 'error', 'Todos os locais desta portaria estão lotados.'],
  ]) {
    const { svc, log } = fake(opts);
    assert.equal(await processItem(svc, d, item('I1')), status, reason);
    const r = calls(log, 'batch_item_result')[0];
    assert.equal(r.p_status, status); assert.equal(r.p_reason, reason);
    if (reason !== 'Todos os locais desta portaria estão lotados.') assert.equal(calls(log, 'batch_receive').length, 0, `${reason}: sem registro`);
  }
  const amb = fake({ match: { status: 'ambiguous', unit_id: null } });
  await processItem(amb.svc, deps(), item('I1'));
  assert.equal(calls(amb.log, 'batch_item_result')[0].p_ocr.recipientName, 'Ana Souza', 'leitura guardada para o porteiro conferir');
});

test('runBatches: processa a fila e move a foto para a encomenda', async () => {
  const { svc, log } = fake({ queue: [item('I1')] });
  const out = await runBatches(svc, deps(), { budgetMs: 60_000 });
  assert.equal(out.done, 1);
  assert.equal(out.photos, 1);
  assert.deepEqual(log.copied, [['T/batches/B/I1.jpg', 'T/packages/P1/label-1-I1.jpg']], 'destino fixo por item');
  assert.deepEqual(calls(log, 'batch_photo_attach'), [{ p_item: 'I1', p_token: 'K1', p_path: 'T/packages/P1/label-1-I1.jpg' }]);
  assert.deepEqual(log.removed, ['T/batches/B/I1.jpg']);
});

test('runBatches: sem tempo suficiente não pega item novo (não estoura a função)', async () => {
  const { svc, log } = fake({ queue: [item('I1')] });
  await runBatches(svc, deps(), { budgetMs: 10_000 });
  assert.equal(calls(log, 'batch_claim_items').length, 0);
});

test('turno do porteiro encerrado (sem permissão): pendência na hora, sem ficar repetindo', async () => {
  const { svc, log } = fake();
  svc.rpc = (orig => async (fn, args) => fn === 'batch_consume_ocr' ? { data: null, error: { code: '42501', message: 'Sem permissão para esta ação.' } } : orig(fn, args))(svc.rpc);
  assert.equal(await processItem(svc, deps(), item('I1')), 'review');
  assert.deepEqual(calls(log, 'batch_item_result').map((c) => c.p_reason), ['no_permission']);
});
