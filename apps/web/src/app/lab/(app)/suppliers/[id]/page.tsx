"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { Dialog } from "@/components/dialog";
import { Money } from "@/components/lab";
import { Button, Notice, Panel } from "@/components/ui";
import { errorText, labApi, useLab, useLabMutation } from "../../../context";
import { can, currencyLabel, expenseStatusLabel, expenseTone, fmtDate, payMethodLabel, type Supplier, type SupplierStatement, Tag } from "../../../model";
import { SupplierForm } from "../form";

/** A supplier's details and statement: what was recorded against them, what is owed and what was paid. */
export default function SupplierPage() {
  const { id } = useParams<{ id: string }>();
  const c = useLab();
  const cur = currencyLabel(c.lab.currency);
  const manages = can(c.access, "finance.suppliers") || can(c.access, "inventory.suppliers");
  const [editing, setEditing] = useState(false);
  const st = useQuery({ queryKey: ["supplier", id], queryFn: () => labApi.get<SupplierStatement>(`/v1/suppliers/${id}`) });
  const toggle = useLabMutation((active: boolean) => labApi.patch<Supplier>(`/v1/suppliers/${id}`, { isActive: active }));

  if (st.isPending) return <p className="text-sm text-ink-3">جاري التحميل…</p>;
  if (st.isError) return <Notice>{errorText(st.error)}</Notice>;
  const s = st.data;

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link href="/suppliers" className="text-sm text-ink-3 hover:underline">
            الموردين
          </Link>
          <h1 className="text-xl font-bold">
            {s.name} {!s.isActive && <Tag>موقوف</Tag>}
          </h1>
          <p className="text-sm text-ink-2">
            {[s.phone, s.email, s.taxNumber && `رقم ضريبي ${s.taxNumber}`].filter(Boolean).map((x, i) => (
              <span key={i} className="me-3">
                <bdi dir="ltr">{x}</bdi>
              </span>
            ))}
          </p>
          {s.address && <p className="text-sm text-ink-3">{s.address}</p>}
        </div>
        {manages && (
          <div className="flex gap-2">
            <Button onClick={() => setEditing(true)}>عدّل البيانات</Button>
            <Button busy={toggle.isPending} onClick={() => toggle.mutate(!s.isActive)}>
              {s.isActive ? "وقّف المورد" : "رجّع المورد"}
            </Button>
          </div>
        )}
      </div>
      {toggle.isError && <Notice>{errorText(toggle.error)}</Notice>}

      <Panel>
        <dl className="grid grid-cols-3">
          {(
            [
              ["مستني اعتماد", s.pending, ""],
              ["مستحق ليه (معتمد ولسه متصرفش)", s.payable, s.payable !== "0.00" ? "text-warn" : ""],
              ["اتدفعله", s.paid, ""],
            ] as const
          ).map(([label, v, tone]) => (
            <div key={label} className="border-line px-4 py-3 first:border-s-0 sm:border-s">
              <dt className="text-xs text-ink-2">{label}</dt>
              <dd className={`mt-0.5 text-lg font-bold ${tone}`} data-testid={`supplier-${label}`}>
                <Money amount={v} currency={cur} />
              </dd>
            </div>
          ))}
        </dl>
      </Panel>

      <Panel title="كشف الحساب">
        {s.expenses.length === 0 ? (
          <p className="p-6 text-center text-sm text-ink-2">مفيش مصروفات متسجلة على المورد ده في فروعك.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[40rem] text-sm">
              <thead className="text-xs text-ink-3">
                <tr className="border-b border-line">
                  <th className="px-4 py-2 text-start font-medium">التاريخ</th>
                  <th className="px-4 py-2 text-start font-medium">الوصف</th>
                  <th className="px-4 py-2 text-start font-medium">الحالة</th>
                  <th className="px-4 py-2 text-end font-medium">المبلغ</th>
                </tr>
              </thead>
              <tbody>
                {s.expenses.map((e) => (
                  <tr key={e.id} className="border-b border-line-2 last:border-0">
                    <td className="px-4 py-3 whitespace-nowrap">
                      {fmtDate(e.incurredOn)}
                      <p className="text-xs text-ink-3">
                        <bdi dir="ltr">{e.expenseNo}</bdi>
                      </p>
                    </td>
                    <td className="px-4 py-3">
                      {e.description}
                      <p className="text-xs text-ink-3">
                        {e.category.nameAr} ، {e.branch.nameAr}
                      </p>
                    </td>
                    <td className="px-4 py-3">
                      <Tag tone={expenseTone[e.status]}>{expenseStatusLabel[e.status]}</Tag>
                      {e.status === "PAID" && e.paymentMethod && (
                        <p className="text-xs text-ink-3">
                          {payMethodLabel[e.paymentMethod]} ، {fmtDate(e.paidAt)}
                        </p>
                      )}
                    </td>
                    <td className="px-4 py-3 text-end font-medium whitespace-nowrap">
                      <Money amount={e.amount} currency={cur} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <Dialog open={editing} onClose={() => setEditing(false)} title="بيانات المورد" wide>
        {editing && <SupplierForm s={s} onDone={() => setEditing(false)} onCancel={() => setEditing(false)} />}
      </Dialog>
    </div>
  );
}
