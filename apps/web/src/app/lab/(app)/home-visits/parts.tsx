"use client";

import { useQuery } from "@tanstack/react-query";
import { Button, Notice } from "@/components/ui";
import { errorText, labApi } from "../../context";
import { fmtDate, type VisitEvent, visitStatusLabel } from "../../model";

/** Opens the address (or the shared location) in the phone's map app; a plain link, no maps API key needed. */
export const mapLink = (v: { latitude: string | null; longitude: string | null; addressText: string }) =>
  `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(v.latitude && v.longitude ? `${v.latitude},${v.longitude}` : v.addressText)}`;

/** The visit's steps with who did each and when. */
export function Timeline({ url, onClose }: { url: string; onClose: () => void }) {
  const log = useQuery({ queryKey: ["visit-events", url], queryFn: () => labApi.get<{ items: VisitEvent[] }>(url) });
  return (
    <div className="space-y-4">
      {log.isPending ? (
        <p className="text-sm text-ink-3">جاري التحميل…</p>
      ) : log.isError ? (
        <Notice>{errorText(log.error)}</Notice>
      ) : (
        <ol className="space-y-3 border-s-2 border-line ps-4">
          {log.data.items.map((e) => (
            <li key={e.id} className="text-sm">
              <p className="font-medium">{visitStatusLabel[e.status]}</p>
              <p className="text-xs text-ink-3">
                {fmtDate(e.at, true)}
                {e.by && ` ، ${e.by}`}
              </p>
              {e.note && <p className="text-ink-2">{e.note}</p>}
            </li>
          ))}
        </ol>
      )}
      <div className="flex justify-end">
        <Button onClick={onClose}>قفل</Button>
      </div>
    </div>
  );
}
