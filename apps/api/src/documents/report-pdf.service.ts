import { Injectable } from '@nestjs/common';
import { AppError } from '../common/app-error.js';
import type { Env } from '../config/env.js';
import { InjectEnv } from '../config/config.module.js';
import { type TenantClient, TenantDb } from '../database/tenant-db.service.js';
import { FileStore } from '../files/file-store.service.js';
import type { ActorType } from '../generated/prisma/client.js';
import type { LoadedReport } from '../lims/report-data.js';
import { PdfRenderer } from './pdf-renderer.service.js';
import { pageFooter, reportHtml } from './report-html.js';

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

export interface ReportPdf {
  bytes: Buffer;
  fileName: string;
  reportId: string;
}

/**
 * The PDF of a released report version. Made once, the first time anyone downloads it, and kept (encrypted,
 * like every lab file) as the record of what was issued: later downloads of that version get the same bytes.
 * A new release or an amendment is a new version, so a kept file never goes stale.
 */
@Injectable()
export class ReportPdfService {
  constructor(
    private readonly db: TenantDb,
    private readonly files: FileStore,
    private readonly renderer: PdfRenderer,
    @InjectEnv() private readonly env: Env,
  ) {}

  /**
   * `load` finds the report the caller may see (null: not found) inside the transaction; `record` writes the
   * audit row for this download. `host` is the lab's host the QR points to.
   */
  async download(
    tenantId: string,
    host: string,
    by: { type: ActorType; id: string | null },
    load: (db: TenantClient) => Promise<LoadedReport | null>,
    record: (db: TenantClient, r: LoadedReport) => Promise<void>,
  ): Promise<ReportPdf> {
    const first = await this.db.tx(tenantId, async (db) => {
      const r = await load(db);
      if (!r) throw AppError.notFound('REPORT_NONE', 'لسه مفيش نتايج اتصدرت للطلب ده.');
      const kept = await db.report.findUniqueOrThrow({ where: { id: r.report.id }, select: { fileId: true } });
      if (kept.fileId) {
        const f = await this.files.get(db, tenantId, kept.fileId);
        await record(db, r);
        return { r, bytes: f.bytes };
      }
      return { r, bytes: null, extras: await this.extras(db, tenantId) };
    });
    const name = fileName(first.r);
    if (first.bytes) return { bytes: first.bytes, fileName: name, reportId: first.r.report.id };

    const proto = this.env.COOKIE_SECURE ? 'https' : 'http';
    const html = await reportHtml(first.r, { ...first.extras!, verifyUrl: `${proto}://${host}/verify?code=${first.r.report.verificationCode}` }, this.renderer.fontCss());
    const made = await this.renderer.pdf(html, {
      format: 'A4',
      margin: { top: '14mm', bottom: '16mm', left: '14mm', right: '14mm' },
      footer: pageFooter(first.r.order.orderNo, first.r.report.version),
    });

    const bytes = await this.db.tx(tenantId, async (db) => {
      await db.$queryRaw`SELECT 1 FROM "Report" WHERE "id" = ${first.r.report.id}::uuid FOR UPDATE`;
      const kept = await db.report.findUniqueOrThrow({ where: { id: first.r.report.id }, select: { fileId: true } });
      let out = made;
      if (kept.fileId) {
        out = (await this.files.get(db, tenantId, kept.fileId)).bytes; // someone else made it meanwhile: theirs is the record
      } else {
        const fileId = await this.files.put(db, tenantId, 'RESULT_REPORT', { bytes: made, mime: 'application/pdf', fileName: name }, by.id, by.type);
        await db.report.update({ where: { id: first.r.report.id }, data: { fileId } });
      }
      await record(db, first.r);
      return out;
    });
    return { bytes, fileName: name, reportId: first.r.report.id };
  }

  private async extras(db: TenantClient, tenantId: string) {
    const t = await db.tenant.findFirstOrThrow({ select: { timezone: true, tenantBrandings: { select: { logoFileId: true, reportFooterAr: true, primaryColor: true } } } });
    const b = t.tenantBrandings[0];
    let logo: string | null = null;
    if (b?.logoFileId) {
      const f = await this.files.get(db, tenantId, b.logoFileId).catch(() => null);
      if (f && IMAGE_TYPES.includes(f.mime)) logo = `data:${f.mime};base64,${f.bytes.toString('base64')}`;
    }
    const color = b?.primaryColor && /^#[0-9a-f]{6}$/.test(b.primaryColor) ? b.primaryColor : null;
    return { timeZone: t.timezone, logo, footerAr: b?.reportFooterAr?.trim() || null, color };
  }
}

/** report-ORD-2612-00001-v2.pdf */
export const fileName = (r: LoadedReport) => `report-${r.order.orderNo}-v${r.report.version}.pdf`.replace(/[^A-Za-z0-9._-]/g, '');
