import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { Injectable } from '@nestjs/common';
import { AppError } from '../common/app-error.js';
import type { Env } from '../config/env.js';
import { InjectEnv } from '../config/config.module.js';
import { FileCipher, tenantScope } from '../crypto/secret-box.js';
import type { TenantClient } from '../database/tenant-db.service.js';
import type { ActorType, FilePurpose } from '../generated/prisma/client.js';

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
/** What may be uploaded, by declared type; the bytes must match the type (checked from the file's signature). */
export const UPLOAD_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'] as const;
type UploadType = (typeof UPLOAD_TYPES)[number];

const signatures: Record<UploadType, (b: Buffer) => boolean> = {
  'image/jpeg': (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/png': (b) => b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/webp': (b) => b.length > 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP',
  'application/pdf': (b) => b.length > 5 && b.subarray(0, 5).toString('latin1') === '%PDF-',
};
const extension: Record<UploadType, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' };

export interface Upload {
  bytes: Buffer;
  /** The request's Content-Type, without parameters. */
  mime: string;
  /** Name sent by the browser (X-File-Name, URL-encoded); only used for the download name. */
  fileName?: string;
}

/**
 * Tenant files, encrypted at rest with a per-tenant key. The database row (StoredFile) holds the metadata,
 * the IV and tag; the encrypted bytes live under FILE_STORAGE_DIR/{tenantId}/{fileId}. Rows are protected by
 * Row Level Security like every tenant table, and a blob only decrypts for its own tenant and file id.
 */
@Injectable()
export class FileStore {
  private readonly root: string;

  constructor(
    private readonly cipher: FileCipher,
    @InjectEnv() env: Env,
  ) {
    this.root = resolve(env.FILE_STORAGE_DIR);
  }

  /** Checks an upload: present, small enough, an allowed type whose bytes really are that type. */
  validate(u: Upload): UploadType {
    if (!Buffer.isBuffer(u.bytes) || u.bytes.length === 0) {
      throw AppError.badRequest('FILE_REQUIRED', `ارفع صورة (JPG أو PNG أو WEBP) أو ملف PDF، أقصى حجم ${MAX_UPLOAD_BYTES / 1024 / 1024} ميجا.`);
    }
    if (u.bytes.length > MAX_UPLOAD_BYTES) throw AppError.badRequest('FILE_TOO_LARGE', `أقصى حجم للملف ${MAX_UPLOAD_BYTES / 1024 / 1024} ميجا.`);
    const mime = u.mime as UploadType;
    if (!UPLOAD_TYPES.includes(mime) || !signatures[mime](u.bytes)) {
      throw AppError.badRequest('FILE_TYPE_NOT_ALLOWED', 'نوع الملف مش مقبول. ارفع صورة (JPG أو PNG أو WEBP) أو ملف PDF.');
    }
    return mime;
  }

  /** Stores the upload for the tenant inside the caller's transaction and returns the new file id. */
  async put(db: TenantClient, tenantId: string, purpose: FilePurpose, u: Upload, uploadedById: string | null, uploadedByType: ActorType = 'STAFF'): Promise<string> {
    const mime = this.validate(u);
    const id = randomUUID();
    const key = `${tenantId}/${id}`;
    const enc = this.cipher.encrypt(u.bytes, tenantScope(tenantId), id);
    const path = this.pathOf(key);
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const tmp = `${path}.${randomUUID()}.tmp`;
    await writeFile(tmp, enc.ciphertext, { mode: 0o600 });
    await rename(tmp, path);
    await db.storedFile.create({
      data: {
        id, tenantId, purpose, bucket: 'local', key,
        fileName: cleanName(u.fileName, `${purpose.toLowerCase()}.${extension[mime]}`, extension[mime]),
        mime, sizeBytes: BigInt(u.bytes.length), sha256: createHash('sha256').update(u.bytes).digest('hex'),
        encIv: enc.iv, encTag: enc.tag, uploadedByType, uploadedById,
      },
    });
    return id;
  }

  /** Reads and decrypts one of the tenant's files (RLS hides other tenants' rows). */
  async get(db: TenantClient, tenantId: string, fileId: string): Promise<{ bytes: Buffer; mime: string; fileName: string }> {
    const f = await db.storedFile.findUnique({ where: { id: fileId }, select: { key: true, mime: true, fileName: true, encIv: true, encTag: true, sha256: true, deletedAt: true, tenantId: true } });
    if (!f || f.deletedAt || f.tenantId !== tenantId) throw AppError.notFound();
    const bytes = this.cipher.decrypt(await readFile(this.pathOf(f.key)), tenantScope(tenantId), fileId, f.encIv, f.encTag);
    if (createHash('sha256').update(bytes).digest('hex') !== f.sha256) throw new Error(`stored file ${fileId} failed its checksum`);
    return { bytes, mime: f.mime, fileName: f.fileName };
  }

  /** Marks a file as replaced. The encrypted blob stays until a retention job purges it. */
  async retire(db: TenantClient, fileId: string): Promise<void> {
    await db.storedFile.update({ where: { id: fileId }, data: { deletedAt: new Date() } });
  }

  private pathOf(key: string): string {
    const p = resolve(this.root, key);
    if (!p.startsWith(`${this.root}/`)) throw new Error('file key escapes the storage directory');
    return p;
  }
}

/** A safe download name: no path parts or control characters, at most 120 characters, the right extension. */
function cleanName(raw: string | undefined, fallback: string, ext: string): string {
  let name = fallback;
  if (raw) {
    try {
      name = decodeURIComponent(raw);
    } catch {
      name = raw;
    }
  }
  name = name.split(/[\\/]/).pop()!.replace(/[\u0000-\u001f\u007f"<>|:*?]/g, '').trim().slice(0, 120);
  if (!name) name = fallback;
  return name.toLowerCase().endsWith(`.${ext}`) ? name : `${name.replace(/\.[^.]*$/, '')}.${ext}`;
}
