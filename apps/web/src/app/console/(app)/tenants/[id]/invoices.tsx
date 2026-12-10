"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Dialog } from "@/components/dialog";
import { Button, Field, Input, Ltr, Notice, Panel, Select } from "@/components/ui";
import { platformApi } from "@/lib/api";
import { canBill, useMe } from "../../../me";
import { Badge, currencyLabel, fmtDate, fromCents, intervalLabel, invoiceStatus, toCents, type Interval, type Invoice } from "../../../model";
import { errorText, useConsoleMutation } from "../../../shared";

export function Invoices({ tenantId, hasSubscription }: { tenantId: string; hasSubscription: boolean }) {
  const me = useMe();
  const allowed = canBill(me);
  const invoices = useQuery({
    queryKey: ["invoices", tenantId],
    queryFn: () => platformApi.get<Invoice[]>(`/v1/platform/tenants/${tenantId}/invoices`),
    enabled: allowed && hasSubscription,
  });
  const [interval, setInterval] = useState<Interval | "">("");
  const issue = useConsoleMutation(() => platformApi.post(`/v1/platform/tenants/${tenantId}/invoices`, interval ? { interval } : {}));
  const [paying, setPaying] = useState<Invoice | null>(null);

  if (!allowed || !hasSubscription) return null;
  const hasOpen = invoices.data?.some((i) => i.status === "OPEN");

  return (
    <Panel
      title="الفواتير"
      actions={
        <form
          className="flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            issue.mutate(undefined);
          }}
        >
          <Select aria-label="مدة الفاتورة" value={interval} onChange={(e) => setInterval(e.target.value as Interval | "")} className="w-36 py-1.5">
            <option value="">نفس مدة الاشتراك</option>
            <option value="MONTHLY">{intervalLabel.MONTHLY}</option>
            <option value="ANNUAL">{intervalLabel.ANNUAL}</option>
          </Select>
          <Button type="submit" busy={issue.isPending} disabled={hasOpen} title={hasOpen ? "فيه فاتورة مفتوحة. سجّل دفعها الأول." : undefined}>
            إصدار فاتورة
          </Button>
        </form>
      }
    >
      {issue.isError && (
        <div className="px-4 pt-3">
          <Notice>{errorText(issue.error)}</Notice>
        </div>
      )}
      {invoices.isError && (
        <div className="px-4 pt-3">
          <Notice>{errorText(invoices.error)}</Notice>
        </div>
      )}
      <div className="relative overflow-x-auto">
        <table className="w-full min-w-[640px] text-sm">
          <thead className="text-xs text-ink-3">
            <tr>
              {["الرقم", "الفترة", "الإجمالي", "المدفوع", "الحالة", "الاستحقاق", ""].map((h) => (
                <th key={h} className="px-4 py-2 text-start font-normal">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {invoices.data?.map((i) => (
              <tr key={i.id} className="border-t border-line-2 align-top">
                <td className="px-4 py-2.5 font-medium">
                  <Ltr>{i.number}</Ltr>
                </td>
                <td className="px-4 py-2.5 text-ink-2">
                  {fmtDate(i.periodStart)} – {fmtDate(i.periodEnd)}
                </td>
                <td className="px-4 py-2.5">
                  <Ltr>{i.total}</Ltr> {currencyLabel(i.currency)}
                  {i.taxTotal !== "0.00" && (
                    <span className="block text-xs text-ink-3">
                      منها ضريبة <Ltr>{i.taxTotal}</Ltr>
                    </span>
                  )}
                </td>
                <td className="px-4 py-2.5">
                  <Ltr>{i.amountPaid}</Ltr>
                  {i.payments.length > 0 && (
                    <span className="block text-xs text-ink-3">
                      {i.payments.length === 1 ? "دفعة واحدة" : `${i.payments.length} دفعات`}
                    </span>
                  )}
                </td>
                <td className="px-4 py-2.5">
                  <Badge tone={invoiceStatus[i.status].tone}>{invoiceStatus[i.status].label}</Badge>
                </td>
                <td className="px-4 py-2.5 text-ink-2">{i.status === "PAID" ? `اتدفعت ${fmtDate(i.paidAt)}` : fmtDate(i.dueAt)}</td>
                <td className="px-4 py-2.5 text-end">
                  {i.status === "OPEN" && (
                    <Button tone="primary" className="py-1" onClick={() => setPaying(i)}>
                      تسجيل دفعة
                    </Button>
                  )}
                </td>
              </tr>
            ))}
            {invoices.data?.length === 0 && (
              <tr>
                <td colSpan={7} className="px-4 py-8 text-center text-ink-3">
                  لسه مفيش فواتير. فاتورة التجديد بتطلع تلقائي قبل نهاية الفترة بأيام.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <Dialog open={!!paying} onClose={() => setPaying(null)} title={paying ? `تسجيل دفعة على ${paying.number}` : ""}>
        {paying && <PaymentForm invoice={paying} onDone={() => setPaying(null)} />}
      </Dialog>
    </Panel>
  );
}

function PaymentForm({ invoice, onDone }: { invoice: Invoice; onDone: () => void }) {
  const remaining = fromCents(toCents(invoice.total) - toCents(invoice.amountPaid));
  const [amount, setAmount] = useState(remaining);
  const [reference, setReference] = useState("");
  const valid = /^\d{1,10}(\.\d{1,2})?$/.test(amount.trim()) && toCents(amount) > 0n && toCents(amount) <= toCents(remaining);
  const pay = useConsoleMutation(() => platformApi.post(`/v1/platform/invoices/${invoice.id}/payments`, { amount: amount.trim(), reference: reference.trim() }), onDone);

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        pay.mutate(undefined);
      }}
    >
      <p className="text-sm text-ink-2">
        الباقي على الفاتورة <Ltr>{remaining}</Ltr> {currencyLabel(invoice.currency)}. سجّل الدفعة بعد ما تتأكد إن الفلوس وصلت فعلاً.
      </p>
      <Field label="المبلغ" error={amount && !valid ? `مبلغ أكبر من صفر ولحد ${remaining}` : undefined}>
        <Input ltr inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} invalid={!!amount && !valid} />
      </Field>
      <Field label="رقم التحويل أو الإيصال" hint="لازم يكون مختلف لكل دفعة. ده اللي بيمنع تسجيل نفس الدفعة مرتين.">
        <Input ltr required minLength={3} maxLength={100} value={reference} onChange={(e) => setReference(e.target.value)} />
      </Field>
      {pay.isError && <Notice>{errorText(pay.error)}</Notice>}
      <div className="flex justify-end gap-2">
        <Button type="button" onClick={onDone}>
          إلغاء
        </Button>
        <Button tone="primary" type="submit" busy={pay.isPending} disabled={!valid || reference.trim().length < 3}>
          تسجيل الدفعة
        </Button>
      </div>
    </form>
  );
}
