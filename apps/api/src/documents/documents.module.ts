import { Global, Module } from '@nestjs/common';
import { FileStore } from '../files/file-store.service.js';
import { DocumentsController } from './documents.controller.js';
import { PdfRenderer } from './pdf-renderer.service.js';
import { ReportPdfService } from './report-pdf.service.js';

/** PDF reports and labels, made on this server by a headless browser with no network and no scripts. */
@Global()
@Module({ controllers: [DocumentsController], providers: [PdfRenderer, ReportPdfService, FileStore], exports: [PdfRenderer, ReportPdfService] })
export class DocumentsModule {}
