"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Notice } from "@/components/ui";
import { ApiError, publicApi } from "@/lib/api";
import { LabMark, NoLabHere, usePublicLab } from "../lab-name";
import type { VisitTrack } from "../model";
import { clock, dayTitle } from "../patient-kit";
import { VisitProgress } from "../visit-progress";

const KEY = "lf_track_link";
const FINAL = ["DELIVERED_TO_LAB", "CANCELLED", "FAILED"];

/**
 * Opened from the link the lab sends (`/track#t=…`): how the home visit is going. The token stays out of the
 * address bar and server logs; this tab keeps it so a refresh still works. Refreshes every 30 seconds while the
 * visit is still going.
 */
export default function TrackPage() {
  const { lab, missing } = usePublicLab();
  const [token, setToken] = useState<string | null | undefined>(undefined);

  useEffect(() => {
    const fromLink = new URLSearchParams(window.location.hash.slice(1)).get("t");
    let t = fromLink;
    try {
      if (fromLink) sessionStorage.setItem(KEY, fromLink);
      else t = sessionStorage.getItem(KEY);
    } catch {
      /* storage blocked: the link still works until the page is closed */
    }
    setToken(t);
    if (fromLink) history.replaceState(null, "", window.location.pathname);
  }, []);

  const q = useQuery({
    queryKey: ["visit-track", token],
    queryFn: () => publicApi.post<VisitTrack>("/v1/public/track", { token }),
    enabled: !!token,
    retry: false,
    refetchInterval: (query) => (query.state.data && FINAL.includes(query.state.data.status) ? false : 30_000),
  });

  if (missing) return <NoLabHere />;
  const t = q.data;
  return (
    <main className="mx-auto min-h-dvh max-w-md px-4 py-10">
      <LabMark lab={lab} />
      <div className="space-y-4 rounded-xl border border-line bg-paper p-5">
        <h1 className="text-lg font-bold">متابعة زيارة سحب العينة</h1>
        {token === null ? (
          <Notice tone="warn">الرابط ناقص. افتحه تاني من الرسالة اللي وصلتك من المعمل.</Notice>
        ) : q.isError ? (
          <Notice>{q.error instanceof ApiError ? q.error.message : "حصلت مشكلة. جرب تاني."}</Notice>
        ) : !t ? (
          <p className="text-sm text-ink-3">جاري التحميل…</p>
        ) : (
          <>
            <p className="text-sm text-ink-2">
              {dayTitle(t.date)}، من <bdi>{clock(t.time)}</bdi> لـ <bdi>{clock(t.endTime)}</bdi>
              <span className="block text-xs text-ink-3">
                رقم الزيارة <bdi dir="ltr">{t.visitNo}</bdi>
              </span>
            </p>
            <VisitProgress t={t} />
            <p className="border-t border-line-2 pt-3 text-xs text-ink-3">
              {t.branch.nameAr}
              {t.branch.phone && (
                <>
                  {" "}
                  ، للاستفسار:{" "}
                  <a href={`tel:${t.branch.phone}`} className="text-cobalt-ink hover:underline">
                    <bdi dir="ltr">{t.branch.phone}</bdi>
                  </a>
                </>
              )}
            </p>
          </>
        )}
      </div>
    </main>
  );
}
