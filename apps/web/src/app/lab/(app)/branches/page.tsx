"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { Dialog } from "@/components/dialog";
import { Button, Field, Input, Notice, Panel } from "@/components/ui";
import { ApiError } from "@/lib/api";
import { errorText, labApi, useLab, useLabMutation } from "../../context";
import { can, canEverywhere, type Branch, Tag } from "../../model";

const Form = z.object({
  code: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,15}$/, "حروف إنجليزي وأرقام، لحد 16 حرف"),
  nameAr: z.string().trim().min(2, "اكتب اسم الفرع"),
  nameEn: z.string().trim().min(2, "اكتب الاسم بالإنجليزي"),
  addressAr: z.string().trim().min(3, "اكتب العنوان"),
  addressEn: z.string().trim(),
  phone: z.string().trim(),
  email: z.union([z.literal(""), z.email("الإيميل مش صحيح")]),
});
type FormValues = z.infer<typeof Form>;

export default function Branches() {
  const c = useLab();
  const list = useQuery({ queryKey: ["branches"], queryFn: () => labApi.get<Branch[]>("/v1/branches") });
  const [editing, setEditing] = useState<Branch | "new" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const labWide = canEverywhere(c.access, "branches.manage");

  const toggle = useLabMutation((b: Branch) => labApi.post(`/v1/branches/${b.id}/${b.isActive ? "deactivate" : "activate"}`));

  return (
    <div className="mx-auto max-w-5xl">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold">الفروع</h1>
          <p className="text-sm text-ink-2">كل فرع ليه موظفينه ومواعيده. الفرع الموقوف مبيظهرش للمرضى ومينفعش يتسجل عليه شغل جديد.</p>
        </div>
        {labWide && (
          <Button tone="primary" onClick={() => setEditing("new")}>
            إضافة فرع
          </Button>
        )}
      </div>
      {(error || toggle.isError) && (
        <div className="mb-4">
          <Notice>{error ?? errorText(toggle.error)}</Notice>
        </div>
      )}

      <Panel>
        {list.isPending ? (
          <p className="px-4 py-6 text-sm text-ink-3">جاري التحميل…</p>
        ) : list.isError ? (
          <p className="px-4 py-6 text-sm text-crit">{errorText(list.error)}</p>
        ) : (
          <div className="relative overflow-x-auto">
            <table className="w-full min-w-[40rem] text-sm">
              <thead className="text-xs text-ink-3">
                <tr className="border-b border-line">
                  <th className="px-4 py-2 text-start font-medium">الكود</th>
                  <th className="px-4 py-2 text-start font-medium">الفرع</th>
                  <th className="px-4 py-2 text-start font-medium">العنوان والتليفون</th>
                  <th className="px-4 py-2 text-start font-medium">الموظفين</th>
                  <th className="px-4 py-2 text-start font-medium">الحالة</th>
                  <th className="px-4 py-2">
                    <span className="sr-only">إجراءات</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {list.data.map((b) => (
                  <tr key={b.id} className="border-b border-line-2 last:border-0">
                    <td className="px-4 py-3 font-mono text-xs" dir="ltr">
                      {b.code}
                    </td>
                    <td className="px-4 py-3">
                      <p className="font-medium">{b.nameAr}</p>
                      <p className="text-xs text-ink-3" dir="ltr">
                        {b.nameEn}
                      </p>
                    </td>
                    <td className="px-4 py-3 text-ink-2">
                      <p>{b.addressAr}</p>
                      {b.phone && (
                        <p className="text-xs" dir="ltr">
                          {b.phone}
                        </p>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <bdi>{b.staff}</bdi>
                    </td>
                    <td className="px-4 py-3">{b.isActive ? <Tag tone="ok">شغال</Tag> : <Tag>موقوف</Tag>}</td>
                    <td className="px-4 py-3">
                      <div className="flex justify-end gap-2">
                        {can(c.access, "branches.manage", b.id) && (
                          <Button className="px-2.5 py-1" onClick={() => setEditing(b)}>
                            تعديل
                          </Button>
                        )}
                        {labWide && (
                          <Button
                            className="px-2.5 py-1"
                            tone={b.isActive ? "danger" : "quiet"}
                            busy={toggle.isPending && toggle.variables?.id === b.id}
                            onClick={() => {
                              setError(null);
                              if (b.isActive && !confirm(`إيقاف ${b.nameAr}؟ الموظفين مش هيقدروا يسجلوا عليه شغل جديد.`)) return;
                              toggle.mutate(b);
                            }}
                          >
                            {b.isActive ? "إيقاف" : "تشغيل"}
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <BranchDialog branch={editing} onClose={() => setEditing(null)} />
    </div>
  );
}

function BranchDialog({ branch, onClose }: { branch: Branch | "new" | null; onClose: () => void }) {
  const isNew = branch === "new";
  const current = branch && branch !== "new" ? branch : null;
  const { register, handleSubmit, formState, reset, setError } = useForm<FormValues>({
    resolver: zodResolver(Form),
    values: {
      code: current?.code ?? "",
      nameAr: current?.nameAr ?? "",
      nameEn: current?.nameEn ?? "",
      addressAr: current?.addressAr ?? "",
      addressEn: current?.addressEn ?? "",
      phone: current?.phone ?? "",
      email: current?.email ?? "",
    },
  });
  const [failure, setFailure] = useState<string | null>(null);
  const close = () => {
    reset();
    setFailure(null);
    onClose();
  };
  const save = useLabMutation((v: FormValues) => (isNew ? labApi.post("/v1/branches", v) : labApi.patch(`/v1/branches/${current!.id}`, v)), close);

  const e = formState.errors;
  return (
    <Dialog open={branch !== null} onClose={close} title={isNew ? "إضافة فرع" : "تعديل الفرع"}>
      <form
        noValidate
        className="space-y-3"
        onSubmit={handleSubmit((v) =>
          save.mutateAsync(v).catch((err: unknown) => {
            if (err instanceof ApiError && err.code === "BRANCH_CODE_TAKEN") return setError("code", { message: err.message });
            setFailure(errorText(err));
          }),
        )}
      >
        {failure && <Notice>{failure}</Notice>}
        <div className="grid gap-3 sm:grid-cols-[8rem_1fr]">
          <Field label="الكود" hint="بيظهر على الإيصالات" error={e.code?.message}>
            <Input ltr invalid={!!e.code} {...register("code")} />
          </Field>
          <Field label="اسم الفرع" error={e.nameAr?.message}>
            <Input invalid={!!e.nameAr} {...register("nameAr")} />
          </Field>
        </div>
        <Field label="الاسم بالإنجليزي" error={e.nameEn?.message}>
          <Input ltr invalid={!!e.nameEn} {...register("nameEn")} />
        </Field>
        <Field label="العنوان" error={e.addressAr?.message}>
          <Input invalid={!!e.addressAr} {...register("addressAr")} />
        </Field>
        <Field label="العنوان بالإنجليزي (اختياري)">
          <Input ltr {...register("addressEn")} />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="التليفون (اختياري)" error={e.phone?.message}>
            <Input ltr inputMode="tel" {...register("phone")} />
          </Field>
          <Field label="الإيميل (اختياري)" error={e.email?.message}>
            <Input ltr type="email" invalid={!!e.email} {...register("email")} />
          </Field>
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" onClick={close}>
            إلغاء
          </Button>
          <Button tone="primary" type="submit" busy={formState.isSubmitting}>
            {isNew ? "إضافة الفرع" : "حفظ التعديلات"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
