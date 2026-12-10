"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useRouter } from "next/navigation";
import QRCode from "qrcode";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { Button, Field, Input, Notice } from "@/components/ui";
import { ApiError } from "@/lib/api";
import { labApi } from "../context";
import { LabMark, NoLabHere, usePublicLab } from "../lab-name";

type Step =
  | { kind: "password" }
  | { kind: "enroll"; challengeToken: string; secret: string; qr: string }
  | { kind: "verify"; challengeToken: string };

type LoginResult = { status: "ok" } | { status: "mfa_required" | "mfa_enrollment_required"; challengeToken: string };

const PasswordForm = z.object({
  identifier: z.string().trim().min(3, "اكتب الإيميل أو رقم الموبايل"),
  password: z.string().min(1, "اكتب كلمة السر"),
});
const CodeForm = z.object({ code: z.string().regex(/^\d{6}$/, "الكود 6 أرقام") });

const message = (e: unknown) => (e instanceof ApiError ? e.message : "مش قادرين نوصل للسيرفر. جرب تاني.");

export default function LabLogin() {
  const router = useRouter();
  const { lab, missing } = usePublicLab();
  const [step, setStep] = useState<Step>({ kind: "password" });
  const [error, setError] = useState<string | null>(null);

  if (missing) return <NoLabHere />;

  return (
    <main className="grid min-h-dvh place-items-center px-4 py-10">
      <div className="w-full max-w-sm">
        <LabMark lab={lab} />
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
                if (r.status === "ok") return router.replace("/");
                if (r.status === "mfa_required") return setStep({ kind: "verify", challengeToken: r.challengeToken });
                try {
                  const e = await labApi.post<{ secret: string; otpauthUri: string }>("/v1/auth/staff/mfa/required-enroll", { challengeToken: r.challengeToken });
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
                setError("انتهت مهلة الخطوة دي. سجل دخول من الأول.");
                setStep({ kind: "password" });
              }}
              onDone={() => router.replace("/")}
            />
          )}
        </div>
        <p className="mt-4 text-center text-xs text-ink-3">نسيت كلمة السر؟ اطلب من مدير المعمل رابط جديد.</p>
      </div>
    </main>
  );
}

function PasswordStep({ onNext, onError }: { onNext: (r: LoginResult) => Promise<void>; onError: (m: string) => void }) {
  const { register, handleSubmit, formState } = useForm<z.infer<typeof PasswordForm>>({ resolver: zodResolver(PasswordForm) });
  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={handleSubmit(async (v) => {
        try {
          await onNext(await labApi.post<LoginResult>("/v1/auth/staff/login", v));
        } catch (e) {
          onError(message(e));
        }
      })}
    >
      <h1 className="text-lg font-bold">دخول الموظفين</h1>
      <Field label="الإيميل أو رقم الموبايل" error={formState.errors.identifier?.message}>
        <Input ltr autoComplete="username" autoFocus invalid={!!formState.errors.identifier} {...register("identifier")} />
      </Field>
      <Field label="كلمة السر" error={formState.errors.password?.message}>
        <Input ltr type="password" autoComplete="current-password" invalid={!!formState.errors.password} {...register("password")} />
      </Field>
      <Button tone="primary" type="submit" busy={formState.isSubmitting} className="w-full">
        دخول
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
          await labApi.post(enrolling ? "/v1/auth/staff/mfa/required-enroll/confirm" : "/v1/auth/staff/mfa/verify", { challengeToken: step.challengeToken, code });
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
            حسابك عنده صلاحيات إدارة، فلازم يكون عليه تحقق بخطوتين. امسح الكود بتطبيق Authenticator على موبايلك، وبعدين اكتب الـ 6 أرقام اللي هتظهر.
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
        <Input ltr inputMode="numeric" autoComplete="one-time-code" maxLength={6} invalid={!!formState.errors.code} {...register("code")} />
      </Field>
      <Button tone="primary" type="submit" busy={formState.isSubmitting} className="w-full">
        {enrolling ? "تفعيل ودخول" : "تأكيد"}
      </Button>
    </form>
  );
}
