import { createContext, useContext } from 'react';

/** Onde abrir pop-ups que saem da árvore visual. Uma área com tema próprio informa o seu recipiente; as demais usam o body. */
export const PortalHost = createContext<HTMLElement | null>(null);
export const usePortalHost = () => useContext(PortalHost) || document.body;
