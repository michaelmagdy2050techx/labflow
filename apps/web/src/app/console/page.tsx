import { PreviewRibbon, TubeCap } from "@/components/lab";
import { pendingRegistrations, tenants } from "@/preview/fixtures";

export const metadata = { title: "لوحة المنصة" };

const statusStyle: Record<string, { label: string; cls: string }> = {
  ACTIVE: { label: "نشط", cls: "bg-ok-wash text-ok" },
  TRIALING: { label: "تجربة", cls: "bg-cobalt-wash text-cobalt-ink" },
  PAST_DUE: { label: "متأخر في الدفع", cls: "bg-warn-wash text-warn" },
  SUSPENDED: { label: "موقوف", cls: "bg-crit-wash text-crit" },
};

export default function Console() {
  return (
    <div className="min-h-dvh">
      <PreviewRibbon />
      <header className="border-b border-line bg-ink text-white">
        <div className="mx-auto flex max-w-6xl items-center gap-6 px-4 py-3 text-sm sm:px-6">
          <span className="flex items-center gap-2 font-bold" dir="ltr"><TubeCap cap="lavender" size={10} />LabFlow Console</span>
          <nav className="flex gap-4 text-white/70">
            <a className="text-white" href="#">المعامل</a><a href="#">الباقات</a><a href="#">الفواتير</a><a href="#">السجل</a>
          </nav>
          <span className="ms-auto text-xs text-white/60">MFA مفعّل</span>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6">
        <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-line bg-line md:grid-cols-4">
          {[["MRR", "184,300 ج.م"], ["معامل نشطة", "46"], ["في التجربة", "9"], ["Churn آخر 30 يوم", "2.1%"]].map(([k, v]) => (
            <div key={k} className="bg-paper px-4 py-4"><dt className="text-sm text-ink-2">{k}</dt><dd className="mt-1 text-2xl font-bold"><bdi>{v}</bdi></dd></div>
          ))}
        </dl>

        <section className="mt-6 rounded-lg border border-line bg-paper">
          <h2 className="border-b border-line px-4 py-3 font-semibold">طلبات تسجيل مستنية المراجعة</h2>
          <ul>
            {pendingRegistrations.map((r) => (
              <li key={r.lab} className="flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-line-2 px-4 py-3 first:border-t-0">
                <span className="font-medium">{r.lab}</span>
                <span className="text-sm text-ink-2">{r.city}</span>
                <span className="text-sm" dir="ltr">{r.plan}</span>
                <span className="text-sm text-ink-3">{r.submitted}</span>
                <span className="ms-auto flex gap-2">
                  <button className="rounded-md border border-line px-3 py-1.5 text-sm hover:bg-bench">مراجعة المستندات</button>
                  <button className="rounded-md bg-cobalt px-3 py-1.5 text-sm font-medium text-white hover:bg-cobalt-ink">قبول</button>
                </span>
              </li>
            ))}
          </ul>
        </section>

        <section className="mt-6 overflow-x-auto rounded-lg border border-line bg-paper">
          <table className="w-full min-w-[760px] text-sm">
            <caption className="border-b border-line px-4 py-3 text-start font-semibold">المعامل</caption>
            <thead className="text-xs text-ink-3">
              <tr>{["المعمل", "الدومين", "الباقة", "الحالة", "فروع", "طلبات الشهر", "التجديد", ""].map((h) => <th key={h} className="px-4 py-2 text-start font-normal">{h}</th>)}</tr>
            </thead>
            <tbody>
              {tenants.map((t) => {
                const st = statusStyle[t.status]!;
                return (
                  <tr key={t.host} className="border-t border-line-2">
                    <td className="px-4 py-2.5 font-medium">{t.name}</td>
                    <td className="px-4 py-2.5 text-ink-2"><bdi dir="ltr">{t.host}</bdi></td>
                    <td className="px-4 py-2.5" dir="ltr">{t.plan}</td>
                    <td className="px-4 py-2.5"><span className={`rounded px-2 py-0.5 text-xs font-medium ${st.cls}`}>{st.label}</span></td>
                    <td className="px-4 py-2.5"><bdi>{t.branches}</bdi></td>
                    <td className="px-4 py-2.5"><bdi>{t.orders}</bdi></td>
                    <td className="px-4 py-2.5 text-ink-2"><bdi>{t.renews}</bdi></td>
                    <td className="px-4 py-2.5"><a href="#" className="text-cobalt hover:underline">التفاصيل</a></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="border-t border-line px-4 py-2.5 text-xs text-ink-3">موظفين المنصة مش بيشوفوا بيانات مرضى. الدخول لحساب معمل بيبقى مؤقت ومسجّل وبيظهر للمعمل.</p>
        </section>
      </main>
    </div>
  );
}
