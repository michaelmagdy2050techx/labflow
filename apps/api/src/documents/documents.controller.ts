import { Body, Controller, Get, Param, ParseUUIDPipe, Put, Query, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffPrincipal } from '../auth/auth.types.js';
import { CurrentStaff } from '../auth/guards.js';
import { AppError } from '../common/app-error.js';
import { publicHost } from '../common/public-host.js';
import { Meta, type RequestMeta } from '../common/request-meta.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { TenantDb } from '../database/tenant-db.service.js';
import { labClock } from '../finance/numbering.js';
import { canSeeOrder } from '../lims/lifecycle.js';
import { loadReport } from '../lims/report-data.js';
import { CurrentAccess, RequirePermission } from '../rbac/permission.guard.js';
import { type Access, can } from '../rbac/rbac.service.js';
import { TenantRoute } from '../tenancy/surface.js';
import { capLabel, LABEL_KEY, LABEL_SIZES, labelDots, labelPageMm, LabelSettings, labelSettings, labelsHtml, type LabelTube, zplLabel } from './labels.js';
import { PdfRenderer } from './pdf-renderer.service.js';
import { ReportPdfService } from './report-pdf.service.js';
import { sendDocument } from './send.js';

const LabelQuery = z.strictObject({ specimenId: z.uuid().optional() });

/** Files staff download: the released report as PDF, and tube labels as PDF or as ZPL for thermal printers. */
@ApiTags('documents')
@TenantRoute()
@Controller('v1')
export class DocumentsController {
  constructor(
    private readonly db: TenantDb,
    private readonly reports: ReportPdfService,
    private readonly renderer: PdfRenderer,
    private readonly audit: AuditService,
  ) {}

  /** The current report version as PDF; who may open the report on screen may download it. */
  @Get('orders/:id/report/pdf')
  @RequirePermission('orders.read')
  async reportPdf(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Req() req: Request, @Res() res: Response, @Meta() meta: RequestMeta) {
    const pdf = await this.reports.download(
      p.tenantId,
      publicHost(req),
      { type: 'STAFF', id: p.userId },
      async (db) => {
        const o = await db.order.findUnique({ where: { id }, select: { branchId: true } });
        if (!o || !can(a, 'orders.read', o.branchId) || !(can(a, 'reports.read', o.branchId) || can(a, 'reports.manage', o.branchId))) throw AppError.notFound();
        return loadReport(db, id);
      },
      (db, r) => this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'report.download', entityType: 'Report', entityId: r.report.id, metadata: { version: r.report.version }, meta }, db),
    );
    sendDocument(res, pdf.bytes, 'application/pdf', pdf.fileName);
  }

  @Get('orders/:id/labels/pdf')
  @RequirePermission('specimens.labels')
  async labelsPdf(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Query(new ZodPipe(LabelQuery)) q: z.output<typeof LabelQuery>, @Res() res: Response, @Meta() meta: RequestMeta) {
    const { tubes, settings, orderNo } = await this.tubes(p, a, id, q.specimenId, 'pdf', meta);
    const [html] = labelsHtml(tubes, settings, this.renderer.fontCss(), 'pdf');
    const bytes = await this.renderer.pdf(html!, labelPageMm(settings));
    sendDocument(res, bytes, 'application/pdf', `labels-${orderNo}.pdf`);
  }

  /** ZPL II for Zebra-compatible printers: send the file to the printer as is (raw / port 9100 / the driver's "send file"). */
  @Get('orders/:id/labels/zpl')
  @RequirePermission('specimens.labels')
  async labelsZpl(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Query(new ZodPipe(LabelQuery)) q: z.output<typeof LabelQuery>, @Res() res: Response, @Meta() meta: RequestMeta) {
    const { tubes, settings, orderNo } = await this.tubes(p, a, id, q.specimenId, 'zpl', meta);
    const pages = labelsHtml(tubes, settings, this.renderer.fontCss(), 'zpl');
    const { width, height } = labelDots(settings);
    const out: string[] = [];
    for (const [i, html] of pages.entries()) out.push(zplLabel(await this.renderer.png(html, width, height), tubes[i]!.barcode, settings));
    sendDocument(res, Buffer.from(`${out.join('\n')}\n`, 'utf8'), 'application/octet-stream', `labels-${orderNo}.zpl`);
  }

  @Get('lab/label-settings')
  @RequirePermission('specimens.read', 'specimens.labels', 'settings.manage')
  async getLabelSettings(@CurrentStaff() p: StaffPrincipal) {
    return { ...(await this.db.read(p.tenantId, (db) => labelSettings(db))), sizes: LABEL_SIZES };
  }

  @Put('lab/label-settings')
  @RequirePermission('settings.manage')
  async putLabelSettings(@CurrentStaff() p: StaffPrincipal, @Body(new ZodPipe(LabelSettings)) b: LabelSettings, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      await db.tenantSetting.upsert({ where: { tenantId_key: { tenantId: p.tenantId, key: LABEL_KEY } }, create: { tenantId: p.tenantId, key: LABEL_KEY, value: b }, update: { value: b } });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'settings.labels', entityType: 'TenantSetting', entityId: null, metadata: b, meta }, db);
      return { ...b, sizes: LABEL_SIZES };
    });
  }

  /** The order's tubes to label (rejected ones never get a label), or the one asked for; the print is audited. */
  private tubes(p: StaffPrincipal, a: Access, orderId: string, specimenId: string | undefined, format: 'pdf' | 'zpl', meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      const o = await db.order.findUnique({ where: { id: orderId }, select: { id: true, orderNo: true, branchId: true, patient: { select: { patientNo: true, fullNameAr: true } } } });
      if (!o || !(await canSeeOrder(db, a, 'specimens.labels', o))) throw AppError.notFound();
      const rows = await db.specimen.findMany({
        where: { orderId, status: { not: 'REJECTED' }, ...(specimenId ? { id: specimenId } : {}) },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true, barcode: true, createdAt: true,
          specimenType: { select: { nameAr: true } },
          containerType: { select: { capColor: true } },
          orderItems: { where: { status: { not: 'CANCELLED' } }, select: { test: { select: { code: true } } } },
        },
      });
      if (!rows.length) throw AppError.notFound('NO_TUBES', specimenId ? 'الأنبوبة دي مش موجودة أو مرفوضة.' : 'لسه مفيش أنابيب متجهزة للطلب ده.');
      const { timeZone } = await labClock(db);
      const when = (d: Date) => d.toLocaleString('en-GB', { timeZone, day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).replace(',', '');
      const tubes: LabelTube[] = rows.map((s) => ({
        barcode: s.barcode,
        patientNo: o.patient.patientNo,
        patientName: o.patient.fullNameAr,
        specimen: s.specimenType.nameAr,
        cap: capLabel(s.containerType?.capColor),
        tests: s.orderItems.map((i) => i.test?.code).filter(Boolean).join(' '),
        when: when(s.createdAt),
      }));
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'specimen.labels_print', entityType: 'Order', entityId: orderId, metadata: { format, tubes: rows.map((r) => r.barcode) }, meta }, db);
      return { tubes, settings: await labelSettings(db), orderNo: o.orderNo };
    });
  }
}
