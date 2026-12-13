"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { Dialog } from "@/components/dialog";
import { Button, Field, Input, Notice } from "@/components/ui";
import { currencyLabel, fmtDate, type InvoiceStatus, invoiceStatusLabel, invoiceTone, type PayMethod, payMethodLabel, Tag } from "../model";
import { type ReportData, ReportView } from "../report/report-view";
import {
  type Booking,
  clock,
  dayTitle,
  EmailSignIn,
  PatientShell,
  PersonForm,
  portalApi,
  price,
  relationLabel,
  SlotChooser,
  StatusPill,
  useBookingInfo,
  useMe,
  why,
} from "../patient-kit";
import { PrivacyTab } from "./privacy-tab";
import { TrendList } from "../trends";
import type { TrendSeries, VisitTrack } from "../model";
import { VisitProgress } from "../visit-progress";

type Tab = "bookings" | "results" | "invoices" | "family" | "privacy";
interface ResultItem {
  id: string;
  orderNo: string;
  createdAt: string;
  complete: boolean;
  patient: { id: string; fullNameAr: string };
  branch: { nameAr: string };
}
interface InvoiceRow {
  id: string;
  invoiceNo: string;
  status: InvoiceStatus;
  currency: string;
  date: string;
  total: string;
  amountPaid: string;
  balanceDue: string;
  orderNo: string | null;
  patient: { id: string; fullNameAr: string };
  branch: { nameAr: string };
}
interface InvoiceDetail {
  id: string;
  invoiceNo: string;
  status: InvoiceStatus;
  currency: string;
  date: string;
  voidedAt: string | null;
  subtotal: string;
  discountTotal: string;
  taxTotal: string;
  total: string;
  amountPaid: string;
  balanceDue: string;
  lab: { nameAr: string; nameEn: string };
  patient: { fullNameAr: string; patientNo: string };
  branch: { nameAr: string; addressAr: string; phone: string | null };
  order: { id: string; orderNo: string; resultReady: boolean } | null;
  lines: { description: string; quantity: string; unitPrice: string; discount: string; lineTotal: string }[];
  payments: { paymentNo: string; method: PayMethod; amount: string; paidAt: string }[];
  refunds: { paymentNo: string; amount: string; processedAt: string }[];
}
const longDate = (iso: string) => new Date(iso).toLocaleDateString("ar-EG-u-nu-latn", { day: "numeric", month: "long", year: "numeric" });

/** The patient's own space on the lab's site: bookings (move or cancel within the lab's notice), released results, bills, family, privacy choices. */
export default function PortalPage() {
  const { me, signedOut, pending, error } = useMe();
  const [tab, setTab] = useState<Tab>("bookings");
  const [report, setReport] = useState<string | null>(null);
  const [invoice, setInvoice] = useState<string | null>(null);
  // a full reload after signing out leaves no bookings or results in this tab's memory (shared phones)
  const logout = useMutation({
    mutationFn: () => portalApi.post("/v1/portal/auth/logout"),
    onSettled: () => window.location.replace("/portal"),
  });

  if (report) return <OpenReport orderId={report} onClose={() => setReport(null)} />;
  if (invoice) {
    return (
      <OpenInvoice
        id={invoice}
        onClose={() => setInvoice(null)}
        onResult={(orderId) => {
          setInvoice(null);
          setReport(orderId);
        }}
      />
    );
  }

  return (
    <PatientShell here="portal">
      {pending ? (
        <p className="text-sm text-ink-3">جاري التحميل…</p>
      ) : error ? (
        <Notice>{why(error)}</Notice>
      ) : signedOut || !me ? (
        <div className="mx-auto max-w-sm rounded-lg border border-line bg-paper p-5">
          <h1 className="mb-1 text-lg font-bold">ادخل حسابك</h1>
          <EmailSignIn intro={<p className="text-sm text-ink-2">حجوزاتك ونتايجك ونتايج عيلتك في مكان واحد.</p>} />
        </div>
      ) : (
        <>
          <div className="mb-4 flex items-center gap-2">
            <p className="min-w-0 truncate text-sm text-ink-2">
              داخل بـ <bdi dir="ltr">{me.email}</bdi>
            </p>
            <Button className="ms-auto px-3 py-1" busy={logout.isPending} onClick={() => logout.mutate()}>
              خروج
            </Button>
          </div>
          {me.waitingForLab && (
            <div className="mb-4 rounded-lg border border-cobalt/30 bg-cobalt-wash px-4 py-3" role="status" data-testid="waiting-for-lab">
              <p className="font-semibold text-cobalt-ink">عندك ملف في المعمل مستني التأكيد</p>
              <p className="mt-0.5 text-sm text-ink-2">
                فيه ملف متسجل في المعمل بإيميلك. أول ما المعمل يتأكد إنه بتاعك أو بتاع حد من عيلتك، هيظهر هنا بنتايجه وفواتيره.
              </p>
            </div>
          )}
          <div className="mb-4 flex gap-1 rounded-lg bg-paper p-1 ring-1 ring-line" role="tablist">
            {(
              [
                ["bookings", "حجوزاتي"],
                ["results", "النتايج"],
                ["invoices", "الفواتير"],
                ["family", "العيلة"],
                ["privacy", "الخصوصية"],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                role="tab"
                aria-selected={tab === k}
                onClick={() => setTab(k)}
                className="flex-1 rounded-md px-1 py-2 text-sm aria-selected:bg-cobalt aria-selected:font-semibold aria-selected:text-white"
              >
                {label}
              </button>
            ))}
          </div>
          {tab === "bookings" && <Bookings />}
          {tab === "results" && <Results onOpen={setReport} />}
          {tab === "invoices" && <Invoices onOpen={setInvoice} />}
          {tab === "family" && <Family people={me.people} waiting={me.waitingForLab} />}
          {tab === "privacy" && <PrivacyTab />}
        </>
      )}
    </PatientShell>
  );
}

function Bookings() {
  const info = useBookingInfo();
  const q = useQuery({ queryKey: ["portal-bookings"], queryFn: () => portalApi.get<{ policy: { changeNoticeHours: number }; items: Booking[] }>("/v1/portal/bookings") });
  const [moving, setMoving] = useState<Booking | null>(null);
  const [cancelling, setCancelling] = useState<Booking | null>(null);
  if (q.isPending) return <p className="text-sm text-ink-3">جاري التحميل…</p>;
  if (q.isError) return <Notice>{why(q.error)}</Notice>;
  const today = info.data?.today ?? "";
  const open = (b: Booking) => (b.status === "REQUESTED" || b.status === "CONFIRMED") && b.date >= today;
  const upcoming = q.data.items.filter(open).reverse();
  const past = q.data.items.filter((b) => !open(b));
  const currency = info.data?.currency ?? "";
  return (
    <div className="space-y-3">
      {upcoming.length === 0 && (
        <div className="rounded-lg border border-dashed border-line bg-paper p-5 text-center">
          <p className="text-ink-2">مفيش حجوزات جاية.</p>
          <Link href="/book" className="mt-3 inline-flex rounded-md bg-cobalt px-4 py-2 text-sm font-medium text-white hover:bg-cobalt-ink">
            احجز ميعاد
          </Link>
        </div>
      )}
      {upcoming.map((b) => (
        <BookingCard key={b.id} b={b} currency={currency} notice={q.data.policy.changeNoticeHours} onMove={() => setMoving(b)} onCancel={() => setCancelling(b)} />
      ))}
      {past.length > 0 && <h2 className="pt-3 text-sm font-semibold text-ink-2">حجوزات فاتت أو اتلغت</h2>}
      {past.map((b) => (
        <BookingCard key={b.id} b={b} currency={currency} notice={q.data.policy.changeNoticeHours} />
      ))}
      {moving && info.data && <MoveDialog b={moving} today={info.data.today} maxDays={info.data.policy.maxDaysAhead} onClose={() => setMoving(null)} />}
      {cancelling && <CancelDialog b={cancelling} onClose={() => setCancelling(null)} />}
    </div>
  );
}

function BookingCard({ b, currency, notice, onMove, onCancel }: { b: Booking; currency: string; notice: number; onMove?: () => void; onCancel?: () => void }) {
  const live = b.status === "REQUESTED" || b.status === "CONFIRMED";
  return (
    <article className={`rounded-lg border border-line bg-paper p-4 ${live ? "" : "opacity-80"}`} data-testid={`booking-${b.appointmentNo}`}>
      <div className="flex flex-wrap items-center gap-2">
        <StatusPill status={b.status} />
        <span className="ms-auto font-mono text-xs text-ink-3" dir="ltr">{b.appointmentNo}</span>
      </div>
      <p className="mt-2 text-lg font-bold">
        {dayTitle(b.date)}، {clock(b.time)}
      </p>
      <p className="text-sm text-ink-2">{b.homeVisit ? `زيارة منزلية — ${b.homeVisit.addressText}` : `${b.branch.nameAr}، ${b.branch.addressAr}`}</p>
      <p className="mt-1 text-sm">لـ {b.patient.fullNameAr}</p>
      {b.items.length > 0 && <p className="mt-1 text-sm text-ink-2">{b.items.map((i) => i.nameAr).join("، ")}</p>}
      {b.quotedTotal && <p className="mt-1 text-sm">الإجمالي التقريبي: <b>{price(b.quotedTotal, currency)}</b></p>}
      {b.status === "CANCELLED" && b.cancelReason && <p className="mt-1 text-sm text-ink-3">{b.cancelReason}</p>}
      {b.homeVisit && FOLLOW.includes(b.homeVisit.status) && <FollowVisit bookingId={b.id} />}
      {live && onMove && (
        b.canChange ? (
          <div className="mt-3 flex gap-2">
            <Button className="flex-1" onClick={onMove}>غيّر الميعاد</Button>
            <Button tone="danger" className="flex-1" onClick={onCancel}>إلغاء</Button>
          </div>
        ) : (
          <p className="mt-3 text-xs text-ink-3">التغيير والإلغاء من هنا متاحين لحد {notice} ساعة قبل الميعاد. للتغيير دلوقتي كلم المعمل{b.branch.phone ? <> على <bdi dir="ltr">{b.branch.phone}</bdi></> : ""}.</p>
        )
      )}
    </article>
  );
}

/** Home visit statuses worth following live in the portal: from a collector being set until the sample is taken. */
const FOLLOW = ["ASSIGNED", "ACCEPTED", "EN_ROUTE", "ARRIVED", "COLLECTED"];

function FollowVisit({ bookingId }: { bookingId: string }) {
  const q = useQuery({
    queryKey: ["portal-track", bookingId],
    queryFn: () => portalApi.get<VisitTrack>(`/v1/portal/bookings/${bookingId}/track`),
    refetchInterval: 30_000,
  });
  if (!q.data) return null;
  return (
    <div className="mt-3">
      <VisitProgress t={q.data} />
    </div>
  );
}

function MoveDialog({ b, today, maxDays, onClose }: { b: Booking; today: string; maxDays: number; onClose: () => void }) {
  const qc = useQueryClient();
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const move = useMutation({
    mutationFn: () => portalApi.post<Booking>(`/v1/portal/bookings/${b.id}/reschedule`, { date, time }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["portal-bookings"] });
      void qc.invalidateQueries({ queryKey: ["public-availability"] });
      onClose();
    },
    onError: () => void qc.invalidateQueries({ queryKey: ["public-availability"] }),
  });
  const place = b.homeVisit ? { zoneId: b.homeVisit.zone.id } : { branchId: b.branchId };
  return (
    <Dialog open onClose={onClose} title="غيّر الميعاد">
      <p className="mb-3 text-sm text-ink-2">الميعاد الحالي: {dayTitle(b.date)}، {clock(b.time)}</p>
      <SlotChooser place={place} today={today} maxDays={maxDays} date={date} time={time} onDate={setDate} onTime={setTime} />
      {move.isError && <div className="mt-3"><Notice>{why(move.error)}</Notice></div>}
      <div className="mt-4 flex gap-2">
        <Button tone="primary" className="flex-1" disabled={!date || !time} busy={move.isPending} onClick={() => move.mutate()} data-testid="confirm-move">
          غيّره
        </Button>
        <Button onClick={onClose}>رجوع</Button>
      </div>
    </Dialog>
  );
}

function CancelDialog({ b, onClose }: { b: Booking; onClose: () => void }) {
  const qc = useQueryClient();
  const [reason, setReason] = useState("");
  const cancel = useMutation({
    mutationFn: () => portalApi.post<Booking>(`/v1/portal/bookings/${b.id}/cancel`, reason.trim() ? { reason: reason.trim() } : {}),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["portal-bookings"] });
      onClose();
    },
  });
  return (
    <Dialog open onClose={onClose} title="إلغاء الحجز">
      <p className="mb-3 text-sm text-ink-2">
        هتلغي حجز {b.patient.fullNameAr} يوم {dayTitle(b.date)}، {clock(b.time)}. الميعاد هيتفتح لحد تاني.
      </p>
      <Field label="السبب (اختياري)">
        <Input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
      </Field>
      {cancel.isError && <div className="mt-3"><Notice>{why(cancel.error)}</Notice></div>}
      <div className="mt-4 flex gap-2">
        <Button tone="danger" className="flex-1" busy={cancel.isPending} onClick={() => cancel.mutate()} data-testid="confirm-cancel">
          ألغي الحجز
        </Button>
        <Button onClick={onClose}>رجوع</Button>
      </div>
    </Dialog>
  );
}

function Results({ onOpen }: { onOpen: (orderId: string) => void }) {
  const q = useQuery({ queryKey: ["portal-results"], queryFn: () => portalApi.get<{ items: ResultItem[] }>("/v1/portal/results") });
  if (q.isPending) return <p className="text-sm text-ink-3">جاري التحميل…</p>;
  if (q.isError) return <Notice>{why(q.error)}</Notice>;
  if (q.data.items.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-line bg-paper p-5 text-center text-sm text-ink-2">
        مفيش نتايج لسه. أول ما المعمل يطلّع نتيجة ليك أو لحد من عيلتك هتلاقيها هنا.
        <p className="mt-2 text-xs text-ink-3">النتايج بتظهر للأشخاص اللي في حسابك: اللي ضفتهم بنفسك، واللي المعمل أكّد إنهم تبعك.</p>
      </div>
    );
  }
  const people = [...new Map(q.data.items.map((r) => [r.patient.id, r.patient])).values()];
  return (
    <div className="space-y-6">
    <ul className="space-y-2">
      {q.data.items.map((r) => (
        <li key={r.id}>
          <button type="button" onClick={() => onOpen(r.id)} className="flex w-full items-center gap-3 rounded-lg border border-line bg-paper p-4 text-start hover:border-cobalt" data-testid={`result-${r.orderNo}`}>
            <span className="min-w-0 flex-1">
              <span className="block font-semibold">{r.patient.fullNameAr}</span>
              <span className="block text-sm text-ink-2">
                {new Date(r.createdAt).toLocaleDateString("ar-EG-u-nu-latn", { day: "numeric", month: "long", year: "numeric" })} · {r.branch.nameAr}
              </span>
              {!r.complete && <span className="text-xs text-warn">جزء من النتايج لسه مطلعش</span>}
            </span>
            <span className="text-sm font-medium text-cobalt-ink">افتح</span>
          </button>
        </li>
      ))}
    </ul>
    <Trends people={people} />
    </div>
  );
}

/** How each test moved across visits, for one person on the account at a time. */
function Trends({ people }: { people: { id: string; fullNameAr: string }[] }) {
  const [who, setWho] = useState(people[0]?.id ?? "");
  const q = useQuery({ queryKey: ["portal-trends", who], queryFn: () => portalApi.get<{ series: TrendSeries[] }>(`/v1/portal/trends/${who}`), enabled: !!who });
  if (!who) return null;
  return (
    <section className="rounded-lg border border-line bg-paper p-4" data-testid="portal-trends">
      <h2 className="font-semibold">تطوّر النتايج</h2>
      <p className="mt-1 text-sm text-ink-2">قيم كل تحليل على مر الزيارات، زي ما طلعت في التقارير. اضغط على التحليل عشان تشوف الرسم.</p>
      {people.length > 1 && (
        <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="مين">
          {people.map((p) => (
            <button key={p.id} type="button" aria-pressed={who === p.id} onClick={() => setWho(p.id)} className="rounded-full border border-line px-3 py-1 text-sm aria-pressed:border-cobalt aria-pressed:bg-cobalt-wash aria-pressed:text-cobalt-ink">
              {p.fullNameAr}
            </button>
          ))}
        </div>
      )}
      <div className="mt-3">
        {q.isPending ? <p className="text-sm text-ink-3">جاري التحميل…</p> : q.isError ? <Notice>{why(q.error)}</Notice> : <TrendList series={q.data.series} />}
      </div>
      <p className="mt-3 text-xs text-ink-3">الرسم للمتابعة بس. اسأل دكتورك عن معنى أي تغيير.</p>
    </section>
  );
}

function OpenReport({ orderId, onClose }: { orderId: string; onClose: () => void }) {
  const q = useQuery({ queryKey: ["portal-report", orderId], queryFn: () => portalApi.get<ReportData>(`/v1/portal/results/${orderId}`), retry: false });
  if (q.data) {
    return (
      <ReportView
        data={q.data}
        onPdf={() => portalApi.download(`/v1/portal/results/${orderId}/pdf`)}
        toolbar={
          <button type="button" onClick={onClose} className="rounded-md border border-line px-3 py-1.5 hover:bg-bench">
            رجوع لحسابي
          </button>
        }
      />
    );
  }
  return (
    <PatientShell here="portal">
      {q.isError ? <Notice>{why(q.error)}</Notice> : <p className="text-sm text-ink-3">جاري التحميل…</p>}
      <Button className="mt-3" onClick={onClose}>رجوع</Button>
    </PatientShell>
  );
}

function Invoices({ onOpen }: { onOpen: (id: string) => void }) {
  const q = useQuery({
    queryKey: ["portal-invoices"],
    queryFn: () => portalApi.get<{ items: InvoiceRow[]; outstanding: { currency: string; amount: string }[] }>("/v1/portal/invoices"),
  });
  if (q.isPending) return <p className="text-sm text-ink-3">جاري التحميل…</p>;
  if (q.isError) return <Notice>{why(q.error)}</Notice>;
  if (q.data.items.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-line bg-paper p-5 text-center text-sm text-ink-2">
        مفيش فواتير لسه. فواتير زياراتك وزيارات عيلتك للمعمل هتظهر هنا.
      </div>
    );
  }
  return (
    <div className="space-y-3">
      {q.data.outstanding.length > 0 && (
        <div className="rounded-lg border border-warn/40 bg-warn-wash px-4 py-3" data-testid="invoices-due">
          <p className="font-semibold text-warn">باقي عليك {q.data.outstanding.map((o) => price(o.amount, o.currency)).join(" + ")}</p>
          <p className="mt-0.5 text-sm text-ink-2">الباقي بيتدفع في فرع المعمل.</p>
        </div>
      )}
      <ul className="space-y-2">
        {q.data.items.map((i) => {
          const owed = (i.status === "ISSUED" || i.status === "PARTIALLY_PAID") && i.balanceDue !== "0.00";
          return (
            <li key={i.id}>
              <button type="button" onClick={() => onOpen(i.id)} className="w-full rounded-lg border border-line bg-paper p-4 text-start hover:border-cobalt" data-testid={`invoice-${i.invoiceNo}`}>
                <span className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate font-semibold">{i.patient.fullNameAr}</span>
                  <Tag tone={invoiceTone[i.status]}>{invoiceStatusLabel[i.status]}</Tag>
                </span>
                <span className="mt-0.5 block text-sm text-ink-2">
                  {longDate(i.date)} · {i.branch.nameAr}
                </span>
                <span className="mt-2 flex flex-wrap items-baseline gap-x-3 text-sm">
                  <span>
                    الإجمالي <b>{price(i.total, i.currency)}</b>
                  </span>
                  {owed && <span className="text-warn">باقي {price(i.balanceDue, i.currency)}</span>}
                  <span className="ms-auto font-medium text-cobalt-ink">افتح</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** One bill, laid out like the lab's printed receipt so it can be printed or saved as PDF from the browser. */
function OpenInvoice({ id, onClose, onResult }: { id: string; onClose: () => void; onResult: (orderId: string) => void }) {
  const q = useQuery({ queryKey: ["portal-invoice", id], queryFn: () => portalApi.get<InvoiceDetail>(`/v1/portal/invoices/${id}`), retry: false });
  if (!q.data) {
    return (
      <PatientShell here="portal">
        {q.isError ? <Notice>{why(q.error)}</Notice> : <p className="text-sm text-ink-3">جاري التحميل…</p>}
        <Button className="mt-3" onClick={onClose}>
          رجوع
        </Button>
      </PatientShell>
    );
  }
  const v = q.data;
  const cur = currencyLabel(v.currency);
  const amt = (x: string) => (
    <span className="whitespace-nowrap">
      <bdi dir="ltr">{x}</bdi> {cur}
    </span>
  );
  const open = v.status === "ISSUED" || v.status === "PARTIALLY_PAID";
  const netShown = v.refunds.length > 0 || v.status === "VOID" || v.status === "REFUNDED";
  return (
    <main className="mx-auto min-h-dvh max-w-md bg-paper p-5 text-sm text-ink print:max-w-none print:p-0" data-testid="invoice-view">
      <div className="mb-4 flex gap-2 print:hidden">
        <Button onClick={onClose}>رجوع لحسابي</Button>
        <Button className="ms-auto" onClick={() => window.print()}>
          اطبع
        </Button>
      </div>
      <header className="border-b border-ink pb-3 text-center">
        <h1 className="text-lg font-bold">{v.lab.nameAr}</h1>
        <p>{v.branch.nameAr}</p>
        <p className="text-xs">{v.branch.addressAr}</p>
        {v.branch.phone && (
          <p className="text-xs">
            <bdi dir="ltr">{v.branch.phone}</bdi>
          </p>
        )}
      </header>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 border-b border-dashed border-ink py-3">
        <dt>الفاتورة</dt>
        <dd>
          <bdi dir="ltr">{v.invoiceNo}</bdi>
        </dd>
        {v.order && (
          <>
            <dt>الطلب</dt>
            <dd>
              <bdi dir="ltr">{v.order.orderNo}</bdi>
            </dd>
          </>
        )}
        <dt>التاريخ</dt>
        <dd>{fmtDate(v.date, true)}</dd>
        <dt>المريض</dt>
        <dd>
          {v.patient.fullNameAr} (<bdi dir="ltr">{v.patient.patientNo}</bdi>)
        </dd>
        <dt>الحالة</dt>
        <dd>
          <Tag tone={invoiceTone[v.status]}>{invoiceStatusLabel[v.status]}</Tag>
        </dd>
      </dl>
      <table className="w-full border-b border-dashed border-ink">
        <tbody>
          {v.lines.map((l, i) => (
            <tr key={i} className="align-top">
              <td className="py-1">
                {l.description}
                {l.quantity !== "1" && (
                  <>
                    {" "}
                    × <bdi dir="ltr">{l.quantity}</bdi>
                  </>
                )}
                {l.discount !== "0.00" && <span className="block text-xs text-ink-3">بعد خصم {amt(l.discount)}</span>}
              </td>
              <td className="py-1 text-end">{amt(l.lineTotal)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <dl className="grid grid-cols-[1fr_auto] gap-y-0.5 py-3">
        <dt>المجموع</dt>
        <dd className="text-end">{amt(v.subtotal)}</dd>
        {v.discountTotal !== "0.00" && (
          <>
            <dt>الخصم</dt>
            <dd className="text-end">− {amt(v.discountTotal)}</dd>
          </>
        )}
        {v.taxTotal !== "0.00" && (
          <>
            <dt>الضريبة</dt>
            <dd className="text-end">{amt(v.taxTotal)}</dd>
          </>
        )}
        <dt className="font-bold">الإجمالي</dt>
        <dd className="text-end font-bold">{amt(v.total)}</dd>
        {v.payments.map((p) => (
          <div key={p.paymentNo} className="contents">
            <dt>
              دفعت {payMethodLabel[p.method]} <span className="text-xs text-ink-3">{fmtDate(p.paidAt)}</span>
            </dt>
            <dd className="text-end">{amt(p.amount)}</dd>
          </div>
        ))}
        {v.refunds.map((r, i) => (
          <div key={i} className="contents">
            <dt>
              اترجعلك <span className="text-xs text-ink-3">{fmtDate(r.processedAt)}</span>
            </dt>
            <dd className="text-end">− {amt(r.amount)}</dd>
          </div>
        ))}
        {netShown && (
          <>
            <dt className="font-bold">صافي اللي دفعته</dt>
            <dd className="text-end font-bold">{amt(v.amountPaid)}</dd>
          </>
        )}
        {open && (
          <>
            <dt className="font-bold">الباقي</dt>
            <dd className="text-end font-bold">{amt(v.balanceDue)}</dd>
          </>
        )}
      </dl>
      {open && v.balanceDue !== "0.00" && <p className="rounded-md bg-warn-wash px-3 py-2 text-warn print:hidden">الباقي بيتدفع في الفرع.</p>}
      {v.status === "VOID" && (
        <p className="rounded-md bg-bench px-3 py-2 text-ink-2 print:hidden">
          الفاتورة دي اتلغت{v.voidedAt ? ` يوم ${fmtDate(v.voidedAt)}` : ""}. لو ليك فلوس عند المعمل كلم الفرع.
        </p>
      )}
      {v.order?.resultReady && (
        <Button tone="primary" className="mt-3 w-full print:hidden" onClick={() => onResult(v.order!.id)}>
          شوف النتيجة
        </Button>
      )}
    </main>
  );
}

function Family({ people, waiting }: { people: { id: string; fullNameAr: string; relation: keyof typeof relationLabel; birthDate: string | null }[]; waiting: boolean }) {
  const [adding, setAdding] = useState(false);
  const hasSelf = people.some((p) => p.relation === "SELF");
  return (
    <div className="space-y-3">
      {people.length === 0 && !adding && (
        <p className="text-sm text-ink-2">
          {waiting ? "لو انت صاحب الملف اللي مستني التأكيد، الأفضل تستنى المعمل بدل ما تضيف نفسك من جديد. لو محتاج تحجز دلوقتي ضيف بياناتك." : "ضيف بياناتك الأول عشان تقدر تحجز."}
        </p>
      )}
      <ul className="space-y-2">
        {people.map((p) => (
          <li key={p.id} className="flex items-center gap-3 rounded-lg border border-line bg-paper p-4" data-testid={`family-${p.fullNameAr}`}>
            <span className="grid size-9 place-items-center rounded-full bg-cobalt-wash font-bold text-cobalt-ink" aria-hidden>
              {p.fullNameAr.trim()[0]}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block font-semibold">{p.fullNameAr}</span>
              <span className="block text-sm text-ink-3">{relationLabel[p.relation]}</span>
            </span>
          </li>
        ))}
      </ul>
      {adding ? (
        <div className="rounded-lg border border-line bg-paper p-4">
          <h2 className="mb-3 font-semibold">{hasSelf ? "ضيف حد من العيلة" : "بياناتك"}</h2>
          <PersonForm self={!hasSelf} onDone={() => setAdding(false)} onCancel={() => setAdding(false)} />
        </div>
      ) : (
        <Button onClick={() => setAdding(true)} data-testid="add-person">
          {hasSelf ? "+ ضيف حد من العيلة" : "+ ضيف بياناتك"}
        </Button>
      )}
      <p className="text-xs text-ink-3">
        الملفات المتسجلة في المعمل بإيميلك بتظهر هنا بعد ما المعمل يأكدها. لو حد من عيلتك متسجل بإيميل تاني، اطلب من المعمل يعدّله.
      </p>
    </div>
  );
}
