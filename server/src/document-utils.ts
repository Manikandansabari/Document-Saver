import { lookup } from "mime-types";
import type { DocumentItem, PreviewType, StoredDocument } from "./models";

export const MAX_FILE_BYTES = 500 * 1024 * 1024;
export const MAX_TEXT_PREVIEW_BYTES = 5 * 1024 * 1024;
export const MAX_IMAGE_PREVIEW_BYTES = 25 * 1024 * 1024;

export class InputError extends Error {}

const safeImageTypes = new Set([".avif", ".bmp", ".gif", ".jpeg", ".jpg", ".png", ".webp"]);
const safeTextTypes = new Set([".csv", ".log", ".md", ".text", ".tsv", ".txt"]);

export function cleanFileName(value: string): string {
  const fileName = value.replace(/\\/g, "/").split("/").pop()?.trim() || "";
  if (!fileName || fileName.length > 255 || /[\u0000-\u001f\u007f]/.test(fileName)) {
    throw new InputError("Choose a valid file name (up to 255 characters).");
  }
  return fileName;
}

export function cleanFolder(value: unknown): string {
  if (typeof value !== "string") throw new InputError("Folder must be text.");
  const folder = value.trim().replace(/\\/g, "/");
  if (folder.length > 512 || /[\u0000-\u001f\u007f]/.test(folder)) {
    throw new InputError("Folder names must be at most 512 characters.");
  }
  return folder;
}

export function cleanTags(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 20) {
    throw new InputError("Add up to 20 text tags.");
  }
  const tags: string[] = [];
  for (const tag of value) {
    if (typeof tag !== "string") throw new InputError("Add up to 20 text tags.");
    if (tag.trim()) tags.push(tag.trim());
  }
  if (tags.some((tag) => tag.length > 100 || /[\u0000-\u001f\u007f]/.test(tag))) {
    throw new InputError("Each tag must be at most 100 characters.");
  }
  return [...new Set(tags)];
}

export function cleanNotes(value: unknown): string {
  if (typeof value !== "string" || value.length > 10_000) {
    throw new InputError("Notes must be text of at most 10,000 characters.");
  }
  return value;
}

export function previewTypeFor(name: string, size: number): PreviewType {
  const dot = name.lastIndexOf(".");
  const extension = dot >= 0 ? name.slice(dot).toLowerCase() : "";
  if (extension === ".pdf") return nullIfTooLarge(size, MAX_IMAGE_PREVIEW_BYTES, "pdf");
  if (safeImageTypes.has(extension)) return nullIfTooLarge(size, MAX_IMAGE_PREVIEW_BYTES, "image");
  if (safeTextTypes.has(extension)) return nullIfTooLarge(size, MAX_TEXT_PREVIEW_BYTES, "text");
  return null;
}

function nullIfTooLarge(size: number, limit: number, type: Exclude<PreviewType, null>): PreviewType {
  return size <= limit ? type : null;
}

export function contentTypeFor(name: string): string {
  return lookup(name) || "application/octet-stream";
}

export function toDocumentItem(entity: StoredDocument): DocumentItem {
  return {
    id: entity.id,
    name: entity.name,
    contentType: entity.contentType,
    size: Number(entity.size),
    folder: entity.folder || "",
    tags: entity.tags,
    notes: entity.notes || "",
    createdAt: entity.createdAt,
    updatedAt: entity.updatedAt,
    previewType: previewTypeFor(entity.name, Number(entity.size)),
  };
}
