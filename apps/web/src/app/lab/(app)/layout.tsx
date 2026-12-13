"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, type ReactNode } from "react";
import { TubeCap } from "@/components/lab";
import { ApiError } from "@/lib/api";
import { LabCtx, labApi } from "../context";
import { usePublicLab } from "../lab-name";
import { can, type CriticalSummary, daysLeft, fmtDate, type LabContext, waited } from "../model";

const INACTIVE = new Set(["SUSPENDED", "CANCELLED", "PENDING_DELETION"]);

/** Only pages that exist. Each shows when the user holds its permission somewhere; the API re-checks. */
/** `permission`: any of them; `module`: only when the lab's plan includes it. */
const nav: { href: string; label: string; permission?: string | string[]; module?: string; collector?: boolean; whileSuspended?: boolean }[] = [
  { href: "/", label: "الرئيسية", whileSuspended: true },
  { href: "/patients", label: "المرضى", permission: "patients.read" },
  { href: "/portal-links", label: "ربط حسابات المرضى", permission: "patients.update", module: "module.online_booking" },
  { href: "/my-visits", label: "زياراتي", collector: true },
  { href: "/appointments", label: "المواعيد", permission: ["appointments.view", "appointments.create", "appointments.manage"] },
  { href: "/home-visits", label: "الزيارات المنزلية", permission: ["homevisits.dispatch", "homevisits.configure"], module: "module.home_collection" },
  { href: "/orders", label: "الطلبات", permission: "orders.read" },
  { href: "/doctors", label: "الأطباء", permission: ["doctors.read", "doctors.manage", "doctors.stats", "doctors.contracts.read", "doctors.contracts.manage", "finance.expenses.approve"] },
  { href: "/specimens", label: "العينات", permission: "specimens.read" },
  { href: "/worklist", label: "شغل المعمل", permission: "results.read" },
  { href: "/critical", label: "النتايج الحرجة", permission: "results.read" },
  { href: "/cash", label: "الخزنة", permission: "finance.cash" },
  { href: "/refunds", label: "الاسترداد", permission: "finance.refunds.request" },
  { href: "/expenses", label: "المصروفات", permission: "finance.expenses.submit" },
  { href: "/suppliers", label: "الموردين", permission: ["finance.suppliers", "inventory.suppliers"] },
  { href: "/inventory", label: "المخزون", permission: "inventory.view", module: "module.inventory" },
  { href: "/purchase-orders", label: "أوامر الشراء", permission: ["inventory.purchase", "inventory.purchase.approve"], module: "module.inventory" },
  { href: "/finance", label: "التقارير المالية", permission: "finance.view" },
  { href: "/discounts", label: "الخصومات", permission: ["catalog.discounts", "finance.view"] },
  { href: "/catalog", label: "التحاليل والأسعار", permission: "catalog.read" },
  { href: "/branches", label: "الفروع", permission: "branches.read" },
  { href: "/staff", label: "الموظفين", permission: "employees.read" },
  { href: "/roles", label: "الأدوار والصلاحيات", permission: "employees.read" },
  { href: "/branding", label: "شكل المعمل", permission: "settings.branding" },
  { href: "/privacy-policy", label: "سياسة الخصوصية", permission: ["settings.manage", "patients.consents"] },
  { href: "/subscription", label: "الاشتراك", permission: "billing.manage", whileSuspended: true },
];

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0])
    .join(" ");

export default function LabShell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const qc = useQueryClient();
  // Seen from the browser, lab routes have no /lab prefix (the host router adds it).
  const path = usePathname().replace(/^\/lab(?=\/|$)/, "") || "/";
  const ctx = useQuery({ queryKey: ["context"], queryFn: () => labApi.get<LabContext>("/v1/me/context") });

  const signedOut = ctx.error instanceof ApiError && ctx.error.status === 401;
  useEffect(() => {
    if (signedOut) router.replace("/login");
  }, [signedOut, router]);
  // The section list is longer than the screen: bring the current section into view inside its own list
  // (the sidebar scrolls up and down, the phone bar sideways) without moving the page.
  const navReady = ctx.isSuccess;
  useEffect(() => {
    if (!navReady) return;
    for (const el of document.querySelectorAll<HTMLElement>('nav[data-sections] [aria-current="page"]')) {
      const list = el.parentElement!;
      const box = list.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      if (box.width === 0) continue; // hidden at this screen size
      if (r.top < box.top || r.bottom > box.bottom) list.scrollTop += r.top - box.top - (box.height - r.height) / 2;
      if (r.left < box.left || r.right > box.right) list.scrollLeft += r.left - box.left - (box.width - r.width) / 2;
    }
  }, [path, navReady]);

  if (ctx.isPending || signedOut) return <p className="grid min-h-dvh place-items-center text-sm text-ink-3">جاري التحميل…</p>;
  if (ctx.isError) {
    return (
      <p role="alert" className="grid min-h-dvh place-items-center px-4 text-center text-sm text-crit">
        {ctx.error instanceof ApiError && ctx.error.status === 404 ? "مفيش معمل على العنوان ده." : "مش قادرين نوصل للسيرفر. حدّث الصفحة."}
      </p>
    );
  }

  const c = ctx.data;
  const suspended = INACTIVE.has(c.lab.status);
  const allowed = (p: string | string[] | undefined) => !p || [p].flat().some((k) => can(c.access, k));
  const items = nav.filter((n) => (n.collector ? c.collector : allowed(n.permission)) && (!n.module || c.modules.includes(n.module)) && (!suspended || n.whileSuspended));
  const active = (href: string) => (href === "/" ? path === "/" : path === href || path.startsWith(`${href}/`));

  const logout = async () => {
    await labApi.post("/v1/auth/staff/logout").catch(() => undefined);
    qc.clear();
    router.replace("/login");
  };

  const links = (cls: string) =>
    items.map((n) => (
      <Link key={n.href} href={n.href} aria-current={active(n.href) ? "page" : undefined} className={cls}>
        {n.label}
        {n.href === "/critical" && <CriticalCount />}
      </Link>
    ));

  return (
    <LabCtx.Provider value={c}>
      <div className="flex min-h-dvh">
        <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col border-e border-line bg-paper lg:flex">
          <div className="border-b border-line px-5 py-4">
            <SideLogo />
            <p className="font-semibold">{c.lab.nameAr}</p>
            <p className="mt-0.5 text-xs text-ink-3">
              {c.branches.length === 1 ? c.branches[0]!.nameAr : `${c.branches.filter((b) => b.isActive).length} فروع`}
            </p>
          </div>
          <nav aria-label="أقسام المعمل" data-sections className="flex flex-1 flex-col gap-0.5 overflow-y-auto px-3 py-4 text-sm">
            {links(
              "rounded-md px-2 py-1.5 text-ink-2 hover:bg-bench hover:text-ink aria-[current=page]:bg-cobalt-wash aria-[current=page]:font-medium aria-[current=page]:text-cobalt-ink",
            )}
          </nav>
          <div className="flex items-center gap-2 border-t border-line px-5 py-3 text-xs text-ink-3" dir="ltr">
            <TubeCap cap="lavender" size={8} /> LabFlow
          </div>
        </aside>

        <div className="min-w-0 flex-1">
          <header className="border-b border-line bg-paper">
            <div className="flex items-center gap-3 px-4 py-3 sm:px-6">
              <p className="font-semibold lg:hidden">{c.lab.nameAr}</p>
              <div className="ms-auto flex items-center gap-3 text-sm">
                <span className="hidden text-ink-2 sm:inline">{c.user.fullNameAr}</span>
                <span aria-hidden className="grid size-8 place-items-center rounded-full bg-cobalt-wash text-xs font-semibold text-cobalt-ink">
                  {initials(c.user.fullNameAr)}
                </span>
                <button onClick={logout} className="rounded-md border border-line px-2.5 py-1 text-xs text-ink-2 hover:bg-bench hover:text-ink">
                  خروج
                </button>
              </div>
            </div>
            <nav aria-label="أقسام المعمل" data-sections className="flex gap-1 overflow-x-auto px-4 pb-2 text-sm lg:hidden">
              {links("shrink-0 rounded-md px-2.5 py-1 text-ink-2 aria-[current=page]:bg-cobalt-wash aria-[current=page]:font-medium aria-[current=page]:text-cobalt-ink")}
            </nav>
          </header>
          <StatusBanner c={c} suspended={suspended} />
          {!suspended && can(c.access, "results.read") && path !== "/critical" && <CriticalBanner />}
          <main className="px-4 py-6 sm:px-6">{children}</main>
        </div>
      </div>
    </LabCtx.Provider>
  );
}

function StatusBanner({ c, suspended }: { c: LabContext; suspended: boolean }) {
  const billing = can(c.access, "billing.manage");
  if (suspended) {
    return (
      <div role="alert" className="border-b border-crit/30 bg-crit-wash px-4 py-3 text-sm text-crit sm:px-6">
        <b>المعمل موقوف دلوقتي.</b>{" "}
        {c.subscription?.status === "EXPIRED" || c.lab.suspensionReason === "auto:trial_expired"
          ? "فترة التجربة خلصت من غير اشتراك."
          : c.lab.suspensionReason?.startsWith("auto:")
            ? "فيه فاتورة اشتراك مدفوعتش."
            : "اتوقف من إدارة المنصة."}{" "}
        {billing ? (
          <Link href="/subscription" className="font-medium underline">
            شوف الاشتراك
          </Link>
        ) : (
          "كلّم صاحب المعمل."
        )}{" "}
        البيانات محفوظة ومحدش يقدر يوصلها غيركم.
      </div>
    );
  }
  const s = c.subscription;
  if (s?.status === "TRIALING") {
    const d = daysLeft(s.trialEndsAt);
    if (d !== null && d <= 7) {
      return (
        <div role="status" className="border-b border-warn/30 bg-warn-wash px-4 py-2.5 text-sm text-warn sm:px-6">
          فترة التجربة بتخلص {d <= 0 ? "النهارده" : `بعد ${d} ${d === 1 ? "يوم" : "أيام"}`} ({fmtDate(s.trialEndsAt)}).
          {billing && (
            <>
              {" "}
              <Link href="/subscription" className="font-medium underline">
                تفاصيل الاشتراك
              </Link>
            </>
          )}
        </div>
      );
    }
  }
  if (s && (s.status === "PAST_DUE" || s.status === "GRACE")) {
    return (
      <div role="status" className="border-b border-warn/30 bg-warn-wash px-4 py-2.5 text-sm text-warn sm:px-6">
        فيه فاتورة اشتراك متأخرة{s.graceEndsAt ? `، والمعمل هيتوقف يوم ${fmtDate(s.graceEndsAt)} لو متدفعتش` : ""}.
        {billing && (
          <>
            {" "}
            <Link href="/subscription" className="font-medium underline">
              شوف الاشتراك
            </Link>
          </>
        )}
      </div>
    );
  }
  return null;
}

/** Critical values waiting for someone to be told, for the menu and the banner; one shared, polled query. */
function useCriticalSummary() {
  return useQuery({
    queryKey: ["critical-summary"],
    queryFn: () => labApi.get<CriticalSummary>("/v1/critical-results/summary"),
    refetchInterval: 60_000,
    refetchIntervalInBackground: true,
  });
}

function CriticalCount() {
  const q = useCriticalSummary();
  if (!q.data?.open) return null;
  return (
    <span className={`ms-1.5 rounded-full px-1.5 text-xs font-semibold ${q.data.overdue ? "bg-crit text-white" : "bg-crit-wash text-crit"}`} data-testid="critical-count">
      {q.data.open}
    </span>
  );
}

/** On every page until each critical value has been told: how many, and whether any waited too long. */
function CriticalBanner() {
  const q = useCriticalSummary();
  const s = q.data;
  if (!s?.open) return null;
  return (
    <div role={s.overdue ? "alert" : "status"} className="border-b border-crit/30 bg-crit-wash px-4 py-2.5 text-sm text-crit sm:px-6" data-testid="critical-banner">
      <b>{s.open === 1 ? "في نتيجة حرجة" : `في ${s.open} نتايج حرجة`} محدش اتبلّغ بيها لسه.</b>
      {s.overdue > 0 && ` ${s.overdue === s.open ? (s.open === 1 ? "عدّى عليها" : "كلهم عدّى عليهم") : `${s.overdue} منهم عدّى عليهم`} أكتر من ${waited(s.escalateAfterMinutes)}.`}{" "}
      <Link href="/critical" className="font-medium underline">
        افتح القايمة
      </Link>
    </div>
  );
}

/** The lab's logo above its name, when it uploaded one. */
function SideLogo() {
  const logo = usePublicLab().lab?.branding?.logoUrl;
  if (!logo) return null;
  // eslint-disable-next-line @next/next/no-img-element -- the lab's own file, served by the API
  return <img src={logo} alt="" className="mb-2 max-h-12 max-w-40 object-contain" />;
}
