import crypto from 'node:crypto';
import { InMemoryStore, type PasswordResetOtpRecord, type User, writeAuditLog } from './store.js';
import { generateId, hashPassword, maskIdentifier, validatePasswordStrength } from './utils.js';

export const OTP_PURPOSE = 'password_reset' as const;
export const DEFAULT_OTP_EXPIRY_MINUTES = 5;
export const DEFAULT_RESEND_COOLDOWN_SECONDS = 60;
export const MAX_OTP_ATTEMPTS = 5;
export const RESET_TOKEN_TTL_MS = 10 * 60 * 1000; // 10 minutes to finish setting password after OTP verified

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const OTP_RE = /^\d{6}$/;

const WINDOW_MS = 15 * 60 * 1000;
const MAX_REQUESTS_PER_EMAIL = 5;
const MAX_REQUESTS_PER_IP = 10;
const MAX_VERIFY_PER_IP = 20;

export interface OtpRuntimeConfig {
  otpExpiryMinutes: number;
  resendCooldownSeconds: number;
  hmacSecret: string;
  resendApiKey: string;
  mailFrom: string;
  schoolName: string;
}

export interface SendEmailPayload {
  to: string;
  from: string;
  subject: string;
  html: string;
  text: string;
  apiKey: string;
}

export type SendEmailFn = (payload: SendEmailPayload) => Promise<{ ok: boolean; error?: string }>;

export interface ServiceResult<T = Record<string, unknown>> {
  status: number;
  body: {
    success: boolean;
    message?: string;
    error?: string;
  } & T;
}

export function getOtpConfigFromEnv(schoolName = 'AcadAura'): OtpRuntimeConfig {
  const expiryRaw = Number(process.env.OTP_EXPIRY_MINUTES || DEFAULT_OTP_EXPIRY_MINUTES);
  const cooldownRaw = Number(process.env.OTP_RESEND_COOLDOWN || DEFAULT_RESEND_COOLDOWN_SECONDS);
  const secret =
    (process.env.OTP_HMAC_SECRET || process.env.SESSION_SECRET || '').trim() ||
    crypto.createHash('sha256').update(process.cwd()).digest('hex');

  return {
    otpExpiryMinutes: Number.isFinite(expiryRaw) && expiryRaw > 0 ? Math.min(30, expiryRaw) : DEFAULT_OTP_EXPIRY_MINUTES,
    resendCooldownSeconds:
      Number.isFinite(cooldownRaw) && cooldownRaw > 0 ? Math.min(300, cooldownRaw) : DEFAULT_RESEND_COOLDOWN_SECONDS,
    hmacSecret: secret,
    resendApiKey: (process.env.RESEND_API_KEY || '').trim(),
    mailFrom: (process.env.MAIL_FROM || '').trim(),
    schoolName,
  };
}

export function isValidEmail(email: unknown): email is string {
  if (typeof email !== 'string') return false;
  const cleaned = email.trim().toLowerCase();
  return cleaned.length > 0 && cleaned.length <= 254 && EMAIL_RE.test(cleaned);
}

export function normalizeEmail(email: unknown): string {
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

export function generateSixDigitOtp(): string {
  return String(crypto.randomInt(100000, 1000000));
}

export function hashOtp(otp: string, userId: string, purpose: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(`${purpose}:${userId}:${otp}`).digest('hex');
}

export function hashResetToken(token: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(`reset_token:${token}`).digest('hex');
}

export function timingSafeEqualHex(aHex: string, bHex: string): boolean {
  if (!aHex || !bHex || aHex.length !== bHex.length) return false;
  try {
    const a = Buffer.from(aHex, 'hex');
    const b = Buffer.from(bHex, 'hex');
    return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export function buildOtpEmailContent(params: {
  recipientName: string;
  otp: string;
  expiryMinutes: number;
  schoolName: string;
}): { subject: string; html: string; text: string } {
  const safeSchool = params.schoolName || 'AcadAura';
  const safeName = params.recipientName || 'User';
  const subject = `${safeSchool} Password Reset Verification Code`;
  const text = [
    `Hello ${safeName},`,
    '',
    `Your ${safeSchool} password reset verification code is: ${params.otp}`,
    '',
    `This code expires in ${params.expiryMinutes} minutes and can only be used once.`,
    'If you did not request a password reset, you can safely ignore this email.',
  ].join('\n');

  const escapeHtml = (s: string) =>
    s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] || c));

  const html = `
  <div style="font-family:Arial,Helvetica,sans-serif;background:#f6f7fb;padding:24px;color:#0f172a;">
    <div style="max-width:480px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
      <div style="background:#111936;color:#ffffff;padding:18px 24px;">
        <div style="font-size:18px;font-weight:700;">${escapeHtml(safeSchool)}</div>
        <div style="font-size:12px;color:#cbd5e1;margin-top:2px;">Account Security &amp; Password Reset</div>
      </div>
      <div style="padding:24px;">
        <p style="margin:0 0 12px;font-size:14px;">Hello ${escapeHtml(safeName)},</p>
        <p style="margin:0 0 16px;font-size:14px;color:#334155;">
          Use the 6-digit verification code below to reset your password:
        </p>
        <div style="text-align:center;margin:20px 0;">
          <span style="display:inline-block;font-family:'Courier New',monospace;font-size:28px;font-weight:700;letter-spacing:6px;background:#eef2ff;color:#4f46e5;border:1px solid #c7d2fe;border-radius:10px;padding:12px 24px;">
            ${escapeHtml(params.otp)}
          </span>
        </div>
        <p style="margin:0 0 8px;font-size:13px;color:#475569;">
          This code expires in <strong>${params.expiryMinutes} minutes</strong> and works only once.
        </p>
        <p style="margin:0;font-size:12px;color:#64748b;">
          If you did not request a password reset, please ignore this email—your account remains secure.
        </p>
      </div>
    </div>
  </div>`.trim();

  return { subject, html, text };
}

export const defaultResendSender: SendEmailFn = async (payload) => {
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${payload.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: payload.from,
        to: [payload.to],
        subject: payload.subject,
        html: payload.html,
        text: payload.text,
      }),
    });

    if (!res.ok) {
      let detail = `HTTP ${res.status}`;
      try {
        const errJson = (await res.json()) as { message?: string; name?: string };
        if (errJson?.message) detail = errJson.message;
      } catch {
        // ignore JSON parse failure
      }
      return { ok: false, error: detail };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Network error sending email' };
  }
};

export class SlidingWindowLimiter {
  private buckets = new Map<string, number[]>();

  isLimited(key: string, maxCount: number, nowMs: number, windowMs = WINDOW_MS): boolean {
    const arr = (this.buckets.get(key) || []).filter((ts) => nowMs - ts < windowMs);
    this.buckets.set(key, arr);
    return arr.length >= maxCount;
  }

  record(key: string, nowMs: number, windowMs = WINDOW_MS): void {
    const arr = (this.buckets.get(key) || []).filter((ts) => nowMs - ts < windowMs);
    arr.push(nowMs);
    this.buckets.set(key, arr);
  }
}

export class PasswordResetOtpService {
  private store: InMemoryStore;
  private limiter = new SlidingWindowLimiter();
  private sendEmail: SendEmailFn;
  private getConfig: () => OtpRuntimeConfig;
  private nowFn: () => number;

  constructor(
    store: InMemoryStore,
    opts?: {
      sendEmail?: SendEmailFn;
      getConfig?: () => OtpRuntimeConfig;
      nowFn?: () => number;
    },
  ) {
    this.store = store;
    this.sendEmail = opts?.sendEmail ?? defaultResendSender;
    this.getConfig = opts?.getConfig ?? (() => getOtpConfigFromEnv(this.store.schoolSettings.schoolName));
    this.nowFn = opts?.nowFn ?? (() => Date.now());
  }

  private findActiveUserByEmail(email: string): User | null {
    for (const u of this.store.users.values()) {
      if (u.email.trim().toLowerCase() === email && u.status === 'active') {
        return u;
      }
    }
    return null;
  }

  private getLatestRecordForUser(userId: string): PasswordResetOtpRecord | null {
    let latest: PasswordResetOtpRecord | null = null;
    for (const rec of this.store.passwordResetOtps.values()) {
      if (rec.userId !== userId || rec.purpose !== OTP_PURPOSE) continue;
      if (!latest || rec.createdAtMs > latest.createdAtMs) {
        latest = rec;
      }
    }
    return latest;
  }

  private invalidateActiveOtpsForUser(userId: string, nowMs: number): void {
    for (const rec of this.store.passwordResetOtps.values()) {
      if (
        rec.userId === userId &&
        rec.purpose === OTP_PURPOSE &&
        rec.usedAtMs === null &&
        rec.invalidatedAtMs === null
      ) {
        rec.invalidatedAtMs = nowMs;
      }
    }
  }

  private genericSentResponse(cooldownSeconds: number, expiryMinutes: number): ServiceResult {
    return {
      status: 200,
      body: {
        success: true,
        message: 'If an active account is registered with that email address, a 6-digit verification code has been sent.',
        resendCooldownSeconds: cooldownSeconds,
        expiresInMinutes: expiryMinutes,
      },
    };
  }

  async requestOtp(params: { email: unknown; ip: string }): Promise<ServiceResult> {
    const cfg = this.getConfig();
    const nowMs = this.nowFn();
    const email = normalizeEmail(params.email);

    if (!isValidEmail(email)) {
      return {
        status: 400,
        body: { success: false, error: 'Please enter a valid registered email address.' },
      };
    }

    if (!cfg.resendApiKey || !cfg.mailFrom) {
      return {
        status: 503,
        body: {
          success: false,
          error: 'Email delivery is not configured yet. Set RESEND_API_KEY and MAIL_FROM in your .env file.',
        },
      };
    }

    const ipKey = `req:ip:${params.ip}`;
    const emailKey = `req:email:${email}`;

    if (
      this.limiter.isLimited(ipKey, MAX_REQUESTS_PER_IP, nowMs) ||
      this.limiter.isLimited(emailKey, MAX_REQUESTS_PER_EMAIL, nowMs)
    ) {
      return {
        status: 429,
        body: {
          success: false,
          error: 'Too many OTP requests. Please wait a few minutes before trying again.',
        },
      };
    }

    this.limiter.record(ipKey, nowMs);
    this.limiter.record(emailKey, nowMs);

    const user = this.findActiveUserByEmail(email);
    if (!user) {
      const [maskedPrefix, maskedRef] = maskIdentifier(email);
      writeAuditLog({
        userId: 'anonymous',
        userName: 'Anonymous',
        userRole: 'staff',
        action: 'PASSWORD_RESET_OTP_REQUESTED_UNREGISTERED',
        targetType: 'auth',
        targetId: maskedRef,
        details: `Password reset OTP requested for unregistered/inactive email (${maskedPrefix}).`,
        ipAddress: params.ip,
      });
      return this.genericSentResponse(cfg.resendCooldownSeconds, cfg.otpExpiryMinutes);
    }

    const latest = this.getLatestRecordForUser(user.id);
    const cooldownMs = cfg.resendCooldownSeconds * 1000;
    if (
      latest &&
      latest.usedAtMs === null &&
      latest.invalidatedAtMs === null &&
      nowMs - latest.lastSentAtMs < cooldownMs
    ) {
      const remainingSeconds = Math.max(1, Math.ceil((cooldownMs - (nowMs - latest.lastSentAtMs)) / 1000));
      return {
        status: 429,
        body: {
          success: false,
          error: `Please wait ${remainingSeconds} second(s) before requesting a new code.`,
          retryAfterSeconds: remainingSeconds,
        },
      };
    }

    const otp = generateSixDigitOtp();
    const otpHash = hashOtp(otp, user.id, OTP_PURPOSE, cfg.hmacSecret);
    const expiresAtMs = nowMs + cfg.otpExpiryMinutes * 60 * 1000;
    const recordId = generateId('otp');

    const content = buildOtpEmailContent({
      recipientName: user.fullName,
      otp,
      expiryMinutes: cfg.otpExpiryMinutes,
      schoolName: cfg.schoolName,
    });

    const sent = await this.sendEmail({
      to: user.email,
      from: cfg.mailFrom,
      subject: content.subject,
      html: content.html,
      text: content.text,
      apiKey: cfg.resendApiKey,
    });

    if (!sent.ok) {
      console.error('[AcadAura] Resend email dispatch failed:', sent.error || 'Unknown error');
      return {
        status: 502,
        body: {
          success: false,
          error: 'Unable to send verification email right now. Check your Resend sender configuration and try again.',
        },
      };
    }

    // Invalidate all prior active OTPs only after new OTP is successfully issued
    this.invalidateActiveOtpsForUser(user.id, nowMs);

    this.store.passwordResetOtps.set(recordId, {
      id: recordId,
      userId: user.id,
      purpose: OTP_PURPOSE,
      otpHash,
      resetTokenHash: null,
      expiresAtMs,
      resetTokenExpiresAtMs: null,
      attemptCount: 0,
      maxAttempts: MAX_OTP_ATTEMPTS,
      lastSentAtMs: nowMs,
      usedAtMs: null,
      invalidatedAtMs: null,
      requestIp: params.ip,
      createdAtMs: nowMs,
    });

    writeAuditLog({
      userId: user.id,
      userName: user.fullName,
      userRole: user.role,
      action: 'PASSWORD_RESET_OTP_SENT',
      targetType: 'user',
      targetId: user.id,
      details: 'Issued single-use 6-digit password reset OTP via email.',
      ipAddress: params.ip,
    });

    return this.genericSentResponse(cfg.resendCooldownSeconds, cfg.otpExpiryMinutes);
  }

  async resendOtp(params: { email: unknown; ip: string }): Promise<ServiceResult> {
    return this.requestOtp(params);
  }

  verifyOtp(params: { email: unknown; otp: unknown; ip: string }): ServiceResult<{ resetToken?: string }> {
    const cfg = this.getConfig();
    const nowMs = this.nowFn();
    const email = normalizeEmail(params.email);
    const otp = typeof params.otp === 'string' ? params.otp.trim() : '';

    if (!isValidEmail(email)) {
      return { status: 400, body: { success: false, error: 'Valid email address is required.' } };
    }
    if (!OTP_RE.test(otp)) {
      return { status: 400, body: { success: false, error: 'Please enter the 6-digit numeric OTP.' } };
    }

    const verifyIpKey = `verify:ip:${params.ip}`;
    if (this.limiter.isLimited(verifyIpKey, MAX_VERIFY_PER_IP, nowMs)) {
      return {
        status: 429,
        body: { success: false, error: 'Too many verification attempts. Please try again later.' },
      };
    }
    this.limiter.record(verifyIpKey, nowMs);

    const user = this.findActiveUserByEmail(email);
    if (!user) {
      return { status: 400, body: { success: false, error: 'Invalid or expired verification code.' } };
    }

    const record = this.getLatestRecordForUser(user.id);
    if (
      !record ||
      record.purpose !== OTP_PURPOSE ||
      record.usedAtMs !== null ||
      record.invalidatedAtMs !== null
    ) {
      return { status: 400, body: { success: false, error: 'Invalid or expired verification code.' } };
    }

    if (nowMs > record.expiresAtMs) {
      record.invalidatedAtMs = nowMs;
      return {
        status: 400,
        body: { success: false, error: 'Verification code has expired. Please request a new OTP.' },
      };
    }

    if (record.attemptCount >= record.maxAttempts) {
      record.invalidatedAtMs = nowMs;
      return {
        status: 429,
        body: {
          success: false,
          error: 'Maximum verification attempts exceeded. Please request a new OTP.',
        },
      };
    }

    const candidateHash = hashOtp(otp, user.id, OTP_PURPOSE, cfg.hmacSecret);
    const matches = timingSafeEqualHex(candidateHash, record.otpHash);

    if (!matches) {
      record.attemptCount += 1;
      const remaining = Math.max(0, record.maxAttempts - record.attemptCount);
      if (record.attemptCount >= record.maxAttempts) {
        record.invalidatedAtMs = nowMs;
        writeAuditLog({
          userId: user.id,
          userName: user.fullName,
          userRole: user.role,
          action: 'PASSWORD_RESET_OTP_LOCKED',
          targetType: 'user',
          targetId: user.id,
          details: 'OTP locked after reaching maximum incorrect verification attempts.',
          ipAddress: params.ip,
        });
        return {
          status: 429,
          body: {
            success: false,
            error: 'Maximum verification attempts exceeded. Please request a new OTP.',
          },
        };
      }
      return {
        status: 400,
        body: {
          success: false,
          error: `Incorrect verification code. ${remaining} attempt(s) remaining.`,
        },
      };
    }

    // OTP verified: issue a one-time short-lived resetToken bound to this record & user
    const rawResetToken = `rst_${crypto.randomBytes(24).toString('hex')}`;
    record.resetTokenHash = hashResetToken(rawResetToken, cfg.hmacSecret);
    record.resetTokenExpiresAtMs = nowMs + RESET_TOKEN_TTL_MS;
    // Prevent re-verifying the same OTP code a second time
    record.otpHash = hashOtp(crypto.randomBytes(16).toString('hex'), user.id, OTP_PURPOSE, cfg.hmacSecret);

    writeAuditLog({
      userId: user.id,
      userName: user.fullName,
      userRole: user.role,
      action: 'PASSWORD_RESET_OTP_VERIFIED',
      targetType: 'user',
      targetId: user.id,
      details: 'Password reset OTP verified cleanly.',
      ipAddress: params.ip,
    });

    return {
      status: 200,
      body: {
        success: true,
        message: 'OTP verified. You can now set a new password.',
        resetToken: rawResetToken,
      },
    };
  }

  resetPassword(params: {
    email: unknown;
    resetToken: unknown;
    newPassword: unknown;
    confirmPassword: unknown;
    ip: string;
  }): ServiceResult {
    const cfg = this.getConfig();
    const nowMs = this.nowFn();
    const email = normalizeEmail(params.email);
    const resetToken = typeof params.resetToken === 'string' ? params.resetToken.trim() : '';
    const newPassword = params.newPassword;
    const confirmPassword = params.confirmPassword;

    if (!isValidEmail(email) || !resetToken) {
      return {
        status: 400,
        body: { success: false, error: 'Your verification session is invalid or has expired. Please start again.' },
      };
    }

    const weak = validatePasswordStrength(newPassword);
    if (weak) {
      return { status: 400, body: { success: false, error: weak } };
    }
    if (typeof newPassword !== 'string' || newPassword.length > 256) {
      return { status: 400, body: { success: false, error: 'Password exceeds maximum allowed length.' } };
    }
    if (newPassword !== confirmPassword) {
      return {
        status: 400,
        body: { success: false, error: 'New password and confirmation do not match.' },
      };
    }

    const user = this.findActiveUserByEmail(email);
    if (!user) {
      return {
        status: 400,
        body: { success: false, error: 'Your verification session is invalid or has expired.' },
      };
    }

    const candidateTokenHash = hashResetToken(resetToken, cfg.hmacSecret);
    let matchedRecord: PasswordResetOtpRecord | null = null;
    for (const rec of this.store.passwordResetOtps.values()) {
      if (
        rec.userId === user.id &&
        rec.purpose === OTP_PURPOSE &&
        rec.usedAtMs === null &&
        rec.invalidatedAtMs === null &&
        rec.resetTokenHash &&
        timingSafeEqualHex(candidateTokenHash, rec.resetTokenHash)
      ) {
        matchedRecord = rec;
        break;
      }
    }

    if (
      !matchedRecord ||
      !matchedRecord.resetTokenExpiresAtMs ||
      nowMs > matchedRecord.resetTokenExpiresAtMs
    ) {
      return {
        status: 400,
        body: {
          success: false,
          error: 'Password reset session expired or already used. Please request a new OTP.',
        },
      };
    }

    // Consume OTP & reset token (single-use)
    matchedRecord.usedAtMs = nowMs;
    matchedRecord.resetTokenHash = null;

    // Update user password using bcrypt and revoke all active sessions
    user.passwordHash = hashPassword(newPassword);
    user.updatedAt = new Date(nowMs).toISOString();

    for (const [sessHash, sess] of this.store.sessions.entries()) {
      if (sess.userId === user.id) {
        this.store.sessions.delete(sessHash);
      }
    }

    writeAuditLog({
      userId: user.id,
      userName: user.fullName,
      userRole: user.role,
      action: 'PASSWORD_RESET_COMPLETED',
      targetType: 'user',
      targetId: user.id,
      details: 'Password reset via Email OTP; all active sessions invalidated.',
      ipAddress: params.ip,
    });

    return {
      status: 200,
      body: {
        success: true,
        message: 'Your password has been updated successfully. Please sign in with your new password.',
      },
    };
  }
}
