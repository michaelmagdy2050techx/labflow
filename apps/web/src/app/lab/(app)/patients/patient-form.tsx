"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { Dialog } from "@/components/dialog";
import { Button, Field, Input, Notice, Select } from "@/components/ui";
import { ApiError } from "@/lib/api";
import { errorText, labApi, useLab, useLabMutation } from "../../context";
import { ageText, can, type Patient, type PrivacyPolicy, sexLabel } from "../../model";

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

const NO_CONSENTS = { dataProcessing: false, resultMessages: false, marketing: false };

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
  // what the patient agreed to at the desk; only for new patients, and only staff allowed to record consents
  const askConsents = isNew && can(c.access, "patients.consents");
  const [agreed, setAgreed] = useState(NO_CONSENTS);
  const policyQ = useQuery({
    queryKey: ["privacy-policy"],
    queryFn: () => labApi.get<{ current: PrivacyPolicy | null }>("/v1/privacy-policy"),
    enabled: open && askConsents,
    retry: false,
  });
  const policy = policyQ.data?.current ?? null;
  const close = () => {
    reset();
    setFailure(null);
    setCandidates(null);
    setAgreed(NO_CONSENTS);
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
      const dataProcessing = agreed.dataProcessing && !!policy;
      const consents =
        askConsents && (dataProcessing || agreed.resultMessages || agreed.marketing)
          ? { dataProcessing, resultMessages: agreed.resultMessages, marketing: agreed.marketing, ...(dataProcessing && policy ? { policyVersion: policy.version } : {}) }
          : undefined;
      return isNew
        ? labApi.post<Patient>("/v1/patients", { ...body, confirmDuplicate, ...(consents ? { consents } : {}) })
        : labApi.patch<Patient>(`/v1/patients/${patient.id}`, body);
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
          {askConsents && (
            <fieldset className="space-y-2 rounded-md border border-line px-3 pb-3 pt-1" data-testid="new-patient-consents">
              <legend className="px-1 text-sm font-medium text-ink-2">موافقات المريض (اختياري)</legend>
              <p className="text-xs text-ink-3">علّم بس على اللي المريض وافق عليه بنفسه. تقدر تسجلها أو تغيّرها بعدين من ملفه.</p>
              <Check checked={agreed.dataProcessing && !!policy} disabled={!policy} onChange={(v) => setAgreed({ ...agreed, dataProcessing: v })}>
                قرا سياسة الخصوصية {policy && <>(نسخة <bdi>{policy.version}</bdi>) </>}ووافق عليها
              </Check>
              <p className="ps-6 text-xs text-ink-3">
                {policy ? (
                  <a href="/privacy" target="_blank" rel="noopener" className="text-cobalt-ink hover:underline">
                    افتح السياسة عشان المريض يقراها
                  </a>
                ) : policyQ.isPending && policyQ.fetchStatus !== "idle" ? (
                  "جاري التحميل…"
                ) : (
                  "المعمل لسه منشرش سياسة الخصوصية، فمينفعش تتسجل موافقة عليها."
                )}
              </p>
              <Check checked={agreed.resultMessages} onChange={(v) => setAgreed({ ...agreed, resultMessages: v })}>
                موافق إن المعمل يبعتله رسالة لما نتايجه تجهز (فيها رابط بس، من غير نتايج)
              </Check>
              <Check checked={agreed.marketing} onChange={(v) => setAgreed({ ...agreed, marketing: v })}>
                موافق إن المعمل يبعتله عروض وأخبار
              </Check>
            </fieldset>
          )}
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

function Check({ checked, disabled, onChange, children }: { checked: boolean; disabled?: boolean; onChange: (v: boolean) => void; children: ReactNode }) {
  return (
    <label className={`flex items-start gap-2 text-sm ${disabled ? "text-ink-3" : "text-ink"}`}>
      <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-cobalt" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>{children}</span>
    </label>
  );
}
