import Link from "next/link";
import { AdminShell } from "@/components/admin-shell";
import { SpecimenId, TubeCap } from "@/components/lab";
import { capLabel, criticalAlerts, homeVisits, kpis, pipeline, stageLabel, type Cap, type Stage } from "@/preview/fixtures";

export const metadata = { title: "النهارده" };

const stages = Object.keys(stageLabel) as Stage[];

export default function AdminToday() {
  return (
    <AdminShell active="النهارده">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold">النهارده</h1>
          <p className="text-sm text-ink-2">الفرع الرئيسي، الخميس 10 ديسمبر</p>
        </div>
        <div className="flex gap-2">
          <button className="rounded-md border border-line bg-paper px-3 py-2 text-sm font-medium hover:bg-bench">استلام عينة</button>
          <button className="rounded-md bg-cobalt px-3 py-2 text-sm font-medium text-white hover:bg-cobalt-ink">طلب جديد</button>
        </div>
      </div>

      {criticalAlerts.length > 0 && (
        <section aria-labelledby="crit" className="mt-6 rounded-lg border border-crit/40 bg-crit-wash">
          <h2 id="crit" className="border-b border-crit/20 px-4 py-2.5 text-sm font-semibold text-crit">
            نتايج حرجة محتاجة تبليغ الطبيب ({criticalAlerts.length})
          </h2>
          <ul>
            {criticalAlerts.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-crit/10 px-4 py-3 first:border-t-0">
                <SpecimenId id={a.id} cap={a.cap} />
                <span className="font-medium">{a.patient}</span>
                <span>{a.test} <b className="text-crit"><bdi dir="ltr">{a.value} {a.unit}</bdi></b></span>
                <span className="text-sm text-ink-2">{a.since}</span>
                <button className="ms-auto rounded-md bg-crit px-3 py-1.5 text-sm font-medium text-white">سجّل التبليغ</button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <dl className="mt-6 grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-line bg-line lg:grid-cols-4">
        {kpis.map((k) => (
          <div key={k.label} className="bg-paper px-4 py-4">
            <dt className="text-sm text-ink-2">{k.label}</dt>
            <dd className="mt-1 text-2xl font-bold"><bdi>{k.value}</bdi></dd>
            <dd className="text-xs text-ink-3">{k.hint}</dd>
          </div>
        ))}
      </dl>

      <section aria-labelledby="rack" className="mt-6 rounded-lg border border-line bg-paper">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
          <h2 id="rack" className="font-semibold">العينات حسب المرحلة</h2>
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-2">
            {(Object.keys(capLabel) as Cap[]).map((c) => (
              <li key={c} className="flex items-center gap-1.5"><TubeCap cap={c} size={10} />{capLabel[c]}</li>
            ))}
          </ul>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6">
          {stages.map((s) => (
            <div key={s} className="border-b border-e border-line-2 px-4 py-4 last:border-e-0">
              <div className="flex items-baseline justify-between">
                <span className="text-sm text-ink-2">{stageLabel[s]}</span>
                <span className="text-lg font-bold"><bdi>{pipeline[s].length}</bdi></span>
              </div>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {pipeline[s].map((c, i) => <TubeCap key={i} cap={c} size={16} />)}
              </div>
            </div>
          ))}
        </div>
      </section>

      <div className="mt-6 grid gap-6 xl:grid-cols-[2fr_1fr]">
        <section aria-labelledby="visits" className="rounded-lg border border-line bg-paper">
          <div className="flex items-center justify-between border-b border-line px-4 py-3">
            <h2 id="visits" className="font-semibold">الزيارات المنزلية الجاية</h2>
            <Link href="/admin" className="text-sm text-cobalt hover:underline">لوحة التوزيع</Link>
          </div>
          <table className="w-full text-sm">
            <thead className="text-start text-xs text-ink-3">
              <tr><th className="px-4 py-2 text-start font-normal">الميعاد</th><th className="px-4 py-2 text-start font-normal">المنطقة</th><th className="px-4 py-2 text-start font-normal">المندوب</th><th className="px-4 py-2 text-start font-normal">الحالة</th></tr>
            </thead>
            <tbody>
              {homeVisits.map((v) => (
                <tr key={v.time} className="border-t border-line-2">
                  <td className="px-4 py-2.5 font-medium"><bdi>{v.time}</bdi></td>
                  <td className="px-4 py-2.5">{v.area}</td>
                  <td className="px-4 py-2.5 text-ink-2">{v.collector}</td>
                  <td className="px-4 py-2.5"><VisitStatus s={v.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <section aria-labelledby="cash" className="rounded-lg border border-line bg-paper">
          <h2 id="cash" className="border-b border-line px-4 py-3 font-semibold">خزنة الوردية</h2>
          <dl className="divide-y divide-line-2 text-sm">
            <Row k="مفتوحة من" v="08:00 — موظف استقبال تجريبي" />
            <Row k="نقدي" v="18,420.00 ج.م" />
            <Row k="كارت ومحافظ" v="9,860.00 ج.م" />
            <Row k="مرتجعات" v="−240.00 ج.م" />
          </dl>
          <div className="px-4 py-3">
            <button className="w-full rounded-md border border-line px-3 py-2 text-sm font-medium hover:bg-bench">قفل الوردية</button>
          </div>
        </section>
      </div>
    </AdminShell>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex justify-between px-4 py-2.5">
      <dt className="text-ink-2">{k}</dt>
      <dd className="font-medium"><bdi>{v}</bdi></dd>
    </div>
  );
}

function VisitStatus({ s }: { s: string }) {
  const cls = s === "محتاج تعيين" ? "bg-crit-wash text-crit" : s.startsWith("متأخر") ? "bg-warn-wash text-warn" : s === "وصل" ? "bg-ok-wash text-ok" : "bg-cobalt-wash text-cobalt-ink";
  return <span className={`rounded px-2 py-0.5 text-xs font-medium ${cls}`}>{s}</span>;
}
