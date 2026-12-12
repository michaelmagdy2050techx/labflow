"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { Dialog } from "@/components/dialog";
import { Money } from "@/components/lab";
import { Button, Notice, Panel } from "@/components/ui";
import { errorText, labApi, useLab, useLabMutation } from "../../../../context";
import { can, currencyLabel, fmtDate, inventoryCategoryLabel, type InventoryItem, type ItemDetail, movementIn, movementLabel, type StockBatch, Tag } from "../../../../model";
import { type BatchAction, BatchForm, IssueForm, ItemForm, MANAGE, MOVE, ReceiveForm, VIEW } from "../../forms";

export default function ItemPage() {
  return (
    <Suspense fallback={<p className="text-sm text-ink-3">جاري التحميل…</p>}>
      <Item />
    </Suspense>
  );
}

const actionTitle: Record<BatchAction, string> = { dispose: "خروج هالك أو منتهي", adjust: "تسوية جرد", transfer: "تحويل لفرع تاني" };

/** One item in one branch store: its batches (with actions per batch) and its movement history there. */
function Item() {
  const { id } = useParams<{ id: string }>();
  const c = useLab();
  const cur = currencyLabel(c.lab.currency);
  const branches = c.branches.filter((b) => b.isActive && can(c.access, VIEW, b.id));
  const asked = useSearchParams().get("branch");
  const branchId = branches.find((b) => b.id === asked)?.id ?? branches[0]?.id ?? "";
  const [dialog, setDialog] = useState<"edit" | "receive" | "issue" | null>(null);
  const [batchAction, setBatchAction] = useState<{ action: BatchAction; batch: StockBatch } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const d = useQuery({ queryKey: ["inventory-item", id, branchId], queryFn: () => labApi.get<ItemDetail>(`/v1/inventory/items/${id}?branchId=${branchId}`), enabled: !!branchId });
  const toggle = useLabMutation((active: boolean) => labApi.patch<InventoryItem>(`/v1/inventory/items/${id}`, { isActive: active }));

  if (!branchId) return <Notice>مش مسموحلك تشوف مخزن أي فرع.</Notice>;
  if (d.isPending) return <p className="text-sm text-ink-3">جاري التحميل…</p>;
  if (d.isError) return <Notice>{errorText(d.error)}</Notice>;
  const { item, batches, movements } = d.data;
  const branchName = branches.find((b) => b.id === branchId)?.nameAr;
  const moves = can(c.access, MOVE, branchId);
  const manages = can(c.access, MANAGE, branchId);
  const canTransfer = moves && c.branches.filter((b) => b.isActive).length > 1;
  const done = (msg: string) => {
    setDialog(null);
    setBatchAction(null);
    setNotice(msg);
  };

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link href={`/inventory?branch=${branchId}`} className="text-sm text-ink-3 hover:underline">
            مخزن {branchName}
          </Link>
          <h1 className="text-xl font-bold">
            {item.nameAr} {!item.isActive && <Tag>موقوف</Tag>}
          </h1>
          <p className="text-sm text-ink-2">
            <bdi dir="ltr">{item.sku}</bdi> ، {inventoryCategoryLabel[item.category]} ، بالـ{item.unit}
            {item.trackBatches ? " ، بيتتبع بالدفعة والصلاحية" : ""}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {moves && item.isActive && (
            <Button tone="primary" onClick={() => (setNotice(null), setDialog("issue"))}>
              اصرف للاستخدام
            </Button>
          )}
          {manages && item.isActive && <Button onClick={() => (setNotice(null), setDialog("receive"))}>دخّل رصيد</Button>}
          {can(c.access, MANAGE) && <Button onClick={() => setDialog("edit")}>عدّل الصنف</Button>}
          {can(c.access, MANAGE) && (
            <Button busy={toggle.isPending} onClick={() => toggle.mutate(!item.isActive)}>
              {item.isActive ? "وقّف الصنف" : "رجّع الصنف"}
            </Button>
          )}
        </div>
      </div>
      {notice && <Notice tone="ok">{notice}</Notice>}
      {toggle.isError && <Notice>{errorText(toggle.error)}</Notice>}

      <Panel>
        <dl className="grid grid-cols-2 sm:grid-cols-3">
          <div className="px-4 py-3">
            <dt className="text-xs text-ink-2">الصالح للاستخدام</dt>
            <dd className={`mt-0.5 text-2xl font-bold ${d.data.low ? "text-crit" : ""}`} data-testid="item-usable">
              {d.data.usable} <span className="text-sm font-normal text-ink-3">{item.unit}</span>
            </dd>
            {d.data.low && <dd className="text-xs text-crit">أقل من الحد الأدنى، اعمل أمر شراء.</dd>}
          </div>
          <div className="border-line px-4 py-3 sm:border-s">
            <dt className="text-xs text-ink-2">الحد الأدنى في الفرع</dt>
            <dd className="mt-0.5 text-lg font-bold">{item.minStockLevel === "0" ? "مفيش" : `${item.minStockLevel} ${item.unit}`}</dd>
          </div>
          <div className="border-line px-4 py-3 sm:border-s">
            <dt className="text-xs text-ink-2">كمية الطلب المعتادة</dt>
            <dd className="mt-0.5 text-lg font-bold">{item.reorderQuantity ? `${item.reorderQuantity} ${item.unit}` : "—"}</dd>
          </div>
        </dl>
      </Panel>

      <Panel title="الدفعات الموجودة">
        {batches.length === 0 ? (
          <p className="p-6 text-center text-sm text-ink-2">مفيش رصيد من الصنف ده في مخزن {branchName}.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[44rem] text-sm">
              <thead className="text-xs text-ink-3">
                <tr className="border-b border-line">
                  <th className="px-4 py-2 text-start font-medium">الدفعة</th>
                  <th className="px-4 py-2 text-start font-medium">الصلاحية</th>
                  <th className="px-4 py-2 text-end font-medium">الكمية</th>
                  <th className="px-4 py-2 text-start font-medium">المورد والتكلفة</th>
                  <th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody>
                {batches.map((b) => (
                  <tr key={b.id} className={`border-b border-line-2 last:border-0 ${b.expired ? "bg-crit-wash/40" : ""}`} data-testid={`batch-${b.batchNo ?? "general"}`}>
                    <td className="px-4 py-3">{b.batchNo ? <bdi dir="ltr">{b.batchNo}</bdi> : <span className="text-ink-3">من غير رقم دفعة</span>}</td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      {b.expiresAt ? fmtDate(b.expiresAt) : "—"}
                      {b.expired && (
                        <span className="ms-2">
                          <Tag tone="crit">منتهي</Tag>
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-end font-bold whitespace-nowrap">
                      {b.quantity} <span className="font-normal text-ink-3">{item.unit}</span>
                    </td>
                    <td className="px-4 py-3 text-xs text-ink-2">
                      {b.supplier?.name ?? "—"}
                      {b.unitCost && (
                        <p>
                          <Money amount={b.unitCost} currency={cur} /> للوحدة
                        </p>
                      )}
                    </td>
                    <td className="px-4 py-3 text-end whitespace-nowrap">
                      <div className="flex justify-end gap-1">
                        {moves && (
                          <Button className="text-xs" onClick={() => (setNotice(null), setBatchAction({ action: "dispose", batch: b }))}>
                            {b.expired ? "شيل المنتهي" : "هالك"}
                          </Button>
                        )}
                        {canTransfer && !b.expired && (
                          <Button className="text-xs" onClick={() => (setNotice(null), setBatchAction({ action: "transfer", batch: b }))}>
                            حوّل
                          </Button>
                        )}
                        {manages && (
                          <Button className="text-xs" onClick={() => (setNotice(null), setBatchAction({ action: "adjust", batch: b }))}>
                            جرد
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <Panel title="آخر الحركات في الفرع">
        {movements.length === 0 ? (
          <p className="p-6 text-center text-sm text-ink-2">مفيش حركة لسه.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[44rem] text-sm">
              <thead className="text-xs text-ink-3">
                <tr className="border-b border-line">
                  <th className="px-4 py-2 text-start font-medium">الوقت</th>
                  <th className="px-4 py-2 text-start font-medium">الحركة</th>
                  <th className="px-4 py-2 text-end font-medium">الكمية</th>
                  <th className="px-4 py-2 text-start font-medium">الدفعة</th>
                  <th className="px-4 py-2 text-start font-medium">مين وليه</th>
                </tr>
              </thead>
              <tbody>
                {movements.map((m) => (
                  <tr key={m.id} className="border-b border-line-2 last:border-0">
                    <td className="px-4 py-2 whitespace-nowrap text-ink-2">{fmtDate(m.at, true)}</td>
                    <td className="px-4 py-2">
                      {movementLabel[m.type]}
                      {m.refType === "PURCHASE_ORDER" && m.refId && (
                        <Link href={`/purchase-orders/${m.refId}`} className="ms-1 text-xs text-cobalt hover:underline">
                          (أمر الشراء)
                        </Link>
                      )}
                    </td>
                    <td className={`px-4 py-2 text-end font-medium whitespace-nowrap ${movementIn(m.type) ? "text-ok" : ""}`}>
                      <bdi dir="ltr">
                        {movementIn(m.type) ? "+" : "−"}
                        {m.quantity}
                      </bdi>
                    </td>
                    <td className="px-4 py-2 text-xs">{m.batch?.batchNo ? <bdi dir="ltr">{m.batch.batchNo}</bdi> : "—"}</td>
                    <td className="px-4 py-2 text-xs text-ink-2">
                      {m.actor.fullNameAr}
                      {m.reason && <p className="text-ink-3">{m.reason}</p>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <Dialog open={dialog === "edit"} onClose={() => setDialog(null)} title="بيانات الصنف" wide>
        {dialog === "edit" && <ItemForm item={item} onDone={() => done("اتحفظت بيانات الصنف.")} onCancel={() => setDialog(null)} />}
      </Dialog>
      <Dialog open={dialog === "receive"} onClose={() => setDialog(null)} title={`دخّل رصيد لمخزن ${branchName ?? ""}`} wide>
        {dialog === "receive" && <ReceiveForm branchId={branchId} items={[item]} itemId={item.id} onDone={() => done("اتسجل الرصيد ودخل المخزن.")} onCancel={() => setDialog(null)} />}
      </Dialog>
      <Dialog open={dialog === "issue"} onClose={() => setDialog(null)} title={`صرف ${item.nameAr}`} wide>
        {dialog === "issue" && <IssueForm branchId={branchId} items={[item]} itemId={item.id} onDone={() => done("اتصرف.")} onCancel={() => setDialog(null)} />}
      </Dialog>
      <Dialog open={!!batchAction} onClose={() => setBatchAction(null)} title={batchAction ? actionTitle[batchAction.action] : ""} wide>
        {batchAction && (
          <BatchForm
            action={batchAction.action}
            batch={batchAction.batch}
            unit={item.unit}
            onDone={() => done(batchAction.action === "transfer" ? "اتحولت الكمية للفرع التاني." : "اتسجلت الحركة.")}
            onCancel={() => setBatchAction(null)}
          />
        )}
      </Dialog>
    </div>
  );
}
