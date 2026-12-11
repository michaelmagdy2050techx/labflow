"use client";

import { useQuery } from "@tanstack/react-query";
import { type FormEvent, useEffect, useState } from "react";
import { Button, Field, Input, Notice } from "@/components/ui";
import { ApiError, publicApi } from "@/lib/api";
import { fmtDate, sexLabel, type Sex } from "../model";
import { LabMark, NoLabHere, usePublicLab } from "../lab-name";

type Answer =
  | { valid: false; lab: { nameAr: string } }
  | {
      valid: true;
      lab: { nameAr: string };
      state: "CURRENT" | "SUPERSEDED" | "REVOKED";
      report: { version: number; amended: boolean; releasedAt: string };
      latest: { version: number; releasedAt: string } | null;
      order: { orderNo: string; branch: string };
      patient: { initials: string; sex: Sex | null; ageYears: number | null };
    };

const clean = (v: string) => v.toUpperCase().replace(/[^0-9A-Z]/g, "").slice(0, 10);

/** Anyone holding a printed report checks it here, by the code (or QR) printed on it. */
export default function VerifyReport() {
  const { lab, missing } = usePublicLab();
  const [input, setInput] = useState("");
  const [code, setCode] = useState<string | null>(null);
  useEffect(() => {
    const c = new URLSearchParams(window.location.search).get("code");
    if (c) {
      setInput(clean(c));
      setCode(clean(c));
    }
  }, []);
  const q = useQuery({
    queryKey: ["verify", code],
    queryFn: () => publicApi.get<Answer>(`/v1/public/verify?code=${encodeURIComponent(code!)}`),
    enabled: !!code,
    retry: false,
    staleTime: 0,
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setCode(clean(input));
    history.replaceState(null, "", `${window.location.pathname}?code=${clean(input)}`);
  };

  if (missing) return <NoLabHere />;
  const a = q.data;

  return (
    <main className="grid min-h-dvh place-items-center px-4 py-10">
      <div className="w-full max-w-md">
        <LabMark lab={lab} />
        <div className="space-y-4 rounded-lg border border-line bg-paper p-6">
          <div>
            <h1 className="text-lg font-bold">التحقق من تقرير</h1>
            <p className="mt-1 text-sm text-ink-2">اكتب كود التحقق المطبوع تحت التقرير، أو امسح كود الـ QR.</p>
          </div>
          <form noValidate onSubmit={submit} className="flex items-end gap-2">
            <div className="flex-1">
              <Field label="كود التحقق">
                <Input ltr value={input} onChange={(e) => setInput(clean(e.target.value))} placeholder="10 حروف وأرقام" className="font-mono tracking-widest" />
              </Field>
            </div>
            <Button tone="primary" type="submit" busy={q.isFetching} disabled={input.length !== 10}>
              تحقق
            </Button>
          </form>

          {q.isError && <Notice>{q.error instanceof ApiError ? q.error.message : "حصلت مشكلة. جرب تاني."}</Notice>}
          {a && !a.valid && (
            <Notice>
              الكود ده مش لتقرير صادر من {a.lab.nameAr}. راجع الكود حرف حرف، ولو متأكد منه فالتقرير ده مش أصلي.
            </Notice>
          )}
          {a?.valid && (
            <section data-testid="verify-answer" className="space-y-3">
              {a.state === "CURRENT" && <Notice tone="ok">التقرير أصلي، وده آخر نسخة منه.</Notice>}
              {a.state === "SUPERSEDED" && (
                <Notice tone="warn">
                  التقرير ده أصلي بس اتعدّل بعده: فيه نسخة أحدث (نسخة <bdi>{a.latest?.version}</bdi> بتاريخ {fmtDate(a.latest?.releasedAt ?? null, true)}). اطلب النسخة الأحدث من صاحب التقرير.
                </Notice>
              )}
              {a.state === "REVOKED" && <Notice>التقرير ده اتلغى من المعمل ومينفعش يتاخد بيه.</Notice>}
              <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                <div><dt className="text-ink-3">المعمل</dt><dd>{a.lab.nameAr}</dd></div>
                <div><dt className="text-ink-3">الفرع</dt><dd>{a.order.branch}</dd></div>
                <div><dt className="text-ink-3">رقم الطلب</dt><dd><bdi dir="ltr">{a.order.orderNo}</bdi></dd></div>
                <div><dt className="text-ink-3">نسخة التقرير</dt><dd><bdi>{a.report.version}</bdi>{a.report.amended && " (معدّلة)"}</dd></div>
                <div><dt className="text-ink-3">تاريخ الإصدار</dt><dd>{fmtDate(a.report.releasedAt, true)}</dd></div>
                <div>
                  <dt className="text-ink-3">المريض</dt>
                  <dd>
                    {a.patient.initials}
                    {a.patient.sex && ` ، ${sexLabel[a.patient.sex]}`}
                    {a.patient.ageYears !== null && ` ، ${a.patient.ageYears} سنة`}
                  </dd>
                </div>
              </dl>
              <p className="text-xs text-ink-3">قارن البيانات دي بالورقة اللي معاك. الصفحة دي مبتعرضش النتايج نفسها ولا اسم المريض كامل.</p>
            </section>
          )}
        </div>
      </div>
    </main>
  );
}
