"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { Dialog } from "@/components/dialog";
import { Button, Field, Input, Notice, Panel, Select } from "@/components/ui";
import { errorText, labApi, useLab } from "../../context";
import { can, fmtDate, type InventoryCategory, inventoryCategoryLabel, type InventoryItem, type StockPage, Tag } from "../../model";
import { IssueForm, ItemForm, MANAGE, MOVE, ReceiveForm, VIEW } from "./forms";

type Show = "all" | "low" | "expiring" | "expired";
const filters: { key: Show; label: string }[] = [
  { key: "all", label: "الكل" },
  { key: "low", label: "ناقص عن الحد الأدنى" },
  { key: "expiring", label: "صلاحيته قربت" },
  { key: "expired", label: "فيه منتهي" },
];

export default function InventoryPage() {
  return (
    <Suspense fallback={<p className="text-sm text-ink-3">جاري التحميل…</p>}>
      <Inventory />
    </Suspense>
  );
}

function Inventory() {
  const c = useLab();
  const params = useSearchParams();
  const branches = c.branches.filter((b) => b.isActive && can(c.access, VIEW, b.id));
  const [branchId, setBranchId] = useState(() => branches.find((b) => b.id === params.get("branch"))?.id ?? branches[0]?.id ?? "");
  const [show, setShow] = useState<Show>((params.get("show") as Show) ?? "all");
  const [q, setQ] = useState("");
  const [category, setCategory] = useState<InventoryCategory | "">("");
  const [dialog, setDialog] = useState<"item" | "receive" | "issue" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const qs = new URLSearchParams({ branchId, show, ...(q.trim() ? { q: q.trim() } : {}), ...(category ? { category } : {}) }).toString();
  const stock = useQuery({ queryKey: ["inventory", qs], queryFn: () => labApi.get<StockPage>(`/v1/inventory/stock?${qs}`), enabled: !!branchId });
  const items = useQuery({ queryKey: ["inventory-items", "active"], queryFn: () => labApi.get<InventoryItem[]>("/v1/inventory/items?active=1") });

  if (branches.length === 0) return <Notice>مش مسموحلك تشوف مخزن أي فرع.</Notice>;
  const branchName = branches.find((b) => b.id === branchId)?.nameAr;
  const counts = stock.data?.counts;
  const close = (msg?: string) => {
    setDialog(null);
    if (msg) setNotice(msg);
  };

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold">المخزون</h1>
          <p className="text-sm text-ink-2">الموجود في مخزن كل فرع بالدفعة وتاريخ الصلاحية. أي حركة بتتسجل باسم اللي عملها.</p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          {branches.length > 1 && (
            <div className="w-48">
              <Field label="الفرع">
                <Select value={branchId} onChange={(e) => setBranchId(e.target.value)}>
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.nameAr}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
          )}
          {can(c.access, MOVE, branchId) && (
            <Button tone="primary" onClick={() => (setNotice(null), setDialog("issue"))}>
              اصرف للاستخدام
            </Button>
          )}
          {can(c.access, MANAGE, branchId) && (
            <Button onClick={() => (setNotice(null), setDialog("receive"))}>دخّل رصيد</Button>
          )}
          {can(c.access, MANAGE) && <Button onClick={() => (setNotice(null), setDialog("item"))}>ضيف صنف</Button>}
        </div>
      </div>

      <div className="flex flex-wrap gap-1" role="group" aria-label="اعرض">
        {filters.map((f) => (
          <button
            key={f.key}
            type="button"
            aria-pressed={show === f.key}
            onClick={() => setShow(f.key)}
            className={`rounded-md border px-3 py-1.5 text-sm ${show === f.key ? "border-cobalt bg-cobalt text-white" : "border-line bg-paper hover:bg-bench"}`}
          >
            {f.label}
            {counts && f.key !== "all" && counts[f.key] > 0 && (
              <span className={`ms-1.5 rounded-full px-1.5 text-xs ${show === f.key ? "bg-white/20" : f.key === "expiring" ? "bg-warn-wash text-warn" : "bg-crit-wash text-crit"}`}>{counts[f.key]}</span>
            )}
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <div className="w-64">
          <Input placeholder="دوّر بالاسم أو الكود" aria-label="دوّر بالاسم أو الكود" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="w-48">
          <Select aria-label="النوع" value={category} onChange={(e) => setCategory(e.target.value as InventoryCategory | "")}>
            <option value="">كل الأنواع</option>
            {Object.entries(inventoryCategoryLabel).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </Select>
        </div>
      </div>

      {notice && <Notice tone="ok">{notice}</Notice>}

      <Panel title={branchName ? `مخزن ${branchName}` : undefined}>
        {stock.isPending ? (
          <p className="p-4 text-sm text-ink-3">جاري التحميل…</p>
        ) : stock.isError ? (
          <div className="p-4">
            <Notice>{errorText(stock.error)}</Notice>
          </div>
        ) : stock.data.items.length === 0 ? (
          <p className="p-6 text-center text-sm text-ink-2">
            {show !== "all" || q || category ? "مفيش أصناف بالشروط دي." : can(c.access, MANAGE) ? "مفيش أصناف لسه. ابدأ بإضافة الأصناف، وبعدها دخّل الرصيد الموجود." : "مفيش أصناف لسه."}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[44rem] text-sm">
              <thead className="text-xs text-ink-3">
                <tr className="border-b border-line">
                  <th className="px-4 py-2 text-start font-medium">الصنف</th>
                  <th className="px-4 py-2 text-end font-medium">الصالح للاستخدام</th>
                  <th className="px-4 py-2 text-end font-medium">الحد الأدنى</th>
                  <th className="px-4 py-2 text-start font-medium">أقرب صلاحية</th>
                  <th className="px-4 py-2 text-start font-medium">ملاحظات</th>
                </tr>
              </thead>
              <tbody>
                {stock.data.items.map((r) => (
                  <tr key={r.item.id} className="border-b border-line-2 last:border-0" data-testid={`stock-${r.item.sku}`}>
                    <td className="px-4 py-3">
                      <Link href={`/inventory/items/${r.item.id}?branch=${branchId}`} className="font-medium text-cobalt hover:underline">
                        {r.item.nameAr}
                      </Link>
                      <p className="text-xs text-ink-3">
                        <bdi dir="ltr">{r.item.sku}</bdi> ، {inventoryCategoryLabel[r.item.category]}
                      </p>
                    </td>
                    <td className={`px-4 py-3 text-end font-bold whitespace-nowrap ${r.low ? "text-crit" : ""}`} data-testid="usable">
                      {r.usable} <span className="font-normal text-ink-3">{r.item.unit}</span>
                    </td>
                    <td className="px-4 py-3 text-end whitespace-nowrap text-ink-2">{r.item.minStockLevel === "0" ? "—" : r.item.minStockLevel}</td>
                    <td className="px-4 py-3 whitespace-nowrap">{r.nearestExpiry ? fmtDate(r.nearestExpiry) : r.item.trackBatches && r.usable !== "0" ? "من غير صلاحية" : "—"}</td>
                    <td className="px-4 py-3"><div className="flex flex-wrap gap-1">
                      {r.low && <Tag tone="crit">ناقص، اطلب</Tag>}
                      {r.expiringSoon !== "0" && (
                        <Tag tone="warn">
                          {r.expiringSoon} صلاحيتها في {stock.data.days} يوم
                        </Tag>
                      )}
                      {r.expired !== "0" && <Tag tone="crit">{r.expired} منتهي، شيله</Tag>}
                      {!r.item.isActive && <Tag>موقوف</Tag>}
                    </div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <Dialog open={dialog === "item"} onClose={() => close()} title="صنف جديد" wide>
        {dialog === "item" && <ItemForm onDone={(i) => close(`اتضاف الصنف ${i.nameAr}. دخّل الرصيد الموجود منه.`)} onCancel={() => close()} />}
      </Dialog>
      <Dialog open={dialog === "receive"} onClose={() => close()} title={`دخّل رصيد لمخزن ${branchName ?? ""}`} wide>
        {dialog === "receive" && <ReceiveForm branchId={branchId} items={items.data ?? []} onDone={() => close("اتسجل الرصيد ودخل المخزن.")} onCancel={() => close()} />}
      </Dialog>
      <Dialog open={dialog === "issue"} onClose={() => close()} title={`صرف من مخزن ${branchName ?? ""}`} wide>
        {dialog === "issue" && (
          <IssueForm
            branchId={branchId}
            items={items.data ?? []}
            onDone={(r) => close(r.batches.length > 1 ? `اتصرف من ${r.batches.length} دفعات، الأقرب في الصلاحية الأول.` : "اتصرف.")}
            onCancel={() => close()}
          />
        )}
      </Dialog>
    </div>
  );
}
