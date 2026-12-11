import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

/**
 * AES-256-GCM for small secrets (MFA seeds, integration credentials).
 * Each tenant gets its own key derived from the platform master key (HKDF, info = scope),
 * so a leaked key never opens another tenant's secrets. Format: v1.<iv>.<tag>.<ciphertext> (base64url).
 * The scope is also bound as AAD, so a ciphertext copied to another tenant fails to decrypt.
 */
export class SecretBox {
  constructor(private readonly masterKey: Buffer) {
    if (masterKey.length !== 32) throw new Error('master key must be 32 bytes');
  }

  private key(scope: string): Buffer {
    return Buffer.from(hkdfSync('sha256', this.masterKey, Buffer.alloc(0), `labflow:secret:${scope}`, 32));
  }

  seal(plaintext: string, scope: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key(scope), iv);
    cipher.setAAD(Buffer.from(scope));
    const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return ['v1', iv, cipher.getAuthTag(), ct].map((p) => (typeof p === 'string' ? p : p.toString('base64url'))).join('.');
  }

  open(sealed: string, scope: string): string {
    const [v, iv, tag, ct] = sealed.split('.');
    if (v !== 'v1' || !iv || !tag || !ct) throw new Error('unsupported secret format');
    const decipher = createDecipheriv('aes-256-gcm', this.key(scope), Buffer.from(iv, 'base64url'));
    decipher.setAAD(Buffer.from(scope));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(ct, 'base64url')), decipher.final()]).toString('utf8');
  }
}

/**
 * Files (receipts, reports, logos) are encrypted with AES-256-GCM under a per-tenant key of their own
 * (HKDF info = `labflow:file:<scope>`), so file keys and secret keys never coincide. The AAD binds each
 * ciphertext to its scope and file id: a blob moved to another tenant or swapped with another file fails.
 */
export class FileCipher {
  constructor(private readonly masterKey: Buffer) {
    if (masterKey.length !== 32) throw new Error('master key must be 32 bytes');
  }

  private key(scope: string): Buffer {
    return Buffer.from(hkdfSync('sha256', this.masterKey, Buffer.alloc(0), `labflow:file:${scope}`, 32));
  }

  encrypt(data: Buffer, scope: string, fileId: string): { iv: string; tag: string; ciphertext: Buffer } {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key(scope), iv);
    cipher.setAAD(Buffer.from(`${scope}|${fileId}`));
    const ciphertext = Buffer.concat([cipher.update(data), cipher.final()]);
    return { iv: iv.toString('base64url'), tag: cipher.getAuthTag().toString('base64url'), ciphertext };
  }

  decrypt(ciphertext: Buffer, scope: string, fileId: string, iv: string, tag: string): Buffer {
    const decipher = createDecipheriv('aes-256-gcm', this.key(scope), Buffer.from(iv, 'base64url'));
    decipher.setAAD(Buffer.from(`${scope}|${fileId}`));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  }
}

export const platformScope = 'platform';
export const tenantScope = (tenantId: string): string => `tenant:${tenantId}`;
