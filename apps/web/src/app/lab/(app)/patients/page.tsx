"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Button, Input, Panel } from "@/components/ui";
import { errorText, labApi, useLab } from "../../context";
import { ageText, can, fmtDate, type Paged, type Patient, sexLabel } from "../../model";
import { PatientDialog } from "./patient-form";

const PAGE_SIZE = 25;

export default function Patients() {
  const c = useLab();
  const router = useRouter();
  const [typed, setTyped] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => {
      setQ(typed.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [typed]);

  const list = useQuery({
    queryKey: ["patients", q, page],
    queryFn: () => labApi.get<Paged<Patient>>(`/v1/patients?${new URLSearchParams({ q, page: String(page), pageSize: String(PAGE_SIZE) })}`),
    placeholderData: keepPreviousData,
  });
  const pages = list.data ? Math.max(1, Math.ceil(list.data.total / PAGE_SIZE)) : 1;
  const linking = can(c.access, "patients.update") && c.modules.includes("module.online_booking");
  const links = useQuery({ queryKey: ["portal-links", "summary"], queryFn: () => labApi.get<{ pending: number }>("/v1/portal-links/summary"), enabled: linking });

  return (
    <div className="mx-auto max-w-5xl">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold">المرضى</h1>
          <p className="text-sm text-ink-2">ملف المريض واحد لكل فروع المعمل. ابحث قبل ما تسجل عشان متتكررش الملفات.</p>
        </div>
        {can(c.access, "patients.create") && (
          <Button tone="primary" onClick={() => setAdding(true)}>
            تسجيل مريض
          </Button>
        )}
      </div>

      {links.data && links.data.pending > 0 && (
        <Link
          href="/portal-links"
          className="mb-3 flex items-center gap-3 rounded-lg border border-warn/40 bg-warn-wash px-4 py-3 text-sm hover:border-warn"
          data-testid="pending-links"
        >
          <span className="min-w-0 flex-1">
            <b className="text-warn">{links.data.pending === 1 ? "طلب واحد" : `${links.data.pending} طلبات`} ربط حساب أونلاين مستنية موافقتك.</b>{" "}
            <span className="text-ink-2">مريض دخل على الموقع بإيميل متسجل على ملف عندك.</span>
          </span>
          <span className="font-medium text-cobalt-ink">راجعها</span>
        </Link>
      )}

      <div className="mb-3">
        <label className="sr-only" htmlFor="patient-search">
          بحث
        </label>
        <Input
          id="patient-search"
          type="search"
          placeholder="ابحث بالاسم أو الموبايل أو رقم المريض أو الرقم القومي"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          autoFocus
        />
      </div>

      <Panel>
        {list.isPending ? (
          <p className="px-4 py-6 text-sm text-ink-3">جاري التحميل…</p>
        ) : list.isError ? (
          <p className="px-4 py-6 text-sm text-crit">{errorText(list.error)}</p>
        ) : list.data.items.length === 0 ? (
          <div className="px-4 py-8 text-center text-sm text-ink-2">
            {q ? (
              <p>
                مفيش مريض بالبيانات دي. {can(c.access, "patients.create") && "لو جديد سجله من زرار تسجيل مريض."}
              </p>
            ) : (
              <p>لسه مفيش مرضى مسجلين. أول مريض هيتسجل هياخد رقم P-000001.</p>
            )}
          </div>
        ) : (
          <div className="relative overflow-x-auto">
            <table className={`w-full min-w-[40rem] text-sm ${list.isPlaceholderData ? "opacity-60" : ""}`}>
              <thead className="text-xs text-ink-3">
                <tr className="border-b border-line">
                  <th className="px-4 py-2 text-start font-medium">الرقم</th>
                  <th className="px-4 py-2 text-start font-medium">المريض</th>
                  <th className="px-4 py-2 text-start font-medium">السن والنوع</th>
                  <th className="px-4 py-2 text-start font-medium">الموبايل</th>
                  <th className="px-4 py-2 text-start font-medium">التسجيل</th>
                </tr>
              </thead>
              <tbody>
                {list.data.items.map((p) => (
                  <tr key={p.id} className="border-b border-line-2 last:border-0 hover:bg-bench">
                    <td className="px-4 py-3 font-mono text-xs" dir="ltr">
                      {p.patientNo}
                    </td>
                    <td className="px-4 py-3">
                      <Link href={`/patients/${p.id}`} className="font-medium text-cobalt-ink hover:underline">
                        {p.fullNameAr}
                      </Link>
                      {p.fullNameEn && (
                        <p className="text-xs text-ink-3" dir="ltr">
                          {p.fullNameEn}
                        </p>
                      )}
                    </td>
                    <td className="px-4 py-3 text-ink-2">
                      {ageText(p.birthDate)}
                      {p.sex && ` ، ${sexLabel[p.sex]}`}
                    </td>
                    <td className="px-4 py-3" dir="ltr">
                      <span className="block text-end">{p.phone ?? "—"}</span>
                    </td>
                    <td className="px-4 py-3 text-ink-3">{fmtDate(p.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {list.data && list.data.total > PAGE_SIZE && (
          <div className="flex items-center justify-between gap-2 border-t border-line px-4 py-2 text-sm">
            <span className="text-ink-3">
              صفحة <bdi>{page}</bdi> من <bdi>{pages}</bdi> ، <bdi>{list.data.total}</bdi> مريض
            </span>
            <div className="flex gap-2">
              <Button className="px-2.5 py-1" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                السابقة
              </Button>
              <Button className="px-2.5 py-1" disabled={page >= pages} onClick={() => setPage(page + 1)}>
                التالية
              </Button>
            </div>
          </div>
        )}
      </Panel>

      <PatientDialog patient={null} open={adding} onClose={() => setAdding(false)} onSaved={(p) => router.push(`/patients/${p.id}`)} />
    </div>
  );
}
