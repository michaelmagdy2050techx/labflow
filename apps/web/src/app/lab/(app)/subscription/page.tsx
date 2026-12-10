"use client";

import { useQuery } from "@tanstack/react-query";
import { Panel } from "@/components/ui";
import { errorText, labApi } from "../../context";
import { fmtDate, type SubscriptionStatus, subscriptionStatusLabel, Tag, type TenantStatus, tenantStatusLabel } from "../../model";

interface SubscriptionView {
  tenantStatus: TenantStatus;
  subscription: {
    status: SubscriptionStatus;
    interval: "MONTHLY" | "ANNUAL";
    currentPeriodEnd: string;
    trialEndsAt: string | null;
    graceEndsAt: string | null;
    cancelAtPeriodEnd: boolean;
    plan: { code: string; nameAr: string; nameEn: string };
  } | null;
  entitlements: Record<string, { enabled: boolean; limit: string | null }>;
  usage: Record<string, number>;
  features: { key: string; category: "limits" | "modules" | "features"; nameAr: string }[];
}

export default function Subscription() {
  const q = useQuery({ queryKey: ["subscription"], queryFn: () => labApi.get<SubscriptionView>("/v1/subscription") });

  if (q.isPending) return <p className="text-sm text-ink-3">جاري التحميل…</p>;
  if (q.isError) return <p className="text-sm text-crit">{errorText(q.error)}</p>;
  const { subscription: s, entitlements: ent, usage, features, tenantStatus } = q.data;
  const limits = features.filter((f) => f.category === "limits");
  const included = features.filter((f) => f.category !== "limits" && ent[f.key]?.enabled);

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div>
        <h1 className="text-xl font-bold">الاشتراك</h1>
        <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-ink-2">
          حالة المعمل: <Tag tone={tenantStatus === "ACTIVE" ? "ok" : tenantStatus === "TRIAL" ? "info" : "warn"}>{tenantStatusLabel[tenantStatus]}</Tag>
        </p>
      </div>

      <Panel title="الباقة">
        {s ? (
          <dl className="grid gap-4 px-4 py-4 text-sm sm:grid-cols-3">
            <div>
              <dt className="text-ink-3">الباقة</dt>
              <dd className="mt-0.5 font-medium">
                {s.plan.nameAr} · {s.interval === "ANNUAL" ? "سنوي" : "شهري"}
              </dd>
            </div>
            <div>
              <dt className="text-ink-3">الحالة</dt>
              <dd className="mt-0.5">{subscriptionStatusLabel[s.status]}</dd>
            </div>
            <div>
              <dt className="text-ink-3">{s.status === "TRIALING" ? "التجربة بتخلص" : "الفترة الحالية بتخلص"}</dt>
              <dd className="mt-0.5">{fmtDate(s.status === "TRIALING" ? s.trialEndsAt : s.currentPeriodEnd)}</dd>
            </div>
            {s.graceEndsAt && (
              <div className="sm:col-span-3">
                <dt className="text-ink-3">آخر مهلة للسداد</dt>
                <dd className="mt-0.5 text-warn">{fmtDate(s.graceEndsAt)}</dd>
              </div>
            )}
          </dl>
        ) : (
          <p className="px-4 py-4 text-sm text-ink-2">مفيش اشتراك متسجل للمعمل.</p>
        )}
      </Panel>

      <Panel title="الحدود والاستخدام">
        <ul>
          {limits.map((f) => {
            const e = ent[f.key];
            const used = usage[f.key];
            const limit = !e?.enabled ? "مش متاح" : e.limit === null ? "مفتوح" : e.limit;
            const full = e?.enabled && e.limit !== null && used !== undefined && used >= Number(e.limit);
            return (
              <li key={f.key} className="flex items-center justify-between gap-4 border-b border-line-2 px-4 py-2.5 text-sm last:border-0">
                <span>{f.nameAr}</span>
                <span className={full ? "font-medium text-warn" : "text-ink-2"}>
                  {used !== undefined && (
                    <>
                      <bdi>{used}</bdi> من{" "}
                    </>
                  )}
                  <bdi>{limit}</bdi>
                </span>
              </li>
            );
          })}
        </ul>
      </Panel>

      <Panel title="المتاح في الباقة">
        {included.length ? (
          <ul className="flex flex-wrap gap-2 px-4 py-4">
            {included.map((f) => (
              <li key={f.key}>
                <Tag tone="ok">{f.nameAr}</Tag>
              </li>
            ))}
          </ul>
        ) : (
          <p className="px-4 py-4 text-sm text-ink-2">مفيش إضافات مفعّلة.</p>
        )}
      </Panel>

      <p className="text-sm text-ink-3">لتغيير الباقة أو دفع فاتورة، كلّم إدارة المنصة. الدفع أونلاين من هنا لسه مش متاح.</p>
    </div>
  );
}
