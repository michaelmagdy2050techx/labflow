"use client";

import { Field, Input } from "@/components/ui";

export type Preset = "today" | "yesterday" | "week" | "month" | "lastMonth" | "custom";
export const presets: { key: Preset; label: string }[] = [
  { key: "today", label: "النهارده" },
  { key: "yesterday", label: "امبارح" },
  { key: "week", label: "آخر 7 أيام" },
  { key: "month", label: "الشهر ده" },
  { key: "lastMonth", label: "الشهر اللي فات" },
  { key: "custom", label: "فترة تانية" },
];

/** YYYY-MM-DD of now in the lab's time zone, shifted by whole days. */
export function labDay(timeZone: string, shift = 0) {
  return new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date(Date.now() + shift * 86_400_000));
}
export function rangeOf(p: Preset, tz: string): { from: string; to: string } {
  const today = labDay(tz);
  if (p === "yesterday") return { from: labDay(tz, -1), to: labDay(tz, -1) };
  if (p === "week") return { from: labDay(tz, -6), to: today };
  if (p === "month") return { from: `${today.slice(0, 8)}01`, to: today };
  if (p === "lastMonth") {
    const [y, m] = today.split("-").map(Number) as [number, number];
    const first = new Date(Date.UTC(y, m - 2, 1));
    const last = new Date(Date.UTC(y, m - 1, 0));
    return { from: first.toISOString().slice(0, 10), to: last.toISOString().slice(0, 10) };
  }
  return { from: today, to: today };
}
export const dayLabel = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("ar-EG-u-nu-latn", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

/** Builds a CSV the spreadsheet opens in Arabic; cells that look like formulas are neutralised. */
export function downloadCsv(name: string, rows: (string | number | null)[][]) {
  const cell = (v: string | number | null) => {
    let s = v === null ? "" : String(v);
    if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const blob = new Blob([`﻿${rows.map((r) => r.map(cell).join(",")).join("\r\n")}`], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** The period buttons (today, yesterday, last 7 days, this month, last month, another period) with their date fields. */
export function PeriodPicker(p: { preset: Preset; setPreset: (v: Preset) => void; custom: { from: string; to: string }; setCustom: (v: { from: string; to: string }) => void; badRange: boolean }) {
  return (
    <div className="flex flex-wrap items-end gap-2">
      <div className="flex flex-wrap gap-1" role="group" aria-label="الفترة">
        {presets.map((x) => (
          <button
            key={x.key}
            type="button"
            aria-pressed={p.preset === x.key}
            onClick={() => p.setPreset(x.key)}
            className={`rounded-md border px-3 py-1.5 text-sm ${p.preset === x.key ? "border-cobalt bg-cobalt text-white" : "border-line bg-paper hover:bg-bench"}`}
          >
            {x.label}
          </button>
        ))}
      </div>
      {p.preset === "custom" && (
        <div className="flex items-end gap-2">
          <div className="w-40">
            <Field label="من">
              <Input type="date" ltr value={p.custom.from} onChange={(e) => p.setCustom({ ...p.custom, from: e.target.value })} />
            </Field>
          </div>
          <div className="w-40">
            <Field label="لحد">
              <Input type="date" ltr value={p.custom.to} onChange={(e) => p.setCustom({ ...p.custom, to: e.target.value })} invalid={p.badRange} />
            </Field>
          </div>
        </div>
      )}
    </div>
  );
}
