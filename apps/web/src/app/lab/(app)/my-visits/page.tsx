"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Dialog } from "@/components/dialog";
import { Button, Field, Notice, Textarea } from "@/components/ui";
import { errorText, labApi, useLab, useLabMutation } from "../../context";
import { type Appointment, Tag, visitStatusLabel, type VisitStatus, visitTone } from "../../model";
import { clock, DayNav, todayIn } from "../appointments/booking";
import { mapLink, Timeline } from "../home-visits/parts";

type Step = "accept" | "decline" | "start" | "arrive" | "collect" | "deliver" | "fail";
const next: Partial<Record<VisitStatus, { step: Step; label: string }>> = {
  ASSIGNED: { step: "accept", label: "أقبل الزيارة" },
  ACCEPTED: { step: "start", label: "اتحركت للمريض" },
  EN_ROUTE: { step: "arrive", label: "وصلت" },
  ARRIVED: { step: "collect", label: "سحبت العينة" },
  COLLECTED: { step: "deliver", label: "سلّمت العينة للمعمل" },
};
/** Where the phone is, if the collector allows it; never blocks the step. */
function where(): Promise<{ latitude?: string; longitude?: string }> {
  if (typeof navigator === "undefined" || !navigator.geolocation) return Promise.resolve({});
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve({}), 4000);
    navigator.geolocation.getCurrentPosition(
      (p) => (clearTimeout(t), resolve({ latitude: p.coords.latitude.toFixed(6), longitude: p.coords.longitude.toFixed(6) })),
      () => (clearTimeout(t), resolve({})),
      { enableHighAccuracy: false, timeout: 3500, maximumAge: 60_000 },
    );
  });
}

export default function MyVisitsPage() {
  const c = useLab();
  const today = todayIn(c.lab.timezone);
  const [date, setDate] = useState(today);
  const [notice, setNotice] = useState<string | null>(null);
  const [dialog, setDialog] = useState<{ kind: "decline" | "fail" | "log"; apt: Appointment } | null>(null);
  const tasks = useQuery({ queryKey: ["my-visits", date], queryFn: () => labApi.get<{ items: Appointment[] }>(`/v1/collector/tasks?date=${date}`) });
  const act = useLabMutation(
    async ({ id, step, reason }: { id: string; step: Step; reason?: string }) => labApi.post<Appointment>(`/v1/collector/tasks/${id}/${step}`, { ...(reason ? { reason } : {}), ...(step === "decline" ? {} : await where()) }),
    (a) => {
      setDialog(null);
      const s = a.homeVisit?.status;
      setNotice(`${a.patient.fullNameAr}: ${s ? visitStatusLabel[s] : ""}`);
    },
  );
  const open = tasks.data?.items.filter((a) => a.homeVisit && !["DELIVERED_TO_LAB", "FAILED"].includes(a.homeVisit.status)) ?? [];
  const closed = tasks.data?.items.filter((a) => a.homeVisit && ["DELIVERED_TO_LAB", "FAILED"].includes(a.homeVisit.status)) ?? [];

  return (
    <div className="mx-auto max-w-xl space-y-4">
      <div>
        <h1 className="text-xl font-bold">زياراتي</h1>
        <p className="text-sm text-ink-2">سجّل كل خطوة أول بأول. لو سمحت للموبايل بالموقع، بيتسجل مع الخطوة، وبيتشارك مع المعمل وانت في الطريق بس.</p>
      </div>
      <DayNav date={date} onChange={setDate} today={today} />
      {notice && <Notice tone="ok">{notice}</Notice>}
      {act.isError && !dialog && <Notice>{errorText(act.error)}</Notice>}
      {tasks.isPending ? (
        <p className="text-sm text-ink-3">جاري التحميل…</p>
      ) : tasks.isError ? (
        <Notice>{errorText(tasks.error)}</Notice>
      ) : tasks.data.items.length === 0 ? (
        <p className="rounded-lg border border-line bg-paper p-6 text-center text-sm text-ink-2">مفيش زيارات عليك في اليوم ده.</p>
      ) : (
        <>
          <ul className="space-y-3">
            {open.map((a) => {
              const hv = a.homeVisit!;
              const n = next[hv.status];
              return (
                <li key={a.id} className="space-y-3 rounded-lg border border-line bg-paper p-4" data-testid={`task-${hv.visitNo}`}>
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="text-lg font-bold">{clock(a.time)}</p>
                      <p className="font-medium">{a.patient.fullNameAr}</p>
                    </div>
                    <Tag tone={visitTone[hv.status]}>{visitStatusLabel[hv.status]}</Tag>
                  </div>
                  <div className="space-y-1 text-sm">
                    <p>{hv.addressText}</p>
                    {hv.addressNotes && <p className="text-ink-2">{hv.addressNotes}</p>}
                    {a.notes && <p className="text-ink-2">ملاحظة: {a.notes}</p>}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <a href={`tel:${hv.contactPhone}`} className="rounded-md border border-line px-3 py-2 text-center text-sm hover:bg-bench">
                      اتصل <bdi dir="ltr">{hv.contactPhone}</bdi>
                    </a>
                    <a href={mapLink(hv)} target="_blank" rel="noreferrer" className="rounded-md border border-line px-3 py-2 text-center text-sm hover:bg-bench">
                      افتح الخريطة
                    </a>
                  </div>
                  {hv.status === "EN_ROUTE" && <LiveShare visitId={hv.id} />}
                  {n && (
                    <Button tone="primary" className="w-full py-3 text-base" busy={act.isPending} onClick={() => (setNotice(null), act.mutate({ id: hv.id, step: n.step }))}>
                      {n.label}
                    </Button>
                  )}
                  <div className="flex flex-wrap gap-2">
                    {(hv.status === "ASSIGNED" || hv.status === "ACCEPTED") && <Button onClick={() => (setNotice(null), act.reset(), setDialog({ kind: "decline", apt: a }))}>اعتذر عنها</Button>}
                    {["ACCEPTED", "EN_ROUTE", "ARRIVED"].includes(hv.status) && (
                      <Button tone="danger" onClick={() => (setNotice(null), act.reset(), setDialog({ kind: "fail", apt: a }))}>
                        الزيارة متمتش
                      </Button>
                    )}
                    <Button onClick={() => setDialog({ kind: "log", apt: a })}>خط السير</Button>
                  </div>
                </li>
              );
            })}
          </ul>
          {closed.length > 0 && (
            <section className="space-y-2">
              <h2 className="text-sm font-medium text-ink-2">خلصت</h2>
              <ul className="divide-y divide-line-2 rounded-lg border border-line bg-paper">
                {closed.map((a) => (
                  <li key={a.id} className="flex items-center justify-between gap-2 px-4 py-2.5 text-sm">
                    <span>
                      {clock(a.time)} ، {a.patient.fullNameAr}
                    </span>
                    <Tag tone={visitTone[a.homeVisit!.status]}>{visitStatusLabel[a.homeVisit!.status]}</Tag>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}

      <Dialog open={dialog?.kind === "decline" || dialog?.kind === "fail"} onClose={() => setDialog(null)} title={dialog?.kind === "fail" ? "الزيارة متمتش" : "اعتذر عن الزيارة"}>
        {(dialog?.kind === "decline" || dialog?.kind === "fail") && (
          <Why
            hint={dialog.kind === "fail" ? "مثلاً: المريض مش موجود، العنوان غلط، رفض السحب." : "الزيارة هترجع لشاشة التوزيع عشان تتوزع على حد تاني."}
            label={dialog.kind === "fail" ? "سجّل إنها متمتش" : "اعتذر"}
            busy={act.isPending}
            error={act.isError ? errorText(act.error) : null}
            onSubmit={(reason) => act.mutate({ id: dialog.apt.homeVisit!.id, step: dialog.kind as Step, reason })}
            onCancel={() => setDialog(null)}
          />
        )}
      </Dialog>
      <Dialog open={dialog?.kind === "log"} onClose={() => setDialog(null)} title="خط سير الزيارة">
        {dialog?.kind === "log" && <Timeline url={`/v1/collector/tasks/${dialog.apt.homeVisit!.id}/events`} onClose={() => setDialog(null)} />}
      </Dialog>
    </div>
  );
}

function Why({ hint, label, busy, error, onSubmit, onCancel }: { hint: string; label: string; busy: boolean; error: string | null; onSubmit: (r: string) => void; onCancel: () => void }) {
  const [reason, setReason] = useState("");
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(reason.trim());
      }}
    >
      <Field label="السبب" hint={hint}>
        <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} autoFocus />
      </Field>
      {error && <Notice>{error}</Notice>}
      <div className="flex justify-end gap-2">
        <Button type="button" onClick={onCancel}>
          رجوع
        </Button>
        <Button tone="danger" busy={busy} disabled={reason.trim().length < 3}>
          {label}
        </Button>
      </div>
    </form>
  );
}


/** How often the phone sends where it is while on the way; the server drops anything closer together. */
const SEND_EVERY_MS = 30_000;

/**
 * While the collector is on the way and this page is open, the phone's position goes to the lab every 30 seconds
 * or so. It stops on arrival (the server stops taking it too), when the page closes, or when the collector stops it.
 */
function LiveShare({ visitId }: { visitId: string }) {
  const [state, setState] = useState<"on" | "off" | "denied" | "unsupported">("on");
  const [trouble, setTrouble] = useState(false);
  const [sentAt, setSentAt] = useState<number | null>(null);
  const latest = useRef<{ latitude: string; longitude: string } | null>(null);
  useEffect(() => {
    if (state !== "on") return;
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setState("unsupported");
      return;
    }
    let stopped = false;
    const send = () => {
      const at = latest.current;
      if (!at || stopped) return;
      labApi
        .post<{ saved: boolean; sharing: boolean }>(`/v1/collector/tasks/${visitId}/location`, at)
        .then((r) => {
          // a dropped ping means the lab got one from this phone a few seconds ago (e.g. with the step)
          setTrouble(false);
          if (r.sharing) setSentAt(Date.now());
          else setState("off");
        })
        // a weak signal: keep the page sharing, the next try goes in 30 seconds
        .catch(() => setTrouble(true));
    };
    // the phone reports moves as they happen; the newest one goes to the lab every 30 seconds
    const watch = navigator.geolocation.watchPosition(
      (p) => {
        const first = !latest.current;
        latest.current = { latitude: p.coords.latitude.toFixed(6), longitude: p.coords.longitude.toFixed(6) };
        if (first) send();
      },
      // a phone standing still or losing GPS for a while is not a reason to stop: the last position keeps going
      (e) => {
        if (e.code === e.PERMISSION_DENIED) setState("denied");
      },
      { enableHighAccuracy: true, maximumAge: 15_000 },
    );
    const timer = setInterval(send, SEND_EVERY_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
      navigator.geolocation.clearWatch(watch);
    };
  }, [state, visitId]);

  const box = "rounded-md border px-3 py-2 text-sm";
  if (state === "on") {
    return (
      <div className={`${box} border-cobalt/30 bg-cobalt-wash`} data-testid="live-share">
        <p className="font-medium text-cobalt-ink">بنشارك موقعك مع المعمل لحد ما توصل</p>
        <p className="text-xs text-ink-2">
          {sentAt ? `آخر إرسال الساعة ${new Date(sentAt).toLocaleTimeString("ar-EG-u-nu-latn", { hour: "numeric", minute: "2-digit" })}. ` : "مستني الموبايل يحدد مكانك. "}
          {trouble && "النت ضعيف، هنحاول تاني كمان شوية. "}
          سيب الصفحة دي مفتوحة على الشاشة. أول ما تدوس &quot;وصلت&quot; المشاركة بتقف.
        </p>
        <button type="button" className="mt-1 text-xs text-cobalt-ink hover:underline" onClick={() => setState("off")}>
          وقّف مشاركة الموقع
        </button>
      </div>
    );
  }
  const text = {
    off: "مشاركة الموقع واقفة. المعمل والمريض مش هيشوفوا انت فين.",
    denied: "الموبايل مش سامح بالموقع، فالمعمل مش شايف انت فين. تقدر تسمح بيه من إعدادات المتصفح.",
    unsupported: "المتصفح ده مش بيدعم تحديد الموقع.",
  }[state];
  return (
    <div className={`${box} border-line bg-bench`} data-testid="live-share-off">
      <p className="text-ink-2">{text}</p>
      {state !== "unsupported" && (
        <button type="button" className="mt-1 text-xs text-cobalt-ink hover:underline" onClick={() => setState("on")}>
          شارك موقعي
        </button>
      )}
    </div>
  );
}
