// Busca de unidade por texto, pura (sem rede): "a 101", "quadra 3 lote 10", "rua das palmeiras casa 12".
// Prefixos verticais e horizontais são ignorados só como palavra inteira ("Alameda das Rosas" não perde "al").
export interface MatchableUnit { id: string; block: string | null; label: string; active: boolean }

const PREFIX = /\b(?:apartamento|apto|apt|ap|unidade|un|bloco|bl|torre|tr|quadra|qd|lote|lt|casa|cs|chacara|numero|num)\b\.?/g;
const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(PREFIX, ' ').replace(/\s+/g, ' ').trim();

export function matchUnits<T extends MatchableUnit>(units: T[], q: string, ocrReview = false): T[] {
  const query = norm(q);
  if (!query) return units.filter((u) => u.active).slice(0, 30);
  const parts = query.split(' ');
  // Na conferência, não resolver um bloco completo por substring (5A também ocorre em 15A).
  if (ocrReview && parts.length === 2 && /^\d+[a-z]$/.test(parts[0]) && /^\d+[a-z]?$/.test(parts[1])) {
    const plain = (value: string) => value.replace(/^0+(?=\d)/, '');
    return units.filter(u => u.active && plain(norm(u.block || '')) === plain(parts[0]) &&
      (norm(u.label).startsWith(parts[1]) || plain(norm(u.label)) === plain(parts[1]))).slice(0, 30);
  }
  return units.filter((u) => u.active && parts.every((p) => norm(`${u.block || ''} ${u.label}`).includes(p))).slice(0, 30);
}
