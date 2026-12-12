"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Money } from "@/components/lab";
import { Button, Input, Panel, Select } from "@/components/ui";
import { errorText, labApi, useLab } from "../../context";
import { can, resultTypeLabel, Tag, type TestRow } from "../../model";
import { ContainerName, useCategories, useContainers } from "./hooks";
import { TestDialog } from "./tests/test-form";

export default function Tests() {
  const c = useLab();
  const router = useRouter();
  const [typed, setTyped] = useState("");
  const [q, setQ] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [active, setActive] = useState<"all" | "active" | "inactive">("active");
  const [adding, setAdding] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setQ(typed.trim()), 300);
    return () => clearTimeout(t);
  }, [typed]);

  const categories = useCategories();
  const containers = useContainers();
  const tests = useQuery({
    queryKey: ["catalog", "tests", q, categoryId, active],
    queryFn: () => labApi.get<TestRow[]>(`/v1/catalog/tests?${new URLSearchParams({ q, active, ...(categoryId ? { categoryId } : {}) })}`),
    placeholderData: keepPreviousData,
  });
  const canAdd = can(c.access, "catalog.update") && can(c.access, "catalog.pricing");
  const catName = (id: string | null) => categories.data?.find((x) => x.id === id)?.nameAr;

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold">التحاليل</h1>
          <p className="text-sm text-ink-2">
            الدليل بيبدأ فاضي: كل معمل بيدخل تحاليله وأسعاره وقيمه المرجعية بنفسه، ومفيش قيم مرجعية بتتستخدم قبل ما تتعتمد.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {can(c.access, "catalog.update") && (
            <Link href="/catalog/import" className="inline-flex items-center rounded-md border border-line bg-paper px-3.5 py-2 text-sm font-medium hover:bg-bench">
              استيراد من ملف
            </Link>
          )}
          {canAdd && (
            <Button tone="primary" onClick={() => setAdding(true)}>
              إضافة تحليل
            </Button>
          )}
        </div>
      </div>

      <div className="mb-3 grid gap-2 sm:grid-cols-[1fr_12rem_10rem]">
        <Input type="search" aria-label="بحث" placeholder="ابحث بالاسم أو الكود" value={typed} onChange={(e) => setTyped(e.target.value)} />
        <Select aria-label="القسم" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
          <option value="">كل الأقسام</option>
          {categories.data?.map((x) => (
            <option key={x.id} value={x.id}>
              {x.nameAr}
            </option>
          ))}
        </Select>
        <Select aria-label="الحالة" value={active} onChange={(e) => setActive(e.target.value as typeof active)}>
          <option value="active">الشغالة</option>
          <option value="inactive">الموقوفة</option>
          <option value="all">الكل</option>
        </Select>
      </div>

      <Panel>
        {tests.isPending ? (
          <p className="px-4 py-6 text-sm text-ink-3">جاري التحميل…</p>
        ) : tests.isError ? (
          <p className="px-4 py-6 text-sm text-crit">{errorText(tests.error)}</p>
        ) : tests.data.length === 0 ? (
          <div className="px-4 py-8 text-center text-sm text-ink-2">
            {q || categoryId || active !== "active" ? (
              <p>مفيش تحاليل بالشروط دي.</p>
            ) : (
              <p>
                لسه مفيش تحاليل.{" "}
                {canAdd && (
                  <>
                    ابدأ بالأقسام وأنواع العينات من{" "}
                    <Link href="/catalog/setup" className="text-cobalt-ink hover:underline">
                      الإعدادات
                    </Link>
                    ، وبعدين ضيف التحاليل واحد واحد أو{" "}
                    <Link href="/catalog/import" className="text-cobalt-ink hover:underline">
                      ارفعها من ملف
                    </Link>
                    .
                  </>
                )}
              </p>
            )}
          </div>
        ) : (
          <div className="relative overflow-x-auto">
            <table className={`w-full min-w-[48rem] text-sm ${tests.isPlaceholderData ? "opacity-60" : ""}`}>
              <thead className="text-xs text-ink-3">
                <tr className="border-b border-line">
                  <th className="px-4 py-2 text-start font-medium">الكود</th>
                  <th className="px-4 py-2 text-start font-medium">التحليل</th>
                  <th className="px-4 py-2 text-start font-medium">القسم</th>
                  <th className="px-4 py-2 text-start font-medium">الأنبوبة</th>
                  <th className="px-4 py-2 text-start font-medium">النتيجة</th>
                  <th className="px-4 py-2 text-start font-medium">السعر</th>
                </tr>
              </thead>
              <tbody>
                {tests.data.map((t) => (
                  <tr key={t.id} className="border-b border-line-2 last:border-0 hover:bg-bench">
                    <td className="px-4 py-3 font-mono text-xs" dir="ltr">
                      {t.code}
                    </td>
                    <td className="px-4 py-3">
                      <Link href={`/catalog/tests/${t.id}`} className="font-medium text-cobalt-ink hover:underline">
                        {t.nameAr}
                      </Link>
                      <p className="text-xs text-ink-3" dir="ltr">
                        {t.nameEn}
                      </p>
                      <p className="mt-1 flex flex-wrap gap-1">
                        {!t.isActive && <Tag>موقوف</Tag>}
                        {t.isOutsourced && <Tag tone="info">بيتبعت بره</Tag>}
                        {(t.resultType === "NUMERIC" || t.resultType === "CALCULATED") && t.approvedRanges === 0 && <Tag tone="warn">مفيش قيم مرجعية معتمدة</Tag>}
                      </p>
                    </td>
                    <td className="px-4 py-3 text-ink-2">{catName(t.categoryId) ?? "—"}</td>
                    <td className="px-4 py-3 text-ink-2">
                      <ContainerName c={containers.data?.find((x) => x.id === t.containerTypeId)} />
                    </td>
                    <td className="px-4 py-3 text-ink-2">
                      {resultTypeLabel[t.resultType]}
                      {t.defaultUnit && (
                        <>
                          {" "}
                          <bdi dir="ltr" className="text-xs text-ink-3">
                            {t.defaultUnit}
                          </bdi>
                        </>
                      )}
                      <p className="text-xs text-ink-3">خلال {t.turnaroundHours} ساعة</p>
                    </td>
                    <td className="px-4 py-3 font-medium">
                      <Money amount={t.price} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      <TestDialog test={null} open={adding} onClose={() => setAdding(false)} onSaved={(t) => router.push(`/catalog/tests/${t.id}`)} />
    </div>
  );
}
