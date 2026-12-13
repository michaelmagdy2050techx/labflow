"use client";

import QRCode from "qrcode";
import { type ReactNode, useEffect, useState } from "react";
import { ageText, drName, fmtDate, flagLabel, type ResultFlag, sexLabel, type Sex } from "../model";

/** The printed report: the same for staff and for the patient (the patient's copy carries no internal workflow). */
export interface ReportData {
  lab: { nameAr: string; nameEn: string };
  branch: { nameAr: string; nameEn: string; addressAr: string; phone: string | null };
  order: { id: string; orderNo: string; createdAt: string; collectedAt: string | null; complete: boolean; referredBy?: { fullNameAr: string; fullNameEn: string | null } | null };
  patient: { patientNo: string; fullNameAr: string; fullNameEn: string | null; sex: Sex | null; birthDate: string | null };
  report: { version: number; status: "FINAL" | "AMENDED"; verificationCode: string; releasedAt: string; amendmentReason: string | null };
  approvedBy: string[];
  results: {
    id: string;
    status: "RELEASED" | "AMENDED";
    value: string | null;
    unit: string | null;
    flag: ResultFlag | null;
    refText: string | null;
    comment: string | null;
    test: { code: string; nameAr: string; nameEn: string; category: { nameAr: string } | null };
  }[];
}

const mark: Partial<Record<ResultFlag, string>> = { LOW: "L", HIGH: "H", CRITICAL_LOW: "LL", CRITICAL_HIGH: "HH", ABNORMAL: "*" };

/** QR of this lab's verification page for the code; built in the browser, so it always points at the host in use. */
function VerifyQr({ code }: { code: string }) {
  const [svg, setSvg] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    QRCode.toString(`${window.location.origin}/verify?code=${code}`, { type: "svg", margin: 0, errorCorrectionLevel: "M" })
      .then((s) => live && setSvg(s))
      .catch(() => live && setSvg(null));
    return () => {
      live = false;
    };
  }, [code]);
  if (!svg) return null;
  // the SVG is generated locally by the qrcode library from our own URL, not from user input
  return <div className="size-20 shrink-0" data-testid="verify-qr" aria-label="كود QR للتحقق من التقرير" role="img" dangerouslySetInnerHTML={{ __html: svg }} />;
}

/** Downloads the lab's PDF of this report version (the same file every time it is asked for). */
function PdfButton({ onPdf }: { onPdf: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      await onPdf();
    } catch (e) {
      setError(e instanceof Error ? e.message : "مقدرناش نجهز الملف. جرب تاني.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {error && <span role="alert" className="text-xs text-crit">{error}</span>}
      <button type="button" onClick={run} disabled={busy} data-testid="report-pdf" className="rounded-md border border-cobalt px-3 py-1.5 text-cobalt hover:bg-bench disabled:opacity-60">
        {busy ? "بيتجهز…" : "نزّل PDF"}
      </button>
    </>
  );
}

export function ReportView({ data, toolbar, onPdf }: { data: ReportData; toolbar?: ReactNode; onPdf?: () => Promise<unknown> }) {
  const { lab, branch, order, patient, report, approvedBy, results } = data;
  const groups = new Map<string, ReportData["results"]>();
  for (const r of results) {
    const k = r.test.category?.nameAr ?? "تحاليل أخرى";
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }

  return (
    <main className="mx-auto max-w-[210mm] bg-paper p-4 text-sm text-ink sm:p-8 print:max-w-none print:p-0">
      <style>{`@media print { @page { size: A4; margin: 14mm; } }`}</style>
      <div className="mb-4 flex flex-wrap items-center justify-end gap-2 print:hidden">
        {toolbar}
        {onPdf && <PdfButton onPdf={onPdf} />}
        <button type="button" onClick={() => window.print()} className="rounded-md bg-cobalt px-3 py-1.5 text-white">
          اطبع
        </button>
      </div>
      <header className="flex flex-wrap items-start justify-between gap-4 border-b-2 border-ink pb-3">
        <div>
          <h1 className="text-xl font-bold">{lab.nameAr}</h1>
          <p className="text-xs" dir="ltr">{lab.nameEn}</p>
        </div>
        <div className="text-end text-xs">
          <p>{branch.nameAr}</p>
          <p>{branch.addressAr}</p>
          {branch.phone && <p><bdi dir="ltr">{branch.phone}</bdi></p>}
        </div>
      </header>

      <dl className="grid grid-cols-2 gap-x-6 gap-y-1 border-b border-line py-3 text-xs sm:grid-cols-4">
        <div><dt className="text-ink-3">المريض</dt><dd className="font-medium">{patient.fullNameAr}</dd></div>
        <div><dt className="text-ink-3">رقم المريض</dt><dd><bdi dir="ltr">{patient.patientNo}</bdi></dd></div>
        <div><dt className="text-ink-3">النوع والسن</dt><dd>{patient.sex ? sexLabel[patient.sex] : "—"} ، {ageText(patient.birthDate)}</dd></div>
        <div><dt className="text-ink-3">رقم الطلب</dt><dd><bdi dir="ltr">{order.orderNo}</bdi></dd></div>
        <div><dt className="text-ink-3">التسجيل</dt><dd>{fmtDate(order.createdAt, true)}</dd></div>
        <div><dt className="text-ink-3">سحب العينة</dt><dd>{fmtDate(order.collectedAt, true)}</dd></div>
        <div><dt className="text-ink-3">إصدار التقرير</dt><dd>{fmtDate(report.releasedAt, true)}</dd></div>
        <div><dt className="text-ink-3">نسخة التقرير</dt><dd><bdi>{report.version}</bdi>{report.status === "AMENDED" && " (معدّلة)"}</dd></div>
        {order.referredBy && <div><dt className="text-ink-3">محوّل من</dt><dd>{drName(order.referredBy.fullNameAr)}</dd></div>}
      </dl>

      {report.status === "AMENDED" && (
        <p className="mt-3 rounded-md border border-warn px-3 py-2 text-xs">
          النسخة دي بتلغي اللي قبلها. سبب التعديل: {report.amendmentReason}
        </p>
      )}
      {!order.complete && <p className="mt-3 text-xs text-ink-2">تقرير جزئي: باقي نتايج الطلب لسه بتتعمل.</p>}

      {[...groups.entries()].map(([cat, rows]) => (
        <section key={cat} className="mt-5 break-inside-avoid">
          <h2 className="mb-1 border-b border-ink text-sm font-bold">{cat}</h2>
          <table className="w-full text-xs">
            <thead className="text-ink-3">
              <tr>
                <th className="py-1 text-start font-medium">التحليل</th>
                <th className="py-1 text-start font-medium">النتيجة</th>
                <th className="py-1 text-start font-medium">الوحدة</th>
                <th className="py-1 text-start font-medium">القيم المرجعية</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-t border-line-2 align-top">
                  <td className="py-1.5">
                    {r.test.nameAr}
                    <span className="block text-[10px] text-ink-3" dir="ltr">{r.test.nameEn}</span>
                    {r.comment && <span className="block text-[10px]">ملاحظة: {r.comment}</span>}
                  </td>
                  <td className="py-1.5 font-semibold">
                    <bdi dir="ltr" className={r.flag && r.flag !== "NORMAL" ? "underline" : ""}>{r.value}</bdi>
                    {r.flag && mark[r.flag] && (
                      <abbr title={flagLabel[r.flag]} className="mx-2 inline-block no-underline" dir="ltr">
                        {mark[r.flag]}
                      </abbr>
                    )}
                    {r.status === "AMENDED" && <span className="ms-1 text-[10px] font-normal">(معدّلة)</span>}
                  </td>
                  <td className="py-1.5" dir="ltr"><span className="block text-end">{r.unit ?? ""}</span></td>
                  <td className="py-1.5"><bdi dir="ltr">{r.refText ?? "—"}</bdi></td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}

      <footer className="mt-8 flex items-end justify-between gap-4 border-t border-line pt-3 text-xs">
        <div>
          <p>H مرتفع ، L منخفض ، HH / LL قيمة حرجة ، * غير طبيعي. القيم المرجعية حسب نوع المريض وسنه وقت سحب العينة.</p>
          {approvedBy.length > 0 && <p className="mt-2">اعتمد النتايج: {approvedBy.join("، ")}</p>}
          <p className="mt-2">
            كود التحقق: <bdi dir="ltr" className="font-mono" data-testid="verification-code">{report.verificationCode}</bdi>
          </p>
          <p className="mt-1 text-ink-3">امسح الكود أو افتح صفحة &quot;التحقق من تقرير&quot; على موقع المعمل واكتبه، عشان تتأكد إن التقرير ده أصلي وإنه آخر نسخة.</p>
        </div>
        <VerifyQr code={report.verificationCode} />
      </footer>
    </main>
  );
}
