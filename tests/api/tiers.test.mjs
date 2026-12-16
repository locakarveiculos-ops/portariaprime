// Faixas por unidades: classificação (1, 100, 101, 200, 360, 901, 1000, 1001), custo por unidade,
// contrato v1.1 preenchido sem sobras (inclusive PDF oficial), aceite antigo preservado e roteamento do
// pagamento de serviços adicionais. Sem rede real: Asaas e Supabase simulados.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tierForUnits, tierPlans, tierRange, perUnitCents, rangeLabel, TIER_CODES, isTier } from '../../src/lib/tiers.ts';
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

test('classificação por unidades nos limites das faixas', () => {
  assert.deepEqual(tiers.map((t) => t.code), TIER_CODES);
  const cases = { 1: 'plano_100', 100: 'plano_100', 101: 'plano_200', 200: 'plano_200', 360: 'plano_400', 901: 'plano_1000', 1000: 'plano_1000' };
  for (const [u, code] of Object.entries(cases)) assert.equal(tierForUnits(Number(u), tiers)?.code, code, `${u} unidades`);
  assert.equal(tierForUnits(1001, tiers), null, '1001: sob orçamento');
  assert.equal(tierForUnits(0, tiers), null); assert.equal(tierForUnits(NaN, tiers), null);
  assert.ok(isTier('plano_400') && !isTier('profissional'));
});

test('faixa e custo de referência por unidade (teto da faixa)', () => {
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

const { meta, body } = parseDraft(readFileSync('docs/legal/contrato-saas.md', 'utf8'));
const base = { id: '99999999-2222-4333-8444-555555555555', accepted_at: '2026-12-16T15:00:00Z', timezone: 'America/Sao_Paulo', document_version: '1.1', document_md: body,
  contractor_name: 'Condomínio Faixa', contractor_document: '11444777000161', contractor_address: 'Rua das Flores, 10, Centro, São Paulo/SP, 01000-000',
  representative_name: 'Maria Síndica', representative_cpf: '52998224725', representative_email: 'maria@exemplo.invalid', representative_phone: '11999990000',
  trial_started_at: '2026-12-16T15:00:00Z', trial_ends_at: '2027-01-16T15:00:00Z' };

test('contrato v1.1: cláusula 11 por faixas, Anexo I com novos campos e tabela, sem preços antigos', () => {
  assert.equal(meta.version, '1.1');
  assert.match(body, /VERSÃO OFICIAL 1\.1/);
  assert.match(body, /## CLÁUSULA 11ª – PREÇOS POR FAIXA DE UNIDADES, SERVIÇOS ADICIONAIS/);
  assert.match(body, /REENQUADRAMENTO/); assert.match(body, /sem cobrança retroativa/);
  for (const k of ['PLANO_NOME', 'PLANO_FAIXA_UNIDADES', 'PLANO_VALOR_MENSAL', 'PLANO_VALOR_EXTENSO', 'PLANO_CUSTO_UNIDADE', 'TAXA_IMPLANTACAO_DESCRICAO', 'TREINAMENTO_PRESENCIAL_DESCRICAO'])
    assert.ok(body.includes(`{{${k}}}`), k);
  assert.match(body, /\| PLANO 400 \| 301 a 400 \| R\$ 299,90 \| R\$ 0,75 \|/);
  assert.match(body, /\| Acima de 1\.000 unidades \| — \| Sob orçamento \| — \|/);
  assert.doesNotMatch(body, /R\$ ?(99|119|169|269|369)(,00)?\b/);
  assert.doesNotMatch(body, /Isenta nos planos autogeridos/);
});

test('preenchimento v1.1: PLANO 400 anual com adicionais, nenhum {{}} sobra e PDF oficial gerado', async () => {
  const terms = { source: 'catalog', plan_name: 'PLANO 400', plan_code: 'plano_400', cycle: 'yearly', amount_cents: 305800,
    limits: { max_units: 400, max_concierges: 2 },
    addons: [{ code: 'implantacao_inicial', name: 'Implantação inicial', amount_cents: 25000, status: 'contratado' },
             { code: 'treinamento_presencial', name: 'Treinamento presencial', amount_cents: 25000, status: 'nao_contratado' }] };
  const { text } = fillContract({ ...base, terms });
  assert.doesNotMatch(text, /\{\{|\}\}/);
  for (const s of ['Faixa de Unidades: de 301 a 400 unidades', 'R$ 254,83 (duzentos e cinquenta e quatro reais e oitenta e três centavos, equivalente mensal)',
    'Custo de Referência por Unidade: R$ 0,64 por unidade/mês',
    'Implantação Inicial (serviço adicional opcional): Contratado — R$ 250,00 (duzentos e cinquenta reais), pagamento único, cobrado em pedido separado',
    'Treinamento Presencial (serviço adicional opcional): Não contratado (opcional: R$ 250,00 (duzentos e cinquenta reais), pagamento único)'])
    assert.ok(text.includes(s), s);
  const monthly = fillContract({ ...base, terms: { ...terms, cycle: 'monthly', amount_cents: 29990 } }).text;
  assert.ok(monthly.includes('R$ 299,90 (duzentos e noventa e nove reais e noventa centavos)'));
  assert.ok(monthly.includes('Custo de Referência por Unidade: R$ 0,75 por unidade/mês'));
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
  // Documento v1.0 (o que já foi aceito) segue com o mesmo resultado de antes.
  const v10 = body.replace('{{PLANO_FAIXA_UNIDADES}}', '').replace('{{PLANO_CUSTO_UNIDADE}}', '').replace('{{TREINAMENTO_PRESENCIAL_DESCRICAO}}', '');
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
