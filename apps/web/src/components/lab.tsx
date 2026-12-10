import type { Cap, Flag } from "@/preview/fixtures";

const capVar: Record<Cap, string> = {
  lavender: "var(--cap-lavender)",
  red: "var(--cap-red)",
  gold: "var(--cap-gold)",
  sky: "var(--cap-sky)",
  grey: "var(--cap-grey)",
  green: "var(--cap-green)",
};

/** A tube seen from above: coloured cap with a white rim. */
export function TubeCap({ cap, size = 14, title }: { cap: Cap; size?: number; title?: string }) {
  return (
    <span
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      className="inline-block shrink-0 rounded-full"
      style={{
        width: size,
        height: size,
        background: capVar[cap],
        boxShadow: `inset 0 0 0 ${Math.max(2, size / 6)}px color-mix(in oklab, ${capVar[cap]} 70%, white)`,
      }}
    />
  );
}

/** Specimen accession: cap colour + barcode-like ID, always LTR. */
export function SpecimenId({ id, cap }: { id: string; cap: Cap }) {
  return (
    <span className="inline-flex items-center gap-2">
      <TubeCap cap={cap} />
      <bdi dir="ltr" className="font-medium tracking-wide text-ink">
        {id}
      </bdi>
    </span>
  );
}

const flagStyle: Record<Flag, { label: string; cls: string }> = {
  N: { label: "طبيعي", cls: "text-ink-3" },
  H: { label: "أعلى", cls: "bg-warn-wash text-warn" },
  L: { label: "أقل", cls: "bg-warn-wash text-warn" },
  HH: { label: "حرج مرتفع", cls: "bg-crit text-white" },
  LL: { label: "حرج منخفض", cls: "bg-crit text-white" },
};

export function ResultFlag({ flag }: { flag: Flag }) {
  const s = flagStyle[flag];
  return <span className={`inline-flex rounded px-1.5 py-0.5 text-xs font-semibold ${s.cls}`}>{s.label}</span>;
}

export function PreviewRibbon() {
  return (
    <div className="bg-ink px-4 py-1.5 text-center text-xs text-white/85">
      معاينة تصميم — كل البيانات في الشاشة دي وهمية، والأزرار لسه مش متوصلة بالسيرفر
    </div>
  );
}

export function Money({ amount, currency = "ج.م" }: { amount: string; currency?: string }) {
  return (
    <span className="whitespace-nowrap">
      <bdi dir="ltr">{amount}</bdi> {currency}
    </span>
  );
}
