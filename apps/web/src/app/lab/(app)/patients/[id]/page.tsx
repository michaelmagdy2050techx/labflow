"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Field, Notice, Panel, Select, Textarea } from "@/components/ui";
import { errorText, labApi, useLab, useLabMutation } from "../../../context";
import { ageText, can, fmtDate, type Patient, sexLabel } from "../../../model";
import { PatientDialog } from "../patient-form";

interface Medical {
  bloodGroup: string | null;
  pregnancyStatus: "PREGNANT" | "NOT_PREGNANT" | "UNKNOWN" | null;
  notes: string | null;
  updatedAt: string | null;
}
interface Note {
  id: string;
  body: string;
  createdAt: string;
  author: { id: string; fullNameAr: string };
}
const BLOOD = ["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"];
const pregnancyLabel = { PREGNANT: "حامل", NOT_PREGNANT: "مش حامل", UNKNOWN: "مش معروف" } as const;

export default function PatientPage() {
  const { id } = useParams<{ id: string }>();
  const c = useLab();
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const patient = useQuery({ queryKey: ["patient", id], queryFn: () => labApi.get<Patient>(`/v1/patients/${id}`) });

  if (patient.isPending) return <p className="text-sm text-ink-3">جاري التحميل…</p>;
  if (patient.isError)
    return (
      <div className="mx-auto max-w-3xl space-y-3">
        <Notice>{errorText(patient.error)}</Notice>
        <Link href="/patients" className="text-sm text-cobalt-ink hover:underline">
          رجوع لقايمة المرضى
        </Link>
      </div>
    );
  const p = patient.data;
  const branch = c.branches.find((b) => b.id === p.preferredBranchId);

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link href="/patients" className="text-xs text-ink-3 hover:underline">
            المرضى
          </Link>
          <h1 className="text-xl font-bold">{p.fullNameAr}</h1>
          <p className="text-sm text-ink-2">
            <bdi dir="ltr" className="font-mono">
              {p.patientNo}
            </bdi>
            {" ، "}
            {ageText(p.birthDate)}
            {p.sex && ` ، ${sexLabel[p.sex]}`}
          </p>
        </div>
        {can(c.access, "patients.update") && <Button onClick={() => setEditing(true)}>تعديل البيانات</Button>}
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Panel title="البيانات الأساسية">
          <dl className="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-2 px-4 py-3 text-sm">
            <Row label="الاسم بالإنجليزي" value={p.fullNameEn} ltr />
            <Row label="تاريخ الميلاد" value={p.birthDate} ltr />
            <Row label="الموبايل" value={p.phone} ltr />
            <Row label="الرقم القومي" value={p.nationalId} ltr />
            <Row label="الإيميل" value={p.email} ltr />
            <Row label="العنوان" value={p.addressText} />
            <Row label="الفرع المعتاد" value={branch?.nameAr ?? null} />
            <Row label="اتسجل" value={fmtDate(p.createdAt, true)} />
          </dl>
        </Panel>
        {can(c.access, "patients.medical") ? <MedicalPanel id={p.id} female={p.sex === "FEMALE"} /> : null}
      </div>

      {can(c.access, "patients.notes.read") && <NotesPanel id={p.id} canWrite={can(c.access, "patients.notes.write")} />}

      <PatientDialog patient={p} open={editing} onClose={() => setEditing(false)} onSaved={(x) => x.id !== p.id && router.push(`/patients/${x.id}`)} />
    </div>
  );
}

function Row({ label, value, ltr }: { label: string; value: string | null; ltr?: boolean }) {
  return (
    <>
      <dt className="text-ink-3">{label}</dt>
      <dd className={value ? "" : "text-ink-3"}>{value ? ltr ? <bdi dir="ltr">{value}</bdi> : value : "—"}</dd>
    </>
  );
}

/** The medical profile is only fetched when asked for, because every view is written to the audit log. */
function MedicalPanel({ id, female }: { id: string; female: boolean }) {
  const [shown, setShown] = useState(false);
  const [editing, setEditing] = useState(false);
  const medical = useQuery({ queryKey: ["patient", id, "medical"], queryFn: () => labApi.get<Medical>(`/v1/patients/${id}/medical`), enabled: shown, staleTime: Infinity });
  const [draft, setDraft] = useState<Medical | null>(null);
  const save = useLabMutation(
    (m: Medical) => labApi.put<Medical>(`/v1/patients/${id}/medical`, { bloodGroup: m.bloodGroup, pregnancyStatus: female ? m.pregnancyStatus : null, notes: m.notes }),
    () => setEditing(false),
  );

  return (
    <Panel
      title="الملف الطبي"
      actions={
        shown && medical.data && !editing ? (
          <Button
            className="px-2.5 py-1"
            onClick={() => {
              setDraft(medical.data);
              setEditing(true);
            }}
          >
            تعديل
          </Button>
        ) : null
      }
    >
      <div className="px-4 py-3 text-sm">
        {!shown ? (
          <div className="space-y-2">
            <p className="text-ink-2">فصيلة الدم والحمل والملاحظات الطبية. كل مرة حد يفتح الملف ده بتتسجل باسمه في سجل المراجعة.</p>
            <Button onClick={() => setShown(true)}>عرض الملف الطبي</Button>
          </div>
        ) : medical.isPending ? (
          <p className="text-ink-3">جاري التحميل…</p>
        ) : medical.isError ? (
          <p className="text-crit">{errorText(medical.error)}</p>
        ) : editing && draft ? (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              save.mutate(draft);
            }}
          >
            {save.isError && <Notice>{errorText(save.error)}</Notice>}
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="فصيلة الدم">
                <Select value={draft.bloodGroup ?? ""} onChange={(e) => setDraft({ ...draft, bloodGroup: e.target.value || null })}>
                  <option value="">مش معروفة</option>
                  {BLOOD.map((b) => (
                    <option key={b} value={b}>
                      {b}
                    </option>
                  ))}
                </Select>
              </Field>
              {female && (
                <Field label="الحمل">
                  <Select value={draft.pregnancyStatus ?? ""} onChange={(e) => setDraft({ ...draft, pregnancyStatus: (e.target.value || null) as Medical["pregnancyStatus"] })}>
                    <option value="">مش متسجل</option>
                    {Object.entries(pregnancyLabel).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
            </div>
            <Field label="ملاحظات طبية" hint="أمراض مزمنة، أدوية بتأثر على النتايج، حساسية">
              <Textarea
                className="min-h-24"
                value={draft.notes ?? ""}
                maxLength={4000}
                onChange={(e) => setDraft({ ...draft, notes: e.target.value })}
              />
            </Field>
            <div className="flex justify-end gap-2">
              <Button type="button" onClick={() => setEditing(false)}>
                إلغاء
              </Button>
              <Button tone="primary" type="submit" busy={save.isPending}>
                حفظ الملف الطبي
              </Button>
            </div>
          </form>
        ) : (
          <dl className="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-2">
            <Row label="فصيلة الدم" value={medical.data.bloodGroup} ltr />
            {female && <Row label="الحمل" value={medical.data.pregnancyStatus ? pregnancyLabel[medical.data.pregnancyStatus] : null} />}
            <dt className="text-ink-3">ملاحظات</dt>
            <dd className={`whitespace-pre-wrap ${medical.data.notes ? "" : "text-ink-3"}`}>{medical.data.notes ?? "—"}</dd>
            {medical.data.updatedAt && <Row label="آخر تعديل" value={fmtDate(medical.data.updatedAt, true)} />}
          </dl>
        )}
      </div>
    </Panel>
  );
}

function NotesPanel({ id, canWrite }: { id: string; canWrite: boolean }) {
  const notes = useQuery({ queryKey: ["patient", id, "notes"], queryFn: () => labApi.get<Note[]>(`/v1/patients/${id}/notes`) });
  const [body, setBody] = useState("");
  const add = useLabMutation((b: string) => labApi.post<Note>(`/v1/patients/${id}/notes`, { body: b }), () => setBody(""));

  return (
    <Panel title="ملاحظات داخلية">
      <div className="space-y-3 px-4 py-3 text-sm">
        <p className="text-xs text-ink-3">للفريق بس، مبتظهرش للمريض ولا في التقارير.</p>
        {canWrite && (
          <form
            className="flex flex-col gap-2 sm:flex-row sm:items-start"
            onSubmit={(e) => {
              e.preventDefault();
              if (body.trim()) add.mutate(body);
            }}
          >
            <label className="sr-only" htmlFor="note-body">
              ملاحظة جديدة
            </label>
            <Textarea
              id="note-body"
              className="min-h-16 flex-1"
              value={body}
              maxLength={4000}
              placeholder="مثلاً: بيفضل حد يكلمه قبل ما النتيجة تطلع"
              onChange={(e) => setBody(e.target.value)}
            />
            <Button tone="primary" type="submit" busy={add.isPending} disabled={!body.trim()}>
              إضافة ملاحظة
            </Button>
          </form>
        )}
        {add.isError && <Notice>{errorText(add.error)}</Notice>}
        {notes.isPending ? (
          <p className="text-ink-3">جاري التحميل…</p>
        ) : notes.isError ? (
          <p className="text-crit">{errorText(notes.error)}</p>
        ) : notes.data.length === 0 ? (
          <p className="text-ink-3">مفيش ملاحظات.</p>
        ) : (
          <ul className="divide-y divide-line-2">
            {notes.data.map((n) => (
              <li key={n.id} className="py-2">
                <p className="whitespace-pre-wrap">{n.body}</p>
                <p className="mt-0.5 text-xs text-ink-3">
                  {n.author.fullNameAr} ، {fmtDate(n.createdAt, true)}
                </p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Panel>
  );
}
