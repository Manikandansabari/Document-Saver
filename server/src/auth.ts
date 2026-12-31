import { createHash, randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { Secret, TOTP } from "otpauth";

const scrypt = promisify(scryptCallback);

interface StoredAccount {
  id: string;
  name: string;
  email: string;
  passwordHash: string;
  createdAt: string;
  avatarFileId?: string;
  avatarContentType?: "image/jpeg" | "image/png" | "image/webp";
  avatarUpdatedAt?: string;
  totpEnabled?: boolean;
  totpSecret?: string;
}

interface StoredSession {
  tokenHash: string;
  accountId: string;
  createdAt: string;
  expiresAt: string;
}

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  avatarUpdatedAt?: string;
  totpEnabled: boolean;
}

const MAX_AVATAR_BYTES = 2 * 1024 * 1024;

export class AuthStore {
  private accounts: StoredAccount[] = [];
  private sessions: StoredSession[] = [];
  private initialization?: Promise<void>;
  private readonly failedSignIns = new Map<string, { count: number; retryAt: number }>();
  private readonly loginChallenges = new Map<string, { accountId: string; expiresAt: number }>();
  private readonly totpSetup = new Map<string, { secret: string; expiresAt: number }>();
  private readonly accountsPath: string;
  private readonly sessionsPath: string;
  private readonly avatarsDirectory: string;

  constructor(private readonly dataDirectory: string) {
    this.accountsPath = join(dataDirectory, "accounts.json");
    this.sessionsPath = join(dataDirectory, "sessions.json");
    this.avatarsDirectory = join(dataDirectory, "avatars");
  }

  async prepare(): Promise<void> {
    if (!this.initialization) {
      this.initialization = Promise.all([this.loadAccounts(), this.loadSessions()])
        .then(() => undefined);
    }
    return this.initialization;
  }

  async signUp(name: string, email: string, password: string): Promise<{ user: AuthUser }> {
    await this.prepare();
    const cleanName = name.trim().slice(0, 80);
    const cleanEmail = email.trim().toLowerCase().slice(0, 254);
    if (cleanName.length < 2) throw new AuthError(400, "Enter your full name.");
    if (!isEmail(cleanEmail)) throw new AuthError(400, "Enter a valid email address.");
    validatePassword(password);
    if (this.accounts.some((account) => account.email === cleanEmail)) {
      throw new AuthError(409, "An account with this email already exists.");
    }

    const account: StoredAccount = {
      id: randomBytes(16).toString("hex"),
      name: cleanName,
      email: cleanEmail,
      passwordHash: await hashPassword(password),
      createdAt: new Date().toISOString(),
    };
    this.accounts = [...this.accounts, account];
    await this.persist(this.accountsPath, this.accounts);
    return { user: toPublicUser(account) };
  }

  async signIn(email: string, password: string): Promise<{ user?: AuthUser; token?: string; requiresTwoFactor?: boolean; challengeToken?: string }> {
    await this.prepare();
    const cleanEmail = email.trim().toLowerCase();
    const attempt = this.failedSignIns.get(cleanEmail);
    if (attempt && attempt.retryAt > Date.now()) {
      throw new AuthError(429, "Too many failed sign-in attempts. Try again later.");
    }
    if (attempt && attempt.retryAt <= Date.now()) {
      this.failedSignIns.delete(cleanEmail);
    }
    const account = this.accounts.find((item) => item.email === cleanEmail);
    if (!account || !(await verifyPassword(password, account.passwordHash))) {
      const current = this.failedSignIns.get(cleanEmail);
      const count = (current?.count || 0) + 1;
      this.failedSignIns.set(cleanEmail, {
        count,
        retryAt: count >= 5 ? Date.now() + 15 * 60 * 1000 : 0,
      });
      throw new AuthError(401, "Email or password is incorrect.");
    }
    this.failedSignIns.delete(cleanEmail);
    if (account.totpEnabled && account.totpSecret) {
      const challengeToken = randomBytes(32).toString("base64url");
      this.loginChallenges.set(challengeToken, {
        accountId: account.id,
        expiresAt: Date.now() + 5 * 60 * 1000,
      });
      return { requiresTwoFactor: true, challengeToken };
    }
    return this.createSession(account);
  }

  async verifyTwoFactor(challengeToken: string, code: string): Promise<{ user: AuthUser; token: string }> {
    await this.prepare();
    const challenge = this.loginChallenges.get(challengeToken);
    if (!challenge || challenge.expiresAt <= Date.now()) {
      if (challengeToken) this.loginChallenges.delete(challengeToken);
      throw new AuthError(401, "The verification code has expired. Sign in again.");
    }
    const account = this.accounts.find((item) => item.id === challenge.accountId);
    if (!account?.totpEnabled || !account.totpSecret) {
      this.loginChallenges.delete(challengeToken);
      throw new AuthError(401, "Two-step verification is not enabled.");
    }
    if (!verifyTotp(account.totpSecret, code)) {
      throw new AuthError(401, "The verification code is incorrect.");
    }
    this.loginChallenges.delete(challengeToken);
    return this.createSession(account);
  }

  async beginTotpSetup(accountId: string, password: string): Promise<{ secret: string; uri: string }> {
    await this.prepare();
    const account = this.accounts.find((item) => item.id === accountId);
    if (!account) throw new AuthError(401, "Please sign in again.");
    if (!(await verifyPassword(password, account.passwordHash))) {
      throw new AuthError(401, "Password is incorrect.");
    }
    const secret = new Secret({ size: 20 });
    const totp = new TOTP({
      issuer: "Document Saver",
      label: account.email,
      secret,
      digits: 6,
      period: 30,
      algorithm: "SHA1",
    });
    this.totpSetup.set(accountId, { secret: secret.base32, expiresAt: Date.now() + 10 * 60 * 1000 });
    return { secret: secret.base32, uri: totp.toString() };
  }

  async confirmTotpSetup(accountId: string, code: string): Promise<void> {
    await this.prepare();
    const setup = this.totpSetup.get(accountId);
    if (!setup || setup.expiresAt <= Date.now()) {
      this.totpSetup.delete(accountId);
      throw new AuthError(401, "The setup session expired. Start setup again.");
    }
    if (!verifyTotp(setup.secret, code)) {
      throw new AuthError(401, "The verification code is incorrect.");
    }
    const nextAccounts = this.accounts.map((item) =>
      item.id === accountId ? { ...item, totpEnabled: true, totpSecret: setup.secret } : item);
    await this.persist(this.accountsPath, nextAccounts);
    this.accounts = nextAccounts;
    this.totpSetup.delete(accountId);
  }

  async disableTotp(accountId: string, password: string, code: string): Promise<void> {
    await this.prepare();
    const account = this.accounts.find((item) => item.id === accountId);
    if (!account) throw new AuthError(401, "Please sign in again.");
    if (!(await verifyPassword(password, account.passwordHash))) {
      throw new AuthError(401, "Password is incorrect.");
    }
    if (!account.totpSecret || !verifyTotp(account.totpSecret, code)) {
      throw new AuthError(401, "The verification code is incorrect.");
    }
    const { totpEnabled: _enabled, totpSecret: _secret, ...withoutTotp } = account;
    const nextAccounts = this.accounts.map((item) => item.id === accountId ? withoutTotp : item);
    await this.persist(this.accountsPath, nextAccounts);
    this.accounts = nextAccounts;
  }

  async updateProfile(accountId: string, currentPassword: string, name: string, email: string): Promise<AuthUser> {
    await this.prepare();
    const cleanName = name.trim().slice(0, 80);
    const cleanEmail = email.trim().toLowerCase().slice(0, 254);
    if (cleanName.length < 2) throw new AuthError(400, "Name must be at least 2 characters.");
    if (!isEmail(cleanEmail)) throw new AuthError(400, "Enter a valid email address.");
    const account = this.accounts.find((item) => item.id === accountId);
    if (!account) throw new AuthError(401, "Please sign in again.");
    if (!(await verifyPassword(currentPassword, account.passwordHash))) {
      throw new AuthError(401, "Current password is incorrect.");
    }
    if (this.accounts.some((item) => item.id !== accountId && item.email === cleanEmail)) {
      throw new AuthError(409, "An account with this email already exists.");
    }
    const updated = { ...account, name: cleanName, email: cleanEmail };
    const nextAccounts = this.accounts.map((item) => item.id === accountId ? updated : item);
    await this.persist(this.accountsPath, nextAccounts);
    this.accounts = nextAccounts;
    return toPublicUser(updated);
  }

  async changePassword(accountId: string, currentPassword: string, newPassword: string, token: string | undefined): Promise<void> {
    await this.prepare();
    validatePassword(newPassword);
    const account = this.accounts.find((item) => item.id === accountId);
    if (!account || !(await verifyPassword(currentPassword, account.passwordHash))) {
      throw new AuthError(401, "Current password is incorrect.");
    }
    const currentTokenHash = token ? hashToken(token) : "";
    const updated = { ...account, passwordHash: await hashPassword(newPassword) };
    const nextSessions = this.sessions.filter((session) =>
      session.accountId !== accountId || session.tokenHash === currentTokenHash);
    await this.persist(this.accountsPath, this.accounts.map((item) => item.id === accountId ? updated : item));
    await this.persist(this.sessionsPath, nextSessions);
    this.accounts = this.accounts.map((item) => item.id === accountId ? updated : item);
    this.sessions = nextSessions;
  }

  async signOutOtherSessions(accountId: string, token: string | undefined): Promise<void> {
    await this.prepare();
    const currentTokenHash = token ? hashToken(token) : "";
    const nextSessions = this.sessions.filter((session) =>
      session.accountId !== accountId || session.tokenHash === currentTokenHash);
    await this.persist(this.sessionsPath, nextSessions);
    this.sessions = nextSessions;
  }

  async deleteAccount(accountId: string, password: string): Promise<void> {
    await this.prepare();
    const account = this.accounts.find((item) => item.id === accountId);
    if (!account) throw new AuthError(401, "Please sign in again.");
    if (!(await verifyPassword(password, account.passwordHash))) {
      throw new AuthError(401, "Password is incorrect.");
    }
    if (account.avatarFileId) {
      await rm(join(this.avatarsDirectory, account.avatarFileId), { force: true });
    }
    const nextAccounts = this.accounts.filter((item) => item.id !== accountId);
    const nextSessions = this.sessions.filter((item) => item.accountId !== accountId);
    await this.persist(this.accountsPath, nextAccounts);
    await this.persist(this.sessionsPath, nextSessions);
    this.accounts = nextAccounts;
    this.sessions = nextSessions;
  }

  async updateAvatar(accountId: string, contentType: string, image: Buffer): Promise<AuthUser> {
    await this.prepare();
    const account = this.accounts.find((item) => item.id === accountId);
    if (!account) throw new AuthError(401, "Please sign in again.");
    if (image.length === 0 || image.length > MAX_AVATAR_BYTES || !isValidAvatar(image, contentType)) {
      throw new AuthError(400, "Choose a PNG, JPEG, or WebP image up to 2 MB.");
    }

    await mkdir(this.avatarsDirectory, { recursive: true, mode: 0o700 });
    const avatarFileId = randomUUID();
    const avatarPath = join(this.avatarsDirectory, avatarFileId);
    const temporaryPath = `${avatarPath}.tmp`;
    await writeFile(temporaryPath, image, { mode: 0o600, flag: "wx" });
    try {
      await rename(temporaryPath, avatarPath);
    } catch (error) {
      await rm(temporaryPath, { force: true });
      throw error;
    }
    const updated: StoredAccount = {
      ...account,
      avatarFileId,
      avatarContentType: contentType as StoredAccount["avatarContentType"],
      avatarUpdatedAt: new Date().toISOString(),
    };
    const nextAccounts = this.accounts.map((item) => item.id === accountId ? updated : item);
    try {
      await this.persist(this.accountsPath, nextAccounts);
    } catch (error) {
      await rm(avatarPath, { force: true });
      throw error;
    }
    this.accounts = nextAccounts;
    if (account.avatarFileId) {
      try {
        await rm(join(this.avatarsDirectory, account.avatarFileId), { force: true });
      } catch (error) {
        console.error("Could not remove a replaced profile photo.", error);
      }
    }
    return toPublicUser(updated);
  }

  async getAvatar(accountId: string): Promise<{ image: Buffer; contentType: string } | null> {
    await this.prepare();
    const account = this.accounts.find((item) => item.id === accountId);
    if (!account?.avatarFileId || !account.avatarContentType) return null;
    try {
      return {
        image: await readFile(join(this.avatarsDirectory, account.avatarFileId)),
        contentType: account.avatarContentType,
      };
    } catch (error) {
      if (isMissingFile(error)) return null;
      throw error;
    }
  }

  async deleteAvatar(accountId: string): Promise<void> {
    await this.prepare();
    const account = this.accounts.find((item) => item.id === accountId);
    if (!account) throw new AuthError(401, "Please sign in again.");
    if (!account.avatarFileId) return;
    const { avatarFileId: _avatarFileId, avatarContentType: _contentType, avatarUpdatedAt: _updatedAt, ...withoutAvatar } = account;
    const nextAccounts = this.accounts.map((item) => item.id === accountId ? withoutAvatar : item);
    await this.persist(this.accountsPath, nextAccounts);
    this.accounts = nextAccounts;
    try {
      await rm(join(this.avatarsDirectory, account.avatarFileId), { force: true });
    } catch (error) {
      console.error("Could not remove a profile photo.", error);
    }
  }

  async getUser(token: string | undefined): Promise<AuthUser | null> {
    await this.prepare();
    if (!token) return null;
    const session = this.sessions.find((item) =>
      timingSafeEqualHex(item.tokenHash, hashToken(token))
      && new Date(item.expiresAt).getTime() > Date.now());
    if (!session) return null;
    const account = this.accounts.find((item) => item.id === session.accountId);
    return account ? toPublicUser(account) : null;
  }

  async signOut(token: string | undefined): Promise<void> {
    await this.prepare();
    if (!token) return;
    const tokenHash = hashToken(token);
    this.sessions = this.sessions.filter((item) => item.tokenHash !== tokenHash);
    await this.persist(this.sessionsPath, this.sessions);
  }

  private async createSession(account: StoredAccount): Promise<{ user: AuthUser; token: string }> {
    const token = randomBytes(32).toString("base64url");
    const now = new Date();
    this.sessions = this.sessions.filter((item) => new Date(item.expiresAt).getTime() > now.getTime());
    this.sessions.push({
      tokenHash: hashToken(token),
      accountId: account.id,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    });
    await this.persist(this.sessionsPath, this.sessions);
    return { user: toPublicUser(account), token };
  }

  private async loadAccounts(): Promise<void> {
    await mkdir(this.dataDirectory, { recursive: true, mode: 0o700 });
    try {
      const parsed = JSON.parse(await readFile(this.accountsPath, "utf8")) as unknown;
      if (Array.isArray(parsed) && parsed.every(isStoredAccount)) this.accounts = parsed;
      else throw new Error("Invalid accounts metadata.");
    } catch (error) {
      if (isMissingFile(error)) {
        await this.persist(this.accountsPath, []);
      } else throw error;
    }
  }

  private async loadSessions(): Promise<void> {
    try {
      const parsed = JSON.parse(await readFile(this.sessionsPath, "utf8")) as unknown;
      if (Array.isArray(parsed) && parsed.every(isStoredSession)) this.sessions = parsed;
      else throw new Error("Invalid session metadata.");
    } catch (error) {
      if (isMissingFile(error)) await this.persist(this.sessionsPath, []);
      else throw error;
    }
  }

  private async persist(path: string, value: unknown): Promise<void> {
    const temporaryPath = `${path}.${randomBytes(8).toString("hex")}.tmp`;
    await writeFile(temporaryPath, JSON.stringify(value, null, 2), { encoding: "utf8", mode: 0o600 });
    try {
      await rename(temporaryPath, path);
    } catch (error) {
      await rm(temporaryPath, { force: true });
      throw error;
    }
  }
}

export class AuthError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const derived = await scrypt(password, salt, 64) as Buffer;
  return `scrypt$${salt.toString("base64url")}$${derived.toString("base64url")}`;
}

async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  const parts = encoded.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const salt = Buffer.from(parts[1], "base64url");
  const expected = Buffer.from(parts[2], "base64url");
  const actual = await scrypt(password, salt, 64) as Buffer;
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function timingSafeEqualHex(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left, "hex");
  const rightBuffer = Buffer.from(right, "hex");
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

function isEmail(value: string): boolean {
  return value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function validatePassword(password: string): void {
  if (password.length < 10) throw new AuthError(400, "Password must be at least 10 characters.");
  if (!/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/\d/.test(password)) {
    throw new AuthError(400, "Password must include an uppercase letter, a lowercase letter, and a number.");
  }
}

function verifyTotp(secret: string, code: string): boolean {
  if (!/^\d{6}$/.test(code)) return false;
  const totp = new TOTP({ secret: Secret.fromBase32(secret), digits: 6, period: 30, algorithm: "SHA1" });
  const delta = totp.validate({ token: code, window: 1 });
  return delta !== null;
}

function toPublicUser(account: StoredAccount): AuthUser {
  return {
    id: account.id,
    name: account.name,
    email: account.email,
    totpEnabled: account.totpEnabled === true,
    ...(account.avatarUpdatedAt ? { avatarUpdatedAt: account.avatarUpdatedAt } : {}),
  };
}

function isStoredAccount(value: unknown): value is StoredAccount {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return typeof item.id === "string" && typeof item.name === "string" && typeof item.email === "string"
    && typeof item.passwordHash === "string"
    && typeof item.createdAt === "string"
    && (item.avatarFileId === undefined || (typeof item.avatarFileId === "string" && /^[\da-f-]{36}$/i.test(item.avatarFileId)))
    && (item.avatarContentType === undefined || ["image/jpeg", "image/png", "image/webp"].includes(String(item.avatarContentType)))
    && (item.avatarUpdatedAt === undefined || typeof item.avatarUpdatedAt === "string")
    && (item.totpEnabled === undefined || typeof item.totpEnabled === "boolean")
    && (item.totpSecret === undefined || typeof item.totpSecret === "string");
}

function isValidAvatar(image: Buffer, contentType: string): boolean {
  if (contentType === "image/png") {
    return image.length >= 8 && image.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  }
  if (contentType === "image/jpeg") {
    return image.length >= 3 && image[0] === 0xff && image[1] === 0xd8 && image[2] === 0xff;
  }
  if (contentType === "image/webp") {
    return image.length >= 12 && image.toString("ascii", 0, 4) === "RIFF"
      && image.toString("ascii", 8, 12) === "WEBP";
  }
  return false;
}

function isStoredSession(value: unknown): value is StoredSession {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return typeof item.tokenHash === "string" && typeof item.accountId === "string"
    && typeof item.createdAt === "string" && typeof item.expiresAt === "string";
}

function isMissingFile(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}
