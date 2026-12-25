// Faixas por unidades: classificação (1, 100, 101, 200, 360, 901, 1000, 1001), custo por unidade,
// contrato v1.2 (comodato) e v1.1 preenchidos sem sobras (inclusive PDF oficial), aceite antigo preservado e roteamento do
// pagamento de serviços adicionais. Sem rede real: Asaas e Supabase simulados.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tierForUnits, tierPlans, tierRange, perUnitCents, rangeLabel, TIER_CODES, isTier, offerForCode, offerForUnits, offerTierForUnits, offerTiers, parseUnits, planLabel, saleLabel } from '../../src/lib/tiers.ts';
import { OFFERS } from '../../api/_lib/commercial-tiers.ts';
import { parseDraft } from '../../src/lib/legal-text.ts';
import { fillContract, tierRange as serverRange } from '../../api/_lib/contract-fill.ts';
import { renderOfficialContract } from '../../api/_lib/contract-official-pdf.ts';
import { verifyAndApplyAsaas } from '../../api/_lib/payments.ts';

const MONTHLY = [14990, 19990, 24990, 29990, 34990, 39990, 44990, 49990, 54990, 59990];
const catalog = [
  // Legado e sob medida ficam fora das faixas vendáveis.
  { code: 'profissional', name: 'Profissional', published: true, is_custom: false, sellable: false, ent: { max_units: 400 }, prices: [{ cycle: 'monthly', amount_cents: 16900 }] },
  { code: 'sob-medida', name: 'Sob medida', published: true, is_custom: true, ent: { max_units: 100000 }, prices: [] },
  ...MONTHLY.map((m, i) => ({ code: `plano_${(i + 1) * 100}`, name: `PLANO ${(i + 1) * 100}`, published: true, is_custom: false, sellable: true,
    ent: { max_units: (i + 1) * 100 }, prices: [{ cycle: 'monthly', amount_cents: m }] })),
].reverse();
const tiers = tierPlans(catalog);

test('assinaturas existentes: classificação original por unidades nos limites das faixas', () => {
  assert.deepEqual(tiers.map((t) => t.code), TIER_CODES);
  const cases = { 1: 'plano_100', 100: 'plano_100', 101: 'plano_200', 200: 'plano_200', 360: 'plano_400', 901: 'plano_1000', 1000: 'plano_1000' };
  for (const [u, code] of Object.entries(cases)) assert.equal(tierForUnits(Number(u), tiers)?.code, code, `${u} unidades`);
  assert.equal(tierForUnits(1001, tiers), null, '1001: sob orçamento');
  assert.equal(tierForUnits(0, tiers), null); assert.equal(tierForUnits(NaN, tiers), null);
  assert.ok(isTier('plano_400') && !isTier('profissional'));
});

test('assinaturas existentes: faixa e custo de referência por unidade (teto da faixa)', () => {
  const byCode = Object.fromEntries(tiers.map((t) => [t.code, t]));
  assert.deepEqual(tierRange(byCode.plano_100, tiers), { min: 1, max: 100 });
  assert.deepEqual(tierRange(byCode.plano_400, tiers), { min: 301, max: 400 });
  assert.equal(rangeLabel(tierRange(byCode.plano_1000, tiers)), '901 a 1.000 unidades');
  assert.deepEqual(tiers.map(perUnitCents), [150, 100, 83, 75, 70, 67, 64, 62, 61, 60]);
  // Servidor (contrato) usa a mesma regra pelo código do plano.
  assert.equal(serverRange('plano_100'), 'de 1 a 100 unidades');
  assert.equal(serverRange('plano_400'), 'de 301 a 400 unidades');
  assert.equal(serverRange('plano_1000'), 'de 901 a 1.000 unidades');
  assert.equal(serverRange('profissional', 400), 'até 400 unidades');
});

// [nome, mínimo, máximo, mensalidade (centavos), custo de referência (centavos), identificador interno]
const NEW_TABLE = [['PLANO 99', 1, 99, 14990, 151, 'plano_100'], ['PLANO 100', 100, 199, 19990, 100, 'plano_200'], ['PLANO 200', 200, 299, 24990, 84, 'plano_300'],
  ['PLANO 300', 300, 399, 29990, 75, 'plano_400'], ['PLANO 400', 400, 499, 34990, 70, 'plano_500'], ['PLANO 500', 500, 599, 39990, 67, 'plano_600'],
  ['PLANO 600', 600, 699, 44990, 64, 'plano_700'], ['PLANO 700', 700, 799, 49990, 63, 'plano_800'], ['PLANO 800', 800, 899, 54990, 61, 'plano_900'],
  ['PLANO 900', 900, 999, 59990, 60, 'plano_1000'], ['PLANO 1000', 1000, 1000, 59990, 60, 'plano_1000']];

test('novas contratações: tabela, preços na ordem das linhas e custo pelo teto real da faixa', () => {
  const offers = offerTiers(catalog);
  assert.deepEqual(offers.map((o) => [o.name, o.offer.min, o.offer.max, o.prices[0].amount_cents, perUnitCents(o), o.code]), NEW_TABLE);
  assert.ok(offers.every((o) => o.ent.max_units === o.offer.max), '“Até X unidades” usa o teto da faixa nova');
  assert.equal(rangeLabel(offers[3].offer), '300 a 399 unidades'); assert.equal(rangeLabel(offers[10].offer), '1.000 unidades');
  assert.equal(tiers.find((t) => t.code === 'plano_400').ent.max_units, 400, 'o catálogo não é alterado');
});

test('novas contratações: cada quantidade de 1 a 1.000 tem uma única faixa; extremos, transições e inválidos', () => {
  const offers = offerTiers(catalog);
  for (let n = 1; n <= 1000; n++) {
    const hits = OFFERS.filter((o) => n >= o.min && n <= o.max); assert.equal(hits.length, 1, `${n}`);
    const number = n <= 99 ? 99 : Math.floor(n / 100) * 100;
    assert.equal(hits[0].number, number, `${n}`); assert.equal(hits[0].max, number === 99 ? 99 : Math.min(number + 99, 1000));
    assert.equal(offerForUnits(n), hits[0]); assert.equal(offerTierForUnits(n, offers).name, `PLANO ${number}`);
  }
  for (const [n, name] of [[120, 'PLANO 100'], [301, 'PLANO 300'], [399, 'PLANO 300'], [400, 'PLANO 400'], [499, 'PLANO 400'], [500, 'PLANO 500'], [999, 'PLANO 900'], [1000, 'PLANO 1000']]) assert.equal(offerForUnits(n).name, name);
  for (const bad of [0, -1, -300, 99.5, 300.1, NaN, Infinity, 1001, 5000, '300', null, undefined]) { assert.equal(offerForUnits(bad), null, String(bad)); assert.equal(offerTierForUnits(bad, offers), null, String(bad)); }
  assert.deepEqual(['', ' ', '0', '-5', '99.5', 'abc', '300', ' 42 ', '200000'].map(parseUnits), [0, 0, 0, 0, 0, 0, 300, 42, 99999]);
  // Identificador de link antigo: mesma linha de preço; só a última depende da quantidade.
  assert.equal(offerForCode('plano_400').name, 'PLANO 300'); assert.equal(offerForCode('plano_1000').name, 'PLANO 900');
  assert.equal(offerForCode('plano_1000', 1000).name, 'PLANO 1000'); assert.equal(offerForCode('plano_1000', 950).name, 'PLANO 900'); assert.equal(offerForCode('prime'), null);
});

test('contrato: termo com mínimo usa a faixa contratada; termo antigo continua com a leitura original', () => {
  assert.equal(serverRange('plano_400', 399, 300), 'de 300 a 399 unidades');
  assert.equal(serverRange('plano_1000', 1000, 1000), '1.000 unidades');
  assert.equal(serverRange('plano_400', 400), 'de 301 a 400 unidades');
  const terms = { source: 'catalog', plan_name: 'PLANO 300', plan_code: 'plano_400', cycle: 'monthly', amount_cents: 29990, limits: { max_units: 399, min_units: 300, max_concierges: 2 }, monthly_amount_cents: 29990 };
  const { text } = fillContract({ ...base, document_version: '1.3', terms });
  for (const s of ['Plano Escolhido: PLANO 300', 'Faixa de Unidades: de 300 a 399 unidades', 'até 399 unidades e 2 portaria(s)', 'R$ 0,75 por unidade/mês', '| PLANO 300 | 300 a 399 | R$ 299,90 | R$ 0,75 |']) assert.ok(text.includes(s), s);
  assert.doesNotMatch(text, /\{\{|301 a 400/);
});

test('Super Admin: rótulos distinguem tabela nova, tabela anterior e planos fora das faixas', () => {
  assert.equal(planLabel('plano_400', 399), 'PLANO 300 · 300 a 399 unidades'); assert.equal(planLabel('plano_400', null), 'PLANO 400 · 301 a 400 unidades (tabela anterior)');
  assert.equal(planLabel('plano_100'), 'PLANO 100 · 1 a 100 unidades (tabela anterior)'); assert.equal(planLabel('plano_1000', 1000), 'PLANO 1000 · 1.000 unidades'); assert.equal(planLabel('plano_1000', 999), 'PLANO 900 · 900 a 999 unidades');
  assert.equal(planLabel('profissional', 399), 'profissional'); assert.equal(planLabel(null), '—');
  assert.equal(saleLabel('plano_1000'), 'PLANO 900 (900 a 999 unidades) e PLANO 1000 (1.000 unidades)'); assert.equal(saleLabel('sob-medida'), '');
});

test('modelo do contrato: quadro do Anexo I é exatamente a tabela de venda; cláusulas citam PLANO 99 a PLANO 1000', () => {
  const money = (c) => `R$ ${(c / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`;
  const rows = [...body.matchAll(/^\| (PLANO \d+) \| (.+?) \| (.+?) \| (.+?) \|$/gm)].map((m) => m.slice(1));
  assert.deepEqual(rows, NEW_TABLE.map(([name, min, max, m, unit]) => [name, min === max ? '1.000' : `${min} a ${max}`, money(m), money(unit)]));
  assert.equal(body.match(/PLANO 99 a PLANO 1000/g).length, 2); assert.doesNotMatch(body, /PLANO 100 a PLANO 1000/);
});

const { meta, body } = parseDraft(readFileSync('docs/legal/contrato-saas.md', 'utf8'));
const base = { id: '99999999-2222-4333-8444-555555555555', accepted_at: '2026-12-16T15:00:00Z', timezone: 'America/Sao_Paulo', document_version: '1.3', document_md: body,
  contractor_name: 'Condomínio Faixa', contractor_document: '11444777000161', contractor_address: 'Rua das Flores, 10, Centro, São Paulo/SP, 01000-000',
  representative_name: 'Maria Síndica', representative_cpf: '52998224725', representative_email: 'maria@exemplo.invalid', representative_phone: '11999990000',
  trial_started_at: '2026-12-16T15:00:00Z', trial_ends_at: '2027-01-16T15:00:00Z' };

// v1.1 publicada antes (histórico): o texto vem da própria migration que a publicou.
const v11 = readFileSync('supabase/migrations/20261216000200_contrato_v1_1.sql', 'utf8').replace(/\r\n/g, '\n').split('$ctr$')[1];

test('contrato v1.3: comodato (7ª-A), cláusula 11 por faixas, Anexo I com aparelho e tabela, sem preços antigos', () => {
  assert.equal(meta.version, '1.3');
  assert.match(body, /COMODATO DE EQUIPAMENTO/); assert.match(body, /VERSÃO OFICIAL 1\.3/);
  assert.match(body, /^## CLÁUSULA 7ª-A – FORNECIMENTO E COMODATO DE APARELHO CELULAR \(SMARTPHONE PORTARIA PRIME\)$/m);
  assert.match(body, /arts\. 579 a 585/); assert.match(body, /art\. 168 do Código Penal/);
  for (const k of ['EQUIPAMENTO_MODELO', 'EQUIPAMENTO_IMEI', 'EQUIPAMENTO_ACESSORIOS', 'PLANO_CUSTO_UNIDADE_DESCRICAO']) assert.ok(body.includes(`{{${k}}}`), k);
  assert.doesNotMatch(body, /n[ãa]o inclui (equipamentos|celulares)|Equipamento não incluso/i);
  assert.match(v11, /VERSÃO OFICIAL 1\.1/); assert.doesNotMatch(v11, /COMODATO DE EQUIPAMENTO/);
  assert.match(body, /## CLÁUSULA 11ª – PREÇOS POR FAIXA DE UNIDADES, SERVIÇOS ADICIONAIS/);
  assert.match(body, /REENQUADRAMENTO/); assert.match(body, /sem cobrança retroativa/);
  for (const k of ['PLANO_NOME', 'PLANO_FAIXA_UNIDADES', 'PLANO_VALOR_MENSAL', 'PLANO_VALOR_EXTENSO', 'TAXA_IMPLANTACAO_DESCRICAO', 'TREINAMENTO_PRESENCIAL_DESCRICAO'])
    assert.ok(body.includes(`{{${k}}}`), k);
  assert.match(body, /\| PLANO 300 \| 300 a 399 \| R\$ 299,90 \| R\$ 0,75 \|/);
  assert.match(body, /\| Acima de 1\.000 unidades \| — \| Sob orçamento \| — \|/);
  assert.doesNotMatch(body, /R\$ ?(99|119|169|269|369)(,00)?\b/);
  assert.doesNotMatch(body, /Isenta nos planos autogeridos/);
});

test('preenchimento v1.2: PLANO 400 anual com adicionais e comodato, nenhum {{}} sobra e PDF oficial gerado', async () => {
  const terms = { source: 'catalog', plan_name: 'PLANO 400', plan_code: 'plano_400', cycle: 'yearly', amount_cents: 305800,
    limits: { max_units: 400, max_concierges: 2 }, monthly_amount_cents: 29990,
    addons: [{ code: 'implantacao_inicial', name: 'Implantação inicial', amount_cents: 25000, status: 'contratado' },
             { code: 'treinamento_presencial', name: 'Treinamento presencial', amount_cents: 25000, status: 'nao_contratado' }] };
  const { text } = fillContract({ ...base, terms });
  assert.doesNotMatch(text, /\{\{|\}\}/);
  for (const s of ['Faixa de Unidades: de 301 a 400 unidades', 'R$ 254,83 (duzentos e cinquenta e quatro reais e oitenta e três centavos, equivalente mensal)',
    'Custo de Referência por Unidade: R$ 0,75 por unidade/mês pela tabela mensal; no ciclo anual, com o desconto de 15%, equivalente a R$ 0,64 por unidade/mês (calculado no limite superior da faixa)',
    'Marca/Modelo: a registrar no Termo de Recebimento e Comodato, na entrega | IMEI / Série: a registrar no Termo de Recebimento e Comodato, na entrega',
    'Equipamento Incluso (Comodato Gratuito): 01 (um) aparelho celular (smartphone)',
    'Implantação Inicial (serviço adicional opcional): Contratado — R$ 250,00 (duzentos e cinquenta reais), pagamento único, cobrado em pedido separado',
    'Treinamento Presencial (serviço adicional opcional): Não contratado (opcional: R$ 250,00 (duzentos e cinquenta reais), pagamento único)'])
    assert.ok(text.includes(s), s);
  const monthly = fillContract({ ...base, terms: { ...terms, cycle: 'monthly', amount_cents: 29990 } }).text;
  assert.ok(monthly.includes('R$ 299,90 (duzentos e noventa e nove reais e noventa centavos)'));
  assert.ok(monthly.includes('Custo de Referência por Unidade: R$ 0,75 por unidade/mês (referência da tabela mensal) (calculado no limite superior da faixa)'));
  // Termo antigo, sem a mensalidade de tabela: informa só o equivalente do ciclo, sem inventar referência.
  const old = fillContract({ ...base, terms: { ...terms, monthly_amount_cents: undefined } }).text;
  assert.ok(old.includes('R$ 0,64 por unidade/mês (equivalente mensal do ciclo anual, com o desconto de 15%)'));
  const { bytes } = await renderOfficialContract(text, { contractor: 'Cond · Rep', contractorDoc: 'CNPJ', owner: 'Contratada' });
  assert.equal(Buffer.from(bytes.slice(0, 5)).toString(), '%PDF-');
  assert.ok(bytes.length > 20000);
});

test('aceite antigo (plano legado, sem adicionais no termo) continua preenchendo sem sobras', () => {
  const legacy = { source: 'catalog', plan_name: 'Profissional', plan_code: 'profissional', cycle: 'yearly', amount_cents: 172300, limits: { max_units: 400, max_concierges: 2 } };
  const { text } = fillContract({ ...base, terms: legacy });
  assert.doesNotMatch(text, /\{\{|\}\}/);
  assert.ok(text.includes('Faixa de Unidades: até 400 unidades'));
  assert.ok(text.includes('Treinamento Presencial (serviço adicional opcional): Não contratado (serviço opcional)'));
  // v1.1 (histórico) continua preenchendo igual: sem sobras e com os mesmos textos.
  const t11 = fillContract({ ...base, document_version: '1.1', document_md: v11, terms: legacy }).text;
  assert.doesNotMatch(t11, /\{\{|\}\}/);
  assert.ok(t11.includes('Custo de Referência por Unidade: R$ 0,36 por unidade/mês (calculado no limite superior da faixa)'));
  // Documento v1.0 (o que já foi aceito) segue com o mesmo resultado de antes.
  const v10 = v11.replace('{{PLANO_FAIXA_UNIDADES}}', '').replace('{{PLANO_CUSTO_UNIDADE}}', '').replace('{{TREINAMENTO_PRESENCIAL_DESCRICAO}}', '');
  assert.ok(fillContract({ ...base, document_md: v10, terms: legacy }).text.includes('Implantação Inicial (serviço adicional opcional): Isenta'));
});

function env(vars) {
  const saved = {}; for (const [k, v] of Object.entries(vars)) { saved[k] = process.env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  return () => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } };
}

test('pagamento Asaas: referência "ad-" vai para a conferência de adicionais; demais seguem para a assinatura', async () => {
  const restore = env({ ASAAS_ENV: 'sandbox', ASAAS_API_KEY: '$aact_hmlg_teste', ASAAS_WEBHOOK_TOKEN: 'x'.repeat(40), VERCEL_ENV: 'preview',
    SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'svc' });
  const fetch0 = globalThis.fetch; const rpcs = [];
  const ref = { current: '' };
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.includes('/payments/')) return Response.json({ id: u.split('/').pop(), status: 'RECEIVED', value: 500, billingType: 'PIX', checkoutSession: '00000000-0000-4000-8000-00000000c0de', externalReference: ref.current });
    if (u.includes('/rpc/')) { rpcs.push([u.split('/rpc/')[1], JSON.parse(init.body)]); return Response.json({ result: 'paid' }); }
    throw new Error(`rede inesperada ${u}`);
  };
  try {
    const { serviceClient } = await import('../../api/_lib/supabase.ts');
    ref.current = 'ad-' + 'a'.repeat(32);
    await verifyAndApplyAsaas(serviceClient(), 'pay_1');
    ref.current = 'pp-' + 'b'.repeat(32);
    await verifyAndApplyAsaas(serviceClient(), 'pay_2');
    ref.current = 'ad-forjado';
    await verifyAndApplyAsaas(serviceClient(), 'pay_3');
    assert.deepEqual(rpcs.map(([n]) => n), ['apply_verified_addon_payment', 'apply_verified_asaas_payment', 'apply_verified_asaas_payment']);
    assert.equal(rpcs[0][1].p_amount_cents, 50000);
  } finally { globalThis.fetch = fetch0; restore(); }
});
