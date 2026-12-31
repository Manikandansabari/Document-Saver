import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { StoredDocument } from "./models";

const uuidPattern = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;

export class LocalDocumentStore {
  private readonly filesDirectory: string;
  private readonly metadataPath: string;
  private records: StoredDocument[] = [];
  private initialization?: Promise<void>;
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly dataDirectory: string) {
    this.filesDirectory = join(dataDirectory, "files");
    this.metadataPath = join(dataDirectory, "documents.json");
  }

  async prepare(): Promise<void> {
    if (!this.initialization) this.initialization = this.load();
    return this.initialization;
  }

  filePath(id: string): string {
    if (!uuidPattern.test(id)) throw new Error("Invalid local document identifier.");
    return join(this.filesDirectory, id);
  }

  async list(ownerId: string): Promise<StoredDocument[]> {
    return this.serialize(async () => {
      await this.prepare();
      return this.records.filter((item) => item.ownerId === ownerId).map(copyRecord);
    });
  }

  async get(id: string, ownerId: string): Promise<StoredDocument | null> {
    return this.serialize(async () => {
      await this.prepare();
      const record = this.records.find((item) => item.id === id && item.ownerId === ownerId);
      return record ? copyRecord(record) : null;
    });
  }

  async create(record: StoredDocument): Promise<StoredDocument> {
    return this.serialize(async () => {
      await this.prepare();
      if (this.records.some((item) => item.id === record.id)) {
        throw new Error("A document with this identifier already exists.");
      }
      const next = [...this.records, copyRecord(record)];
      await this.persist(next);
      this.records = next;
      return copyRecord(record);
    });
  }

  async update(id: string, ownerId: string, update: Pick<StoredDocument, "folder" | "tags" | "notes" | "updatedAt">): Promise<StoredDocument | null> {
    return this.serialize(async () => {
      await this.prepare();
      const index = this.records.findIndex((item) => item.id === id && item.ownerId === ownerId);
      if (index < 0) return null;
      const next = this.records.map(copyRecord);
      next[index] = { ...next[index], ...update, tags: [...update.tags] };
      await this.persist(next);
      this.records = next;
      return copyRecord(next[index]);
    });
  }

  async updateContentMeta(id: string, ownerId: string, size: number, updatedAt: string): Promise<StoredDocument | null> {
    return this.serialize(async () => {
      await this.prepare();
      const index = this.records.findIndex((item) => item.id === id && item.ownerId === ownerId);
      if (index < 0) return null;
      const next = this.records.map(copyRecord);
      next[index] = { ...next[index], size, updatedAt };
      await this.persist(next);
      this.records = next;
      return copyRecord(next[index]);
    });
  }

  async delete(id: string, ownerId: string): Promise<boolean> {
    return this.serialize(async () => {
      await this.prepare();
      const index = this.records.findIndex((item) => item.id === id && item.ownerId === ownerId);
      if (index < 0) return false;
      await rm(this.filePath(id), { force: true });
      const next = this.records.filter((item) => item.id !== id);
      await this.persist(next);
      this.records = next;
      return true;
    });
  }

  async deleteOwner(ownerId: string): Promise<void> {
    return this.serialize(async () => {
      await this.prepare();
      const owned = this.records.filter((item) => item.ownerId === ownerId);
      for (const record of owned) {
        await rm(this.filePath(record.id), { force: true });
      }
      const next = this.records.filter((item) => item.ownerId !== ownerId);
      await this.persist(next);
      this.records = next;
    });
  }

  private async load(): Promise<void> {
    await mkdir(this.filesDirectory, { recursive: true, mode: 0o700 });
    let contents: string;
    try {
      contents = await readFile(this.metadataPath, "utf8");
    } catch (error) {
      if (!isMissingFile(error)) throw error;
      await this.persist([]);
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(contents);
    } catch (error) {
      throw new Error(`Local document metadata is invalid: ${this.metadataPath}`, { cause: error });
    }
    if (!Array.isArray(parsed) || !parsed.every(isStoredDocument)) {
      throw new Error(`Local document metadata has an invalid shape: ${this.metadataPath}`);
    }
    this.records = parsed.map((record) => ({
      ...copyRecord(record as StoredDocument),
      ownerId: typeof (record as StoredDocument).ownerId === "string"
        ? (record as StoredDocument).ownerId
        : "__legacy__",
    }));
  }

  private async persist(records: StoredDocument[]): Promise<void> {
    const temporaryPath = `${this.metadataPath}.${randomUUID()}.tmp`;
    await writeFile(temporaryPath, JSON.stringify(records, null, 2), { encoding: "utf8", mode: 0o600 });
    try {
      await rename(temporaryPath, this.metadataPath);
    } catch (error) {
      try {
        await rm(temporaryPath, { force: true });
      } catch (cleanupError) {
        console.error("Could not remove a temporary metadata file.", cleanupError);
      }
      throw error;
    }
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation);
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }
}

function isStoredDocument(value: unknown): value is StoredDocument {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return typeof record.id === "string" && uuidPattern.test(record.id)
    && (typeof record.ownerId === "string" || record.ownerId === undefined)
    && typeof record.name === "string"
    && typeof record.contentType === "string"
    && typeof record.size === "number" && Number.isSafeInteger(record.size) && record.size >= 0
    && typeof record.folder === "string"
    && Array.isArray(record.tags) && record.tags.every((tag) => typeof tag === "string")
    && typeof record.notes === "string"
    && typeof record.createdAt === "string"
    && typeof record.updatedAt === "string";
}

function copyRecord(record: StoredDocument): StoredDocument {
  return { ...record, tags: [...record.tags] };
}

function isMissingFile(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}
