import { scryptAsync } from '@noble/hashes/scrypt.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, randomBytes, utf8ToBytes } from '@noble/hashes/utils.js';

const ACCOUNT_ID_MAX = 120;
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1, dkLen: 64, asyncTick: 10 } as const;
const HEX64_REGEX = /^[a-f0-9]{64}$/;
const SALT_HEX_REGEX = /^[a-f0-9]{32,64}$/;

/** Mirrors server.ts normalizeStudentAccountId verbatim so hashes are 100% identical */
export function normalizeStudentAccountId(raw: string): string {
  const trimmed = String(raw ?? '').trim().toLowerCase();
  if (!trimmed) return '';
  if (trimmed.includes('@')) {
    return trimmed.replace(/\s+/g, '').slice(0, ACCOUNT_ID_MAX);
  }
  const compact = trimmed.replace(/\s+/g, '');
  if (/^\+?84[0-9]{8,10}$/.test(compact)) {
    return ('0' + compact.replace(/^\+?84/, '')).slice(0, 11);
  }
  return compact.slice(0, ACCOUNT_ID_MAX);
}

/** Deterministic SHA-256("${classCode}:${normalizedAccountId}") — works in all browsers & WebViews */
export function computeClassroomAccountHashLocal(
  classCode: string,
  rawAccount: string,
): { accountId: string; accountHash: string } {
  const normalizedCode = String(classCode || '').trim().toUpperCase();
  const accountId = normalizeStudentAccountId(rawAccount);
  const accountHash = bytesToHex(sha256(utf8ToBytes(`${normalizedCode}:${accountId}`)));
  return { accountId, accountHash };
}

/**
 * Byte-for-byte identical to server.ts deriveClassroomAuthKey:
 * SHA-256(scrypt(utf8(password), utf8(salt), { N: 16384, r: 8, p: 1, dkLen: 64 }))
 */
export async function deriveClassroomAuthKeyLocal(
  password: string,
  salt: string,
): Promise<string> {
  const derivedKey = await scryptAsync(
    utf8ToBytes(password),
    utf8ToBytes(salt),
    SCRYPT_PARAMS,
  );
  return bytesToHex(sha256(derivedKey));
}

export function generateClassroomSaltLocal(): string {
  return bytesToHex(randomBytes(16));
}

export function generateEphemeralSessionTokenLocal(): string {
  return `local.${bytesToHex(randomBytes(24))}`;
}

export function isValidHex64(value: unknown): value is string {
  return typeof value === 'string' && HEX64_REGEX.test(value);
}

export function isValidSaltHex(value: unknown): value is string {
  return typeof value === 'string' && SALT_HEX_REGEX.test(value);
}
