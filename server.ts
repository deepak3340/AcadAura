import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cookieParser from 'cookie-parser';
import dotenv from 'dotenv';
import express, { type NextFunction, type Request, type Response } from 'express';
import {
  authenticateSession,
  getClientIp,
  requirePrincipal,
} from './src/auth.js';
import { PasswordResetOtpService } from './src/otp.js';
import { registerDomainRoutes } from './src/routes_management.js';
import {
  findLoginUser,
  getActiveAcademicYear,
  policyFromSettings,
  sanitizeUser,
  serializeAcademicYear,
  serializeSchool,
  store,
  writeAuditLog,
} from './src/store.js';
import {
  hashPassword,
  hashSessionToken,
  maskIdentifier,
  normalizeIdentifier,
  parseUserAgent,
  toIso,
  validatePasswordStrength,
  verifyPassword,
} from './src/utils.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_DIR = path.join(__dirname, 'frontend');
const STATIC_DIR = path.join(FRONTEND_DIR, 'static');

dotenv.config({ path: path.join(__dirname, '.env') });

const MAX_LOGIN_FAILS = 5;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_LOCKOUT_MS = 15 * 60 * 1000;
const DUMMY_PASSWORD_HASH = hashPassword('Dummy@AcadAura2026!');

interface LoginAttemptRecord {
  count: number;
  firstFailMs: number;
  blockedUntilMs: number;
}

export function createApp(opts?: { otpService?: PasswordResetOtpService }) {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());

  const loginAttempts = new Map<string, LoginAttemptRecord>();
  const otpService = opts?.otpService ?? new PasswordResetOtpService(store);

  const checkLoginRateLimit = (ip: string, ident: string): string | null => {
    const now = Date.now();
    for (const k of [`ip:${ip}`, `id:${ident.toLowerCase()}`]) {
      const rec = loginAttempts.get(k);
      if (rec && rec.blockedUntilMs > now) {
        const mins = Math.max(1, Math.ceil((rec.blockedUntilMs - now) / 60000));
        return `Too many failed login attempts. Try again in ${mins} minute(s).`;
      }
    }
    return null;
  };

  const recordLoginFailure = (ip: string, ident: string): void => {
    const now = Date.now();
    for (const k of [`ip:${ip}`, `id:${ident.toLowerCase()}`]) {
      const rec = loginAttempts.get(k);
      if (!rec || now - rec.firstFailMs > LOGIN_WINDOW_MS) {
        loginAttempts.set(k, { count: 1, firstFailMs: now, blockedUntilMs: 0 });
      } else {
        rec.count += 1;
        if (rec.count >= MAX_LOGIN_FAILS) rec.blockedUntilMs = now + LOGIN_LOCKOUT_MS;
      }
    }
  };

  const clearLoginRateLimit = (ip: string, ident: string): void => {
    loginAttempts.delete(`ip:${ip}`);
    loginAttempts.delete(`id:${ident.toLowerCase()}`);
  };

  const verifySameOriginIfPresent = (req: Request, res: Response, next: NextFunction): void => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      next();
      return;
    }
    const origin = req.get('Origin') || req.get('Referer');
    if (origin) {
      try {
        const originHost = new URL(origin).host;
        const reqHost = req.get('host') || '';
        if (reqHost && originHost !== reqHost) {
          res.status(403).json({ success: false, error: 'Cross-site request blocked.' });
          return;
        }
      } catch {
        res.status(403).json({ success: false, error: 'Cross-site request blocked.' });
        return;
      }
    }
    next();
  };

  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'",
    );
    if (req.path.startsWith('/api/')) {
      res.setHeader('Cache-Control', 'no-store');
    }
    next();
  });

  const api = express.Router();
  api.use(verifySameOriginIfPresent);

  api.get('/health', (_req: Request, res: Response) => {
    res.json({
      success: true,
      status: 'ok',
      runtime: 'nodejs',
      emailConfigured: Boolean((process.env.RESEND_API_KEY || '').trim() && (process.env.MAIL_FROM || '').trim()),
    });
  });

  // ---------------- AUTH ----------------
  api.post('/auth/login', (req: Request, res: Response) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const ident = normalizeIdentifier(body.identifier);
    const password = body.password;
    const ip = getClientIp(req);

    if (!ident || typeof password !== 'string' || !password) {
      res.status(400).json({ success: false, error: 'Please enter both your login identifier and password.' });
      return;
    }
    if (ident.length > 254 || password.length > 256) {
      res.status(400).json({ success: false, error: 'Credentials exceed maximum allowed length.' });
      return;
    }

    const blockedMsg = checkLoginRateLimit(ip, ident);
    if (blockedMsg) {
      res.status(429).json({ success: false, error: blockedMsg });
      return;
    }

    const [maskedPrefix, maskedRef] = maskIdentifier(ident);
    const user = findLoginUser(ident);
    if (!user) {
      verifyPassword(password, DUMMY_PASSWORD_HASH);
      recordLoginFailure(ip, ident);
      writeAuditLog({
        userId: 'anonymous',
        userName: 'Anonymous',
        userRole: 'staff',
        action: 'LOGIN_FAILED',
        targetType: 'auth',
        targetId: maskedRef,
        details: `Failed login attempt for unregistered identifier (${maskedPrefix}, ${maskedRef}).`,
        ipAddress: ip,
      });
      res.status(401).json({
        success: false,
        error: 'Invalid credentials. Check your UID, mobile, email, and password.',
      });
      return;
    }

    if (user.status !== 'active') {
      verifyPassword(password, DUMMY_PASSWORD_HASH);
      res.status(403).json({
        success: false,
        error: 'Your account is currently inactive or archived. Contact the Principal Administrator.',
      });
      return;
    }

    if (!verifyPassword(password, user.passwordHash)) {
      recordLoginFailure(ip, ident);
      writeAuditLog({
        userId: user.id,
        userName: user.fullName,
        userRole: user.role,
        action: 'LOGIN_FAILED',
        targetType: 'user',
        targetId: user.id,
        details: `Invalid password supplied for ${user.uid} (${maskedPrefix}).`,
        ipAddress: ip,
      });
      res.status(401).json({
        success: false,
        error: 'Invalid credentials. Check your UID, mobile, email, and password.',
      });
      return;
    }

    clearLoginRateLimit(ip, ident);
    const policy = policyFromSettings(store.schoolSettings);
    const maxHours = Math.max(1, policy.maxSessionLifetimeHours);
    const nowMs = Date.now();
    const expiresAtMs = nowMs + maxHours * 3600 * 1000;
    const rawSessionToken = `sess_${crypto.randomBytes(24).toString('hex')}`;
    const sessionHash = hashSessionToken(rawSessionToken);
    const ua = req.get('User-Agent') || '';
    const [deviceType, browser] = parseUserAgent(ua);

    store.sessions.set(sessionHash, {
      sessionId: sessionHash,
      userId: user.id,
      role: user.role,
      createdAt: nowMs,
      lastActivityAt: nowMs,
      expiresAt: expiresAtMs,
      reauthExpiresAt: 0,
      ipAddress: ip,
      userAgent: ua.slice(0, 500),
      deviceType,
      browser,
    });

    writeAuditLog({
      userId: user.id,
      userName: user.fullName,
      userRole: user.role,
      action: 'LOGIN_SUCCESS',
      targetType: 'session',
      targetId: sessionHash.slice(0, 22),
      details: `Signed in from ${browser} (${deviceType}).`,
      ipAddress: ip,
    });

    const isSecure = Boolean(req.secure || (process.env.APP_ENV || '').toLowerCase() === 'production');
    res.cookie('acadaura_session', rawSessionToken, {
      httpOnly: true,
      sameSite: 'lax',
      secure: isSecure,
      expires: new Date(expiresAtMs),
      path: '/',
    });

    res.json({
      success: true,
      token: rawSessionToken,
      user: sanitizeUser(user),
      school: serializeSchool(store.schoolSettings),
      policy,
      activeAcademicYear: serializeAcademicYear(getActiveAcademicYear()),
      session: {
        sessionId: sessionHash.slice(0, 22),
        expiresAt: new Date(expiresAtMs).toISOString(),
        inactivityTimeoutMinutes: policy.inactivityTimeoutMinutes,
      },
    });
  });

  // ---------------- FORGOT PASSWORD (EMAIL OTP VIA RESEND) ----------------
  api.post('/auth/forgot-password/request-otp', async (req: Request, res: Response) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const result = await otpService.requestOtp({ email: body.email, ip: getClientIp(req) });
    res.status(result.status).json(result.body);
  });

  api.post('/auth/forgot-password/resend-otp', async (req: Request, res: Response) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const result = await otpService.resendOtp({ email: body.email, ip: getClientIp(req) });
    res.status(result.status).json(result.body);
  });

  api.post('/auth/forgot-password/verify-otp', (req: Request, res: Response) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const result = otpService.verifyOtp({ email: body.email, otp: body.otp, ip: getClientIp(req) });
    res.status(result.status).json(result.body);
  });

  api.post('/auth/forgot-password/reset-password', (req: Request, res: Response) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const result = otpService.resetPassword({
      email: body.email,
      resetToken: body.resetToken,
      newPassword: body.newPassword,
      confirmPassword: body.confirmPassword,
      ip: getClientIp(req),
    });
    res.status(result.status).json(result.body);
  });

  // ---------------- AUTHENTICATED SESSION & PROFILE ----------------
  api.get('/auth/me', authenticateSession, (req: Request, res: Response) => {
    const sess = req.session!;
    const user = store.users.get(sess.userId);
    if (!user) {
      res.status(404).json({ success: false, error: 'User not found.' });
      return;
    }
    const policy = policyFromSettings(store.schoolSettings);
    res.json({
      success: true,
      user: sanitizeUser(user),
      school: serializeSchool(store.schoolSettings),
      policy,
      activeAcademicYear: serializeAcademicYear(getActiveAcademicYear()),
      session: {
        sessionId: sess.sessionId.slice(0, 22),
        inactivityTimeoutMinutes: policy.inactivityTimeoutMinutes,
        expiresAt: new Date(sess.expiresAtMs).toISOString(),
      },
    });
  });

  api.post('/auth/heartbeat', authenticateSession, (req: Request, res: Response) => {
    const sess = req.session!;
    const row = store.sessions.get(sess.sessionHash);
    if (row) row.lastActivityAt = Date.now();
    const policy = policyFromSettings(store.schoolSettings);
    res.json({
      success: true,
      inactivityTimeoutMinutes: policy.inactivityTimeoutMinutes,
      lastActivityAt: new Date().toISOString(),
    });
  });

  api.post('/auth/logout', authenticateSession, (req: Request, res: Response) => {
    const sess = req.session!;
    store.sessions.delete(sess.sessionHash);
    writeAuditLog({
      userId: sess.userId,
      userName: sess.userName,
      userRole: sess.role,
      action: 'LOGOUT',
      targetType: 'session',
      targetId: sess.sessionHash.slice(0, 22),
      details: 'User signed out cleanly.',
      ipAddress: getClientIp(req),
    });
    res.clearCookie('acadaura_session', { path: '/' });
    res.json({ success: true, message: 'Signed out cleanly.' });
  });

  api.post('/auth/logout-all', authenticateSession, (req: Request, res: Response) => {
    const sess = req.session!;
    for (const [k, s] of store.sessions.entries()) {
      if (s.userId === sess.userId) store.sessions.delete(k);
    }
    writeAuditLog({
      userId: sess.userId,
      userName: sess.userName,
      userRole: sess.role,
      action: 'LOGOUT_ALL_DEVICES',
      targetType: 'user',
      targetId: sess.userId,
      details: 'Revoked all active sessions across devices.',
      ipAddress: getClientIp(req),
    });
    res.clearCookie('acadaura_session', { path: '/' });
    res.json({ success: true, message: 'Signed out from all devices.' });
  });

  api.get('/auth/sessions', authenticateSession, (req: Request, res: Response) => {
    const sess = req.session!;
    const now = Date.now();
    const sessions = Array.from(store.sessions.values())
      .filter((s) => s.userId === sess.userId && s.expiresAt > now)
      .sort((a, b) => b.lastActivityAt - a.lastActivityAt)
      .map((s) => ({
        sessionId: s.sessionId.slice(0, 22),
        deviceType: s.deviceType || 'Desktop',
        browser: s.browser || 'Browser',
        createdAt: toIso(new Date(s.createdAt)),
        lastActivityAt: toIso(new Date(s.lastActivityAt)),
        expiresAt: toIso(new Date(s.expiresAt)),
        isCurrent: s.sessionId === sess.sessionHash,
      }));
    res.json({ success: true, sessions });
  });

  api.post('/auth/reauthenticate', authenticateSession, (req: Request, res: Response) => {
    const sess = req.session!;
    const password = (req.body as Record<string, unknown>)?.password;
    if (typeof password !== 'string' || !password) {
      res.status(400).json({ success: false, error: 'Password is required.' });
      return;
    }
    const user = store.users.get(sess.userId);
    if (!user) {
      res.status(404).json({ success: false, error: 'User not found.' });
      return;
    }
    if (!verifyPassword(password, user.passwordHash)) {
      res.status(401).json({ success: false, error: 'Incorrect password. Verification failed.' });
      return;
    }
    const reauthExp = Date.now() + 5 * 60 * 1000;
    const row = store.sessions.get(sess.sessionHash);
    if (row) row.reauthExpiresAt = reauthExp;
    writeAuditLog({
      userId: sess.userId,
      userName: sess.userName,
      userRole: sess.role,
      action: 'REAUTHENTICATION_SUCCESS',
      targetType: 'user',
      targetId: sess.userId,
      details: 'Password re-verified for sensitive administrative operation.',
      ipAddress: getClientIp(req),
    });
    res.json({ success: true, reauthExpiresAt: new Date(reauthExp).toISOString() });
  });

  api.put('/auth/profile', authenticateSession, (req: Request, res: Response) => {
    const sess = req.session!;
    const body = (req.body || {}) as Record<string, unknown>;
    const fullName = normalizeIdentifier(body.fullName);
    const email = normalizeIdentifier(body.email).toLowerCase();
    const mobile = normalizeIdentifier(body.mobile);
    const gender = body.gender;

    if (!fullName) {
      res.status(400).json({ success: false, error: 'Full name is required.' });
      return;
    }
    if (!mobile) {
      res.status(400).json({ success: false, error: 'Mobile number is required.' });
      return;
    }
    if (!email) {
      res.status(400).json({ success: false, error: 'Email address is required.' });
      return;
    }
    for (const u of store.users.values()) {
      if (u.id !== sess.userId && (u.mobile === mobile || u.email.toLowerCase() === email)) {
        res.status(409).json({
          success: false,
          error: 'Another account already uses this mobile number or email address.',
        });
        return;
      }
    }
    const existing = store.users.get(sess.userId);
    if (!existing) {
      res.status(404).json({ success: false, error: 'Account not found.' });
      return;
    }
    existing.fullName = fullName;
    existing.mobile = mobile;
    existing.email = email;
    if (gender === 'Male' || gender === 'Female' || gender === 'Other') existing.gender = gender;
    existing.updatedAt = new Date().toISOString();

    writeAuditLog({
      userId: sess.userId,
      userName: fullName,
      userRole: sess.role,
      action: 'PROFILE_UPDATED',
      targetType: 'user',
      targetId: sess.userId,
      details: `Updated profile details for ${existing.uid}.`,
      ipAddress: getClientIp(req),
    });
    res.json({ success: true, user: sanitizeUser(existing) });
  });

  api.post('/auth/change-password', authenticateSession, (req: Request, res: Response) => {
    const sess = req.session!;
    const body = (req.body || {}) as Record<string, unknown>;
    const curPw = body.currentPassword;
    const newPw = body.newPassword;
    const confirmPw = body.confirmPassword;

    if (typeof curPw !== 'string' || !curPw) {
      res.status(400).json({ success: false, error: 'Current password is required.' });
      return;
    }
    const weak = validatePasswordStrength(newPw);
    if (weak) {
      res.status(400).json({ success: false, error: weak });
      return;
    }
    if (confirmPw !== undefined && newPw !== confirmPw) {
      res.status(400).json({ success: false, error: 'New password and confirmation do not match.' });
      return;
    }
    const user = store.users.get(sess.userId);
    if (!user) {
      res.status(404).json({ success: false, error: 'User not found.' });
      return;
    }
    if (!verifyPassword(curPw, user.passwordHash)) {
      res.status(401).json({ success: false, error: 'Current password is incorrect.' });
      return;
    }

    user.passwordHash = hashPassword(String(newPw));
    user.updatedAt = new Date().toISOString();
    for (const [k, s] of store.sessions.entries()) {
      if (s.userId === user.id && k !== sess.sessionHash) store.sessions.delete(k);
    }

    writeAuditLog({
      userId: user.id,
      userName: user.fullName,
      userRole: user.role,
      action: 'PASSWORD_CHANGED',
      targetType: 'user',
      targetId: user.id,
      details: 'User updated their own password.',
      ipAddress: getClientIp(req),
    });
    res.json({ success: true, message: 'Password updated successfully.' });
  });

  api.post('/principal/teachers/:id/reset-password', authenticateSession, requirePrincipal, (req: Request, res: Response) => {
    const sess = req.session!;
    const body = (req.body || {}) as Record<string, unknown>;
    const newPw = body.newPassword;
    const confirmPw = body.confirmPassword;

    const weak = validatePasswordStrength(newPw);
    if (weak) {
      res.status(400).json({ success: false, error: weak });
      return;
    }
    if (confirmPw !== undefined && newPw !== confirmPw) {
      res.status(400).json({ success: false, error: 'New password and confirmation do not match.' });
      return;
    }
    const target = store.users.get(String(req.params.id));
    if (!target || target.role !== 'staff') {
      res.status(404).json({ success: false, error: 'Teacher / Staff account not found.' });
      return;
    }
    target.passwordHash = hashPassword(String(newPw));
    target.updatedAt = new Date().toISOString();
    for (const [k, s] of store.sessions.entries()) {
      if (s.userId === target.id) store.sessions.delete(k);
    }

    writeAuditLog({
      userId: sess.userId,
      userName: sess.userName,
      userRole: sess.role,
      action: 'TEACHER_PASSWORD_RESET',
      targetType: 'user',
      targetId: target.id,
      details: `Principal reset password for ${target.fullName} (${target.uid}).`,
      ipAddress: getClientIp(req),
    });
    res.json({
      success: true,
      message: `Password updated for ${target.fullName}. Existing teacher sessions were invalidated.`,
    });
  });

  registerDomainRoutes(api);
  app.use('/api', api);

  app.use('/static/vendor', express.static(path.join(STATIC_DIR, 'vendor'), { maxAge: '365d', immutable: true }));
  app.use('/static', express.static(STATIC_DIR, { maxAge: 0 }));

  app.get('/', (_req: Request, res: Response) => {
    res.sendFile(path.join(FRONTEND_DIR, 'index.html'));
  });

  app.use((req: Request, res: Response) => {
    if (req.path.startsWith('/api/')) {
      res.status(404).json({ success: false, error: 'API endpoint not found.' });
      return;
    }
    res.sendFile(path.join(FRONTEND_DIR, 'index.html'));
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error('[AcadAura] Unhandled server error:', err);
    res.status(500).json({ success: false, error: 'Internal server error. Please try again.' });
  });

  return app;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const port = Number(process.env.PORT || 3000);
  const app = createApp();
  app.listen(port, '0.0.0.0', () => {
    console.log(`AcadAura listening on http://0.0.0.0:${port}`);
  });
}
