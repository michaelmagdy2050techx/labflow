"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { Dialog } from "@/components/dialog";
import { Money } from "@/components/lab";
import { Button, Notice, Panel, Select } from "@/components/ui";
import { errorText, labApi, useLab, useLabMutation } from "../../context";
import { type Appointment, type AppointmentDay, appointmentStatusLabel, type AppointmentStatus, appointmentTone, can, currencyLabel, Tag, visitStatusLabel, visitTone } from "../../model";
import { BookForm, clock, CONFIGURE, CREATE, DayNav, DISPATCH, HOME, MANAGE, MoveForm, ReasonForm, todayIn, VIEW } from "./booking";

const chips: { key: AppointmentStatus | ""; label: string }[] = [
  { key: "", label: "الكل" },
  { key: "CONFIRMED", label: "محجوز" },
  { key: "REQUESTED", label: "مستني تأكيد" },
  { key: "CHECKED_IN", label: "حضر" },
  { key: "COMPLETED", label: "اتسجل طلبه" },
  { key: "CANCELLED", label: "ملغي" },
  { key: "NO_SHOW", label: "محضرش" },
];

export default function AppointmentsPage() {
  const c = useLab();
  const today = todayIn(c.lab.timezone);
  const seen = c.branches.filter((b) => [VIEW, CREATE, MANAGE, DISPATCH].some((k) => can(c.access, k, b.id)));
  const [date, setDate] = useState(today);
  const [branchId, setBranchId] = useState("");
  const [status, setStatus] = useState<AppointmentStatus | "">("");
  const [dialog, setDialog] = useState<{ kind: "book" } | { kind: "move" | "cancel"; apt: Appointment } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const qs = new URLSearchParams({ date, ...(branchId ? { branchId } : {}), ...(status ? { status } : {}) }).toString();
  const day = useQuery({ queryKey: ["appointments", qs], queryFn: () => labApi.get<AppointmentDay>(`/v1/appointments?${qs}`) });
  const act = useLabMutation(({ id, step }: { id: string; step: "confirm" | "check-in" | "no-show"; label: string }) => labApi.post<Appointment>(`/v1/appointments/${id}/${step}`), (a) => setNotice(`${a.patient.fullNameAr}: ${appointmentStatusLabel[a.status]}.`));

  const close = (msg?: string) => {
    setDialog(null);
    if (msg) setNotice(msg);
  };
  const total = Object.values(day.data?.counts ?? {}).reduce((s, n) => s + (n ?? 0), 0);

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold">المواعيد</h1>
          <p className="text-sm text-ink-2">حجوزات الفروع والزيارات المنزلية لليوم. كل ميعاد له عدد أماكن محدد ومينفعش يتحجز أكتر منه.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {can(c.access, CONFIGURE) && (
            <Link href="/appointments/settings" className="rounded-md border border-line bg-paper px-3 py-2 text-sm hover:bg-bench">
              مواعيد الفروع
            </Link>
          )}
          {c.modules.includes(HOME) && can(c.access, DISPATCH) && (
            <Link href="/home-visits" className="rounded-md border border-line bg-paper px-3 py-2 text-sm hover:bg-bench">
              توزيع الزيارات
            </Link>
          )}
          {can(c.access, CREATE) && (
            <Button tone="primary" onClick={() => (setNotice(null), setDialog({ kind: "book" }))}>
              حجز جديد
            </Button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <DayNav date={date} onChange={setDate} today={today} />
        {seen.length > 1 && (
          <Select aria-label="الفرع" className="w-48!" value={branchId} onChange={(e) => setBranchId(e.target.value)}>
            <option value="">كل الفروع</option>
            {seen.map((b) => (
              <option key={b.id} value={b.id}>
                {b.nameAr}
              </option>
            ))}
          </Select>
        )}
      </div>

      <div className="flex flex-wrap gap-1" role="group" aria-label="الحالة">
        {chips.map((f) => {
          const n = f.key ? day.data?.counts[f.key] : total;
          return (
            <button
              key={f.key || "all"}
              type="button"
              aria-pressed={status === f.key}
              onClick={() => setStatus(f.key)}
              className={`rounded-md border px-3 py-1.5 text-sm ${status === f.key ? "border-cobalt bg-cobalt text-white" : "border-line bg-paper hover:bg-bench"}`}
            >
              {f.label}
              {!!n && <span className={`ms-1.5 text-xs ${status === f.key ? "text-white/80" : "text-ink-3"}`}>{n}</span>}
            </button>
          );
        })}
      </div>

      {notice && <Notice tone="ok">{notice}</Notice>}
      {act.isError && <Notice>{errorText(act.error)}</Notice>}

      <Panel>
        {day.isPending ? (
          <p className="p-4 text-sm text-ink-3">جاري التحميل…</p>
        ) : day.isError ? (
          <div className="p-4">
            <Notice>{errorText(day.error)}</Notice>
          </div>
        ) : day.data.items.length === 0 ? (
          <p className="p-6 text-center text-sm text-ink-2">{status ? "مفيش مواعيد بالحالة دي في اليوم ده." : "مفيش مواعيد في اليوم ده."}</p>
        ) : (
          <ul className="divide-y divide-line-2">
            {day.data.items.map((a) => (
              <Row key={a.id} a={a} today={today} busy={act.isPending} onStep={(step, label) => (setNotice(null), act.mutate({ id: a.id, step, label }))} onDialog={(kind) => (setNotice(null), setDialog({ kind, apt: a }))} />
            ))}
          </ul>
        )}
      </Panel>

      <Dialog open={dialog?.kind === "book"} onClose={() => setDialog(null)} title="حجز جديد" wide>
        <BookForm
          date={date}
          onDone={(a) => {
            close(`اتحجز ${a.patient.fullNameAr} يوم ${a.date} الساعة ${clock(a.time)} (${a.appointmentNo}).`);
            setDate(a.date);
          }}
          onCancel={() => setDialog(null)}
        />
      </Dialog>
      <Dialog open={dialog?.kind === "move"} onClose={() => setDialog(null)} title="تغيير الميعاد" wide>
        {dialog?.kind === "move" && <MoveForm apt={dialog.apt} onDone={(a) => close(`الميعاد اتغير لـ ${a.date} الساعة ${clock(a.time)}.`)} onCancel={() => setDialog(null)} />}
      </Dialog>
      <Dialog open={dialog?.kind === "cancel"} onClose={() => setDialog(null)} title="إلغاء الميعاد">
        {dialog?.kind === "cancel" && (
          <ReasonForm
            url={`/v1/appointments/${dialog.apt.id}/cancel`}
            label="ألغِ الميعاد"
            hint="المكان هيرجع متاح للحجز."
            onDone={() => close(`ميعاد ${dialog.apt.patient.fullNameAr} اتلغى.`)}
            onCancel={() => setDialog(null)}
          />
        )}
      </Dialog>
    </div>
  );
}

function Row({ a, today, busy, onStep, onDialog }: { a: Appointment; today: string; busy: boolean; onStep: (s: "confirm" | "check-in" | "no-show", label: string) => void; onDialog: (k: "move" | "cancel") => void }) {
  const c = useLab();
  const manage = can(c.access, MANAGE, a.branchId);
  const open = a.status === "REQUESTED" || a.status === "CONFIRMED";
  const hv = a.homeVisit;
  const started = hv && !["REQUESTED", "ASSIGNED", "ACCEPTED"].includes(hv.status);
  const past = new Date(a.scheduledStart).getTime() < Date.now();
  const orderReady = !a.order && (hv ? a.status === "CHECKED_IN" : a.status === "CHECKED_IN" || (open && a.date === today));
  return (
    <li className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-start" data-testid={`apt-${a.appointmentNo}`}>
      <div className="w-20 shrink-0">
        <p className="font-bold">{clock(a.time)}</p>
        <p className="text-xs text-ink-3">لـ {clock(a.endTime)}</p>
      </div>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <Link href={`/patients/${a.patient.id}`} className="font-medium text-cobalt hover:underline">
            {a.patient.fullNameAr}
          </Link>
          <Tag tone={appointmentTone[a.status]}>{appointmentStatusLabel[a.status]}</Tag>
          {hv ? <Tag tone={visitTone[hv.status]}>زيارة منزلية: {visitStatusLabel[hv.status]}</Tag> : <Tag>{a.branch.nameAr}</Tag>}
        </div>
        <p className="text-xs text-ink-3">
          <bdi dir="ltr">{a.appointmentNo}</bdi>
          {a.patient.phone && (
            <>
              {" ، "}
              <bdi dir="ltr">{a.patient.phone}</bdi>
            </>
          )}
          {a.source === "PHONE" && " ، بالتليفون"}
          {a.source === "ONLINE" && (
            <span className="ms-1 rounded-full bg-cobalt-wash px-2 py-0.5 text-cobalt-ink" data-testid="online-badge">
              حجز أونلاين
            </span>
          )}
        </p>
        {a.requestedItems && a.requestedItems.length > 0 && (
          <p className="text-sm text-ink-2">
            طالب: {a.requestedItems.map((x) => x.nameAr).join("، ")}
            {a.quotedTotal && (
              <>
                {" ، اتعرض عليه "}
                <Money amount={a.quotedTotal} currency={currencyLabel(c.lab.currency)} />
              </>
            )}
          </p>
        )}
        {hv && (
          <p className="text-sm text-ink-2">
            {hv.zone.nameAr}: {hv.addressText}
            {hv.collector ? ` ، المندوب: ${hv.collector.user.fullNameAr}` : ""}
          </p>
        )}
        {a.notes && <p className="text-sm text-ink-2">ملاحظة: {a.notes}</p>}
        {a.cancelReason && <p className="text-sm text-crit">{a.status === "NO_SHOW" ? "متمتش" : "اتلغى"}: {a.cancelReason}</p>}
        {a.order && (
          <p className="text-sm">
            الطلب:{" "}
            <Link href={`/orders/${a.order.id}`} className="text-cobalt hover:underline">
              <bdi dir="ltr">{a.order.orderNo}</bdi>
            </Link>
          </p>
        )}
      </div>
      <div className="flex flex-wrap gap-2 sm:justify-end">
        {open && a.status === "REQUESTED" && manage && (
          <Button busy={busy} onClick={() => onStep("confirm", "تأكيد")}>
            أكّد
          </Button>
        )}
        {open && !hv && a.date === today && (can(c.access, CREATE, a.branchId) || manage) && (
          <Button tone="primary" busy={busy} onClick={() => onStep("check-in", "حضور")}>
            سجّل حضور
          </Button>
        )}
        {orderReady && a.status === "CHECKED_IN" && can(c.access, "orders.create", a.branchId) && (
          <Link href={`/orders/new?appointment=${a.id}`} className="rounded-md bg-cobalt px-3 py-2 text-sm font-medium text-white hover:bg-cobalt-ink">
            سجّل الطلب
          </Link>
        )}
        {open && manage && !started && <Button onClick={() => onDialog("move")}>غيّر الميعاد</Button>}
        {open && manage && !hv && past && (
          <Button busy={busy} onClick={() => onStep("no-show", "محضرش")}>
            محضرش
          </Button>
        )}
        {(open || (a.status === "CHECKED_IN" && !hv && !a.order)) && manage && !started && (
          <Button tone="danger" onClick={() => onDialog("cancel")}>
            إلغاء
          </Button>
        )}
      </div>
    </li>
  );
}
