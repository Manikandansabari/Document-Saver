import assert from "node:assert/strict";
import test from "node:test";
import {
  cleanFileName,
  cleanFolder,
  cleanNotes,
  cleanTags,
  InputError,
  MAX_FILE_BYTES,
  previewTypeFor,
} from "../document-utils";

test("cleans browser-supplied filenames without keeping local paths", () => {
  assert.equal(cleanFileName("C:\\fakepath\\annual report.pdf"), "annual report.pdf");
  assert.throws(() => cleanFileName("  "), InputError);
});

test("validates and normalizes document organization metadata", () => {
  assert.equal(cleanFolder(" Work\\Reports "), "Work/Reports");
  assert.deepEqual(cleanTags([" finance ", "finance", ""]), ["finance"]);
  assert.equal(cleanNotes("private note"), "private note");
  assert.throws(() => cleanTags(["x".repeat(101)]), InputError);
  assert.throws(() => cleanNotes("x".repeat(10_001)), InputError);
});

test("limits previews to safe types and configured preview sizes", () => {
  assert.equal(previewTypeFor("scan.pdf", 1024), "pdf");
  assert.equal(previewTypeFor("picture.svg", 1024), null);
  assert.equal(previewTypeFor("notes.txt", 5 * 1024 * 1024 + 1), null);
  assert.equal(previewTypeFor("photo.png", 25 * 1024 * 1024 + 1), null);
  assert.equal(MAX_FILE_BYTES, 500 * 1024 * 1024);
});
