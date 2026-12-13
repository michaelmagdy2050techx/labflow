import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { type Browser, type BrowserContext, chromium } from 'playwright-core';
import type { Env } from '../config/env.js';
import { InjectEnv } from '../config/config.module.js';

const require = createRequire(import.meta.url);

/** Cairo (SIL Open Font License), embedded in every document so nothing is fetched and the text looks the same everywhere. */
function fontFaces(): string {
  const face = (subset: string, weight: number, range: string) => {
    const file = require.resolve(`@fontsource/cairo/files/cairo-${subset}-${weight}-normal.woff2`);
    const data = readFileSync(file).toString('base64');
    return `@font-face{font-family:Cairo;font-style:normal;font-weight:${weight};src:url(data:font/woff2;base64,${data}) format('woff2');unicode-range:${range};}`;
  };
  const arabic = 'U+0600-06FF,U+0750-077F,U+0870-088E,U+0890-0891,U+0898-08E1,U+08E3-08FF,U+200C-200E,U+2010-2011,U+204F,U+2E41,U+FB50-FDFF,U+FE70-FE74,U+FE76-FEFC';
  const latin = 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD';
  return [400, 700].flatMap((w) => [face('arabic', w, arabic), face('latin', w, latin)]).join('');
}

export type PdfPage = { format: 'A4'; margin: { top: string; bottom: string; left: string; right: string }; footer?: string } | { widthMm: number; heightMm: number };

const RENDER_TIMEOUT_MS = 20_000;
const MAX_PARALLEL = 2;

/**
 * Turns HTML we build ourselves into PDF (reports, labels) or a picture (labels for thermal printers), with a
 * headless Chromium. Each document gets a fresh context with JavaScript off and every network request
 * refused: the HTML carries its fonts and images inline, so nothing leaves the server and nothing in the
 * data can run. One browser is shared and started on first use; at most two documents render at a time.
 */
@Injectable()
export class PdfRenderer implements OnModuleDestroy {
  private readonly log = new Logger(PdfRenderer.name);
  private browser: Promise<Browser> | null = null;
  private running = 0;
  private readonly waiting: (() => void)[] = [];
  private fonts: string | null = null;

  constructor(@InjectEnv() private readonly env: Env) {}

  /** The @font-face rules to put in a document's <style>. */
  fontCss(): string {
    this.fonts ??= fontFaces();
    return this.fonts;
  }

  async pdf(html: string, page: PdfPage): Promise<Buffer> {
    return this.withContext({ width: 794, height: 1123 }, 1, async (ctx) => {
      const p = await ctx.newPage();
      await p.setContent(html, { waitUntil: 'load', timeout: RENDER_TIMEOUT_MS });
      if ('format' in page) {
        return p.pdf({
          format: page.format, margin: page.margin, printBackground: true, preferCSSPageSize: false,
          displayHeaderFooter: !!page.footer, headerTemplate: '<span></span>', footerTemplate: page.footer ?? '<span></span>',
        });
      }
      return p.pdf({ width: `${page.widthMm}mm`, height: `${page.heightMm}mm`, margin: { top: '0', bottom: '0', left: '0', right: '0' }, printBackground: true });
    });
  }

  /** A PNG of the page at exactly width × height pixels (one pixel per printer dot when the HTML is laid out so). */
  async png(html: string, width: number, height: number): Promise<Buffer> {
    return this.withContext({ width, height }, 1, async (ctx) => {
      const p = await ctx.newPage();
      await p.setContent(html, { waitUntil: 'load', timeout: RENDER_TIMEOUT_MS });
      return p.screenshot({ type: 'png', clip: { x: 0, y: 0, width, height }, animations: 'disabled', timeout: RENDER_TIMEOUT_MS });
    });
  }

  async onModuleDestroy() {
    const b = this.browser;
    this.browser = null;
    if (b) await (await b.catch(() => null))?.close().catch(() => undefined);
  }

  private async withContext<T>(viewport: { width: number; height: number }, scale: number, fn: (ctx: BrowserContext) => Promise<T>): Promise<T> {
    await this.slot();
    let ctx: BrowserContext | null = null;
    try {
      const browser = await this.launch();
      ctx = await browser.newContext({ javaScriptEnabled: false, offline: true, viewport, deviceScaleFactor: scale, locale: 'ar-EG' });
      await ctx.route('**/*', (r) => r.abort());
      return await fn(ctx);
    } finally {
      await ctx?.close().catch(() => undefined);
      this.release();
    }
  }

  private launch(): Promise<Browser> {
    if (!this.browser) {
      const executablePath = this.env.PDF_BROWSER_PATH || undefined;
      this.browser = chromium.launch({ executablePath, headless: true, args: ['--disable-dev-shm-usage', '--font-render-hinting=none'] }).then((b) => {
        b.on('disconnected', () => {
          this.log.warn('PDF browser closed; it will start again on the next document');
          this.browser = null;
        });
        return b;
      });
      this.browser.catch((e: unknown) => {
        this.log.error(`PDF browser failed to start: ${e instanceof Error ? e.message : String(e)}`);
        this.browser = null;
      });
    }
    return this.browser;
  }

  private slot(): Promise<void> {
    if (this.running < MAX_PARALLEL) {
      this.running++;
      return Promise.resolve();
    }
    return new Promise((resolve) => this.waiting.push(() => resolve()));
  }

  private release() {
    const next = this.waiting.shift();
    if (next) next();
    else this.running--;
  }
}

/** Escapes text for HTML content and attribute values. */
export function esc(v: string | number | null | undefined): string {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
