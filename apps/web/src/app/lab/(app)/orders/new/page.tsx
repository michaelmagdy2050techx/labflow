"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { PatientPicker } from "../patient-picker";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Money } from "@/components/lab";
import { Button, Field, Input, Notice, Panel, Select, Textarea } from "@/components/ui";
import { ApiError } from "@/lib/api";
import { errorText, labApi, useLab, useLabMutation } from "../../../context";
import { AMOUNT } from "../../catalog/hooks";
import { DoctorPicker, type Picked as PickedDoctor } from "../../doctors/shared";
import { type Appointment, can, currencyLabel, newKey, type OrderDetail, type Priority, priorityLabel } from "../../../model";
import { type PriceList, type Quote, useBillingSettings } from "../hooks";

type Item = { kind: "TEST" | "PACKAGE"; id: string; nameAr: string; code: string; price: string };

export default function NewOrderPage() {
  return (
    <Suspense fallback={<p className="text-sm text-ink-3">جاري التحميل…</p>}>
      <NewOrder />
    </Suspense>
  );
}

function NewOrder() {
  const c = useLab();
  const router = useRouter();
  const cur = currencyLabel(c.lab.currency);
  const branches = c.branches.filter((b) => b.isActive && can(c.access, "orders.create", b.id));
  const params = useSearchParams();
  const [patientId, setPatientId] = useState(params.get("patientId") ?? "");
  const [branchId, setBranchId] = useState(branches[0]?.id ?? "");
  // registering the order from a booking: same patient and branch, and a home visit adds its travel fee
  const [appointmentId, setAppointmentId] = useState(params.get("appointment") ?? "");
  const booking = useQuery({ queryKey: ["appointments", appointmentId], queryFn: () => labApi.get<Appointment>(`/v1/appointments/${appointmentId}`), enabled: !!appointmentId });
  useEffect(() => {
    if (!booking.data) return;
    setPatientId(booking.data.patient.id);
    setBranchId(booking.data.branchId);
    // an online booking brings what the patient asked for; reception can still change it
    const asked = booking.data.requestedItems ?? [];
    if (asked.length) {
      setItems((cur) =>
        cur.length
          ? cur
          : asked.map((x) => ({ kind: x.testId ? ("TEST" as const) : ("PACKAGE" as const), id: (x.testId ?? x.packageId)!, nameAr: x.nameAr, code: "", price: x.price ?? "0.00" })),
      );
    }
  }, [booking.data]);
  const [items, setItems] = useState<Item[]>([]);
  const [priority, setPriority] = useState<Priority>("ROUTINE");
  const [source, setSource] = useState<"WALK_IN" | "PHONE">("WALK_IN");
  const [notes, setNotes] = useState("");
  // who sent the patient: counted for follow-up only, and not part of the price, so it stays out of the quote
  const [doctor, setDoctor] = useState<PickedDoctor | null>(null);
  const seesDoctors = can(c.access, "doctors.read") || can(c.access, "doctors.manage");
  const [withDiscount, setWithDiscount] = useState(false);
  const [dType, setDType] = useState<"PERCENT" | "FIXED">("PERCENT");
  const [dValue, setDValue] = useState("");
  const [dReason, setDReason] = useState("");
  const [notice, setNotice] = useState<string | null>(null);

  const discount = withDiscount && AMOUNT.test(dValue.trim()) && Number(dValue) > 0 && dReason.trim().length >= 3 ? { type: dType, value: dValue.trim(), reason: dReason.trim() } : undefined;
  const body = {
    patientId,
    branchId,
    items: items.map((i) => (i.kind === "TEST" ? { testId: i.id } : { packageId: i.id })),
    priority,
    source,
    clinicalNotes: notes.trim() || null,
    ...(discount ? { discount } : {}),
    ...(appointmentId ? { appointmentId } : {}),
  };
  const bodyKey = JSON.stringify(body);

  // Server totals for what is on screen; the order is refused if they change before it is saved.
  const [debounced, setDebounced] = useState(bodyKey);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(bodyKey), 250);
    return () => clearTimeout(t);
  }, [bodyKey]);
  const quote = useQuery({
    queryKey: ["orders", "quote", debounced],
    queryFn: () => labApi.post<Quote>("/v1/orders/quote", JSON.parse(debounced)),
    enabled: !!patientId && !!branchId && items.length > 0 && debounced === bodyKey,
    placeholderData: keepPreviousData,
    retry: false,
  });
  const fresh = quote.data && !quote.isFetching && debounced === bodyKey && !quote.isError;

  // One key per distinct order attempt: a double click or a network retry records it once.
  const key = useRef({ body: "", key: "" });
  const create = useLabMutation(
    () => {
      const attempt = `${bodyKey}|${doctor?.id ?? ""}`;
      if (key.current.body !== attempt) key.current = { body: attempt, key: newKey() };
      return labApi.post<OrderDetail>("/v1/orders", { ...body, ...(doctor ? { referringDoctorId: doctor.id } : {}), expectedTotal: quote.data!.total }, key.current.key);
    },
    (o) => router.push(`/orders/${o.id}${o.overPlanLimit ? "?over=1" : ""}`),
  );
  useEffect(() => {
    const e = create.error;
    if (e instanceof ApiError && e.code === "PRICE_CHANGED") {
      setNotice("الأسعار اتغيرت من ساعة ما فتحت الشاشة. راجع الإجمالي الجديد وأكّد تاني.");
      void quote.refetch();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [create.error]);

  if (branches.length === 0) return <Notice>مش مسموحلك تسجل طلبات في أي فرع شغال.</Notice>;

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div>
        <Link href="/orders" className="text-xs text-ink-3 hover:underline">
          الطلبات
        </Link>
        <h1 className="text-xl font-bold">طلب جديد</h1>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1fr_22rem]">
        <div className="min-w-0 space-y-4">
          {appointmentId && (
            <Notice tone={booking.isError ? "crit" : "ok"}>
              {booking.isError ? (
                errorText(booking.error)
              ) : booking.data ? (
                <span data-testid="order-booking">
                  الطلب ده من الحجز <bdi dir="ltr">{booking.data.appointmentNo}</bdi>
                  {booking.data.homeVisit ? `، زيارة منزلية (${booking.data.homeVisit.zone.nameAr})` : ` في ${booking.data.branch.nameAr}`}. لما تسجله الحجز بيتقفل.
                </span>
              ) : (
                "بنجيب الحجز…"
              )}{" "}
              <button type="button" className="underline" onClick={() => setAppointmentId("")}>
                سجّل من غير الحجز
              </button>
            </Notice>
          )}
          <PatientPicker id={patientId} onPick={(id) => (setPatientId(id), setAppointmentId(""))} />
          <Panel title="التحاليل">
            <div className="space-y-3 p-4">
              {branches.length > 1 && (
                <Field label="الفرع">
                  <Select
                    value={branchId}
                    onChange={(e) => {
                      setBranchId(e.target.value);
                      setItems([]);
                    }}
                  >
                    {branches.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.nameAr}
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
              <ItemSearch branchId={branchId} chosen={items} onAdd={(i) => setItems((x) => [...x, i])} cur={cur} />
              {items.length === 0 ? (
                <p className="rounded-md border border-dashed border-line px-3 py-4 text-center text-sm text-ink-3">ابحث عن تحليل أو باقة وضيفه للطلب.</p>
              ) : (
                <ul className="divide-y divide-line-2 rounded-md border border-line" aria-label="بنود الطلب">
                  {items.map((i) => {
                    const line = quote.data?.lines.find((l) => (i.kind === "TEST" ? l.testId === i.id : l.packageId === i.id));
                    return (
                      <li key={i.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                        <div className="min-w-0 flex-1">
                          <p className="font-medium">{i.nameAr}</p>
                          <p className="text-xs text-ink-3">
                            <bdi dir="ltr" className="font-mono">
                              {i.code}
                            </bdi>
                            {i.kind === "PACKAGE" && line && ` ، باقة فيها ${line.tests} تحاليل`}
                          </p>
                        </div>
                        <Money amount={line?.unitPrice ?? i.price} currency={cur} />
                        <Button className="px-2 py-1" aria-label={`شيل ${i.nameAr}`} onClick={() => setItems((x) => x.filter((y) => y.id !== i.id))}>
                          شيل
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </Panel>

          <Panel title="تفاصيل الطلب">
            <div className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-2">
              <Field label="الأولوية">
                <Select value={priority} onChange={(e) => setPriority(e.target.value as Priority)}>
                  {(Object.keys(priorityLabel) as Priority[]).map((p) => (
                    <option key={p} value={p}>
                      {priorityLabel[p]}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="الطلب جه منين">
                <Select value={source} onChange={(e) => setSource(e.target.value as "WALK_IN" | "PHONE")}>
                  <option value="WALK_IN">المريض في المعمل</option>
                  <option value="PHONE">بالتليفون</option>
                </Select>
              </Field>
              {seesDoctors && (
                <div className="sm:col-span-2">
                  <p className="mb-1 text-sm font-medium text-ink-2">الدكتور المحوّل</p>
                  <DoctorPicker value={doctor} onPick={setDoctor} />
                  <p className="mt-1 text-xs text-ink-3">اختياري. بيظهر على التقرير، وبيتعد في إحصائيات التحويل من غير أي فلوس.</p>
                </div>
              )}
              <div className="sm:col-span-2">
                <Field label="ملاحظات إكلينيكية" hint="اختياري. بتظهر للفنيين، مش في الإيصال.">
                  <Textarea value={notes} maxLength={1000} onChange={(e) => setNotes(e.target.value)} />
                </Field>
              </div>
            </div>
          </Panel>
        </div>

        <aside className="space-y-4 lg:sticky lg:top-4 lg:self-start">
          <DiscountPanel
            on={withDiscount}
            setOn={setWithDiscount}
            type={dType}
            setType={setDType}
            value={dValue}
            setValue={setDValue}
            reason={dReason}
            setReason={setDReason}
            cur={cur}
          />
          <Panel title="الحساب">
            <div className="space-y-2 p-4 text-sm">
              {!patientId ? (
                <p className="text-ink-3">اختار المريض الأول.</p>
              ) : items.length === 0 ? (
                <p className="text-ink-3">لسه مفيش بنود.</p>
              ) : quote.isError ? (
                <Notice>{errorText(quote.error)}</Notice>
              ) : !quote.data ? (
                <p className="text-ink-3">بنحسب…</p>
              ) : (
                <dl className={`space-y-1.5 ${fresh ? "" : "opacity-60"}`} aria-busy={!fresh}>
                  <div className="flex justify-between">
                    <dt className="text-ink-2">المجموع</dt>
                    <dd>
                      <Money amount={quote.data.subtotal} currency={cur} />
                    </dd>
                  </div>
                  {quote.data.discountTotal !== "0.00" && (
                    <div className="flex justify-between text-ok">
                      <dt>الخصم</dt>
                      <dd>
                        − <Money amount={quote.data.discountTotal} currency={cur} />
                      </dd>
                    </div>
                  )}
                  {quote.data.travelFee && quote.data.travelFee !== "0.00" && (
                    <div className="flex justify-between">
                      <dt className="text-ink-2">منها رسوم الزيارة المنزلية</dt>
                      <dd data-testid="order-travel-fee">
                        <Money amount={quote.data.travelFee} currency={cur} />
                      </dd>
                    </div>
                  )}
                  <div className="flex justify-between border-t border-line pt-2 text-base font-bold">
                    <dt>المطلوب</dt>
                    <dd data-testid="order-total">
                      <Money amount={quote.data.total} currency={cur} />
                    </dd>
                  </div>
                </dl>
              )}
              {notice && <Notice tone="warn">{notice}</Notice>}
              {create.isError && !(create.error instanceof ApiError && create.error.code === "PRICE_CHANGED") && <Notice>{errorText(create.error)}</Notice>}
              <Button
                tone="primary"
                className="mt-2 w-full"
                disabled={!fresh || !patientId || items.length === 0 || (withDiscount && !discount)}
                busy={create.isPending}
                onClick={() => {
                  setNotice(null);
                  create.mutate(undefined);
                }}
              >
                سجّل الطلب وطلّع الفاتورة
              </Button>
              {withDiscount && !discount && <p className="text-xs text-ink-3">كمّل قيمة الخصم وسببه، أو شيل الخصم.</p>}
            </div>
          </Panel>
        </aside>
      </div>
    </div>
  );
}

function ItemSearch({ branchId, chosen, onAdd, cur }: { branchId: string; chosen: Item[]; onAdd: (i: Item) => void; cur: string }) {
  const [q, setQ] = useState("");
  const list = useQuery({ queryKey: ["catalog", "price-list", branchId], queryFn: () => labApi.get<PriceList>(`/v1/catalog/price-list?branchId=${branchId}`), enabled: !!branchId });
  const all = useMemo<(Item & { en: string })[]>(
    () => [
      ...(list.data?.packages ?? []).map((p) => ({ kind: "PACKAGE" as const, id: p.id, nameAr: p.nameAr, code: p.code, price: p.price, en: p.nameEn })),
      ...(list.data?.tests ?? []).map((t) => ({ kind: "TEST" as const, id: t.id, nameAr: t.nameAr, code: t.code, price: t.price, en: t.nameEn })),
    ],
    [list.data],
  );
  const term = q.trim().toLowerCase();
  const matches = term
    ? all.filter((i) => !chosen.some((c) => c.id === i.id) && [i.nameAr, i.code, i.en].some((s) => s.toLowerCase().includes(term))).slice(0, 8)
    : [];
  return (
    <div>
      <Field label="ضيف تحليل أو باقة" hint={list.isError ? errorText(list.error) : undefined}>
        <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="الاسم أو الكود" />
      </Field>
      {term && (
        <ul className="mt-1 divide-y divide-line-2 rounded-md border border-line" aria-label="نتايج البحث">
          {matches.length === 0 ? (
            <li className="px-3 py-2 text-sm text-ink-3">مفيش تحليل متاح في الفرع ده بالاسم ده.</li>
          ) : (
            matches.map((i) => (
              <li key={i.id}>
                <button
                  type="button"
                  className="flex w-full items-center gap-3 px-3 py-2 text-start text-sm hover:bg-bench"
                  onClick={() => {
                    onAdd({ kind: i.kind, id: i.id, nameAr: i.nameAr, code: i.code, price: i.price });
                    setQ("");
                  }}
                >
                  <span className="flex-1">
                    {i.nameAr}
                    {i.kind === "PACKAGE" && <span className="ms-2 text-xs text-ink-3">باقة</span>}
                  </span>
                  <Money amount={i.price} currency={cur} />
                </button>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}

function DiscountPanel(p: {
  on: boolean;
  setOn: (v: boolean) => void;
  type: "PERCENT" | "FIXED";
  setType: (v: "PERCENT" | "FIXED") => void;
  value: string;
  setValue: (v: string) => void;
  reason: string;
  setReason: (v: string) => void;
  cur: string;
}) {
  const c = useLab();
  const s = useBillingSettings();
  const unlimited = can(c.access, "catalog.discounts");
  const limit = s.data?.discountLimitPercent;
  if (!unlimited && limit === "0") return null;
  return (
    <Panel title="خصم">
      <div className="space-y-3 p-4">
        <label className="inline-flex items-center gap-2 text-sm">
          <input type="checkbox" checked={p.on} onChange={(e) => p.setOn(e.target.checked)} className="size-4 accent-cobalt" />
          فيه خصم على الطلب ده
        </label>
        {p.on && (
          <>
            <div className="grid grid-cols-2 gap-2">
              <Field label="نوع الخصم">
                <Select value={p.type} onChange={(e) => p.setType(e.target.value as "PERCENT" | "FIXED")}>
                  <option value="PERCENT">نسبة %</option>
                  <option value="FIXED">مبلغ ({p.cur})</option>
                </Select>
              </Field>
              <Field label="القيمة" error={p.value && !AMOUNT.test(p.value.trim()) ? "رقم بحد أقصى خانتين عشريتين" : undefined}>
                <Input ltr inputMode="decimal" value={p.value} onChange={(e) => p.setValue(e.target.value)} />
              </Field>
            </div>
            <Field label="سبب الخصم">
              <Input value={p.reason} maxLength={200} onChange={(e) => p.setReason(e.target.value)} />
            </Field>
            {!unlimited && limit && <p className="text-xs text-ink-3">أقصى خصم مسموحلك <bdi>{limit}</bdi>% من قيمة الطلب.</p>}
          </>
        )}
      </div>
    </Panel>
  );
}
