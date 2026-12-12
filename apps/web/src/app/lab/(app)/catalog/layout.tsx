"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

const tabs = [
  { href: "/catalog", label: "التحاليل" },
  { href: "/catalog/packages", label: "الباقات" },
  { href: "/catalog/prices", label: "قايمة أسعار الفروع" },
  { href: "/catalog/setup", label: "الأقسام والعينات والأنابيب" },
];

export default function CatalogLayout({ children }: { children: ReactNode }) {
  const path = usePathname().replace(/^\/lab(?=\/|$)/, "");
  const active = (href: string) => (href === "/catalog" ? path === "/catalog" || path.startsWith("/catalog/tests") || path.startsWith("/catalog/import") : path.startsWith(href));
  return (
    <div className="mx-auto max-w-6xl">
      <nav aria-label="أقسام دليل التحاليل" className="mb-4 flex gap-1 overflow-x-auto border-b border-line">
        {tabs.map((t) => (
          <Link
            key={t.href}
            href={t.href}
            aria-current={active(t.href) ? "page" : undefined}
            className={`-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm ${active(t.href) ? "border-cobalt font-semibold text-ink" : "border-transparent text-ink-2 hover:text-ink"}`}
          >
            {t.label}
          </Link>
        ))}
      </nav>
      {children}
    </div>
  );
}
