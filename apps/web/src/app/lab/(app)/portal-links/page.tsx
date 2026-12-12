"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { Dialog } from "@/components/dialog";
import { Button, Field, Input, Notice, Panel, Select } from "@/components/ui";
import { errorText, labApi, useLab, useLabMutation } from "../../context";
import { can, fmtDate } from "../../model";

type Status = "PENDING" | "APPROVED" | "REJECTED";
type Relation = "SELF" | "SPOUSE" | "CHILD" | "PARENT" | "SIBLING" | "OTHER";

/** Who the record is to the person holding the account. */
const relationLabel: Record<Relation, string> = {
  SELF: "صاحب الحساب نفسه",
  SPOUSE: "زوج / زوجة صاحب الحساب",
  CHILD: "ابن / بنت صاحب الحساب",
  PARENT: "أب / أم صاحب الحساب",
  SIBLING: "أخ / أخت صاحب الحساب",
  OTHER: "قريب تاني",
};
const relations = Object.keys(relationLabel) as Relation[];

interface LinkRequest {
  id: string;
  status: Status;
  relation: Relation | null;
  reason: string | null;
  createdAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
  account: { id: string; email: string; lastLoginAt: string | null; people: { id: string; patientNo: string; fullNameAr: string; relation: Relation }[] };
  patient: { id: string; patientNo: string; fullNameAr: string; sex: "MALE" | "FEMALE" | null; birthDate: string | null; phone: string | null; email: string | null };
}

const filters: { key: Status; label: string }[] = [
  { key: "PENDING", label: "مستنية موافقتك" },
  { key: "APPROVED", label: "اتربطت" },
  { key: "REJECTED", label: "مرفوضة أو اتفكت" },
];

/**
 * Records the lab holds that someone asked to see in their online account. Signing in with the email on a record
 * raises a request; the record stays hidden from that account until staff approve it here.
 */
export default function PortalLinks() {
  const c = useLab();
  const [status, setStatus] = useState<Status>("PENDING");
  const list = useQuery({ queryKey: ["portal-links", status], queryFn: () => labApi.get<{ items: LinkRequest[] }>(`/v1/portal-links?status=${status}`) });
  const summary = useQuery({ queryKey: ["portal-links", "summary"], queryFn: () => labApi.get<{ pending: number }>("/v1/portal-links/summary") });
  const allowed = can(c.access, "patients.update") && c.modules.includes("module.online_booking");

  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <div>
        <h1 className="text-xl font-bold">ربط حسابات المرضى أونلاين</h1>
        <p className="max-w-prose text-sm text-ink-2">
          لما حد يدخل حسابه على موقع المعمل بإيميل متسجل على ملف عندك، الملف مش بيظهر له غير بعد موافقتك هنا. اتأكد إن الملف بتاعه أو بتاع حد من عيلته (بالتليفون مثلاً) قبل ما توافق.
        </p>
      </div>

      {!allowed ? (
        <Notice>الصفحة دي لمين عنده صلاحية تعديل بيانات المرضى، وفي باقة فيها الحجز أونلاين.</Notice>
      ) : (
        <>
          <div className="flex flex-wrap gap-1" role="group" aria-label="الحالة">
            {filters.map((f) => (
              <button
                key={f.key}
                type="button"
                aria-pressed={status === f.key}
                onClick={() => setStatus(f.key)}
                className={`rounded-md border px-3 py-1.5 text-sm ${status === f.key ? "border-cobalt bg-cobalt text-white" : "border-line bg-paper hover:bg-bench"}`}
              >
                {f.label}
                {f.key === "PENDING" && summary.data?.pending ? <span className={`ms-1.5 text-xs ${status === f.key ? "text-white/80" : "text-ink-3"}`}>({summary.data.pending})</span> : null}
              </button>
            ))}
          </div>

          {list.isPending ? (
            <p className="text-sm text-ink-3">جاري التحميل…</p>
          ) : list.isError ? (
            <Notice>{errorText(list.error)}</Notice>
          ) : list.data.items.length === 0 ? (
            <Panel>
              <p className="p-6 text-center text-sm text-ink-2">
                {status === "PENDING" ? "مفيش طلبات مستنية. أول ما حد يدخل بإيميل متسجل على ملف عندك هيظهر طلبه هنا." : "مفيش طلبات بالحالة دي."}
              </p>
            </Panel>
          ) : (
            <ul className="space-y-3">
              {list.data.items.map((r) => (
                <RequestCard key={r.id} r={r} />
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

function RequestCard({ r }: { r: LinkRequest }) {
  // everyone else the account holds; this record itself shows on the left
  const others = r.account.people.filter((p) => p.id !== r.patient.id);
  const holder = others.some((p) => p.relation === "SELF");
  const [relation, setRelation] = useState<Relation | "">(r.status === "PENDING" ? (holder ? "" : "SELF") : (r.relation ?? ""));
  const [rejecting, setRejecting] = useState(false);
  const approve = useLabMutation(() => labApi.post(`/v1/portal-links/${r.id}/approve`, { relation }));
  const name = r.patient.fullNameAr;

  return (
    <li className="rounded-lg border border-line bg-paper" data-testid={`link-${name}`}>
      <div className="grid gap-4 p-4 sm:grid-cols-2">
        <section>
          <h2 className="text-xs text-ink-3">الملف اللي عندك</h2>
          <p className="mt-0.5 font-semibold">
            <Link href={`/patients/${r.patient.id}`} className="text-cobalt-ink hover:underline">
              {name}
            </Link>{" "}
            <bdi dir="ltr" className="text-sm font-normal text-ink-3">
              {r.patient.patientNo}
            </bdi>
          </p>
          <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 text-sm">
            <dt className="text-ink-3">الموبايل</dt>
            <dd>{r.patient.phone ? <bdi dir="ltr">{r.patient.phone}</bdi> : "—"}</dd>
            <dt className="text-ink-3">الميلاد</dt>
            <dd>{r.patient.birthDate ? fmtDate(r.patient.birthDate) : "—"}</dd>
            <dt className="text-ink-3">إيميل الملف</dt>
            <dd className="truncate">{r.patient.email ? <bdi dir="ltr">{r.patient.email}</bdi> : "—"}</dd>
          </dl>
        </section>
        <section>
          <h2 className="text-xs text-ink-3">الحساب اللي طالبه</h2>
          <p className="mt-0.5 truncate font-semibold">
            <bdi dir="ltr">{r.account.email}</bdi>
          </p>
          <p className="text-sm text-ink-2">{r.account.lastLoginAt ? `آخر دخول ${fmtDate(r.account.lastLoginAt, true)}` : "لسه مدخلش"}</p>
          <p className="mt-1 text-sm">
            <span className="text-ink-3">{r.status === "APPROVED" ? "في الحساب كمان: " : "في الحساب دلوقتي: "}</span>
            {others.length === 0 ? (r.status === "APPROVED" ? "مفيش حد تاني" : "مفيش حد") : others.map((p) => `${p.fullNameAr} (${relationLabel[p.relation]})`).join("، ")}
          </p>
        </section>
      </div>

      <div className="flex flex-wrap items-end gap-2 border-t border-line bg-bench/50 px-4 py-3">
        {r.status === "APPROVED" ? (
          <>
            <p className="text-sm">
              اتربط كـ <b>{r.relation ? relationLabel[r.relation] : ""}</b>
              <span className="text-ink-3">
                {" "}
                · {r.decidedBy ?? ""} {r.decidedAt ? fmtDate(r.decidedAt, true) : ""}
              </span>
            </p>
            <Button className="ms-auto" tone="danger" onClick={() => setRejecting(true)} data-testid={`link-unlink-${name}`}>
              فك الربط
            </Button>
          </>
        ) : (
          <>
            {r.status === "REJECTED" && (
              <p className="basis-full text-sm text-ink-2">
                اترفض{r.decidedBy ? ` بواسطة ${r.decidedBy}` : ""} {r.decidedAt ? fmtDate(r.decidedAt, true) : ""}
                {r.reason ? ` — ${r.reason}` : ""}
              </p>
            )}
            {r.status === "PENDING" && <p className="basis-full text-xs text-ink-3">الطلب من {fmtDate(r.createdAt, true)}</p>}
            <Field label="الملف ده يبقى">
              <Select value={relation} onChange={(e) => setRelation(e.target.value as Relation | "")} data-testid={`link-relation-${name}`}>
                <option value="">اختار</option>
                {relations.map((k) => (
                  <option key={k} value={k} disabled={k === "SELF" && holder}>
                    {relationLabel[k]}
                  </option>
                ))}
              </Select>
            </Field>
            <Button tone="primary" disabled={!relation} busy={approve.isPending} onClick={() => approve.mutate(undefined)} data-testid={`link-approve-${name}`}>
              وافق واربط
            </Button>
            {r.status === "PENDING" && (
              <Button tone="danger" onClick={() => setRejecting(true)} data-testid={`link-reject-${name}`}>
                ارفض
              </Button>
            )}
          </>
        )}
        {approve.isError && (
          <div className="basis-full">
            <Notice>{errorText(approve.error)}</Notice>
          </div>
        )}
      </div>
      {rejecting && <RejectDialog r={r} onClose={() => setRejecting(false)} />}
    </li>
  );
}

function RejectDialog({ r, onClose }: { r: LinkRequest; onClose: () => void }) {
  const [reason, setReason] = useState("");
  const unlink = r.status === "APPROVED";
  const reject = useLabMutation(() => labApi.post(`/v1/portal-links/${r.id}/reject`, reason.trim() ? { reason: reason.trim() } : {}), onClose);
  return (
    <Dialog open onClose={onClose} title={unlink ? "فك ربط الملف" : "رفض الطلب"}>
      <p className="mb-3 text-sm text-ink-2">
        {unlink
          ? `ملف ${r.patient.fullNameAr} هيختفي من حساب ${r.account.email} فوراً، بنتايجه وفواتيره.`
          : `ملف ${r.patient.fullNameAr} مش هيظهر في حساب ${r.account.email}، ومش هيتطلب تاني لما يدخل.`}
      </p>
      <Field label="السبب (للمعمل بس، المريض مش هيشوفه)">
        <Input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
      </Field>
      {reject.isError && (
        <div className="mt-3">
          <Notice>{errorText(reject.error)}</Notice>
        </div>
      )}
      <div className="mt-4 flex gap-2">
        <Button tone="danger" className="flex-1" busy={reject.isPending} onClick={() => reject.mutate(undefined)} data-testid="confirm-reject">
          {unlink ? "فك الربط" : "ارفض"}
        </Button>
        <Button onClick={onClose}>رجوع</Button>
      </div>
    </Dialog>
  );
}
