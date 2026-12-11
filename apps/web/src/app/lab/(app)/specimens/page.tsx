"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { TubeCap } from "@/components/lab";
import { Button, Field, Input, Notice, Panel, Select } from "@/components/ui";
import { ApiError } from "@/lib/api";
import { errorText, labApi, useLab, useLabMutation } from "../../context";
import { can, fmtDate, type Paged, priorityLabel, type SpecimenRow, type SpecimenStatus } from "../../model";

const tabs: { key: SpecimenStatus; label: string }[] = [
  { key: "PENDING_COLLECTION", label: "مستنية السحب" },
  { key: "COLLECTED", label: "اتسحبت ومستنية الاستلام" },
  { key: "RECEIVED", label: "في المعمل" },
  { key: "REJECTED", label: "مرفوضة" },
];

export default function Specimens() {
  const c = useLab();
  const [status, setStatus] = useState<SpecimenStatus>("PENDING_COLLECTION");
  const [typed, setTyped] = useState("");
  const [q, setQ] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setQ(typed.trim()), 300);
    return () => clearTimeout(t);
  }, [typed]);
  const list = useQuery({
    queryKey: ["specimens", status, q],
    queryFn: () => labApi.get<Paged<SpecimenRow>>(`/v1/specimens?${new URLSearchParams({ status, q, pageSize: "100" })}`),
    placeholderData: keepPreviousData,
  });

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div>
        <h1 className="text-xl font-bold">العينات</h1>
        <p className="text-sm text-ink-2">من الملصق للمعمل. الأنابيب بتتجهز وبتتسحب من صفحة الطلب، وبتتسلم هنا بالباركود.</p>
      </div>
      {can(c.access, "specimens.receive") && <ReceiveBox />}
      <nav aria-label="حالة العينات" className="flex flex-wrap gap-1 border-b border-line">
        {tabs.map((t) => (
          <button
            key={t.key}
            type="button"
            aria-current={status === t.key ? "page" : undefined}
            onClick={() => setStatus(t.key)}
            className={`-mb-px border-b-2 px-3 py-2 text-sm ${status === t.key ? "border-cobalt font-medium text-ink" : "border-transparent text-ink-2 hover:text-ink"}`}
          >
            {t.label}
          </button>
        ))}
      </nav>
      <Field label="بحث">
        <Input type="search" placeholder="الباركود أو رقم الطلب أو اسم المريض" value={typed} onChange={(e) => setTyped(e.target.value)} />
      </Field>
      <Panel>
        {list.isPending ? (
          <p className="px-4 py-6 text-sm text-ink-3">جاري التحميل…</p>
        ) : list.isError ? (
          <p className="px-4 py-6 text-sm text-crit">{errorText(list.error)}</p>
        ) : list.data.items.length === 0 ? (
          <p className="px-4 py-8 text-center text-sm text-ink-2">مفيش عينات هنا.</p>
        ) : (
          <div className="relative overflow-x-auto">
            <table className={`w-full min-w-[46rem] text-sm ${list.isPlaceholderData ? "opacity-60" : ""}`}>
              <thead className="text-xs text-ink-3">
                <tr className="border-b border-line">
                  <th className="px-4 py-2 text-start font-medium">الباركود</th>
                  <th className="px-4 py-2 text-start font-medium">العينة</th>
                  <th className="px-4 py-2 text-start font-medium">المريض</th>
                  <th className="px-4 py-2 text-start font-medium">الطلب</th>
                  <th className="px-4 py-2 text-start font-medium">آخر خطوة</th>
                </tr>
              </thead>
              <tbody>
                {list.data.items.map((s) => (
                  <tr key={s.id} className="border-b border-line-2 align-top last:border-0">
                    <td className="px-4 py-3 font-mono text-xs" dir="ltr">
                      <span className="block text-end">{s.barcode}</span>
                    </td>
                    <td className="px-4 py-3">
                      <span className="inline-flex items-center gap-1.5 font-medium">
                        {s.containerType?.capColor && <TubeCap cap={s.containerType.capColor} />}
                        {s.specimenType.nameAr}
                      </span>
                      <p className="text-xs text-ink-3">{s.tests.map((t) => t.nameAr).join("، ")}</p>
                    </td>
                    <td className="px-4 py-3">{s.patient.fullNameAr}</td>
                    <td className="px-4 py-3">
                      <Link href={`/orders/${s.order.id}`} className="font-mono text-xs text-cobalt-ink hover:underline" dir="ltr">
                        {s.order.orderNo}
                      </Link>
                      {s.order.priority !== "ROUTINE" && <span className="ms-2 text-xs font-medium text-crit">{priorityLabel[s.order.priority]}</span>}
                      {s.order.branch && <p className="text-xs text-ink-3">{s.order.branch.nameAr}</p>}
                    </td>
                    <td className="px-4 py-3 text-xs text-ink-2">
                      {s.status === "PENDING_COLLECTION" && `اتجهزت ${fmtDate(s.createdAt, true)}`}
                      {s.status === "COLLECTED" && `اتسحبت ${fmtDate(s.collectedAt, true)}${s.collectedBy ? ` ، ${s.collectedBy.fullNameAr}` : ""}`}
                      {s.status === "RECEIVED" && `اتسلمت ${fmtDate(s.receivedAt, true)}${s.receivedAtBranch ? ` في ${s.receivedAtBranch.nameAr}` : ""}`}
                      {s.status === "REJECTED" && (
                        <span className="text-crit">
                          {s.rejectionReason?.nameAr} ، {fmtDate(s.rejectedAt, true)}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}

/** Barcode scanners type the digits and press Enter, so this is a plain form that keeps its focus. */
function ReceiveBox() {
  const c = useLab();
  const branches = c.branches.filter((b) => b.isActive && can(c.access, "specimens.receive", b.id));
  const [branchId, setBranchId] = useState(branches[0]?.id ?? "");
  const [barcode, setBarcode] = useState("");
  const [last, setLast] = useState<SpecimenRow | null>(null);
  const ref = useRef<HTMLInputElement>(null);
  const receive = useLabMutation(
    (b: { barcode: string; branchId: string }) => labApi.post<SpecimenRow>("/v1/specimens/receive", b),
    (s) => {
      setLast(s);
      setBarcode("");
      ref.current?.focus();
    },
  );
  const already = receive.error instanceof ApiError && receive.error.code === "ALREADY_RECEIVED";
  return (
    <Panel title="استلام عينة في المعمل">
      <form
        className="grid grid-cols-1 items-end gap-3 p-4 sm:grid-cols-[1fr_14rem_auto]"
        onSubmit={(e) => {
          e.preventDefault();
          setLast(null);
          if (barcode.trim()) receive.mutate({ barcode: barcode.trim(), branchId });
        }}
      >
        <Field label="الباركود" hint="امسح الملصق بالقارئ أو اكتب الرقم ودوس Enter.">
          <Input ref={ref} ltr inputMode="numeric" autoComplete="off" value={barcode} onChange={(e) => setBarcode(e.target.value.replace(/\s/g, ""))} />
        </Field>
        {branches.length > 1 ? (
          <Field label="المعمل اللي بيستلم">
            <Select value={branchId} onChange={(e) => setBranchId(e.target.value)}>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.nameAr}
                </option>
              ))}
            </Select>
          </Field>
        ) : (
          <span />
        )}
        <Button tone="primary" busy={receive.isPending} disabled={!barcode.trim() || !branchId}>
          استلم
        </Button>
      </form>
      <div className="px-4 pb-4" aria-live="polite">
        {last && (
          <Notice tone="ok">
            اتسلمت: {last.specimenType.nameAr} لـ {last.patient.fullNameAr} (<bdi dir="ltr">{last.order.orderNo}</bdi>) ، {last.tests.map((t) => t.nameAr).join("، ")}
          </Notice>
        )}
        {receive.isError && <Notice tone={already ? "warn" : "crit"}>{errorText(receive.error)}</Notice>}
      </div>
    </Panel>
  );
}
