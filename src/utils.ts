import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';

export const WEEKDAYS = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
] as const;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const INVISIBLE_RE = /[\u200b-\u200d\u2060\ufeff]/g;
const PHONE_CHARS_RE = /^[+\d\s\-().]+$/;

export function todayKolkata(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

export function nowUtc(): Date {
  return new Date();
}

export function nowUtcIso(): string {
  return new Date().toISOString();
}

export function toIso(val: Date | string | null | undefined): string | null {
  if (val === null || val === undefined) return null;
  if (val instanceof Date) return val.toISOString();
  return String(val);
}

export function toDateStr(val: Date | string | null | undefined): string {
  if (val === null || val === undefined) return '';
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  return String(val).slice(0, 10);
}

export function isValidDateStr(val: unknown): val is string {
  if (typeof val !== 'string' || !DATE_RE.test(val)) return false;
  const [y, m, d] = val.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export function dayOfWeekFromDateStr(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  // getUTCDay(): 0 = Sunday .. 6 = Saturday
  const idx = (dt.getUTCDay() + 6) % 7;
  return WEEKDAYS[idx];
}

export function getDatesInMonth(year: number, month: number): string[] {
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const out: string[] = [];
  for (let day = 1; day <= days; day++) {
    out.push(`${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`);
  }
  return out;
}

export function enumerateDatesBetween(startDate: string, endDate: string, limit = 400): string[] {
  const [sy, sm, sd] = startDate.split('-').map(Number);
  const [ey, em, ed] = endDate.split('-').map(Number);
  let cur = Date.UTC(sy, sm - 1, sd);
  const end = Date.UTC(ey, em - 1, ed);
  const out: string[] = [];
  while (cur <= end && out.length < limit) {
    out.push(new Date(cur).toISOString().slice(0, 10));
    cur += 86400000;
  }
  return out;
}

export function hashPassword(plainPassword: string): string {
  return bcrypt.hashSync(plainPassword, 12);
}

export function verifyPassword(plainPassword: string, storedHash: string): boolean {
  if (!plainPassword || !storedHash) return false;
  if (storedHash.startsWith('$2a$') || storedHash.startsWith('$2b$') || storedHash.startsWith('$2y$')) {
    try {
      return bcrypt.compareSync(plainPassword, storedHash);
    } catch {
      return false;
    }
  }
  if (!storedHash.includes(':')) return false;
  const idx = storedHash.indexOf(':');
  const salt = storedHash.slice(0, idx);
  const keyHex = storedHash.slice(idx + 1);
  if (!salt || !keyHex) return false;
  try {
    const expected = Buffer.from(keyHex, 'hex');
    const derived = crypto.scryptSync(plainPassword, salt, expected.length, {
      N: 16384,
      r: 8,
      p: 1,
    });
    return expected.length === derived.length && crypto.timingSafeEqual(expected, derived);
  } catch {
    return false;
  }
}

export function validatePasswordStrength(password: unknown): string | null {
  if (typeof password !== 'string' || !password.trim()) {
    return 'Password is required.';
  }
  if (password !== password.trim()) {
    return 'Password cannot start or end with spaces.';
  }
  if (password.length < 8) {
    return 'Password must be at least 8 characters long.';
  }
  if (!/[A-Za-z]/.test(password)) {
    return 'Password must contain at least one letter.';
  }
  if (!/[0-9]/.test(password)) {
    return 'Password must contain at least one number.';
  }
  return null;
}

export function generateId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

export function hashSessionToken(rawToken: string): string {
  const digest = crypto.createHash('sha256').update(rawToken || '').digest('hex');
  return `sha256_${digest}`;
}

export function maskIdentifier(ident: string): [string, string] {
  const cleaned = (ident || '').trim();
  const digest = crypto.createHash('sha256').update(cleaned.toLowerCase()).digest('hex').slice(0, 16);
  const prefix = cleaned.length > 2 ? `${cleaned.slice(0, 2)}***` : '***';
  return [prefix, `ref:${digest}`];
}

export function generateStaffUid(existingUids: Set<string>): string {
  for (let i = 0; i < 100; i++) {
    const candidate = String(100000 + crypto.randomInt(0, 900000));
    if (!existingUids.has(candidate)) return candidate;
  }
  return `STF${String(Math.floor(Date.now() / 1000)).slice(-4)}`;
}

export function parseUserAgent(ua: string): [string, string] {
  const lower = (ua || '').toLowerCase();
  let deviceType = 'Desktop';
  if (lower.includes('ipad') || lower.includes('tablet')) {
    deviceType = 'Tablet';
  } else if (lower.includes('mobile') || lower.includes('iphone') || lower.includes('android')) {
    deviceType = 'Mobile';
  }

  let browser = 'Browser';
  if (lower.includes('edg/')) browser = 'Edge';
  else if (lower.includes('chrome/')) browser = 'Chrome';
  else if (lower.includes('firefox/')) browser = 'Firefox';
  else if (lower.includes('safari/')) browser = 'Safari';
  return [deviceType, browser];
}

export function rollCompare(a: string, b: string): number {
  const sa = String(a || '');
  const sb = String(b || '');
  if (sa.length !== sb.length) return sa.length - sb.length;
  return sa.localeCompare(sb);
}

export function normalizeIdentifier(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.normalize('NFKC').replace(INVISIBLE_RE, '').trim();
}

export function compactIdentifier(value: unknown): string {
  return normalizeIdentifier(value).replace(/\s+/g, '');
}

export function mobileVariants(identifier: string): string[] {
  const variants: string[] = [];
  if (identifier) variants.push(identifier);
  if (PHONE_CHARS_RE.test(identifier)) {
    const digits = identifier.replace(/\D/g, '');
    if (digits && !variants.includes(digits)) variants.push(digits);
    if (digits.length > 10) {
      const last10 = digits.slice(-10);
      if (!variants.includes(last10)) variants.push(last10);
    }
  }
  return variants;
}
