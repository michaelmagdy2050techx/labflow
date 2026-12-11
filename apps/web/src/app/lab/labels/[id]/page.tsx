"use client";

import { useQuery } from "@tanstack/react-query";
import JsBarcode from "jsbarcode";
import { useParams } from "next/navigation";
import { useEffect, useRef } from "react";
import { labApi } from "../../context";
import { capColorLabel, fmtDate, type OrderSpecimens } from "../../model";

/**
 * Tube labels for an order, one per tube, sized for 50 × 25 mm label rolls (each label prints on its own
 * page). Outside the lab shell so only the labels print.
 */
export default function Labels() {
  const { id } = useParams<{ id: string }>();
  const q = useQuery({ queryKey: ["specimens", "order", id], queryFn: () => labApi.get<OrderSpecimens>(`/v1/orders/${id}/specimens`) });

  if (q.isError) return <p className="p-6 text-sm text-crit">مش قادرين نجيب الملصقات. ارجع لصفحة الطلب وجرب تاني.</p>;
  if (!q.data) return <p className="p-6 text-sm text-ink-3">جاري التحميل…</p>;
  const tubes = q.data.specimens.filter((s) => s.status !== "REJECTED");
  const { order } = q.data;

  return (
    <main className="min-h-dvh bg-bench p-6 print:bg-white print:p-0">
      <style>{`@media print { @page { size: 50mm 25mm; margin: 0; } .label { break-after: page; } }`}</style>
      <div className="mb-4 flex flex-wrap items-center gap-3 print:hidden">
        <p className="text-sm text-ink-2">
          <bdi>{tubes.length}</bdi> ملصق للطلب <bdi dir="ltr">{order.orderNo}</bdi>. المقاس 50 × 25 مم، ملصق في كل صفحة.
        </p>
        <button type="button" onClick={() => window.print()} className="rounded-md bg-cobalt px-3 py-1.5 text-sm text-white">
          اطبع
        </button>
      </div>
      {tubes.length === 0 ? (
        <p className="text-sm text-ink-2">لسه مفيش أنابيب متجهزة للطلب ده.</p>
      ) : (
        <div className="flex flex-wrap gap-4 print:block">
          {tubes.map((s) => (
            <section
              key={s.id}
              className="label flex h-[25mm] w-[50mm] flex-col justify-between overflow-hidden border border-line bg-white px-[2mm] py-[1.5mm] text-[7pt] leading-tight text-black print:border-0"
              aria-label={`ملصق ${s.barcode}`}
            >
              <div className="flex justify-between gap-1">
                <span className="truncate font-bold">{order.patient.fullNameAr}</span>
                <bdi dir="ltr" className="shrink-0">{order.patient.patientNo}</bdi>
              </div>
              <Barcode value={s.barcode} />
              <div className="flex justify-between gap-1">
                <bdi dir="ltr" className="font-mono font-bold tracking-wider">{s.barcode}</bdi>
                <span className="truncate">
                  {s.specimenType.nameAr}
                  {s.containerType?.capColor && ` ، ${capColorLabel[s.containerType.capColor]}`}
                </span>
              </div>
              <div className="flex justify-between gap-1 text-[6pt]">
                <bdi dir="ltr" className="truncate">{s.tests.map((t) => t.code).join(" ")}</bdi>
                <span className="shrink-0">{fmtDate(s.createdAt)}</span>
              </div>
            </section>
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
