"use client";

import { useQuery } from "@tanstack/react-query";
import { useParams } from "next/navigation";
import { labApi } from "../../context";
import { type ReportData, ReportView } from "../report-view";

/** The released report, printed from the browser. Released results only; flags and ranges as approved by the lab. */
export default function ReportPage() {
  const { id } = useParams<{ id: string }>();
  const q = useQuery({ queryKey: ["report", id], queryFn: () => labApi.get<ReportData>(`/v1/orders/${id}/report`), retry: false });
  if (q.isError) return <p className="p-6 text-sm text-crit">{q.error instanceof Error ? q.error.message : "مش قادرين نجيب التقرير."}</p>;
  if (!q.data) return <p className="p-6 text-sm text-ink-3">جاري التحميل…</p>;
  return <ReportView data={q.data} onPdf={() => labApi.download(`/v1/orders/${id}/report/pdf`)} />;
}
