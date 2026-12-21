import type { SupabaseClient } from '@supabase/supabase-js';
import { decideD, readDestination, secondDestination, type Evidence, type Reading, type Verdict } from './destination-d.js';
import type { LocalRead } from './label-parse.js';
import { runLabelPipeline, type PipelineDeps, type PipelineInput, type PipelineResult } from './pipeline.js';

export type CheckD = (input: Reading) => Promise<Evidence>;
export const checkD = (svc: SupabaseClient, tenant: string, op: string): CheckD => async input => {
  const { data, error } = await svc.rpc('ocr_d_check', { p_tenant: tenant, p_op: op, p_name: input.name, p_pairs: input.pairs });
  if (error || typeof data?.enabled !== 'boolean') throw new Error('Conferência indisponível');
  return data;
};

const unavailable: Verdict = {action:'review', unit:null, person:false, reason:'Cadastro indisponível. Confira a unidade manualmente.'};

function apply(r: PipelineResult, d: Verdict, evidence?: Evidence): PipelineResult {
  const ok=d.action==='suggest';
  const pair=evidence?.paired;
  const match = { status: ok ? (d.person ? 'matched' : 'unit_only') : 'ambiguous', unit_id: ok ? d.unit : null,
    alerts: ok && !d.person ? [d.reason] : [] } as const;
  // O cliente antigo só pré-seleciona um matched. Homônimos na mesma unidade não viram identificação de pessoa.
  return { ...r, label: { ...r.label, block: pair || !ok ? null : r.label.block, unit: ok ? r.label.unit : null, match },
    decision:{...r.decision, decision:ok?'suggest':'review', match, unitId:ok?d.unit:null, bulkEligible:false,
      conflict:!ok, klass:ok?'A':'C', reasons:[d.reason], hint:ok?null:d.reason} };
}

export async function localWithD(deps:PipelineDeps,input:PipelineInput,verify?:CheckD) {
  let raw: LocalRead | null=null;
  // Captura só em memória a resposta já obtida, sem segunda inferência. O contrato anterior permanece isolado.
  const reader = { read: async (...args:Parameters<typeof deps.reader.read>) => (raw=await deps.reader.read(...args)),
    crop: (...args:Parameters<typeof deps.reader.crop>) => deps.reader.crop(...args) };
  const r = await runLabelPipeline({...deps,reader},input);
  // Sem leitura local (serviço parado, prazo, erro) a D não tem o que conferir: a reserva segue o fluxo atual do Gemini,
  // com conferência no cadastro e a trava dos blocos 5/15. Antes, a D descartava a unidade lida pelo Gemini (21/12/2026).
  if (!verify || r.localError) return { result:r, d:null };
  try {
    const reading=readDestination(raw);
    const evidence=await verify(reading);
    if (!evidence.enabled) return { result:r, d:null };
    const d=decideD(reading,evidence,true);
    return { result:apply(r,d,evidence), d };
  } catch { return {result:apply(r,unavailable), d:unavailable}; }
}

export async function verifySecondD<T extends Parameters<typeof secondDestination>[0]>(label:T, verify:CheckD) {
  try {
    const input=secondDestination(label);
    const evidence=await verify(input);
    const d=decideD(input,evidence,false);
    return { ...label, block:d.unit?label.block:null, unit:d.unit?label.unit:null, decision:d.action,
      match:{status:d.unit?(d.person?'matched':'unit_only'):'ambiguous',unit_id:d.unit,alerts:d.unit&&d.person?[]:[d.reason]},
      reviewReasons:[d.reason],hint:d.unit?null:d.reason,bulkEligible:false,requiresConfirmation:true,ocrEngine:'gemini',secondOption:true };
  } catch { return null; }
}
