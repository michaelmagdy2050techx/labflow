"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Button, Field, Input, Notice, Panel } from "@/components/ui";
import { errorText, labApi } from "../../context";
import { ageText, type Paged, type Patient } from "../../model";

/** Find a patient by name, phone or number; shows the chosen one with a way to change. */
export function PatientPicker({ id, onPick }: { id: string; onPick: (id: string) => void }) {
  const [typed, setTyped] = useState("");
  const [q, setQ] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setQ(typed.trim()), 300);
    return () => clearTimeout(t);
  }, [typed]);
  const chosen = useQuery({ queryKey: ["patient", id], queryFn: () => labApi.get<Patient>(`/v1/patients/${id}`), enabled: !!id });
  const found = useQuery({
    queryKey: ["patients", "pick", q],
    queryFn: () => labApi.get<Paged<Patient>>(`/v1/patients?${new URLSearchParams({ q, pageSize: "8" })}`),
    enabled: !id && q.length >= 2,
  });

  if (id) {
    return (
      <Panel title="المريض" actions={<Button className="px-2.5 py-1" onClick={() => onPick("")}>تغيير</Button>}>
        <div className="p-4 text-sm">
          {chosen.isPending ? (
            <p className="text-ink-3">جاري التحميل…</p>
          ) : chosen.isError ? (
            <Notice>{errorText(chosen.error)}</Notice>
          ) : (
            <>
              <p className="font-medium">{chosen.data.fullNameAr}</p>
              <p className="text-ink-2">
                <bdi dir="ltr" className="font-mono">
                  {chosen.data.patientNo}
                </bdi>
                {" ، "}
                {ageText(chosen.data.birthDate)}
                {chosen.data.phone && (
                  <>
                    {" ، "}
                    <bdi dir="ltr">{chosen.data.phone}</bdi>
                  </>
                )}
              </p>
            </>
          )}
        </div>
      </Panel>
    );
  }
  return (
    <Panel title="المريض">
      <div className="space-y-2 p-4">
        <Field label="دوّر على المريض" hint="بالاسم أو الموبايل أو رقم المريض. لو جديد سجله من صفحة المرضى الأول.">
          <Input type="search" value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus />
        </Field>
        {found.data && (
          <ul className="divide-y divide-line-2 rounded-md border border-line">
            {found.data.items.length === 0 ? (
              <li className="px-3 py-3 text-sm text-ink-3">
                مفيش مريض بالبيانات دي.{" "}
                <Link href="/patients" className="text-cobalt-ink hover:underline">
                  سجّل مريض جديد
                </Link>
              </li>
            ) : (
              found.data.items.map((p) => (
                <li key={p.id}>
                  <button type="button" className="flex w-full items-center gap-3 px-3 py-2 text-start text-sm hover:bg-bench" onClick={() => onPick(p.id)}>
                    <span className="flex-1 font-medium">{p.fullNameAr}</span>
                    <bdi dir="ltr" className="text-xs text-ink-3">
                      {p.phone ?? p.patientNo}
                    </bdi>
                  </button>
                </li>
              ))
            )}
          </ul>
        )}
      </div>
    </Panel>
  );
}
