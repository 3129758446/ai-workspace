export type WorkspaceContentKind = "note" | "artifact";

export interface ContentSourceRef {
  documentId: string;
  chunk: number;
  name?: string;
  page?: number;
  version?: string;
  excerpt?: string;
}

export interface ContentSource extends ContentSourceRef {
  name: string;
  available: boolean;
}

export interface ContentFields {
  title: string;
  body: string;
}

export interface WorkspaceContent extends ContentFields {
  id: string;
  kind: WorkspaceContentKind;
  conversationId: string | null;
  conversationAvailable: boolean;
  messageId: string | null;
  sources: ContentSource[];
  createdAt: number;
  updatedAt: number;
}

export interface NewContent extends ContentFields {
  kind: WorkspaceContentKind;
  conversationId?: string;
  messageId?: string;
  sources?: ContentSourceRef[];
}
