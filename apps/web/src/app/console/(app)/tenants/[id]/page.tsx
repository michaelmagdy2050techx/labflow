"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { Dialog } from "@/components/dialog";
import { Button, Field, Input, Ltr, Notice, Panel, Select } from "@/components/ui";
import { ApiError, platformApi } from "@/lib/api";
import { canBill, canManage, useMe } from "../../../me";
import { errorText, Item, useConsoleMutation } from "../../../shared";
import { Badge, fmtDate, subscriptionStatus, suspensionLabel, tenantStatus, type Plan, type TenantDetail } from "../../../model";
import { Entitlements } from "./entitlements";
import { Invoices } from "./invoices";

export default function TenantPage() {
  const { id } = useParams<{ id: string }>();
  const tenant = useQuery({ queryKey: ["tenant", id], queryFn: () => platformApi.get<TenantDetail>(`/v1/platform/tenants/${id}`) });

  if (tenant.isPending) return <p className="py-10 text-center text-sm text-ink-3">جاري التحميل…</p>;
  if (tenant.isError) {
    return (
      <div className="space-y-4">
        <Notice>{tenant.error instanceof ApiError && tenant.error.status === 404 ? "المعمل ده مش موجود." : errorText(tenant.error)}</Notice>
        <Link href="/" className="text-sm text-cobalt hover:underline">
          رجوع للمعامل
        </Link>
      </div>
    );
  }

  const t = tenant.data;
  const st = tenantStatus[t.status];
  const reason = suspensionLabel(t.suspensionReason);

  return (
    <div className="space-y-6">
      <nav aria-label="مسار الصفحة" className="text-sm text-ink-3">
        <Link href="/" className="hover:text-ink">
          المعامل
        </Link>{" "}
        / <span className="text-ink-2">{t.nameAr}</span>
      </nav>

      <header className="flex flex-wrap items-start gap-4">
        <div>
          <h1 className="flex flex-wrap items-center gap-3 text-2xl font-bold">
            {t.nameAr} <Badge tone={st.tone}>{st.label}</Badge>
          </h1>
          <p className="mt-1 text-sm text-ink-2">
            <Ltr>{t.nameEn}</Ltr> · <Ltr>{t.slug}</Ltr>
          </p>
          {t.status === "SUSPENDED" && reason && <p className="mt-2 text-sm text-crit">{reason}</p>}
        </div>
        <StatusActions t={t} />
      </header>

      <div className="grid gap-6 lg:grid-cols-[1fr_22rem]">
        <div className="space-y-6">
          <Subscription t={t} />
          <Invoices tenantId={t.id} hasSubscription={!!t.subscription} />
          <Entitlements t={t} />
        </div>
        <Profile t={t} />
      </div>
    </div>
  );
}

function StatusActions({ t }: { t: TenantDetail }) {
  const me = useMe();
  const [dialog, setDialog] = useState<null | "approve" | "reject" | "suspend">(null);
  const close = () => setDialog(null);
  const reactivate = useConsoleMutation(() => platformApi.post(`/v1/platform/tenants/${t.id}/reactivate`));
  if (!canManage(me)) return null;

  return (
    <div className="ms-auto flex flex-wrap gap-2">
      {t.status === "PENDING_APPROVAL" && (
        <>
          <Button tone="danger" onClick={() => setDialog("reject")}>
            رفض
          </Button>
          <Button tone="primary" onClick={() => setDialog("approve")}>
            موافقة وتشغيل
          </Button>
        </>
      )}
      {(t.status === "TRIAL" || t.status === "ACTIVE" || t.status === "PAST_DUE") && (
        <Button tone="danger" onClick={() => setDialog("suspend")}>
          إيقاف المعمل
        </Button>
      )}
      {t.status === "SUSPENDED" && (
        <div className="flex flex-col items-end gap-1">
          <Button tone="primary" busy={reactivate.isPending} onClick={() => reactivate.mutate(undefined)}>
            إعادة تشغيل
          </Button>
          {reactivate.isError && <span className="max-w-64 text-sm text-crit">{errorText(reactivate.error)}</span>}
        </div>
      )}

      <Dialog open={dialog === "approve"} onClose={close} title={`الموافقة على ${t.nameAr}`}>
        <ApproveForm t={t} onDone={close} />
      </Dialog>
      <Dialog open={dialog === "reject"} onClose={close} title={`رفض ${t.nameAr}`}>
        <ReasonForm
          t={t}
          action="reject"
          intro="المعمل مش هيقدر يدخل، والاسم المختصر هيفضل محجوز. اكتب السبب عشان يتسجل."
          submit="رفض الطلب"
          onDone={close}
        />
      </Dialog>
      <Dialog open={dialog === "suspend"} onClose={close} title={`إيقاف ${t.nameAr}`}>
        <ReasonForm
          t={t}
          action="suspend"
          intro="موظفين المعمل هيقدروا يدخلوا يشوفوا السبب ويدفعوا بس، وكل باقي النظام هيتقفل. الدفع مش هيرجّع المعمل تلقائي في الإيقاف اليدوي."
          submit="إيقاف"
          onDone={close}
        />
      </Dialog>
    </div>
  );
}

function ApproveForm({ t, onDone }: { t: TenantDetail; onDone: () => void }) {
  const plans = useQuery({ queryKey: ["plans"], queryFn: () => platformApi.get<Plan[]>("/v1/platform/plans") });
  const requested = t.tenantSettings.find((s) => s.key === "registration.requestedPlanCode")?.value;
  const active = plans.data?.filter((p) => p.isActive) ?? [];
  const [planId, setPlanId] = useState<string>("");
  const [trialDays, setTrialDays] = useState<string>("");
  const chosen = active.find((p) => p.id === planId) ?? active.find((p) => p.code === requested);
  const approve = useConsoleMutation(
    () => platformApi.post(`/v1/platform/tenants/${t.id}/approve`, { planId: chosen?.id, ...(trialDays ? { trialDays: Number(trialDays) } : {}) }),
    onDone,
  );

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        approve.mutate(undefined);
      }}
    >
      <p className="text-sm text-ink-2">
        المعمل هيبدأ فترة تجربة، وعنوانه <Ltr>{`${t.slug}.…`}</Ltr> هيشتغل على طول، وصاحب المعمل يقدر يسجل دخول.
      </p>
      <Field label="الباقة" hint={typeof requested === "string" ? `المعمل اختار: ${requested}` : undefined}>
        <Select value={chosen?.id ?? ""} onChange={(e) => setPlanId(e.target.value)} required>
          {!chosen && <option value="">اختار باقة</option>}
          {active.map((p) => (
            <option key={p.id} value={p.id}>
              {p.nameAr} ({p.code})
            </option>
          ))}
        </Select>
      </Field>
      <Field label="أيام التجربة" hint={chosen ? `فاضي = ${chosen.trialDays} يوم حسب الباقة` : undefined}>
        <Input ltr type="number" min={0} max={90} value={trialDays} onChange={(e) => setTrialDays(e.target.value)} />
      </Field>
      {approve.isError && <Notice>{errorText(approve.error)}</Notice>}
      <div className="flex justify-end gap-2">
        <Button type="button" onClick={onDone}>
          إلغاء
        </Button>
        <Button tone="primary" type="submit" busy={approve.isPending} disabled={!chosen}>
          موافقة
        </Button>
      </div>
    </form>
  );
}

function ReasonForm({ t, action, intro, submit, onDone }: { t: TenantDetail; action: "reject" | "suspend"; intro: string; submit: string; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const m = useConsoleMutation(() => platformApi.post(`/v1/platform/tenants/${t.id}/${action}`, { reason: reason.trim() }), onDone);
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        m.mutate(undefined);
      }}
    >
      <p className="text-sm text-ink-2">{intro}</p>
      <Field label="السبب">
        <textarea
          required
          minLength={3}
          maxLength={500}
          rows={3}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          className="w-full rounded-md border border-line bg-paper px-3 py-2 text-[15px]"
        />
      </Field>
      {m.isError && <Notice>{errorText(m.error)}</Notice>}
      <div className="flex justify-end gap-2">
        <Button type="button" onClick={onDone}>
          إلغاء
        </Button>
        <Button tone="danger" type="submit" busy={m.isPending} disabled={reason.trim().length < 3}>
          {submit}
        </Button>
      </div>
    </form>
  );
}

function Subscription({ t }: { t: TenantDetail }) {
  const me = useMe();
  const sub = t.subscription;
  const plans = useQuery({ queryKey: ["plans"], queryFn: () => platformApi.get<Plan[]>("/v1/platform/plans"), enabled: !!sub && canBill(me) });
  const [planId, setPlanId] = useState("");
  const [days, setDays] = useState("7");
  const change = useConsoleMutation(() => platformApi.put(`/v1/platform/tenants/${t.id}/subscription`, { action: "change_plan", planId }), () => setPlanId(""));
  const extend = useConsoleMutation(() => platformApi.put(`/v1/platform/tenants/${t.id}/subscription`, { action: "extend_trial", days: Number(days) }));

  if (!sub) {
    return (
      <Panel title="الاشتراك">
        <p className="px-4 py-6 text-sm text-ink-3">{t.status === "PENDING_APPROVAL" ? "الاشتراك بيتعمل لما توافق على المعمل." : "مفيش اشتراك."}</p>
      </Panel>
    );
  }
  const s = subscriptionStatus[sub.status];
  const err = change.error ?? extend.error;
  const blocked = change.error instanceof ApiError && change.error.code === "USAGE_EXCEEDS_PLAN" ? (change.error.details as { feature: string; limit: string; usage: number }[]) : null;

  return (
    <Panel title="الاشتراك" actions={<Badge tone={s.tone}>{s.label}</Badge>}>
      <dl className="grid gap-x-6 gap-y-3 px-4 py-4 text-sm sm:grid-cols-3">
        <Item k="الباقة">
          {sub.plan.nameAr} <span className="text-ink-3">(<Ltr>{sub.plan.code}</Ltr>)</span>
        </Item>
        {sub.status === "TRIALING" ? <Item k="التجربة بتخلص">{fmtDate(sub.trialEndsAt)}</Item> : <Item k="مدفوع لحد">{fmtDate(sub.currentPeriodEnd)}</Item>}
        {sub.graceEndsAt && <Item k="فترة السماح بتخلص">{fmtDate(sub.graceEndsAt)}</Item>}
      </dl>
      {canBill(me) && (
        <div className="flex flex-wrap items-end gap-3 border-t border-line-2 px-4 py-3">
          <form
            className="flex items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              change.mutate(undefined);
            }}
          >
            <Field label="تغيير الباقة">
              <Select value={planId} onChange={(e) => setPlanId(e.target.value)} className="w-52">
                <option value="">اختار</option>
                {plans.data
                  ?.filter((p) => p.isActive && p.id !== sub.plan.id)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.nameAr} ({p.code})
                    </option>
                  ))}
              </Select>
            </Field>
            <Button type="submit" busy={change.isPending} disabled={!planId}>
              تغيير
            </Button>
          </form>
          {sub.status === "TRIALING" && (
            <form
              className="flex items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                extend.mutate(undefined);
              }}
            >
              <Field label="مدّ التجربة (أيام)">
                <Input ltr type="number" min={1} max={90} value={days} onChange={(e) => setDays(e.target.value)} className="w-24" />
              </Field>
              <Button type="submit" busy={extend.isPending}>
                مدّ
              </Button>
            </form>
          )}
        </div>
      )}
      {err && (
        <div className="space-y-1 px-4 pb-3">
          <Notice>{errorText(err)}</Notice>
          {blocked && (
            <ul className="text-sm text-ink-2">
              {blocked.map((b) => (
                <li key={b.feature}>
                  <Ltr>{b.feature}</Ltr>: مستخدم {b.usage}، والباقة تسمح بـ {b.limit}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Panel>
  );
}

function Profile({ t }: { t: TenantDetail }) {
  const setting = (k: string) => {
    const v = t.tenantSettings.find((s) => s.key === `registration.${k}`)?.value;
    return typeof v === "string" && v ? v : null;
  };
  const owner = t.users[0];
  const terms = setting("termsAcceptedAt");
  return (
    <Panel title="بيانات المعمل" className="self-start">
      <dl className="space-y-3 px-4 py-4 text-sm">
        <Item k="الاسم القانوني">{t.legalName}</Item>
        <Item k="المدينة">{setting("city") ?? "—"}</Item>
        <Item k="إيميل التواصل">
          <Ltr>{t.contactEmail}</Ltr>
        </Item>
        <Item k="موبايل التواصل">
          <Ltr>{t.contactPhone}</Ltr>
        </Item>
        <Item k="السجل التجاري">{t.commercialRegNo ? <Ltr>{t.commercialRegNo}</Ltr> : "—"}</Item>
        <Item k="الرقم الضريبي">{t.taxNumber ? <Ltr>{t.taxNumber}</Ltr> : "—"}</Item>
        <Item k="صاحب الحساب">
          {owner ? (
            <>
              {owner.fullNameAr}
              <span className="block text-ink-2">
                <Ltr>{owner.email ?? owner.phone}</Ltr>
              </span>
            </>
          ) : (
            "—"
          )}
        </Item>
        <Item k="العناوين">
          {t.tenantDomains.length
            ? t.tenantDomains.map((d) => (
                <span key={d.id} className="block">
                  <Ltr>{d.hostname}</Ltr> {d.isPrimary && <span className="text-ink-3">(أساسي)</span>}
                </span>
              ))
            : "لسه مفيش (بيتعمل مع الموافقة)"}
        </Item>
        <Item k="التسجيل">
          {fmtDate(t.createdAt)}
          {terms && <span className="block text-ink-3">وافق على الشروط {fmtDate(terms)}</span>}
        </Item>
      </dl>
    </Panel>
  );
}
