// Chamada para o contrato vigente (v1.2, com celular em comodato): aparece para quem gerencia o faturamento
// enquanto o condomínio não tiver aceite da versão publicada. Não bloqueia nada da operação.
import React, { useEffect, useState } from 'react';
import { rpc } from '../../lib/api';
import { onLink } from '../../lib/router';
import { Alert } from '../../components/ui';

type Overview = { state: string; current_version: string | null; can_manage: boolean; acceptances: { status: string; document_version: string }[] };
const cache = new Map<string, Overview>();

export function ContractNotice({ tenantId, base }: { tenantId: string; base: string }) {
  const [ov, setOv] = useState<Overview | null>(cache.get(tenantId) || null);
  useEffect(() => {
    if (cache.has(tenantId)) return;
    rpc<Overview>('contract_overview', { p_tenant: tenantId }).then((d) => { cache.set(tenantId, d); setOv(d); }).catch(() => {});
  }, [tenantId]);
  if (!ov?.current_version || !ov.can_manage) return null;
  const current = ov.acceptances.find((a) => a.status === 'active' || a.status === 'pending_verification');
  if (current?.document_version === ov.current_version) return null;
  return (
    <Alert tone="info">
      {current ? `O contrato do condomínio está na versão ${current.document_version}.` : 'O condomínio ainda não tem contrato assinado.'} Revise e assine o contrato
      vigente (versão {ov.current_version}) com a faixa do plano e o celular da Portaria Prime em comodato. A portaria continua funcionando normalmente.{' '}
      <a className="underline font-semibold" href={`${base}/configuracoes?m=plano`} onClick={onLink}>Revisar e assinar</a>
    </Alert>
  );
}
