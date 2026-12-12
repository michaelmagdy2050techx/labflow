"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Button, Field, Input, Notice, Textarea } from "@/components/ui";
import { ApiError } from "@/lib/api";
import { errorText, labApi, useLab, useLabMutation } from "../../context";
import { can, type Doctor, drName } from "../../model";

export const ACCEPT = "image/jpeg,image/png,image/webp,application/pdf";
const MAX_MB = 5;

/** A file the user picked, checked here for size and type before it is sent (the server checks again). */
export function fileProblem(f: File | null): string | null {
  if (!f) return null;
  if (f.size > MAX_MB * 1024 * 1024) return `أقصى حجم للملف ${MAX_MB} ميجا.`;
  if (!ACCEPT.split(",").includes(f.type)) return "ارفع صورة (JPG أو PNG أو WEBP) أو ملف PDF.";
  return null;
}

/** Whether this person may add a doctor to the directory (reception may, while registering an order). */
export const addsDoctors = (a: ReturnType<typeof useLab>["access"]) => can(a, "doctors.manage") || can(a, "orders.create");

type Fields = { fullNameAr: string; fullNameEn: string; specialty: string; licenseNo: string; phone: string; email: string; clinicName: string; clinicAddress: string };
const blank: Fields = { fullNameAr: "", fullNameEn: "", specialty: "", licenseNo: "", phone: "", email: "", clinicName: "", clinicAddress: "" };
type Candidate = { id: string; doctorNo: string; fullNameAr: string; specialty: string | null; phone: string | null; isActive: boolean };

/**
 * Add or edit a doctor. A record that looks like one already in the directory (same name or phone) is shown first;
 * the person picks it, or confirms this is someone else.
 */
export function DoctorForm({ d, initialName = "", compact, onDone, onPick, onCancel }: { d?: Doctor; initialName?: string; compact?: boolean; onDone: (d: Doctor) => void; onPick?: (d: Candidate) => void; onCancel: () => void }) {
  const [f, setF] = useState<Fields>(
    d
      ? { fullNameAr: d.fullNameAr, fullNameEn: d.fullNameEn ?? "", specialty: d.specialty ?? "", licenseNo: d.licenseNo ?? "", phone: d.phone ?? "", email: d.email ?? "", clinicName: d.clinicName ?? "", clinicAddress: d.clinicAddress ?? "" }
      : { ...blank, fullNameAr: initialName },
  );
  const [candidates, setCandidates] = useState<Candidate[] | null>(null);
  const save = useLabMutation(
    (confirmDuplicate: boolean) => {
      const t = (v: string) => v.trim() || null;
      const body = {
        fullNameAr: f.fullNameAr.trim(), fullNameEn: t(f.fullNameEn), specialty: t(f.specialty), licenseNo: t(f.licenseNo), phone: t(f.phone), email: t(f.email),
        clinicName: t(f.clinicName), clinicAddress: t(f.clinicAddress),
      };
      return d ? labApi.patch<Doctor>(`/v1/doctors/${d.id}`, body) : labApi.post<Doctor>("/v1/doctors", { ...body, confirmDuplicate });
    },
    onDone,
  );
  useEffect(() => {
    const e = save.error;
    if (e instanceof ApiError && e.code === "POSSIBLE_DUPLICATE") setCandidates((e.details as { candidates: Candidate[] }).candidates);
  }, [save.error]);
  const set = (k: keyof Fields) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  if (candidates) {
    return (
      <div className="space-y-3 text-sm" data-testid="doctor-duplicates">
        <p>فيه دكتور متسجل بنفس الاسم أو التليفون. لو هو نفس الشخص اختاره بدل ما تضيفه تاني:</p>
        <ul className="divide-y divide-line-2 rounded-md border border-line">
          {candidates.map((x) => (
            <li key={x.id} className="flex items-center gap-3 px-3 py-2">
              <span className="flex-1">
                <span className="font-medium">{drName(x.fullNameAr)}</span>
                <span className="ms-2 text-xs text-ink-3">
                  <bdi dir="ltr">{x.doctorNo}</bdi>
                  {x.specialty && ` ، ${x.specialty}`}
                  {!x.isActive && " ، موقوف"}
                </span>
              </span>
              {onPick && x.isActive && (
                <Button className="px-2.5 py-1" onClick={() => onPick(x)}>
                  اختاره
                </Button>
              )}
            </li>
          ))}
        </ul>
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={() => setCandidates(null)}>
            رجوع
          </Button>
          <Button tone="primary" busy={save.isPending} onClick={() => save.mutate(true)}>
            ده دكتور تاني، ضيفه
          </Button>
        </div>
      </div>
    );
  }

  return (
    <form
      className="grid grid-cols-1 gap-3 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(false);
      }}
    >
      <Field label="اسم الدكتور بالعربي" hint="من غير «د.»، بنضيفها لوحدنا.">
        <Input value={f.fullNameAr} maxLength={160} onChange={set("fullNameAr")} autoFocus={!d} />
      </Field>
      <Field label="التخصص" hint="اختياري">
        <Input value={f.specialty} maxLength={80} onChange={set("specialty")} />
      </Field>
      <Field label="الموبايل أو تليفون العيادة" hint="اختياري">
        <Input ltr inputMode="tel" value={f.phone} maxLength={20} onChange={set("phone")} />
      </Field>
      <Field label="اسم العيادة أو المستشفى" hint="اختياري">
        <Input value={f.clinicName} maxLength={120} onChange={set("clinicName")} />
      </Field>
      {!compact && (
        <>
          <Field label="الاسم بالإنجليزي" hint="اختياري">
            <Input ltr value={f.fullNameEn} maxLength={160} onChange={set("fullNameEn")} />
          </Field>
          <Field label="رقم الترخيص أو القيد" hint="اختياري، ومينفعش يتكرر">
            <Input ltr value={f.licenseNo} maxLength={40} onChange={set("licenseNo")} />
          </Field>
          <Field label="الإيميل" hint="اختياري">
            <Input ltr type="email" value={f.email} maxLength={200} onChange={set("email")} />
          </Field>
          <div className="sm:col-span-2">
            <Field label="عنوان العيادة" hint="اختياري">
              <Textarea value={f.clinicAddress} maxLength={300} onChange={set("clinicAddress")} />
            </Field>
          </div>
        </>
      )}
      {save.isError && !(save.error instanceof ApiError && save.error.code === "POSSIBLE_DUPLICATE") && (
        <div className="sm:col-span-2">
          <Notice>{errorText(save.error)}</Notice>
        </div>
      )}
      <div className="flex justify-end gap-2 sm:col-span-2">
        <Button type="button" onClick={onCancel}>
          إلغاء
        </Button>
        <Button tone="primary" busy={save.isPending} disabled={f.fullNameAr.trim().length < 2}>
          {d ? "احفظ" : "ضيف الدكتور"}
        </Button>
      </div>
    </form>
  );
}

export type Picked = { id: string; fullNameAr: string; doctorNo: string; specialty: string | null };

/**
 * Picks the doctor who sent the patient: search the directory by name, number, phone or clinic, or add a new one.
 * Only active doctors can be picked.
 */
export function DoctorPicker({ value, onPick }: { value: Picked | null; onPick: (d: Picked | null) => void }) {
  const c = useLab();
  const [typed, setTyped] = useState("");
  const [q, setQ] = useState("");
  const [adding, setAdding] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setQ(typed.trim()), 250);
    return () => clearTimeout(t);
  }, [typed]);
  const found = useQuery({ queryKey: ["doctors", "pick", q], queryFn: () => labApi.get<Doctor[]>(`/v1/doctors?${new URLSearchParams({ q })}`), enabled: !value && q.length >= 2 });

  if (value) {
    return (
      <div className="flex items-center gap-3 rounded-md border border-line px-3 py-2 text-sm" data-testid="doctor-picked">
        <span className="flex-1">
          <span className="font-medium">{drName(value.fullNameAr)}</span>
          {value.specialty && <span className="ms-2 text-xs text-ink-3">{value.specialty}</span>}
        </span>
        <Button type="button" className="px-2.5 py-1" onClick={() => onPick(null)}>
          شيل
        </Button>
      </div>
    );
  }
  if (adding) {
    return (
      <div className="rounded-md border border-line p-3">
        <DoctorForm
          compact
          initialName={typed.trim()}
          onDone={(d) => {
            setAdding(false);
            onPick(d);
          }}
          onPick={(d) => {
            setAdding(false);
            onPick(d);
          }}
          onCancel={() => setAdding(false)}
        />
      </div>
    );
  }
  const items = (found.data ?? []).filter((d) => d.isActive);
  return (
    <div className="space-y-2">
      <Input type="search" placeholder="اكتب اسم الدكتور أو رقمه أو العيادة" aria-label="دوّر على الدكتور" value={typed} onChange={(e) => setTyped(e.target.value)} />
      {found.isError && <Notice>{errorText(found.error)}</Notice>}
      {q.length >= 2 && found.data && (
        <ul className="divide-y divide-line-2 rounded-md border border-line" aria-label="دكاترة">
          {items.map((d) => (
            <li key={d.id}>
              <button type="button" className="flex w-full items-center gap-3 px-3 py-2 text-start text-sm hover:bg-bench" onClick={() => onPick(d)}>
                <span className="flex-1 font-medium">{drName(d.fullNameAr)}</span>
                <span className="text-xs text-ink-3">{[d.specialty, d.clinicName].filter(Boolean).join(" ، ")}</span>
              </button>
            </li>
          ))}
          {items.length === 0 && <li className="px-3 py-2 text-sm text-ink-3">مفيش دكتور بالاسم ده في الدليل.</li>}
          {addsDoctors(c.access) && (
            <li>
              <button type="button" className="w-full px-3 py-2 text-start text-sm text-cobalt-ink hover:bg-bench" onClick={() => setAdding(true)} data-testid="doctor-add-new">
                ضيف «{drName(q)}» للدليل
              </button>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
