/**
 * Termo de Recebimento e Comodato do aparelho (mesma função de /api/billing; limite de funções da Vercel).
 *   POST /api/billing/comodato_term_pdf   { deviceId }  -> PDF (assinado, se houver; senão gerado agora). Plataforma ou admin do condomínio.
 *   POST /api/billing/comodato_term_send  { deviceId }  -> envia à Autentique (síndico + Contratada). Só plataforma (comodato_manage).
 *   POST /api/billing/comodato_term_sync  { deviceId }  -> consulta a Autentique e aplica o estado. Plataforma.
 * Permissão sempre conferida no banco (RPC como o usuário); estado do Termo só com o que a Autentique confirmou.
 */
import { createHash } from 'node:crypto';
import { handler, json, readJson, isUuid, HttpError } from '../_lib/http.js';
import { requireUser, serviceClient, rpcError } from '../_lib/supabase.js';
import { autentiqueConfig, createDocument, downloadSigned, getDocument, signatureLink } from '../_lib/autentique.js';
import { renderComodatoTerm, type TermData } from '../_lib/comodato-term-pdf.js';

type Data = TermData & { device: TermData['device'] & { tenant_id: string; term_status: string; term_autentique_document_id: string | null; term_signed_pdf_path: string | null;
  term_contractor_url?: string | null }; billing_email?: string | null };

async function svcRpc(svc: any, fn: string, args: Record<string, unknown>) {
  const { data, error } = await svc.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data;
}

/** Consulta a Autentique e aplica o estado do Termo (webhook e botão "Atualizar"). */
export async function syncTerm(svc: any, deviceId: string) {
  const d: Data = await svcRpc(svc, 'comodato_term_data', { p_device: deviceId });
  const docId = d.device.term_autentique_document_id;
  if (!docId) return { status: d.device.term_status };
  const doc = await getDocument(docId);
  if (!doc) throw new Error('Documento não encontrado na Autentique');
  const { data: row } = await svc.from('comodato_devices').select('term_contractor_signer_id, term_owner_signer_id').eq('id', deviceId).single();
  const by = (id: string) => doc.signatures.find((x) => x.public_id === id);
  const c = by(row?.term_contractor_signer_id), o = by(row?.term_owner_signer_id);
  if (c?.rejected || o?.rejected) { await svcRpc(svc, 'comodato_term_state', { p_device: deviceId, p_status: 'recusado' }); return { status: 'recusado' }; }
  if (c?.signed && o?.signed) {
    let path: string | null = null;
    if (!d.device.term_signed_pdf_path && doc.files.signed) {
      const bytes = await downloadSigned(doc.files.signed);
      path = `${d.device.tenant_id}/${deviceId}/termo/termo-comodato-assinado.pdf`;
      const up = await svc.storage.from('comodato-devices').upload(path, bytes, { contentType: 'application/pdf', upsert: true });
      if (up.error) throw new Error(`storage: ${up.error.message}`);
      console.log('[comodato.term] assinado', deviceId, createHash('sha256').update(bytes).digest('hex').slice(0, 12));
    }
    const signedAt = [c.signed, o.signed].sort().at(-1);
    await svcRpc(svc, 'comodato_term_state', { p_device: deviceId, p_status: 'assinado', p_signed_at: signedAt, p_pdf_path: path });
    return { status: 'assinado' };
  }
  return { status: 'aguardando_assinaturas', contractorSigned: !!c?.signed, ownerSigned: !!o?.signed };
}

async function canManage(client: any) {
  const { data, error } = await client.rpc('platform_context');
  if (error) rpcError(error);
  return Array.isArray(data?.capabilities) && data.capabilities.includes('comodato_manage');
}

export async function comodatoAction(action: string, request: Request) {
  const body = await readJson(request, 2048);
  if (!isUuid(body?.deviceId)) throw new HttpError(400, 'Aparelho inválido.');
  const { client } = await requireUser(request);
  const { data, error } = await client.rpc('comodato_term_data', { p_device: body.deviceId });
  if (error) rpcError(error);
  const d = data as Data;
  const svc = serviceClient();

  if (action === 'comodato_term_pdf') {
    if (d.device.term_signed_pdf_path) {
      const { data: s, error: e } = await svc.storage.from('comodato-devices').createSignedUrl(d.device.term_signed_pdf_path, 300);
      if (e || !s?.signedUrl) throw new HttpError(503, 'Termo assinado indisponível agora. Tente novamente.');
      return json({ url: s.signedUrl, signed: true });
    }
    const { bytes } = await renderComodatoTerm(d);
    return json({ pdfBase64: Buffer.from(bytes).toString('base64'), filename: `termo-comodato-${d.device.id.slice(0, 8)}.pdf`, signed: false });
  }

  if (!(await canManage(client))) throw new HttpError(403, 'Acesso restrito à administração da plataforma.');
  if (action === 'comodato_term_sync') return json(await syncTerm(svc, body.deviceId));

  // comodato_term_send
  const cfg = autentiqueConfig();
  if (!cfg.ready) throw new HttpError(503, 'Assinatura eletrônica não configurada no servidor.');
  if (d.device.term_status === 'aguardando_assinaturas' && d.device.term_autentique_document_id) {
    return json({ status: 'aguardando_assinaturas', reused: true, signUrl: d.device.term_contractor_url || null });
  }
  if (!d.device.imei1 && !d.device.serial_number) throw new HttpError(400, 'Cadastre o IMEI ou o número de série antes de enviar o Termo.');
  const email = (d.contract?.representative_email || d.billing_email || '').toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(409, 'Condomínio sem e-mail do síndico para assinatura.');
  if (email === cfg.ownerEmail) throw new HttpError(409, 'O e-mail do síndico não pode ser o mesmo da Contratada.');
  if (email.includes('+')) throw new HttpError(409, 'A Autentique não aceita e-mail com o sinal "+". Atualize o e-mail do síndico no contrato.');
  const name = d.contract?.representative_name || d.tenant.name;
  const { bytes, positions } = await renderComodatoTerm(d);
  try {
    const doc = await createDocument(`Termo de Comodato Portaria Prime - ${d.tenant.name}`.slice(0, 180), bytes, [
      { name, email, positions: positions.contractor.map((p) => ({ ...p, element: 'SIGNATURE' as const })) },
      { name: cfg.ownerName, email: cfg.ownerEmail!, positions: positions.owner.map((p) => ({ ...p, element: 'SIGNATURE' as const })) },
    ], 'Termo de Recebimento e Comodato do aparelho da Portaria Prime (Cláusula 7ª-A do contrato). Confira os dados e assine.');
    const find = (e: string) => doc.signatures.find((s) => (s.email || '').toLowerCase() === e.toLowerCase());
    const c = find(email), o = find(cfg.ownerEmail!);
    if (!c || !o) throw new Error('Autentique não devolveu os dois signatários');
    const cUrl = c.link?.short_link || await signatureLink(c.public_id).catch(() => null);
    const oUrl = o.link?.short_link || await signatureLink(o.public_id).catch(() => null);
    await svcRpc(svc, 'comodato_term_sent', { p_device: body.deviceId, p_document_id: doc.id, p_contractor_id: c.public_id, p_contractor_url: cUrl,
      p_owner_id: o.public_id, p_owner_url: oUrl, p_signer_email: email });
    return json({ status: 'aguardando_assinaturas', signUrl: cUrl, ownerUrl: oUrl, sandbox: doc.sandbox });
  } catch (e: any) {
    await svcRpc(svc, 'comodato_term_state', { p_device: body.deviceId, p_status: 'falha_envio' }).catch(() => null);
    console.error('[comodato.term.send]', String(e?.message || e).slice(0, 300));
    throw new HttpError(502, 'A Autentique não confirmou o envio do Termo. Tente novamente.');
  }
}
