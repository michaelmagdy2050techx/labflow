import { AdminShell } from "@/components/admin-shell";
import { ResultFlag, SpecimenId } from "@/components/lab";
import { worklist } from "@/preview/fixtures";

export const metadata = { title: "إدخال النتايج" };

export default function ResultEntry() {
  const { specimen: s, rows } = worklist;
  const critical = rows.some((r) => r.flag === "HH" || r.flag === "LL");
  return (
    <AdminShell active="إدخال النتايج">
      <div className="flex flex-wrap items-center gap-x-8 gap-y-3 rounded-lg border border-line bg-paper px-4 py-4">
        <SpecimenId id={s.id} cap={s.cap} />
        <div>
          <p className="font-semibold">{s.patient}</p>
          <p className="text-sm text-ink-2">{s.sex}، {s.age}، {s.fasting}</p>
        </div>
        <p className="text-sm text-ink-2">{s.branch}<br />اتستلم <bdi>{s.received}</bdi></p>
        <div className="ms-auto flex gap-2 text-sm">
          <button className="rounded-md border border-line px-3 py-2 hover:bg-bench">العينة السابقة</button>
          <button className="rounded-md border border-line px-3 py-2 hover:bg-bench">العينة التالية</button>
        </div>
      </div>

      <section className="mt-5 overflow-x-auto rounded-lg border border-line bg-paper">
        <table className="w-full min-w-[720px] text-sm">
          <caption className="border-b border-line px-4 py-3 text-start font-semibold">كيمياء — جهاز Chem-A</caption>
          <thead className="text-xs text-ink-3">
            <tr>
              <th className="px-4 py-2 text-start font-normal">التحليل</th>
              <th className="w-40 px-4 py-2 text-start font-normal">النتيجة</th>
              <th className="px-4 py-2 text-start font-normal">الوحدة</th>
              <th className="px-4 py-2 text-start font-normal">المعدل الطبيعي</th>
              <th className="px-4 py-2 text-start font-normal">الحالة</th>
              <th className="px-4 py-2 text-start font-normal">السابقة</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const crit = r.flag === "HH" || r.flag === "LL";
              return (
                <tr key={r.code} className={`border-t border-line-2 ${crit ? "bg-crit-wash" : ""}`}>
                  <td className="px-4 py-2">
                    <span className="font-medium">{r.name}</span>{" "}
                    <bdi dir="ltr" className="text-xs text-ink-3">{r.code}</bdi>
                  </td>
                  <td className="px-4 py-2">
                    <label className="sr-only" htmlFor={`v-${r.code}`}>نتيجة {r.name}</label>
                    <input id={`v-${r.code}`} dir="ltr" inputMode="decimal" defaultValue={r.value} placeholder="—"
                      className={`w-full rounded-md border px-2 py-1.5 text-end font-semibold ${crit ? "border-crit text-crit" : r.flag !== "N" ? "border-warn text-warn" : "border-line"} bg-paper`} />
                  </td>
                  <td className="px-4 py-2 text-ink-2"><bdi dir="ltr">{r.unit}</bdi></td>
                  <td className="px-4 py-2 text-ink-2"><bdi dir="ltr">{r.range}</bdi></td>
                  <td className="px-4 py-2">{r.value ? <ResultFlag flag={r.flag} /> : <span className="text-xs text-ink-3">ناقصة</span>}</td>
                  <td className="px-4 py-2 text-ink-3"><bdi dir="ltr">{r.previous}</bdi></td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="border-t border-line px-4 py-2.5 text-xs text-ink-3">{worklist.rangeNote}</p>
      </section>

      {critical && (
        <p className="mt-4 rounded-md border border-crit/40 bg-crit-wash px-4 py-3 text-sm text-crit">
          فيه نتيجة حرجة. لازم يتسجل تبليغ الطبيب (مين اتبلغ، وإمتى، وإزاي) قبل ما الطلب يروح للاعتماد.
        </p>
      )}

      <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
        <label className="flex items-center gap-2 text-sm text-ink-2">
          <input type="checkbox" className="h-4 w-4 accent-[var(--cobalt)]" /> إعادة التشغيل للتأكيد
        </label>
        <div className="flex gap-2">
          <button className="rounded-md border border-line bg-paper px-4 py-2 text-sm font-medium hover:bg-bench">حفظ كمسودة</button>
          <button className="rounded-md bg-cobalt px-4 py-2 text-sm font-medium text-white hover:bg-cobalt-ink">إرسال للمراجعة</button>
        </div>
      </div>
    </AdminShell>
  );
}
