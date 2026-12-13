import type { Response } from 'express';

/** Sends a document we made as a download, never cached by shared caches, never sniffed or run by the browser. */
export function sendDocument(res: Response, bytes: Buffer, mime: string, fileName: string) {
  res.set({
    'Content-Type': mime,
    'Content-Length': String(bytes.length),
    'Content-Disposition': `attachment; filename="${fileName.replace(/[^A-Za-z0-9._-]/g, '')}"`,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
  });
  res.end(bytes);
}
