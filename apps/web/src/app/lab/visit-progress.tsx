"use client";

import type { VisitTrack } from "./model";

const STEPS: { key: keyof VisitTrack["steps"]; label: string }[] = [
  { key: "assignedAt", label: "اتحدد مندوب للزيارة" },
  { key: "acceptedAt", label: "المندوب أكّد الزيارة" },
  { key: "enRouteAt", label: "المندوب اتحرك ليك" },
  { key: "arrivedAt", label: "المندوب وصل" },
  { key: "collectedAt", label: "العينة اتسحبت" },
  { key: "deliveredAt", label: "العينة وصلت المعمل" },
];

const at = (iso: string) => new Date(iso).toLocaleTimeString("ar-EG-u-nu-latn", { hour: "numeric", minute: "2-digit" });

/** One line on where the visit stands now, in the patient's words. */
function headline(t: VisitTrack): { text: string; tone: "info" | "ok" | "warn" | "crit" } {
  const who = t.collector ? `المندوب ${t.collector}` : "المندوب";
  switch (t.status) {
    case "REQUESTED":
      return t.late ? { text: "الزيارة اتأخرت والمعمل لسه ماحددش المندوب.", tone: "warn" } : { text: "الزيارة متسجلة، والمعمل هيحدد المندوب قبل الميعاد.", tone: "info" };
    case "ASSIGNED":
    case "ACCEPTED":
      return t.late ? { text: `${who} لسه ماتحركش، والزيارة اتأخرت عن ميعادها.`, tone: "warn" } : { text: `${who} هيجيلك في الميعاد.`, tone: "info" };
    case "EN_ROUTE":
      return {
        text: t.away?.km != null ? `${who} في الطريق، على بعد حوالي ${t.away.km} كم.` : `${who} في الطريق ليك.`,
        tone: "info",
      };
    case "ARRIVED":
      return { text: `${who} وصل.`, tone: "ok" };
    case "COLLECTED":
      return { text: "العينة اتسحبت وفي طريقها للمعمل.", tone: "ok" };
    case "DELIVERED_TO_LAB":
      return { text: "العينة وصلت المعمل. هنبلغك أول ما النتيجة تجهز.", tone: "ok" };
    case "CANCELLED":
      return { text: "الزيارة دي اتلغت.", tone: "crit" };
    case "FAILED":
      return { text: "الزيارة متمتش. كلم المعمل عشان تحدد ميعاد تاني.", tone: "crit" };
  }
}

const toneCls = {
  info: "border-cobalt/30 bg-cobalt-wash text-cobalt-ink",
  ok: "border-ok/30 bg-ok-wash text-ok",
  warn: "border-warn/30 bg-warn-wash text-warn",
  crit: "border-crit/30 bg-crit-wash text-crit",
};

/**
 * The visit's progress as the patient sees it: a headline, the steps done so far with their times, and while
 * the collector is on the way a rounded straight-line distance. No address, no exact position.
 */
export function VisitProgress({ t, compact = false }: { t: VisitTrack; compact?: boolean }) {
  const h = headline(t);
  const closed = t.status === "CANCELLED" || t.status === "FAILED";
  const done = STEPS.filter((s) => t.steps[s.key]);
  const nextStep = closed ? null : STEPS.find((s) => !t.steps[s.key]);
  return (
    <div className="space-y-3" data-testid="visit-progress">
      <div className={`rounded-md border px-3 py-2.5 ${toneCls[h.tone]}`}>
        <p className="font-medium" data-testid="visit-headline">{h.text}</p>
        {t.status === "EN_ROUTE" && t.away && (
          <p className="mt-0.5 text-xs opacity-80">
            المسافة بخط مستقيم مش بالطريق، آخر تحديث الساعة <bdi className="whitespace-nowrap">{at(t.away.at)}</bdi>.
          </p>
        )}
        {t.late && <p className="mt-1 text-sm">لو محتاج تطمن، كلم المعمل.</p>}
      </div>
      {!compact && (
        <ol className="space-y-2.5 border-s-2 border-line ps-4" aria-label="خطوات الزيارة">
          {done.map((s) => (
            <li key={s.key} className="relative text-sm">
              <span aria-hidden className="absolute -start-[1.4rem] top-1.5 size-2.5 rounded-full bg-ok" />
              <span className="font-medium">{s.label}</span>
              <span className="text-ink-3"> ، الساعة {at(t.steps[s.key]!)}</span>
            </li>
          ))}
          {nextStep && (
            <li className="relative text-sm text-ink-3">
              <span aria-hidden className="absolute -start-[1.4rem] top-1.5 size-2.5 rounded-full border-2 border-line bg-paper" />
              {nextStep.label}
            </li>
          )}
        </ol>
      )}
    </div>
  );
}
