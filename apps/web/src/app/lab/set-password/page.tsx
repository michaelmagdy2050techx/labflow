"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { Button, Field, Input, Notice } from "@/components/ui";
import { ApiError } from "@/lib/api";
import { labApi } from "../context";
import { LabMark, NoLabHere, usePublicLab } from "../lab-name";

const Form = z
  .object({
    password: z.string().min(10, "كلمة السر لازم تكون 10 حروف على الأقل").max(200),
    confirm: z.string(),
  })
  .refine((v) => v.password === v.confirm, { path: ["confirm"], message: "كلمتين السر مش زي بعض" });

/**
 * Opened from the one-time link a manager sent (`/set-password#t=…`). The token is in the fragment so it
 * never reaches server logs; it is removed from the address bar once read.
 */
export default function SetPassword() {
  const { lab, missing } = usePublicLab();
  const [token, setToken] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    const t = new URLSearchParams(window.location.hash.slice(1)).get("t");
    setToken(t);
    if (t) history.replaceState(null, "", window.location.pathname);
  }, []);

  const check = useQuery({
    queryKey: ["setup-link", token],
    queryFn: () => labApi.post<{ fullNameAr: string; login: string; firstTime: boolean }>("/v1/auth/staff/password-setup/check", { token }),
    enabled: !!token,
    retry: false,
  });
  const save = useMutation({ mutationFn: (password: string) => labApi.post("/v1/auth/staff/password-setup", { token, password }) });
  const { register, handleSubmit, formState } = useForm<z.infer<typeof Form>>({ resolver: zodResolver(Form) });

  if (missing) return <NoLabHere />;

  let body;
  if (token === undefined || (token && check.isPending)) {
    body = <p className="text-sm text-ink-3">جاري التحقق من الرابط…</p>;
  } else if (!token || check.isError || !check.data) {
    body = (
      <>
        <h1 className="text-lg font-bold">الرابط مش صالح</h1>
        <p className="mt-2 text-sm text-ink-2">
          {check.error instanceof ApiError ? check.error.message : "الرابط ناقص أو اتنسخ غلط."} الرابط بيشتغل مرة واحدة ولمدة 3 أيام.
        </p>
      </>
    );
  } else if (save.isSuccess) {
    body = (
      <>
        <h1 className="text-lg font-bold">تمام، كلمة السر اتحفظت</h1>
        <p className="mt-2 text-sm text-ink-2">ادخل دلوقتي بـ {<bdi dir="ltr">{check.data.login}</bdi>} وكلمة السر الجديدة.</p>
        <Link href="/login" className="mt-4 inline-flex rounded-md bg-cobalt px-3.5 py-2 text-sm font-medium text-white hover:bg-cobalt-ink">
          روح لصفحة الدخول
        </Link>
      </>
    );
  } else {
    body = (
      <form noValidate className="space-y-4" onSubmit={handleSubmit((v) => save.mutate(v.password))}>
        <div>
          <h1 className="text-lg font-bold">{check.data.firstTime ? `أهلاً ${check.data.fullNameAr}` : "كلمة سر جديدة"}</h1>
          <p className="mt-1 text-sm text-ink-2">
            اختار كلمة السر اللي هتدخل بيها بحساب <bdi dir="ltr">{check.data.login}</bdi>. لو عندك جلسات مفتوحة على أجهزة تانية هتتقفل.
          </p>
        </div>
        {save.isError && <Notice>{save.error instanceof ApiError ? save.error.message : "حصلت مشكلة. جرب تاني."}</Notice>}
        <Field label="كلمة السر" hint="10 حروف على الأقل. جملة سهلة تفتكرها أحسن من كلمة معقدة." error={formState.errors.password?.message}>
          <Input ltr type="password" autoComplete="new-password" autoFocus invalid={!!formState.errors.password} {...register("password")} />
        </Field>
        <Field label="اكتبها تاني" error={formState.errors.confirm?.message}>
          <Input ltr type="password" autoComplete="new-password" invalid={!!formState.errors.confirm} {...register("confirm")} />
        </Field>
        <Button tone="primary" type="submit" busy={save.isPending} className="w-full">
          احفظ كلمة السر
        </Button>
      </form>
    );
  }

  return (
    <main className="grid min-h-dvh place-items-center px-4 py-10">
      <div className="w-full max-w-sm">
        <LabMark lab={lab} />
        <div className="rounded-lg border border-line bg-paper p-6">{body}</div>
      </div>
    </main>
  );
}
