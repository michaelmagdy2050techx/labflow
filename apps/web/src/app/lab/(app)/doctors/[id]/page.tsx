"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { Dialog } from "@/components/dialog";
import { Money } from "@/components/lab";
import { Button, Field, Notice, Panel, Select } from "@/components/ui";
import { errorText, labApi, useLab, useLabMutation } from "../../../context";
import { can, type ContractList, contractStatusLabel, contractTone, contractTypeLabel, currencyLabel, type Doctor, drName, feeBasisLabel, fmtDay, type ReferralStats, Tag } from "../../../model";
import { CONTRACTS_READ, ContractForm, labWide, MANAGE } from "../contracts/parts";
import { DoctorForm } from "../shared";

const monthName = (m: string) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString("ar-EG-u-nu-latn", { month: "long", year: "numeric", timeZone: "UTC" });

export default function DoctorPage() {
  const { id } = useParams<{ id: string }>();
  const c = useLab();
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [contracting, setContracting] = useState(false);
  const d = useQuery({ queryKey: ["doctor", id], queryFn: () => labApi.get<Doctor>(`/v1/doctors/${id}`) });
  const manages = can(c.access, "doctors.manage");
  const toggle = useLabMutation((isActive: boolean) => labApi.patch<Doctor>(`/v1/doctors/${id}`, { isActive }));

  if (d.isPending) return <p className="text-sm text-ink-3">جاري التحميل…</p>;
  if (d.isError) return <Notice>{errorText(d.error)}</Notice>;
  const doc = d.data;

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link href="/doctors" className="text-xs text-ink-3 hover:underline">
            الأطباء
          </Link>
          <h1 className="text-xl font-bold">
            {drName(doc.fullNameAr)}
            {!doc.isActive && (
              <span className="ms-2 align-middle">
                <Tag>موقوف</Tag>
              </span>
            )}
          </h1>
          <p className="text-sm text-ink-2">
            <bdi dir="ltr">{doc.doctorNo}</bdi>
            {doc.specialty && ` ، ${doc.specialty}`}
          </p>
        </div>
        {manages && (
          <div className="flex gap-2">
            <Button onClick={() => setEditing(true)}>عدّل البيانات</Button>
            <Button busy={toggle.isPending} onClick={() => toggle.mutate(!doc.isActive)}>
              {doc.isActive ? "وقّفه" : "رجّعه"}
            </Button>
          </div>
        )}
      </div>
      {toggle.isError && <Notice>{errorText(toggle.error)}</Notice>}
      {!doc.isActive && <Notice tone="warn">الدكتور ده موقوف: مبيظهرش في اختيار الدكتور المحوّل، ومينفعش يتعمل له عقد جديد.</Notice>}

      <Panel title="البيانات">
        <dl className="grid grid-cols-1 gap-x-6 gap-y-3 p-4 text-sm sm:grid-cols-2">
          <Item label="التليفون">{doc.phone && <bdi dir="ltr">{doc.phone}</bdi>}</Item>
          <Item label="الإيميل">{doc.email && <bdi dir="ltr">{doc.email}</bdi>}</Item>
          <Item label="العيادة">{doc.clinicName}</Item>
          <Item label="عنوان العيادة">{doc.clinicAddress}</Item>
          <Item label="رقم الترخيص">{doc.licenseNo && <bdi dir="ltr">{doc.licenseNo}</bdi>}</Item>
          <Item label="الاسم بالإنجليزي">{doc.fullNameEn && <bdi dir="ltr">Dr. {doc.fullNameEn}</bdi>}</Item>
        </dl>
      </Panel>

      {can(c.access, "doctors.stats") && <Stats id={id} />}
      {labWide(c.access, ...CONTRACTS_READ) && <DoctorContracts id={id} onNew={doc.isActive && labWide(c.access, MANAGE) ? () => setContracting(true) : undefined} />}

      <Dialog open={editing} onClose={() => setEditing(false)} title="تعديل بيانات الدكتور" wide>
        {editing && <DoctorForm d={doc} onDone={() => setEditing(false)} onCancel={() => setEditing(false)} />}
      </Dialog>
      <Dialog open={contracting} onClose={() => setContracting(false)} title="عقد خدمات جديد" wide>
        {contracting && <ContractForm doctor={doc} onDone={(x) => router.push(`/doctors/contracts/${x.id}`)} onCancel={() => setContracting(false)} />}
      </Dialog>
    </div>
  );
}

function Item({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-ink-3">{label}</dt>
      <dd>{children || <span className="text-ink-3">—</span>}</dd>
    </div>
  );
}

/** Referrals by month and branch: counts only. */
function Stats({ id }: { id: string }) {
  const c = useLab();
  const branches = c.branches.filter((b) => can(c.access, "doctors.stats", b.id));
  const everywhere = c.access.owner || c.access.global.includes("doctors.stats");
  const [branchId, setBranchId] = useState("");
  const qs = branchId ? `?branchId=${branchId}` : "";
  const s = useQuery({ queryKey: ["referrals", id, qs], queryFn: () => labApi.get<ReferralStats>(`/v1/doctors/${id}/referral-stats${qs}`) });
  const busiest = Math.max(1, ...(s.data?.months.map((m) => m.orders) ?? [1]));
  return (
    <Panel
      title="التحويلات في آخر 12 شهر"
      actions={
        (everywhere || branches.length > 1) && (
          <div className="w-44">
            <Field label="الفرع">
              <Select value={branchId} onChange={(e) => setBranchId(e.target.value)}>
                <option value="">{everywhere ? "كل الفروع" : "فروعي"}</option>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.nameAr}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
        )
      }
    >
      {s.isPending ? (
        <p className="p-4 text-sm text-ink-3">جاري التحميل…</p>
      ) : s.isError ? (
        <div className="p-4">
          <Notice>{errorText(s.error)}</Notice>
        </div>
      ) : (
        <div className="space-y-4 p-4 text-sm">
          <dl className="grid grid-cols-3 gap-3 text-center" data-testid="referral-totals">
            {(
              [
                ["طلب", s.data.totals.orders],
                ["مريض", s.data.totals.patients],
                ["تحليل", s.data.totals.tests],
              ] as const
            ).map(([label, n]) => (
              <div key={label} className="rounded-md border border-line px-2 py-3">
                <dd className="text-2xl font-bold tabular-nums">{n}</dd>
                <dt className="text-xs text-ink-3">{label}</dt>
              </div>
            ))}
          </dl>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[30rem]">
              <thead className="text-xs text-ink-3">
                <tr className="border-b border-line">
                  <th className="py-2 text-start font-medium">الشهر</th>
                  <th className="py-2 text-end font-medium">الطلبات</th>
                  <th className="py-2 text-end font-medium">المرضى</th>
                  <th className="py-2 text-end font-medium">التحاليل</th>
                </tr>
              </thead>
              <tbody>
                {[...s.data.months].reverse().map((m) => (
                  <tr key={m.month} className={`border-b border-line-2 last:border-0 ${m.orders === 0 ? "text-ink-3" : ""}`}>
                    <td className="py-1.5">{monthName(m.month)}</td>
                    <td className="py-1.5 text-end tabular-nums">
                      <span className="inline-flex items-center gap-2">
                        <span aria-hidden className="h-1.5 rounded-full bg-cobalt/40" style={{ width: `${(m.orders / busiest) * 4}rem` }} />
                        {m.orders}
                      </span>
                    </td>
                    <td className="py-1.5 text-end tabular-nums">{m.patients}</td>
                    <td className="py-1.5 text-end tabular-nums">{m.tests}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {s.data.branches.length > 1 && (
            <p className="text-xs text-ink-2">
              بالفرع:{" "}
              {s.data.branches.map((b, i) => (
                <span key={b.branchId}>
                  {i > 0 && " ، "}
                  {b.nameAr} {b.orders} طلب
                </span>
              ))}
            </p>
          )}
          <p className="text-xs text-ink-3">أعداد للمتابعة بس، من غير الطلبات الملغية. المنصة مبتحسبش ولا بتسجل أي فلوس أو نسبة على التحويلات.</p>
        </div>
      )}
    </Panel>
  );
}

function DoctorContracts({ id, onNew }: { id: string; onNew?: () => void }) {
  const c = useLab();
  const cur = currencyLabel(c.lab.currency);
  const list = useQuery({ queryKey: ["doctor-contracts", "doctor", id], queryFn: () => labApi.get<ContractList>(`/v1/doctor-contracts?doctorId=${id}`) });
  return (
    <Panel
      title="عقود الخدمات"
      actions={
        onNew && (
          <Button className="px-2.5 py-1" onClick={onNew}>
            عقد جديد
          </Button>
        )
      }
    >
      {list.isPending ? (
        <p className="p-4 text-sm text-ink-3">جاري التحميل…</p>
      ) : list.isError ? (
        <div className="p-4">
          <Notice>{errorText(list.error)}</Notice>
        </div>
      ) : list.data.items.length === 0 ? (
        <p className="p-4 text-sm text-ink-2">مفيش عقود مع الدكتور ده. العقد بيكون لخدمة موثقة بيقدمها للمعمل بأتعاب ثابتة.</p>
      ) : (
        <ul className="divide-y divide-line-2 text-sm">
          {list.data.items.map((x) => (
            <li key={x.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <Link href={`/doctors/contracts/${x.id}`} className="font-medium text-cobalt hover:underline">
                  {contractTypeLabel[x.type]}
                </Link>
                <p className="text-xs text-ink-3">
                  <bdi dir="ltr">{x.contractNo}</bdi> ، {fmtDay(x.startDate)}
                  {x.endDate ? ` لحد ${fmtDay(x.endDate)}` : " ، مفتوح"}
                </p>
              </div>
              <span className="text-xs">
                <Money amount={x.fixedFeeAmount} currency={cur} /> {feeBasisLabel[x.feeBasis]}
              </span>
              <Tag tone={x.expiringSoon ? "warn" : contractTone[x.status]}>{contractStatusLabel[x.status]}</Tag>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
