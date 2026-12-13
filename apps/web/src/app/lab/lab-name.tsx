"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { ApiError, publicApi } from "@/lib/api";

export interface PublicLab {
  slug: string;
  nameAr: string;
  nameEn: string;
  branding: { primaryColor: string | null; logoUrl: string | null } | null;
}

/**
 * The lab behind this host, for pages shown before sign-in. `missing`: no lab answers on this host.
 * A suspended lab answers 423; its staff can still sign in, so the page just shows a generic title.
 */
export function usePublicLab() {
  const q = useQuery({
    queryKey: ["public-lab"],
    queryFn: () => publicApi.get<PublicLab>("/v1/public/tenant"),
    retry: false,
  });
  const missing = q.error instanceof ApiError && q.error.status === 404;
  return { lab: q.data ?? null, missing, pending: q.isPending };
}

const BRAND_KEY = "lab-brand";
/** Runs before the first paint: applies the colour this browser saw last on this site (a hint; the live setting wins). */
export const BRAND_BOOT = `try{var c=localStorage.getItem("${BRAND_KEY}");if(/^#[0-9a-f]{6}$/.test(c||"")){var r=document.documentElement;r.style.setProperty("--lab-brand",c);r.setAttribute("data-lab-brand","")}}catch(e){}`;

export function LabMark({ lab }: { lab: PublicLab | null }) {
  const logo = lab?.branding?.logoUrl;
  return (
    <p className="mb-6 flex items-center justify-center gap-2.5 text-lg font-bold">
      {logo ? (
        // eslint-disable-next-line @next/next/no-img-element -- the lab's own file, served by the API
        <img src={logo} alt="" className="max-h-10 max-w-32 object-contain" data-testid="lab-logo" />
      ) : (
        <span aria-hidden className="size-5 rounded-md bg-cobalt" />
      )}
      {lab?.nameAr ?? "لوحة المعمل"}
    </p>
  );
}

/**
 * Puts the lab's colour and logo on every page of its site: the colour replaces the app's primary (shades are
 * mixed from it in globals.css) and the logo becomes the browser tab icon. Without settings nothing changes.
 */
export function LabBrand() {
  const { lab } = usePublicLab();
  const color = lab?.branding?.primaryColor ?? null;
  const logo = lab?.branding?.logoUrl ?? null;
  useEffect(() => {
    const root = document.documentElement;
    if (!lab) return;
    // remembered per site, so the next visit paints in the lab's colour from the first frame (see BRAND_BOOT)
    try {
      if (color) localStorage.setItem(BRAND_KEY, color);
      else localStorage.removeItem(BRAND_KEY);
    } catch {}
    if (!color) {
      root.style.removeProperty("--lab-brand");
      root.removeAttribute("data-lab-brand");
      return;
    }
    root.style.setProperty("--lab-brand", color);
    root.setAttribute("data-lab-brand", "");
    return () => {
      root.style.removeProperty("--lab-brand");
      root.removeAttribute("data-lab-brand");
    };
  }, [lab, color]);
  useEffect(() => {
    if (!logo) return;
    const link = document.createElement("link");
    link.rel = "icon";
    link.href = logo;
    link.dataset.lab = "";
    document.head.appendChild(link);
    return () => link.remove();
  }, [logo]);
  return null;
}

export function NoLabHere() {
  return (
    <main className="grid min-h-dvh place-items-center px-4 text-center">
      <div className="max-w-sm">
        <h1 className="text-lg font-bold">مفيش معمل على العنوان ده</h1>
        <p className="mt-2 text-sm text-ink-2">اتأكد من العنوان اللي فتحته، أو اسأل مدير المعمل عن الرابط الصح.</p>
      </div>
    </main>
  );
}
