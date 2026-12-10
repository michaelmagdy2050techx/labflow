"use client";

import { useQuery } from "@tanstack/react-query";
import { useParams } from "next/navigation";
import { useEffect } from "react";
import { labApi } from "../../context";
import { currencyLabel, fmtDate, invoiceStatusLabel, type LabContext, type OrderDetail, payMethodLabel } from "../../model";

/** Printable receipt, outside the lab shell so only the receipt prints. Names of tests only, no results. */
export default function Receipt() {
  const { id } = useParams<{ id: string }>();
  const ctx = useQuery({ queryKey: ["context"], queryFn: () => labApi.get<LabContext>("/v1/me/context") });
  const order = useQuery({ queryKey: ["order", id], queryFn: () => labApi.get<OrderDetail>(`/v1/orders/${id}`) });
  const ready = ctx.data && order.data;
  useEffect(() => {
    if (ready) {
      const t = setTimeout(() => window.print(), 300);
      return () => clearTimeout(t);
    }
  }, [ready]);

  if (ctx.isError || order.isError) return <p className="p-6 text-sm text-crit">مش قادرين نجيب الإيصال. ارجع لصفحة الطلب وجرب تاني.</p>;
  if (!ready) return <p className="p-6 text-sm text-ink-3">جاري التحميل…</p>;
  const o = order.data;
  const lab = ctx.data.lab;
  const inv = o.invoice;
  const cur = currencyLabel(o.currency);
  const amt = (v: string) => (
    <span className="whitespace-nowrap">
      <bdi dir="ltr">{v}</bdi> {cur}
    </span>
  );

  return (
    <main className="mx-auto max-w-md bg-paper p-6 text-sm text-ink print:max-w-none print:p-0">
      <div className="mb-4 flex justify-end gap-2 print:hidden">
        <button type="button" onClick={() => window.print()} className="rounded-md bg-cobalt px-3 py-1.5 text-white">
          اطبع
        </button>
        <button type="button" onClick={() => window.close()} className="rounded-md border border-line px-3 py-1.5">
          اقفل
        </button>
      </div>
      <header className="border-b border-ink pb-3 text-center">
        <h1 className="text-lg font-bold">{lab.nameAr}</h1>
        <p>{o.branch.nameAr}</p>
        <p className="text-xs">{o.branch.addressAr}</p>
        {o.branch.phone && (
          <p className="text-xs">
            <bdi dir="ltr">{o.branch.phone}</bdi>
          </p>
        )}
      </header>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 border-b border-dashed border-ink py-3">
        <dt>الطلب</dt>
        <dd>
          <bdi dir="ltr">{o.orderNo}</bdi>
        </dd>
        {inv && (
          <>
            <dt>الفاتورة</dt>
            <dd>
              <bdi dir="ltr">{inv.invoiceNo}</bdi>
            </dd>
          </>
        )}
        <dt>التاريخ</dt>
        <dd>{fmtDate(o.createdAt, true)}</dd>
        <dt>المريض</dt>
        <dd>
          {o.patient.fullNameAr} (<bdi dir="ltr">{o.patient.patientNo}</bdi>)
        </dd>
      </dl>
      <table className="w-full border-b border-dashed border-ink">
        <tbody>
          {o.items.map((i) => (
            <tr key={i.id} className="align-top">
              <td className="py-1">
                {i.nameAr}
                {i.tests.length > 0 && <span className="block text-xs">{i.tests.map((t) => t.nameAr).join("، ")}</span>}
              </td>
              <td className="py-1 text-end">{amt(i.unitPrice)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {inv && (
        <dl className="grid grid-cols-[1fr_auto] gap-y-0.5 py-3">
          <dt>المجموع</dt>
          <dd className="text-end">{amt(inv.subtotal)}</dd>
          {inv.discountTotal !== "0.00" && (
            <>
              <dt>الخصم</dt>
              <dd className="text-end">− {amt(inv.discountTotal)}</dd>
            </>
          )}
          <dt className="font-bold">الإجمالي</dt>
          <dd className="text-end font-bold">{amt(inv.total)}</dd>
          {inv.payments
            .filter((p) => p.status !== "FAILED" && p.status !== "PENDING" && p.status !== "CANCELLED")
            .map((p) => (
              <div key={p.id} className="contents">
                <dt>
                  مدفوع {payMethodLabel[p.method]} <bdi dir="ltr" className="text-xs">{p.paymentNo}</bdi>
                </dt>
                <dd className="text-end">{amt(p.amount)}</dd>
              </div>
            ))}
          <dt className="font-bold">الباقي</dt>
          <dd className="text-end font-bold">{amt(inv.balanceDue)}</dd>
          <dt>حالة الفاتورة</dt>
          <dd className="text-end">{invoiceStatusLabel[inv.status]}</dd>
        </dl>
      )}
    </main>
  );
}
