"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { Dialog } from "@/components/dialog";
import { Button, Field, Input, Notice, Select, Textarea } from "@/components/ui";
import { errorText, labApi, useLabMutation } from "../../../context";
import { type ResultType, resultTypeLabel, type TestDetail } from "../../../model";
import { AMOUNT, fieldIssue, useCategories, useContainers, useSpecimens } from "../hooks";

const int = (min: number, max: number, msg: string) => z.string().trim().regex(/^\d+$/, msg).refine((v) => Number(v) >= min && Number(v) <= max, msg);
const Form = z
  .object({
    code: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,23}$/, "حروف إنجليزي وأرقام و - أو _"),
    nameAr: z.string().trim().min(2, "اكتب اسم التحليل"),
    nameEn: z.string().trim().min(2, "اكتب الاسم بالإنجليزي"),
    categoryId: z.string(),
    specimenTypeId: z.string(),
    containerTypeId: z.string(),
    resultType: z.enum(["NUMERIC", "TEXT", "OPTION", "CALCULATED"]),
    defaultUnit: z.string().trim(),
    decimals: int(0, 6, "من 0 لـ 6"),
    turnaroundHours: int(1, 2160, "عدد ساعات من 1 لـ 2160"),
    fastingHours: int(0, 72, "من 0 لـ 72 ساعة"),
    preparationAr: z.string().trim(),
    descriptionAr: z.string().trim(),
    methodology: z.string().trim(),
    loincCode: z.string().trim(),
    calculationFormula: z.string().trim(),
    isOutsourced: z.boolean(),
    outsourceLabName: z.string().trim(),
    isOrderableOnline: z.boolean(),
    price: z.string().trim(),
    internalCost: z.string().trim(),
  })
  .refine((v) => v.resultType !== "CALCULATED" || v.calculationFormula, { path: ["calculationFormula"], message: "التحليل المحسوب محتاج معادلة" })
  .refine((v) => !v.isOutsourced || v.outsourceLabName, { path: ["outsourceLabName"], message: "اكتب اسم المعمل اللي بيتبعتله" });
type FormValues = z.infer<typeof Form>;
const FIELDS = ["code", "nameAr", "nameEn", "defaultUnit", "decimals", "turnaroundHours", "fastingHours", "calculationFormula", "outsourceLabName", "price", "internalCost", "loincCode"] as const;

/** Add a test (with its first price) or edit one. Prices of existing tests change only from the price dialog, with a reason. */
export function TestDialog({ test, open, onClose, onSaved }: { test: TestDetail | null; open: boolean; onClose: () => void; onSaved?: (t: { id: string }) => void }) {
  const isNew = !test;
  const categories = useCategories();
  const specimens = useSpecimens();
  const containers = useContainers();
  const { register, handleSubmit, formState, reset, watch, setError } = useForm<FormValues>({
    resolver: zodResolver(Form.refine((v) => !isNew || AMOUNT.test(v.price), { path: ["price"], message: "اكتب السعر بالأرقام" }).refine((v) => !v.internalCost || AMOUNT.test(v.internalCost), { path: ["internalCost"], message: "اكتب التكلفة بالأرقام" })),
    values: {
      code: test?.code ?? "",
      nameAr: test?.nameAr ?? "",
      nameEn: test?.nameEn ?? "",
      categoryId: test?.categoryId ?? "",
      specimenTypeId: test?.specimenTypeId ?? "",
      containerTypeId: test?.containerTypeId ?? "",
      resultType: test?.resultType ?? "NUMERIC",
      defaultUnit: test?.defaultUnit ?? "",
      decimals: String(test?.decimals ?? 2),
      turnaroundHours: String(test?.turnaroundHours ?? 24),
      fastingHours: String(test?.fastingHours ?? 0),
      preparationAr: test?.preparationAr ?? "",
      descriptionAr: test?.descriptionAr ?? "",
      methodology: test?.methodology ?? "",
      loincCode: test?.loincCode ?? "",
      calculationFormula: test?.calculationFormula ?? "",
      isOutsourced: test?.isOutsourced ?? false,
      outsourceLabName: test?.outsourceLabName ?? "",
      isOrderableOnline: test?.isOrderableOnline ?? true,
      price: "",
      internalCost: "",
    },
  });
  const [failure, setFailure] = useState<string | null>(null);
  const close = () => {
    reset();
    setFailure(null);
    onClose();
  };
  const save = useLabMutation(
    (v: FormValues) => {
      const body = {
        code: v.code,
        nameAr: v.nameAr,
        nameEn: v.nameEn,
        categoryId: v.categoryId || null,
        specimenTypeId: v.specimenTypeId || null,
        containerTypeId: v.containerTypeId || null,
        resultType: v.resultType,
        defaultUnit: v.defaultUnit || null,
        decimals: Number(v.decimals),
        turnaroundHours: Number(v.turnaroundHours),
        fastingHours: Number(v.fastingHours),
        preparationAr: v.preparationAr || null,
        descriptionAr: v.descriptionAr || null,
        methodology: v.methodology || null,
        loincCode: v.loincCode || null,
        calculationFormula: v.resultType === "CALCULATED" ? v.calculationFormula || null : null,
        isOutsourced: v.isOutsourced,
        outsourceLabName: v.isOutsourced ? v.outsourceLabName || null : null,
        isOrderableOnline: v.isOrderableOnline,
      };
      if (isNew) return labApi.post<{ id: string }>("/v1/catalog/tests", { ...body, price: v.price, internalCost: v.internalCost || null });
      // Send only what changed, so a locked field (result type with approved ranges) is not resent.
      const changed = Object.fromEntries(Object.entries(body).filter(([k, val]) => (test as unknown as Record<string, unknown>)[k] !== val));
      return labApi.patch<{ id: string }>(`/v1/catalog/tests/${test.id}`, changed);
    },
    (t) => {
      close();
      onSaved?.(t);
    },
  );

  const type = watch("resultType") as ResultType;
  const outsourced = watch("isOutsourced");
  const e = formState.errors;
  return (
    <Dialog open={open} onClose={close} title={isNew ? "إضافة تحليل" : `تعديل ${test.nameAr}`} wide>
      <form
        noValidate
        className="space-y-3"
        onSubmit={handleSubmit((v) =>
          save.mutateAsync(v).catch((err: unknown) => {
            const f = fieldIssue(err, FIELDS);
            if (f) return setError(f.field, { message: f.message });
            setFailure(errorText(err));
          }),
        )}
      >
        {failure && <Notice>{failure}</Notice>}
        <div className="grid gap-3 sm:grid-cols-[9rem_1fr_1fr]">
          <Field label="الكود" hint="بيستخدم في المعادلات" error={e.code?.message}>
            <Input ltr invalid={!!e.code} className="uppercase" {...register("code")} />
          </Field>
          <Field label="اسم التحليل" error={e.nameAr?.message}>
            <Input invalid={!!e.nameAr} {...register("nameAr")} />
          </Field>
          <Field label="الاسم بالإنجليزي" error={e.nameEn?.message}>
            <Input ltr invalid={!!e.nameEn} {...register("nameEn")} />
          </Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="القسم">
            <Select {...register("categoryId")}>
              <option value="">بدون قسم</option>
              {categories.data?.map((c) => (
                <option key={c.id} value={c.id} disabled={!c.isActive && c.id !== test?.categoryId}>
                  {c.nameAr}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="نوع العينة">
            <Select {...register("specimenTypeId")}>
              <option value="">مش محدد</option>
              {specimens.data?.map((c) => (
                <option key={c.id} value={c.id} disabled={!c.isActive && c.id !== test?.specimenTypeId}>
                  {c.nameAr}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="الأنبوبة">
            <Select {...register("containerTypeId")}>
              <option value="">مش محددة</option>
              {containers.data?.map((c) => (
                <option key={c.id} value={c.id} disabled={!c.isActive && c.id !== test?.containerTypeId}>
                  {c.nameAr}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-[1.4fr_1fr_6rem]">
          <Field label="شكل النتيجة" hint={test && test.ranges.some((r) => r.status === "APPROVED") ? "مقفول لأن فيه قيم مرجعية معتمدة" : undefined}>
            <Select disabled={!!test && test.ranges.some((r) => r.status === "APPROVED")} {...register("resultType")}>
              {Object.entries(resultTypeLabel).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="الوحدة" hint="زي mg/dL" error={e.defaultUnit?.message}>
            <Input ltr {...register("defaultUnit")} />
          </Field>
          <Field label="الكسور" error={e.decimals?.message}>
            <Input ltr inputMode="numeric" invalid={!!e.decimals} {...register("decimals")} />
          </Field>
        </div>
        {type === "CALCULATED" && (
          <Field label="المعادلة" hint="أكواد التحاليل بين {} والأرقام و + - * / ( ). مثال: {CODE1} - {CODE2} / 5" error={e.calculationFormula?.message}>
            <Input ltr invalid={!!e.calculationFormula} {...register("calculationFormula")} />
          </Field>
        )}
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="النتيجة بتطلع بعد (ساعة)" error={e.turnaroundHours?.message}>
            <Input ltr inputMode="numeric" invalid={!!e.turnaroundHours} {...register("turnaroundHours")} />
          </Field>
          <Field label="صيام (ساعة)" hint="0 لو مش محتاج" error={e.fastingHours?.message}>
            <Input ltr inputMode="numeric" invalid={!!e.fastingHours} {...register("fastingHours")} />
          </Field>
          <Field label="طريقة القياس (اختياري)">
            <Input ltr {...register("methodology")} />
          </Field>
        </div>
        <Field label="تعليمات التحضير للمريض (اختياري)">
          <Textarea {...register("preparationAr")} />
        </Field>
        <Field label="وصف التحليل (اختياري)" hint="بيظهر للمرضى في الدليل لو التحليل متاح أونلاين">
          <Textarea {...register("descriptionAr")} />
        </Field>
        <div className="space-y-2 rounded-md border border-line-2 p-3">
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" {...register("isOrderableOnline")} /> متاح للحجز أونلاين
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" {...register("isOutsourced")} /> بيتبعت لمعمل تاني
          </label>
          {outsourced && (
            <Field label="اسم المعمل اللي بيتبعتله" error={e.outsourceLabName?.message}>
              <Input invalid={!!e.outsourceLabName} {...register("outsourceLabName")} />
            </Field>
          )}
        </div>
        {isNew && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="السعر (ج.م)" error={e.price?.message}>
              <Input ltr inputMode="decimal" invalid={!!e.price} {...register("price")} />
            </Field>
            <Field label="التكلفة الداخلية (اختياري)" hint="مبتظهرش غير لصلاحية الأسعار" error={e.internalCost?.message}>
              <Input ltr inputMode="decimal" invalid={!!e.internalCost} {...register("internalCost")} />
            </Field>
          </div>
        )}
        <Field label="كود LOINC (اختياري)" error={e.loincCode?.message}>
          <Input ltr {...register("loincCode")} />
        </Field>
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" onClick={close}>
            إلغاء
          </Button>
          <Button tone="primary" type="submit" busy={formState.isSubmitting}>
            {isNew ? "إضافة التحليل" : "حفظ التعديلات"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
