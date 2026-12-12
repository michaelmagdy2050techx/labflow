"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { Money } from "@/components/lab";
import { Button, Field, Notice, Panel, Select } from "@/components/ui";
import { errorText, labApi, useLab } from "../../context";
import { can, currencyLabel, fmtDate, type PoPage, type PoStatus, poStatusLabel, poTone, Tag } from "../../model";
import { PO_APPROVE, PURCHASE } from "./po-form";

const filters: { key: PoStatus | "ALL"; label: string }[] = [
  { key: "ALL", label: "الكل" },
  { key: "DRAFT", label: "مسودة" },
  { key: "SUBMITTED", label: "مستني اعتماد" },
  { key: "APPROVED", label: "مستني الاستلام" },
  { key: "PARTIALLY_RECEIVED", label: "اتستلم جزء" },
  { key: "RECEIVED", label: "اتستلم" },
  { key: "CANCELLED", label: "ملغي" },
];

export default function PurchaseOrders() {
  const c = useLab();
  const cur = currencyLabel(c.lab.currency);
  const branches = c.branches.filter((b) => can(c.access, PURCHASE, b.id) || can(c.access, PO_APPROVE, b.id) || can(c.access, "inventory.manage", b.id));
  const onlyApprover = can(c.access, PO_APPROVE) && !can(c.access, PURCHASE);
  const [status, setStatus] = useState<PoStatus | "ALL">(onlyApprover ? "SUBMITTED" : "ALL");
  const [branchId, setBranchId] = useState("");
  const [page, setPage] = useState(1);
  const qs = new URLSearchParams({ page: String(page), pageSize: "25", ...(status !== "ALL" ? { status } : {}), ...(branchId ? { branchId } : {}) }).toString();
  const list = useQuery({ queryKey: ["purchase-orders", qs], queryFn: () => labApi.get<PoPage>(`/v1/purchase-orders?${qs}`) });

  if (branches.length === 0) return <Notice>مش مسموحلك تشوف أوامر الشراء في أي فرع.</Notice>;
  const counts = list.data?.counts ?? {};

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold">أوامر الشراء</h1>
          <p className="text-sm text-ink-2">حد يكتب الأمر، وحد تاني يعتمده، وبعدين البضاعة تتستلم في مخزن الفرع بالدفعة والصلاحية.</p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          {branches.length > 1 && (
            <div className="w-48">
              <Field label="الفرع">
                <Select
                  value={branchId}
                  onChange={(e) => {
                    setBranchId(e.target.value);
                    setPage(1);
                  }}
                >
                  <option value="">كل الفروع</option>
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.nameAr}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
          )}
          {can(c.access, PURCHASE) && (
            <Link href="/purchase-orders/new" className="rounded-md bg-cobalt px-3 py-2 text-sm font-medium text-white hover:bg-cobalt-ink">
              أمر شراء جديد
            </Link>
          )}
        </div>
      </div>

      <div className="flex flex-wrap gap-1" role="group" aria-label="الحالة">
        {filters.map((f) => (
          <button
            key={f.key}
            type="button"
            aria-pressed={status === f.key}
            onClick={() => {
              setStatus(f.key);
              setPage(1);
            }}
            className={`rounded-md border px-3 py-1.5 text-sm ${status === f.key ? "border-cobalt bg-cobalt text-white" : "border-line bg-paper hover:bg-bench"}`}
          >
            {f.label}
            {f.key !== "ALL" && counts[f.key] ? <span className={`ms-1.5 text-xs ${status === f.key ? "text-white/80" : "text-ink-3"}`}>({counts[f.key]})</span> : null}
          </button>
        ))}
      </div>

      <Panel>
        {list.isPending ? (
          <p className="p-4 text-sm text-ink-3">جاري التحميل…</p>
        ) : list.isError ? (
          <div className="p-4">
            <Notice>{errorText(list.error)}</Notice>
          </div>
        ) : list.data.items.length === 0 ? (
          <p className="p-6 text-center text-sm text-ink-2">{status === "ALL" ? "مفيش أوامر شراء لسه." : "مفيش أوامر بالحالة دي."}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[44rem] text-sm">
              <thead className="text-xs text-ink-3">
                <tr className="border-b border-line">
                  <th className="px-4 py-2 text-start font-medium">الأمر</th>
                  <th className="px-4 py-2 text-start font-medium">المورد</th>
                  <th className="px-4 py-2 text-end font-medium">الإجمالي</th>
                  <th className="px-4 py-2 text-start font-medium">الحالة</th>
                </tr>
              </thead>
              <tbody>
                {list.data.items.map((po) => (
                  <tr key={po.id} className="border-b border-line-2 last:border-0">
                    <td className="px-4 py-3">
                      <Link href={`/purchase-orders/${po.id}`} className="font-medium text-cobalt hover:underline">
                        <bdi dir="ltr">{po.poNo}</bdi>
                      </Link>
                      <p className="text-xs text-ink-3">
                        {fmtDate(po.createdAt)} ، {po.branch.nameAr} ، {po.createdBy.fullNameAr}
                      </p>
                    </td>
                    <td className="px-4 py-3">
                      {po.supplier.name}
                      <p className="text-xs text-ink-3">{po.lines.length} صنف</p>
                    </td>
                    <td className="px-4 py-3 text-end font-bold whitespace-nowrap">
                      <Money amount={po.total} currency={cur} />
                    </td>
                    <td className="px-4 py-3">
                      <Tag tone={poTone[po.status]}>{poStatusLabel[po.status]}</Tag>
                      {po.expense && <p className="mt-1 text-xs text-ink-3">اتسجل كمصروف <bdi dir="ltr">{po.expense.expenseNo}</bdi></p>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {list.data && list.data.total > list.data.pageSize && (
          <div className="flex items-center justify-between border-t border-line px-4 py-2 text-sm">
            <Button disabled={page === 1} onClick={() => setPage(page - 1)}>
              اللي قبل
            </Button>
            <span className="text-ink-3">
              صفحة {page} من {Math.ceil(list.data.total / list.data.pageSize)}
            </span>
            <Button disabled={page * list.data.pageSize >= list.data.total} onClick={() => setPage(page + 1)}>
              اللي بعد
            </Button>
          </div>
        )}
      </Panel>
    </div>
  );
}
