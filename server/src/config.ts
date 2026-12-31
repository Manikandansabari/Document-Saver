import { homedir } from "node:os";
import { join, resolve } from "node:path";

const defaultDataDirectory = process.env.LOCALAPPDATA
  ? join(process.env.LOCALAPPDATA, "Document Saver")
  : join(homedir(), ".document-saver");
const isProduction = process.env.NODE_ENV === "production";

export const config = {
  port: Number(process.env.PORT || 3000),
  isProduction,
  dataDirectory: resolve(process.env.DOCUMENT_SAVER_DATA_DIR || defaultDataDirectory),
};
