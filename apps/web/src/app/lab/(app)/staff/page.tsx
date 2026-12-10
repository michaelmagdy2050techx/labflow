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
import { type Access, can, canEverywhere, fmtDate, type Role, type SetupLink, type Staff, Tag } from "../../model";

const OWNER = "OWNER";

/** Mirrors assertCanGrant on the API so the form only offers roles the API will accept. */
function canGrant(a: Access, role: Role, branchIds: string[]): boolean {
  if (a.owner) return true;
  if (!role.branchScoped) return role.permissions.every((p) => a.global.includes(p));
  return branchIds.length > 0 && branchIds.every((b) => role.permissions.every((p) => can(a, p, b)));
}

export default function StaffPage() {
  const c = useLab();
  const staff = useQuery({ queryKey: ["staff"], queryFn: () => labApi.get<Staff[]>("/v1/staff") });
  const roles = useQuery({ queryKey: ["roles"], queryFn: () => labApi.get<Role[]>("/v1/roles") });
  const [editing, setEditing] = useState<Staff | "new" | null>(null);
  const [issued, setIssued] = useState<{ name: string; setup: SetupLink } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const manage = can(c.access, "employees.manage");
  const branchName = new Map(c.branches.map((b) => [b.id, b.nameAr]));

  const toggle = useLabMutation((u: Staff) => labApi.post(`/v1/staff/${u.id}/${u.isActive ? "deactivate" : "activate"}`));
  const link = useLabMutation(
    (u: Staff) => labApi.post<SetupLink>(`/v1/staff/${u.id}/setup-link`).then((setup) => ({ name: u.fullNameAr, setup })),
    (r) => setIssued(r),
  );
  const failure = error ?? (toggle.isError ? errorText(toggle.error) : link.isError ? errorText(link.error) : null);

  return (
    <div className="mx-auto max-w-6xl">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold">الموظفين</h1>
          <p className="text-sm text-ink-2">كل موظف ليه حساب باسمه، بيدخل بإيميله أو موبايله. الصلاحيات بتيجي من الدور والفرع.</p>
        </div>
        {manage && (
          <Button tone="primary" onClick={() => setEditing("new")} disabled={!roles.data}>
            إضافة موظف
          </Button>
        )}
      </div>
      {failure && (
        <div className="mb-4">
          <Notice>{failure}</Notice>
        </div>
      )}

      <Panel>
        {staff.isPending ? (
          <p className="px-4 py-6 text-sm text-ink-3">جاري التحميل…</p>
        ) : staff.isError ? (
          <p className="px-4 py-6 text-sm text-crit">{errorText(staff.error)}</p>
        ) : (
          <ul>
            {staff.data.map((u) => {
              const self = u.id === c.user.id;
              return (
                <li key={u.id} className="flex flex-wrap items-start gap-x-6 gap-y-2 border-b border-line-2 px-4 py-3 last:border-0 lg:grid lg:grid-cols-[minmax(11rem,1fr)_minmax(11rem,1fr)_13rem_19rem]">
                  <div className="min-w-0 basis-56">
                    <p className="font-medium">
                      {u.fullNameAr}
                      {self && <span className="text-sm font-normal text-ink-3"> (انت)</span>}
                    </p>
                    <p className="text-xs text-ink-3" dir="ltr">
                      {[u.email, u.phone].filter(Boolean).join("  ")}
                    </p>
                  </div>
                  <div className="min-w-0 flex-1 basis-56 text-sm">
                    <p>{u.isOwner ? "صاحب المعمل" : u.roles.map((r) => r.nameAr + (r.branchId ? ` (${branchName.get(r.branchId) ?? "فرع"})` : "")).join("، ") || "—"}</p>
                    <p className="text-xs text-ink-3">{u.isOwner ? "كل الفروع" : u.branchIds.map((b) => branchName.get(b) ?? "فرع آخر").join("، ")}</p>
                  </div>
                  <div className="flex basis-48 flex-wrap items-center gap-1.5">
                    {!u.isActive && <Tag tone="crit">موقوف</Tag>}
                    {u.isActive && !u.hasPassword && <Tag tone="warn">لسه مختارش كلمة السر</Tag>}
                    {u.mfaEnabled && <Tag tone="info">تحقق بخطوتين</Tag>}
                    {u.hasPassword && <span className="text-xs text-ink-3">آخر دخول: {u.lastLoginAt ? fmtDate(u.lastLoginAt, true) : "لسه"}</span>}
                  </div>
                  {manage && !u.isOwner && !self && (
                    <div className="ms-auto flex flex-wrap gap-2 lg:justify-end">
                      <Button className="px-2.5 py-1" onClick={() => setEditing(u)} disabled={!roles.data}>
                        تعديل
                      </Button>
                      {u.isActive && (
                        <Button className="px-2.5 py-1" busy={link.isPending && link.variables?.id === u.id} onClick={() => link.mutate(u)}>
                          {u.hasPassword ? "رابط كلمة سر جديدة" : "رابط جديد"}
                        </Button>
                      )}
                      <Button
                        className="px-2.5 py-1"
                        tone={u.isActive ? "danger" : "quiet"}
                        busy={toggle.isPending && toggle.variables?.id === u.id}
                        onClick={() => {
                          setError(null);
                          if (u.isActive && !confirm(`إيقاف حساب ${u.fullNameAr}؟ هيتقفل من كل الأجهزة فوراً.`)) return;
                          toggle.mutate(u);
                        }}
                      >
                        {u.isActive ? "إيقاف" : "تشغيل"}
                      </Button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Panel>

      {roles.data && (
        <StaffDialog
          target={editing}
          roles={roles.data}
          onClose={() => setEditing(null)}
          onCreated={(name, setup) => {
            setEditing(null);
            setIssued({ name, setup });
          }}
        />
      )}
      <LinkDialog issued={issued} onClose={() => setIssued(null)} />
    </div>
  );
}

const Form = z
  .object({
    fullNameAr: z.string().trim().min(2, "اكتب الاسم"),
    fullNameEn: z.string().trim(),
    email: z.union([z.literal(""), z.email("الإيميل مش صحيح")]),
    phone: z.string().trim(),
    branchIds: z.array(z.string()).min(1, "اختار فرع واحد على الأقل"),
    roleIds: z.array(z.string()).min(1, "اختار دور واحد على الأقل"),
  })
  .refine((v) => v.email || v.phone, { path: ["phone"], message: "لازم إيميل أو موبايل عشان يدخل بيه" });
type FormValues = z.infer<typeof Form>;

function StaffDialog({
  target,
  roles,
  onClose,
  onCreated,
}: {
  target: Staff | "new" | null;
  roles: Role[];
  onClose: () => void;
  onCreated: (name: string, setup: SetupLink) => void;
}) {
  const c = useLab();
  const isNew = target === "new";
  const current = target && target !== "new" ? target : null;
  const branches = c.branches.filter((b) => b.isActive && can(c.access, "employees.manage", b.id));
  const { register, handleSubmit, formState, reset, control, watch, setError } = useForm<FormValues>({
    resolver: zodResolver(Form),
    values: {
      fullNameAr: current?.fullNameAr ?? "",
      fullNameEn: current?.fullNameEn ?? "",
      email: current?.email ?? "",
      phone: current?.phone ?? "",
      branchIds: current?.branchIds ?? (branches.length === 1 ? [branches[0]!.id] : []),
      roleIds: current ? [...new Set(current.roles.map((r) => r.roleId))] : [],
    },
  });
  const [failure, setFailure] = useState<string | null>(null);
  const close = () => {
    reset();
    setFailure(null);
    onClose();
  };
  const selectedBranches = watch("branchIds");

  const save = useLabMutation(async (v: FormValues) => {
    const body = {
      fullNameAr: v.fullNameAr,
      fullNameEn: v.fullNameEn || undefined,
      email: v.email,
      phone: v.phone,
      branchIds: v.branchIds,
      roles: v.roleIds.map((roleId) => ({ roleId, branchId: null })),
    };
    if (isNew) {
      const r = await labApi.post<Staff & { setup: SetupLink }>("/v1/staff", body);
      onCreated(r.fullNameAr, r.setup);
    } else {
      // Only what changed: access changes need more rights than a name or phone change.
      const d = formState.dirtyFields;
      const patch = {
        ...(d.fullNameAr && { fullNameAr: v.fullNameAr }),
        ...(d.fullNameEn && { fullNameEn: v.fullNameEn || null }),
        ...(d.email && { email: v.email }),
        ...(d.phone && { phone: v.phone }),
        ...((d.branchIds || d.roleIds) && { branchIds: body.branchIds, roles: body.roles }),
      };
      if (Object.keys(patch).length) await labApi.patch(`/v1/staff/${current!.id}`, patch);
      close();
    }
  });

  const e = formState.errors;
  const offered = roles.filter((r) => r.key !== OWNER);
  return (
    <Dialog open={target !== null} onClose={close} title={isNew ? "إضافة موظف" : "تعديل بيانات الموظف"} wide>
      <form
        noValidate
        className="space-y-3"
        onSubmit={handleSubmit((v) =>
          save.mutateAsync(v).catch((err: unknown) => {
            if (err instanceof ApiError && err.code === "STAFF_CONTACT_TAKEN") return setError("phone", { message: err.message });
            if (err instanceof ApiError && err.code === "MFA_REQUIRED") return setFailure("الدور ده فيه صلاحيات حساسة. اخرج وادخل تاني بكود التحقق، وبعدين جرب.");
            setFailure(errorText(err));
          }),
        )}
      >
        {failure && <Notice>{failure}</Notice>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="الاسم" error={e.fullNameAr?.message}>
            <Input invalid={!!e.fullNameAr} {...register("fullNameAr")} />
          </Field>
          <Field label="الاسم بالإنجليزي (اختياري)">
            <Input ltr {...register("fullNameEn")} />
          </Field>
          <Field label="الإيميل" hint="لو موجود، رابط كلمة السر بيتبعت عليه" error={e.email?.message}>
            <Input ltr type="email" invalid={!!e.email} {...register("email")} />
          </Field>
          <Field label="الموبايل" error={e.phone?.message}>
            <Input ltr inputMode="tel" invalid={!!e.phone} {...register("phone")} />
          </Field>
        </div>

        <Controller
          control={control}
          name="branchIds"
          render={({ field }) => (
            <fieldset>
              <legend className="mb-1 text-sm font-medium text-ink-2">بيشتغل في</legend>
              <div className="flex flex-wrap gap-2">
                {branches.map((b) => (
                  <label key={b.id} className="flex items-center gap-2 rounded-md border border-line px-2.5 py-1.5 text-sm has-[:checked]:border-cobalt has-[:checked]:bg-cobalt-wash">
                    <input
                      type="checkbox"
                      checked={field.value.includes(b.id)}
                      onChange={(ev) => field.onChange(ev.target.checked ? [...field.value, b.id] : field.value.filter((x) => x !== b.id))}
                    />
                    {b.nameAr}
                  </label>
                ))}
              </div>
              {e.branchIds && <p className="mt-1 text-sm text-crit">{e.branchIds.message}</p>}
            </fieldset>
          )}
        />

        <Controller
          control={control}
          name="roleIds"
          render={({ field }) => (
            <fieldset>
              <legend className="mb-1 text-sm font-medium text-ink-2">الدور</legend>
              <div className="grid gap-1.5 sm:grid-cols-2">
                {offered.map((r) => {
                  const allowed = canGrant(c.access, r, selectedBranches);
                  const checked = field.value.includes(r.id);
                  return (
                    <label key={r.id} className={`flex items-start gap-2 rounded-md border border-line px-2.5 py-1.5 text-sm has-[:checked]:border-cobalt has-[:checked]:bg-cobalt-wash ${allowed || checked ? "" : "opacity-60"}`}>
                      <input
                        type="checkbox"
                        className="mt-1"
                        checked={checked}
                        disabled={!allowed && !checked}
                        onChange={(ev) => field.onChange(ev.target.checked ? [...field.value, r.id] : field.value.filter((x) => x !== r.id))}
                      />
                      <span>
                        {r.nameAr}
                        <span className="block text-xs text-ink-3">
                          {r.branchScoped ? "في فروعه بس" : "على مستوى المعمل"}
                          {!allowed && " · صلاحياته أكبر من صلاحياتك"}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
              {e.roleIds && <p className="mt-1 text-sm text-crit">{e.roleIds.message}</p>}
            </fieldset>
          )}
        />

        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" onClick={close}>
            إلغاء
          </Button>
          <Button tone="primary" type="submit" busy={formState.isSubmitting}>
            {isNew ? "إضافة وإرسال الرابط" : "حفظ التعديلات"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function LinkDialog({ issued, onClose }: { issued: { name: string; setup: SetupLink } | null; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const close = () => {
    setCopied(false);
    onClose();
  };
  const s = issued?.setup;
  return (
    <Dialog open={issued !== null} onClose={close} title="رابط اختيار كلمة السر">
      {s && (
        <div className="space-y-3 text-sm">
          {s.emailed ? (
            <p>اتبعت رابط على إيميل {issued.name}. الرابط صالح لحد {fmtDate(s.expiresAt, true)} ولمرة واحدة.</p>
          ) : (
            <>
              <p>
                {issued.name} ملوش إيميل، فابعتله الرابط ده بنفسك (واتساب مثلاً). الرابط صالح لحد {fmtDate(s.expiresAt, true)} ولمرة واحدة، ومحدش غيره المفروض يفتحه.
              </p>
              <code dir="ltr" className="block select-all break-all rounded bg-bench px-2 py-2 text-left text-xs">
                {s.link}
              </code>
            </>
          )}
          <div className="flex justify-end gap-2 pt-1">
            {s.link && (
              <Button
                onClick={async () => {
                  await navigator.clipboard.writeText(s.link!).then(() => setCopied(true)).catch(() => setCopied(false));
                }}
              >
                {copied ? "اتنسخ" : "نسخ الرابط"}
              </Button>
            )}
            <Button tone="primary" onClick={close}>
              تمام
            </Button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
