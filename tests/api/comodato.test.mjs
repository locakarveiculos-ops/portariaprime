// Aparelho em comodato: Anexo I da v1.2 com o aparelho cadastrado (e texto padrão sem cadastro), Termo de
// Recebimento e Comodato em PDF (1 página) e envio/sincronização na Autentique com rede e Supabase simulados.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { parseDraft } from '../../src/lib/legal-text.ts';
import { fillContract, NA_ENTREGA } from '../../api/_lib/contract-fill.ts';
import { renderComodatoTerm, termLines } from '../../api/_lib/comodato-term-pdf.ts';
import { POST } from '../../api/billing/[action].ts';

const { body } = parseDraft(readFileSync('docs/legal/contrato-saas.md', 'utf8'));
const base = { id: '99999999-2222-4333-8444-555555555555', accepted_at: '2026-12-16T15:00:00Z', timezone: 'America/Sao_Paulo', document_version: '1.2', document_md: body,
  contractor_name: 'Condomínio Comodato', contractor_document: '11444777000161', contractor_address: 'Rua das Flores, 10, Centro, São Paulo/SP, 01000-000',
  representative_name: 'Maria Síndica', representative_cpf: '52998224725', representative_email: 'maria@exemplo.invalid', representative_phone: '11999990000',
  trial_started_at: '2026-12-16T15:00:00Z', trial_ends_at: '2027-01-16T15:00:00Z',
  terms: { source: 'catalog', plan_name: 'PLANO 100', plan_code: 'plano_100', cycle: 'monthly', amount_cents: 14990, monthly_amount_cents: 14990, limits: { max_units: 100, max_concierges: 1 } } };
const DEVICE = { brand: 'Samsung', model: 'Galaxy A15', imei1: '356938035643809', imei2: '356938035643817', serial_number: 'R58X12345', accessories: ['Carregador', 'Cabo USB', 'Capa'] };

test('Anexo I v1.2: aparelho cadastrado preenche marca/modelo, IMEI e acessórios; sem cadastro, texto padrão', () => {
  const com = fillContract({ ...base, comodato_device: DEVICE }).text;
  assert.doesNotMatch(com, /\{\{|\}\}/);
  assert.ok(com.includes('Marca/Modelo: Samsung Galaxy A15 | IMEI / Série: 356938035643809 / 356938035643817 · Série R58X12345 | Acessórios: Carregador, Cabo USB, Capa'));
  const sem = fillContract(base).text;
  assert.ok(sem.includes(`Marca/Modelo: ${NA_ENTREGA} | IMEI / Série: ${NA_ENTREGA} | Acessórios: ${NA_ENTREGA}`));
  const parcial = fillContract({ ...base, comodato_device: { brand: 'Motorola', model: 'G24', imei1: null, accessories: [] } }).text;
  assert.ok(parcial.includes(`Marca/Modelo: Motorola G24 | IMEI / Série: ${NA_ENTREGA} | Acessórios: ${NA_ENTREGA}`));
});

const TERM = { device: { id: '11111111-2222-4333-8444-000000000001', ...DEVICE, market_value_cents: 129900, condition: 'Novo, lacrado', delivered_at: '2026-12-16T15:00:00Z' },
  tenant: { name: 'Condomínio Comodato', document: '11444777000161', timezone: 'America/Sao_Paulo' },
  contract: { document_version: '1.2', accepted_at: '2026-12-16T15:00:00Z', representative_name: 'Maria Síndica', representative_cpf: '52998224725', contractor_address: 'Rua das Flores, 10' } };

test('Termo de Comodato: 1 página, dados do aparelho, valor de mercado e ciência da Cláusula 7ª-A', async () => {
  const t = termLines(TERM);
  const rows = Object.fromEntries(t.rows);
  assert.equal(rows['IMEI 1 / IMEI 2'], '356938035643809 / 356938035643817');
  assert.equal(rows['Acessórios entregues'], 'Carregador, Cabo USB, Capa');
  assert.match(rows['Valor de referência de mercado'], /R\$\s?1\.299,00/);
  assert.equal(rows['Contrato vinculado'], 'Contrato de Licenciamento SaaS e Comodato v1.2, aceito em 16/12/2026');
  assert.match(rows['Representante'], /Maria Síndica – CPF 529\.982\.247-25/);
  assert.ok(t.clauses.join(' ').includes('Cláusula 7ª-A') && t.clauses.join(' ').includes('multa de 10%'));
  const { bytes, positions } = await renderComodatoTerm(TERM);
  assert.equal(Buffer.from(bytes.slice(0, 5)).toString(), '%PDF-');
  assert.equal((await PDFDocument.load(bytes)).getPageCount(), 1);
  assert.equal(positions.contractor[0].z, 1);
  assert.ok(+positions.owner[0].x > +positions.contractor[0].x);
  // Sem contrato aceito: campos em branco para assinatura presencial, sem dado inventado.
  const sem = Object.fromEntries(termLines({ ...TERM, contract: null }).rows);
  assert.match(sem['Representante'], /^_+ – CPF _+$/);
});

function env(vars) {
  const saved = {}; for (const [k, v] of Object.entries(vars)) { saved[k] = process.env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  return () => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } };
}
const req = (action, body) => new Request(`https://x.test/api/billing/${action}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer jwt' }, body: JSON.stringify(body) });

test('envio do Termo: só com comodato_manage; 2 signatários na Autentique; estado gravado; reenvio não duplica', async () => {
  const fetch0 = globalThis.fetch; const calls = []; let caps = ['comodato'];
  const device = { ...TERM.device, tenant_id: 't1', term_status: 'nao_gerado', term_autentique_document_id: null, term_signed_pdf_path: null };
  globalThis.fetch = async (url, init) => {
    const u = String(url); calls.push({ u, init });
    if (u.endsWith('/auth/v1/user')) return Response.json({ id: 'u1', email: 'admin@x.invalid' });
    if (u.endsWith('/rpc/comodato_term_data')) return Response.json({ ...TERM, device, contract: { ...TERM.contract, representative_email: 'maria@exemplo.invalid' } });
    if (u.endsWith('/rpc/platform_context')) return Response.json({ capabilities: caps });
    if (u.endsWith('/rpc/comodato_term_sent')) { device.term_status = 'aguardando_assinaturas'; device.term_autentique_document_id = 'docTermo123'; return Response.json(null); }
    if (u.includes('autentique.com.br')) return Response.json({ data: { createDocument: { id: 'docTermo123', signatures: [
      { public_id: 'pc', email: 'maria@exemplo.invalid', link: { short_link: 'https://assina.ae/c' } },
      { public_id: 'po', email: 'dono@exemplo.invalid', link: { short_link: 'https://assina.ae/o' } }] } } });
    throw new Error(`inesperado ${u}`);
  };
  const restore = env({ SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'svc', AUTENTIQUE_API_TOKEN: 'tok', AUTENTIQUE_OWNER_EMAIL: 'dono@exemplo.invalid', AUTENTIQUE_SANDBOX: 'true' });
  try {
    assert.equal((await POST(req('comodato_term_send', { deviceId: TERM.device.id }))).status, 403);
    assert.ok(!calls.some((c) => c.u.includes('autentique')), 'sem permissão não chama a Autentique');
    caps = ['comodato', 'comodato_manage'];
    const r = await POST(req('comodato_term_send', { deviceId: TERM.device.id }));
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { status: 'aguardando_assinaturas', signUrl: 'https://assina.ae/c', ownerUrl: 'https://assina.ae/o', sandbox: true });
    const call = calls.find((c) => c.u.includes('autentique'));
    const ops = JSON.parse(call.init.body.get('operations'));
    assert.deepEqual(ops.variables.signers.map((s) => s.email), ['maria@exemplo.invalid', 'dono@exemplo.invalid']);
    assert.match(ops.variables.document.name, /^Termo de Comodato Portaria Prime - Condomínio Comodato/);
    const sent = JSON.parse(calls.find((c) => c.u.endsWith('/rpc/comodato_term_sent')).init.body);
    assert.deepEqual([sent.p_document_id, sent.p_contractor_id, sent.p_owner_id, sent.p_signer_email], ['docTermo123', 'pc', 'po', 'maria@exemplo.invalid']);
    const n = calls.filter((c) => c.u.includes('autentique')).length;
    const again = await (await POST(req('comodato_term_send', { deviceId: TERM.device.id }))).json();
    assert.equal(again.reused, true);
    assert.equal(calls.filter((c) => c.u.includes('autentique')).length, n, 'reenvio não cria outro documento');
    // PDF para assinatura presencial: qualquer usuário autorizado pelo banco (a RPC confere).
    const pdf = await (await POST(req('comodato_term_pdf', { deviceId: TERM.device.id }))).json();
    assert.equal(Buffer.from(pdf.pdfBase64, 'base64').subarray(0, 5).toString(), '%PDF-');
  } finally { globalThis.fetch = fetch0; restore(); }
});

test('aceite com Autentique recusa e-mail com "+" antes de registrar (a Autentique devolve format_is_invalid)', async () => {
  const { parseAcceptInput } = await import('../../api/billing/_contract.ts');
  const ok = { tenantId: '11111111-2222-4333-8444-555555555555', accepted: true, documentSha256: 'a'.repeat(64), plan: 'plano_100', cycle: 'monthly',
    contractorName: 'Cond', contractorDocument: '11444777000161', contractorAddress: 'Rua das Flores, 10, Centro', representativeName: 'Maria Síndica',
    representativeCpf: '52998224725', representativeEmail: 'maria@exemplo.invalid', representativePhone: '11999990000', representativeRole: 'Síndica', representativeAuthority: 'Ata de eleição' };
  assert.equal(parseAcceptInput(ok).representativeEmail, 'maria@exemplo.invalid');
  assert.throws(() => parseAcceptInput({ ...ok, representativeEmail: 'maria+condominio@exemplo.invalid' }), /sinal "\+"/);
});

test('painel do síndico: erro técnico da Autentique vira orientação clara', async () => {
  const { signError } = await import('../../src/lib/sign-error.ts');
  assert.match(signError('Autentique HTTP 200: validation {"signers.0.email":["format_is_invalid"]}'), /sinal "\+"/);
  assert.match(signError('Autentique HTTP 500: erro'), /Atualizar status/);
  assert.equal(signError('Documento recusado pelo síndico'), 'Documento recusado pelo síndico');
});
