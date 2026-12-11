"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Field, Input, Panel } from "@/components/ui";
import { errorText, labApi, useLab } from "../../context";
import { can, fmtDate, type Paged, priorityLabel, Tag, type WorkRow } from "../../model";

type Stage = "entry" | "review" | "approve" | "release";
const stages: { key: Stage; label: string; permission: string; hint: string }[] = [
  { key: "entry", label: "إدخال النتايج", permission: "results.enter", hint: "طلبات عينتها وصلت المعمل وفيها نتايج لسه متدخلتش أو راجعة للتعديل." },
  { key: "review", label: "المراجعة الفنية", permission: "results.review", hint: "نتايج اتدخلت ومستنية مراجعة فنية من حد غير اللي دخّلها." },
  { key: "approve", label: "الاعتماد", permission: "results.approve", hint: "نتايج جاهزة للاعتماد الطبي." },
  { key: "release", label: "الإصدار", permission: "results.approve", hint: "نتايج معتمدة مستنية تتصدر في تقرير." },
];

export default function Worklist() {
  const c = useLab();
  const mine = stages.filter((s) => can(c.access, s.permission));
  const [stage, setStage] = useState<Stage>(mine[0]?.key ?? "entry");
  const [typed, setTyped] = useState("");
  const [q, setQ] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setQ(typed.trim()), 300);
    return () => clearTimeout(t);
  }, [typed]);
  const list = useQuery({
    queryKey: ["worklist", stage, q],
    queryFn: () => labApi.get<Paged<WorkRow>>(`/v1/lab/worklist?${new URLSearchParams({ stage, q, pageSize: "100" })}`),
    placeholderData: keepPreviousData,
    refetchInterval: 30_000,
  });
  const shown = mine.length ? mine : stages;
  const current = stages.find((s) => s.key === stage)!;

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div>
        <h1 className="text-xl font-bold">شغل المعمل</h1>
        <p className="text-sm text-ink-2">المستعجل الأول، وبعدين الأقدم. القايمة بتتحدث لوحدها كل نص دقيقة.</p>
      </div>
      <nav aria-label="مراحل الشغل" className="flex flex-wrap gap-1 border-b border-line">
        {shown.map((s) => (
          <button
            key={s.key}
            type="button"
            aria-current={stage === s.key ? "page" : undefined}
            onClick={() => setStage(s.key)}
            className={`-mb-px border-b-2 px-3 py-2 text-sm ${stage === s.key ? "border-cobalt font-medium text-ink" : "border-transparent text-ink-2 hover:text-ink"}`}
          >
            {s.label}
          </button>
        ))}
      </nav>
      <p className="text-sm text-ink-2">{current.hint}</p>
      <Field label="بحث">
        <Input type="search" placeholder="رقم الطلب أو اسم المريض أو الباركود" value={typed} onChange={(e) => setTyped(e.target.value)} />
      </Field>
      <Panel>
        {list.isPending ? (
          <p className="px-4 py-6 text-sm text-ink-3">جاري التحميل…</p>
        ) : list.isError ? (
          <p className="px-4 py-6 text-sm text-crit">{errorText(list.error)}</p>
        ) : list.data.items.length === 0 ? (
          <p className="px-4 py-8 text-center text-sm text-ink-2">مفيش شغل في المرحلة دي دلوقتي.</p>
        ) : (
          <ul className={`divide-y divide-line-2 ${list.isPlaceholderData ? "opacity-60" : ""}`}>
            {list.data.items.map((o) => (
              <li key={o.id}>
                <Link href={`/results/${o.id}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-sm hover:bg-bench">
                  <span className="min-w-0 flex-1">
                    <span className="font-medium">{o.patient.fullNameAr}</span>
                    <span className="ms-2 font-mono text-xs text-ink-3" dir="ltr">
                      {o.orderNo}
                    </span>
                    <span className="block text-xs text-ink-3">
                      {o.branch.nameAr} ، {fmtDate(o.createdAt, true)}
                    </span>
                  </span>
                  {o.priority !== "ROUTINE" && <Tag tone="crit">{priorityLabel[o.priority]}</Tag>}
                  {o.critical > 0 && <Tag tone="crit">نتيجة حرجة</Tag>}
                  <span className="text-xs text-ink-2">
                    <bdi>{o.atStage}</bdi> في المرحلة دي من <bdi>{Object.values(o.counts).reduce((a, b) => a + b, 0)}</bdi>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}
