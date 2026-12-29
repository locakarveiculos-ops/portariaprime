/** Revisão do aplicativo em uso, gravada no build. Sem o valor, tudo aparece como desconhecido. */
export interface Build { revision: string | null; origin: 'publicada' | 'previa' | 'local' | 'desconhecida'; dirty: boolean; database: string | null }
declare const __PP_BUILD__: Build | undefined;
export const BUILD: Build = typeof __PP_BUILD__ === 'undefined' || !__PP_BUILD__ ? { revision: null, origin: 'desconhecida', dirty: false, database: null } : __PP_BUILD__;

export const UNKNOWN = 'Desconhecida';
/** Local e publicada são perguntas diferentes: um build local não sabe o que está publicado. */
export function versions(b: Build): { local: string; published: string } {
  const r = b.revision ? b.revision + (b.dirty ? ' com alterações não registradas' : '') : null;
  return { local: b.origin === 'publicada' ? 'Não se aplica: esta é a versão publicada' : r ? r + (b.origin === 'previa' ? ' (prévia)' : '') : UNKNOWN, published: b.origin === 'publicada' && r ? r : UNKNOWN };
}
/** O banco acompanha o aplicativo? Sem um dos lados, não há resposta. */
export function database(b: Build, db: { known?: boolean; version?: string | null } | null | undefined): { text: string; tone: 'success' | 'warning' | 'neutral' } {
  if (!db?.known || !db.version) return { text: UNKNOWN, tone: 'neutral' };
  if (!b.database) return { text: `${db.version}. O aplicativo não informa qual espera`, tone: 'neutral' };
  return db.version === b.database ? { text: `${db.version}, a mesma que o aplicativo espera`, tone: 'success' } : db.version < b.database ? { text: `${db.version}. O aplicativo espera ${b.database}: não ative recurso novo`, tone: 'warning' } : { text: `${db.version}, mais nova que a do aplicativo (${b.database})`, tone: 'warning' };
}
