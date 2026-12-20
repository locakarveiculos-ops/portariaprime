import { parseLocalRead, type LocalRead } from './label-parse.js';
import { unitHypotheses } from './unit-hypotheses.js';

export type Pair = { block: string; unit: string };
export type Evidence = { enabled: boolean; nameUnits: number; destinations: number; unit: string | null; peopleHere: number; paired: boolean };
export type VerifyDestination = (name: string | null, pairs: Pair[]) => Promise<Evidence>;
export type Reading = { name: string | null; pairs: Pair[]; explicit: boolean; unsafe: boolean; visual: boolean; recovered: boolean; failed: boolean };
const fold = (s: string | null) => (s || '').normalize('NFD').replace(/\p{M}/gu,'').trim().toUpperCase().replace(/\s+/g,' ');
const fullName = (s: string | null) => {
  const parts = fold(s).split(' ').filter(t => !['DA','DE','DO','DAS','DOS','E'].includes(t));
  return parts.length >= 2 && parts.every(t => /^\p{L}{2,}(?:[-']\p{L}+)*$/u.test(t));
};

export function readDestination(read: LocalRead | null): Reading {
  if (!read) return { name: null, pairs: [], explicit: false, unsafe: false, visual: false, recovered: false, failed: true };
  const { recipientName: name, senderName, local, complement } = parseLocalRead(read);
  const { hypotheses, alerts } = unitHypotheses({ complement, complementScore: local.complementScore });
  const valid = hypotheses.filter(h => !h.lowConfidence && h.block && h.unit && !h.transforms.includes('zero à esquerda'));
  return { name, pairs: valid.map(h => ({ block:h.block!, unit:h.unit! })), explicit: valid.length===1 && valid[0].explicit,
    unsafe: !local.destinationFound || local.injectedTextIgnored || (!!name && fold(name)===fold(senderName)) || alerts.some(a=>a.startsWith('Mais de um')),
    visual: local.complementAltConflict || local.qualityWarnings.some(w=>['blur','glare','dark','low_contrast'].includes(w)) ||
      (local.recipientScore ?? 1)<0.8 || (local.complementScore ?? 1)<0.8,
    recovered: !!local.recoveredComplement, failed:false };
}

export function secondDestination(label: { recipientName: string | null; block: string | null; unit: string | null; senderName?: string | null; alerts: string[]; confidence?: number }): Reading {
  const name=label.recipientName;
  return { name, pairs: label.block && label.unit ? [{ block:label.block,unit:label.unit }] : [], explicit:true,
    unsafe: !!label.alerts.length || (!!name && fold(name)===fold(label.senderName ?? null)), visual:(label.confidence ?? 0)<80, recovered:false, failed:false };
}

export type Verdict = { action:'review'|'visual'|'suggest'; unit:string|null; person:boolean; reason:string };
export function decideD(input: Reading, evidence: Evidence, image: boolean): Verdict {
  const review = (reason:string): Verdict => ({action:'review',unit:null,person:false,reason});
  const visual = (reason:string): Verdict => ({...review(reason), action:image?'visual':'review'});
  if (!evidence?.enabled || ![evidence.destinations,evidence.peopleHere,evidence.nameUnits].every(n=>Number.isInteger(n) && n>=0)
      || typeof evidence.paired!=='boolean') return review('Cadastro indisponível. Confira a unidade.');
  if (input.failed) return visual('Leitor local indisponível.');
  if (input.unsafe) return review('Confira o destinatário e o endereço na etiqueta.');
  if (evidence.paired) return review('Confira o primeiro dígito: os blocos 5 e 15 têm esse apartamento.');
  if (evidence.destinations>1) return review('Mais de uma unidade possível. Confira a orientação.');
  if (input.pairs.length && !evidence.destinations && !input.visual) return review('Endereço fora do cadastro.');
  if (evidence.nameUnits && evidence.destinations && !evidence.peopleHere) return review('O nome pertence a outra unidade.');
  if (evidence.nameUnits>1 && (!input.explicit || evidence.peopleHere!==1)) return review('Homônimos ou mais de um vínculo. Confira a unidade.');
  if (input.recovered) return review('Confira o complemento recuperado na etiqueta.');
  if (input.visual) return visual('Dúvida visual. Confira a etiqueta.');
  if (!input.pairs.length || !fullName(input.name) || !evidence.unit || evidence.destinations!==1 || !evidence.nameUnits || !evidence.peopleHere)
    return review('Nome e endereço não confirmados em conjunto. Escolha a unidade.');
  if (!input.explicit && evidence.peopleHere!==1) return review('Confira a ordem de bloco e apartamento.');
  return { action:'suggest', unit:evidence.unit, person:evidence.peopleHere===1,
    reason:evidence.peopleHere===1?'Nome e endereço conferem. Confirme antes de salvar.':'Unidade confirmada. Há pessoas com o mesmo nome; confira o destinatário.' };
}
