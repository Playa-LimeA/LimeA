import { createContext } from 'react';

export interface KnowledgeReferenceActions {
  onOpen(citationId: string): void;
}

export const KnowledgeReferenceContext = createContext<KnowledgeReferenceActions | null>(null);
