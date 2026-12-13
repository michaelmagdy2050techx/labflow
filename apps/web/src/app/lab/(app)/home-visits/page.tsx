"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { Dialog } from "@/components/dialog";
import { Button, Notice, Panel, Select, Textarea } from "@/components/ui";
import { errorText, labApi, useLab, useLabMutation } from "../../context";
import { type Appointment, can, type DispatchBoard, fmtDate, Tag, type TrackLink, visitStatusLabel, type VisitStatus, visitTone, type Zone } from "../../model";
import { mapLink, Timeline } from "./parts";
import { clock, DayNav, DISPATCH, MANAGE, MoveForm, ReasonForm, todayIn } from "../appointments/booking";

const SETUP = "homevisits.configure";
const chips: { key: VisitStatus | ""; label: string }[] = [
  { key: "", label: "الكل" },
  { key: "REQUESTED", label: "مستنية توزيع" },
  { key: "ASSIGNED", label: "اتوزعت" },
  { key: "EN_ROUTE", label: "في الطريق" },
  { key: "COLLECTED", label: "العينة اتسحبت" },
  { key: "DELIVERED_TO_LAB", label: "وصلت المعمل" },
  { key: "FAILED", label: "متمتش" },
  { key: "CANCELLED", label: "ملغية" },
];
export default function DispatchPage() {
  const c = useLab();
  const today = todayIn(c.lab.timezone);
  const [date, setDate] = useState(today);
  const [zoneId, setZoneId] = useState("");
  const [status, setStatus] = useState<VisitStatus | "">("");
  const [dialog, setDialog] = useState<{ kind: "cancel" | "move" | "log" | "track"; apt: Appointment } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const qs = new URLSearchParams({ date, ...(zoneId ? { zoneId } : {}), ...(status ? { status } : {}) }).toString();
  const board = useQuery({
    queryKey: ["dispatch", qs],
    queryFn: () => labApi.get<DispatchBoard>(`/v1/home-collection/visits?${qs}`),
    enabled: can(c.access, DISPATCH),
    // today's board follows the collectors on the way
    refetchInterval: date === today ? 30_000 : false,
  });
  const zones = useQuery({ queryKey: ["zones"], queryFn: () => labApi.get<{ items: Zone[] }>("/v1/home-collection/zones") });
  const assign = useLabMutation(
    ({ visitId, collectorId }: { visitId: string; collectorId: string }) => labApi.post<Appointment>(`/v1/home-collection/visits/${visitId}/assign`, { collectorId }),
    (a) => setNotice(`زيارة ${a.patient.fullNameAr} اتوزعت على ${a.homeVisit?.collector?.user.fullNameAr}.`),
  );

  if (!can(c.access, DISPATCH)) {
    return (
      <div className="mx-auto max-w-3xl space-y-3">
        <h1 className="text-xl font-bold">الزيارات المنزلية</h1>
        <Notice tone="warn">توزيع الزيارات محتاج صلاحية "توزيع الزيارات المنزلية".</Notice>
        {can(c.access, SETUP) && (
          <Link href="/home-visits/setup" className="text-cobalt hover:underline">
            اضبط المناطق والمناديب
          </Link>
        )}
      </div>
    );
  }
  const close = (msg?: string) => {
    setDialog(null);
    if (msg) setNotice(msg);
  };
  const total = Object.values(board.data?.counts ?? {}).reduce((s, n) => s + (n ?? 0), 0);
  const noSetup = zones.data && zones.data.items.length === 0;

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold">الزيارات المنزلية</h1>
          <p className="text-sm text-ink-2">وزّع زيارات اليوم على المناديب وتابع كل زيارة لحد ما العينة توصل المعمل.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {can(c.access, SETUP) && (
            <Link href="/home-visits/setup" className="rounded-md border border-line bg-paper px-3 py-2 text-sm hover:bg-bench">
              المناطق والمناديب
            </Link>
          )}
          <Link href="/appointments" className="rounded-md bg-cobalt px-3 py-2 text-sm font-medium text-white hover:bg-cobalt-ink">
            احجز زيارة
          </Link>
        </div>
      </div>
      {noSetup && (
        <Notice tone="warn">
          مفيش مناطق متسجلة. {can(c.access, SETUP) ? "ابدأ بإضافة منطقة ومندوب من صفحة المناطق والمناديب." : "اطلب من مدير المعمل يضيف المناطق."}
        </Notice>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <DayNav date={date} onChange={setDate} today={today} />
        {(zones.data?.items.length ?? 0) > 1 && (
          <Select aria-label="المنطقة" className="w-48!" value={zoneId} onChange={(e) => setZoneId(e.target.value)}>
            <option value="">كل المناطق</option>
            {zones.data!.items.map((z) => (
              <option key={z.id} value={z.id}>
                {z.nameAr}
              </option>
            ))}
          </Select>
        )}
      </div>
      <div className="flex flex-wrap gap-1" role="group" aria-label="الحالة">
        {chips.map((f) => {
          const n = f.key ? board.data?.counts[f.key] : total;
          return (
            <button
              key={f.key || "all"}
              type="button"
              aria-pressed={status === f.key}
              onClick={() => setStatus(f.key)}
              className={`rounded-md border px-3 py-1.5 text-sm ${status === f.key ? "border-cobalt bg-cobalt text-white" : "border-line bg-paper hover:bg-bench"}`}
            >
              {f.label}
              {!!n && <span className={`ms-1.5 text-xs ${status === f.key ? "text-white/80" : f.key === "REQUESTED" ? "rounded-full bg-warn-wash px-1.5 text-warn" : "text-ink-3"}`}>{n}</span>}
            </button>
          );
        })}
      </div>
      {notice && <Notice tone="ok">{notice}</Notice>}
      {assign.isError && <Notice>{errorText(assign.error)}</Notice>}

      {board.isPending ? (
        <p className="text-sm text-ink-3">جاري التحميل…</p>
      ) : board.isError ? (
        <Notice>{errorText(board.error)}</Notice>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1fr_18rem]">
          <Panel>
            {board.data.items.length === 0 ? (
              <p className="p-6 text-center text-sm text-ink-2">مفيش زيارات {status ? "بالحالة دي " : ""}في اليوم ده.</p>
            ) : (
              <ul className="divide-y divide-line-2">
                {board.data.items.map((a) => (
                  <Visit
                    key={a.id}
                    a={a}
                    board={board.data}
                    busy={assign.isPending}
                    onAssign={(collectorId) => (setNotice(null), assign.mutate({ visitId: a.homeVisit!.id, collectorId }))}
                    onDialog={(kind) => (setNotice(null), setDialog({ kind, apt: a }))}
                  />
                ))}
              </ul>
            )}
          </Panel>
          <Panel title="المناديب">
            {board.data.collectors.length === 0 ? (
              <p className="p-4 text-sm text-ink-3">مفيش مناديب متسجلين.</p>
            ) : (
              <ul className="divide-y divide-line-2">
                {board.data.collectors.map((m) => (
                  <li key={m.id} className="px-4 py-2.5 text-sm" data-testid={`collector-${m.user.fullNameAr}`}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium">{m.user.fullNameAr}</span>
                      <span className={m.visitsToday >= m.maxVisitsPerDay ? "text-crit" : "text-ink-2"}>
                        {m.visitsToday} من {m.maxVisitsPerDay}
                      </span>
                    </div>
                    <p className="text-xs text-ink-3">
                      {m.isAvailable ? m.zones.map((z) => z.nameAr).join("، ") : "مش متاح دلوقتي"}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      )}

      <Dialog open={dialog?.kind === "cancel"} onClose={() => setDialog(null)} title="إلغاء الزيارة">
        {dialog?.kind === "cancel" && (
          <ReasonForm
            url={`/v1/home-collection/visits/${dialog.apt.homeVisit!.id}/cancel`}
            label="ألغِ الزيارة"
            hint="الميعاد هيرجع متاح، ولو كانت متوزعة هتتشال من على المندوب."
            onDone={() => close(`زيارة ${dialog.apt.patient.fullNameAr} اتلغت.`)}
            onCancel={() => setDialog(null)}
          />
        )}
      </Dialog>
      <Dialog open={dialog?.kind === "move"} onClose={() => setDialog(null)} title="تغيير ميعاد الزيارة" wide>
        {dialog?.kind === "move" && <MoveForm apt={dialog.apt} onDone={(a) => close(`الزيارة اتنقلت لـ ${a.date} الساعة ${clock(a.time)} ومستنية توزيع.`)} onCancel={() => setDialog(null)} />}
      </Dialog>
      <Dialog open={dialog?.kind === "track"} onClose={() => setDialog(null)} title="رابط متابعة للمريض">
        {dialog?.kind === "track" && <TrackLinkForm apt={dialog.apt} onClose={() => setDialog(null)} />}
      </Dialog>
      <Dialog open={dialog?.kind === "log"} onClose={() => setDialog(null)} title="خط سير الزيارة">
        {dialog?.kind === "log" && <Timeline url={`/v1/home-collection/visits/${dialog.apt.homeVisit!.id}/events`} onClose={() => setDialog(null)} />}
      </Dialog>
    </div>
  );
}

function Visit({ a, board, busy, onAssign, onDialog }: { a: Appointment; board: DispatchBoard; busy: boolean; onAssign: (collectorId: string) => void; onDialog: (k: "cancel" | "move" | "log" | "track") => void }) {
  const c = useLab();
  const hv = a.homeVisit!;
  const [pick, setPick] = useState("");
  const assignable = ["REQUESTED", "ASSIGNED", "ACCEPTED"].includes(hv.status) && (a.status === "REQUESTED" || a.status === "CONFIRMED");
  const fit = board.collectors.filter((m) => m.isAvailable && m.user.isActive && m.zones.some((z) => z.id === hv.zone.id) && m.id !== hv.collector?.id);
  return (
    <li className="space-y-2 px-4 py-3" data-testid={`visit-${hv.visitNo}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-bold">{clock(a.time)}</span>
        <span className="font-medium">{a.patient.fullNameAr}</span>
        <Tag tone={visitTone[hv.status]}>{visitStatusLabel[hv.status]}</Tag>
        {hv.live.late && <Tag tone="crit">متأخرة</Tag>}
        <Tag>{hv.zone.nameAr}</Tag>
        <span className="text-xs text-ink-3">
          <bdi dir="ltr">{hv.visitNo}</bdi>
        </span>
      </div>
      <p className="text-sm text-ink-2">
        {hv.addressText}
        {hv.addressNotes && ` (${hv.addressNotes})`} ،{" "}
        <a href={`tel:${hv.contactPhone}`} className="text-cobalt hover:underline">
          <bdi dir="ltr">{hv.contactPhone}</bdi>
        </a>{" "}
        ،{" "}
        <a href={mapLink(hv)} target="_blank" rel="noreferrer" className="text-cobalt hover:underline">
          افتح على الخريطة
        </a>
      </p>
      {hv.collector && <p className="text-sm">المندوب: {hv.collector.user.fullNameAr}</p>}
      {hv.status === "EN_ROUTE" && <Whereabouts live={hv.live} />}
      {hv.failureReason && <p className="text-sm text-crit">السبب: {hv.failureReason}</p>}
      {a.order && (
        <p className="text-sm">
          الطلب:{" "}
          <Link href={`/orders/${a.order.id}`} className="text-cobalt hover:underline">
            <bdi dir="ltr">{a.order.orderNo}</bdi>
          </Link>
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {assignable && (fit.length > 0 || !hv.collector) && (
          <>
            <Select aria-label="المندوب" className="w-56!" value={pick} onChange={(e) => setPick(e.target.value)}>
              <option value="">{fit.length ? (hv.collector ? "انقلها لمندوب تاني" : "اختار المندوب") : "مفيش مندوب متاح للمنطقة دي"}</option>
              {fit.map((m) => (
                <option key={m.id} value={m.id} disabled={m.visitsToday >= m.maxVisitsPerDay}>
                  {m.user.fullNameAr} ({m.visitsToday} من {m.maxVisitsPerDay})
                </option>
              ))}
            </Select>
            <Button tone="primary" busy={busy} disabled={!pick} onClick={() => (onAssign(pick), setPick(""))}>
              {hv.collector ? "انقل" : "وزّع"}
            </Button>
          </>
        )}
        {a.status === "CHECKED_IN" && !a.order && can(c.access, "orders.create", a.branchId) && (
          <Link href={`/orders/new?appointment=${a.id}`} className="rounded-md bg-cobalt px-3 py-2 text-sm font-medium text-white hover:bg-cobalt-ink">
            سجّل الطلب
          </Link>
        )}
        <Button onClick={() => onDialog("log")}>خط السير</Button>
        {!["CANCELLED", "FAILED", "DELIVERED_TO_LAB"].includes(hv.status) && <Button onClick={() => onDialog("track")}>رابط متابعة للمريض</Button>}
        {assignable && can(c.access, MANAGE, a.branchId) && <Button onClick={() => onDialog("move")}>غيّر الميعاد</Button>}
        {assignable && (
          <Button tone="danger" onClick={() => onDialog("cancel")}>
            إلغاء
          </Button>
        )}
      </div>
    </li>
  );
}

const ago = (iso: string) => {
  const min = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  return min === 0 ? "دلوقتي" : `من ${min} دقيقة`;
};

/** Where the collector on the way was last seen, from their own phone. Straight-line distance: no routing service. */
function Whereabouts({ live }: { live: NonNullable<Appointment["homeVisit"]>["live"] }) {
  if (!live.position) {
    return <p className="text-sm text-ink-3" data-testid="live-none">المندوب في الطريق، بس موبايله مش بيشارك مكانه دلوقتي.</p>;
  }
  const p = live.position;
  return (
    <p className="text-sm" data-testid="live-position">
      {p.distanceKm !== null ? (
        <>
          المندوب على بعد <bdi>{p.distanceKm}</bdi> كم من العنوان تقريباً (خط مستقيم)
        </>
      ) : (
        "المندوب بيشارك مكانه"
      )}
      <span className="text-ink-3"> ، آخر تحديث {ago(p.at)}</span> ،{" "}
      <a href={`https://www.google.com/maps/search/?api=1&query=${p.latitude},${p.longitude}`} target="_blank" rel="noreferrer" className="text-cobalt hover:underline">
        مكانه على الخريطة
      </a>
    </p>
  );
}

/** Makes the patient's "follow your visit" link. A new one stops the old, so it is made on request, not on open. */
function TrackLinkForm({ apt, onClose }: { apt: Appointment; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const make = useLabMutation(() => labApi.post<TrackLink>(`/v1/home-collection/visits/${apt.homeVisit!.id}/track-link`), () => setCopied(false));
  const link = make.data;
  const copy = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link.message);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  if (!link) {
    return (
      <div className="space-y-3 text-sm">
        <p className="text-ink-2">
          المريض يفتح الرابط ويشوف الزيارة وصلت لفين: اتوزعت، المندوب اتحرك، على بعد قد إيه تقريباً، ووصل ولا لسه. مش بيبان فيه العنوان ولا مكان المندوب بالظبط ولا أي تحاليل.
        </p>
        <p className="text-ink-3">لو كنت عملت رابط قبل كده للزيارة دي، الجديد هيوقفه.</p>
        {make.isError && <Notice>{errorText(make.error)}</Notice>}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>رجوع</Button>
          <Button tone="primary" busy={make.isPending} onClick={() => make.mutate()}>
            اعمل الرابط
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className="space-y-3">
      <p className="text-sm text-ink-2">ابعت الرسالة دي للمريض. الرابط شغال لحد {fmtDate(link.expiresAt, true)}.</p>
      <Textarea readOnly value={link.message} rows={5} aria-label="الرسالة" data-testid="track-message" onFocus={(e) => e.currentTarget.select()} />
      {copied && <Notice tone="ok">الرسالة اتنسخت.</Notice>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button onClick={onClose}>قفل</Button>
        <Button onClick={copy}>انسخ الرسالة</Button>
        {link.whatsappTo && (
          <a
            href={`https://wa.me/${link.whatsappTo}?text=${encodeURIComponent(link.message)}`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center rounded-md bg-cobalt px-3.5 py-2 text-sm font-medium text-white hover:bg-cobalt-ink"
          >
            افتح واتساب
          </a>
        )}
      </div>
      <p className="text-xs text-ink-3">&quot;افتح واتساب&quot; بيفتح محادثة مع رقم المريض والرسالة جاهزة، والإرسال بيبقى منك. النظام مش متوصل بواتساب.</p>
    </div>
  );
}
