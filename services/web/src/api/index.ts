import type { AuthUser, DocumentItem } from "./types";

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    credentials: "same-origin",
    ...init,
    headers: {
      ...(init?.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
      "X-Document-Saver-Client": "1",
      ...init?.headers,
    },
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.error || `Request failed (${response.status})`);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

export const api = {
  auth: {
    me: () => request<{ user: AuthUser | null }>("/api/auth/me"),
    login: (email: string, password: string) =>
      request<{ user?: AuthUser; requiresTwoFactor?: boolean; challengeToken?: string }>("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ email, password }),
      }),
    verifyTwoFactor: (challengeToken: string, code: string) =>
      request<{ user: AuthUser }>("/api/auth/verify-2fa", {
        method: "POST",
        body: JSON.stringify({ challengeToken, code }),
      }),
    beginTwoFactorSetup: (password: string) =>
      request<{ secret: string; qrCodeDataUrl: string }>("/api/auth/2fa/setup", {
        method: "POST",
        body: JSON.stringify({ password }),
      }),
    confirmTwoFactorSetup: (code: string) =>
      request<{ user: AuthUser }>("/api/auth/2fa/confirm", {
        method: "POST",
        body: JSON.stringify({ code }),
      }),
    disableTwoFactor: (password: string, code: string) =>
      request<{ user: AuthUser }>("/api/auth/2fa/disable", {
        method: "POST",
        body: JSON.stringify({ password, code }),
      }),
    signup: (name: string, email: string, password: string) =>
      request<{ user: AuthUser }>("/api/auth/signup", {
        method: "POST",
        body: JSON.stringify({ name, email, password }),
      }),
    logout: () => request<void>("/api/auth/logout", { method: "POST" }),
    updateProfile: (name: string, email: string, currentPassword: string) =>
      request<{ user: AuthUser }>("/api/auth/profile", {
        method: "PATCH",
        body: JSON.stringify({ name, email, currentPassword }),
      }),
    changePassword: (currentPassword: string, newPassword: string) =>
      request<void>("/api/auth/change-password", {
        method: "POST",
        body: JSON.stringify({ currentPassword, newPassword }),
      }),
    revokeOtherSessions: () => request<void>("/api/auth/revoke-other-sessions", { method: "POST" }),
    deleteAccount: (password: string) =>
      request<void>("/api/auth/account", {
        method: "DELETE",
        body: JSON.stringify({ password }),
      }),
    uploadAvatar: async (image: File) => {
      const response = await fetch("/api/auth/avatar", {
        method: "PUT",
        credentials: "same-origin",
        headers: {
          "Content-Type": image.type,
          "X-Document-Saver-Client": "1",
        },
        body: image,
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.error || `Request failed (${response.status})`);
      }
      return response.json() as Promise<{ user: AuthUser }>;
    },
    deleteAvatar: () => request<void>("/api/auth/avatar", { method: "DELETE" }),
  },
  list: (search: string, folder: string, tag: string) => {
    const query = new URLSearchParams();
    if (search) query.set("q", search);
    if (folder) query.set("folder", folder);
    if (tag) query.set("tag", tag);
    return request<{ documents: DocumentItem[]; folders: string[]; tags: string[] }>(`/api/documents?${query}`);
  },
  update: (id: string, patch: Pick<DocumentItem, "folder" | "tags" | "notes">) =>
    request<DocumentItem>(`/api/documents/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  savePdfContent: async (id: string, bytes: Uint8Array) => {
    const response = await fetch(`/api/documents/${encodeURIComponent(id)}/content`, {
      method: "PUT",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/pdf",
        "X-Document-Saver-Client": "1",
      },
      body: new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], {
        type: "application/pdf",
      }),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      throw new Error(body?.error || `Request failed (${response.status})`);
    }
    return response.json() as Promise<DocumentItem>;
  },
  remove: (id: string) =>
    request<void>(`/api/documents/${encodeURIComponent(id)}`, { method: "DELETE" }),
  downloadUrl: (id: string) => `/api/documents/${encodeURIComponent(id)}/download`,
  previewUrl: (id: string, version?: string) =>
    `/api/documents/${encodeURIComponent(id)}/preview${version ? `?v=${encodeURIComponent(version)}` : ""}`,
};

export function uploadFile(file: File, folder: string, onProgress: (progress: number) => void) {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const query = new URLSearchParams({ name: file.name, folder });
    xhr.open("POST", `/api/documents?${query}`);
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.setRequestHeader("X-Document-Saver-Client", "1");
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100));
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else {
        try {
          reject(new Error(JSON.parse(xhr.responseText).error || "Upload failed"));
        } catch {
          reject(new Error("Upload failed"));
        }
      }
    };
    xhr.onerror = () => reject(new Error("Network error while uploading"));
    xhr.onabort = () => reject(new Error("Upload cancelled"));
    xhr.send(file);
  });
}
