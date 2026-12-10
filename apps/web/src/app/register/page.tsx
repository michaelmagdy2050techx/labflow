"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useForm, useWatch, type FieldPath } from "react-hook-form";
import { z } from "zod";
import { TubeCap } from "@/components/lab";
import { Button, Field, Input, Ltr, Notice } from "@/components/ui";
import { ApiError, publicApi } from "@/lib/api";

interface PublicPlan {
  id: string;
  code: string;
  nameAr: string;
  descriptionAr: string | null;
  trialDays: number;
  prices: { interval: "MONTHLY" | "ANNUAL"; currency: string; amount: string }[];
}

const phone = z.string().trim().regex(/^(\+?20|0)?1[0125]\d{8}$/, "رقم موبايل مصري صحيح، زي 01012345678");
const Schema = z.object({
  planCode: z.string().min(1, "اختار باقة"),
  lab: z.object({
    nameAr: z.string().trim().min(2, "اكتب اسم المعمل").max(120),
    nameEn: z.string().trim().min(2, "اكتب الاسم بالإنجليزي").max(120),
    legalName: z.string().trim().min(2, "اكتب الاسم القانوني زي ما في السجل التجاري").max(200),
    slug: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z][a-z0-9-]{1,28}[a-z0-9]$/, "من 3 لـ 30 حرف إنجليزي صغير وأرقام وشرطة، ويبدأ بحرف")
      .refine((s) => !s.includes("--"), "مينفعش شرطتين ورا بعض"),
    city: z.string().trim().min(2, "اكتب المدينة").max(80),
    contactEmail: z.email("اكتب إيميل صحيح"),
    contactPhone: phone,
    commercialRegNo: z.string().trim().max(50),
    taxNumber: z.string().trim().max(50),
  }),
  owner: z.object({
    fullNameAr: z.string().trim().min(2, "اكتب اسمك").max(120),
    email: z.email("اكتب إيميل صحيح"),
    phone,
    password: z.string().min(10, "كلمة السر 10 حروف على الأقل").max(200),
  }),
  acceptTerms: z.literal(true, "لازم توافق عشان تكمل"),
});
type Form = z.input<typeof Schema>;
type Valid = z.output<typeof Schema>;

const message = (e: unknown) => (e instanceof ApiError ? e.message : "مش قادرين نوصل للسيرفر. جرب تاني.");
const intervalLabel = { MONTHLY: "شهرياً", ANNUAL: "سنوياً" } as const;
const currency = (c: string) => (c === "EGP" ? "ج.م" : c);

/** The lab's address is {slug}.<this site's domain>. */
const baseDomain = () => (typeof window === "undefined" ? "" : window.location.hostname.replace(/^www\./, ""));

export default function RegisterPage() {
  const plans = useQuery({ queryKey: ["public-plans"], queryFn: () => publicApi.get<PublicPlan[]>("/v1/public/plans") });
  const form = useForm<Form, unknown, Valid>({
    resolver: zodResolver(Schema),
    defaultValues: {
      planCode: "",
      lab: { nameAr: "", nameEn: "", legalName: "", slug: "", city: "", contactEmail: "", contactPhone: "", commercialRegNo: "", taxNumber: "" },
      owner: { fullNameAr: "", email: "", phone: "", password: "" },
      acceptTerms: false as unknown as true,
    },
  });
  const [step, setStep] = useState<{ kind: "form" } | { kind: "code"; data: Valid; verificationId: string } | { kind: "done"; email: string }>({ kind: "form" });
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const only = plans.data?.length === 1 ? plans.data[0] : undefined;
    if (only && !form.getValues("planCode")) form.setValue("planCode", only.code);
  }, [plans.data, form]);

  const sendCode = async (email: string) => publicApi.post<{ verificationId: string }>("/v1/public/registrations/email-verification", { email });

  return (
    <div className="min-h-dvh">
      <header className="border-b border-line bg-paper">
        <div className="mx-auto flex max-w-3xl items-center px-4 py-3 sm:px-6">
          <Link href="/" className="flex items-center gap-2 font-bold" dir="ltr">
            <TubeCap cap="lavender" size={11} /> LabFlow
          </Link>
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-4 py-8 sm:px-6">
        {step.kind === "done" ? (
          <Done email={step.email} />
        ) : (
          <>
            <h1 className="text-3xl font-bold">سجّل معملك</h1>
            <p className="mt-2 max-w-prose text-ink-2">بعد ما تبعت الطلب، فريقنا بيراجع البيانات. أول ما نوافق، فترة التجربة بتبدأ وتقدر تدخل على عنوان معملك على طول.</p>
            {error && (
              <div className="mt-6">
                <Notice>{error}</Notice>
              </div>
            )}
            {step.kind === "form" ? (
              <form
                noValidate
                className="mt-8 space-y-10"
                onSubmit={form.handleSubmit(async (data) => {
                  setError(null);
                  try {
                    const r = await sendCode(data.owner.email);
                    setStep({ kind: "code", data, verificationId: r.verificationId });
                  } catch (e) {
                    setError(message(e));
                  }
                })}
              >
                <PlanPicker plans={plans.data} loading={plans.isPending} failed={plans.isError} form={form} />
                <LabSection form={form} />
                <OwnerSection form={form} />
                <label className="flex items-start gap-3 text-sm">
                  <input type="checkbox" className="mt-1 size-4" {...form.register("acceptTerms")} />
                  <span>
                    أوافق على شروط الاستخدام وسياسة الخصوصية واتفاقية معالجة البيانات، وأقر إن البيانات اللي كتبتها صحيحة وإني مخوّل أسجّل المعمل.
                    {form.formState.errors.acceptTerms && <span className="mt-1 block text-crit">{form.formState.errors.acceptTerms.message}</span>}
                  </span>
                </label>
                <Button tone="primary" type="submit" busy={form.formState.isSubmitting} className="px-6 py-2.5 text-base">
                  ابعت كود التأكيد
                </Button>
              </form>
            ) : (
              <CodeStep
                data={step.data}
                verificationId={step.verificationId}
                onResend={async () => {
                  const r = await sendCode(step.data.owner.email);
                  setStep({ ...step, verificationId: r.verificationId });
                }}
                onDone={() => setStep({ kind: "done", email: step.data.owner.email })}
                onBack={(field, msg) => {
                  setStep({ kind: "form" });
                  setError(field ? null : msg);
                  if (field) setTimeout(() => form.setError(field, { message: msg }, { shouldFocus: true }), 0);
                }}
              />
            )}
          </>
        )}
      </main>
    </div>
  );
}

type F = ReturnType<typeof useForm<Form, unknown, Valid>>;

function Section({ title, children, hint }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <fieldset>
      <legend className="text-lg font-bold">{title}</legend>
      {hint && <p className="mt-1 text-sm text-ink-2">{hint}</p>}
      <div className="mt-4 grid gap-4 sm:grid-cols-2">{children}</div>
    </fieldset>
  );
}

function PlanPicker({ plans, loading, failed, form }: { plans?: PublicPlan[]; loading: boolean; failed: boolean; form: F }) {
  const selected = useWatch({ control: form.control, name: "planCode" });
  if (loading) return <p className="text-sm text-ink-3">جاري تحميل الباقات…</p>;
  if (failed) return <Notice>مقدرناش نجيب الباقات. حدّث الصفحة.</Notice>;
  if (!plans?.length) return <Notice tone="warn">التسجيل مش متاح دلوقتي. جرب تاني بعدين.</Notice>;
  return (
    <fieldset>
      <legend className="text-lg font-bold">الباقة</legend>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        {plans.map((p) => (
          <label
            key={p.code}
            className={`cursor-pointer rounded-lg border bg-paper p-4 ${selected === p.code ? "border-cobalt ring-1 ring-cobalt" : "border-line hover:border-ink-3"}`}
          >
            <span className="flex items-center gap-2">
              <input type="radio" value={p.code} className="size-4" {...form.register("planCode")} />
              <span className="font-semibold">{p.nameAr}</span>
            </span>
            {p.descriptionAr && <span className="mt-1 block text-sm text-ink-2">{p.descriptionAr}</span>}
            <span className="mt-2 block text-sm">
              {p.prices.map((x) => (
                <span key={`${x.interval}${x.currency}`} className="block">
                  <Ltr>{x.amount}</Ltr> {currency(x.currency)} {intervalLabel[x.interval]}
                </span>
              ))}
            </span>
            {p.trialDays > 0 && <span className="mt-1 block text-sm text-ok">أول {p.trialDays} يوم تجربة من غير دفع</span>}
          </label>
        ))}
      </div>
      {form.formState.errors.planCode && <p className="mt-2 text-sm text-crit">{form.formState.errors.planCode.message}</p>}
    </fieldset>
  );
}

function LabSection({ form }: { form: F }) {
  const { register, formState, setValue, getFieldState, control } = form;
  const e = formState.errors.lab;
  const nameEn = useWatch({ control, name: "lab.nameEn" });
  const slug = useWatch({ control, name: "lab.slug" });
  // Suggest the address from the English name until the user edits it themselves. The "edited" flag is the
  // field's dirty state, which lives in the form and survives this section unmounting (code step and back).
  useEffect(() => {
    if (getFieldState("lab.slug").isDirty || !nameEn) return;
    const s = nameEn
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^[^a-z]+|-+$/g, "")
      .slice(0, 30);
    setValue("lab.slug", s, { shouldValidate: getFieldState("lab.slug").isTouched });
  }, [nameEn, setValue, getFieldState]);

  const shape = /^[a-z][a-z0-9-]{1,28}[a-z0-9]$/.test(slug) && !slug.includes("--");
  // Ask the server only once typing pauses (the check is rate limited per visitor).
  const [settled, setSettled] = useState(slug);
  useEffect(() => {
    const id = setTimeout(() => setSettled(slug), 400);
    return () => clearTimeout(id);
  }, [slug]);
  const availability = useQuery({
    queryKey: ["slug", settled],
    queryFn: () => publicApi.get<{ available: boolean; reason?: string }>(`/v1/public/registrations/slug-availability?slug=${encodeURIComponent(settled)}`),
    enabled: shape && settled === slug,
    staleTime: 30_000,
  });
  const slugHint = !shape
    ? "حروف إنجليزي صغيرة وأرقام وشرطة"
    : availability.data
      ? availability.data.available
        ? `متاح: ${slug}.${baseDomain()}`
        : (availability.data.reason ?? "مستخدم، جرب اسم تاني")
      : "بنشوف لو متاح…";
  const slugTaken = availability.data && !availability.data.available;

  return (
    <Section title="بيانات المعمل">
      <Field label="اسم المعمل بالعربي" error={e?.nameAr?.message}>
        <Input invalid={!!e?.nameAr} {...register("lab.nameAr")} />
      </Field>
      <Field label="اسم المعمل بالإنجليزي" error={e?.nameEn?.message}>
        <Input ltr invalid={!!e?.nameEn} {...register("lab.nameEn")} />
      </Field>
      <Field label="الاسم القانوني" hint="زي ما هو في السجل التجاري" error={e?.legalName?.message}>
        <Input invalid={!!e?.legalName} {...register("lab.legalName")} />
      </Field>
      <Field label="الاسم المختصر (عنوان المعمل)" error={e?.slug?.message ?? (slugTaken ? slugHint : undefined)} hint={slugHint}>
        <Input ltr invalid={!!e?.slug || slugTaken} {...register("lab.slug")} />
      </Field>
      <Field label="المدينة" error={e?.city?.message}>
        <Input invalid={!!e?.city} {...register("lab.city")} />
      </Field>
      <Field label="إيميل التواصل" error={e?.contactEmail?.message}>
        <Input ltr type="email" invalid={!!e?.contactEmail} {...register("lab.contactEmail")} />
      </Field>
      <Field label="موبايل التواصل" error={e?.contactPhone?.message}>
        <Input ltr type="tel" inputMode="tel" invalid={!!e?.contactPhone} {...register("lab.contactPhone")} />
      </Field>
      <Field label="رقم السجل التجاري" hint="اختياري دلوقتي، وهنطلبه وقت المراجعة" error={e?.commercialRegNo?.message}>
        <Input ltr {...register("lab.commercialRegNo")} />
      </Field>
      <Field label="الرقم الضريبي" hint="اختياري" error={e?.taxNumber?.message}>
        <Input ltr {...register("lab.taxNumber")} />
      </Field>
    </Section>
  );
}

function OwnerSection({ form }: { form: F }) {
  const { register, formState } = form;
  const e = formState.errors.owner;
  return (
    <Section title="صاحب الحساب" hint="ده أول مستخدم في المعمل وليه كل الصلاحيات. هنبعت كود تأكيد على إيميله.">
      <Field label="الاسم" error={e?.fullNameAr?.message}>
        <Input autoComplete="name" invalid={!!e?.fullNameAr} {...register("owner.fullNameAr")} />
      </Field>
      <Field label="الإيميل" error={e?.email?.message}>
        <Input ltr type="email" autoComplete="email" invalid={!!e?.email} {...register("owner.email")} />
      </Field>
      <Field label="الموبايل" error={e?.phone?.message}>
        <Input ltr type="tel" inputMode="tel" autoComplete="tel" invalid={!!e?.phone} {...register("owner.phone")} />
      </Field>
      <Field label="كلمة السر" hint="10 حروف على الأقل. جملة طويلة أسهل في الحفظ وأصعب في التخمين." error={e?.password?.message}>
        <Input ltr type="password" autoComplete="new-password" invalid={!!e?.password} {...register("owner.password")} />
      </Field>
    </Section>
  );
}

/** Server error codes that belong to one field of the form. */
const fieldFor: Record<string, FieldPath<Form>> = { SLUG_TAKEN: "lab.slug", WEAK_PASSWORD: "owner.password", PLAN_NOT_AVAILABLE: "planCode" };

function CodeStep({
  data,
  verificationId,
  onResend,
  onDone,
  onBack,
}: {
  data: Valid;
  verificationId: string;
  onResend: () => Promise<void>;
  onDone: () => void;
  onBack: (field: FieldPath<Form> | null, message: string) => void;
}) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [wait, setWait] = useState(60);
  useEffect(() => {
    if (wait <= 0) return;
    const id = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(id);
  }, [wait]);

  const submit = async () => {
    setBusy(true);
    setError(null);
    setInfo(null);
    const { lab, ...rest } = data;
    try {
      await publicApi.post("/v1/public/registrations", {
        ...rest,
        lab: { ...lab, commercialRegNo: lab.commercialRegNo || undefined, taxNumber: lab.taxNumber || undefined },
        emailVerification: { id: verificationId, code },
      });
      onDone();
    } catch (e) {
      if (e instanceof ApiError && (e.code.startsWith("OTP_") || e.status === 429)) setError(e.message);
      else if (e instanceof ApiError && e.code === "VALIDATION_ERROR") {
        const path = (e.details as { path: string }[] | undefined)?.[0]?.path;
        onBack((path as FieldPath<Form>) ?? null, e.message);
      } else onBack(e instanceof ApiError ? (fieldFor[e.code] ?? null) : null, message(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="mt-8 max-w-md space-y-4 rounded-lg border border-line bg-paper p-6"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <h2 className="text-lg font-bold">أكّد الإيميل</h2>
      <p className="text-sm text-ink-2">
        بعتنا كود من 6 أرقام على <Ltr>{data.owner.email}</Ltr>. الكود صالح 10 دقايق. لو مش لاقيه، بص في الـ Spam.
      </p>
      <Field label="الكود" error={error ?? undefined}>
        <Input
          ltr
          autoFocus
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
          invalid={!!error}
          className="text-center text-lg tracking-[0.4em]"
        />
      </Field>
      {info && <Notice tone="ok">{info}</Notice>}
      <Button tone="primary" type="submit" busy={busy} disabled={code.length !== 6} className="w-full">
        تأكيد وإرسال الطلب
      </Button>
      <div className="flex justify-between text-sm">
        <button type="button" className="text-ink-2 hover:text-ink" onClick={() => onBack(null, "")}>
          تعديل البيانات
        </button>
        <button
          type="button"
          className="text-cobalt hover:underline disabled:text-ink-3 disabled:no-underline"
          disabled={wait > 0}
          onClick={async () => {
            setError(null);
            try {
              await onResend();
              setCode("");
              setWait(60);
              setInfo("بعتنا كود جديد. الكود القديم مبقاش صالح.");
            } catch (e) {
              setError(message(e));
            }
          }}
        >
          {wait > 0 ? `إعادة الإرسال بعد ${wait} ثانية` : "ابعت كود جديد"}
        </button>
      </div>
    </form>
  );
}

function Done({ email }: { email: string }) {
  return (
    <div className="mx-auto max-w-md py-10 text-center">
      <TubeCap cap="green" size={22} />
      <h1 className="mt-4 text-2xl font-bold">طلبك وصل</h1>
      <p className="mt-3 text-ink-2">
        بنراجع بيانات المعمل دلوقتي. أول ما نوافق هتقدر تدخل على عنوان معملك بالإيميل <Ltr>{email}</Ltr> وكلمة السر اللي اخترتها.
      </p>
      <Link href="/" className="mt-6 inline-block text-cobalt hover:underline">
        رجوع للصفحة الرئيسية
      </Link>
    </div>
  );
}
