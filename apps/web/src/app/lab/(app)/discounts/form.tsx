"use client";

import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Dialog } from "@/components/dialog";
import { Button, Field, Input, Notice, Select } from "@/components/ui";
import { errorText, labApi, useLab, useLabMutation } from "../../context";
import { currencyLabel, type DiscountRule, type DiscountType, orderCount, type Package, type TestRow } from "../../model";
import { AMOUNT } from "../catalog/hooks";
import { useBillingSettings } from "../orders/hooks";

type Target = { testId: string | null; packageId: string | null; nameAr: string; code: string };

/** Same rule as the server: 3 to 32 letters, digits or dashes after removing spaces; Arabic digits count as digits. */
const normalizeCode = (v: string) =>
  v
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/\s+/g, "")
    .toUpperCase();
const CODE = /^[A-Z0-9][A-Z0-9-]{2,31}$/;

/**
 * Adds or edits a ready-made discount. Once an order used it, its terms (type, value, cap, minimum, what it covers
 * and its code) are shown but cannot change; the rest (name, days, uses, who may apply it, on/off) can.
 */
export function DiscountForm({ rule, onClose }: { rule: DiscountRule | null; onClose: () => void }) {
  const c = useLab();
  const cur = currencyLabel(c.lab.currency);
  const locked = !!rule?.locked;
  const [f, setF] = useState({
    nameAr: rule?.nameAr ?? "",
    nameEn: rule?.nameEn ?? "",
    withCode: !!rule?.code,
    code: rule?.code ?? "",
    type: (rule?.type ?? "PERCENT") as DiscountType,
    value: rule ? rule.value.replace(/\.00$/, "") : "",
    maxAmount: rule?.maxAmount?.replace(/\.00$/, "") ?? "",
    minSubtotal: rule?.minSubtotal?.replace(/\.00$/, "") ?? "",
    someItems: !!rule?.targets.length,
    validFrom: rule?.validFrom ?? "",
    validTo: rule?.validTo ?? "",
    maxUses: rule?.maxUses ? String(rule.maxUses) : "",
    oncePerPatient: rule?.oncePerPatient ?? false,
    requiresPermission: rule?.requiresPermission ?? false,
    isActive: rule?.isActive ?? true,
  });
  const [targets, setTargets] = useState<Target[]>(rule?.targets ?? []);
  const [err, setErr] = useState<string | null>(null);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const save = useLabMutation((body: Record<string, unknown>) => (rule ? labApi.patch(`/v1/catalog/discounts/${rule.id}`, body) : labApi.post("/v1/catalog/discounts", body)), onClose);

  const submit = () => {
    const code = normalizeCode(f.code);
    const num = (v: string) => v.trim().replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
    if (f.nameAr.trim().length < 2) return setErr("اكتب اسم الخصم.");
    if (!locked) {
      if (f.withCode && !CODE.test(code)) return setErr("الكود من 3 لـ 32 حرف إنجليزي أو رقم أو شَرطة (-).");
      if (!AMOUNT.test(num(f.value)) || Number(num(f.value)) <= 0) return setErr("اكتب قيمة الخصم بالأرقام.");
      if (f.type === "PERCENT" && Number(num(f.value)) > 100) return setErr("النسبة من 1 لـ 100.");
      if (f.type === "PERCENT" && f.maxAmount.trim() && (!AMOUNT.test(num(f.maxAmount)) || Number(num(f.maxAmount)) <= 0)) return setErr("أقصى مبلغ للخصم لازم يكون رقم أكبر من صفر.");
      if (f.minSubtotal.trim() && (!AMOUNT.test(num(f.minSubtotal)) || Number(num(f.minSubtotal)) <= 0)) return setErr("أقل قيمة للطلب لازم تكون رقم أكبر من صفر.");
      if (f.someItems && targets.length === 0) return setErr("اختار التحاليل أو الباقات اللي عليها الخصم، أو خليه على كل التحاليل.");
    }
    if (f.validFrom && f.validTo && f.validTo < f.validFrom) return setErr("آخر يوم لازم يكون بعد أول يوم أو نفسه.");
    if (f.maxUses.trim() && !/^[1-9]\d{0,6}$/.test(num(f.maxUses))) return setErr("عدد المرات رقم صحيح من 1 وطالع.");
    setErr(null);
    save.mutate({
      nameAr: f.nameAr.trim(),
      nameEn: f.nameEn.trim() || null,
      validFrom: f.validFrom || null,
      validTo: f.validTo || null,
      maxUses: f.maxUses.trim() ? Number(num(f.maxUses)) : null,
      oncePerPatient: f.oncePerPatient,
      requiresPermission: f.requiresPermission,
      isActive: f.isActive,
      // the terms of a used discount are not sent at all: they cannot change
      ...(locked
        ? {}
        : {
            code: f.withCode ? code : null,
            type: f.type,
            value: num(f.value),
            maxAmount: f.type === "PERCENT" && f.maxAmount.trim() ? num(f.maxAmount) : null,
            minSubtotal: f.minSubtotal.trim() ? num(f.minSubtotal) : null,
            targets: f.someItems ? targets.map((t) => (t.testId ? { testId: t.testId } : { packageId: t.packageId })) : [],
          }),
    });
  };

  return (
    <Dialog open onClose={onClose} title={rule ? `تعديل ${rule.nameAr}` : "خصم جديد"} wide>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        {(err || save.isError) && <Notice>{err ?? errorText(save.error)}</Notice>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="اسم الخصم" hint="بيظهر للاستقبال وعلى إيصال المريض.">
            <Input value={f.nameAr} maxLength={80} onChange={(e) => set("nameAr", e.target.value)} placeholder="مثلاً: خصم كبار السن" />
          </Field>
          <Field label="الاسم بالإنجليزي (اختياري)">
            <Input ltr value={f.nameEn} maxLength={80} onChange={(e) => set("nameEn", e.target.value)} />
          </Field>
        </div>

        {locked && (
          <Notice tone="warn">
            الخصم ده {rule!.uses > 0 ? `اتستخدم في ${orderCount(rule!.uses)}` : "اتستخدم قبل كده في طلب اتلغى"}، فشروطه ثابتة: النوع والقيمة والحد والتحاليل والكود. لو عايز
            شروط تانية اعمل خصم جديد ووقّف ده.
          </Notice>
        )}

        <fieldset className="space-y-3 rounded-md border border-line p-3" disabled={locked}>
          <legend className="px-1 text-sm font-medium">الشروط</legend>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="النوع">
              <Select value={f.type} onChange={(e) => set("type", e.target.value as DiscountType)}>
                <option value="PERCENT">نسبة من السعر %</option>
                <option value="FIXED">مبلغ ثابت ({cur})</option>
              </Select>
            </Field>
            <Field label={f.type === "PERCENT" ? "النسبة %" : `المبلغ (${cur})`}>
              <Input ltr inputMode="decimal" value={f.value} onChange={(e) => set("value", e.target.value)} />
            </Field>
            {f.type === "PERCENT" && (
              <Field label={`أقصى مبلغ للخصم (${cur})`} hint="اختياري. الخصم مش هيعدّيه مهما كان الطلب كبير.">
                <Input ltr inputMode="decimal" value={f.maxAmount} onChange={(e) => set("maxAmount", e.target.value)} />
              </Field>
            )}
          </div>

          <div className="space-y-2">
            <p className="text-sm font-medium text-ink-2">الخصم على إيه؟</p>
            <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
              <label className="inline-flex items-center gap-2">
                <input type="radio" name="scope" checked={!f.someItems} onChange={() => set("someItems", false)} className="accent-cobalt" />
                كل التحاليل والباقات في الطلب
              </label>
              <label className="inline-flex items-center gap-2">
                <input type="radio" name="scope" checked={f.someItems} onChange={() => set("someItems", true)} className="accent-cobalt" />
                تحاليل أو باقات معينة
              </label>
            </div>
            {f.someItems && <TargetPicker value={targets} onChange={setTargets} disabled={locked} />}
          </div>

          <div className="sm:max-w-sm">
            <Field label={`أقل قيمة للطلب (${cur})`} hint="اختياري. مجموع التحاليل قبل الخصم، من غير رسوم الزيارة المنزلية.">
              <Input ltr inputMode="decimal" value={f.minSubtotal} onChange={(e) => set("minSubtotal", e.target.value)} />
            </Field>
          </div>

          <div className="space-y-2">
            <p className="text-sm font-medium text-ink-2">الاستقبال بيطبقه إزاي؟</p>
            <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
              <label className="inline-flex items-center gap-2">
                <input type="radio" name="how" checked={!f.withCode} onChange={() => set("withCode", false)} className="accent-cobalt" />
                يختاره من قائمة الخصومات
              </label>
              <label className="inline-flex items-center gap-2">
                <input type="radio" name="how" checked={f.withCode} onChange={() => set("withCode", true)} className="accent-cobalt" />
                بكود مع المريض (عرض أو إعلان)
              </label>
            </div>
            {f.withCode && (
              <div className="sm:max-w-sm">
                <Field label="الكود" hint="حروف إنجليزي وأرقام وشَرطة. الحروف الصغيرة بتتحول كبيرة.">
                  <Input ltr className="uppercase" maxLength={40} value={f.code} onChange={(e) => set("code", e.target.value)} placeholder="SUMMER-25" />
                </Field>
              </div>
            )}
          </div>
        </fieldset>

        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="أول يوم (اختياري)">
            <Input ltr type="date" value={f.validFrom} onChange={(e) => set("validFrom", e.target.value)} />
          </Field>
          <Field label="آخر يوم (اختياري)">
            <Input ltr type="date" value={f.validTo} onChange={(e) => set("validTo", e.target.value)} />
          </Field>
          <Field label="عدد المرات (اختياري)" hint="على كل الطلبات. الطلب الملغي بيرجّع مرته.">
            <Input ltr inputMode="numeric" value={f.maxUses} onChange={(e) => set("maxUses", e.target.value)} />
          </Field>
        </div>
        <div className="space-y-1.5 text-sm">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={f.oncePerPatient} onChange={(e) => set("oncePerPatient", e.target.checked)} className="size-4 accent-cobalt" />
            مرة واحدة بس لكل مريض
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={f.requiresPermission} onChange={(e) => set("requiresPermission", e.target.checked)} className="size-4 accent-cobalt" />
            محتاج صلاحية الخصومات في الفرع (زي مدير الفرع أو المحاسب)، والاستقبال مش هيشوفه
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={f.isActive} onChange={(e) => set("isActive", e.target.checked)} className="size-4 accent-cobalt" />
            شغال
          </label>
        </div>
        <p className="text-xs text-ink-3">الخصم بيتحسب على التحاليل بس، ومبيتحسبش على رسوم الزيارة المنزلية.</p>
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>
            إلغاء
          </Button>
          <Button tone="primary" busy={save.isPending}>
            {rule ? "احفظ التعديل" : "ضيف الخصم"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Picks the tests and packages a discount covers, from the lab's whole catalog. */
function TargetPicker({ value, onChange, disabled }: { value: Target[]; onChange: (v: Target[]) => void; disabled: boolean }) {
  const tests = useQuery({ queryKey: ["catalog", "tests", "", "", "active"], queryFn: () => labApi.get<TestRow[]>("/v1/catalog/tests?active=active"), enabled: !disabled });
  const packages = useQuery({ queryKey: ["catalog", "packages"], queryFn: () => labApi.get<Package[]>("/v1/catalog/packages"), enabled: !disabled });
  const [q, setQ] = useState("");
  const all = useMemo<Target[]>(
    () => [
      ...(packages.data ?? []).filter((p) => p.isActive).map((p) => ({ testId: null, packageId: p.id, nameAr: p.nameAr, code: p.code })),
      ...(tests.data ?? []).map((t) => ({ testId: t.id, packageId: null, nameAr: t.nameAr, code: t.code })),
    ],
    [tests.data, packages.data],
  );
  const key = (t: Target) => t.testId ?? t.packageId;
  const term = q.trim().toLowerCase();
  const matches = term ? all.filter((t) => !value.some((v) => key(v) === key(t)) && (t.nameAr.toLowerCase().includes(term) || t.code.toLowerCase().includes(term))).slice(0, 8) : [];
  return (
    <div className="space-y-2">
      {value.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" aria-label="عليه الخصم">
          {value.map((t) => (
            <li key={key(t)} className="inline-flex items-center gap-1.5 rounded-full border border-line bg-bench px-2.5 py-0.5 text-sm">
              {t.nameAr}
              {t.packageId && <span className="text-xs text-ink-3">باقة</span>}
              {!disabled && (
                <button type="button" className="text-ink-3 hover:text-crit" aria-label={`شيل ${t.nameAr}`} onClick={() => onChange(value.filter((v) => key(v) !== key(t)))}>
                  ×
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {!disabled && (
        <div>
          <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="ابحث باسم التحليل أو الباقة أو الكود" aria-label="ضيف تحليل أو باقة للخصم" />
          {term && (
            <ul className="mt-1 divide-y divide-line-2 rounded-md border border-line" aria-label="نتايج البحث">
              {matches.length === 0 ? (
                <li className="px-3 py-2 text-sm text-ink-3">مفيش نتايج.</li>
              ) : (
                matches.map((t) => (
                  <li key={key(t)}>
                    <button
                      type="button"
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-start text-sm hover:bg-bench"
                      onClick={() => {
                        onChange([...value, t]);
                        setQ("");
                      }}
                    >
                      <span className="flex-1">{t.nameAr}</span>
                      {t.packageId && <span className="text-xs text-ink-3">باقة</span>}
                      <bdi dir="ltr" className="font-mono text-xs text-ink-3">
                        {t.code}
                      </bdi>
                    </button>
                  </li>
                ))
              )}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

/** The largest manual discount anyone registering orders may give without the discounts permission. */
export function DiscountLimitDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const s = useBillingSettings();
  const [value, setValue] = useState<string | null>(null);
  const save = useLabMutation((v: string) => labApi.put("/v1/settings/billing", { discountLimitPercent: v }), onClose);
  const shown = value ?? s.data?.discountLimitPercent ?? "";
  return (
    <Dialog open={open} onClose={onClose} title="حد الخصم اليدوي للموظفين">
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate(shown.trim());
        }}
      >
        <p className="text-sm text-ink-2">
          أقصى نسبة خصم يدوي يقدر أي موظف بيسجل طلبات يديها من غير صلاحية الخصومات. صفر يعني الخصم اليدوي محتاج صلاحية الخصومات دايماً. الخصومات الجاهزة والأكواد مش داخلة في الحد ده.
        </p>
        <Field label="أقصى خصم يدوي (%)">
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
