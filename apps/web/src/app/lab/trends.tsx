"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { fmtDate, flagLabel, type ResultFlag, Tag, type TrendPoint, type TrendSeries } from "./model";

/** Shared by the staff screens and the patient portal: a test's values over time, and the last value before this one. */

const flagTone: Record<ResultFlag, "ok" | "warn" | "crit" | "quiet"> = { NORMAL: "ok", LOW: "warn", HIGH: "warn", CRITICAL_LOW: "crit", CRITICAL_HIGH: "crit", ABNORMAL: "warn" };
const outOfRange = (f: ResultFlag | null) => !!f && f !== "NORMAL";

// ---- exact decimal arithmetic on the value strings (up to 6 places), for showing a change -------------------------

const SCALE = 6;
function micro(s: string): bigint | null {
  const m = /^(-)?(\d+)(?:\.(\d{1,6}))?$/.exec(s.trim());
  if (!m) return null;
  const v = BigInt(m[2]! + (m[3] ?? "").padEnd(SCALE, "0"));
  return m[1] ? -v : v;
}
function show(v: bigint, places: number): string {
  const neg = v < 0n;
  let a = neg ? -v : v;
  const drop = 10n ** BigInt(SCALE - places);
  a = (a + drop / 2n) / drop; // half away from zero
  const digits = a.toString().padStart(places + 1, "0");
  const out = places ? `${digits.slice(0, -places)}.${digits.slice(-places)}` : digits;
  return (neg && a !== 0n ? "-" : "") + out;
}

/** now − before, rounded to the test's decimals, and the change in percent (none when before is 0). */
export function change(now: string, before: string, places: number): { delta: string; pct: string | null } | null {
  const a = micro(now);
  const b = micro(before);
  if (a === null || b === null) return null;
  const d = a - b;
  const delta = show(d, Math.max(0, Math.min(places, SCALE)));
  const pct = b === 0n ? null : show((d * 100n * 10n ** BigInt(SCALE)) / (b < 0n ? -b : b), 0);
  const sign = (x: string) => (x.startsWith("-") || /^0(\.0+)?$/.test(x) ? x : `+${x}`);
  return { delta: sign(delta), pct: pct === null ? null : `${sign(pct)}%` };
}

/** The value the patient was last given for this test, and how the value on screen differs from it. */
export function PreviousLine({
  previous,
  elsewhere,
  current,
  unit,
  decimals,
  onTrend,
}: {
  previous: TrendPoint | null;
  elsewhere: boolean;
  current: string | null;
  unit: string | null;
  decimals: number;
  onTrend?: () => void;
}) {
  if (!previous) {
    return elsewhere ? <p className="mt-1 text-xs text-ink-3">فيه نتيجة قبل كده للتحليل ده في فرع مش متاحلك.</p> : null;
  }
  const sameUnit = (previous.unit ?? "") === (unit ?? "");
  const diff = previous.numeric && current && sameUnit ? change(current, previous.value, decimals) : null;
  return (
    <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-ink-2" data-testid="previous">
      <span>
        اللي فاتت: <bdi dir="ltr" className="font-semibold text-ink">{previous.value}</bdi>
        {previous.unit && <> <bdi dir="ltr">{previous.unit}</bdi></>}
        {previous.flag && <span className="text-ink-3"> ({flagLabel[previous.flag]})</span>}
        <span className="text-ink-3"> ، {fmtDate(previous.at)}</span>
      </span>
      {diff && (
        <span data-testid="change">
          الفرق: <bdi dir="ltr" className="font-medium text-ink">{diff.delta}</bdi>
          {diff.pct && <> (<bdi dir="ltr">{diff.pct}</bdi>)</>}
        </span>
      )}
      {!sameUnit && <span className="text-warn">بوحدة مختلفة، فمش بيتقارن</span>}
      {onTrend && (
        <button type="button" className="text-cobalt-ink hover:underline" onClick={onTrend}>
          التطوّر
        </button>
      )}
    </p>
  );
}

// ---- the chart -------------------------------------------------------------------------------------------------------

const num = (s: string | null) => (s === null ? null : Number(s));

function niceTicks(lo: number, hi: number, count = 4): number[] {
  if (lo === hi) return [lo];
  const raw = (hi - lo) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 2.5, 5, 10].find((m) => m * mag >= raw) ?? 10) * mag;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(Number(v.toFixed(10)));
  return out;
}

/** Same normal range on every point: worth drawing as two lines. Otherwise each value carries its own in the table. */
function sharedRange(points: TrendPoint[]) {
  const first = points[0]!;
  const same = points.every((p) => p.refLow === first.refLow && p.refHigh === first.refHigh);
  return same && (first.refLow !== null || first.refHigh !== null) ? { low: num(first.refLow), high: num(first.refHigh) } : null;
}

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setW(el.clientWidth);
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

/**
 * One test's values over time: a 2px line with ringed markers, the normal range as two dashed reference lines when it
 * is the same throughout, and the latest value labelled at its end. Hover or focus a marker for its details.
 */
export function TrendChart({ s }: { s: TrendSeries }) {
  const [box, width] = useWidth<HTMLDivElement>();
  const [hot, setHot] = useState<number | null>(null);
  const pts = s.points.map((p) => ({ p, t: new Date(p.at).getTime(), v: Number(p.value) }));
  const range = sharedRange(s.points);
  const H = 220;
  const pad = { top: 18, right: 56, bottom: 30, left: 44 };
  const values = [...pts.map((x) => x.v), ...(range ? [range.low, range.high].filter((x): x is number => x !== null) : [])];
  let lo = Math.min(...values);
  let hi = Math.max(...values);
  const span = hi - lo || Math.abs(hi) || 1;
  lo -= span * 0.12;
  hi += span * 0.12;
  if (Math.min(...values) >= 0 && lo < 0) lo = 0;
  const ticks = niceTicks(lo, hi);
  lo = Math.min(lo, ticks[0]!);
  hi = Math.max(hi, ticks.at(-1)!);
  const t0 = pts[0]!.t;
  const t1 = pts.at(-1)!.t;
  const plotW = Math.max(0, width - pad.left - pad.right);
  const x = (t: number, i: number) => pad.left + (t1 === t0 ? (pts.length === 1 ? plotW / 2 : (plotW * i) / (pts.length - 1)) : ((t - t0) / (t1 - t0)) * plotW);
  const y = (v: number) => pad.top + (1 - (v - lo) / (hi - lo)) * (H - pad.top - pad.bottom);
  const xy = pts.map((d, i) => ({ ...d, x: x(d.t, i), y: y(d.v) }));
  const last = xy.at(-1)!;
  const tip = hot === null ? null : xy[hot]!;

  return (
    <div ref={box} className="relative w-full" dir="ltr" data-testid="trend-chart">
      {width > 0 && (
        <svg width={width} height={H} role="img" aria-label={`تطوّر ${s.test.nameAr}: ${s.points.length} قيم، آخرها ${last.p.value}${s.unit ? ` ${s.unit}` : ""}`}>
          {ticks.map((v) => (
            <g key={v}>
              <line x1={pad.left} x2={width - pad.right} y1={y(v)} y2={y(v)} stroke="var(--line-2)" strokeWidth={1} />
              <text x={pad.left - 8} y={y(v)} dy="0.32em" textAnchor="end" fontSize={11} fill="var(--ink-3)">
                {v.toLocaleString("en-US", { maximumFractionDigits: 6 })}
              </text>
            </g>
          ))}
          {range &&
            (
              [
                [range.high, "الحد الأعلى"],
                [range.low, "الحد الأدنى"],
              ] as const
            ).map(([v, name]) =>
              v === null ? null : (
                <g key={name}>
                  <line x1={pad.left} x2={width - pad.right} y1={y(v)} y2={y(v)} stroke="var(--ink-2)" strokeWidth={1.5} strokeDasharray="6 4" />
                  <text x={width - pad.right + 6} y={y(v)} dy="0.32em" fontSize={11} fill="var(--ink-2)">
                    {v.toLocaleString("en-US", { maximumFractionDigits: 6 })}
                  </text>
                  {/* the name sits above its line at the right end, clear of the value axis */}
                  <text x={width - pad.right - 2} y={y(v) - 6} fontSize={11} fill="var(--ink-2)" textAnchor="end">
                    {name}
                  </text>
                </g>
              ),
            )}
          <line x1={pad.left} x2={width - pad.right} y1={H - pad.bottom} y2={H - pad.bottom} stroke="var(--line)" strokeWidth={1} />
          {[xy[0]!, ...(xy.length > 1 ? [last] : [])].map((d, i) => (
            <text key={i} x={d.x} y={H - pad.bottom + 18} fontSize={11} fill="var(--ink-3)" textAnchor={xy.length === 1 ? "middle" : i === 0 ? "start" : "end"}>
              {fmtDate(d.p.at)}
            </text>
          ))}
          {xy.length > 1 && <polyline points={xy.map((d) => `${d.x},${d.y}`).join(" ")} fill="none" stroke="var(--cobalt)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />}
          {xy.map((d, i) => (
            <g key={d.p.orderId + i}>
              <circle cx={d.x} cy={d.y} r={hot === i ? 6 : 4.5} fill={outOfRange(d.p.flag) ? (d.p.flag!.startsWith("CRITICAL") ? "var(--crit)" : "var(--warn)") : "var(--cobalt)"} stroke="var(--paper)" strokeWidth={2} />
              <circle
                cx={d.x}
                cy={d.y}
                r={14}
                fill="transparent"
                tabIndex={0}
                role="button"
                aria-label={`${fmtDate(d.p.at)}: ${d.p.value}${s.unit ? ` ${s.unit}` : ""}${d.p.flag ? `، ${flagLabel[d.p.flag]}` : ""}`}
                onMouseEnter={() => setHot(i)}
                onMouseLeave={() => setHot(null)}
                onFocus={() => setHot(i)}
                onBlur={() => setHot(null)}
                style={{ outline: "none", cursor: "default" }}
              />
            </g>
          ))}
          <text x={last.x + 9} y={last.y} dy="0.32em" fontSize={12} fontWeight={600} fill="var(--ink)">
            {last.p.value}
          </text>
        </svg>
      )}
      {tip && (
        <div
          role="status"
          className="pointer-events-none absolute z-10 min-w-36 -translate-x-1/2 rounded-md border border-line bg-paper px-2.5 py-1.5 text-xs shadow-sm"
          style={{ left: Math.min(Math.max(tip.x, 80), width - 80), top: tip.y > 96 ? tip.y - 88 : tip.y + 16 }}
          dir="rtl"
        >
          <p className="text-ink-3">{fmtDate(tip.p.at)}</p>
          <p className="font-semibold text-ink">
            <bdi dir="ltr">{tip.p.value}</bdi> {s.unit && <bdi dir="ltr">{s.unit}</bdi>}
            {tip.p.flag && <span className="font-normal text-ink-2"> ، {flagLabel[tip.p.flag]}</span>}
          </p>
          {tip.p.refText && (
            <p className="text-ink-3">
              الطبيعي: <bdi dir="ltr">{tip.p.refText}</bdi>
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/** Every value of the series, newest first: the chart's table view, and the whole story for tests that are not numbers. */
export function TrendTable({ s, orderHref }: { s: TrendSeries; orderHref?: (orderId: string) => string }) {
  return (
    <table className="w-full text-sm" data-testid="trend-table">
      <thead>
        <tr className="border-b border-line text-start text-xs text-ink-3">
          <th className="py-1.5 text-start font-normal">التاريخ</th>
          <th className="py-1.5 text-start font-normal">النتيجة</th>
          <th className="hidden py-1.5 text-start font-normal sm:table-cell">الطبيعي</th>
          {orderHref && <th className="hidden py-1.5 text-start font-normal sm:table-cell">الطلب</th>}
        </tr>
      </thead>
      <tbody className="divide-y divide-line-2">
        {[...s.points].reverse().map((p, i) => (
          <tr key={p.orderId + i}>
            <td className="py-1.5 text-ink-2">{fmtDate(p.at)}</td>
            <td className="py-1.5">
              <span className="inline-flex flex-wrap items-center gap-1.5">
                <span>
                  <bdi dir="ltr" className="font-semibold">{p.value}</bdi> {p.unit && <bdi dir="ltr" className="text-xs text-ink-3">{p.unit}</bdi>}
                </span>
                {p.flag && <Tag tone={flagTone[p.flag]}>{flagLabel[p.flag]}</Tag>}
              </span>
            </td>
            <td className="hidden py-1.5 text-ink-2 sm:table-cell">{p.refText ? <bdi dir="ltr">{p.refText}</bdi> : "—"}</td>
            {orderHref && (
              <td className="hidden py-1.5 sm:table-cell">
                <a href={orderHref(p.orderId)} className="font-mono text-xs text-cobalt-ink hover:underline" dir="ltr">
                  {p.orderNo}
                </a>
              </td>
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** A test's chart (when it has two numbers or more) and its table. */
export function TrendDetail({ s, orderHref }: { s: TrendSeries; orderHref?: (orderId: string) => string }) {
  const plotted = s.numeric && s.points.length >= 2;
  const range = sharedRange(s.points);
  return (
    <div className="space-y-3">
      {plotted ? (
        <TrendChart s={s} />
      ) : (
        s.numeric && <p className="text-xs text-ink-3">لسه فيه قيمة واحدة. الرسم بيظهر من أول قيمتين.</p>
      )}
      {plotted && !range && s.points.some((p) => p.refText) && (
        <p className="text-xs text-ink-3">المعدل الطبيعي اختلف بين المرات (ممكن بسبب السن)، فكل قيمة معاها معدّلها في الجدول.</p>
      )}
      <TrendTable s={s} orderHref={orderHref} />
    </div>
  );
}

/** Tests with values for a person: the latest of each, and one opened at a time to see how it moved. */
export function TrendList({ series, orderHref, initial }: { series: TrendSeries[]; orderHref?: (orderId: string) => string; initial?: string }) {
  const key = (s: TrendSeries) => `${s.test.id}|${s.unit ?? ""}`;
  const [open, setOpen] = useState<string | null>(initial ?? null);
  useEffect(() => setOpen(initial ?? null), [initial]);
  if (series.length === 0) return <p className="text-sm text-ink-3">مفيش نتايج طالعة لسه.</p>;
  return (
    <ul className="divide-y divide-line-2" data-testid="trend-list">
      {series.map((s) => {
        const k = key(s);
        const last = s.points.at(-1)!;
        const shown = open === k;
        return (
          <li key={k} className="py-2">
            <button type="button" className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 text-start" aria-expanded={shown} onClick={() => setOpen(shown ? null : k)}>
              <span className="min-w-0 grow basis-40 font-medium">
                {s.test.nameAr}
                {s.unit && (
                  <>
                    {" "}
                    <bdi dir="ltr" className="text-xs font-normal text-ink-3">{s.unit}</bdi>
                  </>
                )}
              </span>
              <span className="inline-flex items-center gap-1.5 text-sm">
                <bdi dir="ltr" className="font-semibold">{last.value}</bdi>
                {last.flag && <Tag tone={flagTone[last.flag]}>{flagLabel[last.flag]}</Tag>}
              </span>
              <span className="text-xs text-ink-3">
                {fmtDate(last.at)} ، {s.points.length === 1 ? "مرة واحدة" : `${s.points.length} مرات`}
              </span>
              <span className="text-xs text-cobalt-ink">{shown ? "اخفي" : "اعرض"}</span>
            </button>
            {shown && (
              <div className="mt-3">
                <TrendDetail s={s} orderHref={orderHref} />
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
