"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { Dialog } from "@/components/dialog";
import { Button, Field, Input, Notice } from "@/components/ui";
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

type Tab = "bookings" | "results" | "family";
interface ResultItem {
  id: string;
  orderNo: string;
  createdAt: string;
  complete: boolean;
  patient: { id: string; fullNameAr: string };
  branch: { nameAr: string };
}

/** The patient's own space on the lab's site: bookings (move or cancel within the lab's notice), released results, family. */
export default function PortalPage() {
  const { me, signedOut, pending, error } = useMe();
  const [tab, setTab] = useState<Tab>("bookings");
  const [report, setReport] = useState<string | null>(null);
  // a full reload after signing out leaves no bookings or results in this tab's memory (shared phones)
  const logout = useMutation({
    mutationFn: () => portalApi.post("/v1/portal/auth/logout"),
    onSettled: () => window.location.replace("/portal"),
  });

  if (report) return <OpenReport orderId={report} onClose={() => setReport(null)} />;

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
          <div className="mb-4 flex gap-1 rounded-lg bg-paper p-1 ring-1 ring-line" role="tablist">
            {(
              [
                ["bookings", "حجوزاتي"],
                ["results", "النتايج"],
                ["family", "العيلة"],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                role="tab"
                aria-selected={tab === k}
                onClick={() => setTab(k)}
                className="flex-1 rounded-md px-3 py-2 text-sm aria-selected:bg-cobalt aria-selected:font-semibold aria-selected:text-white"
              >
                {label}
              </button>
            ))}
          </div>
          {tab === "bookings" && <Bookings />}
          {tab === "results" && <Results onOpen={setReport} />}
          {tab === "family" && <Family people={me.people} />}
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
        <p className="mt-2 text-xs text-ink-3">النتايج بتظهر للأشخاص اللي متسجلين في المعمل بنفس إيميلك، أو اللي ضفتهم من الحساب ده.</p>
      </div>
    );
  }
  return (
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
  );
}

function OpenReport({ orderId, onClose }: { orderId: string; onClose: () => void }) {
  const q = useQuery({ queryKey: ["portal-report", orderId], queryFn: () => portalApi.get<ReportData>(`/v1/portal/results/${orderId}`), retry: false });
  if (q.data) {
    return (
      <ReportView
        data={q.data}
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

function Family({ people }: { people: { id: string; fullNameAr: string; relation: keyof typeof relationLabel; birthDate: string | null }[] }) {
  const [adding, setAdding] = useState(false);
  const hasSelf = people.some((p) => p.relation === "SELF");
  return (
    <div className="space-y-3">
      {people.length === 0 && !adding && <p className="text-sm text-ink-2">ضيف بياناتك الأول عشان تقدر تحجز.</p>}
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
      <p className="text-xs text-ink-3">لو حد من عيلتك متسجل في المعمل بإيميل تاني، هيظهر في حسابه هو بس. اطلب من المعمل يعدّل الإيميل لو محتاج.</p>
    </div>
  );
}
