"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useRouter } from "next/navigation";
import QRCode from "qrcode";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { TubeCap } from "@/components/lab";
import { Button, Field, Input, Notice } from "@/components/ui";
import { ApiError, platformApi } from "@/lib/api";

type Step =
  | { kind: "password" }
  | { kind: "enroll"; challengeToken: string; secret: string; qr: string }
  | { kind: "verify"; challengeToken: string };

const PasswordForm = z.object({
  email: z.email("اكتب إيميل صحيح"),
  password: z.string().min(1, "اكتب كلمة السر"),
});
const CodeForm = z.object({ code: z.string().regex(/^\d{6}$/, "الكود 6 أرقام") });

const message = (e: unknown) => (e instanceof ApiError ? e.message : "مش قادرين نوصل للسيرفر. جرب تاني.");

export default function ConsoleLogin() {
  const router = useRouter();
  const [step, setStep] = useState<Step>({ kind: "password" });
  const [error, setError] = useState<string | null>(null);

  return (
    <main className="grid min-h-dvh place-items-center px-4 py-10">
      <div className="w-full max-w-sm">
        <p className="mb-6 flex items-center justify-center gap-2 text-lg font-bold" dir="ltr">
          <TubeCap cap="lavender" size={12} />
          LabFlow Console
        </p>
        <div className="rounded-lg border border-line bg-paper p-6">
          {error && (
            <div className="mb-4">
              <Notice>{error}</Notice>
            </div>
          )}
          {step.kind === "password" && (
            <PasswordStep
              onError={setError}
              onNext={async (r) => {
                setError(null);
                if (r.status === "mfa_required") return setStep({ kind: "verify", challengeToken: r.challengeToken });
                try {
                  const e = await platformApi.post<{ secret: string; otpauthUri: string }>("/v1/platform/auth/mfa/enroll", { challengeToken: r.challengeToken });
                  const qr = await QRCode.toString(e.otpauthUri, { type: "svg", margin: 0, errorCorrectionLevel: "M" });
                  setStep({ kind: "enroll", challengeToken: r.challengeToken, secret: e.secret, qr });
                } catch (err) {
                  setError(message(err));
                }
              }}
            />
          )}
          {step.kind !== "password" && (
            <CodeStep
              step={step}
              onError={setError}
              onRestart={() => {
                setError(null);
                setStep({ kind: "password" });
              }}
              onDone={() => router.replace("/")}
            />
          )}
        </div>
        <p className="mt-4 text-center text-xs text-ink-3">الدخول ده لفريق تشغيل المنصة بس. كل دخول بيتسجل.</p>
      </div>
    </main>
  );
}

function PasswordStep({ onNext, onError }: { onNext: (r: { status: string; challengeToken: string }) => Promise<void>; onError: (m: string) => void }) {
  const { register, handleSubmit, formState } = useForm<z.infer<typeof PasswordForm>>({ resolver: zodResolver(PasswordForm) });
  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={handleSubmit(async (v) => {
        try {
          await onNext(await platformApi.post<{ status: string; challengeToken: string }>("/v1/platform/auth/login", v));
        } catch (e) {
          onError(message(e));
        }
      })}
    >
      <h1 className="text-lg font-bold">تسجيل الدخول</h1>
      <Field label="الإيميل" error={formState.errors.email?.message}>
        <Input ltr type="email" autoComplete="username" autoFocus invalid={!!formState.errors.email} {...register("email")} />
      </Field>
      <Field label="كلمة السر" error={formState.errors.password?.message}>
        <Input ltr type="password" autoComplete="current-password" invalid={!!formState.errors.password} {...register("password")} />
      </Field>
      <Button tone="primary" type="submit" busy={formState.isSubmitting} className="w-full">
        متابعة
      </Button>
    </form>
  );
}

function CodeStep({
  step,
  onDone,
  onError,
  onRestart,
}: {
  step: Exclude<Step, { kind: "password" }>;
  onDone: () => void;
  onError: (m: string) => void;
  onRestart: () => void;
}) {
  const { register, handleSubmit, formState, setFocus, resetField } = useForm<z.infer<typeof CodeForm>>({ resolver: zodResolver(CodeForm) });
  useEffect(() => setFocus("code"), [setFocus]);
  const enrolling = step.kind === "enroll";

  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={handleSubmit(async ({ code }) => {
        try {
          await platformApi.post(enrolling ? "/v1/platform/auth/mfa/enroll/confirm" : "/v1/platform/auth/mfa/verify", { challengeToken: step.challengeToken, code });
          onDone();
        } catch (e) {
          if (e instanceof ApiError && e.code === "CHALLENGE_INVALID") return onRestart();
          resetField("code");
          onError(message(e));
        }
      })}
    >
      {enrolling ? (
        <>
          <h1 className="text-lg font-bold">فعّل التحقق بخطوتين</h1>
          <p className="text-sm text-ink-2">
            حساب المنصة لازم يكون عليه تحقق بخطوتين. امسح الكود ده بتطبيق Authenticator (زي Google Authenticator أو Microsoft Authenticator)، وبعدين اكتب الـ 6 أرقام اللي هتظهر.
          </p>
          <div className="mx-auto w-44 rounded-md bg-white p-3" role="img" aria-label="كود QR لتفعيل التحقق بخطوتين" dangerouslySetInnerHTML={{ __html: step.qr }} />
          <details className="text-sm text-ink-2">
            <summary className="cursor-pointer">مش قادر تمسح الكود؟</summary>
            <p className="mt-2">اكتب المفتاح ده في التطبيق يدوي:</p>
            <code dir="ltr" className="mt-1 block select-all break-all rounded bg-bench px-2 py-1.5 text-left text-xs tracking-wider">
              {step.secret}
            </code>
          </details>
        </>
      ) : (
        <>
          <h1 className="text-lg font-bold">كود التحقق</h1>
          <p className="text-sm text-ink-2">اكتب الـ 6 أرقام اللي ظاهرة في تطبيق Authenticator.</p>
        </>
      )}
      <Field label="الكود" error={formState.errors.code?.message}>
        <Input ltr inputMode="numeric" autoComplete="one-time-code" maxLength={6} className="text-center text-lg tracking-[0.4em]" invalid={!!formState.errors.code} {...register("code")} />
      </Field>
      <Button tone="primary" type="submit" busy={formState.isSubmitting} className="w-full">
        {enrolling ? "تفعيل ودخول" : "دخول"}
      </Button>
      <button type="button" onClick={onRestart} className="block w-full text-center text-sm text-ink-2 hover:text-ink">
        رجوع
      </button>
    </form>
  );
}
