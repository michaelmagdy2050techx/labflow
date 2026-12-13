import QRCode from 'qrcode';
import type { LoadedReport } from '../lims/report-data.js';
import { patientCopy } from '../lims/report-data.js';
import { esc } from './pdf-renderer.service.js';

type Flag = 'NORMAL' | 'LOW' | 'HIGH' | 'CRITICAL_LOW' | 'CRITICAL_HIGH' | 'ABNORMAL';
const mark: Partial<Record<Flag, string>> = { LOW: 'L', HIGH: 'H', CRITICAL_LOW: 'LL', CRITICAL_HIGH: 'HH', ABNORMAL: '*' };
const sexLabel = { MALE: 'ذكر', FEMALE: 'أنثى' } as const;

export interface ReportExtras {
  timeZone: string;
  /** the lab's logo as a data: URL (png, jpeg or webp), when it uploaded one */
  logo: string | null;
  /** the lab's own text at the bottom of every report */
  footerAr: string | null;
  /** the lab's colour (#rrggbb) for the line under the header and the lab's name; null: black */
  color?: string | null;
  /** where the QR sends the reader: this lab's report check page */
  verifyUrl: string;
}

const date = (d: Date | string | null | undefined, timeZone: string) =>
  d ? new Date(d).toLocaleString('ar-EG-u-nu-latn', { timeZone, day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—';

/** Age on a given day, as printed: years from 2, months under 2 years, days under a month. */
export function ageAt(birthDate: string | null, at: Date): string {
  if (!birthDate) return '—';
  const [by, bm, bd] = birthDate.split('-').map(Number) as [number, number, number];
  const y = at.getUTCFullYear(), m = at.getUTCMonth() + 1, d = at.getUTCDate();
  let years = y - by;
  if (m < bm || (m === bm && d < bd)) years--;
  if (years >= 2) return `${years} سنة`;
  const months = (y - by) * 12 + m - bm - (d < bd ? 1 : 0);
  if (months >= 1) return `${months} ${months <= 10 ? 'شهور' : 'شهر'}`;
  return `${Math.max(0, Math.floor((at.getTime() - Date.UTC(by, bm - 1, bd)) / 86_400_000))} يوم`;
}

/**
 * The report as a printable A4 document. The same content as the report screen and the patient's copy:
 * nothing about the lab's internal workflow. Every value is escaped; the QR is made here from our own URL.
 */
export async function reportHtml(r: LoadedReport, x: ReportExtras, fontCss: string): Promise<string> {
  const c = patientCopy(r);
  const tz = x.timeZone;
  const qr = await QRCode.toString(x.verifyUrl, { type: 'svg', margin: 0, errorCorrectionLevel: 'M' });
  const tint = x.color && /^#[0-9a-f]{6}$/.test(x.color) ? x.color : '#111';
  const groups = new Map<string, typeof c.results>();
  for (const row of c.results) {
    const k = row.test.category?.nameAr ?? 'تحاليل أخرى';
    groups.set(k, [...(groups.get(k) ?? []), row]);
  }
  const ageDay = c.order.collectedAt ?? c.report.releasedAt ?? c.order.createdAt;
  const cell = (label: string, value: string) => `<div><dt>${esc(label)}</dt><dd>${value}</dd></div>`;
  const ltr = (v: string | number | null | undefined) => `<bdi dir="ltr">${esc(v)}</bdi>`;

  const sections = [...groups.entries()]
    .map(
      ([cat, rows]) => `
    <section>
      <h2>${esc(cat)}</h2>
      <table>
        <colgroup><col style="width:40%"><col style="width:22%"><col style="width:13%"><col style="width:25%"></colgroup>
        <thead><tr><th>التحليل</th><th>النتيجة</th><th>الوحدة</th><th>القيم المرجعية</th></tr></thead>
        <tbody>
          ${rows
            .map((row) => {
              const abnormal = row.flag && row.flag !== 'NORMAL';
              const m = row.flag ? mark[row.flag as Flag] : undefined;
              return `<tr>
              <td>${esc(row.test.nameAr)}<span class="en" dir="ltr">${esc(row.test.nameEn)}</span>${row.comment ? `<span class="note">ملاحظة: ${esc(row.comment)}</span>` : ''}</td>
              <td class="val"><bdi dir="ltr" class="${abnormal ? 'abn' : ''}">${esc(row.value)}</bdi>${m ? `<span class="mark" dir="ltr">${esc(m)}</span>` : ''}${row.status === 'AMENDED' ? '<span class="amended">(معدّلة)</span>' : ''}</td>
              <td dir="ltr" class="unit">${esc(row.unit ?? '')}</td>
              <td>${ltr(row.refText ?? '—')}</td>
            </tr>`;
            })
            .join('')}
        </tbody>
      </table>
    </section>`,
    )
    .join('');

  return `<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>${esc(c.lab.nameAr)} ${esc(c.order.orderNo)}</title>
<style>
${fontCss}
*{box-sizing:border-box}
html,body{margin:0;padding:0}
body{font-family:Cairo,sans-serif;font-size:9.5pt;line-height:1.45;color:#111;-webkit-print-color-adjust:exact}
bdi{unicode-bidi:isolate}
header{display:flex;justify-content:space-between;align-items:flex-start;gap:12pt;border-bottom:1.5pt solid ${tint};padding-bottom:8pt}
.brand{display:flex;align-items:center;gap:10pt}
.brand img{max-height:48pt;max-width:120pt;object-fit:contain}
h1{font-size:15pt;margin:0;line-height:1.25;color:${tint}}
.en{display:block;font-size:7.5pt;color:#555;text-align:right}
.branch{text-align:left;font-size:8pt;direction:rtl}
.branch p{margin:0;text-align:end}
dl{display:grid;grid-template-columns:repeat(4,1fr);gap:4pt 14pt;margin:0;padding:8pt 0;border-bottom:.75pt solid #bbb;font-size:8.5pt}
dt{color:#666}
dd{margin:0;font-weight:700}
.notice{margin:8pt 0 0;border:.75pt solid #b45309;border-radius:3pt;padding:5pt 8pt;font-size:8.5pt}
.partial{margin:8pt 0 0;font-size:8.5pt;color:#444}
section{margin-top:12pt}
h2{font-size:10pt;margin:0 0 2pt;border-bottom:.75pt solid #111}
table{width:100%;border-collapse:collapse;font-size:8.5pt;table-layout:fixed}
thead{display:table-header-group}
th{text-align:start;font-weight:400;color:#666;padding:3pt 0}
td{padding:4pt 0;border-top:.5pt solid #ddd;vertical-align:top}
tr{break-inside:avoid}
.val{font-weight:700}
.abn{text-decoration:underline}
.mark{display:inline-block;margin:0 6pt}
.amended{font-weight:400;font-size:7.5pt;margin-inline-start:4pt}
.unit{text-align:right}
.note{display:block;font-size:7.5pt}
footer{margin-top:18pt;border-top:.75pt solid #bbb;padding-top:8pt;display:flex;justify-content:space-between;align-items:flex-end;gap:14pt;font-size:8pt;break-inside:avoid}
footer p{margin:0 0 4pt}
.muted{color:#555}
.code{font-family:Cairo,monospace;font-weight:700;letter-spacing:.5pt}
.qr{width:64pt;height:64pt;flex-shrink:0}
.qr svg{width:100%;height:100%}
.labnote{margin-top:6pt;white-space:pre-line}
</style></head>
<body>
<header>
  <div class="brand">
    ${x.logo ? `<img src="${esc(x.logo)}" alt="">` : ''}
    <div><h1>${esc(c.lab.nameAr)}</h1><span class="en" dir="ltr">${esc(c.lab.nameEn)}</span></div>
  </div>
  <div class="branch">
    <p>${esc(c.branch.nameAr)}</p>
    <p>${esc(c.branch.addressAr)}</p>
    ${c.branch.phone ? `<p>${ltr(c.branch.phone)}</p>` : ''}
  </div>
</header>
<dl>
  ${cell('المريض', esc(c.patient.fullNameAr))}
  ${cell('رقم المريض', ltr(c.patient.patientNo))}
  ${cell('النوع والسن', `${c.patient.sex ? sexLabel[c.patient.sex] : '—'} ، ${esc(ageAt(c.patient.birthDate, new Date(ageDay)))}`)}
  ${cell('رقم الطلب', ltr(c.order.orderNo))}
  ${cell('التسجيل', esc(date(c.order.createdAt, tz)))}
  ${cell('سحب العينة', esc(date(c.order.collectedAt, tz)))}
  ${cell('إصدار التقرير', esc(date(c.report.releasedAt, tz)))}
  ${cell('نسخة التقرير', `${ltr(c.report.version)}${c.report.status === 'AMENDED' ? ' (معدّلة)' : ''}`)}
  ${c.order.referredBy ? cell('محوّل من', `د. ${esc(c.order.referredBy.fullNameAr)}`) : ''}
</dl>
${c.report.status === 'AMENDED' ? `<p class="notice">النسخة دي بتلغي اللي قبلها. سبب التعديل: ${esc(c.report.amendmentReason)}</p>` : ''}
${c.order.complete ? '' : '<p class="partial">تقرير جزئي: باقي نتايج الطلب لسه بتتعمل.</p>'}
${sections}
<footer>
  <div>
    <p>H مرتفع ، L منخفض ، HH / LL قيمة حرجة ، * غير طبيعي. القيم المرجعية حسب نوع المريض وسنه وقت سحب العينة.</p>
    ${c.approvedBy.length ? `<p>اعتمد النتايج: ${esc(c.approvedBy.join('، '))}</p>` : ''}
    <p>كود التحقق: <bdi dir="ltr" class="code">${esc(c.report.verificationCode)}</bdi></p>
    <p class="muted">امسح الكود أو افتح صفحة "التحقق من تقرير" على موقع المعمل واكتبه، عشان تتأكد إن التقرير ده أصلي وإنه آخر نسخة.</p>
    ${x.footerAr ? `<p class="labnote">${esc(x.footerAr)}</p>` : ''}
  </div>
  <div class="qr" role="img" aria-label="QR">${qr}</div>
</footer>
</body></html>`;
}

/** Page numbers at the bottom of every page (Latin only: the footer cannot use the document's font). */
export function pageFooter(orderNo: string, version: number): string {
  return `<div style="width:100%;font-family:sans-serif;font-size:7px;color:#666;padding:0 14mm;display:flex;justify-content:space-between">
<span>${esc(orderNo)} / v${version}</span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>`;
}
