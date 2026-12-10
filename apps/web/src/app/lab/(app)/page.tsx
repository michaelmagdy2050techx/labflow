"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import QRCode from "qrcode";
import { useState, type ReactNode } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { Dialog } from "@/components/dialog";
import { Button, Field, Input, Notice } from "@/components/ui";
import { errorText, labApi, useLab } from "../context";
import { can, fmtDate, subscriptionStatusLabel, Tag, tenantStatusLabel } from "../model";

/**
 * Home: the lab's state and the setup steps that are still open. No figures are shown that the
 * system does not have yet (orders, samples and results arrive with their modules).
 */
export default function LabHome() {
  const c = useLab();
  const [mfaOpen, setMfaOpen] = useState(false);
  const steps: { done: boolean; title: string; text: ReactNode; action?: ReactNode }[] = [];

  steps.push({
    done: c.user.mfaEnabled,
    title: "التحقق بخطوتين على حسابك",
    text: c.user.mfaEnabled ? "مفعّل. كل دخول بيحتاج كود من تطبيق Authenticator." : "بيحمي حسابك لو كلمة السر اتعرفت. محتاج تطبيق Authenticator على موبايلك.",
    action: c.user.mfaEnabled ? undefined : (
      <Button tone="primary" onClick={() => setMfaOpen(true)}>
        فعّله دلوقتي
      </Button>
    ),
  });
  if (can(c.access, "branches.read")) {
    steps.push({
      done: c.setup.activeBranches > 0,
      title: "بيانات الفروع",
      text: c.setup.activeBranches ? `عندك ${c.setup.activeBranches} ${c.setup.activeBranches === 1 ? "فرع شغال" : "فروع شغالة"}. راجع العناوين وأرقام التليفون.` : "ضيف أول فرع.",
      action: <LinkButton href="/branches">الفروع</LinkButton>,
    });
  }
  if (can(c.access, "employees.read")) {
    const waiting = c.setup.staffWithoutPassword;
    steps.push({
      done: c.setup.activeStaff > 1 && waiting === 0,
      title: "حسابات الموظفين",
      text:
        c.setup.activeStaff <= 1
          ? "ضيف الموظفين وحدد لكل واحد دوره وفرعه. الأدوار جاهزة (استقبال، فني، محاسب…) وتقدر تعدّلها. كل موظف بيختار كلمة السر بنفسه من رابط بيوصله."
          : waiting
            ? `${waiting} ${waiting === 1 ? "موظف لسه مختارش" : "موظفين لسه مختاروش"} كلمة السر. ابعتلهم رابط جديد لو القديم ضاع.`
            : `${c.setup.activeStaff} حساب شغال.`,
      action: <LinkButton href="/staff">الموظفين</LinkButton>,
    });
  }
  const open = steps.filter((s) => !s.done).length;

  return (
    <div className="mx-auto max-w-4xl">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold">أهلاً {c.user.fullNameAr.split(" ")[0]}</h1>
          <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-ink-2">
            {c.lab.nameAr}
            <Tag tone={c.lab.status === "ACTIVE" ? "ok" : c.lab.status === "TRIAL" ? "info" : "warn"}>{tenantStatusLabel[c.lab.status]}</Tag>
          </p>
        </div>
        {c.subscription && (
          <dl className="text-sm text-ink-2">
            <dt className="sr-only">الباقة</dt>
            <dd>
              باقة {c.subscription.plan.nameAr} · {subscriptionStatusLabel[c.subscription.status]}
              {c.subscription.status === "TRIALING" && c.subscription.trialEndsAt && ` لحد ${fmtDate(c.subscription.trialEndsAt)}`}
            </dd>
          </dl>
        )}
      </div>

      <section aria-labelledby="setup" className="mt-6 rounded-lg border border-line bg-paper">
        <header className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line px-4 py-3">
          <h2 id="setup" className="font-semibold">
            تجهيز المعمل
          </h2>
          <p className="text-xs text-ink-3">{open ? `فاضل ${open} من ${steps.length}` : "كله تمام"}</p>
        </header>
        <ol>
          {steps.map((s, i) => (
            <li key={s.title} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line-2 px-4 py-4 first:border-t-0">
              <span
                aria-hidden
                className={`grid size-7 shrink-0 place-items-center rounded-full text-xs font-bold ${s.done ? "bg-ok-wash text-ok" : "border border-line text-ink-3"}`}
              >
                {s.done ? "✓" : i + 1}
              </span>
              <div className="min-w-0 flex-1 basis-60">
                <p className="font-medium">
                  {s.title}
                  {s.done && <span className="sr-only"> (تم)</span>}
                </p>
                <p className="text-sm text-ink-2">{s.text}</p>
              </div>
              {s.action}
            </li>
          ))}
        </ol>
      </section>

      <p className="mt-6 text-sm text-ink-3">
        الطلبات والعينات والنتايج والحسابات هتظهر هنا لما الأقسام دي تشتغل في المعمل.
      </p>

      <MfaDialog open={mfaOpen} onClose={() => setMfaOpen(false)} />
    </div>
  );
}

function LinkButton({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className="inline-flex items-center rounded-md border border-line bg-paper px-3.5 py-2 text-sm font-medium hover:bg-bench">
      {children}
    </Link>
  );
}

const CodeForm = z.object({ code: z.string().regex(/^\d{6}$/, "الكود 6 أرقام") });

/** Turns on TOTP for the signed-in account (optional for roles that do not require it). */
function MfaDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [setup, setSetup] = useState<{ secret: string; qr: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const { register, handleSubmit, formState, reset } = useForm<z.infer<typeof CodeForm>>({ resolver: zodResolver(CodeForm) });

  const close = () => {
    setSetup(null);
    setError(null);
    reset();
    onClose();
  };
  const start = async () => {
    setStarting(true);
    setError(null);
    try {
      const e = await labApi.post<{ secret: string; otpauthUri: string }>("/v1/auth/staff/mfa/enroll");
      setSetup({ secret: e.secret, qr: await QRCode.toString(e.otpauthUri, { type: "svg", margin: 0, errorCorrectionLevel: "M" }) });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setStarting(false);
    }
  };

  return (
    <Dialog open={open} onClose={close} title="تفعيل التحقق بخطوتين">
      {error && (
        <div className="mb-3">
          <Notice>{error}</Notice>
        </div>
      )}
      {!setup ? (
        <div className="space-y-4">
          <p className="text-sm text-ink-2">نزّل تطبيق Authenticator على موبايلك (Google Authenticator أو Microsoft Authenticator)، وبعدين دوس "ابدأ".</p>
          <div className="flex justify-end gap-2">
            <Button onClick={close}>إلغاء</Button>
            <Button tone="primary" busy={starting} onClick={start}>
              ابدأ
            </Button>
          </div>
        </div>
      ) : (
        <form
          noValidate
          className="space-y-4"
          onSubmit={handleSubmit(async ({ code }) => {
            try {
              await labApi.post("/v1/auth/staff/mfa/enroll/confirm", { code });
              await qc.invalidateQueries({ queryKey: ["context"] });
              close();
            } catch (e) {
              reset();
              setError(errorText(e));
            }
          })}
        >
          <p className="text-sm text-ink-2">امسح الكود بالتطبيق، واكتب الـ 6 أرقام اللي هتظهر.</p>
          <div className="mx-auto w-44 rounded-md bg-white p-3" role="img" aria-label="كود QR لتفعيل التحقق بخطوتين" dangerouslySetInnerHTML={{ __html: setup.qr }} />
          <details className="text-sm text-ink-2">
            <summary className="cursor-pointer">مش قادر تمسح الكود؟</summary>
            <code dir="ltr" className="mt-2 block select-all break-all rounded bg-bench px-2 py-1.5 text-left text-xs tracking-wider">
              {setup.secret}
            </code>
          </details>
          <Field label="الكود" error={formState.errors.code?.message}>
            <Input ltr inputMode="numeric" autoComplete="one-time-code" maxLength={6} autoFocus invalid={!!formState.errors.code} {...register("code")} />
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" onClick={close}>
              إلغاء
            </Button>
            <Button tone="primary" type="submit" busy={formState.isSubmitting}>
              تفعيل
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
