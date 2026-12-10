import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from './passwords.js';
import { SecretBox } from './secret-box.js';
import { base32Decode, base32Encode, counterAt, otpauthUri, totpAt, verifyTotp } from './totp.js';

describe('TOTP (RFC 6238 test vectors, SHA-1)', () => {
  // RFC 6238 appendix B secret "12345678901234567890", 8-digit codes truncated to the last 6 digits.
  const secret = base32Encode(Buffer.from('12345678901234567890'));
  it.each([
    [59, '287082'],
    [1111111109, '081804'],
    [1111111111, '050471'],
    [1234567890, '005924'],
    [2000000000, '279037'],
  ])('at %i s gives %s', (t, code) => {
    expect(totpAt(secret, counterAt(t * 1000))).toBe(code);
  });

  it('accepts one step of clock drift and rejects older codes', () => {
    const now = 1_700_000_000_000;
    const prev = totpAt(secret, counterAt(now) - 1);
    const old = totpAt(secret, counterAt(now) - 3);
    expect(verifyTotp(secret, prev, now)).toBe(counterAt(now) - 1);
    expect(verifyTotp(secret, old, now)).toBeNull();
    expect(verifyTotp(secret, 'abcdef', now)).toBeNull();
  });

  it('round-trips base32 and builds an otpauth URI', () => {
    const buf = Buffer.from('any bytes here');
    expect(base32Decode(base32Encode(buf))).toEqual(buf);
    expect(otpauthUri(secret, 'a@b.c', 'LabFlow')).toMatch(/^otpauth:\/\/totp\/LabFlow%3Aa%40b\.c\?secret=/);
  });
});

describe('SecretBox', () => {
  const box = new SecretBox(Buffer.alloc(32, 3));
  it('opens what it sealed for the same scope only', () => {
    const sealed = box.seal('top secret', 'tenant:a');
    expect(sealed).not.toContain('top secret');
    expect(box.open(sealed, 'tenant:a')).toBe('top secret');
    expect(() => box.open(sealed, 'tenant:b')).toThrow();
  });
  it('detects tampering', () => {
    const sealed = box.seal('x', 'platform').split('.');
    sealed[3] = Buffer.from('y').toString('base64url');
    expect(() => box.open(sealed.join('.'), 'platform')).toThrow();
  });
});

describe('passwords', () => {
  it('verifies argon2id hashes and fails safely without a hash', async () => {
    const h = await hashPassword('correct horse battery');
    expect(h).toMatch(/^\$argon2id\$/);
    expect(await verifyPassword(h, 'correct horse battery')).toBe(true);
    expect(await verifyPassword(h, 'wrong')).toBe(false);
    expect(await verifyPassword(null, 'anything')).toBe(false);
  });
});
