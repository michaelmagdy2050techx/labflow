"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";
import { Dialog } from "@/components/dialog";
import { Button, Field, Input, Notice, Panel } from "@/components/ui";
import { ApiError } from "@/lib/api";
import { errorText, labApi, useLab, useLabMutation } from "../../context";
import { can, moduleLabel, type Permission, type Role, Tag } from "../../model";

const OWNER = "OWNER";

export default function RolesPage() {
  const c = useLab();
  const roles = useQuery({ queryKey: ["roles"], queryFn: () => labApi.get<Role[]>("/v1/roles") });
  const catalog = useQuery({ queryKey: ["permissions"], queryFn: () => labApi.get<Permission[]>("/v1/permissions"), staleTime: Infinity });
  const [open, setOpen] = useState<Role | "new" | null>(null);
  const manage = can(c.access, "roles.manage");
  const remove = useLabMutation((r: Role) => labApi.delete(`/v1/roles/${r.id}`));

  return (
    <div className="mx-auto max-w-5xl">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold">الأدوار والصلاحيات</h1>
          <p className="text-sm text-ink-2">
            الدور بيحدد الموظف يقدر يعمل إيه. الأدوار الأساسية جاهزة وتقدر تعدّل صلاحياتها، أو تعمل دور جديد. محدش يقدر يدّي صلاحية هو نفسه معندوش.
          </p>
        </div>
        {manage && (
          <Button tone="primary" onClick={() => setOpen("new")} disabled={!catalog.data}>
            دور جديد
          </Button>
        )}
      </div>
      {remove.isError && (
        <div className="mb-4">
          <Notice>{errorText(remove.error)}</Notice>
        </div>
      )}

      <Panel>
        {roles.isPending ? (
          <p className="px-4 py-6 text-sm text-ink-3">جاري التحميل…</p>
        ) : roles.isError ? (
          <p className="px-4 py-6 text-sm text-crit">{errorText(roles.error)}</p>
        ) : (
          <ul>
            {roles.data.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-line-2 px-4 py-3 last:border-0">
                <div className="min-w-0 flex-1 basis-56">
                  <p className="font-medium">
                    {r.nameAr} <span className="text-xs font-normal text-ink-3" dir="ltr">{r.nameEn}</span>
                  </p>
                  <p className="mt-0.5 flex flex-wrap gap-1.5 text-xs text-ink-3">
                    {r.isSystem ? <Tag>أساسي</Tag> : <Tag tone="info">خاص بالمعمل</Tag>}
                    <Tag>{r.branchScoped ? "في فروع الموظف" : "على مستوى المعمل"}</Tag>
                  </p>
                </div>
                <p className="basis-40 text-sm text-ink-2">
                  {r.key === OWNER ? "كل الصلاحيات" : `${r.permissions.length} صلاحية`} · {r.assigned} موظف
                </p>
                <div className="ms-auto flex gap-2">
                  <Button className="px-2.5 py-1" onClick={() => setOpen(r)} disabled={!catalog.data}>
                    {manage && r.key !== OWNER ? "تعديل" : "عرض"}
                  </Button>
                  {manage && !r.isSystem && (
                    <Button
                      className="px-2.5 py-1"
                      tone="danger"
                      busy={remove.isPending && remove.variables?.id === r.id}
                      onClick={() => confirm(`مسح دور "${r.nameAr}"؟`) && remove.mutate(r)}
                    >
                      مسح
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      {catalog.data && <RoleDialog target={open} catalog={catalog.data} editable={manage} onClose={() => setOpen(null)} />}
    </div>
  );
}

const Form = z.object({
  nameAr: z.string().trim().min(2, "اكتب اسم الدور"),
  nameEn: z.string().trim().min(2, "اكتب الاسم بالإنجليزي"),
  branchScoped: z.boolean(),
  permissions: z.array(z.string()),
});
type FormValues = z.infer<typeof Form>;

function RoleDialog({ target, catalog, editable, onClose }: { target: Role | "new" | null; catalog: Permission[]; editable: boolean; onClose: () => void }) {
  const c = useLab();
  const isNew = target === "new";
  const current = target && target !== "new" ? target : null;
  const readOnly = !editable || current?.key === OWNER;
  const { register, handleSubmit, formState, reset, control, setError } = useForm<FormValues>({
    resolver: zodResolver(Form),
    values: {
      nameAr: current?.nameAr ?? "",
      nameEn: current?.nameEn ?? "",
      branchScoped: current?.branchScoped ?? true,
      permissions: current?.permissions ?? [],
    },
  });
  const [failure, setFailure] = useState<string | null>(null);
  const close = () => {
    reset();
    setFailure(null);
    onClose();
  };
  const save = useLabMutation((v: FormValues) => (isNew ? labApi.post("/v1/roles", v) : labApi.put(`/v1/roles/${current!.id}`, current!.isSystem ? { permissions: v.permissions } : v)), close);
  // Changing a permission (either way) needs holding it lab-wide.
  const mine = (key: string) => c.access.owner || c.access.global.includes(key);

  const modules = [...new Set(catalog.map((p) => p.module))];
  const e = formState.errors;
  return (
    <Dialog open={target !== null} onClose={close} title={isNew ? "دور جديد" : current?.nameAr ?? ""} wide>
      <form
        noValidate
        className="space-y-4"
        onSubmit={handleSubmit((v) =>
          save.mutateAsync(v).catch((err: unknown) => {
            if (err instanceof ApiError && err.code === "ROLE_NAME_TAKEN") return setError("nameAr", { message: err.message });
            if (err instanceof ApiError && err.code === "MFA_REQUIRED") return setFailure("تعديل الأدوار محتاج تأكيد بالتحقق بخطوتين خلال آخر 12 ساعة. اخرج وادخل تاني بالكود.");
            setFailure(errorText(err));
          }),
        )}
      >
        {failure && <Notice>{failure}</Notice>}
        {current?.key === OWNER && <Notice tone="ok">دور صاحب المعمل عنده كل الصلاحيات دايماً ومبيتعدّلش.</Notice>}
        {(isNew || (current && !current.isSystem)) && !readOnly && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="اسم الدور" error={e.nameAr?.message}>
              <Input invalid={!!e.nameAr} {...register("nameAr")} />
            </Field>
            <Field label="الاسم بالإنجليزي" error={e.nameEn?.message}>
              <Input ltr invalid={!!e.nameEn} {...register("nameEn")} />
            </Field>
            {current?.assigned ? (
              <p className="text-sm text-ink-2 sm:col-span-2">
                {current.branchScoped ? "بيسري في فروع الموظف بس." : "بيسري على المعمل كله."} لتغيير النطاق شيل الدور من الموظفين الأول.
              </p>
            ) : (
              <label className="flex items-start gap-2 text-sm sm:col-span-2">
                <input type="checkbox" className="mt-1" {...register("branchScoped")} />
                <span>
                  الصلاحيات تسري في الفروع اللي الموظف شغال فيها بس
                  <span className="block text-xs text-ink-3">لو مش متعلّمة، الدور بيسري على المعمل كله (للإدارة والحسابات مثلاً).</span>
                </span>
              </label>
            )}
          </div>
        )}

        <Controller
          control={control}
          name="permissions"
          render={({ field }) => (
            <div className="max-h-[55vh] space-y-4 overflow-y-auto pe-1">
              {modules.map((m) => (
                <fieldset key={m}>
                  <legend className="mb-1.5 text-sm font-semibold">{moduleLabel[m] ?? m}</legend>
                  <div className="grid gap-1 sm:grid-cols-2">
                    {catalog
                      .filter((p) => p.module === m)
                      .map((p) => {
                        const checked = current?.key === OWNER || field.value.includes(p.key);
                        return (
                          <label key={p.key} className={`flex items-start gap-2 rounded px-1.5 py-1 text-sm ${!readOnly && !mine(p.key) ? "opacity-60" : ""}`}>
                            <input
                              type="checkbox"
                              className="mt-1"
                              checked={checked}
                              disabled={readOnly || !mine(p.key)}
                              onChange={(ev) => field.onChange(ev.target.checked ? [...field.value, p.key] : field.value.filter((x) => x !== p.key))}
                            />
                            <span>
                              {p.descriptionAr}
                              {p.sensitive && <span className="ms-1.5 text-xs text-warn">حساسة</span>}
                            </span>
                          </label>
                        );
                      })}
                  </div>
                </fieldset>
              ))}
            </div>
          )}
        />
        <p className="text-xs text-ink-3">الصلاحيات الحساسة بتطلب من اللي عنده الدور ده يفعّل التحقق بخطوتين، وبتتأكد بالكود كل 12 ساعة.</p>

        <div className="flex justify-end gap-2">
          <Button type="button" onClick={close}>
            {readOnly ? "قفل" : "إلغاء"}
          </Button>
          {!readOnly && (
            <Button tone="primary" type="submit" busy={formState.isSubmitting}>
              {isNew ? "إنشاء الدور" : "حفظ الصلاحيات"}
            </Button>
          )}
        </div>
      </form>
    </Dialog>
  );
}
