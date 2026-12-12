import { AppError } from '../../common/app-error.js';

/** Largest catalog file accepted, and how many data rows it may hold. */
export const CSV_MAX_BYTES = 2 * 1024 * 1024;
export const CSV_MAX_ROWS = 5000;
const MAX_COLUMNS = 60;

export type Encoding = 'utf-8' | 'utf-16le' | 'windows-1256';
export type Delimiter = ',' | ';' | '\t';

const xlsxHint = 'من Excel اختار Save As ونوع الملف CSV UTF-8، وارفع الملف الجديد.';

/**
 * Text of an uploaded CSV. Excel saves "CSV UTF-8" with a byte-order mark, plain "CSV" in the Windows code page
 * (Arabic Windows: windows-1256), and "Unicode text" as UTF-16; all three are read. Anything that is not text is refused.
 */
export function decodeCsv(bytes: Buffer): { text: string; encoding: Encoding } {
  if (!bytes.length) throw AppError.badRequest('IMPORT_FILE_INVALID', 'الملف فاضي.');
  if (bytes.length > CSV_MAX_BYTES) throw AppError.badRequest('IMPORT_FILE_INVALID', `الملف أكبر من ${CSV_MAX_BYTES / 1024 / 1024} ميجا. قسّمه على أكتر من ملف.`);
  if (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
    throw AppError.badRequest('IMPORT_FILE_INVALID', `ده ملف Excel مش CSV. ${xlsxHint}`);
  }
  let text: string;
  let encoding: Encoding;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    text = new TextDecoder('utf-16le').decode(bytes.subarray(2));
    encoding = 'utf-16le';
  } else {
    const body = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? bytes.subarray(3) : bytes;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(body);
      encoding = 'utf-8';
    } catch {
      text = new TextDecoder('windows-1256').decode(body);
      encoding = 'windows-1256';
    }
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000e-\u001f]/.test(text)) throw AppError.badRequest('IMPORT_FILE_INVALID', `الملف ده مش CSV. ${xlsxHint}`);
  return { text, encoding };
}

/** The separator of the header line: comma, semicolon (Excel in some languages) or tab, whichever it uses most outside quotes. */
export function detectDelimiter(text: string): Delimiter {
  const counts: Record<Delimiter, number> = { ',': 0, ';': 0, '\t': 0 };
  let quoted = false;
  for (const ch of text) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && (ch === '\n' || ch === '\r')) break;
    else if (!quoted && ch in counts) counts[ch as Delimiter]++;
  }
  return (Object.entries(counts) as [Delimiter, number][]).reduce((best, cur) => (cur[1] > best[1] ? cur : best))[0];
}

/**
 * Records of an RFC 4180 file: quoted fields may hold the separator, line breaks and doubled quotes.
 * Lines are not trimmed here; the caller decides what an empty record means.
 */
export function parseCsv(text: string, delimiter: Delimiter): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let i = 0;
  const endCell = () => {
    row.push(cell);
    cell = '';
    if (row.length > MAX_COLUMNS) throw AppError.badRequest('IMPORT_FILE_INVALID', `الملف فيه أكتر من ${MAX_COLUMNS} عمود.`);
  };
  const endRow = () => {
    endCell();
    rows.push(row);
    row = [];
    if (rows.length > CSV_MAX_ROWS + 1) throw AppError.badRequest('IMPORT_FILE_INVALID', `الملف فيه أكتر من ${CSV_MAX_ROWS} سطر. قسّمه على أكتر من ملف.`);
  };
  while (i < text.length) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        quoted = false;
      } else cell += ch;
      i++;
      continue;
    }
    if (ch === '"' && cell.trim() === '') {
      quoted = true;
      cell = '';
    } else if (ch === delimiter) endCell();
    else if (ch === '\r' || ch === '\n') {
      endRow();
      if (ch === '\r' && text[i + 1] === '\n') i++;
    } else cell += ch;
    i++;
  }
  if (quoted) throw AppError.badRequest('IMPORT_FILE_INVALID', 'فيه علامة تنصيص (") مفتوحة ومتقفلتش في الملف.');
  if (cell !== '' || row.length) endRow();
  return rows;
}

/** Arabic-Indic and Persian digits become Latin ones; the Arabic decimal and thousands marks become "." and ",". */
export const latinDigits = (s: string): string =>
  s
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/٫/g, '.')
    .replace(/٬/g, ',');

/** A cell as typed: trimmed, without the apostrophe that spreadsheet exports put before text starting with = + - @. */
export const cleanCell = (s: string | undefined): string => {
  const v = (s ?? '').replace(/ /g, ' ').trim();
  return /^'[=+\-@]/.test(v) ? v.slice(1) : v;
};

/** Header text compared loosely: case, spaces, underscores and the common Arabic spelling variants do not matter. */
export const headerKey = (s: string): string =>
  cleanCell(s)
    .replace(/^﻿/, '')
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[ً-ْـ]/g, '') // tashkeel and tatweel
    .replace(/[\s_\-:().]+/g, ' ')
    .trim();
