import type { NextFunction, Request, Response } from 'express';
import { store, type UserRole } from './store.js';
import { hashSessionToken } from './utils.js';

export interface ActiveSessionContext {
  sessionId: string;
  sessionHash: string;
  userId: string;
  userName: string;
  role: UserRole;
  expiresAtMs: number;
  lastActivityAtMs: number;
  reauthExpiresAtMs: number;
}

declare global {
  namespace Express {
    interface Request {
      session?: ActiveSessionContext;
    }
  }
}

export function extractToken(req: Request): string | null {
  const authHeader = req.get('Authorization') || '';
  if (authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }
  const cookieToken = req.cookies?.acadaura_session;
  if (typeof cookieToken === 'string' && cookieToken.trim()) {
    return cookieToken.trim();
  }
  return null;
}

export function authenticateSession(req: Request, res: Response, next: NextFunction): void {
  const token = extractToken(req);
  if (!token) {
    res.status(401).json({ success: false, error: 'Unauthorized: Session token is missing.' });
    return;
  }

  const hasBearer = (req.get('Authorization') || '').startsWith('Bearer ');
  if (!hasBearer && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    const origin = req.get('Origin') || req.get('Referer') || '';
    if (!origin) {
      res.status(403).json({ success: false, error: 'Cross-site request blocked: missing Origin.' });
      return;
    }
    try {
      const originHost = new URL(origin).host;
      const reqHost = req.get('host') || '';
      if (originHost !== reqHost) {
        res.status(403).json({ success: false, error: 'Cross-site request blocked.' });
        return;
      }
    } catch {
      res.status(403).json({ success: false, error: 'Cross-site request blocked.' });
      return;
    }
  }

  const tokenHash = hashSessionToken(token);
  const sess = store.sessions.get(tokenHash);
  if (!sess) {
    res.status(401).json({
      success: false,
      error: 'Session invalid or expired. Please sign in again.',
    });
    return;
  }

  const user = store.users.get(sess.userId);
  if (!user || user.status !== 'active') {
    store.sessions.delete(tokenHash);
    res.status(403).json({ success: false, error: 'Your account is inactive or archived.' });
    return;
  }

  const nowMs = Date.now();
  const timeoutMins = Math.max(5, store.schoolSettings.inactivityTimeoutMinutes || 15);
  const inactivityMs = timeoutMins * 60 * 1000;

  if (sess.expiresAt <= nowMs || nowMs - sess.lastActivityAt > inactivityMs) {
    store.sessions.delete(tokenHash);
    res.status(401).json({
      success: false,
      error: 'Session expired due to timeout. Please sign in again.',
    });
    return;
  }

  if (nowMs - sess.lastActivityAt >= 30000) {
    sess.lastActivityAt = nowMs;
  }

  req.session = {
    sessionId: sess.sessionId,
    sessionHash: tokenHash,
    userId: sess.userId,
    userName: user.fullName,
    role: sess.role,
    expiresAtMs: sess.expiresAt,
    lastActivityAtMs: sess.lastActivityAt,
    reauthExpiresAtMs: sess.reauthExpiresAt || 0,
  };

  next();
}

export function requirePrincipal(req: Request, res: Response, next: NextFunction): void {
  if (!req.session || req.session.role !== 'principal') {
    res.status(403).json({
      success: false,
      error: 'Forbidden: Principal privileges required.',
    });
    return;
  }
  next();
}

export function requireRecentReauth(sess: ActiveSessionContext): boolean {
  const row = store.sessions.get(sess.sessionHash);
  if (!row || !row.reauthExpiresAt) return false;
  return row.reauthExpiresAt > Date.now();
}

export function getClientIp(req: Request): string {
  return req.ip || req.socket?.remoteAddress || '127.0.0.1';
}
