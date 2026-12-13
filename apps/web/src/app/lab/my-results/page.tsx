"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Button, Field, Input, Notice } from "@/components/ui";
import { ApiError, publicApi } from "@/lib/api";
import { LabMark, NoLabHere, usePublicLab } from "../lab-name";
import { type ReportData, ReportView } from "../report/report-view";

const KEY = "lf_result_link";
const why = (e: unknown) => (e instanceof ApiError ? e.message : "حصلت مشكلة. جرب تاني.");

/**
 * Opened from the link in the patient's email (`/my-results#t=…`). The token stays out of the address bar
 * and server logs; this tab keeps it so a refresh still works. Seeing the report needs a code sent to the
 * patient's email; the access it buys lives only in this page's memory.
 */
export default function MyResults() {
  const { lab, missing } = usePublicLab();
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [challenge, setChallenge] = useState<{ id: string; email: string } | null>(null);
  const [code, setCode] = useState("");
  const [access, setAccess] = useState<string | null>(null);
  const [byReceipt, setByReceipt] = useState(false);
  const [receipt, setReceipt] = useState("");

  useEffect(() => {
    const fromLink = new URLSearchParams(window.location.hash.slice(1)).get("t");
    let t = fromLink;
    try {
      if (fromLink) sessionStorage.setItem(KEY, fromLink);
      else t = sessionStorage.getItem(KEY);
    } catch {
      /* storage blocked: the link still works until the page is closed */
    }
    setToken(t);
    if (fromLink) history.replaceState(null, "", window.location.pathname);
  }, []);

  const open = useQuery({
    queryKey: ["result-link", token],
    queryFn: () => publicApi.post<{ lab: { nameAr: string }; email: string | null; receiptCode: boolean }>("/v1/public/results/open", { token }),
    enabled: !!token,
    retry: false,
  });
  const send = useMutation({
    mutationFn: () => publicApi.post<{ verificationId: string; email: string }>("/v1/public/results/code", { token }),
    onSuccess: (r) => {
      setChallenge({ id: r.verificationId, email: r.email });
      setCode("");
    },
  });
  const verify = useMutation({
    mutationFn: () => publicApi.post<{ accessToken: string }>("/v1/public/results/verify", { token, verificationId: challenge!.id, code: code.trim() }),
    onSuccess: (r) => setAccess(r.accessToken),
  });
  const viaReceipt = useMutation({
    mutationFn: () => publicApi.post<{ accessToken: string }>("/v1/public/results/verify-receipt", { token, code: receipt }),
    onSuccess: (r) => setAccess(r.accessToken),
  });
  const report = useQuery({
    queryKey: ["my-report", token, access],
    queryFn: () => publicApi.post<ReportData>("/v1/public/results/report", { token, accessToken: access }),
    enabled: !!access,
    retry: false,
  });
  const expired = report.error instanceof ApiError && report.error.code === "RESULT_ACCESS_EXPIRED";
  useEffect(() => {
    if (expired) {
      setAccess(null);
      setChallenge(null);
    }
  }, [expired]);

  if (missing) return <NoLabHere />;
  if (report.data) {
    return (
      <ReportView
        data={report.data}
        onPdf={() => publicApi.download("/v1/public/results/report/pdf", { token, accessToken: access })}
        toolbar={
          <button type="button" onClick={() => setAccess(null)} className="rounded-md border border-line px-3 py-1.5 hover:bg-bench">
            اقفل النتايج
          </button>
        }
      />
    );
  }

  let body;
  if (token === undefined || (token && open.isPending) || (access && report.isPending)) {
    body = <p className="text-sm text-ink-3">جاري التحميل…</p>;
  } else if (!token || open.isError || !open.data) {
    body = (
      <>
        <h1 className="text-lg font-bold">الرابط مش صالح</h1>
        <p className="mt-2 text-sm text-ink-2">{open.error ? why(open.error) : "الرابط ناقص أو اتنسخ غلط. افتحه تاني من الإيميل."}</p>
      </>
    );
  } else if (!challenge && (byReceipt || !open.data.email)) {
    body = open.data.receiptCode ? (
      <form
        noValidate
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          viaReceipt.mutate();
        }}
      >
        <div>
          <h1 className="text-lg font-bold">نتايجك جاهزة</h1>
          <p className="mt-1 text-sm text-ink-2">اكتب &quot;كود فتح النتايج&quot; المطبوع على إيصال الطلب اللي خدته من المعمل: 8 حروف وأرقام.</p>
        </div>
        {expired && <Notice tone="warn">الجلسة خلصت. اكتب الكود تاني عشان تفتح النتايج.</Notice>}
        {viaReceipt.isError && <Notice>{why(viaReceipt.error)}</Notice>}
        <Field label="كود فتح النتايج">
          <Input
            ltr
            autoFocus
            autoComplete="off"
            className="font-mono tracking-widest"
            placeholder="XXXX-XXXX"
            value={receipt}
            onChange={(e) => setReceipt(e.target.value.toUpperCase().replace(/[^0-9A-Z-]/g, "").slice(0, 9))}
          />
        </Field>
        <Button tone="primary" type="submit" className="w-full" busy={viaReceipt.isPending} disabled={receipt.replace(/-/g, "").length !== 8}>
          افتح النتايج
        </Button>
        {open.data.email && (
          <button type="button" className="w-full text-sm text-cobalt-ink hover:underline" onClick={() => setByReceipt(false)}>
            ابعتلي كود على الإيميل بدل كده
          </button>
        )}
      </form>
    ) : (
      <>
        <h1 className="text-lg font-bold">نتايجك جاهزة</h1>
        <p className="mt-2 text-sm text-ink-2">مفيش إيميل ولا كود إيصال متسجلين للطلب ده، فمنقدرش نتأكد إنك صاحب النتايج من هنا. كلم المعمل يديك كود أو يسلّمك التقرير.</p>
      </>
    );
  } else if (!challenge) {
    body = (
      <div className="space-y-4">
        <div>
          <h1 className="text-lg font-bold">نتايجك جاهزة</h1>
          <p className="mt-1 text-sm text-ink-2">
            عشان نتأكد إنك صاحب النتايج، هنبعت كود من 6 أرقام على إيميلك {open.data.email && <bdi dir="ltr">{open.data.email}</bdi>}.
          </p>
        </div>
        {report.isError && !expired && <Notice>{why(report.error)}</Notice>}
        {expired && <Notice tone="warn">الجلسة خلصت. اطلب كود جديد عشان تفتح النتايج تاني.</Notice>}
        {send.isError && <Notice>{why(send.error)}</Notice>}
        <Button tone="primary" className="w-full" busy={send.isPending} onClick={() => send.mutate()}>
          ابعتلي الكود
        </Button>
        {open.data.receiptCode && (
          <button type="button" className="w-full text-sm text-cobalt-ink hover:underline" onClick={() => setByReceipt(true)}>
            معايا إيصال الطلب، هكتب الكود اللي عليه
          </button>
        )}
      </div>
    );
  } else {
    body = (
      <form
        noValidate
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          verify.mutate();
        }}
      >
        <div>
          <h1 className="text-lg font-bold">اكتب الكود</h1>
          <p className="mt-1 text-sm text-ink-2">
            بعتنا الكود على <bdi dir="ltr">{challenge.email}</bdi>. صالح 10 دقايق. لو مش لاقيه، بص في الرسايل المزعجة (Spam).
          </p>
        </div>
        {verify.isError && <Notice>{why(verify.error)}</Notice>}
        {send.isError && <Notice>{why(send.error)}</Notice>}
        <Field label="الكود">
          <Input ltr inputMode="numeric" autoComplete="one-time-code" maxLength={6} autoFocus value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
        </Field>
        <Button tone="primary" type="submit" className="w-full" busy={verify.isPending} disabled={code.length !== 6}>
          افتح النتايج
        </Button>
        <button type="button" className="w-full text-sm text-cobalt-ink hover:underline disabled:opacity-50" disabled={send.isPending} onClick={() => send.mutate()}>
          ابعت كود جديد
        </button>
      </form>
    );
  }

  return (
    <main className="grid min-h-dvh place-items-center px-4 py-10">
      <div className="w-full max-w-sm">
        <LabMark lab={lab} />
        <div className="rounded-lg border border-line bg-paper p-6">{body}</div>
        <p className="mt-4 text-center text-xs text-ink-3">الرابط ده خاص بيك. متبعتوش لحد.</p>
      </div>
    </main>
  );
}
