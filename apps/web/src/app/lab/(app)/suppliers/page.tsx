"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { Dialog } from "@/components/dialog";
import { Money } from "@/components/lab";
import { Button, Input, Notice, Panel } from "@/components/ui";
import { errorText, labApi, useLab } from "../../context";
import { can, currencyLabel, type Supplier, Tag } from "../../model";
import { SupplierForm } from "./form";

export default function Suppliers() {
  const c = useLab();
  const cur = currencyLabel(c.lab.currency);
  const manages = can(c.access, "finance.suppliers") || can(c.access, "inventory.suppliers");
  const [q, setQ] = useState("");
  const [showInactive, setShowInactive] = useState(false);
  const [adding, setAdding] = useState(false);
  const qs = new URLSearchParams({ active: showInactive ? "all" : "1", ...(q.trim() ? { q: q.trim() } : {}) }).toString();
  const list = useQuery({ queryKey: ["suppliers", qs], queryFn: () => labApi.get<Supplier[]>(`/v1/suppliers?${qs}`) });
  const payable = (list.data ?? []).reduce((n, s) => n + Number(s.payable.replace(".", "")), 0);

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold">الموردين</h1>
          <p className="text-sm text-ink-2">الشركات والناس اللي المعمل بيدفعلهم. حساب كل مورد هو المصروفات المتسجلة عليه.</p>
        </div>
        {manages && (
          <Button tone="primary" onClick={() => setAdding(true)}>
            ضيف مورد
          </Button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="w-64">
          <Input placeholder="دوّر باسم المورد" aria-label="دوّر باسم المورد" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} />
          اعرض الموقوفين كمان
        </label>
      </div>

      <Panel
        title={
          payable > 0 ? (
            <span>
              مستحق للموردين (معتمد ولسه متصرفش): <Money amount={(payable / 100).toFixed(2)} currency={cur} />
            </span>
          ) : undefined
        }
      >
        {list.isPending ? (
          <p className="p-4 text-sm text-ink-3">جاري التحميل…</p>
        ) : list.isError ? (
          <div className="p-4">
            <Notice>{errorText(list.error)}</Notice>
          </div>
        ) : list.data.length === 0 ? (
          <p className="p-6 text-center text-sm text-ink-2">{q ? "مفيش مورد بالاسم ده." : manages ? "مفيش موردين لسه. ضيف أول مورد." : "مفيش موردين لسه."}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[40rem] text-sm">
              <thead className="text-xs text-ink-3">
                <tr className="border-b border-line">
                  <th className="px-4 py-2 text-start font-medium">المورد</th>
                  <th className="px-4 py-2 text-end font-medium">مستني اعتماد</th>
                  <th className="px-4 py-2 text-end font-medium">مستحق</th>
                  <th className="px-4 py-2 text-end font-medium">اتدفع</th>
                </tr>
              </thead>
              <tbody>
                {list.data.map((s) => (
                  <tr key={s.id} className="border-b border-line-2 last:border-0">
                    <td className="px-4 py-3">
                      <Link href={`/suppliers/${s.id}`} className="font-medium text-cobalt hover:underline">
                        {s.name}
                      </Link>
                      {!s.isActive && (
                        <span className="ms-2">
                          <Tag>موقوف</Tag>
                        </span>
                      )}
                      {s.phone && (
                        <p className="text-xs text-ink-3">
                          <bdi dir="ltr">{s.phone}</bdi>
                        </p>
                      )}
                    </td>
                    <td className="px-4 py-3 text-end">
                      <Money amount={s.pending} currency={cur} />
                    </td>
                    <td className={`px-4 py-3 text-end ${s.payable !== "0.00" ? "font-bold text-warn" : ""}`}>
                      <Money amount={s.payable} currency={cur} />
                    </td>
                    <td className="px-4 py-3 text-end">
                      <Money amount={s.paid} currency={cur} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <Dialog open={adding} onClose={() => setAdding(false)} title="مورد جديد" wide>
        {adding && <SupplierForm onDone={() => setAdding(false)} onCancel={() => setAdding(false)} />}
      </Dialog>
    </div>
  );
}
