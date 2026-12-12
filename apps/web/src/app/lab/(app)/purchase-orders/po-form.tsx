"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { Money } from "@/components/lab";
import { Button, Field, Input, Notice, Select, Textarea } from "@/components/ui";
import { errorText, labApi, useLab, useLabMutation } from "../../context";
import { AMOUNT } from "../catalog/hooks";
import { can, currencyLabel, type InventoryItem, type PurchaseOrder, type StockPage, type Supplier } from "../../model";
import { goodQty, todayIn } from "../inventory/forms";

export const PURCHASE = "inventory.purchase";
export const PO_APPROVE = "inventory.purchase.approve";

interface Line {
  key: number;
  itemId: string;
  quantity: string;
  unitCost: string;
}

/** quantity (3 decimals) × unit cost (2 decimals) in whole piastres, half-up, with integers only. */
export function lineCents(quantity: string, unitCost: string): bigint | null {
  if (!goodQty(quantity) || !AMOUNT.test(unitCost.trim())) return null;
  const [qi, qf = ""] = quantity.trim().split(".");
  const [ci, cf = ""] = unitCost.trim().split(".");
  const milli = BigInt(qi!) * 1000n + BigInt(qf.padEnd(3, "0"));
  const cents = BigInt(ci!) * 100n + BigInt(cf.padEnd(2, "0"));
  return (milli * cents + 500n) / 1000n;
}
export const centsText = (c: bigint) => `${c / 100n}.${(c % 100n).toString().padStart(2, "0")}`;

let nextKey = 1;
const blank = (): Line => ({ key: nextKey++, itemId: "", quantity: "", unitCost: "" });

/** New purchase order, or editing a draft. */
export function PoForm({ po, onDone, onCancel }: { po?: PurchaseOrder; onDone: (po: PurchaseOrder) => void; onCancel: () => void }) {
  const c = useLab();
  const cur = currencyLabel(c.lab.currency);
  const branches = c.branches.filter((b) => b.isActive && can(c.access, PURCHASE, b.id));
  const [branchId, setBranchId] = useState(po?.branchId ?? branches[0]?.id ?? "");
  const [supplierId, setSupplierId] = useState(po?.supplier.id ?? "");
  const [expectedAt, setExpectedAt] = useState(po?.expectedAt ?? "");
  const [notes, setNotes] = useState(po?.notes ?? "");
  const [lines, setLines] = useState<Line[]>(po ? po.lines.map((l) => ({ key: nextKey++, itemId: l.item.id, quantity: l.quantityOrdered, unitCost: l.unitCost })) : [blank()]);
  const [hint, setHint] = useState<string | null>(null);
  const sups = useQuery({ queryKey: ["suppliers", "active"], queryFn: () => labApi.get<Supplier[]>("/v1/suppliers?active=1") });
  const items = useQuery({ queryKey: ["inventory-items", "active"], queryFn: () => labApi.get<InventoryItem[]>("/v1/inventory/items?active=1") });
  const seesStock = can(c.access, "inventory.view", branchId);

  const save = useLabMutation(() => {
    const body = { supplierId, expectedAt: expectedAt || null, notes: notes.trim() || null, lines: lines.map((l) => ({ itemId: l.itemId, quantity: l.quantity.trim(), unitCost: l.unitCost.trim() })) };
    return po ? labApi.put<PurchaseOrder>(`/v1/purchase-orders/${po.id}`, body) : labApi.post<PurchaseOrder>("/v1/purchase-orders", { ...body, branchId });
  }, onDone);

  /** Fills the order with what is below its minimum in the branch, at the usual reorder quantity. */
  const suggest = async () => {
    setHint(null);
    const low = await labApi.get<StockPage>(`/v1/inventory/stock?branchId=${branchId}&show=low`);
    const fresh = low.items
      .filter((r) => !lines.some((l) => l.itemId === r.item.id))
      .map((r) => {
        const gap = Number(r.item.minStockLevel) - Number(r.usable);
        const quantity = r.item.reorderQuantity ?? String(Math.ceil(gap));
        return { key: nextKey++, itemId: r.item.id, quantity, unitCost: "" };
      });
    if (fresh.length === 0) return setHint("مفيش أصناف ناقصة غير اللي في الأمر.");
    setLines([...lines.filter((l) => l.itemId), ...fresh]);
    setHint(`اتضاف ${fresh.length} صنف ناقص. اكتب سعر الوحدة لكل واحد.`);
  };

  const set = (key: number, patch: Partial<Line>) => setLines(lines.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const totals = lines.map((l) => lineCents(l.quantity, l.unitCost));
  const total = totals.reduce<bigint>((s, x) => s + (x ?? 0n), 0n);
  const dup = new Set(lines.map((l) => l.itemId)).size !== lines.length;
  const ready = branchId && supplierId && lines.length > 0 && lines.every((l) => l.itemId) && totals.every((x) => x !== null) && !dup;
  const itemOf = (id: string) => items.data?.find((i) => i.id === id);

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(undefined);
      }}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {!po && branches.length > 1 && (
          <Field label="الفرع اللي هيستلم">
            <Select value={branchId} onChange={(e) => setBranchId(e.target.value)}>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.nameAr}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="المورد">
          <Select value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
            <option value="">اختار المورد</option>
            {(sups.data ?? []).map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="ميعاد الاستلام المتوقع" hint="اختياري">
          <Input ltr type="date" min={todayIn(c.lab.timezone)} value={expectedAt} onChange={(e) => setExpectedAt(e.target.value)} />
        </Field>
      </div>
      {sups.data && sups.data.length === 0 && (
        <Notice tone="warn">
          مفيش موردين لسه.{" "}
          <Link href="/suppliers" className="underline">
            ضيف مورد الأول
          </Link>
          .
        </Notice>
      )}

      <div className="rounded-md border border-line">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-2">
          <p className="text-sm font-medium">الأصناف</p>
          {seesStock && (
            <Button type="button" className="text-xs" onClick={() => void suggest().catch((e) => setHint(errorText(e)))}>
              ضيف الناقص في الفرع
            </Button>
          )}
        </div>
        <div className="divide-y divide-line-2">
          {lines.map((l, i) => {
            const it = itemOf(l.itemId);
            const lt = totals[i] ?? null;
            return (
              <div key={l.key} className="grid grid-cols-2 items-end gap-2 p-3 sm:grid-cols-[minmax(0,2fr)_7rem_7rem_7rem_auto]" data-testid="po-line">
                <div className="col-span-2 sm:col-span-1">
                  <Field label="الصنف">
                    <Select
                      value={l.itemId}
                      onChange={(e) => {
                        const next = itemOf(e.target.value);
                        set(l.key, { itemId: e.target.value, quantity: l.quantity || next?.reorderQuantity || "" });
                      }}
                    >
                      <option value="">اختار الصنف</option>
                      {(items.data ?? []).map((x) => (
                        <option key={x.id} value={x.id} disabled={x.id !== l.itemId && lines.some((o) => o.itemId === x.id)}>
                          {x.nameAr} ({x.sku})
                        </option>
                      ))}
                    </Select>
                  </Field>
                </div>
                <Field label={`الكمية${it ? ` (${it.unit})` : ""}`}>
                  <Input ltr inputMode="decimal" value={l.quantity} invalid={!!l.quantity && !goodQty(l.quantity)} onChange={(e) => set(l.key, { quantity: e.target.value })} />
                </Field>
                <Field label={`سعر الوحدة (${cur})`}>
                  <Input ltr inputMode="decimal" value={l.unitCost} invalid={!!l.unitCost && !AMOUNT.test(l.unitCost.trim())} onChange={(e) => set(l.key, { unitCost: e.target.value })} />
                </Field>
                <div className="pb-2 text-sm">
                  <span className="block text-xs text-ink-3">الإجمالي</span>
                  {lt === null ? "—" : <Money amount={centsText(lt)} currency={cur} />}
                </div>
                <Button type="button" className="mb-0.5 text-xs" disabled={lines.length === 1} onClick={() => setLines(lines.filter((x) => x.key !== l.key))} aria-label="شيل السطر">
                  شيل
                </Button>
              </div>
            );
          })}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-3 py-2">
          <Button type="button" className="text-xs" disabled={lines.length >= 100} onClick={() => setLines([...lines, blank()])}>
            ضيف صنف تاني
          </Button>
          <p className="text-sm">
            إجمالي الأمر: <strong data-testid="po-total"><Money amount={centsText(total)} currency={cur} /></strong>
          </p>
        </div>
      </div>
      {hint && <Notice tone="warn">{hint}</Notice>}
      {dup && <Notice>كل صنف يتكتب مرة واحدة.</Notice>}

      <Field label="ملاحظات للمورد أو للي هيعتمد" hint="اختياري">
        <Textarea value={notes} maxLength={500} onChange={(e) => setNotes(e.target.value)} />
      </Field>
      {save.isError && <Notice>{errorText(save.error)}</Notice>}
      <div className="flex justify-end gap-2">
        <Button type="button" onClick={onCancel}>
          إلغاء
        </Button>
        <Button tone="primary" busy={save.isPending} disabled={!ready}>
          {po ? "احفظ التعديل" : "احفظ كمسودة"}
        </Button>
      </div>
    </form>
  );
}
