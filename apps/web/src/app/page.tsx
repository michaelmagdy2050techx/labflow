import Link from "next/link";
import { Money, PreviewRibbon, TubeCap } from "@/components/lab";
import { plans, stageLabel, type Stage } from "@/preview/fixtures";

const stages = Object.keys(stageLabel) as Stage[];

export default function Landing() {
  return (
    <div className="bg-paper">
      <PreviewRibbon />
      <header className="mx-auto flex max-w-6xl items-center justify-between px-4 py-5 sm:px-6">
        <Logo />
        <nav className="flex items-center gap-1 text-sm sm:gap-4">
          <a href="#plans" className="hidden px-2 py-1 text-ink-2 hover:text-ink sm:inline">الباقات</a>
          <Link href="/admin" className="px-2 py-1 text-ink-2 hover:text-ink">دخول المعامل</Link>
          <a href="#register" className="rounded-md bg-cobalt px-3 py-2 font-medium text-white hover:bg-cobalt-ink">سجّل معملك</a>
        </nav>
      </header>

      <section className="mx-auto max-w-6xl px-4 pb-16 pt-10 sm:px-6 sm:pt-16">
        <h1 className="max-w-3xl text-[2.1rem] font-bold leading-[1.25] tracking-tight sm:text-[3.2rem]">
          كل عينة في معملك، من السحب لحد ما النتيجة توصل للمريض.
        </h1>
        <p className="mt-5 max-w-xl text-lg text-ink-2">
          LabFlow بيشغّل الحجز والزيارات المنزلية والاستلام والنتايج والاعتماد والفواتير في مكان واحد، ولكل معمل موقعه وهويته وبياناته المعزولة.
        </p>
        <div className="mt-8 flex flex-wrap gap-3">
          <a href="#register" className="rounded-md bg-cobalt px-5 py-3 font-medium text-white hover:bg-cobalt-ink">ابدأ تجربة 14 يوم</a>
          <Link href="/admin" className="rounded-md border border-line px-5 py-3 font-medium hover:bg-bench">شوف لوحة المعمل</Link>
        </div>

        <Rack />
      </section>

      <section className="border-y border-line bg-bench">
        <div className="mx-auto grid max-w-6xl gap-x-12 gap-y-10 px-4 py-16 sm:px-6 md:grid-cols-3">
          <Point title="الاعتماد مفصول عن الإدخال" body="اللي بيدخّل النتيجة مش هو اللي بيعتمدها. كل تعديل بعد الاعتماد بيعمل نسخة جديدة من التقرير وبيتسجل مين عمله وليه." />
          <Point title="المعدلات من إعدادات المعمل" body="المعدلات الطبيعية بتتحدد حسب السن والنوع والجهاز، والمعمل بيراجعها ويعتمدها. مفيش أرقام ثابتة جوه البرنامج." />
          <Point title="النتيجة مش بتتبعت في رسالة" body="المريض بيوصله لينك مؤقت، وبيفتحه بكود يوصله على موبايله. محتوى التحليل نفسه عمره ما بيتبعت في واتساب أو SMS." />
        </div>
      </section>

      <section id="plans" className="mx-auto max-w-6xl px-4 py-16 sm:px-6">
        <h2 className="text-2xl font-bold">الباقات</h2>
        <p className="mt-2 text-ink-2">الاشتراك ثابت شهرياً. مفيش نسبة من إيراد المعمل ولا من عدد المرضى.</p>
        <div className="mt-8 grid gap-px overflow-hidden rounded-xl border border-line bg-line md:grid-cols-3">
          {plans.map((p) => (
            <div key={p.name} className={`flex flex-col bg-paper p-6 ${p.featured ? "md:-my-px md:border-t-4 md:border-cobalt" : ""}`}>
              <div className="flex items-baseline justify-between">
                <h3 className="text-lg font-semibold" dir="ltr">{p.name}</h3>
                {p.featured && <span className="text-sm text-cobalt">الأكثر اختياراً</span>}
              </div>
              <p className="mt-1 text-sm text-ink-2">{p.for}</p>
              <p className="mt-5 text-3xl font-bold">
                <Money amount={p.price} />
                <span className="ms-1 text-sm font-normal text-ink-3">{p.period}</span>
              </p>
              <ul className="mt-5 space-y-2 text-sm">
                {p.items.map((i) => (
                  <li key={i} className="flex gap-2">
                    <span aria-hidden className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-cobalt" />
                    {i}
                  </li>
                ))}
              </ul>
              <a href="#register" className={`mt-6 rounded-md px-4 py-2.5 text-center font-medium ${p.featured ? "bg-cobalt text-white hover:bg-cobalt-ink" : "border border-line hover:bg-bench"}`}>
                اختار {p.name}
              </a>
            </div>
          ))}
        </div>
        <p className="mt-3 text-xs text-ink-3">الأسعار هنا للمعاينة بس. الأسعار الحقيقية بيحددها مدير المنصة من لوحة التحكم.</p>
      </section>

      <footer id="register" className="border-t border-line">
        <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-10 text-sm text-ink-2 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <Logo />
          <span>الشروط · سياسة الخصوصية · اتفاقية معالجة البيانات</span>
        </div>
      </footer>
    </div>
  );
}

function Logo() {
  return (
    <span className="flex items-center gap-2 text-lg font-bold" dir="ltr">
      <span className="flex gap-0.5" aria-hidden>
        <TubeCap cap="lavender" size={10} />
        <TubeCap cap="gold" size={10} />
        <TubeCap cap="sky" size={10} />
      </span>
      LabFlow
    </span>
  );
}

function Point({ title, body }: { title: string; body: string }) {
  return (
    <div>
      <h3 className="font-semibold">{title}</h3>
      <p className="mt-2 text-ink-2">{body}</p>
    </div>
  );
}

/** Hero: the specimen journey drawn as a rack with stage stops; one tube travels along it. */
function Rack() {
  return (
    <figure className="mt-14" aria-label="مراحل العينة من الطلب للتسليم">
      <div className="relative rounded-xl border border-line bg-bench px-3 pb-5 pt-10 sm:px-6">
        <div className="absolute inset-x-6 top-[3.1rem] hidden h-0.5 bg-line sm:block" aria-hidden />
        <div className="travel absolute top-[2.45rem] hidden sm:block" aria-hidden>
          <TubeCap cap="gold" size={22} />
        </div>
        <ol className="relative grid grid-cols-3 gap-y-6 sm:grid-cols-6">
          {stages.map((s, i) => (
            <li key={s} className="flex flex-col items-center gap-3 text-center">
              <span className="z-0 h-3 w-3 rounded-full border-2 border-ink-3 bg-paper" aria-hidden />
              <span className="text-xs text-ink-3"><bdi>{i + 1}</bdi></span>
              <span className="text-sm font-medium">{stageLabel[s]}</span>
            </li>
          ))}
        </ol>
      </div>
      <figcaption className="mt-3 text-sm text-ink-3">لون الغطا هو نوع الأنبوبة، وده نفس اللون اللي بيظهر في كل شاشة في البرنامج.</figcaption>
    </figure>
  );
}
