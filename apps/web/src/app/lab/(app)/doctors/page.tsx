"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { Dialog } from "@/components/dialog";
import { Money } from "@/components/lab";
import { Button, Field, Input, Notice, Panel, Select } from "@/components/ui";
import { errorText, labApi, useLab } from "../../context";
import {
  can,
  type ContractList,
  contractStatusLabel,
  contractTone,
  contractTypeLabel,
  currencyLabel,
  type Doctor,
  type DoctorPaymentList,
  drName,
  type ExpenseStatus,
  feeBasisLabel,
  fmtDay,
  type ReferralRanking,
  Tag,
} from "../../model";
import { APPROVE_PAY, CONTRACTS_READ, ContractForm, labWide, MANAGE, PaymentsTable } from "./contracts/parts";
import { addsDoctors, DoctorForm } from "./shared";

type Tab = "directory" | "referrals" | "contracts";

export default function DoctorsPage() {
  return (
    <Suspense fallback={<p className="text-sm text-ink-3">جاري التحميل…</p>}>
      <Doctors />
    </Suspense>
  );
}

function Doctors() {
  const c = useLab();
  const router = useRouter();
  const params = useSearchParams();
  const tabs: { key: Tab; label: string }[] = [
    ...(can(c.access, "doctors.read") || can(c.access, "doctors.manage") ? [{ key: "directory" as const, label: "الدليل" }] : []),
    ...(can(c.access, "doctors.stats") ? [{ key: "referrals" as const, label: "التحويلات" }] : []),
    ...(labWide(c.access, ...CONTRACTS_READ, APPROVE_PAY) ? [{ key: "contracts" as const, label: "العقود والفواتير" }] : []),
  ];
  const asked = params.get("tab") as Tab | null;
  const tab = tabs.find((t) => t.key === asked)?.key ?? tabs[0]?.key;
  if (!tab) return <Notice>مش مسموحلك تشوف حاجة هنا.</Notice>;

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div>
        <h1 className="text-xl font-bold">الأطباء</h1>
        <p className="text-sm text-ink-2">الدكاترة اللي بيحوّلوا مرضى للمعمل، وعقود الخدمات الموثقة معاهم بأتعاب ثابتة.</p>
      </div>
      {tabs.length > 1 && (
        <div className="flex gap-1 border-b border-line" role="tablist">
          {tabs.map((t) => (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={tab === t.key}
              onClick={() => router.replace(`/doctors?tab=${t.key}`)}
              className={`-mb-px border-b-2 px-3 py-2 text-sm ${tab === t.key ? "border-cobalt font-medium text-cobalt-ink" : "border-transparent text-ink-2 hover:text-ink"}`}
            >
              {t.label}
            </button>
          ))}
        </div>
      )}
      {tab === "directory" && <Directory />}
      {tab === "referrals" && <Referrals />}
      {tab === "contracts" && <Contracts />}
    </div>
  );
}

function Directory() {
  const c = useLab();
  const [q, setQ] = useState("");
  const [term, setTerm] = useState("");
  const [showInactive, setShowInactive] = useState(false);
  const [adding, setAdding] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setTerm(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);
  const qs = new URLSearchParams({ active: showInactive ? "all" : "1", ...(term ? { q: term } : {}) }).toString();
  const list = useQuery({ queryKey: ["doctors", qs], queryFn: () => labApi.get<Doctor[]>(`/v1/doctors?${qs}`) });
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="w-72">
            <Input type="search" placeholder="الاسم، الرقم، التليفون، العيادة أو التخصص" aria-label="دوّر في الدليل" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} />
            اعرض الموقوفين كمان
          </label>
        </div>
        {addsDoctors(c.access) && (
          <Button tone="primary" onClick={() => setAdding(true)}>
            ضيف دكتور
          </Button>
        )}
      </div>
      <Panel>
        {list.isPending ? (
          <p className="p-4 text-sm text-ink-3">جاري التحميل…</p>
        ) : list.isError ? (
          <div className="p-4">
            <Notice>{errorText(list.error)}</Notice>
          </div>
        ) : list.data.length === 0 ? (
          <p className="p-6 text-center text-sm text-ink-2">{term ? "مفيش دكتور بالبيانات دي." : "الدليل فاضي. ضيف أول دكتور، أو ضيفه وانت بتسجل طلب."}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[40rem] text-sm">
              <thead className="text-xs text-ink-3">
                <tr className="border-b border-line">
                  <th className="px-4 py-2 text-start font-medium">الدكتور</th>
                  <th className="px-4 py-2 text-start font-medium">التخصص</th>
                  <th className="px-4 py-2 text-start font-medium">العيادة</th>
                  <th className="px-4 py-2 text-start font-medium">التليفون</th>
                </tr>
              </thead>
              <tbody>
                {list.data.map((d) => (
                  <tr key={d.id} className="border-b border-line-2 last:border-0" data-testid={`doctor-${d.doctorNo}`}>
                    <td className="px-4 py-3">
                      <Link href={`/doctors/${d.id}`} className="font-medium text-cobalt hover:underline">
                        {drName(d.fullNameAr)}
                      </Link>
                      {!d.isActive && (
                        <span className="ms-2">
                          <Tag>موقوف</Tag>
                        </span>
                      )}
                      <p className="text-xs text-ink-3">
                        <bdi dir="ltr">{d.doctorNo}</bdi>
                      </p>
                    </td>
                    <td className="px-4 py-3">{d.specialty ?? <span className="text-ink-3">ـ</span>}</td>
                    <td className="px-4 py-3">{d.clinicName ?? <span className="text-ink-3">ـ</span>}</td>
                    <td className="px-4 py-3">{d.phone ? <bdi dir="ltr">{d.phone}</bdi> : <span className="text-ink-3">ـ</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      <Dialog open={adding} onClose={() => setAdding(false)} title="دكتور جديد" wide>
        {adding && <DoctorForm onDone={() => setAdding(false)} onCancel={() => setAdding(false)} />}
      </Dialog>
    </>
  );
}

type Period = "month" | "3m" | "12m" | "year";
const periods: { key: Period; label: string }[] = [
  { key: "month", label: "الشهر ده" },
  { key: "3m", label: "آخر 3 شهور" },
  { key: "12m", label: "آخر 12 شهر" },
  { key: "year", label: "السنة دي" },
];
/** First day of the month `n` months back from `today` (YYYY-MM-DD). */
function monthsBack(today: string, n: number) {
  const total = Number(today.slice(0, 4)) * 12 + Number(today.slice(5, 7)) - 1 - n;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, "0")}-01`;
}
function rangeOf(p: Period, today: string) {
  if (p === "month") return { from: `${today.slice(0, 7)}-01`, to: today };
  if (p === "3m") return { from: monthsBack(today, 2), to: today };
  if (p === "year") return { from: `${today.slice(0, 4)}-01-01`, to: today };
  return { from: monthsBack(today, 11), to: today };
}

function Referrals() {
  const c = useLab();
  const branches = c.branches.filter((b) => can(c.access, "doctors.stats", b.id));
  const everywhere = c.access.owner || c.access.global.includes("doctors.stats");
  const [period, setPeriod] = useState<Period>("month");
  const [branchId, setBranchId] = useState("");
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: c.lab.timezone }).format(new Date());
  const r = rangeOf(period, today);
  const qs = new URLSearchParams({ ...r, ...(branchId ? { branchId } : {}) }).toString();
  const data = useQuery({ queryKey: ["referrals", qs], queryFn: () => labApi.get<ReferralRanking>(`/v1/doctors/referrals?${qs}`) });
  return (
    <>
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex flex-wrap gap-1" role="group" aria-label="الفترة">
          {periods.map((p) => (
            <button
              key={p.key}
              type="button"
              aria-pressed={period === p.key}
              onClick={() => setPeriod(p.key)}
              className={`rounded-md border px-3 py-1.5 text-sm ${period === p.key ? "border-cobalt bg-cobalt text-white" : "border-line bg-paper hover:bg-bench"}`}
            >
              {p.label}
            </button>
          ))}
        </div>
        {(everywhere || branches.length > 1) && (
          <div className="w-48">
            <Field label="الفرع">
              <Select value={branchId} onChange={(e) => setBranchId(e.target.value)}>
                <option value="">{everywhere ? "كل الفروع" : "فروعي"}</option>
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
      <Panel title={`من ${fmtDay(r.from)} لحد ${fmtDay(r.to)}`}>
        {data.isPending ? (
          <p className="p-4 text-sm text-ink-3">جاري التحميل…</p>
        ) : data.isError ? (
          <div className="p-4">
            <Notice>{errorText(data.error)}</Notice>
          </div>
        ) : data.data.doctors.length === 0 ? (
          <p className="p-6 text-center text-sm text-ink-2">مفيش طلبات عليها دكتور محوّل في الفترة دي.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[32rem] text-sm" data-testid="referrals">
              <thead className="text-xs text-ink-3">
                <tr className="border-b border-line">
                  <th className="px-4 py-2 text-start font-medium">الدكتور</th>
                  <th className="px-4 py-2 text-end font-medium">الطلبات</th>
                  <th className="px-4 py-2 text-end font-medium">المرضى</th>
                </tr>
              </thead>
              <tbody>
                {data.data.doctors.map((d) => (
                  <tr key={d.id} className="border-b border-line-2 last:border-0">
                    <td className="px-4 py-2">
                      <Link href={`/doctors/${d.id}`} className="text-cobalt hover:underline">
                        {drName(d.fullNameAr)}
                      </Link>
                      {d.specialty && <span className="ms-2 text-xs text-ink-3">{d.specialty}</span>}
                    </td>
                    <td className="px-4 py-2 text-end tabular-nums">{d.orders}</td>
                    <td className="px-4 py-2 text-end tabular-nums">{d.patients}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data.data && (
          <p className="border-t border-line px-4 py-2 text-xs text-ink-3">
            {data.data.withoutDoctor.orders > 0 && `فيه ${data.data.withoutDoctor.orders} طلب من غير دكتور محوّل. `}
            دي أعداد للمتابعة بس. المنصة مبتحسبش ولا بتسجل أي فلوس أو نسبة على التحويلات.
          </p>
        )}
      </Panel>
    </>
  );
}

const contractFilters: { key: "ALL" | "DRAFT" | "ACTIVE" | "EXPIRING" | "EXPIRED" | "TERMINATED"; label: string }[] = [
  { key: "ALL", label: "الكل" },
  { key: "DRAFT", label: "مسودات" },
  { key: "ACTIVE", label: "سارية" },
  { key: "EXPIRING", label: "هتخلص خلال 30 يوم" },
  { key: "EXPIRED", label: "خلصت مدتها" },
  { key: "TERMINATED", label: "اتنهت" },
];
const payFilters: { key: ExpenseStatus | "ALL"; label: string }[] = [
  { key: "SUBMITTED", label: "مستنية اعتماد" },
  { key: "APPROVED", label: "معتمدة ولسه متدفعتش" },
  { key: "PAID", label: "اتدفعت" },
  { key: "REJECTED", label: "مرفوضة" },
  { key: "ALL", label: "الكل" },
];

function Contracts() {
  const c = useLab();
  const router = useRouter();
  const cur = currencyLabel(c.lab.currency);
  const reads = labWide(c.access, ...CONTRACTS_READ);
  const [filter, setFilter] = useState<(typeof contractFilters)[number]["key"]>("ALL");
  const [payFilter, setPayFilter] = useState<ExpenseStatus | "ALL">("SUBMITTED");
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const list = useQuery({
    queryKey: ["doctor-contracts", filter],
    queryFn: () => labApi.get<ContractList>(`/v1/doctor-contracts${filter === "ALL" ? "" : `?status=${filter}`}`),
    enabled: reads,
  });
  const pays = useQuery({
    queryKey: ["doctor-payments", payFilter],
    queryFn: () => labApi.get<DoctorPaymentList>(`/v1/doctor-payments${payFilter === "ALL" ? "" : `?status=${payFilter}`}`),
  });
  const counts = list.data?.counts;
  return (
    <>
      {reads && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-1" role="group" aria-label="حالة العقد">
              {contractFilters.map((f) => (
                <button
                  key={f.key}
                  type="button"
                  aria-pressed={filter === f.key}
                  onClick={() => setFilter(f.key)}
                  className={`rounded-md border px-3 py-1.5 text-sm ${filter === f.key ? "border-cobalt bg-cobalt text-white" : "border-line bg-paper hover:bg-bench"}`}
                >
                  {f.label}
                  {f.key === "DRAFT" && !!counts?.drafts && <span className="ms-1 text-xs">({counts.drafts})</span>}
                  {f.key === "EXPIRING" && !!counts?.expiring && <span className="ms-1 text-xs">({counts.expiring})</span>}
                </button>
              ))}
            </div>
            {labWide(c.access, MANAGE) && (
              <Button tone="primary" onClick={() => setCreating(true)}>
                عقد جديد
              </Button>
            )}
          </div>
          <Panel>
            {list.isPending ? (
              <p className="p-4 text-sm text-ink-3">جاري التحميل…</p>
            ) : list.isError ? (
              <div className="p-4">
                <Notice>{errorText(list.error)}</Notice>
              </div>
            ) : list.data.items.length === 0 ? (
              <p className="p-6 text-center text-sm text-ink-2">{filter === "ALL" ? "مفيش عقود لسه." : "مفيش عقود هنا."}</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[56rem] text-sm">
                  <thead className="text-xs text-ink-3">
                    <tr className="border-b border-line">
                      <th className="px-4 py-2 text-start font-medium">العقد</th>
                      <th className="px-4 py-2 text-start font-medium">الدكتور</th>
                      <th className="px-4 py-2 text-end font-medium">الأتعاب</th>
                      <th className="px-4 py-2 text-start font-medium">المدة</th>
                      <th className="px-4 py-2 text-start font-medium">الحالة</th>
                      <th className="px-4 py-2 text-end font-medium">اتدفع</th>
                    </tr>
                  </thead>
                  <tbody>
                    {list.data.items.map((x) => (
                      <tr key={x.id} className="border-b border-line-2 align-top last:border-0" data-testid={`contract-${x.contractNo}`}>
                        <td className="px-4 py-3">
                          <Link href={`/doctors/contracts/${x.id}`} className="font-medium text-cobalt hover:underline">
                            {contractTypeLabel[x.type]}
                          </Link>
                          <p className="text-xs text-ink-3">
                            <bdi dir="ltr">{x.contractNo}</bdi> ، {x.documents} مستند
                          </p>
                        </td>
                        <td className="px-4 py-3">{drName(x.doctor.fullNameAr)}</td>
                        <td className="px-4 py-3 text-end whitespace-nowrap">
                          <Money amount={x.fixedFeeAmount} currency={cur} />
                          <p className="text-xs text-ink-3">{feeBasisLabel[x.feeBasis]}</p>
                        </td>
                        <td className="px-4 py-3 text-xs">
                          {fmtDay(x.startDate)}
                          {x.endDate ? ` لحد ${fmtDay(x.endDate)}` : " ، مفتوح"}
                        </td>
                        <td className="px-4 py-3">
                          <Tag tone={x.expiringSoon ? "warn" : contractTone[x.status]}>{contractStatusLabel[x.status]}</Tag>
                          {x.expiringSoon && <p className="mt-1 text-xs text-warn">باقي {x.expiresInDays} يوم</p>}
                        </td>
                        <td className="px-4 py-3 text-end">
                          <Money amount={x.payments.paid} currency={cur} />
                          {x.payments.submitted !== "0.00" && (
                            <p className="text-xs text-warn">
                              مستني اعتماد <bdi dir="ltr">{x.payments.submitted}</bdi>
                            </p>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </>
      )}

      <Panel title="فواتير الخدمات">
        <div className="flex flex-wrap gap-1 border-b border-line px-4 py-3" role="group" aria-label="حالة الفاتورة">
          {payFilters.map((f) => {
            const t = f.key === "ALL" ? null : pays.data?.totals[f.key];
            return (
              <button
                key={f.key}
                type="button"
                aria-pressed={payFilter === f.key}
                onClick={() => setPayFilter(f.key)}
                className={`rounded-md border px-3 py-1.5 text-sm ${payFilter === f.key ? "border-cobalt bg-cobalt text-white" : "border-line bg-paper hover:bg-bench"}`}
              >
                {f.label}
                {t && (
                  <span className={`ms-1.5 text-xs ${payFilter === f.key ? "text-white/80" : "text-ink-3"}`}>
                    ({t.count}) <bdi dir="ltr">{t.amount}</bdi>
                  </span>
                )}
              </button>
            );
          })}
        </div>
        {notice && (
          <div className="px-4 pt-3">
            <Notice tone="ok">{notice}</Notice>
          </div>
        )}
        {pays.isPending ? (
          <p className="p-4 text-sm text-ink-3">جاري التحميل…</p>
        ) : pays.isError ? (
          <div className="p-4">
            <Notice>{errorText(pays.error)}</Notice>
          </div>
        ) : (
          <PaymentsTable items={pays.data.items} showContract onNotice={setNotice} />
        )}
        <p className="border-t border-line px-4 py-2 text-xs text-ink-3">الفاتورة بتتسجل من صفحة العقد بتاعها، وحد غير اللي سجلها هو اللي يعتمدها، وبعدها تتدفع بتحويل.</p>
      </Panel>

      <Dialog open={creating} onClose={() => setCreating(false)} title="عقد خدمات جديد" wide>
        {creating && <ContractForm onDone={(x) => router.push(`/doctors/contracts/${x.id}`)} onCancel={() => setCreating(false)} />}
      </Dialog>
    </>
  );
}
