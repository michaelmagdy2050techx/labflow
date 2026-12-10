"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, type ReactNode } from "react";
import { TubeCap } from "@/components/lab";
import { ApiError, platformApi } from "@/lib/api";
import { MeContext } from "../me";
import { roleLabel, type Me } from "../model";

const nav = [
  { href: "/", label: "المعامل", match: (p: string) => p === "/" || p.startsWith("/tenants") },
  { href: "/plans", label: "الباقات", match: (p: string) => p.startsWith("/plans") },
  { href: "/settings", label: "إعدادات الفوترة", match: (p: string) => p.startsWith("/settings") },
];

export default function ConsoleShell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const qc = useQueryClient();
  // Seen from the browser, console routes have no /console prefix (the host router adds it).
  const path = usePathname().replace(/^\/console(?=\/|$)/, "") || "/";
  const me = useQuery({ queryKey: ["me"], queryFn: () => platformApi.get<Me>("/v1/platform/auth/me") });

  const signedOut = me.error instanceof ApiError && me.error.status === 401;
  useEffect(() => {
    if (signedOut) router.replace("/login");
  }, [signedOut, router]);

  if (me.isPending || signedOut) {
    return <p className="grid min-h-dvh place-items-center text-sm text-ink-3">جاري التحميل…</p>;
  }
  if (me.isError) {
    return (
      <p role="alert" className="grid min-h-dvh place-items-center px-4 text-center text-sm text-crit">
        {me.error instanceof ApiError ? me.error.message : "مش قادرين نوصل للسيرفر. حدّث الصفحة."}
      </p>
    );
  }

  const logout = async () => {
    await platformApi.post("/v1/platform/auth/logout").catch(() => undefined);
    qc.clear();
    router.replace("/login");
  };

  return (
    <MeContext.Provider value={me.data}>
      <div className="min-h-dvh">
        <header className="bg-ink text-white">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3 text-sm sm:px-6">
            <Link href="/" className="flex items-center gap-2 font-bold" dir="ltr">
              <TubeCap cap="lavender" size={10} />
              LabFlow Console
            </Link>
            <nav aria-label="أقسام المنصة" className="flex gap-1">
              {nav.map((n) => (
                <Link
                  key={n.href}
                  href={n.href}
                  aria-current={n.match(path) ? "page" : undefined}
                  className="rounded px-2.5 py-1 text-white/70 hover:text-white aria-[current=page]:bg-white/10 aria-[current=page]:text-white"
                >
                  {n.label}
                </Link>
              ))}
            </nav>
            <div className="ms-auto flex items-center gap-3 text-xs text-white/70">
              <span>
                {me.data.fullName} · {roleLabel[me.data.role]}
              </span>
              <button onClick={logout} className="rounded border border-white/25 px-2 py-1 text-white hover:bg-white/10">
                خروج
              </button>
            </div>
          </div>
        </header>
        <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6">{children}</main>
      </div>
    </MeContext.Provider>
  );
}
