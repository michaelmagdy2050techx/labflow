import Link from "next/link";
import { PreviewRibbon, TubeCap } from "@/components/lab";
import { previewTenant } from "@/preview/fixtures";

const nav: { group: string; items: { href: string; label: string; count?: number }[] }[] = [
  { group: "التشغيل", items: [
    { href: "/admin", label: "النهارده" },
    { href: "/admin", label: "الطلبات" },
    { href: "/admin", label: "استلام العينات", count: 23 },
    { href: "/admin/results", label: "إدخال النتايج" },
    { href: "/admin", label: "الاعتماد", count: 31 },
    { href: "/admin", label: "الزيارات المنزلية" },
  ] },
  { group: "المرضى والأطباء", items: [
    { href: "/admin", label: "المرضى" },
    { href: "/admin", label: "الأطباء" },
  ] },
  { group: "الإدارة", items: [
    { href: "/admin", label: "الحسابات والخزنة" },
    { href: "/admin", label: "المخزون" },
    { href: "/admin", label: "التحاليل والأسعار" },
    { href: "/admin", label: "الفريق والصلاحيات" },
    { href: "/admin", label: "الإعدادات" },
  ] },
];

export function AdminShell({ active, children }: { active: string; children: React.ReactNode }) {
  return (
    <div className="min-h-dvh">
      <PreviewRibbon />
      <div className="flex">
        <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col border-e border-line bg-paper lg:flex">
          <div className="border-b border-line px-5 py-4">
            <div className="flex items-center gap-2 font-semibold">
              <span className="h-6 w-6 rounded-md" style={{ background: previewTenant.brandColor }} aria-hidden />
              {previewTenant.name}
            </div>
            <label className="mt-3 block text-xs text-ink-3" htmlFor="branch">الفرع</label>
            <select id="branch" className="mt-1 w-full rounded-md border border-line bg-paper px-2 py-1.5 text-sm">
              {previewTenant.branches.map((b) => <option key={b}>{b}</option>)}
            </select>
          </div>
          <nav className="flex-1 overflow-y-auto px-3 py-4 text-sm">
            {nav.map((g) => (
              <div key={g.group} className="mb-5">
                <p className="px-2 pb-1 text-xs text-ink-3">{g.group}</p>
                {g.items.map((i) => {
                  const on = i.label === active;
                  return (
                    <Link key={i.label} href={i.href} aria-current={on ? "page" : undefined}
                      className={`flex items-center justify-between rounded-md px-2 py-1.5 ${on ? "bg-cobalt-wash font-medium text-cobalt-ink" : "text-ink-2 hover:bg-bench hover:text-ink"}`}>
                      {i.label}
                      {i.count !== undefined && <span className="text-xs text-ink-3"><bdi>{i.count}</bdi></span>}
                    </Link>
                  );
                })}
              </div>
            ))}
          </nav>
          <div className="flex items-center gap-2 border-t border-line px-5 py-3 text-xs text-ink-3" dir="ltr">
            <TubeCap cap="lavender" size={8} /> LabFlow
          </div>
        </aside>
        <div className="min-w-0 flex-1">
          <header className="flex items-center justify-between gap-3 border-b border-line bg-paper px-4 py-3 sm:px-6">
            <label className="relative w-full max-w-md">
              <span className="sr-only">بحث</span>
              <input placeholder="ابحث باسم المريض أو الموبايل أو رقم العينة" className="w-full rounded-md border border-line bg-bench px-3 py-2 text-sm placeholder:text-ink-3" />
            </label>
            <div className="flex shrink-0 items-center gap-3 text-sm">
              <span className="hidden text-ink-2 sm:inline">د. مستخدم تجريبي</span>
              <span className="grid h-8 w-8 place-items-center rounded-full bg-cobalt-wash text-xs font-semibold text-cobalt-ink">م ت</span>
            </div>
          </header>
          <main className="px-4 py-6 sm:px-6">{children}</main>
        </div>
      </div>
    </div>
  );
}
