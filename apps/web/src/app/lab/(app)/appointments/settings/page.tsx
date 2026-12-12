"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Button, Field, Input, Notice, Panel, Select } from "@/components/ui";
import { errorText, labApi, useLab, useLabMutation } from "../../../context";
import { type BranchHours, can, weekdayLabel, type WorkDay } from "../../../model";
import { CONFIGURE, dayTitle, todayIn } from "../booking";

type Row = { on: boolean; opensAt: string; closesAt: string; slotMinutes: string; capacityPerSlot: string };
const blank: Row = { on: false, opensAt: "09:00", closesAt: "17:00", slotMinutes: "30", capacityPerSlot: "2" };
const mins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const rowError = (r: Row) => {
  if (!r.on) return null;
  const slot = Number(r.slotMinutes);
  const cap = Number(r.capacityPerSlot);
  if (!/^\d+$/.test(r.slotMinutes) || slot < 5 || slot > 240) return "مدة الميعاد من 5 لـ 240 دقيقة";
  if (!/^\d+$/.test(r.capacityPerSlot) || cap < 1 || cap > 500) return "الأماكن من 1 لـ 500";
  if (!r.opensAt || !r.closesAt || mins(r.closesAt) - mins(r.opensAt) < slot) return "وقت القفل لازم يكون بعد الفتح بميعاد واحد على الأقل";
  return null;
};

export default function BookingSettingsPage() {
  const c = useLab();
  const branches = c.branches.filter((b) => b.isActive && can(c.access, CONFIGURE, b.id));
  const [branchId, setBranchId] = useState(branches[0]?.id ?? "");
  const hours = useQuery({ queryKey: ["booking-hours", branchId], queryFn: () => labApi.get<BranchHours>(`/v1/booking/branches/${branchId}/hours`), enabled: !!branchId });

  if (branches.length === 0) return <Notice>مش مسموحلك تضبط مواعيد أي فرع.</Notice>;
  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link href="/appointments" className="text-xs text-ink-3 hover:underline">
            المواعيد
          </Link>
          <h1 className="text-xl font-bold">مواعيد الفروع</h1>
          <p className="text-sm text-ink-2">أيام وساعات الشغل، مدة كل ميعاد، وكام مريض يتحجز في نفس الميعاد. التغيير مبيأثرش على الحجوزات اللي اتعملت.</p>
        </div>
        {branches.length > 1 && (
          <div className="w-48">
            <Field label="الفرع">
              <Select value={branchId} onChange={(e) => setBranchId(e.target.value)}>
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
      {hours.isPending ? (
        <p className="text-sm text-ink-3">جاري التحميل…</p>
      ) : hours.isError ? (
        <Notice>{errorText(hours.error)}</Notice>
      ) : (
        <>
          <Week key={branchId} branchId={branchId} days={hours.data.days} />
          <Closures branchId={branchId} data={hours.data} />
        </>
      )}
      {c.modules.includes("module.online_booking") && <Online />}
    </div>
  );
}

interface OnlineSettings {
  autoConfirm: boolean;
  changeNoticeHours: number;
  maxDaysAhead: number;
  maxOpenPerAccount: number;
  noteAr: string | null;
}

/** The lab's rules for bookings patients make on the site, and the link to share with them. */
function Online() {
  const q = useQuery({ queryKey: ["online-settings"], queryFn: () => labApi.get<OnlineSettings>("/v1/booking/online-settings") });
  const [link, setLink] = useState("");
  useEffect(() => setLink(`${window.location.origin}/book`), []);
  return (
    <Panel title="الحجز أونلاين">
      <div className="space-y-4 p-4">
        <div>
          <p className="text-sm text-ink-2">ابعت الرابط ده للمرضى أو حطه على صفحتك. بيحجزوا بإيميلهم ويشوفوا حجوزاتهم ونتايجهم من نفس الرابط.</p>
          <p className="mt-1 font-mono text-sm" dir="ltr" data-testid="online-link">
            {link}
          </p>
        </div>
        {q.isPending ? (
          <p className="text-sm text-ink-3">جاري التحميل…</p>
        ) : q.isError ? (
          <Notice>{errorText(q.error)}</Notice>
        ) : (
          <OnlineForm initial={q.data} />
        )}
      </div>
    </Panel>
  );
}

function OnlineForm({ initial }: { initial: OnlineSettings }) {
  const [f, setF] = useState({ ...initial, changeNoticeHours: String(initial.changeNoticeHours), maxDaysAhead: String(initial.maxDaysAhead), maxOpenPerAccount: String(initial.maxOpenPerAccount), noteAr: initial.noteAr ?? "" });
  const [saved, setSaved] = useState(false);
  const save = useLabMutation(
    () =>
      labApi.put("/v1/booking/online-settings", {
        autoConfirm: f.autoConfirm,
        changeNoticeHours: Number(f.changeNoticeHours),
        maxDaysAhead: Number(f.maxDaysAhead),
        maxOpenPerAccount: Number(f.maxOpenPerAccount),
        noteAr: f.noteAr.trim() || null,
      }),
    () => setSaved(true),
  );
  const whole = (v: string) => /^\d{1,3}$/.test(v);
  return (
    <form
      noValidate
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        setSaved(false);
        save.mutate(undefined);
      }}
    >
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1" checked={f.autoConfirm} onChange={(e) => setF({ ...f, autoConfirm: e.target.checked })} />
        <span>
          أكّد الحجز أونلاين على طول
          <span className="block text-xs text-ink-3">لو مش متعلّم، الحجز بيوصل &quot;مستني تأكيد&quot; ويتأكد من صفحة المواعيد.</span>
        </span>
      </label>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="التغيير والإلغاء لحد (ساعات قبل الميعاد)">
          <Input inputMode="numeric" value={f.changeNoticeHours} onChange={(e) => setF({ ...f, changeNoticeHours: e.target.value })} />
        </Field>
        <Field label="أقصى أيام قدام للحجز">
          <Input inputMode="numeric" value={f.maxDaysAhead} onChange={(e) => setF({ ...f, maxDaysAhead: e.target.value })} />
        </Field>
        <Field label="أقصى حجوزات مفتوحة للحساب">
          <Input inputMode="numeric" value={f.maxOpenPerAccount} onChange={(e) => setF({ ...f, maxOpenPerAccount: e.target.value })} />
        </Field>
      </div>
      <Field label="ملاحظة تظهر للمريض قبل ما يحجز (اختياري)" hint="مثلًا طريقة الدفع أو حاجة يجيبها معاه.">
        <Input value={f.noteAr} maxLength={500} onChange={(e) => setF({ ...f, noteAr: e.target.value })} />
      </Field>
      {save.isError && <Notice>{errorText(save.error)}</Notice>}
      {saved && <Notice tone="ok">اتحفظ.</Notice>}
      <Button tone="primary" type="submit" busy={save.isPending} disabled={![f.changeNoticeHours, f.maxDaysAhead, f.maxOpenPerAccount].every(whole)}>
        احفظ إعدادات الحجز أونلاين
      </Button>
    </form>
  );
}

function Week({ branchId, days }: { branchId: string; days: WorkDay[] }) {
  const toRows = () =>
    weekdayLabel.map((_, w) => {
      const d = days.find((x) => x.weekday === w);
      return d ? { on: true, opensAt: d.opensAt, closesAt: d.closesAt, slotMinutes: String(d.slotMinutes), capacityPerSlot: String(d.capacityPerSlot) } : { ...blank };
    });
  const [rows, setRows] = useState<Row[]>(toRows);
  const [saved, setSaved] = useState(false);
  useEffect(() => setRows(toRows()), [days]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (i: number, patch: Partial<Row>) => (setSaved(false), setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r))));
  const errors = rows.map(rowError);
  const save = useLabMutation(
    () =>
      labApi.put(`/v1/booking/branches/${branchId}/hours`, {
        days: rows.flatMap((r, weekday) => (r.on ? [{ weekday, opensAt: r.opensAt, closesAt: r.closesAt, slotMinutes: Number(r.slotMinutes), capacityPerSlot: Number(r.capacityPerSlot) }] : [])),
      }),
    () => setSaved(true),
  );
  const first = rows.find((r) => r.on);

  return (
    <Panel
      title="أيام الشغل"
      actions={
        first && (
          <Button className="px-2.5 py-1" onClick={() => (setSaved(false), setRows(rows.map((r) => (r.on ? { ...first, on: true } : r))))}>
            طبّق أول يوم على الباقي
          </Button>
        )
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate(undefined);
        }}
      >
        <ul className="divide-y divide-line-2">
          {rows.map((r, i) => (
            <li key={i} className="grid grid-cols-2 items-end gap-3 px-4 py-3 sm:grid-cols-[8rem_repeat(4,1fr)]" data-testid={`day-${i}`}>
              <label className="col-span-2 flex items-center gap-2 self-center font-medium sm:col-span-1">
                <input type="checkbox" className="size-4 accent-cobalt" checked={r.on} onChange={(e) => set(i, { on: e.target.checked })} />
                {weekdayLabel[i]}
              </label>
              {r.on ? (
                <>
                  <Field label="من">
                    <Input type="time" value={r.opensAt} onChange={(e) => set(i, { opensAt: e.target.value })} />
                  </Field>
                  <Field label="لـ">
                    <Input type="time" value={r.closesAt} onChange={(e) => set(i, { closesAt: e.target.value })} />
                  </Field>
                  <Field label="مدة الميعاد (دقيقة)">
                    <Input inputMode="numeric" ltr value={r.slotMinutes} onChange={(e) => set(i, { slotMinutes: e.target.value })} />
                  </Field>
                  <Field label="مرضى في الميعاد">
                    <Input inputMode="numeric" ltr value={r.capacityPerSlot} onChange={(e) => set(i, { capacityPerSlot: e.target.value })} />
                  </Field>
                  {errors[i] && <p className="col-span-2 text-xs text-crit sm:col-span-5">{errors[i]}</p>}
                </>
              ) : (
                <p className="col-span-2 text-sm text-ink-3 sm:col-span-4">إجازة، مفيش حجز</p>
              )}
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap items-center justify-end gap-3 border-t border-line px-4 py-3">
          {save.isError && <Notice>{errorText(save.error)}</Notice>}
          {saved && <Notice tone="ok">المواعيد اتحفظت.</Notice>}
          <Button tone="primary" busy={save.isPending} disabled={errors.some(Boolean)}>
            احفظ المواعيد
          </Button>
        </div>
      </form>
    </Panel>
  );
}

function Closures({ branchId, data }: { branchId: string; data: BranchHours }) {
  const c = useLab();
  const [date, setDate] = useState("");
  const [reason, setReason] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const add = useLabMutation(
    () => labApi.post<{ affected: number }>(`/v1/booking/branches/${branchId}/closures`, { date, reasonAr: reason.trim() || null }),
    (r) => {
      setMsg(r.affected ? `اتسجل. فيه ${r.affected} حجز في اليوم ده، كلّمهم وغيّر مواعيدهم من صفحة المواعيد.` : "اتسجل. مفيش حجوزات في اليوم ده.");
      setDate("");
      setReason("");
    },
  );
  const remove = useLabMutation((id: string) => labApi.delete(`/v1/booking/branches/${branchId}/closures/${id}`), () => setMsg("اليوم رجع شغال عادي."));
  return (
    <Panel title="أيام الفرع مقفول فيها">
      <div className="space-y-3 p-4">
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            setMsg(null);
            add.mutate(undefined);
          }}
        >
          <div className="w-44">
            <Field label="اليوم">
              <Input type="date" min={todayIn(c.lab.timezone)} value={date} onChange={(e) => setDate(e.target.value)} required />
            </Field>
          </div>
          <div className="min-w-48 flex-1">
            <Field label="السبب (اختياري)">
              <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} placeholder="مثلاً: إجازة رسمية" />
            </Field>
          </div>
          <Button busy={add.isPending} disabled={!date}>
            اقفل اليوم ده
          </Button>
        </form>
        {(add.isError || remove.isError) && <Notice>{errorText(add.error ?? remove.error)}</Notice>}
        {msg && <Notice tone={msg.includes("كلّمهم") ? "warn" : "ok"}>{msg}</Notice>}
        {data.closures.length === 0 ? (
          <p className="text-sm text-ink-3">مفيش أيام مقفولة جاية.</p>
        ) : (
          <ul className="divide-y divide-line-2 rounded-md border border-line">
            {data.closures.map((x) => (
              <li key={x.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                <span>
                  <span className="font-medium">{dayTitle(x.date)}</span>
                  {x.reasonAr && <span className="text-ink-2"> ، {x.reasonAr}</span>}
                </span>
                <Button className="px-2.5 py-1" busy={remove.isPending} onClick={() => (setMsg(null), remove.mutate(x.id))}>
                  افتحه
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Panel>
  );
}
