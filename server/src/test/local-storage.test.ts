import assert from "node:assert/strict";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { StoredDocument } from "../models";
import { LocalDocumentStore } from "../storage";

test("persists local documents and serializes concurrent metadata writes", async () => {
  const directory = await mkdtemp(join(tmpdir(), "document-saver-"));
  try {
    const store = new LocalDocumentStore(directory);
    await store.prepare();
    const first = makeDocument("00000000-0000-4000-8000-000000000001", "first.txt");
    const second = makeDocument("00000000-0000-4000-8000-000000000002", "second.txt");
    await Promise.all([
      writeFile(store.filePath(first.id), "first"),
      writeFile(store.filePath(second.id), "second"),
    ]);

    await Promise.all([store.create(first), store.create(second)]);
    const reopenedStore = new LocalDocumentStore(directory);
    assert.deepEqual((await reopenedStore.list("test-owner")).map((item) => item.name).sort(), ["first.txt", "second.txt"]);

    const updated = await reopenedStore.update(first.id, "test-owner", {
      folder: "Work",
      tags: ["important"],
      notes: "Keep this",
      updatedAt: new Date().toISOString(),
    });
    assert.equal(updated?.folder, "Work");
    assert.deepEqual(updated?.tags, ["important"]);

    assert.equal(await reopenedStore.delete(first.id, "test-owner"), true);
    assert.equal(await reopenedStore.get(first.id, "test-owner"), null);
    await assert.rejects(stat(reopenedStore.filePath(first.id)), { code: "ENOENT" });
    assert.equal((await reopenedStore.list("test-owner")).length, 1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

function makeDocument(id: string, name: string): StoredDocument {
  const now = new Date().toISOString();
  return {
    id,
    ownerId: "test-owner",
    name,
    contentType: "text/plain",
    size: 5,
    folder: "",
    tags: [],
    notes: "",
    createdAt: now,
    updatedAt: now,
  };
}
