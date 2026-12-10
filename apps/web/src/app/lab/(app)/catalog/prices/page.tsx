"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Money } from "@/components/lab";
import { Input, Notice, Panel, Select } from "@/components/ui";
import { errorText, labApi, useLab } from "../../../context";
import { can, type Package, packageTypeLabel, Tag } from "../../../model";

interface PriceList {
  tests: { id: string; code: string; nameAr: string; nameEn: string; price: string; branchPrice: boolean }[];
  packages: { id: string; code: string; nameAr: string; nameEn: string; type: Package["type"]; price: string }[];
}

/** What a branch actually charges today: only tests offered there, with that branch's own price where it has one. */
export default function Prices() {
  const c = useLab();
  const branches = c.branches.filter((b) => b.isActive && can(c.access, "catalog.read", b.id));
  const [branchId, setBranchId] = useState(branches[0]?.id ?? "");
  const [filter, setFilter] = useState("");
  const list = useQuery({
    queryKey: ["catalog", "price-list", branchId],
    queryFn: () => labApi.get<PriceList>(`/v1/catalog/price-list?branchId=${branchId}`),
    enabled: !!branchId,
  });
  const f = filter.trim().toLowerCase();
  const match = (x: { nameAr: string; nameEn: string; code: string }) => !f || x.nameAr.includes(filter.trim()) || x.nameEn.toLowerCase().includes(f) || x.code.toLowerCase().includes(f);

  return (
    <div>
      <div className="mb-4">
        <h1 className="text-xl font-bold">قايمة أسعار الفروع</h1>
        <p className="text-sm text-ink-2">الأسعار اللي الفرع بيحاسب بيها النهارده: التحاليل الشغالة والمتاحة فيه بس، وبسعر الفرع لو ليه سعر خاص.</p>
      </div>
      {branches.length === 0 ? (
        <Notice tone="warn">مفيش فروع شغالة تقدر تشوف أسعارها.</Notice>
      ) : (
        <>
          <div className="mb-3 grid gap-2 sm:grid-cols-[14rem_1fr]">
            <Select aria-label="الفرع" value={branchId} onChange={(e) => setBranchId(e.target.value)}>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.nameAr}
                </option>
              ))}
            </Select>
            <Input type="search" aria-label="بحث" placeholder="ابحث بالاسم أو الكود" value={filter} onChange={(e) => setFilter(e.target.value)} />
          </div>
          {list.isPending ? (
            <p className="text-sm text-ink-3">جاري التحميل…</p>
          ) : list.isError ? (
            <Notice>{errorText(list.error)}</Notice>
          ) : (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-[2fr_1fr]">
              <Panel title={`التحاليل (${list.data.tests.length})`}>
                {list.data.tests.length === 0 ? (
                  <p className="px-4 py-6 text-sm text-ink-3">مفيش تحاليل متاحة في الفرع ده.</p>
                ) : (
                  <table className="w-full text-sm">
                    <tbody>
                      {list.data.tests.filter(match).map((t) => (
                        <tr key={t.id} className="border-b border-line-2 last:border-0">
                          <td className="px-4 py-2">
                            {t.nameAr}{" "}
                            <span className="font-mono text-xs text-ink-3" dir="ltr">
                              {t.code}
                            </span>
                          </td>
                          <td className="px-4 py-2 text-end">
                            {t.branchPrice && <Tag tone="info">سعر الفرع</Tag>} <Money amount={t.price} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </Panel>
              <Panel title={`الباقات (${list.data.packages.length})`}>
                {list.data.packages.length === 0 ? (
                  <p className="px-4 py-6 text-sm text-ink-3">مفيش باقات شغالة.</p>
                ) : (
                  <ul>
                    {list.data.packages.filter(match).map((p) => (
                      <li key={p.id} className="flex items-center justify-between gap-2 border-b border-line-2 px-4 py-2 text-sm last:border-0">
                        <span>
                          {p.nameAr} <span className="text-xs text-ink-3">{packageTypeLabel[p.type]}</span>
                        </span>
                        <Money amount={p.price} />
                      </li>
                    ))}
                  </ul>
                )}
              </Panel>
            </div>
          )}
        </>
      )}
    </div>
  );
}
