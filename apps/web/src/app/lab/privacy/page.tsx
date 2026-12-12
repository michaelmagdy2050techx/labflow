"use client";

import { useQuery } from "@tanstack/react-query";
import { publicApi } from "@/lib/api";
import { LabMark, NoLabHere, usePublicLab } from "../lab-name";
import type { PrivacyPolicy } from "../model";

const longDate = (iso: string) => new Date(iso).toLocaleDateString("ar-EG-u-nu-latn", { day: "numeric", month: "long", year: "numeric" });

/** The lab's privacy policy in force, for anyone on the lab's site (patients read it before agreeing). */
export default function PrivacyPage() {
  const { lab, missing } = usePublicLab();
  const q = useQuery({ queryKey: ["public-privacy-policy"], queryFn: () => publicApi.get<{ policy: PrivacyPolicy | null }>("/v1/public/privacy-policy"), retry: false });
  if (missing) return <NoLabHere />;
  const policy = q.data?.policy ?? null;
  return (
    <div className="min-h-dvh bg-bench">
      <header className="border-b border-line bg-paper">
        <div className="mx-auto flex max-w-2xl items-center px-4 py-3 [&>p]:mb-0 [&>p]:text-base">
          <LabMark lab={lab} />
        </div>
      </header>
      <main className="mx-auto max-w-2xl px-4 pb-24 pt-6">
        <h1 className="text-2xl font-bold">سياسة الخصوصية</h1>
        {q.isPending ? (
          <p className="mt-4 text-sm text-ink-3">جاري التحميل…</p>
        ) : q.isError ? (
          <p className="mt-4 text-sm text-crit">مقدرناش نجيب السياسة دلوقتي. جرب تاني كمان شوية.</p>
        ) : !policy ? (
          <p className="mt-4 text-ink-2">المعمل لسه منشرش سياسة الخصوصية بتاعته. لو عندك سؤال عن بياناتك، كلّم المعمل.</p>
        ) : (
          <>
            <p className="mt-1 text-sm text-ink-3">
              نسخة <bdi>{policy.version}</bdi>، من {longDate(policy.publishedAt)}
            </p>
            <article className="mt-5 whitespace-pre-wrap rounded-lg border border-line bg-paper px-5 py-5 text-[16px] leading-8" data-testid="public-policy">
              {policy.content}
            </article>
          </>
        )}
      </main>
    </div>
  );
}
