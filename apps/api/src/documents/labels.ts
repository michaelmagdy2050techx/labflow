import bwipjs from 'bwip-js';
import { PNG } from 'pngjs';
import { z } from 'zod';
import type { TenantClient } from '../database/tenant-db.service.js';
import { esc } from './pdf-renderer.service.js';

export const LABEL_KEY = 'labels.printer';

/** Common roll sizes (width × height, mm) and thermal printer resolutions. */
export const LABEL_SIZES = ['50x25', '38x25', '57x32'] as const;
export const LabelSettings = z.strictObject({
  size: z.enum(LABEL_SIZES),
  dpi: z.union([z.literal(203), z.literal(300)]),
});
export type LabelSettings = z.output<typeof LabelSettings>;
const DEFAULTS: LabelSettings = { size: '50x25', dpi: 203 };

export async function labelSettings(db: TenantClient): Promise<LabelSettings> {
  const s = await db.tenantSetting.findFirst({ where: { key: LABEL_KEY }, select: { value: true } });
  const parsed = LabelSettings.safeParse(s?.value);
  return parsed.success ? parsed.data : DEFAULTS;
}

export interface LabelTube {
  barcode: string;
  patientNo: string;
  patientName: string;
  specimen: string;
  cap: string | null;
  tests: string;
  /** "13/12/26 14:05", in the lab's time zone */
  when: string;
}

const capAr: Record<string, string> = { lavender: 'بنفسجي', red: 'أحمر', gold: 'أصفر/ذهبي', sky: 'أزرق فاتح', grey: 'رمادي', green: 'أخضر' };
export const capLabel = (c: string | null | undefined) => (c ? (capAr[c] ?? null) : null);

const mm = (size: LabelSettings['size']) => size.split('x').map(Number) as [number, number];

/** Where things sit on a label of the given size, in mm. */
function layout(size: LabelSettings['size']) {
  const [w, h] = mm(size);
  const pad = 1.5;
  const top = 3.4; // name row
  const bottom = 6; // two rows under the barcode
  return { w, h, pad, top, barcodeTop: pad + top, barcodeH: h - 2 * pad - top - bottom };
}

/** Code 128 drawn as SVG (vector, so it stays sharp at any printer resolution). */
function barcodeSvg(text: string): string {
  return bwipjs.toSVG({ bcid: 'code128', text, height: 8, includetext: false, paddingwidth: 0, paddingheight: 0 });
}

/**
 * Labels as HTML: one page per tube. For PDF the barcode is drawn in; for ZPL it is left out (the printer
 * draws it itself, sharper) and the page is scaled so one CSS pixel is one printer dot.
 */
export function labelsHtml(tubes: LabelTube[], s: LabelSettings, fontCss: string, mode: 'pdf' | 'zpl'): string[] {
  const L = layout(s.size);
  const zoom = mode === 'zpl' ? s.dpi / 96 : 1;
  const style = `
${fontCss}
*{box-sizing:border-box;margin:0;padding:0}
html,body{background:#fff;color:#000}
body{font-family:Cairo,sans-serif;zoom:${zoom};-webkit-font-smoothing:none}
.l{width:${L.w}mm;height:${L.h}mm;padding:${L.pad}mm;display:flex;flex-direction:column;overflow:hidden;page-break-after:always;direction:rtl}
.r{display:flex;justify-content:space-between;gap:1mm;white-space:nowrap}
.t{height:${L.top}mm;font-size:7.5pt;line-height:${L.top}mm}
.t b{overflow:hidden;text-overflow:ellipsis}
.bc{height:${L.barcodeH}mm;display:flex;justify-content:center;align-items:stretch}
.bc svg{height:100%;width:auto;max-width:100%}
.m{font-size:7pt;line-height:3.2mm;margin-top:.3mm}
.m span,.s span{overflow:hidden;text-overflow:ellipsis}
.s{font-size:6pt;line-height:2.6mm}
.code{font-weight:700;letter-spacing:.3pt;direction:ltr}
`;
  const one = (t: LabelTube) => `<div class="l">
  <div class="r t"><b>${esc(t.patientName)}</b><bdi dir="ltr">${esc(t.patientNo)}</bdi></div>
  <div class="bc">${mode === 'pdf' ? barcodeSvg(t.barcode) : ''}</div>
  <div class="r m"><bdi class="code">${esc(t.barcode)}</bdi><span>${esc(t.specimen)}${t.cap ? ` ، ${esc(t.cap)}` : ''}</span></div>
  <div class="r s"><bdi dir="ltr"><span>${esc(t.tests)}</span></bdi><bdi dir="ltr">${esc(t.when)}</bdi></div>
</div>`;
  const doc = (body: string) => `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><style>${style}</style></head><body>${body}</body></html>`;
  return mode === 'pdf' ? [doc(tubes.map(one).join(''))] : tubes.map((t) => doc(one(t)));
}

export function labelPageMm(s: LabelSettings) {
  const [widthMm, heightMm] = mm(s.size);
  return { widthMm, heightMm };
}

export function labelDots(s: LabelSettings) {
  const [w, h] = mm(s.size);
  return { width: Math.round((w * s.dpi) / 25.4), height: Math.round((h * s.dpi) / 25.4) };
}

/** Modules in a Code 128 symbol as Zebra's automatic mode encodes it (subset C for an even run of digits). */
function code128Modules(text: string): number {
  const symbols = /^\d+$/.test(text) && text.length % 2 === 0 ? text.length / 2 : text.length;
  return 11 * (symbols + 2) + 13;
}

/** Only characters that cannot end or alter a ZPL field. Our barcodes are digits. */
const ZPL_SAFE = /^[0-9A-Z-]{1,40}$/;

/**
 * One ZPL label: the printed text as a 1-bit picture (so Arabic prints right on any Zebra-compatible
 * printer, no fonts needed on the printer), the barcode as a native ^BC field at whole printer dots.
 */
export function zplLabel(png: Buffer, barcode: string, s: LabelSettings): string {
  if (!ZPL_SAFE.test(barcode)) throw new Error('barcode not printable in ZPL');
  const img = PNG.sync.read(png);
  const bytesPerRow = Math.ceil(img.width / 8);
  const rows: string[] = [];
  for (let y = 0; y < img.height; y++) {
    const row = Buffer.alloc(bytesPerRow);
    for (let x = 0; x < img.width; x++) {
      const i = (y * img.width + x) * 4;
      const lum = 0.299 * img.data[i]! + 0.587 * img.data[i + 1]! + 0.114 * img.data[i + 2]!;
      if (img.data[i + 3]! > 0 && lum < 140) row[x >> 3]! |= 0x80 >> (x & 7);
    }
    rows.push(row.toString('hex').toUpperCase());
  }
  const total = bytesPerRow * img.height;
  const L = layout(s.size);
  const dot = (v: number) => Math.round((v * s.dpi) / 25.4);
  const { width } = labelDots(s);
  let module = s.dpi >= 300 ? 3 : 2;
  const fits = (m: number) => code128Modules(barcode) * m <= width - dot(2 * L.pad);
  while (module > 1 && !fits(module)) module--;
  const bw = code128Modules(barcode) * module;
  return [
    '^XA',
    `^PW${width}`,
    `^LL${img.height}`,
    '^LH0,0',
    `^FO0,0^GFA,${total},${total},${bytesPerRow},${rows.join('')}^FS`,
    `^FO${Math.max(0, Math.round((width - bw) / 2))},${dot(L.barcodeTop)}^BY${module}^BCN,${dot(L.barcodeH)},N,N,N,A^FD${barcode}^FS`,
    '^PQ1',
    '^XZ',
  ].join('\n');
}
