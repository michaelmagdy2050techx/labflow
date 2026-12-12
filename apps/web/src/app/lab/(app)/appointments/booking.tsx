"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Button, Field, Input, Notice, Select, Textarea } from "@/components/ui";
import { ApiError } from "@/lib/api";
import { errorText, labApi, useLab, useLabMutation } from "../../context";
import { type Appointment, type Availability, can, type Patient, type Zone } from "../../model";
import { PatientPicker } from "../orders/patient-picker";

export const VIEW = "appointments.view";
export const CREATE = "appointments.create";
export const MANAGE = "appointments.manage";
export const CONFIGURE = "appointments.configure";
export const DISPATCH = "homevisits.dispatch";
export const HOME = "module.home_collection";

export const todayIn = (timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date());
export const shiftDay = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
export const dayTitle = (date: string) =>
  new Date(`${date}T12:00:00Z`).toLocaleDateString("ar-EG-u-nu-latn", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
/** "09:30" → "9:30 ص" */
export const clock = (t: string) => {
  const [h, m] = t.split(":").map(Number) as [number, number];
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "ص" : "م"}`;
};

/** Previous / date / next, with a jump back to today. */
export function DayNav({ date, onChange, today }: { date: string; onChange: (d: string) => void; today: string }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button className="px-2.5" aria-label="اليوم اللي قبله" onClick={() => onChange(shiftDay(date, -1))}>
        ›
      </Button>
      <div className="w-40">
        <Input type="date" aria-label="اليوم" value={date} onChange={(e) => e.target.value && onChange(e.target.value)} />
      </div>
      <Button className="px-2.5" aria-label="اليوم اللي بعده" onClick={() => onChange(shiftDay(date, 1))}>
        ‹
      </Button>
      {date !== today && <Button onClick={() => onChange(today)}>النهارده</Button>}
      <span className="text-sm font-medium text-ink-2">{dayTitle(date)}</span>
    </div>
  );
}

/** Free places per slot; a full or past slot cannot be picked. */
export function SlotPicker({ target, date, value, onPick }: { target: { branchId: string } | { zoneId: string }; date: string; value: string; onPick: (t: string) => void }) {
  const qs = new URLSearchParams({ ...target, date }).toString();
  const ok = Object.values(target)[0];
  // places change with every booking at other desks: always fresh, and refreshed while the picker is open
  const day = useQuery({
    queryKey: ["availability", qs],
    queryFn: () => labApi.get<Availability>(`/v1/appointments/availability?${qs}`),
    enabled: !!ok && !!date,
    staleTime: 0,
    refetchOnMount: "always",
    refetchInterval: 30_000,
  });
  if (!ok) return null;
  if (day.isPending) return <p className="text-sm text-ink-3">بنجيب المواعيد…</p>;
  if (day.isError) return <Notice>{errorText(day.error)}</Notice>;
  if (!day.data.open) return <Notice tone="warn">{day.data.reason ?? "مفيش مواعيد في اليوم ده."}</Notice>;
  const open = day.data.slots.filter((s) => !s.past);
  if (open.length === 0) return <Notice tone="warn">مواعيد اليوم ده خلصت.</Notice>;
  return (
    <div className="grid grid-cols-3 gap-2 sm:grid-cols-4" role="radiogroup" aria-label="الميعاد">
      {open.map((s) => {
        const full = s.left === 0;
        const on = value === s.time;
        return (
          <button
            key={s.time}
            type="button"
            role="radio"
            aria-checked={on}
            disabled={full}
            data-testid={`slot-${s.time}`}
            onClick={() => onPick(s.time)}
            className={`rounded-md border px-2 py-2 text-center text-sm ${
              on ? "border-cobalt bg-cobalt text-white" : full ? "cursor-not-allowed border-line bg-bench text-ink-3 line-through" : "border-line bg-paper hover:border-cobalt"
            }`}
          >
            <span className="block font-medium">{clock(s.time)}</span>
            <span className={`block text-xs ${on ? "text-white/80" : "text-ink-3"}`}>{full ? "اتملى" : `فاضل ${s.left}`}</span>
          </button>
        );
      })}
    </div>
  );
}

function Actions({ busy, disabled, label, onCancel, tone = "primary" }: { busy: boolean; disabled: boolean; label: string; onCancel: () => void; tone?: "primary" | "danger" }) {
  return (
    <div className="flex justify-end gap-2">
      <Button type="button" onClick={onCancel}>
        رجوع
      </Button>
      <Button tone={tone} busy={busy} disabled={disabled}>
        {label}
      </Button>
    </div>
  );
}

const PHONE = /^\+?[0-9 ]{8,16}$/;

/** When someone else took the last place first, show the slots again and let the user pick another. */
function useSlotTaken(error: unknown, clear: () => void) {
  const qc = useQueryClient();
  useEffect(() => {
    if (error instanceof ApiError && error.code === "SLOT_FULL") {
      void qc.invalidateQueries({ queryKey: ["availability"] });
      clear();
    }
  }, [error]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** New booking: a visit to a branch, or (when the plan has it) a home collection in a zone. */
export function BookForm({ date: initialDate, onDone, onCancel }: { date: string; onDone: (a: Appointment) => void; onCancel: () => void }) {
  const c = useLab();
  const branches = c.branches.filter((b) => b.isActive && can(c.access, CREATE, b.id));
  const homeOn = c.modules.includes(HOME);
  const zones = useQuery({ queryKey: ["zones"], queryFn: () => labApi.get<{ items: Zone[] }>("/v1/home-collection/zones"), enabled: homeOn });
  const usableZones = (zones.data?.items ?? []).filter((z) => z.isActive && can(c.access, CREATE, z.branchId));
  const [type, setType] = useState<"BRANCH_VISIT" | "HOME_COLLECTION">("BRANCH_VISIT");
  const [patientId, setPatientId] = useState("");
  const [branchId, setBranchId] = useState(branches[0]?.id ?? "");
  const [zoneId, setZoneId] = useState("");
  const [date, setDate] = useState(initialDate);
  const [time, setTime] = useState("");
  const [notes, setNotes] = useState("");
  const [address, setAddress] = useState({ text: "", notes: "", phone: "" });
  const patient = useQuery({ queryKey: ["patient", patientId], queryFn: () => labApi.get<Patient>(`/v1/patients/${patientId}`), enabled: !!patientId });
  useEffect(() => {
    if (patient.data) setAddress((a) => ({ text: a.text || patient.data.addressText || "", notes: a.notes, phone: a.phone || patient.data.phone || "" }));
  }, [patient.data]);
  useEffect(() => setTime(""), [type, branchId, zoneId, date]);
  useEffect(() => {
    if (!zoneId && usableZones[0]) setZoneId(usableZones[0].id);
  }, [zoneId, usableZones]);

  const home = type === "HOME_COLLECTION";
  const zone = usableZones.find((z) => z.id === zoneId);
  const addressOk = !home || (address.text.trim().length >= 5 && PHONE.test(address.phone.trim()));
  const save = useLabMutation(
    () =>
      labApi.post<Appointment>("/v1/appointments", {
        patientId,
        type,
        date,
        time,
        notes: notes.trim() || null,
        ...(home
          ? { zoneId, address: { text: address.text.trim(), notes: address.notes.trim() || null, phone: address.phone.trim() } }
          : { branchId }),
      }),
    onDone,
  );
  useSlotTaken(save.error, () => setTime(""));

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(undefined);
      }}
    >
      {homeOn && usableZones.length > 0 && (
        <div className="grid grid-cols-2 gap-1 rounded-md border border-line p-1" role="radiogroup" aria-label="نوع الحجز">
          {(
            [
              ["BRANCH_VISIT", "في الفرع"],
              ["HOME_COLLECTION", "زيارة منزلية"],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={type === k}
              onClick={() => setType(k)}
              className={`rounded px-3 py-1.5 text-sm ${type === k ? "bg-cobalt text-white" : "hover:bg-bench"}`}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      <PatientPicker id={patientId} onPick={setPatientId} />
      <div className="grid gap-3 sm:grid-cols-2">
        {home ? (
          <Field label="المنطقة" hint={zone ? `رسوم الزيارة ${zone.travelFee}${zone.districts.length ? `، بتغطي: ${zone.districts.join("، ")}` : ""}` : undefined}>
            <Select value={zoneId} onChange={(e) => setZoneId(e.target.value)}>
              {usableZones.map((z) => (
                <option key={z.id} value={z.id}>
                  {z.nameAr}
                </option>
              ))}
            </Select>
          </Field>
        ) : (
          <Field label="الفرع">
            <Select value={branchId} onChange={(e) => setBranchId(e.target.value)}>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.nameAr}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="اليوم">
          <Input type="date" value={date} min={todayIn(c.lab.timezone)} onChange={(e) => setDate(e.target.value)} required />
        </Field>
      </div>
      <Field label="الميعاد">
        <SlotPicker target={home ? { zoneId } : { branchId }} date={date} value={time} onPick={setTime} />
      </Field>
      {home && (
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Field label="العنوان" hint="الشارع ورقم العمارة والدور والشقة">
              <Input value={address.text} onChange={(e) => setAddress({ ...address, text: e.target.value })} maxLength={300} required />
            </Field>
          </div>
          <Field label="علامة مميزة">
            <Input value={address.notes} onChange={(e) => setAddress({ ...address, notes: e.target.value })} maxLength={300} />
          </Field>
          <Field label="موبايل التواصل">
            <Input ltr inputMode="tel" value={address.phone} onChange={(e) => setAddress({ ...address, phone: e.target.value })} required />
          </Field>
        </div>
      )}
      <Field label="ملاحظات" hint="مثلاً: لازم يكون صايم. متكتبش تفاصيل طبية مش لازمة.">
        <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} />
      </Field>
      {save.isError && <Notice>{errorText(save.error)}</Notice>}
      <Actions busy={save.isPending} disabled={!patientId || !time || !addressOk} label="احجز" onCancel={onCancel} />
    </form>
  );
}

/** Move a booking to another slot of the same branch or zone. */
export function MoveForm({ apt, onDone, onCancel }: { apt: Appointment; onDone: (a: Appointment) => void; onCancel: () => void }) {
  const c = useLab();
  const [date, setDate] = useState(apt.date);
  const [time, setTime] = useState("");
  useEffect(() => setTime(""), [date]);
  const save = useLabMutation(() => labApi.post<Appointment>(`/v1/appointments/${apt.id}/reschedule`, { date, time }), onDone);
  useSlotTaken(save.error, () => setTime(""));
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(undefined);
      }}
    >
      <p className="text-sm text-ink-2">
        {apt.patient.fullNameAr}، دلوقتي {dayTitle(apt.date)} {clock(apt.time)}.
        {apt.homeVisit?.collector && " الزيارة هترجع تستنى توزيع من جديد."}
      </p>
      <Field label="اليوم الجديد">
        <Input type="date" value={date} min={todayIn(c.lab.timezone)} onChange={(e) => setDate(e.target.value)} required />
      </Field>
      <Field label="الميعاد">
        <SlotPicker target={apt.homeVisit ? { zoneId: apt.homeVisit.zone.id } : { branchId: apt.branchId }} date={date} value={time} onPick={setTime} />
      </Field>
      {save.isError && <Notice>{errorText(save.error)}</Notice>}
      <Actions busy={save.isPending} disabled={!time} label="غيّر الميعاد" onCancel={onCancel} />
    </form>
  );
}

/** Asks for a reason, then posts it. */
export function ReasonForm({ url, label, hint, onDone, onCancel }: { url: string; label: string; hint: string; onDone: () => void; onCancel: () => void }) {
  const [reason, setReason] = useState("");
  const save = useLabMutation(() => labApi.post(url, { reason: reason.trim() }), onDone);
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(undefined);
      }}
    >
      <Field label="السبب" hint={hint}>
        <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} autoFocus />
      </Field>
      {save.isError && <Notice>{errorText(save.error)}</Notice>}
      <Actions busy={save.isPending} disabled={reason.trim().length < 3} label={label} tone="danger" onCancel={onCancel} />
    </form>
  );
}
