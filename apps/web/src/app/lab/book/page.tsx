"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useMemo, useState } from "react";
import { Button, Field, Input, Notice, Textarea } from "@/components/ui";
import { ApiError } from "@/lib/api";
import {
  type Booking,
  type CatalogPackage,
  type CatalogTest,
  clock,
  dayTitle,
  EmailSignIn,
  PatientShell,
  type PlaceRef,
  PersonForm,
  portalApi,
  price,
  type Quote,
  relationLabel,
  SlotChooser,
  StatusPill,
  useBookingInfo,
  useMe,
  why,
} from "../patient-kit";

type Where = { kind: "branch" | "zone"; id: string };
type Pick = { kind: "test" | "package"; id: string };
const STEPS = ["المكان", "التحاليل", "الميعاد", "لمين", "التأكيد"] as const;

/**
 * Online booking, one step at a time on a phone: where (a branch or a home visit), what (tests and
 * packages the lab offers online, with price and preparation), when (free times only), for whom
 * (sign in by email code, then self or family), then the server's quote and the booking itself.
 */
export default function BookPage() {
  const info = useBookingInfo();
  const { me, signedOut } = useMe();
  const qc = useQueryClient();
  const [step, setStep] = useState(0);
  const [where, setWhere] = useState<Where | null>(null);
  const [picks, setPicks] = useState<Pick[]>([]);
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [patientId, setPatientId] = useState("");
  const [adding, setAdding] = useState(false);
  const [address, setAddress] = useState({ text: "", notes: "", phone: "" });
  const [notes, setNotes] = useState("");
  const [idemKey, setIdemKey] = useState(() => crypto.randomUUID().replace(/-/g, ""));
  const [done, setDone] = useState<Booking | null>(null);

  const place: PlaceRef | null = where ? (where.kind === "branch" ? { branchId: where.id } : { zoneId: where.id }) : null;
  const items = picks.map((p) => (p.kind === "test" ? { testId: p.id } : { packageId: p.id }));
  const catalog = useQuery({
    queryKey: ["public-catalog", place],
    queryFn: () => portalApi.get<{ travelFee: string; tests: CatalogTest[]; packages: CatalogPackage[] }>(`/v1/public/booking/catalog?${new URLSearchParams(place!).toString()}`),
    enabled: !!place,
  });
  const quote = useQuery({
    queryKey: ["public-quote", place, items],
    queryFn: () => portalApi.post<Quote>("/v1/public/booking/quote", { ...place, items }),
    enabled: !!place && items.length > 0,
    retry: false,
    placeholderData: (prev) => prev,
  });
  const book = useMutation({
    mutationFn: () =>
      portalApi.post<Booking>(
        "/v1/portal/bookings",
        {
          patientId,
          type: where!.kind === "branch" ? "BRANCH_VISIT" : "HOME_COLLECTION",
          ...place,
          date,
          time,
          items,
          ...(notes.trim() ? { notes: notes.trim() } : {}),
          ...(where!.kind === "zone" ? { address: { text: address.text.trim(), notes: address.notes.trim() || null, phone: address.phone.trim() } } : {}),
        },
        idemKey,
      ),
    onSuccess: (b) => {
      setDone(b);
      void qc.invalidateQueries({ queryKey: ["portal-bookings"] });
    },
    onError: (e) => {
      // the time was taken meanwhile: pick another; any other refusal gets a fresh key once fixed
      if (e instanceof ApiError && e.code === "SLOT_FULL") {
        setTime("");
        setStep(2);
        void qc.invalidateQueries({ queryKey: ["public-availability"] });
      }
      setIdemKey(crypto.randomUUID().replace(/-/g, ""));
    },
  });

  const fasting = useMemo(() => {
    if (!catalog.data) return { hours: 0, prep: [] as string[] };
    const chosen = [
      ...catalog.data.tests.filter((t) => picks.some((p) => p.kind === "test" && p.id === t.id)),
      ...catalog.data.packages.filter((t) => picks.some((p) => p.kind === "package" && p.id === t.id)),
    ];
    return { hours: Math.max(0, ...chosen.map((c) => c.fastingHours)), prep: [...new Set(chosen.flatMap((c) => (c.preparationAr ? c.preparationAr.split("\n") : [])))] };
  }, [catalog.data, picks]);

  if (info.isPending) return <PatientShell here="book"><p className="text-sm text-ink-3">جاري التحميل…</p></PatientShell>;
  if (info.isError || !info.data) {
    const off = info.error instanceof ApiError && info.error.code === "FEATURE_NOT_IN_PLAN";
    return (
      <PatientShell here="book">
        <Notice tone="warn">{off ? "الحجز أونلاين مش متاح في المعمل ده. كلم المعمل للحجز." : why(info.error)}</Notice>
      </PatientShell>
    );
  }
  const { branches, zones, policy, currency, today } = info.data;
  const person = me?.people.find((p) => p.id === patientId) ?? null;
  const placeName = where ? (where.kind === "branch" ? branches.find((b) => b.id === where.id)?.nameAr : `زيارة منزلية: ${zones.find((z) => z.id === where.id)?.nameAr}`) : null;

  if (done) {
    return (
      <PatientShell here="book">
        <section className="rounded-lg border border-line bg-paper p-5" data-testid="booking-done">
          <p className="text-sm text-ink-3">رقم الحجز</p>
          <p className="font-mono text-xl font-bold" dir="ltr">{done.appointmentNo}</p>
          <div className="mt-2"><StatusPill status={done.status} /></div>
          <p className="mt-4 text-lg font-bold">
            {dayTitle(done.date)}، {clock(done.time)}
          </p>
          <p className="text-ink-2">{done.homeVisit ? `زيارة منزلية: ${done.homeVisit.addressText}` : `${done.branch.nameAr}، ${done.branch.addressAr}`}</p>
          <p className="mt-1 text-sm text-ink-2">لـ {done.patient.fullNameAr}</p>
          {done.status === "REQUESTED" && (
            <div className="mt-4">
              <Notice tone="warn">المعمل هيراجع الحجز ويأكده. هتلاقي حالته في حسابك.</Notice>
            </div>
          )}
          {(fasting.hours > 0 || fasting.prep.length > 0) && (
            <div className="mt-4 rounded-md bg-warn-wash p-3 text-sm text-warn">
              {fasting.hours > 0 && <p className="font-semibold">لازم تكون صايم {fasting.hours} ساعات قبل الميعاد.</p>}
              {fasting.prep.map((p) => <p key={p}>{p}</p>)}
            </div>
          )}
          {done.quotedTotal && <p className="mt-4 text-sm">المطلوب تقريبًا: <b>{price(done.quotedTotal, currency)}</b>، بيتدفع في المعمل{done.homeVisit ? " أو للمندوب" : ""}. السعر النهائي بيتأكد وقت تسجيل الطلب.</p>}
          <Link href="/portal" className="mt-5 inline-flex w-full items-center justify-center rounded-md bg-cobalt px-3.5 py-2 text-sm font-medium text-white hover:bg-cobalt-ink">
            حجوزاتي
          </Link>
        </section>
      </PatientShell>
    );
  }

  const canNext = [
    !!where,
    picks.length > 0 && quote.isSuccess,
    !!date && !!time,
    !!person && (where?.kind !== "zone" || (address.text.trim().length >= 5 && address.phone.trim().length >= 10)),
    true,
  ][step];
  const goNext = () => setStep(step + 1);
  /** choosing who the visit is for fills the address from what the lab already has, if the patient has not typed one */
  const choose = (p: { id: string; addressText: string | null; phone: string | null }) => {
    setPatientId(p.id);
    setAddress((a) => (a.text || a.phone ? a : { text: p.addressText ?? "", notes: "", phone: p.phone ?? "" }));
  };

  return (
    <PatientShell here="book">
      <ol className="mb-5 flex gap-1" aria-label="خطوات الحجز">
        {STEPS.map((s, i) => (
          <li key={s} className="flex-1">
            <button
              type="button"
              disabled={i > step}
              onClick={() => setStep(i)}
              aria-current={i === step ? "step" : undefined}
              className="w-full text-start disabled:cursor-default"
            >
              <span className={`block h-1 rounded-full ${i <= step ? "bg-cobalt" : "bg-line"}`} />
              <span className={`mt-1.5 block text-xs ${i === step ? "font-semibold text-ink" : "text-ink-3"}`}>{s}</span>
            </button>
          </li>
        ))}
      </ol>

      {step === 0 && (
        <section className="space-y-3">
          <h1 className="text-xl font-bold">تحب تسحب العينة فين؟</h1>
          {branches.length === 0 && zones.length === 0 && <Notice tone="warn">مفيش مواعيد متاحة للحجز أونلاين دلوقتي. كلم المعمل.</Notice>}
          {branches.map((b) => (
            <Choice key={b.id} on={where?.id === b.id} onClick={() => { setWhere({ kind: "branch", id: b.id }); setPicks([]); setDate(""); setTime(""); }} testid={`place-${b.nameAr}`}>
              <span className="font-semibold">{b.nameAr}</span>
              <span className="block text-sm text-ink-2">{b.addressAr}</span>
            </Choice>
          ))}
          {zones.length > 0 && (
            <>
              <h2 className="pt-3 font-semibold">أو المندوب ييجي البيت</h2>
              {zones.map((z) => (
                <Choice key={z.id} on={where?.id === z.id} onClick={() => { setWhere({ kind: "zone", id: z.id }); setPicks([]); setDate(""); setTime(""); }} testid={`place-${z.nameAr}`}>
                  <span className="flex items-baseline gap-2">
                    <span className="font-semibold">{z.nameAr}</span>
                    <span className="ms-auto text-sm text-ink-2">مصاريف الزيارة {price(z.travelFee, currency)}</span>
                  </span>
                  {z.districts.length > 0 && <span className="block text-sm text-ink-3">{z.districts.join("، ")}</span>}
                </Choice>
              ))}
            </>
          )}
        </section>
      )}

      {step === 1 && <Catalog data={catalog.data} pending={catalog.isPending} error={catalog.error} picks={picks} setPicks={setPicks} currency={currency} />}

      {step === 2 && place && (
        <section className="space-y-3">
          <h1 className="text-xl font-bold">اختار الميعاد</h1>
          <p className="text-sm text-ink-2">{placeName}</p>
          <SlotChooser place={place} today={today} maxDays={policy.maxDaysAhead} date={date} time={time} onDate={setDate} onTime={setTime} />
          {fasting.hours > 0 && <Notice tone="warn">التحاليل دي محتاجة صيام {fasting.hours} ساعات. اختار ميعاد يناسبك.</Notice>}
        </section>
      )}

      {step === 3 && (
        <section className="space-y-4">
          <h1 className="text-xl font-bold">الحجز لمين؟</h1>
          {signedOut ? (
            <div className="rounded-lg border border-line bg-paper p-4">
              <EmailSignIn intro={<p className="text-sm text-ink-2">ادخل بإيميلك عشان نحفظ الحجز في حسابك وتقدر تغيّره أو تلغيه، وتشوف نتايجك بعدين.</p>} />
            </div>
          ) : !me ? (
            <p className="text-sm text-ink-3">جاري التحميل…</p>
          ) : me.people.length === 0 || adding ? (
            <div className="rounded-lg border border-line bg-paper p-4">
              <h2 className="mb-3 font-semibold">{me.people.length === 0 ? "بياناتك" : "ضيف حد من العيلة"}</h2>
              {me.people.length === 0 && me.waitingForLab && (
                <p className="mb-3 rounded-md bg-cobalt-wash px-3 py-2 text-sm text-ink-2" data-testid="waiting-for-lab">
                  فيه ملف في المعمل بإيميلك مستني تأكيد المعمل عشان يظهر في حسابك. تقدر تستنى التأكيد، أو تكمل الحجز ببياناتك دلوقتي.
                </p>
              )}
              <PersonForm
                self={!me.people.some((p) => p.relation === "SELF")}
                onDone={(_, added) => {
                  choose(added);
                  setAdding(false);
                }}
                onCancel={me.people.length ? () => setAdding(false) : undefined}
              />
            </div>
          ) : (
            <>
              <div className="space-y-2" role="radiogroup" aria-label="الشخص">
                {me.people.map((p) => (
                  <Choice key={p.id} on={patientId === p.id} onClick={() => choose(p)} testid={`person-${p.fullNameAr}`} radio>
                    <span className="font-semibold">{p.fullNameAr}</span>
                    <span className="ms-2 text-sm text-ink-3">{relationLabel[p.relation]}</span>
                  </Choice>
                ))}
              </div>
              <Button onClick={() => setAdding(true)}>+ حد تاني من العيلة</Button>
              {where?.kind === "zone" && person && (
                <div className="space-y-3 rounded-lg border border-line bg-paper p-4">
                  <h2 className="font-semibold">عنوان الزيارة</h2>
                  <Field label="العنوان بالتفصيل" hint="الشارع، رقم العمارة، الدور، الشقة.">
                    <Textarea value={address.text} onChange={(e) => setAddress({ ...address, text: e.target.value })} data-testid="address-text" />
                  </Field>
                  <Field label="علامة مميزة (اختياري)">
                    <Input value={address.notes} onChange={(e) => setAddress({ ...address, notes: e.target.value })} />
                  </Field>
                  <Field label="موبايل المندوب يكلمك عليه">
                    <Input ltr inputMode="tel" value={address.phone} onChange={(e) => setAddress({ ...address, phone: e.target.value })} data-testid="address-phone" />
                  </Field>
                </div>
              )}
            </>
          )}
        </section>
      )}

      {step === 4 && quote.data && person && (
        <section className="space-y-4">
          <h1 className="text-xl font-bold">راجع الحجز</h1>
          <div className="rounded-lg border border-line bg-paper">
            <dl className="divide-y divide-line-2 text-sm">
              <Row label="لمين">{person.fullNameAr}</Row>
              <Row label="فين">{where?.kind === "zone" ? `${placeName} — ${address.text}` : placeName}</Row>
              <Row label="إمتى">{dayTitle(date)}، {clock(time)}</Row>
            </dl>
            <ul className="border-t border-line px-4 py-3 text-sm">
              {quote.data.lines.map((l) => (
                <li key={l.testId ?? l.packageId} className="flex justify-between gap-3 py-1">
                  <span>
                    {l.nameAr}
                    {l.tests.length > 0 && <span className="block text-xs text-ink-3">{l.tests.join("، ")}</span>}
                  </span>
                  <span className="whitespace-nowrap">{price(l.price, currency)}</span>
                </li>
              ))}
              {quote.data.travelFee !== "0.00" && (
                <li className="flex justify-between py-1 text-ink-2">
                  <span>مصاريف الزيارة المنزلية</span>
                  <span>{price(quote.data.travelFee, currency)}</span>
                </li>
              )}
              <li className="mt-1 flex justify-between border-t border-line-2 pt-2 text-base font-bold">
                <span>الإجمالي</span>
                <span data-testid="quote-total">{price(quote.data.total, currency)}</span>
              </li>
            </ul>
          </div>
          <p className="text-sm text-ink-2">
            الدفع في المعمل{where?.kind === "zone" ? " أو للمندوب" : ""} وقت سحب العينة. السعر النهائي بيتأكد وقت تسجيل الطلب.
            {policy.changeNoticeHours > 0 && ` تقدر تغيّر الميعاد أو تلغيه من حسابك لحد ${policy.changeNoticeHours} ساعة قبله.`}
          </p>
          {policy.noteAr && <Notice tone="warn">{policy.noteAr}</Notice>}
          <Field label="ملاحظة للمعمل (اختياري)">
            <Textarea value={notes} maxLength={500} onChange={(e) => setNotes(e.target.value)} />
          </Field>
          {book.isError && <Notice>{why(book.error)}</Notice>}
        </section>
      )}

      <div className="fixed inset-x-0 bottom-0 border-t border-line bg-paper/95 backdrop-blur">
        <div className="mx-auto flex max-w-2xl items-center gap-3 px-4 py-3">
          <div className="min-w-0 text-sm">
            {picks.length > 0 ? (
              <>
                <span className="block text-ink-3">{picks.length === 1 ? "تحليل واحد" : `${picks.length} اختيارات`}</span>
                <span className="font-bold" data-testid="cart-total">{quote.data ? price(quote.data.total, currency) : "…"}</span>
              </>
            ) : (
              <span className="text-ink-3">{step === 0 ? "اختار المكان" : "اختار تحليل"}</span>
            )}
          </div>
          <div className="ms-auto flex gap-2">
            {step > 0 && <Button onClick={() => setStep(step - 1)}>رجوع</Button>}
            {step < 4 ? (
              <Button tone="primary" disabled={!canNext} onClick={goNext} data-testid="next">
                التالي
              </Button>
            ) : (
              <Button tone="primary" busy={book.isPending} onClick={() => book.mutate()} data-testid="confirm-booking">
                احجز
              </Button>
            )}
          </div>
        </div>
        {step === 1 && quote.isError && <p className="mx-auto max-w-2xl px-4 pb-2 text-sm text-crit">{why(quote.error)}</p>}
      </div>
    </PatientShell>
  );
}

function Choice({ on, onClick, children, testid, radio }: { on: boolean; onClick: () => void; children: React.ReactNode; testid?: string; radio?: boolean }) {
  return (
    <button
      type="button"
      role={radio ? "radio" : undefined}
      aria-checked={radio ? on : undefined}
      aria-pressed={radio ? undefined : on}
      onClick={onClick}
      data-testid={testid}
      className={`block w-full rounded-lg border bg-paper p-4 text-start ${on ? "border-cobalt ring-2 ring-cobalt/30" : "border-line hover:border-ink-3"}`}
    >
      {children}
    </button>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-3 px-4 py-2.5">
      <dt className="w-14 shrink-0 text-ink-3">{label}</dt>
      <dd className="min-w-0 font-medium">{children}</dd>
    </div>
  );
}

function Catalog({
  data,
  pending,
  error,
  picks,
  setPicks,
  currency,
}: {
  data: { tests: CatalogTest[]; packages: CatalogPackage[] } | undefined;
  pending: boolean;
  error: unknown;
  picks: Pick[];
  setPicks: (p: Pick[]) => void;
  currency: string;
}) {
  const [q, setQ] = useState("");
  if (pending) return <p className="text-sm text-ink-3">بنجيب التحاليل…</p>;
  if (error || !data) return <Notice>{why(error)}</Notice>;
  const norm = (s: string) => s.toLowerCase().replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي");
  const match = (x: { nameAr: string; nameEn: string }) => !q.trim() || norm(`${x.nameAr} ${x.nameEn}`).includes(norm(q.trim()));
  const has = (kind: Pick["kind"], id: string) => picks.some((p) => p.kind === kind && p.id === id);
  const toggle = (kind: Pick["kind"], id: string) => setPicks(has(kind, id) ? picks.filter((p) => !(p.kind === kind && p.id === id)) : [...picks, { kind, id }]);
  const packages = data.packages.filter(match);
  const tests = data.tests.filter(match);
  return (
    <section className="space-y-3">
      <h1 className="text-xl font-bold">اختار التحاليل</h1>
      <Input type="search" placeholder="دوّر باسم التحليل، بالعربي أو الإنجليزي" value={q} onChange={(e) => setQ(e.target.value)} aria-label="دوّر على تحليل" />
      {packages.length > 0 && <h2 className="pt-2 text-sm font-semibold text-ink-2">باقات</h2>}
      {packages.map((p) => (
        <Item key={p.id} on={has("package", p.id)} onToggle={() => toggle("package", p.id)} name={p.nameAr} sub={p.tests.join("، ")} price={price(p.price, currency)} fasting={p.fastingHours} prep={p.preparationAr} testid={`pick-${p.nameEn}`} />
      ))}
      {tests.length > 0 && <h2 className="pt-2 text-sm font-semibold text-ink-2">تحاليل</h2>}
      {tests.map((t) => (
        <Item key={t.id} on={has("test", t.id)} onToggle={() => toggle("test", t.id)} name={t.nameAr} sub={t.nameEn} price={price(t.price, currency)} fasting={t.fastingHours} prep={t.preparationAr} testid={`pick-${t.nameEn}`} />
      ))}
      {packages.length + tests.length === 0 && <p className="text-sm text-ink-3">مفيش تحليل بالاسم ده. جرب اسم تاني أو كلم المعمل.</p>}
    </section>
  );
}

function Item({ on, onToggle, name, sub, price: p, fasting, prep, testid }: { on: boolean; onToggle: () => void; name: string; sub: string; price: string; fasting: number; prep: string | null; testid: string }) {
  return (
    <div className={`rounded-lg border bg-paper p-3 ${on ? "border-cobalt" : "border-line"}`}>
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="font-semibold">{name}</p>
          <p className="truncate text-xs text-ink-3" dir="auto">{sub}</p>
          {(fasting > 0 || prep) && (
            <p className="mt-1 text-xs text-warn">
              {fasting > 0 ? `صيام ${fasting} ساعات` : ""}
              {fasting > 0 && prep ? " · " : ""}
              {prep}
            </p>
          )}
        </div>
        <div className="flex flex-col items-end gap-1.5">
          <span className="whitespace-nowrap text-sm font-bold">{p}</span>
          <Button tone={on ? "quiet" : "primary"} className="px-3 py-1" onClick={onToggle} aria-pressed={on} data-testid={testid}>
            {on ? "شيله" : "ضيف"}
          </Button>
        </div>
      </div>
    </div>
  );
}
