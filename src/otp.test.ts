import assert from 'node:assert/strict';
import test from 'node:test';
import { createApp } from '../server.js';
import {
  MAX_OTP_ATTEMPTS,
  PasswordResetOtpService,
  type SendEmailPayload,
} from './otp.js';
import { InMemoryStore, type User, store as globalStore } from './store.js';
import { hashPassword, verifyPassword } from './utils.js';

function createTestStore(): InMemoryStore {
  const s = new InMemoryStore();
  s.sessions.clear();
  s.passwordResetOtps.clear();
  return s;
}

function makeFakeSender() {
  const sent: SendEmailPayload[] = [];
  const fn = async (payload: SendEmailPayload) => {
    sent.push(payload);
    return { ok: true };
  };
  return { sent, fn };
}

function extractOtpFromEmail(payload: SendEmailPayload): string {
  const m = payload.text.match(/\b(\d{6})\b/);
  assert.ok(m, 'Email text should contain a 6-digit OTP');
  return m[1];
}

test('verifyPassword supports both new bcrypt hashes and legacy scrypt hashes', () => {
  const bcryptHash = hashPassword('Teacher@2026');
  assert.ok(bcryptHash.startsWith('$2'), 'hashPassword should produce bcrypt hash');
  assert.equal(verifyPassword('Teacher@2026', bcryptHash), true);
  assert.equal(verifyPassword('WrongPassword1', bcryptHash), false);

  // Legacy scrypt format from seed data (`salt:hex`)
  const firstUser = Array.from(globalStore.users.values())[0] as User;
  assert.ok(firstUser, 'Seeded store should contain users');
  assert.equal(verifyPassword('Principal@2026', firstUser.passwordHash), true);
  assert.equal(verifyPassword('NotThePassword9', firstUser.passwordHash), false);
});

test('OTP request validates email, requires Resend config, and hides unregistered emails', async () => {
  const s = createTestStore();
  const { sent, fn } = makeFakeSender();
  let now = 1_700_000_000_000;
  let configured = true;

  const svc = new PasswordResetOtpService(s, {
    sendEmail: fn,
    nowFn: () => now,
    getConfig: () => ({
      otpExpiryMinutes: 5,
      resendCooldownSeconds: 60,
      hmacSecret: 'test-hmac-secret',
      resendApiKey: configured ? 're_test_123' : '',
      mailFrom: configured ? 'AcadAura <noreply@school.example>' : '',
      schoolName: 'AcadAura High',
    }),
  });

  // Invalid email
  const badEmail = await svc.requestOtp({ email: 'not-an-email', ip: '1.1.1.1' });
  assert.equal(badEmail.status, 400);
  assert.equal(badEmail.body.success, false);

  // Missing Resend env config
  configured = false;
  const unconfigured = await svc.requestOtp({ email: 'principal@acadaura.school', ip: '1.1.1.1' });
  assert.equal(unconfigured.status, 503);
  configured = true;

  // Unregistered email still returns generic 200 without sending email (anti-enumeration)
  const unknown = await svc.requestOtp({ email: 'nobody@acadaura.school', ip: '1.1.1.1' });
  assert.equal(unknown.status, 200);
  assert.equal(unknown.body.success, true);
  assert.equal(sent.length, 0);

  // Valid registered email dispatches OTP email and stores ONLY hashed OTP
  const ok = await svc.requestOtp({ email: 'Ananya.Sharma@acadaura.school', ip: '1.1.1.2' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.success, true);
  assert.equal(sent.length, 1);

  const otp = extractOtpFromEmail(sent[0]);
  const storedRecords = Array.from(s.passwordResetOtps.values());
  assert.equal(storedRecords.length, 1);
  assert.notEqual(storedRecords[0].otpHash, otp);
  assert.equal((ok.body as Record<string, unknown>).otp, undefined);
});

test('OTP enforces 60s resend cooldown, invalidates old OTP on resend, and enforces 5-min expiry', async () => {
  const s = createTestStore();
  const { sent, fn } = makeFakeSender();
  let now = 1_700_000_000_000;

  const svc = new PasswordResetOtpService(s, {
    sendEmail: fn,
    nowFn: () => now,
    getConfig: () => ({
      otpExpiryMinutes: 5,
      resendCooldownSeconds: 60,
      hmacSecret: 'test-hmac-secret',
      resendApiKey: 're_test_123',
      mailFrom: 'AcadAura <noreply@school.example>',
      schoolName: 'AcadAura High',
    }),
  });

  await svc.requestOtp({ email: 'ananya.sharma@acadaura.school', ip: '10.0.0.1' });
  const otp1 = extractOtpFromEmail(sent[0]);

  // Resend within 60s blocked
  now += 25_000;
  const tooSoon = await svc.resendOtp({ email: 'ananya.sharma@acadaura.school', ip: '10.0.0.1' });
  assert.equal(tooSoon.status, 429);

  // Advance past 60s -> resend allowed & old OTP invalidated
  now += 40_000;
  const resendOk = await svc.resendOtp({ email: 'ananya.sharma@acadaura.school', ip: '10.0.0.1' });
  assert.equal(resendOk.status, 200);
  const otp2 = extractOtpFromEmail(sent[1]);

  // Old OTP must fail verification even if otp1 == otp2? Extremely unlikely 1 in 900k; check specifically if distinct
  if (otp1 !== otp2) {
    const verifyOld = svc.verifyOtp({ email: 'ananya.sharma@acadaura.school', otp: otp1, ip: '10.0.0.1' });
    assert.equal(verifyOld.status, 400);
  }

  // Advance past 5 minutes -> otp2 expired
  now += 5 * 60 * 1000 + 1000;
  const expired = svc.verifyOtp({ email: 'ananya.sharma@acadaura.school', otp: otp2, ip: '10.0.0.1' });
  assert.equal(expired.status, 400);
  assert.match(expired.body.error || '', /expired/i);
});

test('OTP locks after 5 incorrect attempts', async () => {
  const s = createTestStore();
  const { sent, fn } = makeFakeSender();
  const now = 1_700_000_000_000;

  const svc = new PasswordResetOtpService(s, {
    sendEmail: fn,
    nowFn: () => now,
    getConfig: () => ({
      otpExpiryMinutes: 5,
      resendCooldownSeconds: 60,
      hmacSecret: 'test-hmac-secret',
      resendApiKey: 're_test_123',
      mailFrom: 'AcadAura <noreply@school.example>',
      schoolName: 'AcadAura High',
    }),
  });

  await svc.requestOtp({ email: 'rohit.verma@acadaura.school', ip: '10.0.0.2' });
  const realOtp = extractOtpFromEmail(sent[0]);
  const wrongOtp = realOtp === '000000' ? '111111' : '000000';

  for (let i = 1; i < MAX_OTP_ATTEMPTS; i++) {
    const res = svc.verifyOtp({ email: 'rohit.verma@acadaura.school', otp: wrongOtp, ip: '10.0.0.2' });
    assert.equal(res.status, 400);
  }

  const fifth = svc.verifyOtp({ email: 'rohit.verma@acadaura.school', otp: wrongOtp, ip: '10.0.0.2' });
  assert.equal(fifth.status, 429);

  // Real OTP can no longer be used after lockout
  const afterLock = svc.verifyOtp({ email: 'rohit.verma@acadaura.school', otp: realOtp, ip: '10.0.0.2' });
  assert.equal(afterLock.status, 400);
});

test('Full reset flow enforces password rules, updates hash cleanly, revokes sessions, and enforces single-use', async () => {
  const s = createTestStore();
  const { sent, fn } = makeFakeSender();
  const now = 1_700_000_000_000;

  const user = Array.from(s.users.values()).find((u) => u.email === 'ananya.sharma@acadaura.school')!;
  s.sessions.set('sha256_existing_session', {
    sessionId: 'sha256_existing_session',
    userId: user.id,
    role: user.role,
    createdAt: now,
    lastActivityAt: now,
    expiresAt: now + 3_600_000,
    reauthExpiresAt: 0,
    ipAddress: '127.0.0.1',
    userAgent: 'TestBrowser',
    deviceType: 'Desktop',
    browser: 'Chrome',
  });

  const svc = new PasswordResetOtpService(s, {
    sendEmail: fn,
    nowFn: () => now,
    getConfig: () => ({
      otpExpiryMinutes: 5,
      resendCooldownSeconds: 60,
      hmacSecret: 'test-hmac-secret',
      resendApiKey: 're_test_123',
      mailFrom: 'AcadAura <noreply@school.example>',
      schoolName: 'AcadAura High',
    }),
  });

  await svc.requestOtp({ email: 'ananya.sharma@acadaura.school', ip: '10.0.0.3' });
  const otp = extractOtpFromEmail(sent[0]);

  const verified = svc.verifyOtp({ email: 'ananya.sharma@acadaura.school', otp, ip: '10.0.0.3' });
  assert.equal(verified.status, 200);
  assert.ok(verified.body.resetToken);

  // Re-verifying the same OTP fails
  const replayOtp = svc.verifyOtp({ email: 'ananya.sharma@acadaura.school', otp, ip: '10.0.0.3' });
  assert.equal(replayOtp.status, 400);

  // Weak password rejected
  const weak = svc.resetPassword({
    email: 'ananya.sharma@acadaura.school',
    resetToken: verified.body.resetToken,
    newPassword: 'short',
    confirmPassword: 'short',
    ip: '10.0.0.3',
  });
  assert.equal(weak.status, 400);

  // Mismatch rejected
  const mismatch = svc.resetPassword({
    email: 'ananya.sharma@acadaura.school',
    resetToken: verified.body.resetToken,
    newPassword: 'NewStrongPassword1',
    confirmPassword: 'NewStrongPassword2',
    ip: '10.0.0.3',
  });
  assert.equal(mismatch.status, 400);

  // Valid reset updates hash to bcrypt, revokes existing sessions, consumes token
  const okReset = svc.resetPassword({
    email: 'ananya.sharma@acadaura.school',
    resetToken: verified.body.resetToken,
    newPassword: 'NewStrongPassword1',
    confirmPassword: 'NewStrongPassword1',
    ip: '10.0.0.3',
  });
  assert.equal(okReset.status, 200);
  assert.equal(verifyPassword('NewStrongPassword1', user.passwordHash), true);
  assert.equal(verifyPassword('Teacher@123', user.passwordHash), false);
  assert.equal(s.sessions.has('sha256_existing_session'), false);

  // Replay reset token rejected
  const replayToken = svc.resetPassword({
    email: 'ananya.sharma@acadaura.school',
    resetToken: verified.body.resetToken,
    newPassword: 'AnotherPassword1',
    confirmPassword: 'AnotherPassword1',
    ip: '10.0.0.3',
  });
  assert.equal(replayToken.status, 400);
});

test('HTTP Express integration completes Forgot Password end-to-end and logs in with new password', async () => {
  const { sent, fn } = makeFakeSender();
  const customOtp = new PasswordResetOtpService(globalStore, {
    sendEmail: fn,
    getConfig: () => ({
      otpExpiryMinutes: 5,
      resendCooldownSeconds: 60,
      hmacSecret: 'integration-secret',
      resendApiKey: 're_test_123',
      mailFrom: 'AcadAura <noreply@school.example>',
      schoolName: 'AcadAura Demo School',
    }),
  });

  const app = createApp({ otpService: customOtp });
  const server = app.listen(0, '127.0.0.1');

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('listening', () => resolve());
      server.once('error', reject);
    });
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const base = `http://127.0.0.1:${addr.port}`;
    const reqRes = await fetch(`${base}/api/auth/forgot-password/request-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'rohit.verma@acadaura.school' }),
    });
    assert.equal(reqRes.status, 200);
    assert.equal(sent.length, 1);

    const otp = extractOtpFromEmail(sent[0]);
    const verRes = await fetch(`${base}/api/auth/forgot-password/verify-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'rohit.verma@acadaura.school', otp }),
    });
    const verJson = (await verRes.json()) as { success: boolean; resetToken?: string };
    assert.equal(verRes.status, 200);
    assert.equal(verJson.success, true);
    assert.ok(verJson.resetToken);

    const rstRes = await fetch(`${base}/api/auth/forgot-password/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'rohit.verma@acadaura.school',
        resetToken: verJson.resetToken,
        newPassword: 'UpdatedRohitPassword9',
        confirmPassword: 'UpdatedRohitPassword9',
      }),
    });
    assert.equal(rstRes.status, 200);

    const oldLogin = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'rohit.verma@acadaura.school', password: 'Teacher@123' }),
    });
    assert.equal(oldLogin.status, 401);

    const newLogin = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'rohit.verma@acadaura.school', password: 'UpdatedRohitPassword9' }),
    });
    assert.equal(newLogin.status, 200);

    // Restore original password cleanly so globalStore remains clean
    const teacher = Array.from(globalStore.users.values()).find((u) => u.email === 'rohit.verma@acadaura.school')!;
    teacher.passwordHash = hashPassword('Teacher@123');
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
