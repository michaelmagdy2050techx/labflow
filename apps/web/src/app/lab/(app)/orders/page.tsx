"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Dialog } from "@/components/dialog";
import { Money } from "@/components/lab";
import { Button, Field, Input, Notice, Panel, Select } from "@/components/ui";
import { errorText, labApi, useLab, useLabMutation } from "../../context";
import { useBillingSettings } from "./hooks";
import {
  can,
  currencyLabel,
  fmtDate,
  invoiceStatusLabel,
  invoiceTone,
  labToday,
  type OrderRow,
  type OrderStatus,
  orderStatusLabel,
  type Paged,
  priorityLabel,
  Tag,
} from "../../model";

const PAGE_SIZE = 25;
const STATUSES: OrderStatus[] = ["REGISTERED", "AWAITING_COLLECTION", "COLLECTED", "IN_PROGRESS", "PARTIALLY_RELEASED", "RELEASED", "CANCELLED"];

export default function Orders() {
  const c = useLab();
  const cur = currencyLabel(c.lab.currency);
  const [typed, setTyped] = useState("");
  const [q, setQ] = useState("");
  const [date, setDate] = useState(() => labToday(c.lab.timezone));
  const [branchId, setBranchId] = useState("");
  const [status, setStatus] = useState("");
  const [unpaid, setUnpaid] = useState(false);
  const [page, setPage] = useState(1);
  const [limits, setLimits] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => {
      setQ(typed.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [typed]);

  const params = new URLSearchParams({ q, page: String(page), pageSize: String(PAGE_SIZE) });
  if (date) params.set("date", date);
  if (branchId) params.set("branchId", branchId);
  if (status) params.set("status", status);
  if (unpaid) params.set("unpaid", "1");
  const list = useQuery({
    queryKey: ["orders", params.toString()],
    queryFn: () => labApi.get<Paged<OrderRow>>(`/v1/orders?${params}`),
    placeholderData: keepPreviousData,
  });
  const pages = list.data ? Math.max(1, Math.ceil(list.data.total / PAGE_SIZE)) : 1;
  const branches = c.branches.filter((b) => can(c.access, "orders.read", b.id));
  const reset = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setPage(1);
  };

  return (
    <div className="mx-auto max-w-6xl">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold">الطلبات</h1>
          <p className="text-sm text-ink-2">كل طلب بفاتورته. الأسعار بتتثبت على الطلب وقت التسجيل.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {can(c.access, "settings.manage") && <Button onClick={() => setLimits(true)}>حد الخصم</Button>}
          {can(c.access, "orders.create") && (
            <Link href="/orders/new" className="inline-flex items-center rounded-md bg-cobalt px-3.5 py-2 text-sm font-medium text-white hover:bg-cobalt-ink">
              طلب جديد
            </Link>
          )}
        </div>
      </div>

      <div className="mb-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <div className="lg:col-span-2">
          <Field label="بحث">
            <Input type="search" placeholder="رقم الطلب أو اسم المريض أو موبايله" value={typed} onChange={(e) => setTyped(e.target.value)} />
          </Field>
        </div>
        <Field label="اليوم">
          <Input type="date" ltr value={date} onChange={(e) => reset(setDate)(e.target.value)} />
        </Field>
        {branches.length > 1 && (
          <Field label="الفرع">
            <Select value={branchId} onChange={(e) => reset(setBranchId)(e.target.value)}>
              <option value="">كل الفروع</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.nameAr}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="الحالة">
          <Select value={status} onChange={(e) => reset(setStatus)(e.target.value)}>
            <option value="">كل الحالات</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {orderStatusLabel[s]}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-4 text-sm">
        <label className="inline-flex items-center gap-2">
          <input type="checkbox" checked={unpaid} onChange={(e) => reset(setUnpaid)(e.target.checked)} className="size-4 accent-cobalt" />
          اللي عليها فلوس بس
        </label>
        {date && (
          <button type="button" className="text-cobalt-ink hover:underline" onClick={() => reset(setDate)("")}>
            كل الأيام
          </button>
        )}
      </div>

      <Panel>
        {list.isPending ? (
          <p className="px-4 py-6 text-sm text-ink-3">جاري التحميل…</p>
        ) : list.isError ? (
          <p className="px-4 py-6 text-sm text-crit">{errorText(list.error)}</p>
        ) : list.data.items.length === 0 ? (
          <p className="px-4 py-8 text-center text-sm text-ink-2">
            {q || status || unpaid ? "مفيش طلبات بالبحث ده." : date ? "مفيش طلبات في اليوم ده." : "لسه مفيش طلبات."}
          </p>
        ) : (
          <div className="relative overflow-x-auto">
            <table className={`w-full min-w-[52rem] text-sm ${list.isPlaceholderData ? "opacity-60" : ""}`}>
              <thead className="text-xs text-ink-3">
                <tr className="border-b border-line">
                  <th className="px-4 py-2 text-start font-medium">الطلب</th>
                  <th className="px-4 py-2 text-start font-medium">المريض</th>
                  <th className="px-4 py-2 text-start font-medium">الفرع</th>
                  <th className="px-4 py-2 text-start font-medium">الحالة</th>
                  <th className="px-4 py-2 text-end font-medium">الإجمالي</th>
                  <th className="px-4 py-2 text-start font-medium">الفاتورة</th>
                </tr>
              </thead>
              <tbody>
                {list.data.items.map((o) => (
                  <tr key={o.id} className="border-b border-line-2 last:border-0 hover:bg-bench">
                    <td className="px-4 py-3">
                      <Link href={`/orders/${o.id}`} className="font-mono text-xs font-medium text-cobalt-ink hover:underline" dir="ltr">
                        {o.orderNo}
                      </Link>
                      <p className="text-xs text-ink-3">
                        {fmtDate(o.createdAt, true)}
                        {o.priority !== "ROUTINE" && <span className="ms-1 font-medium text-crit">{priorityLabel[o.priority]}</span>}
                      </p>
                    </td>
                    <td className="px-4 py-3">
                      <Link href={`/patients/${o.patient.id}`} className="hover:underline">
                        {o.patient.fullNameAr}
                      </Link>
                      <p className="font-mono text-xs text-ink-3" dir="ltr">
                        {o.patient.patientNo}
                      </p>
                    </td>
                    <td className="px-4 py-3 text-ink-2">{o.branch.nameAr}</td>
                    <td className="px-4 py-3">
                      <Tag tone={o.status === "CANCELLED" ? "quiet" : "info"}>{orderStatusLabel[o.status]}</Tag>
                      <p className="mt-1 text-xs text-ink-3">
                        <bdi>{o.items}</bdi> {o.items === 1 ? "بند" : "بنود"}
                      </p>
                    </td>
                    <td className="px-4 py-3 text-end">
                      <Money amount={o.total} currency={cur} />
                    </td>
                    <td className="px-4 py-3">
                      {o.invoice ? (
                        <>
                          <Tag tone={invoiceTone[o.invoice.status]}>{invoiceStatusLabel[o.invoice.status]}</Tag>
                          {o.invoice.balanceDue !== "0.00" && (
                            <p className="mt-1 text-xs text-warn">
                              باقي <Money amount={o.invoice.balanceDue} currency={cur} />
                            </p>
                          )}
                        </>
                      ) : (
                        <span className="text-ink-3">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {list.data && list.data.total > PAGE_SIZE && (
          <div className="flex items-center justify-between gap-2 border-t border-line px-4 py-2 text-sm">
            <span className="text-ink-3">
              صفحة <bdi>{page}</bdi> من <bdi>{pages}</bdi> ، <bdi>{list.data.total}</bdi> طلب
            </span>
            <div className="flex gap-2">
              <Button className="px-2.5 py-1" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                السابقة
              </Button>
              <Button className="px-2.5 py-1" disabled={page >= pages} onClick={() => setPage(page + 1)}>
                التالية
              </Button>
            </div>
          </div>
        )}
      </Panel>

      <DiscountLimitDialog open={limits} onClose={() => setLimits(false)} />
    </div>
  );
}

function DiscountLimitDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const s = useBillingSettings();
  const [value, setValue] = useState<string | null>(null);
  const save = useLabMutation((v: string) => labApi.put("/v1/settings/billing", { discountLimitPercent: v }), onClose);
  const shown = value ?? s.data?.discountLimitPercent ?? "";
  return (
    <Dialog open={open} onClose={onClose} title="حد الخصم للموظفين">
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate(shown.trim());
        }}
      >
        <p className="text-sm text-ink-2">
          أقصى نسبة خصم يقدر أي موظف بيسجل طلبات يديها من غير صلاحية الخصومات. صفر يعني الخصم محتاج صلاحية الخصومات دايماً.
        </p>
        <Field label="أقصى خصم (%)">
          <Input ltr inputMode="decimal" value={shown} onChange={(e) => setValue(e.target.value)} required />
        </Field>
        {save.isError && <Notice>{errorText(save.error)}</Notice>}
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>
            إلغاء
          </Button>
          <Button tone="primary" busy={save.isPending}>
            حفظ
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
