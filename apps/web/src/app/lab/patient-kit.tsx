"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { Button, Field, Input, Notice, Select } from "@/components/ui";
import { ApiError, publicApi } from "@/lib/api";
import { LabMark, NoLabHere, usePublicLab } from "./lab-name";
import { currencyLabel } from "./model";

/** Shared pieces of the patient side: online booking (/book) and the portal (/portal). */

export const portalApi = publicApi;
export const why = (e: unknown) =>
  e instanceof ApiError
    ? e.code === "FEATURE_NOT_IN_PLAN"
      ? "الحجز أونلاين وحساب المريض مش متاحين في المعمل ده. كلم المعمل."
      : e.message
    : "حصلت مشكلة. جرب تاني.";

export type Relation = "SELF" | "SPOUSE" | "CHILD" | "PARENT" | "SIBLING" | "GUARDIAN" | "OTHER";
export const relationLabel: Record<Relation, string> = {
  SELF: "أنا",
  SPOUSE: "الزوج / الزوجة",
  CHILD: "ابن / بنت",
  PARENT: "أب / أم",
  SIBLING: "أخ / أخت",
  GUARDIAN: "تحت رعايتي",
  OTHER: "قريب",
};

export interface Person {
  id: string;
  fullNameAr: string;
  sex: "MALE" | "FEMALE" | null;
  birthDate: string | null;
  phone: string | null;
  addressText: string | null;
  relation: Relation;
}
export interface Me {
  email: string;
  people: Person[];
  /** the lab holds records under this email that staff have not confirmed yet */
  waitingForLab: boolean;
}

export interface BookingInfo {
  lab: { nameAr: string; nameEn: string };
  currency: string;
  today: string;
  branches: { id: string; nameAr: string; addressAr: string; phone: string | null }[];
  zones: { id: string; nameAr: string; travelFee: string; districts: string[] }[];
  policy: { autoConfirm: boolean; changeNoticeHours: number; maxDaysAhead: number; noteAr: string | null };
}

export interface CatalogTest {
  id: string;
  nameAr: string;
  nameEn: string;
  descriptionAr: string | null;
  preparationAr: string | null;
  fastingHours: number;
  turnaroundHours: number;
  category: string | null;
  price: string;
}
export interface CatalogPackage {
  id: string;
  nameAr: string;
  nameEn: string;
  descriptionAr: string | null;
  price: string;
  tests: string[];
  fastingHours: number;
  preparationAr: string | null;
}
export interface Quote {
  lines: { kind: "TEST" | "PACKAGE"; testId: string | null; packageId: string | null; nameAr: string; price: string; tests: string[] }[];
  subtotal: string;
  travelFee: string;
  total: string;
}

export type BookingStatus = "REQUESTED" | "CONFIRMED" | "CHECKED_IN" | "COMPLETED" | "CANCELLED" | "NO_SHOW";
export interface Booking {
  id: string;
  appointmentNo: string;
  type: "BRANCH_VISIT" | "HOME_COLLECTION";
  source: string;
  status: BookingStatus;
  date: string;
  time: string;
  endTime: string;
  notes: string | null;
  cancelReason: string | null;
  items: { testId?: string; packageId?: string; nameAr: string; price?: string }[];
  quotedTotal: string | null;
  patient: { id: string; fullNameAr: string };
  branchId: string;
  branch: { nameAr: string; addressAr: string; phone: string | null };
  homeVisit: { visitNo: string; status: string; addressText: string; travelFee: string; zone: { id: string; nameAr: string } } | null;
  canChange: boolean;
}

export const bookingStatus: Record<BookingStatus, { label: string; cls: string }> = {
  REQUESTED: { label: "مستني تأكيد المعمل", cls: "bg-warn-wash text-warn" },
  CONFIRMED: { label: "متأكد", cls: "bg-ok-wash text-ok" },
  CHECKED_IN: { label: "وصلت / اتسحبت العينة", cls: "bg-cobalt-wash text-cobalt-ink" },
  COMPLETED: { label: "اتسجل الطلب", cls: "bg-cobalt-wash text-cobalt-ink" },
  CANCELLED: { label: "اتلغى", cls: "bg-bench text-ink-3" },
  NO_SHOW: { label: "متمش", cls: "bg-bench text-ink-3" },
};

/** Amounts come from the server as exact decimal strings; they are only displayed, never computed here. */
export const price = (amount: string, currency: string) => `${amount.replace(/\.00$/, "")} ${currencyLabel(currency)}`;

export const shiftDay = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
export const dayTitle = (date: string) =>
  new Date(`${date}T12:00:00Z`).toLocaleDateString("ar-EG-u-nu-latn", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
export const dayShort = (date: string) => {
  const d = new Date(`${date}T12:00:00Z`);
  return {
    weekday: d.toLocaleDateString("ar-EG-u-nu-latn", { weekday: "short", timeZone: "UTC" }),
    day: d.getUTCDate(),
    month: d.toLocaleDateString("ar-EG-u-nu-latn", { month: "short", timeZone: "UTC" }),
  };
};
/** "09:30" → "9:30 ص" */
export const clock = (t: string) => {
  const [h, m] = t.split(":").map(Number) as [number, number];
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "ص" : "م"}`;
};

export function useBookingInfo() {
  return useQuery({ queryKey: ["booking-info"], queryFn: () => portalApi.get<BookingInfo>("/v1/public/booking/info"), retry: false });
}

/** The signed-in patient, or `signedOut`. */
export function useMe() {
  const q = useQuery({ queryKey: ["portal-me"], queryFn: () => portalApi.get<Me>("/v1/portal/me"), retry: false, staleTime: 60_000 });
  const signedOut = q.error instanceof ApiError && q.error.status === 401;
  return { me: q.data ?? null, signedOut, pending: q.isPending && !signedOut, error: signedOut ? null : q.error };
}

/** Page frame for the patient side: the lab's name, a narrow column, and the way between booking and the portal. */
export function PatientShell({ children, here }: { children: ReactNode; here: "book" | "portal" }) {
  const { lab, missing } = usePublicLab();
  const { me } = useMe();
  if (missing) return <NoLabHere />;
  return (
    <div className="min-h-dvh bg-bench">
      <header className="border-b border-line bg-paper">
        <div className="mx-auto flex max-w-2xl items-center gap-3 px-4 py-3">
          <div className="[&>p]:mb-0 [&>p]:text-base">
            <LabMark lab={lab} />
          </div>
          <nav className="ms-auto flex items-center gap-1 text-sm">
            <Link href="/book" aria-current={here === "book" ? "page" : undefined} className="rounded-md px-3 py-1.5 aria-[current=page]:bg-cobalt-wash aria-[current=page]:font-semibold aria-[current=page]:text-cobalt-ink">
              احجز
            </Link>
            <Link href="/portal" aria-current={here === "portal" ? "page" : undefined} className="rounded-md px-3 py-1.5 aria-[current=page]:bg-cobalt-wash aria-[current=page]:font-semibold aria-[current=page]:text-cobalt-ink">
              {me ? "حسابي" : "دخول"}
            </Link>
          </nav>
        </div>
      </header>
      <main className="mx-auto max-w-2xl px-4 pb-32 pt-5">{children}</main>
    </div>
  );
}

/** Email, then the 6-digit code from the inbox. There is no password. */
export function EmailSignIn({ intro, onDone }: { intro?: ReactNode; onDone?: (me: Me) => void }) {
  const qc = useQueryClient();
  const [email, setEmail] = useState("");
  const [challenge, setChallenge] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const send = useMutation({
    mutationFn: () => portalApi.post<{ verificationId: string }>("/v1/portal/auth/code", { email: email.trim() }),
    onSuccess: (r) => {
      setChallenge(r.verificationId);
      setCode("");
    },
  });
  const verify = useMutation({
    mutationFn: () => portalApi.post<Me>("/v1/portal/auth/verify", { email: email.trim(), verificationId: challenge, code }),
    onSuccess: (me) => {
      qc.setQueryData(["portal-me"], me);
      void qc.invalidateQueries({ queryKey: ["portal-bookings"] });
      onDone?.(me);
    },
  });

  if (!challenge) {
    return (
      <form
        noValidate
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          send.mutate();
        }}
      >
        {intro}
        {send.isError && <Notice>{why(send.error)}</Notice>}
        <Field label="الإيميل" hint="هنبعتلك عليه كود دخول من 6 أرقام. مفيش باسورد.">
          <Input ltr type="email" autoComplete="email" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} data-testid="portal-email" />
        </Field>
        <Button tone="primary" type="submit" className="w-full" busy={send.isPending} disabled={!/^\S+@\S+\.\S+$/.test(email.trim())}>
          ابعتلي الكود
        </Button>
      </form>
    );
  }
  return (
    <form
      noValidate
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        verify.mutate();
      }}
    >
      <p className="text-sm text-ink-2">
        بعتنا الكود على <bdi dir="ltr">{email.trim()}</bdi>. صالح 10 دقايق. لو مش لاقيه بص في الرسايل المزعجة (Spam).
      </p>
      {verify.isError && <Notice>{why(verify.error)}</Notice>}
      {send.isError && <Notice>{why(send.error)}</Notice>}
      <Field label="الكود">
        <Input ltr inputMode="numeric" autoComplete="one-time-code" maxLength={6} autoFocus value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} data-testid="portal-code" />
      </Field>
      <Button tone="primary" type="submit" className="w-full" busy={verify.isPending} disabled={code.length !== 6}>
        ادخل
      </Button>
      <div className="flex justify-between text-sm">
        <button type="button" className="text-cobalt-ink hover:underline" onClick={() => setChallenge(null)}>
          غيّر الإيميل
        </button>
        <button type="button" className="text-cobalt-ink hover:underline disabled:opacity-50" disabled={send.isPending} onClick={() => send.mutate()}>
          ابعت كود جديد
        </button>
      </div>
    </form>
  );
}

/** Adds someone the account books for. `self`: the first person is the account holder. */
export function PersonForm({ self, onDone, onCancel }: { self: boolean; onDone: (me: Me, added: Person) => void; onCancel?: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ fullNameAr: "", relation: (self ? "SELF" : "CHILD") as Relation, sex: "", birthDate: "", phone: "" });
  const add = useMutation({
    mutationFn: () =>
      portalApi.post<Me>("/v1/portal/people", { fullNameAr: f.fullNameAr, relation: f.relation, sex: f.sex, birthDate: f.birthDate, ...(f.phone.trim() ? { phone: f.phone.trim() } : {}) }),
    onSuccess: (me) => {
      const before = (qc.getQueryData<Me>(["portal-me"])?.people ?? []).map((p) => p.id);
      qc.setQueryData(["portal-me"], me);
      const added = me.people.find((p) => !before.includes(p.id)) ?? me.people.at(-1)!;
      onDone(me, added);
    },
  });
  const ready = f.fullNameAr.trim().length >= 3 && f.sex && f.birthDate;
  return (
    <form
      noValidate
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        add.mutate();
      }}
    >
      {add.isError && <Notice>{why(add.error)}</Notice>}
      <Field label="الاسم بالكامل" hint="زي ما هو في البطاقة أو شهادة الميلاد، عشان يتكتب صح في التقرير.">
        <Input value={f.fullNameAr} onChange={(e) => setF({ ...f, fullNameAr: e.target.value })} autoComplete={self ? "name" : "off"} data-testid="person-name" />
      </Field>
      {!self && (
        <Field label="صلة القرابة">
          <Select value={f.relation} onChange={(e) => setF({ ...f, relation: e.target.value as Relation })}>
            {(["CHILD", "SPOUSE", "PARENT", "SIBLING", "OTHER"] as const).map((r) => (
              <option key={r} value={r}>
                {relationLabel[r]}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <div className="grid grid-cols-2 gap-3">
        <Field label="النوع">
          <Select value={f.sex} onChange={(e) => setF({ ...f, sex: e.target.value })} data-testid="person-sex">
            <option value="">اختار</option>
            <option value="MALE">ذكر</option>
            <option value="FEMALE">أنثى</option>
          </Select>
        </Field>
        <Field label="تاريخ الميلاد">
          <Input type="date" value={f.birthDate} onChange={(e) => setF({ ...f, birthDate: e.target.value })} data-testid="person-birth" />
        </Field>
      </div>
      <Field label="الموبايل (اختياري)">
        <Input ltr inputMode="tel" autoComplete={self ? "tel" : "off"} value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} />
      </Field>
      <div className="flex gap-2">
        <Button tone="primary" type="submit" className="flex-1" busy={add.isPending} disabled={!ready}>
          {self ? "احفظ بياناتي" : "ضيفه"}
        </Button>
        {onCancel && (
          <Button type="button" onClick={onCancel}>
            رجوع
          </Button>
        )}
      </div>
    </form>
  );
}

export function StatusPill({ status }: { status: BookingStatus }) {
  const s = bookingStatus[status];
  return <span className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-medium ${s.cls}`}>{s.label}</span>;
}

export type PlaceRef = { branchId: string } | { zoneId: string };

/** A strip of the next days, then the day's times. Full or too-soon times cannot be picked. */
export function SlotChooser({ place, today, maxDays, date, time, onDate, onTime }: { place: PlaceRef; today: string; maxDays: number; date: string; time: string; onDate: (d: string) => void; onTime: (t: string) => void }) {
  const days = Array.from({ length: Math.min(maxDays, 14) + 1 }, (_, i) => shiftDay(today, i));
  const qs = new URLSearchParams({ ...place, date }).toString();
  const day = useQuery({
    queryKey: ["public-availability", qs],
    queryFn: () => portalApi.get<{ open: boolean; reason: string | null; slots: { time: string; endTime: string; available: boolean }[] }>(`/v1/public/booking/availability?${qs}`),
    enabled: !!date,
    staleTime: 0,
    refetchOnMount: "always",
    refetchInterval: 30_000,
  });
  return (
    <div className="space-y-4">
      <div className="-mx-4 overflow-x-auto px-4 pb-1">
        <div className="flex w-max gap-2" role="radiogroup" aria-label="اليوم">
          {days.map((d) => {
            const s = dayShort(d);
            const on = d === date;
            return (
              <button
                key={d}
                type="button"
                role="radio"
                aria-checked={on}
                data-testid={`day-${d}`}
                onClick={() => {
                  onDate(d);
                  onTime("");
                }}
                className={`flex w-16 flex-col items-center rounded-lg border py-2 text-sm ${on ? "border-cobalt bg-cobalt text-white" : "border-line bg-paper hover:bg-bench"}`}
              >
                <span className={on ? "text-white/80" : "text-ink-3"}>{d === today ? "النهارده" : s.weekday}</span>
                <span className="text-lg font-bold leading-tight">{s.day}</span>
                <span className={`text-xs ${on ? "text-white/80" : "text-ink-3"}`}>{s.month}</span>
              </button>
            );
          })}
        </div>
      </div>
      {!date ? (
        <p className="text-sm text-ink-3">اختار اليوم الأول.</p>
      ) : day.isPending ? (
        <p className="text-sm text-ink-3">بنجيب المواعيد…</p>
      ) : day.isError ? (
        <Notice>{why(day.error)}</Notice>
      ) : !day.data.open ? (
        <Notice tone="warn">{day.data.reason ?? "مفيش مواعيد في اليوم ده."} اختار يوم تاني.</Notice>
      ) : day.data.slots.every((s) => !s.available) ? (
        <Notice tone="warn">مواعيد اليوم ده خلصت. اختار يوم تاني.</Notice>
      ) : (
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-4" role="radiogroup" aria-label="الميعاد">
          {day.data.slots.map((s) => {
            const on = time === s.time;
            return (
              <button
                key={s.time}
                type="button"
                role="radio"
                aria-checked={on}
                disabled={!s.available}
                data-testid={`slot-${s.time}`}
                onClick={() => onTime(s.time)}
                className={`rounded-md border px-2 py-2.5 text-center text-sm ${
                  on ? "border-cobalt bg-cobalt font-semibold text-white" : s.available ? "border-line bg-paper hover:border-cobalt" : "border-line-2 bg-bench text-ink-3 line-through"
                }`}
              >
                {clock(s.time)}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
