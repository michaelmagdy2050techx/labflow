import { Money, PreviewRibbon } from "@/components/lab";
import { bookableTests, fullSlots, previewTenant, slots } from "@/preview/fixtures";

export const metadata = { title: "احجز تحليل" };

/** Tenant public booking. Branding comes from tenant settings (here: preview fixture), applied via --brand. */
export default function Book() {
  const selected = new Set([bookableTests[0]!.name, bookableTests[1]!.name]);
  return (
    <div style={{ ["--brand" as string]: previewTenant.brandColor }} className="min-h-dvh bg-bench">
      <PreviewRibbon />
      <header className="bg-brand text-white">
        <div className="mx-auto flex max-w-lg items-center justify-between px-4 py-4">
          <span className="text-lg font-bold">{previewTenant.name}</span>
          <a href="#" className="text-sm text-white/85 hover:text-white">نتايجي</a>
        </div>
      </header>

      <main className="mx-auto max-w-lg px-4 pb-32 pt-5">
        <ol className="flex gap-2 text-xs" aria-label="خطوات الحجز">
          {["التحاليل", "المكان والميعاد", "بياناتك", "التأكيد"].map((s, i) => (
            <li key={s} className={`flex-1 border-t-4 pt-1.5 ${i < 2 ? "border-brand font-medium" : "border-line text-ink-3"}`}>{s}</li>
          ))}
        </ol>

        <h1 className="mt-6 text-xl font-bold">اختار التحاليل</h1>
        <input placeholder="ابحث عن تحليل" className="mt-3 w-full rounded-lg border border-line bg-paper px-3 py-2.5" />
        <ul className="mt-3 divide-y divide-line-2 overflow-hidden rounded-lg border border-line bg-paper">
          {bookableTests.map((t) => {
            const on = selected.has(t.name);
            return (
              <li key={t.name}>
                <label className="flex cursor-pointer items-center gap-3 px-4 py-3">
                  <input type="checkbox" defaultChecked={on} className="h-5 w-5 accent-[var(--brand)]" />
                  <span className="flex-1">
                    <span className="block font-medium">{t.name}</span>
                    <span className="text-xs text-ink-2">{t.prep}، النتيجة {t.tat}</span>
                  </span>
                  <span className="text-sm font-semibold"><Money amount={t.price} /></span>
                </label>
              </li>
            );
          })}
        </ul>

        <h2 className="mt-8 text-lg font-bold">فين؟</h2>
        <div className="mt-3 grid grid-cols-2 gap-2">
          <label className="rounded-lg border-2 border-brand bg-paper px-3 py-3">
            <input type="radio" name="where" defaultChecked className="sr-only" />
            <span className="block font-medium">زيارة منزلية</span>
            <span className="text-xs text-ink-2">رسوم الزيارة حسب منطقتك</span>
          </label>
          <label className="rounded-lg border border-line bg-paper px-3 py-3">
            <input type="radio" name="where" className="sr-only" />
            <span className="block font-medium">في الفرع</span>
            <span className="text-xs text-ink-2">{previewTenant.branches.length} فروع</span>
          </label>
        </div>

        <h2 className="mt-8 text-lg font-bold">إمتى؟ <span className="text-sm font-normal text-ink-2">بكرة، الجمعة 11 ديسمبر</span></h2>
        <div className="mt-3 grid grid-cols-4 gap-2">
          {slots.map((s) => {
            const full = fullSlots.has(s);
            const on = s === "08:30";
            return (
              <button key={s} disabled={full}
                className={`rounded-md border py-2 text-sm font-medium ${on ? "border-brand bg-brand text-white" : full ? "border-line-2 text-ink-3 line-through" : "border-line bg-paper hover:border-brand"}`}>
                <bdi>{s}</bdi>
              </button>
            );
          })}
        </div>
        <p className="mt-2 text-xs text-ink-3">المواعيد المشطوبة اتحجزت. التحاليل اللي محتاجة صيام بنقترحلها مواعيد الصبح.</p>
      </main>

      <div className="fixed inset-x-0 bottom-0 border-t border-line bg-paper">
        <div className="mx-auto flex max-w-lg items-center justify-between gap-4 px-4 py-3">
          <div className="text-sm">
            <span className="text-ink-2">تحليلين + زيارة</span>
            <p className="text-lg font-bold"><Money amount="290.00" /></p>
          </div>
          <button className="rounded-lg bg-brand px-6 py-3 font-semibold text-white">كمّل</button>
        </div>
      </div>
    </div>
  );
}
