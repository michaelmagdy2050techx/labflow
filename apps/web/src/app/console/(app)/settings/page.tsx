"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { Button, Field, Input, Notice, Panel } from "@/components/ui";
import { platformApi } from "@/lib/api";
import { canManage, useMe } from "../../me";
import type { BillingSettings } from "../../model";
import { errorText, useConsoleMutation } from "../../shared";

const days = (max: number) => z.coerce.number<string>().int("رقم صحيح").min(0, "مينفعش يكون سالب").max(max, `بحد أقصى ${max}`);
const Schema = z.object({
  pastDueDays: days(60),
  graceDays: days(60),
  invoiceLeadDays: days(60),
  invoiceDueDays: days(90),
  taxRatePercent: z.string().trim().regex(/^\d{1,2}(\.\d{1,2})?$/, "نسبة زي 14 أو 14.5"),
});
type In = z.input<typeof Schema>;

const fields: { name: keyof In; label: string; hint: string }[] = [
  { name: "invoiceLeadDays", label: "إصدار فاتورة التجديد قبل نهاية الفترة بـ", hint: "أيام" },
  { name: "invoiceDueDays", label: "مهلة دفع الفاتورة", hint: "أيام من تاريخ الإصدار" },
  { name: "pastDueDays", label: "بعد نهاية الفترة من غير دفع، فترة التأخير", hint: "أيام قبل ما تبدأ فترة السماح" },
  { name: "graceDays", label: "فترة السماح", hint: "أيام قبل الإيقاف التلقائي" },
  { name: "taxRatePercent", label: "نسبة الضريبة على الاشتراكات", hint: "٪ — بتتحسب بدقة على كل فاتورة جديدة" },
];

export default function BillingSettingsPage() {
  const me = useMe();
  const editable = canManage(me);
  const settings = useQuery({ queryKey: ["billing-settings"], queryFn: () => platformApi.get<BillingSettings>("/v1/platform/settings/billing") });
  const { register, handleSubmit, formState, reset } = useForm<In, unknown, BillingSettings>({ resolver: zodResolver(Schema) });
  useEffect(() => {
    const d = settings.data;
    if (d) {
      reset({
        pastDueDays: String(d.pastDueDays),
        graceDays: String(d.graceDays),
        invoiceLeadDays: String(d.invoiceLeadDays),
        invoiceDueDays: String(d.invoiceDueDays),
        taxRatePercent: d.taxRatePercent,
      });
    }
  }, [settings.data, reset]);
  const save = useConsoleMutation((v: BillingSettings) => platformApi.put<BillingSettings>("/v1/platform/settings/billing", v));

  return (
    <div className="max-w-2xl space-y-6">
      <header>
        <h1 className="text-2xl font-bold">إعدادات الفوترة</h1>
        <p className="mt-1 text-sm text-ink-2">المواعيد دي بتتحكم في دورة الاشتراك: إمتى فاتورة التجديد تطلع، وإمتى المعمل يتأخر، وإمتى يتوقف تلقائي لو مدفعش.</p>
      </header>
      {settings.isError && <Notice>{errorText(settings.error)}</Notice>}
      {settings.data && (
        <Panel>
          <form className="space-y-4 p-4" noValidate onSubmit={handleSubmit((v) => save.mutate(v))}>
            {fields.map((f) => (
              <Field key={f.name} label={f.label} hint={f.hint} error={formState.errors[f.name]?.message}>
                <Input ltr className="w-32" disabled={!editable} invalid={!!formState.errors[f.name]} inputMode="decimal" {...register(f.name)} />
              </Field>
            ))}
            {save.isError && <Notice>{errorText(save.error)}</Notice>}
            {save.isSuccess && !formState.isDirty && <Notice tone="ok">اتحفظ.</Notice>}
            {editable && (
              <Button tone="primary" type="submit" busy={save.isPending}>
                حفظ
              </Button>
            )}
          </form>
        </Panel>
      )}
    </div>
  );
}
