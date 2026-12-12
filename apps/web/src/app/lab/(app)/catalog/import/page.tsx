"use client";

import Link from "next/link";
import { useState } from "react";
import { Button, Field, Input, Notice, Panel } from "@/components/ui";
import { ApiError } from "@/lib/api";
import { errorText, labApi, useLab, useLabMutation } from "../../../context";
import { can, currencyLabel, type ImportAction, type ImportChange, type ImportPlan, type ImportResult, type ImportRow, Tag } from "../../../model";
import { downloadCsv, labDay } from "../../finance/period";

const MAX_MB = 2;
const SHOWN = 200;
const ENCODING: Record<ImportPlan["encoding"], string> = { "utf-8": "UTF-8", "utf-16le": "UTF-16", "windows-1256": "ترميز ويندوز العربي" };
const SEPARATOR: Record<ImportPlan["delimiter"], string> = { ",": "بفاصلة", ";": "بفاصلة منقوطة", "\t": "بـ Tab" };
const linkBtn = "inline-flex items-center rounded-md border border-line bg-paper px-3.5 py-2 text-sm font-medium hover:bg-bench";

type Filter = ImportAction;
const FILTERS: { key: Filter; label: string }[] = [
  { key: "ERROR", label: "فيها أخطاء" },
  { key: "CREATE", label: "جديدة" },
  { key: "UPDATE", label: "هتتعدل" },
  { key: "UNCHANGED", label: "زي ما هي" },
];

function fileProblem(f: File | null): string | null {
  if (!f) return null;
  if (/\.(xlsx|xlsm|xls|ods)$/i.test(f.name)) return "ده ملف Excel. افتحه في Excel واختار Save As ونوع الملف CSV UTF-8، وارفع الملف الجديد.";
  if (!/\.(csv|txt)$/i.test(f.name)) return "ارفع ملف CSV.";
  if (f.size === 0) return "الملف فاضي.";
  if (f.size > MAX_MB * 1024 * 1024) return `أقصى حجم للملف ${MAX_MB} ميجا. قسّمه على أكتر من ملف.`;
  return null;
}
/** Browsers name a .csv's type differently (Excel on Windows says application/vnd.ms-excel); the server reads the bytes itself. */
const asCsv = (f: File) => new File([f], f.name, { type: "text/csv" });

export default function CatalogImport() {
  const c = useLab();
  const cur = currencyLabel(c.lab.currency);
  const [file, setFile] = useState<File | null>(null);
  const [picker, setPicker] = useState(0); // remounts the file input to clear it
  const [plan, setPlan] = useState<ImportPlan | null>(null);
  const [filter, setFilter] = useState<Filter>("ERROR");
  const [reason, setReason] = useState("");
  const [done, setDone] = useState<ImportResult | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const preview = useLabMutation(
    (f: File) => labApi.upload<ImportPlan>("/v1/catalog/import/preview", asCsv(f), "POST"),
    (p) => {
      setPlan(p);
      setFilter(p.summary.errors ? "ERROR" : p.summary.update ? "UPDATE" : p.summary.create ? "CREATE" : "UNCHANGED");
    },
  );
  const apply = useLabMutation(
    ({ f, p }: { f: File; p: ImportPlan }) =>
      labApi.upload<ImportResult>(`/v1/catalog/import?${new URLSearchParams({ fingerprint: p.fingerprint, ...(p.needsReason ? { reason: reason.trim() } : {}) })}`, asCsv(f), "POST"),
    (r) => setDone(r),
  );
  const stale = apply.error instanceof ApiError && apply.error.code === "IMPORT_STALE";

  const choose = (f: File | null) => {
    setFile(f);
    setPlan(null);
    setDone(null);
    preview.reset();
    apply.reset();
  };
  const startOver = () => {
    choose(null);
    setReason("");
    setPicker((n) => n + 1);
  };
  const download = async () => {
    setExporting(true);
    setExportError(null);
    try {
      const r = await labApi.get<{ headers: string[]; rows: string[][] }>("/v1/catalog/import/export");
      downloadCsv(`catalog-${labDay(c.lab.timezone)}.csv`, [r.headers, ...r.rows]);
    } catch (e) {
      setExportError(errorText(e));
    } finally {
      setExporting(false);
    }
  };

  if (!can(c.access, "catalog.update")) {
    return <Notice tone="warn">استيراد التحاليل محتاج صلاحية تعديل دليل التحاليل.</Notice>;
  }
  const problem = fileProblem(file);
  const shown = plan ? plan.rows.filter((r) => r.action === filter) : [];
  const toSave = plan ? plan.summary.create + plan.summary.update : 0;

  return (
    <div className="space-y-4">
      <div>
        <Link href="/catalog" className="text-sm text-cobalt-ink hover:underline">
          التحاليل
        </Link>
        <h1 className="text-xl font-bold">استيراد التحاليل والأسعار من ملف</h1>
        <p className="max-w-3xl text-sm text-ink-2">
          ارفع ملف CSV فيه تحاليلك وأسعارها، وهنوريك كل تحليل جديد وكل تغيير قبل ما يتحفظ أي حاجة. الملف بيتحفظ كله مرة واحدة أو مبيتحفظش خالص.
        </p>
      </div>

      {done ? (
        <Panel title="اتحفظ">
          <div className="space-y-3 p-4">
            <Notice tone="ok">
              اتحفظ الملف{plan?.fileName ? ` ${plan.fileName}` : ""}. جديد: <bdi>{done.created}</bdi>، اتعدّل: <bdi>{done.updated}</bdi>، أسعار اتغيرت: <bdi>{done.priceChanges}</bdi>.
            </Notice>
            <p className="text-sm text-ink-2">التحاليل الجديدة محتاجة قيمها المرجعية من صفحة كل تحليل، ومحدش بيستخدمها في النتايج قبل ما تتعتمد.</p>
            <div className="flex flex-wrap gap-2">
              <Link href="/catalog" className={linkBtn}>
                روح للتحاليل
              </Link>
              <Button onClick={startOver}>ارفع ملف تاني</Button>
            </div>
          </div>
        </Panel>
      ) : (
        <>
          <Panel title="الملف">
            <div className="space-y-4 p-4">
              <div className="flex flex-wrap items-center gap-3 rounded-md bg-bench px-3 py-2.5 text-sm">
                <p className="min-w-0 flex-1">أسهل طريقة: نزّل الملف الحالي، عدّل عليه في Excel، واحفظه CSV UTF-8 وارفعه هنا. لو الدليل فاضي هينزل بأسماء الأعمدة بس.</p>
                <Button busy={exporting} onClick={() => void download()}>
                  نزّل الملف الحالي
                </Button>
              </div>
              {exportError && <Notice>{exportError}</Notice>}
              {!can(c.access, "catalog.pricing") && (
                <Notice tone="warn">معاكش صلاحية تعديل الأسعار: تقدر تعدّل بيانات التحاليل الموجودة بس، والتحاليل الجديدة وتغيير الأسعار هيظهروا كأخطاء.</Notice>
              )}
              <form
                className="flex flex-wrap items-end gap-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (file && !problem) preview.mutate(file);
                }}
              >
                <div className="min-w-0 flex-1 sm:max-w-md">
                  <Field label="ملف CSV" hint={`أقصى حجم ${MAX_MB} ميجا.`} error={problem ?? undefined}>
                    <Input key={picker} type="file" accept=".csv,text/csv" onChange={(e) => choose(e.target.files?.[0] ?? null)} data-testid="import-file" />
                  </Field>
                </div>
                <Button tone="primary" busy={preview.isPending} disabled={!file || !!problem}>
                  {plan ? "راجع الملف تاني" : "راجع الملف"}
                </Button>
              </form>
              {preview.isError && <Notice>{errorText(preview.error)}</Notice>}
              <Columns />
            </div>
          </Panel>

          {plan && file && (
            <Panel title="المراجعة">
              <div className="space-y-4 p-4" data-testid="import-plan">
                <p className="text-sm text-ink-2">
                  اتقرا <bdi>{plan.summary.rows}</bdi> سطر من {plan.fileName ? <bdi dir="ltr">{plan.fileName}</bdi> : "الملف"} ({ENCODING[plan.encoding]}، الأعمدة مفصولة {SEPARATOR[plan.delimiter]}).
                </p>
                {plan.ignored.length > 0 && <Notice tone="warn">الأعمدة دي مش معروفة واتسابت: {plan.ignored.join("، ")}.</Notice>}

                <div className="flex flex-wrap gap-1.5" role="group" aria-label="اعرض السطور">
                  {FILTERS.map((f) => {
                    const n = plan.rows.filter((r) => r.action === f.key).length;
                    return (
                      <button
                        key={f.key}
                        type="button"
                        aria-pressed={filter === f.key}
                        onClick={() => setFilter(f.key)}
                        className={`rounded-md border px-3 py-1.5 text-sm ${filter === f.key ? "border-cobalt bg-cobalt text-white" : "border-line bg-paper hover:bg-bench"} ${f.key === "ERROR" && n && filter !== f.key ? "text-crit" : ""}`}
                      >
                        {f.label} <bdi className="font-semibold">{n}</bdi>
                      </button>
                    );
                  })}
                </div>

                {shown.length === 0 ? (
                  <p className="rounded-md border border-dashed border-line px-4 py-5 text-center text-sm text-ink-3">مفيش سطور هنا.</p>
                ) : (
                  <ul className="divide-y divide-line-2 rounded-md border border-line" data-testid="import-rows">
                    {shown.slice(0, SHOWN).map((r) => (
                      <PlanLine key={r.line} r={r} cur={cur} />
                    ))}
                  </ul>
                )}
                {shown.length > SHOWN && (
                  <p className="text-xs text-ink-3">
                    ظاهر أول <bdi>{SHOWN}</bdi> سطر من <bdi>{shown.length}</bdi>.
                  </p>
                )}

                {plan.summary.errors > 0 ? (
                  <Notice>صلّح السطور اللي فيها أخطاء في الملف وارفعه تاني. مفيش حاجة بتتحفظ غير لما الملف كله يبقى سليم.</Notice>
                ) : toSave === 0 ? (
                  <Notice tone="ok">الملف زي الدليل بالظبط، مفيش حاجة تتغير.</Notice>
                ) : (
                  <form
                    className="space-y-3 border-t border-line-2 pt-4"
                    onSubmit={(e) => {
                      e.preventDefault();
                      apply.mutate({ f: file, p: plan });
                    }}
                  >
                    <p className="text-sm">
                      هيتحفظ: جديد <bdi>{plan.summary.create}</bdi>، تعديل <bdi>{plan.summary.update}</bdi>
                      {plan.summary.priceChanges > 0 && (
                        <>
                          ، منهم <bdi>{plan.summary.priceChanges}</bdi> تغيير سعر
                        </>
                      )}
                      . التحاليل اللي مش في الملف مش هتتغير.
                    </p>
                    {plan.needsReason && (
                      <div className="sm:max-w-md">
                        <Field label="سبب تغيير الأسعار" hint="بيتسجل في سجل أسعار كل تحليل اتغير سعره.">
                          <Input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="زي: أسعار السنة الجديدة" />
                        </Field>
                      </div>
                    )}
                    <div className="flex flex-wrap items-center gap-2">
                      <Button tone="primary" busy={apply.isPending} disabled={stale || (plan.needsReason && reason.trim().length < 3)}>
                        احفظ التغييرات
                      </Button>
                      <Button type="button" onClick={startOver}>
                        إلغاء
                      </Button>
                    </div>
                    {apply.isError && (
                      <div className="space-y-2">
                        <Notice>{errorText(apply.error)}</Notice>
                        {stale && (
                          <Button type="button" tone="primary" busy={preview.isPending} onClick={() => (apply.reset(), preview.mutate(file))}>
                            راجع الملف تاني
                          </Button>
                        )}
                      </div>
                    )}
                  </form>
                )}
              </div>
            </Panel>
          )}
        </>
      )}
    </div>
  );
}

const shownValue = (c: ImportChange, v: string | null, cur: string) => (v === null ? "—" : c.field === "price" || c.field.startsWith("branch:") ? `${v} ${cur}` : v);

function PlanLine({ r, cur }: { r: ImportRow; cur: string }) {
  return (
    <li className="space-y-1 px-4 py-3 text-sm" data-testid={`import-line-${r.line}`}>
      <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="text-xs text-ink-3">
          سطر <bdi>{r.line}</bdi>
        </span>
        {r.code && (
          <bdi dir="ltr" className="font-mono text-xs text-ink-2">
            {r.code}
          </bdi>
        )}
        <span className="font-medium">{r.name ?? "—"}</span>
        {r.kind === "PACKAGE" && <Tag tone="info">باقة</Tag>}
      </p>
      {r.errors.map((e) => (
        <p key={e} className="text-crit">
          {e}
        </p>
      ))}
      {r.action !== "ERROR" && r.changes.length > 0 && (
        <ul className="flex flex-wrap gap-x-4 gap-y-0.5 text-ink-2">
          {r.changes.map((c) => (
            <li key={c.field}>
              <span className="text-ink-3">{c.label}:</span>{" "}
              {r.action === "CREATE" || c.from === null ? (
                <bdi className="text-ink">{shownValue(c, c.to, cur)}</bdi>
              ) : (
                <>
                  من <bdi>{shownValue(c, c.from, cur)}</bdi> لـ <bdi className="font-medium text-ink">{shownValue(c, c.to, cur)}</bdi>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {r.warnings.map((w) => (
        <p key={w} className="text-warn">
          {w}
        </p>
      ))}
    </li>
  );
}

const HELP: [string, string][] = [
  ["الكود", "مطلوب. بيه بنعرف التحليل: كود موجود يتعدّل، وكود جديد يبقى تحليل جديد."],
  ["الاسم بالعربي والاسم بالإنجليزي", "مطلوبين للتحليل الجديد."],
  ["السعر", "مطلوب للتحليل الجديد. رقم بس، زي 150 أو 150.50."],
  ["وقت النتيجة بالساعات", "مطلوب للتحليل الجديد."],
  ["النوع", "«تحليل» أو «باقة». لو فاضي بنعرفه من الكود. الباقات بتتعدّل بس، والجديدة بتتعمل من صفحة الباقات."],
  ["القسم ونوع العينة والأنبوبة", "الكود أو الاسم زي ما هو في «الأقسام والعينات والأنابيب»."],
  ["نوع النتيجة", "رقم أو نص أو اختيار. التحليل المحسوب بيتضاف من «إضافة تحليل» عشان معادلته."],
  ["الوحدة وساعات الصيام", "اختياري."],
  ["يتحجز أونلاين وشغال", "نعم أو لا."],
  ["سعر فرع …", "عمود لكل فرع باسمه أو كوده، زي «سعر فرع الشمال»: سعر خاص بالفرع ده بدل السعر الأساسي."],
];

function Columns() {
  return (
    <details className="rounded-md border border-line text-sm">
      <summary className="cursor-pointer px-3 py-2 font-medium">الأعمدة اللي بنقراها</summary>
      <div className="space-y-3 border-t border-line-2 px-3 py-3">
        <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-[14rem_1fr]">
          {HELP.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="font-medium">{k}</dt>
              <dd className="text-ink-2">{v}</dd>
            </div>
          ))}
        </dl>
        <p className="text-ink-2">
          الخانة الفاضية معناها «سيب القيمة زي ما هي». التحاليل اللي مش في الملف مش بتتغير، ومفيش حاجة بتتمسح. القيم المرجعية مش بتيجي من الملف: بتتدخل وتتعتمد من صفحة كل تحليل.
        </p>
      </div>
    </details>
  );
}
