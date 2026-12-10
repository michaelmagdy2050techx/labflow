"use client";

import { useQuery } from "@tanstack/react-query";
import { ApiError, publicApi } from "@/lib/api";

export interface PublicLab {
  slug: string;
  nameAr: string;
  nameEn: string;
  branding: { primaryColor: string } | null;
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

export function LabMark({ lab }: { lab: PublicLab | null }) {
  return (
    <p className="mb-6 flex items-center justify-center gap-2.5 text-lg font-bold">
      <span aria-hidden className="size-5 rounded-md" style={{ background: lab?.branding?.primaryColor ?? "var(--cobalt)" }} />
      {lab?.nameAr ?? "لوحة المعمل"}
    </p>
  );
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
