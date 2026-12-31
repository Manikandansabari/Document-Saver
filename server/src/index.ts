import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { rename, stat, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { Transform, type TransformCallback } from "node:stream";
import { pipeline } from "node:stream/promises";
import express, { type NextFunction, type Request, type Response } from "express";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import QRCode from "qrcode";
import { config } from "./config";
import { AuthError, AuthStore, type AuthUser } from "./auth";
import {
  cleanFileName,
  cleanFolder,
  cleanNotes,
  cleanTags,
  contentTypeFor,
  InputError,
  MAX_FILE_BYTES,
  previewTypeFor,
  toDocumentItem,
} from "./document-utils";
import type { StoredDocument } from "./models";
import { LocalDocumentStore } from "./storage";

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const app = express();
const store = new LocalDocumentStore(config.dataDirectory);
const authStore = new AuthStore(config.dataDirectory);
const asyncRoute = (handler: (req: Request, res: Response) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction) => {
    void handler(req, res).catch(next);
  };

app.disable("x-powered-by");
app.set("trust proxy", false);
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      frameAncestors: ["'self'"],
      frameSrc: ["'self'"],
      imgSrc: ["'self'", "data:", "blob:"],
      objectSrc: ["'none'"],
      scriptSrc: ["'self'"],
      workerSrc: ["'self'", "blob:"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      fontSrc: ["'self'"],
    },
  },
  referrerPolicy: { policy: "no-referrer" },
}));
app.use((_req, res, next) => {
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()");
  res.setHeader("X-Permitted-Cross-Domain-Policies", "none");
  next();
});
app.use(express.json({ limit: "32kb" }));
app.use("/api", (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many sign-in attempts. Please try again later." },
});

app.post("/api/auth/signup", authLimiter, asyncRoute(async (req, res) => {
  requireJsonRequest(req);
  const result = await authStore.signUp(
    queryString(req.body?.name),
    queryString(req.body?.email),
    queryString(req.body?.password),
  );
  res.status(201).json({ user: result.user });
}));

app.post("/api/auth/login", authLimiter, asyncRoute(async (req, res) => {
  requireJsonRequest(req);
  const result = await authStore.signIn(
    queryString(req.body?.email),
    queryString(req.body?.password),
  );
  if (result.requiresTwoFactor) {
    res.status(202).json({
      requiresTwoFactor: true,
      challengeToken: result.challengeToken,
    });
    return;
  }
  if (!result.token || !result.user) throw new HttpError(401, "Sign-in could not be completed.");
  setSessionCookie(res, result.token);
  res.json({ user: result.user });
}));

app.post("/api/auth/verify-2fa", authLimiter, asyncRoute(async (req, res) => {
  requireJsonRequest(req);
  const result = await authStore.verifyTwoFactor(
    queryString(req.body?.challengeToken),
    queryString(req.body?.code),
  );
  setSessionCookie(res, result.token);
  res.json({ user: result.user });
}));

app.post("/api/auth/2fa/setup", asyncRoute(async (req, res) => {
  requireJsonRequest(req);
  const user = await authenticatedUser(req);
  const setup = await authStore.beginTotpSetup(user.id, queryString(req.body?.password));
  const qrCodeDataUrl = await QRCode.toDataURL(setup.uri, { width: 220, margin: 1 });
  res.json({ secret: setup.secret, qrCodeDataUrl });
}));

app.post("/api/auth/2fa/confirm", asyncRoute(async (req, res) => {
  requireJsonRequest(req);
  const user = await authenticatedUser(req);
  await authStore.confirmTotpSetup(user.id, queryString(req.body?.code));
  res.json({ user: { ...user, totpEnabled: true } });
}));

app.post("/api/auth/2fa/disable", asyncRoute(async (req, res) => {
  requireJsonRequest(req);
  const user = await authenticatedUser(req);
  await authStore.disableTotp(
    user.id,
    queryString(req.body?.password),
    queryString(req.body?.code),
  );
  res.json({ user: { ...user, totpEnabled: false } });
}));

app.post("/api/auth/logout", asyncRoute(async (req, res) => {
  requireJsonRequest(req);
  await authStore.signOut(sessionToken(req));
  clearSessionCookie(res);
  res.status(204).end();
}));

app.get("/api/auth/me", asyncRoute(async (req, res) => {
  const user = await authStore.getUser(sessionToken(req));
  res.json({ user });
}));

app.patch("/api/auth/profile", asyncRoute(async (req, res) => {
  requireJsonRequest(req);
  const user = await authenticatedUser(req);
  const updated = await authStore.updateProfile(
    user.id,
    queryString(req.body?.currentPassword),
    queryString(req.body?.name),
    queryString(req.body?.email),
  );
  res.json({ user: updated });
}));

app.post("/api/auth/change-password", asyncRoute(async (req, res) => {
  requireJsonRequest(req);
  const user = await authenticatedUser(req);
  await authStore.changePassword(
    user.id,
    queryString(req.body?.currentPassword),
    queryString(req.body?.newPassword),
    sessionToken(req),
  );
  res.status(204).end();
}));

app.post("/api/auth/revoke-other-sessions", asyncRoute(async (req, res) => {
  requireJsonRequest(req);
  const user = await authenticatedUser(req);
  await authStore.signOutOtherSessions(user.id, sessionToken(req));
  res.status(204).end();
}));

app.put("/api/auth/avatar", express.raw({
  type: ["image/jpeg", "image/png", "image/webp"],
  limit: "2mb",
}), asyncRoute(async (req, res) => {
  requireJsonRequest(req);
  const user = await authenticatedUser(req);
  if (!Buffer.isBuffer(req.body)) throw new HttpError(400, "Upload a PNG, JPEG, or WebP image.");
  const updatedUser = await authStore.updateAvatar(
    user.id,
    queryString(req.headers["content-type"]),
    req.body,
  );
  res.json({ user: updatedUser });
}));

app.get("/api/auth/avatar", asyncRoute(async (req, res) => {
  const user = await authenticatedUser(req);
  const avatar = await authStore.getAvatar(user.id);
  if (!avatar) throw new HttpError(404, "No profile photo has been set.");
  res.setHeader("Content-Type", avatar.contentType);
  res.setHeader("Content-Length", String(avatar.image.length));
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox;");
  res.setHeader("Cache-Control", "private, no-store");
  res.send(avatar.image);
}));

app.delete("/api/auth/avatar", asyncRoute(async (req, res) => {
  requireJsonRequest(req);
  const user = await authenticatedUser(req);
  await authStore.deleteAvatar(user.id);
  res.status(204).end();
}));

app.delete("/api/auth/account", asyncRoute(async (req, res) => {
  requireJsonRequest(req);
  const user = await authenticatedUser(req);
  await authStore.deleteAccount(user.id, queryString(req.body?.password));
  await store.deleteOwner(user.id);
  clearSessionCookie(res);
  res.status(204).end();
}));

app.use("/api/documents", async (req, res, next) => {
  try {
    const user = await authStore.getUser(sessionToken(req));
    if (!user) {
      res.status(401).json({ error: "Please sign in to access your library." });
      return;
    }
    res.locals.authUser = user as AuthUser;
    if (req.method !== "GET" && req.method !== "HEAD") requireJsonRequest(req);
    next();
  } catch (error) {
    next(error);
  }
});

app.get("/api/documents", asyncRoute(async (req, res) => {
  const user = res.locals.authUser as AuthUser;
  const query = queryString(req.query.q).trim().toLocaleLowerCase().slice(0, 100);
  const folder = queryString(req.query.folder).trim().slice(0, 512);
  const tag = queryString(req.query.tag).trim().slice(0, 100).toLocaleLowerCase();
  const allDocuments = (await store.list(user.id)).map(toDocumentItem);
  const documents = allDocuments
    .filter((document) => (!folder || document.folder === folder)
      && (!tag || document.tags.some((item) => item.toLocaleLowerCase() === tag))
      && (!query || `${document.name} ${document.folder} ${document.tags.join(" ")} ${document.notes}`.toLocaleLowerCase().includes(query)))
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  const folders = [...new Set(allDocuments.map((document) => document.folder).filter(Boolean))]
    .sort((left, right) => left.localeCompare(right));
  const tags = [...new Set(allDocuments.flatMap((document) => document.tags))]
    .sort((left, right) => left.localeCompare(right));
  res.json({ documents, folders, tags });
}));

app.post("/api/documents", asyncRoute(async (req, res) => {
  const user = res.locals.authUser as AuthUser;
  const name = cleanFileName(queryString(req.query.name));
  const folder = cleanFolder(queryString(req.query.folder));
  const declaredSize = req.headers["content-length"];
  if (declaredSize !== undefined) {
    const size = Number(declaredSize);
    if (!Number.isSafeInteger(size) || size < 0 || size > MAX_FILE_BYTES) {
      throw new HttpError(413, "Each file must be 500 MB or smaller.");
    }
  }

  await store.prepare();
  const id = randomUUID();
  const filePath = store.filePath(id);
  let uploadedSize = 0;
  const sizeLimit = new Transform({
    transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback) {
      uploadedSize += chunk.length;
      if (uploadedSize > MAX_FILE_BYTES) {
        callback(new HttpError(413, "Each file must be 500 MB or smaller."));
        return;
      }
      callback(null, chunk);
    },
  });
  try {
    await pipeline(
      req,
      sizeLimit,
      createWriteStream(filePath, { flags: "wx", mode: 0o600 }),
    );
  } catch (error) {
    try {
      await rm(filePath, { force: true });
    } catch (cleanupError) {
      console.error("Could not remove a partial local upload.", cleanupError);
    }
    if (error instanceof HttpError) throw error;
    throw error;
  }

  const now = new Date().toISOString();
  const record: StoredDocument = {
    id,
    ownerId: user.id,
    name,
    contentType: contentTypeFor(name),
    size: uploadedSize,
    folder,
    tags: [],
    notes: "",
    createdAt: now,
    updatedAt: now,
  };
  try {
    await store.create(record);
  } catch (error) {
    try {
      await rm(filePath, { force: true });
    } catch (cleanupError) {
      console.error("Could not remove a file after its metadata could not be saved.", cleanupError);
    }
    throw error;
  }

  res.status(201).json(toDocumentItem(record));
}));

app.patch("/api/documents/:id", asyncRoute(async (req, res) => {
  const user = res.locals.authUser as AuthUser;
  const id = validId(req.params.id);
  const updated = await store.update(id, user.id, {
    folder: cleanFolder(req.body?.folder),
    tags: cleanTags(req.body?.tags),
    notes: cleanNotes(req.body?.notes),
    updatedAt: new Date().toISOString(),
  });
  if (!updated) throw new HttpError(404, "Document not found.");
  res.json(toDocumentItem(updated));
}));

app.delete("/api/documents/:id", asyncRoute(async (req, res) => {
  const user = res.locals.authUser as AuthUser;
  const id = validId(req.params.id);
  if (!await store.delete(id, user.id)) throw new HttpError(404, "Document not found.");
  res.status(204).end();
}));

app.get("/api/documents/:id/download", asyncRoute(async (req, res) => {
  const record = await findDocument(req.params.id, (res.locals.authUser as AuthUser).id);
  await streamDocument(record, res, false);
}));

app.get("/api/documents/:id/preview", asyncRoute(async (req, res) => {
  const record = await findDocument(req.params.id, (res.locals.authUser as AuthUser).id);
  if (!previewTypeFor(record.name, record.size)) {
    throw new HttpError(415, "Preview is not available for this file. Download it to view.");
  }
  await streamDocument(record, res, true);
}));

app.put("/api/documents/:id/content", asyncRoute(async (req, res) => {
  const user = res.locals.authUser as AuthUser;
  const record = await findDocument(req.params.id, user.id);
  if (previewTypeFor(record.name, record.size) !== "pdf") {
    throw new HttpError(415, "Only PDF files support in-app text editing.");
  }
  const declaredSize = req.headers["content-length"];
  if (declaredSize !== undefined) {
    const size = Number(declaredSize);
    if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_FILE_BYTES) {
      throw new HttpError(413, "PDF file must be between 1 byte and 500 MB.");
    }
  }

  const filePath = store.filePath(record.id);
  const tempPath = `${filePath}.${randomUUID()}.tmp`;
  let uploadedSize = 0;
  let headerSample = Buffer.alloc(0);
  const guard = new Transform({
    transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback) {
      uploadedSize += chunk.length;
      if (uploadedSize > MAX_FILE_BYTES) {
        callback(new HttpError(413, "Each file must be 500 MB or smaller."));
        return;
      }
      if (headerSample.length < 5) {
        headerSample = Buffer.concat([headerSample, chunk.subarray(0, 5 - headerSample.length)]);
      }
      callback(null, chunk);
    },
  });

  try {
    await pipeline(req, guard, createWriteStream(tempPath, { flags: "wx", mode: 0o600 }));
    if (uploadedSize < 5 || headerSample.toString("ascii", 0, 5) !== "%PDF-") {
      throw new HttpError(400, "The edited file is not a valid PDF.");
    }
    await rename(tempPath, filePath);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }

  const updated = await store.updateContentMeta(record.id, user.id, uploadedSize, new Date().toISOString());
  if (!updated) throw new HttpError(404, "Document not found.");
  res.json(toDocumentItem(updated));
}));

app.get("/health", (_req, res) => res.json({ status: "ok", storage: "local" }));

if (config.isProduction) {
  const webRoot = resolve(__dirname, "../../services/web/dist");
  app.use(express.static(webRoot, { index: false, maxAge: "1h" }));
  app.get("*", (_req, res) => {
    res.sendFile(resolve(webRoot, "index.html"), (error) => {
      if (error && !res.headersSent) res.status(503).send("The web app has not been built. Run npm run build.");
    });
  });
}

app.use((_req, _res, next) => next(new HttpError(404, "The requested resource was not found.")));
app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (res.headersSent) {
    console.error("Request failed after the response started.", error);
    return;
  }
  if (error instanceof AuthError) {
    res.status(error.status).json({ error: error.message });
    return;
  }
  if (error instanceof HttpError) {
    res.status(error.status).json({ error: error.message });
    return;
  }
  if (error instanceof InputError) {
    res.status(400).json({ error: error.message });
    return;
  }
  if (isBodyParserError(error)) {
    res.status(error.type === "entity.too.large" ? 413 : 400).json({
      error: error.type === "entity.too.large" ? "Request body is too large." : "Request body is invalid.",
    });
    return;
  }
  if (isMissingFile(error)) {
    res.status(404).json({ error: "Document file not found on this computer." });
    return;
  }
  console.error("Document Saver request failed.", error);
  res.status(500).json({ error: "The request could not be completed. Check the local app logs." });
});

async function start(): Promise<void> {
  await authStore.prepare();
  await store.prepare();
  await new Promise<void>((resolveListen, rejectListen) => {
    const server = app.listen(config.port, "127.0.0.1", () => resolveListen());
    server.once("error", rejectListen);
  });
  console.log(`Document Saver is available at http://localhost:${config.port}.`);
  console.log(`Local files are stored in: ${config.dataDirectory}`);
}

void start().catch((error: unknown) => {
  console.error("Document Saver could not start.", error);
  process.exitCode = 1;
});

async function findDocument(idValue: string, ownerId: string): Promise<StoredDocument> {
  const record = await store.get(validId(idValue), ownerId);
  if (!record) throw new HttpError(404, "Document not found.");
  return record;
}

function validId(value: string): string {
  if (!/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(value)) {
    throw new HttpError(404, "Document not found.");
  }
  return value;
}

async function streamDocument(record: StoredDocument, res: Response, inline: boolean): Promise<void> {
  const filePath = store.filePath(record.id);
  let fileSize: number;
  try {
    fileSize = (await stat(filePath)).size;
  } catch (error) {
    if (isMissingFile(error)) throw new HttpError(404, "Document file not found on this computer.");
    throw error;
  }

  const previewContentType = inline ? safePreviewContentType(record) : record.contentType;
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", previewContentType);
  res.setHeader("Content-Length", String(fileSize));
  if (inline) {
    res.setHeader("Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(record.name)}`);
    // Chromium/Edge blocks its built-in PDF viewer when `sandbox` is set on a PDF response.
    res.setHeader(
      "Content-Security-Policy",
      previewContentType === "application/pdf"
        ? "frame-ancestors 'self'; base-uri 'none'; form-action 'none';"
        : "sandbox; default-src 'none';",
    );
  } else {
    res.attachment(record.name);
    res.setHeader("Content-Type", record.contentType);
  }

  const file = createReadStream(filePath);
  file.on("error", (error) => {
    console.error("Could not read a local document.", error);
    if (!res.headersSent) res.status(500).json({ error: "Could not read the saved file." });
    else res.destroy(error);
  });
  file.pipe(res);
}

function safePreviewContentType(record: StoredDocument): string {
  const previewType = previewTypeFor(record.name, record.size);
  if (previewType === "pdf") return "application/pdf";
  if (previewType === "text") return "text/plain; charset=utf-8";
  if (previewType === "image") {
    const contentType = contentTypeFor(record.name);
    return contentType.startsWith("image/") && contentType !== "image/svg+xml"
      ? contentType
      : "application/octet-stream";
  }
  throw new HttpError(415, "Preview is not available for this file.");
}

function queryString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function sessionToken(req: Request): string | undefined {
  return readCookie(req, "document_saver_session");
}

async function authenticatedUser(req: Request): Promise<AuthUser> {
  const user = await authStore.getUser(sessionToken(req));
  if (!user) throw new HttpError(401, "Please sign in again.");
  return user;
}

function setSessionCookie(res: Response, token: string): void {
  res.setHeader("Set-Cookie", `document_saver_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${7 * 24 * 60 * 60}${config.isProduction ? "; Secure" : ""}`);
}

function clearSessionCookie(res: Response): void {
  res.setHeader("Set-Cookie", `document_saver_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${config.isProduction ? "; Secure" : ""}`);
}

function requireJsonRequest(req: Request): void {
  if (req.headers["x-document-saver-client"] !== "1") {
    throw new HttpError(403, "This request could not be verified.");
  }
  const origin = req.headers.origin;
  if (origin) {
    try {
      if (new URL(origin).host !== req.headers.host) throw new HttpError(403, "This request could not be verified.");
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(403, "This request could not be verified.");
    }
  }
}

function readCookie(req: Request, name: string): string | undefined {
  for (const part of (req.headers.cookie || "").split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0 || part.slice(0, separator).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(separator + 1).trim());
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function isMissingFile(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function isBodyParserError(error: unknown): error is { type: string } {
  return typeof error === "object" && error !== null && "type" in error
    && (error.type === "entity.parse.failed" || error.type === "entity.too.large");
}
