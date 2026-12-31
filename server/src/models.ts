export type PreviewType = "image" | "pdf" | "text" | null;

export interface DocumentItem {
  id: string;
  name: string;
  contentType: string;
  size: number;
  folder: string;
  tags: string[];
  notes: string;
  createdAt: string;
  updatedAt: string;
  previewType: PreviewType;
}

export interface StoredDocument {
  id: string;
  ownerId: string;
  name: string;
  contentType: string;
  size: number;
  folder: string;
  tags: string[];
  notes: string;
  createdAt: string;
  updatedAt: string;
}

