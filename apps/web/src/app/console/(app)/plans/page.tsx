"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { Dialog } from "@/components/dialog";
import { Button, Field, Input, Ltr, Notice, Panel, Select } from "@/components/ui";
import { platformApi } from "@/lib/api";
import { canManage, useMe } from "../../me";
import { Badge, currencyLabel, intervalLabel, type Feature, type Interval, type Plan } from "../../model";
import { errorText, useConsoleMutation } from "../../shared";

export default function PlansPage() {
  const me = useMe();
  const plans = useQuery({ queryKey: ["plans"], queryFn: () => platformApi.get<Plan[]>("/v1/platform/plans") });
  const [creating, setCreating] = useState(false);

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-bold">الباقات</h1>
        <p className="w-full text-sm text-ink-2 sm:w-auto">الأسعار والمميزات بتتعدل من هنا. التغيير بيوصل للمعامل المشتركة على طول، والأسعار القديمة بتفضل محفوظة.</p>
        {canManage(me) && (
          <Button tone="primary" className="ms-auto" onClick={() => setCreating(true)}>
            باقة جديدة
          </Button>
        )}
      </header>
      {plans.isError && <Notice>{errorText(plans.error)}</Notice>}
      {plans.isPending && <p className="py-10 text-center text-sm text-ink-3">جاري التحميل…</p>}
      {plans.data?.length === 0 && (
        <Panel>
          <p className="px-4 py-10 text-center text-sm text-ink-3">لسه مفيش باقات. المعامل مش هتقدر تسجل غير لما يبقى فيه باقة عامة ومفعّلة وليها سعر.</p>
        </Panel>
      )}
      {plans.data?.map((p) => <PlanCard key={p.id} plan={p} editable={canManage(me)} />)}
      <Dialog open={creating} onClose={() => setCreating(false)} title="باقة جديدة">
        {creating && <PlanForm onDone={() => setCreating(false)} />}
      </Dialog>
    </div>
  );
}

function PlanCard({ plan, editable }: { plan: Plan; editable: boolean }) {
  const [dialog, setDialog] = useState<null | "edit" | "price" | "matrix">(null);
  const close = () => setDialog(null);
  const active = plan.prices.filter((x) => x.isActive);
  const enabled = plan.entitlements.filter((e) => e.enabled).length;

  return (
    <Panel
      title={
        <span className="flex flex-wrap items-center gap-2">
          {plan.nameAr} <span className="text-sm font-normal text-ink-3">(<Ltr>{plan.code}</Ltr>)</span>
          {!plan.isActive && <Badge tone="muted">متوقفة</Badge>}
          {plan.isActive && (plan.isPublic ? <Badge tone="ok">ظاهرة في الموقع</Badge> : <Badge tone="info">خاصة</Badge>)}
        </span>
      }
      actions={
        editable && (
          <>
            <Button onClick={() => setDialog("edit")}>تعديل</Button>
            <Button onClick={() => setDialog("price")}>سعر جديد</Button>
            <Button onClick={() => setDialog("matrix")}>المميزات</Button>
          </>
        )
      }
    >
      <dl className="grid gap-x-6 gap-y-3 px-4 py-4 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-ink-3">الأسعار الحالية</dt>
          <dd className="mt-0.5">
            {active.length
              ? active.map((x) => (
                  <span key={x.id} className="block">
                    <Ltr>{x.amount}</Ltr> {currencyLabel(x.currency)} / {intervalLabel[x.interval]}
                  </span>
                ))
              : <span className="text-warn">مفيش سعر. المعامل مش هتقدر تدفع.</span>}
          </dd>
        </div>
        <div>
          <dt className="text-ink-3">التجربة</dt>
          <dd className="mt-0.5">{plan.trialDays ? `${plan.trialDays} يوم` : "من غير تجربة"}</dd>
        </div>
        <div>
          <dt className="text-ink-3">المميزات</dt>
          <dd className="mt-0.5">{enabled ? `${enabled} ميزة متاحة` : <span className="text-warn">لسه متحددش</span>}</dd>
        </div>
      </dl>
      {plan.prices.length > active.length && (
        <details className="border-t border-line-2 px-4 py-2 text-sm text-ink-2">
          <summary className="cursor-pointer">أسعار قديمة ({plan.prices.length - active.length})</summary>
          <ul className="mt-1">
            {plan.prices
              .filter((x) => !x.isActive)
              .map((x) => (
                <li key={x.id}>
                  <Ltr>{x.amount}</Ltr> {currencyLabel(x.currency)} / {intervalLabel[x.interval]}
                </li>
              ))}
          </ul>
        </details>
      )}
      <Dialog open={dialog === "edit"} onClose={close} title={`تعديل ${plan.nameAr}`}>
        {dialog === "edit" && <PlanForm plan={plan} onDone={close} />}
      </Dialog>
      <Dialog open={dialog === "price"} onClose={close} title={`سعر جديد: ${plan.nameAr}`}>
        {dialog === "price" && <PriceForm plan={plan} onDone={close} />}
      </Dialog>
      <Dialog open={dialog === "matrix"} onClose={close} title={`مميزات ${plan.nameAr}`}>
        {dialog === "matrix" && <MatrixForm plan={plan} onDone={close} />}
      </Dialog>
    </Panel>
  );
}

const PlanSchema = z.object({
  code: z.string().regex(/^[A-Z][A-Z0-9_]{1,30}$/, "حروف إنجليزي كابيتال وأرقام و _ ، ويبدأ بحرف"),
  nameAr: z.string().trim().min(1, "مطلوب").max(100),
  nameEn: z.string().trim().min(1, "مطلوب").max(100),
  descriptionAr: z.string().trim().max(500),
  trialDays: z.coerce.number<string>().int().min(0).max(90),
  sortOrder: z.coerce.number<string>().int().min(0).max(1000),
  isPublic: z.boolean(),
  isActive: z.boolean(),
});
type PlanInput = z.input<typeof PlanSchema>;
type PlanOutput = z.output<typeof PlanSchema>;

function PlanForm({ plan, onDone }: { plan?: Plan; onDone: () => void }) {
  const { register, handleSubmit, formState } = useForm<PlanInput, unknown, PlanOutput>({
    resolver: zodResolver(PlanSchema),
    defaultValues: {
      code: plan?.code ?? "",
      nameAr: plan?.nameAr ?? "",
      nameEn: plan?.nameEn ?? "",
      descriptionAr: plan?.descriptionAr ?? "",
      trialDays: String(plan?.trialDays ?? 14),
      sortOrder: String(plan?.sortOrder ?? 0),
      isPublic: plan?.isPublic ?? true,
      isActive: plan?.isActive ?? true,
    },
  });
  const save = useConsoleMutation((v: PlanOutput) => {
    const body = { ...v, descriptionAr: v.descriptionAr || undefined };
    if (!plan) return platformApi.post("/v1/platform/plans", body);
    const { code: _code, ...rest } = body;
    return platformApi.patch(`/v1/platform/plans/${plan.id}`, rest);
  }, onDone);
  const e = formState.errors;

  return (
    <form className="space-y-3" onSubmit={handleSubmit((v) => save.mutate(v))} noValidate>
      <Field label="الكود" hint="ثابت ومش بيتغير بعد الإنشاء، والمعمل بيختاره بيه وقت التسجيل" error={e.code?.message}>
        <Input ltr disabled={!!plan} invalid={!!e.code} {...register("code")} />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="الاسم بالعربي" error={e.nameAr?.message}>
          <Input invalid={!!e.nameAr} {...register("nameAr")} />
        </Field>
        <Field label="الاسم بالإنجليزي" error={e.nameEn?.message}>
          <Input ltr invalid={!!e.nameEn} {...register("nameEn")} />
        </Field>
      </div>
      <Field label="وصف قصير" error={e.descriptionAr?.message}>
        <Input {...register("descriptionAr")} />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="أيام التجربة" error={e.trialDays?.message}>
          <Input ltr type="number" min={0} max={90} {...register("trialDays")} />
        </Field>
        <Field label="الترتيب في الموقع" error={e.sortOrder?.message}>
          <Input ltr type="number" min={0} {...register("sortOrder")} />
        </Field>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" className="size-4" {...register("isActive")} /> مفعّلة (ينفع يتشترك فيها)
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" className="size-4" {...register("isPublic")} /> ظاهرة في صفحة الأسعار والتسجيل
      </label>
      {save.isError && <Notice>{errorText(save.error)}</Notice>}
      <div className="flex justify-end gap-2 pt-1">
        <Button type="button" onClick={onDone}>
          إلغاء
        </Button>
        <Button tone="primary" type="submit" busy={save.isPending}>
          حفظ
        </Button>
      </div>
    </form>
  );
}

function PriceForm({ plan, onDone }: { plan: Plan; onDone: () => void }) {
  const [interval, setInterval] = useState<Interval>("MONTHLY");
  const [currency, setCurrency] = useState("EGP");
  const [amount, setAmount] = useState("");
  const valid = /^\d{1,10}(\.\d{1,2})?$/.test(amount.trim());
  const current = plan.prices.find((x) => x.isActive && x.interval === interval && x.currency === currency);
  const save = useConsoleMutation(() => platformApi.post(`/v1/platform/plans/${plan.id}/prices`, { interval, currency, amount: amount.trim() }), onDone);

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(undefined);
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="المدة">
          <Select value={interval} onChange={(e) => setInterval(e.target.value as Interval)}>
            <option value="MONTHLY">{intervalLabel.MONTHLY}</option>
            <option value="ANNUAL">{intervalLabel.ANNUAL}</option>
          </Select>
        </Field>
        <Field label="العملة">
          <Input ltr maxLength={3} value={currency} onChange={(e) => setCurrency(e.target.value.toUpperCase())} />
        </Field>
      </div>
      <Field label="السعر" hint={current ? `السعر الحالي ${current.amount}. الجديد هيحل محله للفواتير الجاية، والقديم هيتحفظ.` : undefined} error={amount && !valid ? "رقم بحد أقصى خانتين عشريتين" : undefined}>
        <Input ltr inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} invalid={!!amount && !valid} />
      </Field>
      {save.isError && <Notice>{errorText(save.error)}</Notice>}
      <div className="flex justify-end gap-2 pt-1">
        <Button type="button" onClick={onDone}>
          إلغاء
        </Button>
        <Button tone="primary" type="submit" busy={save.isPending} disabled={!valid || !/^[A-Z]{3}$/.test(currency)}>
          حفظ السعر
        </Button>
      </div>
    </form>
  );
}

type Row = { enabled: boolean; limit: string };

function MatrixForm({ plan, onDone }: { plan: Plan; onDone: () => void }) {
  const features = useQuery({ queryKey: ["features"], queryFn: () => platformApi.get<Feature[]>("/v1/platform/features"), staleTime: Infinity });
  const [rows, setRows] = useState<Record<string, Row>>(() =>
    Object.fromEntries(plan.entitlements.map((e) => [e.featureKey, { enabled: e.enabled, limit: e.limitValue ?? "" }])),
  );
  const set = (key: string, patch: Partial<Row>) => setRows((r) => ({ ...r, [key]: { enabled: false, limit: "", ...r[key], ...patch } }));
  const badLimit = Object.values(rows).some((r) => r.enabled && r.limit !== "" && !/^\d{1,15}$/.test(r.limit));
  const save = useConsoleMutation(
    () =>
      platformApi.put(
        `/v1/platform/plans/${plan.id}/entitlements`,
        (features.data ?? [])
          .filter((f) => rows[f.key]?.enabled)
          .map((f) => ({ featureKey: f.key, enabled: true, limitValue: f.type === "LIMIT" && rows[f.key]!.limit !== "" ? rows[f.key]!.limit : null })),
      ),
    onDone,
  );

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(undefined);
      }}
    >
      <p className="text-sm text-ink-2">اللي مش متعلّم عليه مش متاح في الباقة. الحد الفاضي معناه من غير حد.</p>
      <div className="max-h-[55vh] overflow-y-auto rounded-md border border-line">
        {features.data?.map((f) => {
          const r = rows[f.key] ?? { enabled: false, limit: "" };
          return (
            <div key={f.key} className="flex items-center gap-3 border-t border-line-2 px-3 py-2 text-sm first:border-t-0">
              <label className="flex flex-1 items-center gap-2">
                <input type="checkbox" className="size-4" checked={r.enabled} onChange={(e) => set(f.key, { enabled: e.target.checked })} />
                {f.nameAr}
              </label>
              {f.type === "LIMIT" && (
                <Input
                  ltr
                  aria-label={`حد ${f.nameAr}`}
                  inputMode="numeric"
                  placeholder="∞"
                  disabled={!r.enabled}
                  value={r.limit}
                  onChange={(e) => set(f.key, { limit: e.target.value.trim() })}
                  invalid={r.enabled && r.limit !== "" && !/^\d{1,15}$/.test(r.limit)}
                  className="w-28 py-1"
                />
              )}
            </div>
          );
        })}
      </div>
      {save.isError && <Notice>{errorText(save.error)}</Notice>}
      <div className="flex justify-end gap-2 pt-1">
        <Button type="button" onClick={onDone}>
          إلغاء
        </Button>
        <Button tone="primary" type="submit" busy={save.isPending} disabled={!features.data || badLimit}>
          حفظ المميزات
        </Button>
      </div>
    </form>
  );
}
