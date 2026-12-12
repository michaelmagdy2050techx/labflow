"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { type ReactNode, useMemo, useState } from "react";
import { Money } from "@/components/lab";
import { Button, Field, Input, Notice, Panel, Select } from "@/components/ui";
import { errorText, labApi, useLab } from "../../context";
import { can, currencyLabel, type FinanceSummary, fmtDate, payMethodLabel, type Receivables } from "../../model";

type Preset = "today" | "yesterday" | "week" | "month" | "lastMonth" | "custom";
const presets: { key: Preset; label: string }[] = [
  { key: "today", label: "النهارده" },
  { key: "yesterday", label: "امبارح" },
  { key: "week", label: "آخر 7 أيام" },
  { key: "month", label: "الشهر ده" },
  { key: "lastMonth", label: "الشهر اللي فات" },
  { key: "custom", label: "فترة تانية" },
];

/** YYYY-MM-DD of now in the lab's time zone, shifted by whole days. */
function labDay(timeZone: string, shift = 0) {
  return new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date(Date.now() + shift * 86_400_000));
}
function rangeOf(p: Preset, tz: string): { from: string; to: string } {
  const today = labDay(tz);
  if (p === "yesterday") return { from: labDay(tz, -1), to: labDay(tz, -1) };
  if (p === "week") return { from: labDay(tz, -6), to: today };
  if (p === "month") return { from: `${today.slice(0, 8)}01`, to: today };
  if (p === "lastMonth") {
    const [y, m] = today.split("-").map(Number) as [number, number];
    const first = new Date(Date.UTC(y, m - 2, 1));
    const last = new Date(Date.UTC(y, m - 1, 0));
    return { from: first.toISOString().slice(0, 10), to: last.toISOString().slice(0, 10) };
  }
  return { from: today, to: today };
}
const dayLabel = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("ar-EG-u-nu-latn", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

/** Builds a CSV the spreadsheet opens in Arabic; cells that look like formulas are neutralised. */
function downloadCsv(name: string, rows: (string | number | null)[][]) {
  const cell = (v: string | number | null) => {
    let s = v === null ? "" : String(v);
    if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const blob = new Blob([`﻿${rows.map((r) => r.map(cell).join(",")).join("\r\n")}`], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function Finance() {
  const c = useLab();
  const branches = c.branches.filter((b) => can(c.access, "finance.view", b.id));
  const everywhere = c.access.owner || c.access.global.includes("finance.view");
  const [tab, setTab] = useState<"revenue" | "owed">("revenue");
  const [branchId, setBranchId] = useState(everywhere || branches.length !== 1 ? "" : (branches[0]?.id ?? ""));

  if (branches.length === 0) return <Notice>مش مسموحلك تشوف ماليات أي فرع.</Notice>;

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold">التقارير المالية</h1>
          <p className="text-sm text-ink-2">الفلوس اللي اتفوترت واتحصلت ورجعت، بتوقيت المعمل. والفلوس اللي لسه على المرضى.</p>
        </div>
        {branches.length > 1 && (
          <div className="w-56">
            <Field label="الفرع">
              <Select value={branchId} onChange={(e) => setBranchId(e.target.value)}>
                {everywhere || branches.length > 1 ? <option value="">{everywhere ? "كل الفروع" : "كل فروعي"}</option> : null}
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.nameAr}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
        )}
      </div>

      <div role="tablist" className="flex gap-1 border-b border-line">
        {(
          [
            ["revenue", "الإيراد والتحصيل"],
            ["owed", "فلوس لسه على المرضى"],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            role="tab"
            type="button"
            aria-selected={tab === k}
            onClick={() => setTab(k)}
            className={`-mb-px border-b-2 px-3 py-2 text-sm ${tab === k ? "border-cobalt font-bold text-ink" : "border-transparent text-ink-2 hover:text-ink"}`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "revenue" ? <Revenue branchId={branchId} /> : <Owed branchId={branchId} />}
    </div>
  );
}

function Revenue({ branchId }: { branchId: string }) {
  const c = useLab();
  const tz = c.lab.timezone;
  const [preset, setPreset] = useState<Preset>("today");
  const [custom, setCustom] = useState(() => rangeOf("month", tz));
  const range = preset === "custom" ? custom : rangeOf(preset, tz);
  const badRange = !range.from || !range.to || range.from > range.to;
  const qs = new URLSearchParams({ from: range.from, to: range.to, ...(branchId ? { branchId } : {}) }).toString();
  const data = useQuery({ queryKey: ["finance", "summary", qs], queryFn: () => labApi.get<FinanceSummary>(`/v1/finance/reports/summary?${qs}`), enabled: !badRange });
  const cur = currencyLabel(c.lab.currency);
  const m = (v: string) => <Money amount={v} currency={cur} />;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex flex-wrap gap-1" role="group" aria-label="الفترة">
          {presets.map((p) => (
            <button
              key={p.key}
              type="button"
              aria-pressed={preset === p.key}
              onClick={() => setPreset(p.key)}
              className={`rounded-md border px-3 py-1.5 text-sm ${preset === p.key ? "border-cobalt bg-cobalt text-white" : "border-line bg-paper hover:bg-bench"}`}
            >
              {p.label}
            </button>
          ))}
        </div>
        {preset === "custom" && (
          <div className="flex items-end gap-2">
            <div className="w-40">
              <Field label="من">
                <Input type="date" ltr value={custom.from} onChange={(e) => setCustom({ ...custom, from: e.target.value })} />
              </Field>
            </div>
            <div className="w-40">
              <Field label="لحد">
                <Input type="date" ltr value={custom.to} onChange={(e) => setCustom({ ...custom, to: e.target.value })} invalid={badRange} />
              </Field>
            </div>
          </div>
        )}
      </div>

      {badRange ? (
        <Notice tone="warn">اختار تاريخ بداية قبل تاريخ النهاية.</Notice>
      ) : data.isPending ? (
        <p className="text-sm text-ink-3">جاري التحميل…</p>
      ) : data.isError ? (
        <Notice>{errorText(data.error)}</Notice>
      ) : (
        <Report r={data.data} m={m} />
      )}
    </div>
  );
}

const invoiceCount = (n: number) => (n === 1 ? "فاتورة واحدة" : n === 2 ? "فاتورتين" : n <= 10 ? `${n} فواتير` : `${n} فاتورة`);

function Report({ r, m }: { r: FinanceSummary; m: (v: string) => ReactNode }) {
  const t = r.totals;
  // fees paid to doctors for contracted services; only in a lab-wide report (null when it covers some branches)
  const fees = t.doctorServices !== null && (t.doctorServiceCount ?? 0) > 0;
  const empty = t.invoices === 0 && t.payments === 0 && t.refunds === 0 && t.voidedInvoices === 0 && t.expenseCount === 0 && !fees;
  const period = r.from === r.to ? dayLabel(r.from) : `${dayLabel(r.from)} لحد ${dayLabel(r.to)}`;
  const exportCsv = () =>
    downloadCsv(`finance-${r.from}-${r.to}.csv`, [
      ["اليوم", "عدد الفواتير", "المفوتر", "المحصّل", "المسترد", "الصافي", "المصروفات", ...(fees ? ["أتعاب خدمات الدكاترة"] : []), "الصافي بعد المصروفات"],
      ...r.daily.map((d) => [d.date, d.invoices, d.billed, d.collected, d.refunded, d.net, d.expenses, ...(fees ? [d.doctorServices] : []), d.netAfterExpenses]),
      ["الإجمالي", t.invoices, t.billed, t.collected, t.refunded, t.net, t.expenses, ...(fees ? [t.doctorServices!] : []), t.netAfterExpenses],
      [],
      ["طريقة الدفع", "عدد", "المحصّل", "المسترد", "الصافي"],
      ...r.byMethod.map((x) => [payMethodLabel[x.method], x.count, x.collected, x.refunded, x.net]),
      ...(r.byCategory.length ? [[], ["بند المصروف", "عدد", "المبلغ"], ...r.byCategory.map((c) => [c.nameAr, c.count, c.amount])] : []),
    ]);

  return (
    <div className="space-y-4">
      <Panel
        title={<span>الخلاصة: {period}</span>}
        actions={
          !empty && (
            <Button onClick={exportCsv} data-testid="export-csv">
              نزّل ملف Excel (CSV)
            </Button>
          )
        }
      >
        <dl className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6" data-testid="totals">
          <Kpi label="الصافي بعد المصروفات" hint={fees ? "الصافي ناقص المصروفات وأتعاب الدكاترة المدفوعة" : "الصافي اللي دخل ناقص المصروفات المدفوعة"} big testid="kpi-net-after">
            {m(t.netAfterExpenses)}
          </Kpi>
          <Kpi label="الصافي اللي دخل" hint="المحصّل ناقص المسترد" testid="kpi-net">
            {m(t.net)}
          </Kpi>
          <Kpi label="المحصّل" hint={`${t.payments} دفعة`} testid="kpi-collected">
            {m(t.collected)}
          </Kpi>
          <Kpi label="المسترد" hint={`${t.refunds} استرداد`} testid="kpi-refunded">
            {m(t.refunded)}
          </Kpi>
          <Kpi label="المصروفات" hint={`${t.expenseCount} مصروف اتدفع`} testid="kpi-expenses">
            {m(t.expenses)}
          </Kpi>
          <Kpi label="المفوتر" hint={`${t.invoices} فاتورة ، خصومات ${t.discounts}`} testid="kpi-billed">
            {m(t.billed)}
          </Kpi>
        </dl>
        {t.voidedInvoices > 0 && (
          <p className="border-t border-line px-4 py-2 text-xs text-ink-3">
            اتلغى {t.voidedInvoices} فاتورة بإجمالي {m(t.voided)} (طلبات اتلغت). مش محسوبة في المفوتر.
          </p>
        )}
        {fees && (
          <p className="border-t border-line px-4 py-2 text-xs text-ink-2" data-testid="doctor-services-note">
            اتدفعت أتعاب خدمات لدكاترة بعقود موثقة: {invoiceCount(t.doctorServiceCount ?? 0)} بإجمالي {m(t.doctorServices!)}. محسوبة في الصافي بعد المصروفات.
          </p>
        )}
        {t.payableCount > 0 && (
          <p className="border-t border-line px-4 py-2 text-xs text-warn" data-testid="payable-note">
            فيه {t.payableCount} مصروف معتمد لسه متدفعش بإجمالي {m(t.payable)}. مش محسوب في المصروفات لحد ما يتدفع.
          </p>
        )}
      </Panel>

      {empty ? (
        <Notice tone="warn">مفيش فواتير ولا مدفوعات في الفترة دي.</Notice>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Panel title="بطريقة الدفع">
            <Grid head={["الطريقة", "عدد", "المحصّل", "المسترد", "الصافي"]} empty={r.byMethod.length === 0}>
              {r.byMethod.map((x) => (
                <tr key={x.method} className="border-b border-line-2 last:border-0">
                  <td className="px-4 py-2">{payMethodLabel[x.method]}</td>
                  <Num>{x.count}</Num>
                  <Num>{m(x.collected)}</Num>
                  <Num>{m(x.refunded)}</Num>
                  <Num strong>{m(x.net)}</Num>
                </tr>
              ))}
            </Grid>
          </Panel>

          <Panel title="بالكاشير (اللي استلم الفلوس)">
            <Grid head={["الموظف", "دفعات", "كاش", "الإجمالي"]} empty={r.byCashier.length === 0}>
              {r.byCashier.map((x) => (
                <tr key={x.userId ?? "-"} className="border-b border-line-2 last:border-0">
                  <td className="px-4 py-2">{x.name ?? "دفع أونلاين"}</td>
                  <Num>{x.count}</Num>
                  <Num>{x.byMethod.CASH ? m(x.byMethod.CASH) : "—"}</Num>
                  <Num strong>{m(x.amount)}</Num>
                </tr>
              ))}
            </Grid>
          </Panel>

          {r.byCategory.length > 0 && (
            <Panel title="المصروفات بالبند">
              <Grid head={["البند", "عدد", "المبلغ"]}>
                {r.byCategory.map((c) => (
                  <tr key={c.categoryId} className="border-b border-line-2 last:border-0">
                    <td className="px-4 py-2">{c.nameAr}</td>
                    <Num>{c.count}</Num>
                    <Num strong>{m(c.amount)}</Num>
                  </tr>
                ))}
              </Grid>
              <p className="px-4 pb-3 text-xs text-ink-3">بتاريخ الدفع، المدفوع بس.</p>
            </Panel>
          )}

          {r.byBranch.length > 1 && (
            <Panel title="بالفرع">
              <Grid head={["الفرع", "المفوتر", "المحصّل", "المسترد", "الصافي", "المصروفات", "بعد المصروفات"]}>
                {r.byBranch.map((b) => (
                  <tr key={b.branchId} className="border-b border-line-2 last:border-0">
                    <td className="px-4 py-2">{b.nameAr}</td>
                    <Num>{m(b.billed)}</Num>
                    <Num>{m(b.collected)}</Num>
                    <Num>{m(b.refunded)}</Num>
                    <Num>{m(b.net)}</Num>
                    <Num>{m(b.expenses)}</Num>
                    <Num strong>{m(b.netAfterExpenses)}</Num>
                  </tr>
                ))}
              </Grid>
              {fees && <p className="px-4 pb-3 text-xs text-ink-3">أتعاب الدكاترة على المعمل كله مش على فرع، فمش داخلة في أرقام الفروع.</p>}
            </Panel>
          )}

          <Panel title="أكتر التحاليل مبيعاً" className={(r.byCategory.length > 0 ? 1 : 0) + (r.byBranch.length > 1 ? 1 : 0) === 1 ? "" : "lg:col-span-2"}>
            <Grid head={["التحليل", "مرات", "قبل الخصم", "الخصم", "الصافي"]} empty={r.topItems.length === 0}>
              {r.topItems.map((x) => (
                <tr key={`${x.kind}-${x.name}`} className="border-b border-line-2 last:border-0">
                  <td className="px-4 py-2">
                    {x.name}
                    {x.kind === "PACKAGE" && <span className="ms-1 text-xs text-ink-3">(باقة)</span>}
                  </td>
                  <Num>{x.count}</Num>
                  <Num>{m(x.gross)}</Num>
                  <Num>{m(x.discount)}</Num>
                  <Num strong>{m(x.net)}</Num>
                </tr>
              ))}
            </Grid>
            <p className="px-4 pb-3 text-xs text-ink-3">بتاريخ تسجيل الطلب، ومن غير الطلبات الملغية.</p>
          </Panel>

          {r.daily.length > 1 && (
            <Panel title="يوم بيوم" className="lg:col-span-2">
              <Grid head={["اليوم", "فواتير", "المفوتر", "المحصّل", "المسترد", "الصافي", "المصروفات", ...(fees ? ["أتعاب الدكاترة"] : []), "بعد المصروفات"]}>
                {r.daily.map((d) => (
                  <tr key={d.date} className="border-b border-line-2 last:border-0">
                    <td className="px-4 py-2">{dayLabel(d.date)}</td>
                    <Num>{d.invoices}</Num>
                    <Num>{m(d.billed)}</Num>
                    <Num>{m(d.collected)}</Num>
                    <Num>{m(d.refunded)}</Num>
                    <Num>{m(d.net)}</Num>
                    <Num>{m(d.expenses)}</Num>
                    {fees && <Num>{m(d.doctorServices)}</Num>}
                    <Num strong>{m(d.netAfterExpenses)}</Num>
                  </tr>
                ))}
              </Grid>
            </Panel>
          )}
        </div>
      )}
    </div>
  );
}

function Owed({ branchId }: { branchId: string }) {
  const c = useLab();
  const cur = currencyLabel(c.lab.currency);
  const qs = branchId ? `?branchId=${branchId}` : "";
  const data = useQuery({ queryKey: ["finance", "receivables", branchId], queryFn: () => labApi.get<Receivables>(`/v1/finance/reports/receivables${qs}`) });
  const bucketLabel = useMemo(() => ({ "0-7": "آخر أسبوع", "8-30": "من 8 لـ 30 يوم", "31-90": "من 31 لـ 90 يوم", "90+": "أكتر من 90 يوم" }), []);
  if (data.isPending) return <p className="text-sm text-ink-3">جاري التحميل…</p>;
  if (data.isError) return <Notice>{errorText(data.error)}</Notice>;
  const r = data.data;
  const m = (v: string) => <Money amount={v} currency={cur} />;
  const exportCsv = () =>
    downloadCsv("receivables.csv", [
      ["الفاتورة", "الطلب", "المريض", "رقم المريض", "الموبايل", "الفرع", "تاريخ الفاتورة", "الإجمالي", "المدفوع", "الباقي", "عمرها بالأيام"],
      ...r.invoices.map((x) => [x.invoiceNo, x.order?.orderNo ?? "", x.patient?.fullNameAr ?? "", x.patient?.patientNo ?? "", x.patient?.phone ?? "", x.branch, x.issuedAt?.slice(0, 10) ?? "", x.total, x.amountPaid, x.balanceDue, x.ageDays]),
    ]);

  return (
    <div className="space-y-4">
      <Panel
        title={
          <span>
            الإجمالي على المرضى: <span data-testid="owed-total">{m(r.total)}</span> ({r.count} فاتورة)
          </span>
        }
        actions={
          r.count > 0 && (
            <Button onClick={exportCsv} data-testid="export-owed">
              نزّل ملف Excel (CSV)
            </Button>
          )
        }
      >
        <dl className="grid grid-cols-2 sm:grid-cols-4">
          {r.buckets.map((b) => (
            <div key={b.key} className="border-line px-4 py-3 sm:border-s sm:first:border-s-0">
              <dt className="text-xs text-ink-2">{bucketLabel[b.key]}</dt>
              <dd className={`mt-0.5 font-bold ${b.key === "90+" && b.count ? "text-crit" : b.key === "31-90" && b.count ? "text-warn" : ""}`}>{m(b.amount)}</dd>
              <dd className="text-xs text-ink-3">{b.count} فاتورة</dd>
            </div>
          ))}
        </dl>
      </Panel>

      {r.count === 0 ? (
        <Notice tone="ok">مفيش فلوس متأخرة على أي مريض.</Notice>
      ) : (
        <Panel title="الفواتير اللي لسه عليها فلوس (الأقدم الأول)">
          <Grid head={["الطلب", "المريض", "الفرع", "تاريخ الفاتورة", "الإجمالي", "المدفوع", "الباقي"]}>
            {r.invoices.map((x) => (
              <tr key={x.id} className="border-b border-line-2 last:border-0">
                <td className="px-4 py-2">
                  {x.order ? (
                    <Link href={`/orders/${x.order.id}`} className="text-cobalt hover:underline">
                      <bdi dir="ltr">{x.order.orderNo}</bdi>
                    </Link>
                  ) : (
                    <bdi dir="ltr">{x.invoiceNo}</bdi>
                  )}
                </td>
                <td className="px-4 py-2">
                  {x.patient?.fullNameAr ?? "—"}
                  {x.patient?.phone && (
                    <p className="text-xs text-ink-3">
                      <bdi dir="ltr">{x.patient.phone}</bdi>
                    </p>
                  )}
                </td>
                <td className="px-4 py-2 text-ink-2">{x.branch}</td>
                <td className="px-4 py-2">
                  {fmtDate(x.issuedAt)}
                  <p className={`text-xs ${x.ageDays > 30 ? "text-crit" : "text-ink-3"}`}>{x.ageDays === 0 ? "النهارده" : `من ${x.ageDays} يوم`}</p>
                </td>
                <Num>{m(x.total)}</Num>
                <Num>{m(x.amountPaid)}</Num>
                <Num strong>{m(x.balanceDue)}</Num>
              </tr>
            ))}
          </Grid>
          {r.truncated && <p className="px-4 pb-3 text-xs text-ink-3">ظاهر أقدم {r.invoices.length} فاتورة بس. الإجمالي والأعمار فوق محسوبين على كل الفواتير.</p>}
        </Panel>
      )}
    </div>
  );
}

function Kpi({ label, hint, big, testid, children }: { label: string; hint: string; big?: boolean; testid: string; children: ReactNode }) {
  return (
    <div className="border-line px-4 py-3 sm:border-s sm:[&:nth-child(3n+1)]:border-s-0 lg:[&:nth-child(4)]:border-s">
      <dt className="text-xs text-ink-2">{label}</dt>
      <dd className={`mt-0.5 font-bold ${big ? "text-2xl" : "text-lg"}`} data-testid={testid}>
        {children}
      </dd>
      <dd className="text-xs text-ink-3">{hint}</dd>
    </div>
  );
}

function Grid({ head, empty, children }: { head: string[]; empty?: boolean; children: ReactNode }) {
  if (empty) return <p className="p-4 text-sm text-ink-3">مفيش.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="text-xs text-ink-3">
          <tr className="border-b border-line">
            {head.map((h, i) => (
              <th key={h} className={`px-4 py-2 font-medium ${i === 0 ? "text-start" : "text-end"}`}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

function Num({ strong, children }: { strong?: boolean; children: ReactNode }) {
  return <td className={`px-4 py-2 text-end whitespace-nowrap ${strong ? "font-bold" : ""}`}>{children}</td>;
}
