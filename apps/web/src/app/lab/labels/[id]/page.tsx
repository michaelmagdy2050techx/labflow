"use client";

import { useQuery } from "@tanstack/react-query";
import JsBarcode from "jsbarcode";
import { useParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { errorText, labApi } from "../../context";
import { capColorLabel, fmtDate, type LabelSettings, type OrderSpecimens } from "../../model";

/**
 * Tube labels for an order, one per tube, at the roll size the lab set (each label prints on its own page).
 * Three ways out: the browser's print, a PDF, or a ZPL file for Zebra-compatible thermal printers.
 * Outside the lab shell so only the labels print.
 */
export default function Labels() {
  const { id } = useParams<{ id: string }>();
  const q = useQuery({ queryKey: ["specimens", "order", id], queryFn: () => labApi.get<OrderSpecimens>(`/v1/orders/${id}/specimens`) });
  const settings = useQuery({ queryKey: ["label-settings"], queryFn: () => labApi.get<LabelSettings>("/v1/lab/label-settings") });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (q.isError) return <p className="p-6 text-sm text-crit">مش قادرين نجيب الملصقات. ارجع لصفحة الطلب وجرب تاني.</p>;
  if (!q.data || settings.isPending) return <p className="p-6 text-sm text-ink-3">جاري التحميل…</p>;
  const tubes = q.data.specimens.filter((s) => s.status !== "REJECTED");
  const { order } = q.data;
  const s = settings.data ?? { size: "50x25" as const, dpi: 203 as const };
  const [w, h] = s.size.split("x").map(Number) as [number, number];

  const download = async (key: string, path: string) => {
    setBusy(key);
    setError(null);
    try {
      await labApi.download(path);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };
  const btn = "rounded-md border border-line bg-paper px-3 py-1.5 text-sm hover:bg-bench disabled:opacity-60";

  return (
    <main className="min-h-dvh bg-bench p-4 sm:p-6 print:bg-white print:p-0">
      <style>{`@media print { @page { size: ${w}mm ${h}mm; margin: 0; } .label { break-after: page; } }`}</style>
      <div className="mb-4 space-y-3 print:hidden">
        <p className="text-sm text-ink-2">
          <bdi>{tubes.length}</bdi> ملصق للطلب <bdi dir="ltr">{order.orderNo}</bdi>. المقاس <bdi dir="ltr">{w} × {h}</bdi> مم، ملصق في كل صفحة.
          {settings.isError && " (مقدرناش نجيب إعدادات الطابعة، فبنستخدم المقاس العادي.)"}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => window.print()} className="rounded-md bg-cobalt px-3 py-1.5 text-sm text-white">
            اطبع
          </button>
          <button type="button" className={btn} disabled={!!busy || !tubes.length} data-testid="labels-pdf" onClick={() => download("pdf", `/v1/orders/${id}/labels/pdf`)}>
            {busy === "pdf" ? "بيتجهز…" : "نزّل PDF"}
          </button>
          <button type="button" className={btn} disabled={!!busy || !tubes.length} data-testid="labels-zpl" onClick={() => download("zpl", `/v1/orders/${id}/labels/zpl`)}>
            {busy === "zpl" ? "بيتجهز…" : "ملف ZPL لطابعة Zebra"}
          </button>
        </div>
        <p className="max-w-prose text-xs text-ink-3">
          ملف ZPL بيتبعت للطابعة الحرارية زي ما هو (من برنامج الطابعة أو على منفذها). متجهز لطابعة <bdi dir="ltr">{s.dpi}</bdi> نقطة في البوصة؛ لو طابعتكم مختلفة، مدير المعمل يغيّرها من صفحة العينات.
        </p>
        {error && <p role="alert" className="text-sm text-crit">{error}</p>}
      </div>
      {tubes.length === 0 ? (
        <p className="text-sm text-ink-2">لسه مفيش أنابيب متجهزة للطلب ده.</p>
      ) : (
        <div className="flex flex-wrap gap-4 print:block">
          {tubes.map((t) => (
            <div key={t.id} className="print:contents">
              <section
                className="label flex flex-col justify-between overflow-hidden border border-line bg-white px-[1.5mm] py-[1.5mm] text-[7pt] leading-tight text-black print:border-0"
                style={{ width: `${w}mm`, height: `${h}mm` }}
                aria-label={`ملصق ${t.barcode}`}
              >
                <div className="flex justify-between gap-1">
                  <span className="truncate font-bold">{order.patient.fullNameAr}</span>
                  <bdi dir="ltr" className="shrink-0">{order.patient.patientNo}</bdi>
                </div>
                <Barcode value={t.barcode} />
                <div className="flex justify-between gap-1">
                  <bdi dir="ltr" className="font-mono font-bold tracking-wider">{t.barcode}</bdi>
                  <span className="truncate">
                    {t.specimenType.nameAr}
                    {t.containerType?.capColor && ` ، ${capColorLabel[t.containerType.capColor]}`}
                  </span>
                </div>
                <div className="flex justify-between gap-1 text-[6pt]">
                  <bdi dir="ltr" className="truncate">{t.tests.map((x) => x.code).join(" ")}</bdi>
                  <span className="shrink-0">{fmtDate(t.createdAt)}</span>
                </div>
              </section>
              {tubes.length > 1 && (
                <button
                  type="button"
                  disabled={!!busy}
                  onClick={() => download(t.id, `/v1/orders/${id}/labels/zpl?specimenId=${t.id}`)}
                  className="mt-1 block text-xs text-cobalt hover:underline disabled:opacity-60 print:hidden"
                >
                  {busy === t.id ? "بيتجهز…" : "ZPL للأنبوبة دي بس"}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </main>
  );
}

function Barcode({ value }: { value: string }) {
  const ref = useRef<SVGSVGElement>(null);
  useEffect(() => {
    if (ref.current) JsBarcode(ref.current, value, { format: "CODE128", displayValue: false, margin: 0, height: 34, width: 1.4, background: "#ffffff", lineColor: "#000000" });
  }, [value]);
  return <svg ref={ref} role="img" aria-label={`باركود ${value}`} className="mx-auto h-[8mm] w-auto max-w-full" data-barcode={value} />;
}
