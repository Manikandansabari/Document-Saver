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
  previewType: "image" | "pdf" | "text" | null;
}

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  avatarUpdatedAt?: string;
  totpEnabled: boolean;
}

