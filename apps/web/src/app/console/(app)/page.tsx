"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useDeferredValue, useState } from "react";
import { Input, Ltr, Notice, Panel, Select } from "@/components/ui";
import { ApiError, platformApi } from "@/lib/api";
import { Badge, currencyLabel, fmtDate, subscriptionStatus, tenantStatus, type Overview, type Page, type TenantRow, type TenantStatus } from "../model";

const PAGE_SIZE = 25;

export default function TenantsHome() {
  const overview = useQuery({ queryKey: ["overview"], queryFn: () => platformApi.get<Overview>("/v1/platform/overview") });
  const pending = useQuery({
    queryKey: ["tenants", { status: "PENDING_APPROVAL", page: 1 }],
    queryFn: () => platformApi.get<Page<TenantRow>>(`/v1/platform/tenants?status=PENDING_APPROVAL&pageSize=50`),
  });

  return (
    <div className="space-y-6">
      <h1 className="sr-only">المعامل</h1>
      <Counts overview={overview.data} />

      {pending.data && pending.data.total > 0 && (
        <Panel title={`طلبات تسجيل مستنية المراجعة (${pending.data.total})`}>
          <ul>
            {pending.data.items.map((t) => (
              <li key={t.id} className="flex flex-wrap items-center gap-x-6 gap-y-1 border-t border-line-2 px-4 py-3 first:border-t-0">
                <Link href={`/tenants/${t.id}`} className="font-medium text-cobalt hover:underline">
                  {t.nameAr}
                </Link>
                <span className="text-sm text-ink-2">
                  <Ltr>{t.slug}</Ltr>
                </span>
                <span className="text-sm text-ink-2">
                  <Ltr>{t.contactEmail}</Ltr>
                </span>
                <span className="ms-auto text-sm text-ink-3">اتسجل {fmtDate(t.createdAt)}</span>
              </li>
            ))}
          </ul>
        </Panel>
      )}

      <TenantTable />
    </div>
  );
}

function Counts({ overview }: { overview: Overview | undefined }) {
  const n = (s: TenantStatus) => overview?.tenants[s] ?? 0;
  const items: [string, React.ReactNode][] = [
    ["معامل نشطة", n("ACTIVE")],
    ["في التجربة", n("TRIAL")],
    ["متأخرة أو موقوفة", n("PAST_DUE") + n("SUSPENDED")],
    [
      "مستحق على فواتير مفتوحة",
      overview?.outstanding.length ? (
        overview.outstanding.map((o) => (
          <span key={o.currency} className="block">
            <Ltr>{o.amount}</Ltr> <span className="text-base font-medium">{currencyLabel(o.currency)}</span>
          </span>
        ))
      ) : (
        "0"
      ),
    ],
  ];
  return (
    <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-line bg-line md:grid-cols-4">
      {items.map(([k, v]) => (
        <div key={k} className="bg-paper px-4 py-4">
          <dt className="text-sm text-ink-2">{k}</dt>
          <dd className="mt-1 text-2xl font-bold">{overview ? v : <span className="text-ink-3">—</span>}</dd>
        </div>
      ))}
    </dl>
  );
}

function TenantTable() {
  const [status, setStatus] = useState<TenantStatus | "">("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const query = useDeferredValue(q.trim());

  const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
  if (status) params.set("status", status);
  if (query) params.set("q", query);
  const list = useQuery({
    queryKey: ["tenants", { status, q: query, page }],
    queryFn: () => platformApi.get<Page<TenantRow>>(`/v1/platform/tenants?${params}`),
    placeholderData: keepPreviousData,
  });
  const pages = list.data ? Math.max(1, Math.ceil(list.data.total / PAGE_SIZE)) : 1;

  return (
    <Panel
      title="كل المعامل"
      actions={
        <>
          <Input
            type="search"
            placeholder="ابحث بالاسم أو الاسم المختصر"
            aria-label="بحث"
            className="w-60"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setPage(1);
            }}
          />
          <Select
            aria-label="الحالة"
            className="w-44"
            value={status}
            onChange={(e) => {
              setStatus(e.target.value as TenantStatus | "");
              setPage(1);
            }}
          >
            <option value="">كل الحالات</option>
            {(Object.keys(tenantStatus) as TenantStatus[]).map((s) => (
              <option key={s} value={s}>
                {tenantStatus[s].label}
              </option>
            ))}
          </Select>
        </>
      }
    >
      {list.isError && (
        <div className="p-4">
          <Notice>{list.error instanceof ApiError ? list.error.message : "مش قادرين نجيب المعامل."}</Notice>
        </div>
      )}
      <div className="relative overflow-x-auto">
        <table className="w-full min-w-[760px] text-sm">
          <thead className="text-xs text-ink-3">
            <tr>
              {["المعمل", "العنوان", "الباقة", "حالة المعمل", "الاشتراك", "فروع", "نهاية الفترة"].map((h) => (
                <th key={h} className="px-4 py-2 text-start font-normal">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className={list.isPlaceholderData ? "opacity-60" : undefined}>
            {list.data?.items.map((t) => {
              const st = tenantStatus[t.status];
              const sub = t.subscription;
              return (
                <tr key={t.id} className="border-t border-line-2 hover:bg-bench/60">
                  <td className="px-4 py-2.5">
                    <Link href={`/tenants/${t.id}`} className="font-medium text-cobalt hover:underline">
                      {t.nameAr}
                    </Link>
                  </td>
                  <td className="px-4 py-2.5 text-ink-2">{t.primaryHost ? <Ltr>{t.primaryHost}</Ltr> : "—"}</td>
                  <td className="px-4 py-2.5">{sub ? <Ltr>{sub.plan.nameEn}</Ltr> : "—"}</td>
                  <td className="px-4 py-2.5">
                    <Badge tone={st.tone}>{st.label}</Badge>
                  </td>
                  <td className="px-4 py-2.5">{sub ? <Badge tone={subscriptionStatus[sub.status].tone}>{subscriptionStatus[sub.status].label}</Badge> : "—"}</td>
                  <td className="px-4 py-2.5">{t.branches}</td>
                  <td className="px-4 py-2.5 text-ink-2">{sub ? fmtDate(sub.status === "TRIALING" ? sub.trialEndsAt : sub.currentPeriodEnd) : "—"}</td>
                </tr>
              );
            })}
            {list.data?.items.length === 0 && (
              <tr>
                <td colSpan={7} className="px-4 py-10 text-center text-ink-3">
                  {query || status ? "مفيش معامل بالبحث ده." : "لسه مفيش معامل. أول ما معمل يسجّل من الموقع هيظهر هنا."}
                </td>
              </tr>
            )}
            {list.isPending && (
              <tr>
                <td colSpan={7} className="px-4 py-10 text-center text-ink-3">
                  جاري التحميل…
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {pages > 1 && (
        <footer className="flex items-center justify-between border-t border-line px-4 py-2.5 text-sm text-ink-2">
          <span>
            صفحة {page} من {pages} · {list.data?.total} معمل
          </span>
          <span className="flex gap-2">
            <button className="rounded border border-line px-2.5 py-1 disabled:opacity-40" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
              السابق
            </button>
            <button className="rounded border border-line px-2.5 py-1 disabled:opacity-40" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>
              التالي
            </button>
          </span>
        </footer>
      )}
    </Panel>
  );
}
