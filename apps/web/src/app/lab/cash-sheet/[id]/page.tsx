"use client";

import { useQuery } from "@tanstack/react-query";
import { useParams } from "next/navigation";
import type { ReactNode } from "react";
import { errorText, labApi } from "../../context";
import { type CashSheet as Sheet, cashStatusLabel, currencyLabel, fmtDate, type LabContext, payMethodLabel } from "../../model";

/** Printable closing sheet of one cash drawer, outside the lab shell so only the sheet prints. */
export default function CashSheet() {
  const { id } = useParams<{ id: string }>();
  const ctx = useQuery({ queryKey: ["context"], queryFn: () => labApi.get<LabContext>("/v1/me/context") });
  const sheet = useQuery({ queryKey: ["cash", "sheet", id], queryFn: () => labApi.get<Sheet>(`/v1/cash-sessions/${id}`), retry: false });

  if (sheet.isError) return <p className="p-6 text-sm text-crit">{errorText(sheet.error)}</p>;
  if (!sheet.data || !ctx.data) return <p className="p-6 text-sm text-ink-3">جاري التحميل…</p>;
  const s = sheet.data;
  const cur = currencyLabel(ctx.data.lab.currency);
  const amt = (v: string | null) =>
    v === null ? (
      "—"
    ) : (
      <span className="whitespace-nowrap">
        <bdi dir="ltr">{v}</bdi> {cur}
      </span>
    );
  const variance = s.variance ? (s.variance.startsWith("-") ? `عجز ${s.variance.slice(1)}` : s.variance === "0.00" ? "مظبوطة" : `زيادة ${s.variance}`) : null;

  return (
    <main className="mx-auto max-w-3xl bg-paper p-6 text-sm text-ink print:max-w-none print:p-0">
      <div className="mb-4 flex justify-end gap-2 print:hidden">
        <button type="button" onClick={() => window.print()} className="rounded-md bg-cobalt px-3 py-1.5 text-white">
          اطبع
        </button>
        <button type="button" onClick={() => window.close()} className="rounded-md border border-line px-3 py-1.5">
          اقفل
        </button>
      </div>

      <header className="flex items-end justify-between border-b-2 border-ink pb-3">
        <div>
          <h1 className="text-lg font-bold">تقرير تقفيل الخزنة</h1>
          <p>
            {s.lab.nameAr} ، {s.branch.nameAr}
          </p>
        </div>
        <p className="text-xs" data-testid="sheet-status">
          {cashStatusLabel[s.status]}
        </p>
      </header>

      <section className="grid grid-cols-1 gap-x-8 border-b border-line py-3 sm:grid-cols-2">
        <Row label="فتحها">
          {s.openedBy.fullNameAr} ، {fmtDate(s.openedAt, true)}
        </Row>
        <Row label="قفلها">{s.closedBy ? `${s.closedBy.fullNameAr} ، ${fmtDate(s.closedAt, true)}` : "لسه مفتوحة"}</Row>
        {s.reconciledBy && (
          <Row label="راجعها">
            {s.reconciledBy.fullNameAr} ، {fmtDate(s.reconciledAt, true)}
          </Row>
        )}
      </section>

      <section className="grid grid-cols-1 gap-6 border-b border-line py-3 sm:grid-cols-2">
        <div>
          <h2 className="mb-1 font-bold">حساب الدرج</h2>
          <Row label="الفكّة أول اليوم">{amt(s.openingFloat)}</Row>
          <Row label="كاش دخل">{amt(s.cashIn)}</Row>
          <Row label="كاش رجع لمرضى">{amt(s.cashRefunds)}</Row>
          <Row label="مصروفات اتصرفت من الدرج">{amt(s.cashExpenses)}</Row>
          <Row label="المفروض في الدرج" strong>
            {amt(s.expectedCash)}
          </Row>
          <Row label="المعدود فعلاً" strong>
            {amt(s.countedCash)}
          </Row>
          <Row label="الفرق" strong>
            <span data-testid="sheet-variance">{variance ?? "—"}</span>
          </Row>
        </div>
        <div>
          <h2 className="mb-1 font-bold">المدفوعات بطريقة الدفع</h2>
          {s.payments.length === 0 ? (
            <p className="text-ink-3">مفيش مدفوعات.</p>
          ) : (
            s.payments.map((p) => (
              <Row key={p.method} label={`${payMethodLabel[p.method]} (${p.count})`}>
                {amt(p.amount)}
              </Row>
            ))
          )}
          <p className="mt-1 text-xs text-ink-3">الكارت والمحافظ والتحويلات مش بتدخل الدرج، ومكتوبة هنا عشان تراجعها مع إيصالات الماكينة.</p>
        </div>
      </section>

      {(s.notes || s.reviewNote) && (
        <section className="border-b border-line py-3">
          {s.notes && <Row label="ملاحظة التقفيل">{s.notes}</Row>}
          {s.reviewNote && <Row label="ملاحظة المراجعة">{s.reviewNote}</Row>}
        </section>
      )}

      <section className="py-3">
        <h2 className="mb-1 font-bold">الكاش اللي دخل ({s.cashPayments.length})</h2>
        <Table head={["الإيصال", "الطلب", "المريض", "الوقت", "استلم", "المبلغ"]}>
          {s.cashPayments.map((p) => (
            <tr key={p.id} className="border-b border-line-2">
              <td className="py-1 pe-2">
                <bdi dir="ltr">{p.paymentNo}</bdi>
              </td>
              <td className="py-1 pe-2">
                <bdi dir="ltr">{p.order?.orderNo ?? p.invoiceNo}</bdi>
              </td>
              <td className="py-1 pe-2">{p.patient?.fullNameAr ?? "—"}</td>
              <td className="py-1 pe-2">{fmtDate(p.paidAt, true)}</td>
              <td className="py-1 pe-2">{p.receivedBy ?? "—"}</td>
              <td className="py-1 text-end">{amt(p.amount)}</td>
            </tr>
          ))}
        </Table>
      </section>

      {s.cashRefundList.length > 0 && (
        <section className="py-3">
          <h2 className="mb-1 font-bold">الكاش اللي رجع ({s.cashRefundList.length})</h2>
          <Table head={["الإيصال", "الطلب", "السبب", "طلبه / اعتمده", "المبلغ"]}>
            {s.cashRefundList.map((r) => (
              <tr key={r.id} className="border-b border-line-2">
                <td className="py-1 pe-2">
                  <bdi dir="ltr">{r.paymentNo}</bdi>
                </td>
                <td className="py-1 pe-2">
                  <bdi dir="ltr">{r.order?.orderNo ?? r.invoiceNo}</bdi>
                </td>
                <td className="py-1 pe-2">{r.reason}</td>
                <td className="py-1 pe-2">
                  {r.requestedBy} / {r.approvedBy ?? "—"}
                </td>
                <td className="py-1 text-end">{amt(r.amount)}</td>
              </tr>
            ))}
          </Table>
        </section>
      )}

      {s.cashExpenseList.length > 0 && (
        <section className="py-3">
          <h2 className="mb-1 font-bold">مصروفات اتصرفت من الدرج ({s.cashExpenseList.length})</h2>
          <Table head={["الرقم", "البند / المورد", "الوصف", "اعتمده / صرفه", "المبلغ"]}>
            {s.cashExpenseList.map((e) => (
              <tr key={e.id} className="border-b border-line-2">
                <td className="py-1 pe-2">
                  <bdi dir="ltr">{e.expenseNo}</bdi>
                </td>
                <td className="py-1 pe-2">
                  {e.category}
                  {e.supplier && ` / ${e.supplier}`}
                </td>
                <td className="py-1 pe-2">{e.description}</td>
                <td className="py-1 pe-2">
                  {e.approvedBy ?? "—"} / {e.paidBy ?? "—"}
                </td>
                <td className="py-1 text-end">{amt(e.amount)}</td>
              </tr>
            ))}
          </Table>
        </section>
      )}

      <footer className="mt-8 grid grid-cols-2 gap-8 text-xs">
        <p className="border-t border-ink pt-1">توقيع اللي قفل الخزنة</p>
        <p className="border-t border-ink pt-1">توقيع المراجع</p>
      </footer>
    </main>
  );
}

function Row({ label, strong, children }: { label: string; strong?: boolean; children: ReactNode }) {
  return (
    <div className={`flex justify-between gap-3 py-0.5 ${strong ? "font-bold" : ""}`}>
      <span className={strong ? "" : "text-ink-2"}>{label}</span>
      <span>{children}</span>
    </div>
  );
}

function Table({ head, children }: { head: string[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs">
        <thead>
          <tr className="border-b border-ink text-ink-2">
            {head.map((h, i) => (
              <th key={h} className={`py-1 font-medium ${i === head.length - 1 ? "text-end" : "pe-2 text-start"}`}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}
