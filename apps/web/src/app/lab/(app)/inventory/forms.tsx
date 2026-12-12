"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Button, Field, Input, Notice, Select, Textarea } from "@/components/ui";
import { errorText, labApi, useLab, useLabMutation } from "../../context";
import { AMOUNT } from "../catalog/hooks";
import { type InventoryCategory, inventoryCategoryLabel, type InventoryItem, type StockBatch, type Supplier } from "../../model";

export const VIEW = "inventory.view";
export const MANAGE = "inventory.manage";
export const MOVE = "inventory.move";

const QTY = /^\d{1,11}(\.\d{1,3})?$/;
/** A quantity the server will accept: positive, at most three decimals. */
export const goodQty = (v: string) => QTY.test(v.trim()) && Number(v) > 0;
const LEVEL = (v: string) => v.trim() === "" || QTY.test(v.trim());

export const todayIn = (timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date());

function Actions({ busy, disabled, label, onCancel, tone = "primary" }: { busy: boolean; disabled: boolean; label: string; onCancel: () => void; tone?: "primary" | "danger" }) {
  return (
    <div className="flex justify-end gap-2 sm:col-span-2">
      <Button type="button" onClick={onCancel}>
        إلغاء
      </Button>
      <Button tone={tone} busy={busy} disabled={disabled}>
        {label}
      </Button>
    </div>
  );
}

function Problem({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <div className="sm:col-span-2">
      <Notice>{errorText(error)}</Notice>
    </div>
  );
}

/** Add or edit a catalogue item. The code and lot tracking are fixed once created. */
export function ItemForm({ item, onDone, onCancel }: { item?: InventoryItem; onDone: (i: InventoryItem) => void; onCancel: () => void }) {
  const [f, setF] = useState({
    sku: item?.sku ?? "",
    nameAr: item?.nameAr ?? "",
    nameEn: item?.nameEn && item.nameEn !== item.nameAr ? item.nameEn : "",
    category: (item?.category ?? "REAGENT") as InventoryCategory,
    unit: item?.unit ?? "",
    minStockLevel: item?.minStockLevel ?? "0",
    reorderQuantity: item?.reorderQuantity ?? "",
    trackBatches: item?.trackBatches ?? true,
  });
  const save = useLabMutation(() => {
    const common = { nameAr: f.nameAr.trim(), nameEn: f.nameEn.trim() || null, category: f.category, unit: f.unit.trim(), minStockLevel: f.minStockLevel.trim() || "0", reorderQuantity: f.reorderQuantity.trim() || null };
    return item
      ? labApi.patch<InventoryItem>(`/v1/inventory/items/${item.id}`, common)
      : labApi.post<InventoryItem>("/v1/inventory/items", { ...common, sku: f.sku.trim(), trackBatches: f.trackBatches });
  }, onDone);
  const badSku = f.sku.trim() !== "" && !/^[A-Za-z0-9._-]+$/.test(f.sku.trim());
  const badLevels = !LEVEL(f.minStockLevel) || (f.reorderQuantity.trim() !== "" && !goodQty(f.reorderQuantity));
  const ready = f.sku.trim() && !badSku && f.nameAr.trim() && f.unit.trim() && !badLevels;
  return (
    <form
      className="grid grid-cols-1 gap-3 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(undefined);
      }}
    >
      <Field label="الاسم">
        <Input value={f.nameAr} maxLength={120} onChange={(e) => setF({ ...f, nameAr: e.target.value })} />
      </Field>
      <Field label="الاسم بالإنجليزي" hint="اختياري">
        <Input ltr value={f.nameEn} maxLength={120} onChange={(e) => setF({ ...f, nameEn: e.target.value })} />
      </Field>
      <Field label="كود الصنف" hint={item ? "مينفعش يتغير" : "حروف إنجليزي وأرقام، زي GLU-R1"} error={badSku ? "حروف إنجليزي وأرقام و . _ - بس" : undefined}>
        <Input ltr value={f.sku} maxLength={40} disabled={!!item} invalid={badSku} onChange={(e) => setF({ ...f, sku: e.target.value })} />
      </Field>
      <Field label="النوع">
        <Select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value as InventoryCategory })}>
          {Object.entries(inventoryCategoryLabel).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="الوحدة" hint="علبة، أنبوبة، قطعة، مل…">
        <Input value={f.unit} maxLength={30} onChange={(e) => setF({ ...f, unit: e.target.value })} />
      </Field>
      <Field label="الحد الأدنى في الفرع" hint="لما الصالح يقل عنه يظهر إنه ناقص. صفر = من غير تنبيه" error={!LEVEL(f.minStockLevel) ? "رقم بحد أقصى 3 خانات عشرية" : undefined}>
        <Input ltr inputMode="decimal" value={f.minStockLevel} onChange={(e) => setF({ ...f, minStockLevel: e.target.value })} />
      </Field>
      <Field label="كمية الطلب المعتادة" hint="اختياري، بتتحط لوحدها في أمر الشراء">
        <Input ltr inputMode="decimal" value={f.reorderQuantity} onChange={(e) => setF({ ...f, reorderQuantity: e.target.value })} />
      </Field>
      <label className="flex items-start gap-2 self-end pb-2 text-sm">
        <input type="checkbox" className="mt-1" checked={f.trackBatches} disabled={!!item} onChange={(e) => setF({ ...f, trackBatches: e.target.checked })} />
        <span>
          بيتتبع برقم الدفعة وتاريخ الصلاحية
          <span className="block text-xs text-ink-3">للكواشف والكنترول. شيلها للحاجات اللي ملهاش صلاحية زي الجوانتيات.</span>
        </span>
      </label>
      <Problem error={save.error} />
      <Actions busy={save.isPending} disabled={!ready} label={item ? "احفظ" : "ضيف الصنف"} onCancel={onCancel} />
    </form>
  );
}

/** Stock that arrives without a purchase order: the opening balance, a donation, a free sample. */
export function ReceiveForm({ branchId, items, itemId, onDone, onCancel }: { branchId: string; items: InventoryItem[]; itemId?: string; onDone: () => void; onCancel: () => void }) {
  const c = useLab();
  const today = todayIn(c.lab.timezone);
  const sups = useQuery({ queryKey: ["suppliers", "active"], queryFn: () => labApi.get<Supplier[]>("/v1/suppliers?active=1") });
  const [f, setF] = useState({ itemId: itemId ?? "", quantity: "", batchNo: "", expiresAt: "", unitCost: "", supplierId: "", reason: "رصيد أول المدة" });
  const item = items.find((i) => i.id === f.itemId);
  const save = useLabMutation(
    () =>
      labApi.post("/v1/inventory/receive", {
        branchId, itemId: f.itemId, quantity: f.quantity.trim(), batchNo: item?.trackBatches ? f.batchNo.trim() || null : null,
        expiresAt: item?.trackBatches && f.expiresAt ? f.expiresAt : null, unitCost: f.unitCost.trim() || null, supplierId: f.supplierId || null, reason: f.reason.trim(),
      }),
    onDone,
  );
  const badCost = f.unitCost.trim() !== "" && !AMOUNT.test(f.unitCost.trim());
  const ready = item && goodQty(f.quantity) && (!item.trackBatches || f.batchNo.trim()) && !badCost && f.reason.trim();
  return (
    <form
      className="grid grid-cols-1 gap-3 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(undefined);
      }}
    >
      <div className="sm:col-span-2">
        <Field label="الصنف">
          <Select value={f.itemId} onChange={(e) => setF({ ...f, itemId: e.target.value })}>
            <option value="">اختار الصنف</option>
            {items.map((i) => (
              <option key={i.id} value={i.id}>
                {i.nameAr} ({i.sku})
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <Field label={`الكمية${item ? ` (${item.unit})` : ""}`} error={f.quantity && !goodQty(f.quantity) ? "رقم أكبر من صفر بحد أقصى 3 خانات عشرية" : undefined}>
        <Input ltr inputMode="decimal" value={f.quantity} onChange={(e) => setF({ ...f, quantity: e.target.value })} />
      </Field>
      <Field label="تكلفة الوحدة" hint="اختياري" error={badCost ? "رقم بحد أقصى خانتين عشريتين" : undefined}>
        <Input ltr inputMode="decimal" value={f.unitCost} invalid={badCost} onChange={(e) => setF({ ...f, unitCost: e.target.value })} />
      </Field>
      {item?.trackBatches && (
        <>
          <Field label="رقم الدفعة (Lot)">
            <Input ltr value={f.batchNo} maxLength={60} onChange={(e) => setF({ ...f, batchNo: e.target.value })} />
          </Field>
          <Field label="تاريخ الصلاحية" hint="سيبه فاضي لو ملوش صلاحية">
            <Input ltr type="date" min={today} value={f.expiresAt} onChange={(e) => setF({ ...f, expiresAt: e.target.value })} />
          </Field>
        </>
      )}
      <Field label="المورد" hint="اختياري">
        <Select value={f.supplierId} onChange={(e) => setF({ ...f, supplierId: e.target.value })}>
          <option value="">من غير مورد</option>
          {(sups.data ?? []).map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="السبب">
        <Input value={f.reason} maxLength={300} onChange={(e) => setF({ ...f, reason: e.target.value })} />
      </Field>
      <Problem error={save.error} />
      <Actions busy={save.isPending} disabled={!ready} label="دخّل للمخزن" onCancel={onCancel} />
    </form>
  );
}

/** Takes stock out for use; the server picks the batch that expires first. */
export function IssueForm({ branchId, items, itemId, onDone, onCancel }: { branchId: string; items: InventoryItem[]; itemId?: string; onDone: (r: { batches: { quantity: string }[] }) => void; onCancel: () => void }) {
  const [f, setF] = useState({ itemId: itemId ?? "", quantity: "", reason: "" });
  const item = items.find((i) => i.id === f.itemId);
  const save = useLabMutation(
    () => labApi.post<{ batches: { quantity: string }[] }>("/v1/inventory/issue", { branchId, itemId: f.itemId, quantity: f.quantity.trim(), reason: f.reason.trim() || null }),
    onDone,
  );
  return (
    <form
      className="grid grid-cols-1 gap-3 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(undefined);
      }}
    >
      <div className="sm:col-span-2">
        <Field label="الصنف">
          <Select value={f.itemId} onChange={(e) => setF({ ...f, itemId: e.target.value })}>
            <option value="">اختار الصنف</option>
            {items.map((i) => (
              <option key={i.id} value={i.id}>
                {i.nameAr} ({i.sku})
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <Field label={`الكمية${item ? ` (${item.unit})` : ""}`} error={f.quantity && !goodQty(f.quantity) ? "رقم أكبر من صفر بحد أقصى 3 خانات عشرية" : undefined}>
        <Input ltr inputMode="decimal" value={f.quantity} onChange={(e) => setF({ ...f, quantity: e.target.value })} />
      </Field>
      <Field label="لإيه" hint="اختياري، زي: تشغيل جهاز الكيمياء">
        <Input value={f.reason} maxLength={300} onChange={(e) => setF({ ...f, reason: e.target.value })} />
      </Field>
      <p className="text-xs text-ink-2 sm:col-span-2">بيتصرف من الدفعة اللي صلاحيتها أقرب الأول، والمنتهي مبيتصرفش.</p>
      <Problem error={save.error} />
      <Actions busy={save.isPending} disabled={!f.itemId || !goodQty(f.quantity)} label="اصرف" onCancel={onCancel} />
    </form>
  );
}

export type BatchAction = "dispose" | "adjust" | "transfer";

/** Waste or expiry, a stocktake correction, or a transfer to another branch, for one batch. */
export function BatchForm({ action, batch, unit, onDone, onCancel }: { action: BatchAction; batch: StockBatch; unit: string; onDone: () => void; onCancel: () => void }) {
  const c = useLab();
  const otherBranches = c.branches.filter((b) => b.isActive && b.id !== batch.branchId);
  const [f, setF] = useState({ quantity: "", reason: "", type: batch.expired ? "EXPIRED" : "WASTE", direction: "MINUS", toBranchId: otherBranches[0]?.id ?? "" });
  const save = useLabMutation(() => {
    const q = f.quantity.trim();
    if (action === "dispose") return labApi.post("/v1/inventory/dispose", { batchId: batch.id, quantity: q, type: f.type, reason: f.reason.trim() });
    if (action === "adjust") return labApi.post("/v1/inventory/adjust", { batchId: batch.id, quantity: q, direction: f.direction, reason: f.reason.trim() });
    return labApi.post("/v1/inventory/transfer", { batchId: batch.id, quantity: q, toBranchId: f.toBranchId, reason: f.reason.trim() || null });
  }, onDone);
  const reasonNeeded = action !== "transfer";
  const over = goodQty(f.quantity) && (action !== "adjust" || f.direction === "MINUS") && Number(f.quantity) > Number(batch.quantity);
  const ready = goodQty(f.quantity) && !over && (!reasonNeeded || f.reason.trim().length >= 3) && (action !== "transfer" || f.toBranchId);
  return (
    <form
      className="grid grid-cols-1 gap-3 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(undefined);
      }}
    >
      <p className="text-sm text-ink-2 sm:col-span-2">
        الدفعة {batch.batchNo ? <bdi dir="ltr">{batch.batchNo}</bdi> : "العامة"}، فيها {batch.quantity} {unit}
        {batch.expiresAt && ` وصلاحيتها ${batch.expiresAt}`}.
      </p>
      {action === "dispose" && (
        <Field label="النوع">
          <Select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}>
            <option value="WASTE">هالك (اتكسر، اتلوث، اتلف)</option>
            {batch.expired && <option value="EXPIRED">منتهي الصلاحية</option>}
          </Select>
        </Field>
      )}
      {action === "adjust" && (
        <Field label="الجرد طلع">
          <Select value={f.direction} onChange={(e) => setF({ ...f, direction: e.target.value })}>
            <option value="MINUS">أقل من المسجل</option>
            <option value="PLUS">أكتر من المسجل</option>
          </Select>
        </Field>
      )}
      {action === "transfer" && (
        <Field label="للفرع">
          <Select value={f.toBranchId} onChange={(e) => setF({ ...f, toBranchId: e.target.value })}>
            {otherBranches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.nameAr}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <Field label={action === "adjust" ? `الفرق (${unit})` : `الكمية (${unit})`} error={over ? `الدفعة فيها ${batch.quantity} بس` : f.quantity && !goodQty(f.quantity) ? "رقم أكبر من صفر بحد أقصى 3 خانات عشرية" : undefined}>
        <Input ltr inputMode="decimal" value={f.quantity} invalid={over} onChange={(e) => setF({ ...f, quantity: e.target.value })} />
      </Field>
      <div className="sm:col-span-2">
        <Field label="السبب" hint={reasonNeeded ? undefined : "اختياري"}>
          <Textarea value={f.reason} maxLength={300} onChange={(e) => setF({ ...f, reason: e.target.value })} />
        </Field>
      </div>
      <Problem error={save.error} />
      <Actions
        busy={save.isPending}
        disabled={!ready}
        tone={action === "dispose" ? "danger" : "primary"}
        label={action === "dispose" ? "سجّل الكمية دي خارجة" : action === "adjust" ? "سجّل التسوية" : "حوّل"}
        onCancel={onCancel}
      />
    </form>
  );
}
