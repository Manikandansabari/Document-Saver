import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { AuthError, AuthStore } from "../auth";
import { Secret, TOTP } from "otpauth";

test("profile and password security operations validate credentials and revoke other sessions", async () => {
  const directory = await mkdtemp(join(tmpdir(), "document-saver-auth-"));
  try {
    const auth = new AuthStore(directory);
    const created = await auth.signUp("Library Owner", "owner@example.test", "InitialPass123");
    const account = await auth.signIn("owner@example.test", "InitialPass123");
    assert.ok(account.token && account.user);
    assert.equal(account.user.id, created.user.id);
    const otherSession = await auth.signIn("owner@example.test", "InitialPass123");

    await assert.rejects(
      auth.updateProfile(account.user.id, "incorrect", "Updated Owner", "owner@example.test"),
      (error: unknown) => error instanceof AuthError && error.status === 401,
    );
    const updated = await auth.updateProfile(account.user.id, "InitialPass123", "Updated Owner", "owner@example.test");
    assert.equal(updated.name, "Updated Owner");

    await assert.rejects(
      auth.updateAvatar(account.user.id, "image/svg+xml", Buffer.from("<svg/>")),
      (error: unknown) => error instanceof AuthError && error.status === 400,
    );
    const avatar = await auth.updateAvatar(
      account.user.id,
      "image/png",
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );
    assert.ok(avatar.avatarUpdatedAt);
    assert.equal((await auth.getAvatar(account.user.id))?.contentType, "image/png");
    await auth.deleteAvatar(account.user.id);
    assert.equal(await auth.getAvatar(account.user.id), null);

    await auth.signOutOtherSessions(account.user.id, account.token);
    assert.ok(await auth.getUser(account.token));
    assert.equal(await auth.getUser(otherSession.token), null);

    await auth.changePassword(account.user.id, "InitialPass123", "ReplacementPass456", account.token);
    assert.ok(await auth.getUser(account.token));
    await assert.rejects(auth.signIn("owner@example.test", "InitialPass123"), AuthError);
    const replacementSession = await auth.signIn("owner@example.test", "ReplacementPass456");
    assert.ok(replacementSession.user);
    assert.equal(replacementSession.user.name, "Updated Owner");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("deleting an account removes its account and sessions", async () => {
  const directory = await mkdtemp(join(tmpdir(), "document-saver-delete-"));
  try {
    const auth = new AuthStore(directory);
    const created = await auth.signUp("Private Owner", "private@example.test", "PrivatePass123");
    const account = await auth.signIn("private@example.test", "PrivatePass123");
    assert.ok(account.token);

    await assert.rejects(
      auth.deleteAccount(created.user.id, "incorrect"),
      (error: unknown) => error instanceof AuthError && error.status === 401,
    );
    await auth.deleteAccount(created.user.id, "PrivatePass123");

    assert.equal(await auth.getUser(account.token), null);
    await assert.rejects(
      auth.signIn("private@example.test", "PrivatePass123"),
      (error: unknown) => error instanceof AuthError && error.status === 401,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("two-step setup requires a valid authenticator code", async () => {
  const directory = await mkdtemp(join(tmpdir(), "document-saver-2fa-"));
  try {
    const auth = new AuthStore(directory);
    const account = await auth.signUp("Two Factor Owner", "twofactor@example.test", "TwoFactorPass123");
    const setup = await auth.beginTotpSetup(account.user.id, "TwoFactorPass123");
    const code = new TOTP({ secret: Secret.fromBase32(setup.secret), digits: 6, period: 30, algorithm: "SHA1" }).generate();

    await assert.rejects(
      auth.verifyTwoFactor("not-a-challenge", code),
      (error: unknown) => error instanceof AuthError && error.status === 401,
    );
    await auth.confirmTotpSetup(account.user.id, code);

    const challenge = await auth.signIn("twofactor@example.test", "TwoFactorPass123");
    assert.equal(challenge.requiresTwoFactor, true);
    assert.ok(challenge.challengeToken);
    await assert.rejects(
      auth.verifyTwoFactor(challenge.challengeToken, "000000"),
      (error: unknown) => error instanceof AuthError && error.status === 401,
    );
    const liveCode = new TOTP({ secret: Secret.fromBase32(setup.secret), digits: 6, period: 30, algorithm: "SHA1" }).generate();
    const verified = await auth.verifyTwoFactor(challenge.challengeToken!, liveCode);
    assert.ok(verified.token);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

