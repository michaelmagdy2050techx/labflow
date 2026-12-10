"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { Dialog } from "@/components/dialog";
import { Button, Field, Input, Notice, Select } from "@/components/ui";
import { ApiError } from "@/lib/api";
import { errorText, labApi, useLab, useLabMutation } from "../../context";
import { ageText, type Patient, sexLabel } from "../../model";

const Form = z.object({
  fullNameAr: z.string().trim().min(2, "اكتب اسم المريض"),
  fullNameEn: z.string().trim(),
  sex: z.enum(["", "MALE", "FEMALE"]),
  birthDate: z.string(),
  ageYears: z.string().regex(/^\d{0,3}$/, "اكتب السن بالأرقام"),
  nationalId: z.string().trim(),
  phone: z.string().trim(),
  email: z.union([z.literal(""), z.email("الإيميل مش صحيح")]),
  addressText: z.string().trim(),
  preferredBranchId: z.string(),
});
type FormValues = z.infer<typeof Form>;

/** 1 Jan of the year someone of that age was born, used when only the age is known. */
const birthFromAge = (years: string) => `${new Date().getFullYear() - Number(years)}-01-01`;

/**
 * Register or edit a patient. When the API reports possible duplicates the candidates are shown,
 * and the user either opens the existing record or confirms that this is a different person.
 */
export function PatientDialog({ patient, open, onClose, onSaved }: { patient: Patient | null; open: boolean; onClose: () => void; onSaved: (p: Patient) => void }) {
  const c = useLab();
  const isNew = !patient;
  const { register, handleSubmit, formState, reset, watch, setError } = useForm<FormValues>({
    resolver: zodResolver(Form),
    values: {
      fullNameAr: patient?.fullNameAr ?? "",
      fullNameEn: patient?.fullNameEn ?? "",
      sex: patient?.sex ?? "",
      birthDate: patient?.birthDate ?? "",
      ageYears: "",
      nationalId: patient?.nationalId ?? "",
      phone: patient?.phone ?? "",
      email: patient?.email ?? "",
      addressText: patient?.addressText ?? "",
      preferredBranchId: patient?.preferredBranchId ?? "",
    },
  });
  const [failure, setFailure] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<Patient[] | null>(null);
  const close = () => {
    reset();
    setFailure(null);
    setCandidates(null);
    onClose();
  };

  const save = useLabMutation(
    ({ v, confirmDuplicate }: { v: FormValues; confirmDuplicate: boolean }) => {
      const body = {
        fullNameAr: v.fullNameAr,
        fullNameEn: v.fullNameEn || null,
        sex: v.sex || null,
        birthDate: v.birthDate || (v.ageYears ? birthFromAge(v.ageYears) : null),
        nationalId: v.nationalId || null,
        phone: v.phone || null,
        email: v.email || null,
        addressText: v.addressText || null,
        preferredBranchId: v.preferredBranchId || null,
      };
      return isNew ? labApi.post<Patient>("/v1/patients", { ...body, confirmDuplicate }) : labApi.patch<Patient>(`/v1/patients/${patient.id}`, body);
    },
    (p) => {
      close();
      onSaved(p);
    },
  );

  const submit = (confirmDuplicate: boolean) =>
    handleSubmit((v) =>
      save.mutateAsync({ v, confirmDuplicate }).catch((err: unknown) => {
        if (err instanceof ApiError && err.code === "POSSIBLE_DUPLICATE") {
          const d = err.details as { candidates?: Patient[] } | undefined;
          return setCandidates(d?.candidates ?? []);
        }
        if (err instanceof ApiError && err.code === "VALIDATION_ERROR" && Array.isArray(err.details)) {
          const issue = (err.details as { path: string; message: string }[]).find((i) => i.path in Form.shape);
          if (issue) return setError(issue.path as keyof FormValues, { message: issue.message });
        }
        setFailure(errorText(err));
      }),
    );

  const birth = watch("birthDate");
  const e = formState.errors;
  const branches = c.branches.filter((b) => b.isActive);

  return (
    <Dialog open={open} onClose={close} title={isNew ? "تسجيل مريض جديد" : "تعديل بيانات المريض"} wide>
      {candidates ? (
        <div className="space-y-3">
          <Notice tone="warn">
            فيه {candidates.length === 1 ? "مريض مسجل" : `${candidates.length} مرضى مسجلين`} ببيانات قريبة. لو هو نفس الشخص افتح ملفه بدل ما تعمل ملف تاني.
          </Notice>
          <ul className="divide-y divide-line-2 rounded-md border border-line">
            {candidates.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                <div>
                  <p className="font-medium">{p.fullNameAr}</p>
                  <p className="text-xs text-ink-3">
                    <bdi dir="ltr">{p.patientNo}</bdi>
                    {p.phone && (
                      <>
                        {" ، "}
                        <bdi dir="ltr">{p.phone}</bdi>
                      </>
                    )}
                    {p.nationalId && <> ، رقم قومي <bdi dir="ltr">{p.nationalId}</bdi></>}
                    {p.birthDate && <> ، {ageText(p.birthDate)}</>}
                  </p>
                </div>
                <Button
                  className="px-2.5 py-1"
                  onClick={() => {
                    close();
                    onSaved(p);
                  }}
                >
                  فتح الملف ده
                </Button>
              </li>
            ))}
          </ul>
          {failure && <Notice>{failure}</Notice>}
          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <Button onClick={() => setCandidates(null)}>رجوع للبيانات</Button>
            <Button tone="primary" busy={save.isPending} onClick={submit(true)}>
              ده شخص تاني، سجله
            </Button>
          </div>
        </div>
      ) : (
        <form noValidate className="space-y-3" onSubmit={submit(false)}>
          {failure && <Notice>{failure}</Notice>}
          <Field label="الاسم بالعربي" error={e.fullNameAr?.message}>
            <Input invalid={!!e.fullNameAr} autoFocus {...register("fullNameAr")} />
          </Field>
          <Field label="الاسم بالإنجليزي (اختياري)" hint="بيظهر في التقارير الإنجليزي">
            <Input ltr {...register("fullNameEn")} />
          </Field>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="النوع">
              <Select {...register("sex")}>
                <option value="">مش محدد</option>
                <option value="MALE">{sexLabel.MALE}</option>
                <option value="FEMALE">{sexLabel.FEMALE}</option>
              </Select>
            </Field>
            <Field label="تاريخ الميلاد" error={e.birthDate?.message}>
              <Input ltr type="date" max={new Date().toISOString().slice(0, 10)} invalid={!!e.birthDate} {...register("birthDate")} />
            </Field>
            <Field label="أو السن بالسنين" hint={birth ? `السن: ${ageText(birth)}` : "لو التاريخ مش معروف"} error={e.ageYears?.message}>
              <Input ltr inputMode="numeric" disabled={!!birth} invalid={!!e.ageYears} {...register("ageYears")} />
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="الموبايل" error={e.phone?.message}>
              <Input ltr inputMode="tel" invalid={!!e.phone} {...register("phone")} />
            </Field>
            <Field label="الرقم القومي (اختياري)" error={e.nationalId?.message}>
              <Input ltr inputMode="numeric" invalid={!!e.nationalId} {...register("nationalId")} />
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="الإيميل (اختياري)" error={e.email?.message}>
              <Input ltr type="email" invalid={!!e.email} {...register("email")} />
            </Field>
            <Field label="الفرع المعتاد (اختياري)">
              <Select {...register("preferredBranchId")}>
                <option value="">أي فرع</option>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.nameAr}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <Field label="العنوان (اختياري)">
            <Input {...register("addressText")} />
          </Field>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" onClick={close}>
              إلغاء
            </Button>
            <Button tone="primary" type="submit" busy={formState.isSubmitting}>
              {isNew ? "تسجيل المريض" : "حفظ التعديلات"}
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
