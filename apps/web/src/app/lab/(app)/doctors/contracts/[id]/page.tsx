"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { Dialog } from "@/components/dialog";
import { Money } from "@/components/lab";
import { Button, Field, Input, Notice, Panel, Textarea } from "@/components/ui";
import { errorText, labApi, useLab, useLabMutation } from "../../../../context";
import { type ContractDetail, type ContractStatus, contractStatusLabel, contractTone, contractTypeLabel, currencyLabel, drName, feeBasisLabel, fmtDate, fmtDay, Tag } from "../../../../model";
import { ACCEPT, fileProblem } from "../../shared";
import { CONTRACTS_READ, ContractForm, labWide, MANAGE, PaymentForm, PaymentsTable } from "../parts";

const MAX_DOCUMENTS = 20;
const kb = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} ك.ب` : `${(n / 1024 / 1024).toFixed(1)} م.ب`);

type Open = null | "edit" | "delete" | "terminate" | "payment";

const noPayments: Record<ContractStatus, string> = {
  DRAFT: "الفواتير بتتسجل على العقد بعد ما يتعتمد.",
  UPCOMING: "العقد لسه مبدأش. الفاتورة بتتسجل عن خدمة اتقدمت، يعني من أول يوم في العقد.",
  ACTIVE: "مفيش فواتير متسجلة على العقد ده لسه.",
  EXPIRED: "مفيش فواتير اتسجلت على العقد ده. تقدر تسجل فاتورة عن خدمة اتقدمت جوه مدته.",
  TERMINATED: "مفيش فواتير اتسجلت على العقد ده.",
};

export default function ContractPage() {
  const { id } = useParams<{ id: string }>();
  const c = useLab();
  const router = useRouter();
  const cur = currencyLabel(c.lab.currency);
  const [notice, setNotice] = useState<string | null>(null);
  const [open, setOpen] = useState<Open>(null);
  const q = useQuery({ queryKey: ["doctor-contract", id], queryFn: () => labApi.get<ContractDetail>(`/v1/doctor-contracts/${id}`), enabled: labWide(c.access, ...CONTRACTS_READ) });
  const approve = useLabMutation(() => labApi.post<ContractDetail>(`/v1/doctor-contracts/${id}/approve`), () => setNotice("اتعتمد العقد. تقدر تسجّل عليه فواتير الخدمات اللي اتقدمت."));

  if (!labWide(c.access, ...CONTRACTS_READ)) return <Notice>عقود الأطباء بتتشاف بصلاحية على المعمل كله، مش على فرع.</Notice>;
  if (q.isPending) return <p className="text-sm text-ink-3">جاري التحميل…</p>;
  if (q.isError) return <Notice>{errorText(q.error)}</Notice>;
  const x = q.data;
  const manages = labWide(c.access, MANAGE);
  const mine = x.createdBy.id === c.user.id;
  const draft = x.status === "DRAFT";
  const billable = x.status === "ACTIVE" || x.status === "EXPIRED";
  // what still stands between this draft and approval, in the words the API would use
  const blockers = [
    mine && "العقد لازم يعتمده حد تاني غير اللي كتبه.",
    x.documents.length === 0 && "ارفع نسخة العقد الموقّعة الأول.",
    !x.doctor.isActive && "الدكتور موقوف في الدليل.",
  ].filter((b): b is string => !!b);

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link href="/doctors?tab=contracts" className="text-xs text-ink-3 hover:underline">
            العقود والفواتير
          </Link>
          <h1 className="text-xl font-bold">
            {contractTypeLabel[x.type]} مع{" "}
            <Link href={`/doctors/${x.doctor.id}`} className="text-cobalt hover:underline">
              {drName(x.doctor.fullNameAr)}
            </Link>
          </h1>
          <p className="flex flex-wrap items-center gap-2 text-sm text-ink-2">
            <bdi dir="ltr">{x.contractNo}</bdi>
            <Tag tone={x.expiringSoon ? "warn" : contractTone[x.status]}>{contractStatusLabel[x.status]}</Tag>
            {x.status === "ACTIVE" && x.expiresInDays !== null && <span className="text-xs">{x.expiresInDays === 0 ? "آخر يوم فيه النهارده" : `باقي ${x.expiresInDays} يوم`}</span>}
          </p>
        </div>
        {manages && (
          <div className="flex flex-wrap gap-2">
            {draft && (
              <>
                <Button onClick={() => setOpen("edit")}>عدّل</Button>
                <Button tone="danger" onClick={() => setOpen("delete")}>
                  امسح المسودة
                </Button>
              </>
            )}
            {(x.status === "UPCOMING" || x.status === "ACTIVE" || x.status === "EXPIRED") && (
              <Button tone="danger" onClick={() => setOpen("terminate")}>
                أنهِ العقد
              </Button>
            )}
          </div>
        )}
      </div>
      {notice && <Notice tone="ok">{notice}</Notice>}

      {draft && (
        <Panel title="الاعتماد">
          <div className="flex flex-wrap items-center gap-3 p-4 text-sm">
            <p className="min-w-0 flex-1 text-ink-2">العقد مش هيتسجل عليه أي فاتورة قبل ما يتعتمد. اللي بيعتمد بيراجع الشروط على النسخة الموقّعة.</p>
            {manages && blockers.length === 0 ? (
              <Button
                tone="primary"
                busy={approve.isPending}
                onClick={() => {
                  setNotice(null);
                  approve.mutate(undefined);
                }}
                data-testid="contract-approve"
              >
                اعتمد العقد
              </Button>
            ) : (
              manages && (
                <ul className="text-xs text-warn" data-testid="contract-blockers">
                  {blockers.map((b) => (
                    <li key={b}>{b}</li>
                  ))}
                </ul>
              )
            )}
          </div>
          {approve.isError && (
            <div className="px-4 pb-4">
              <Notice>{errorText(approve.error)}</Notice>
            </div>
          )}
        </Panel>
      )}

      {x.status === "TERMINATED" && (
        <Notice tone="warn">
          أنهاه {x.terminatedBy?.fullNameAr} في {fmtDate(x.terminatedAt)}. السبب: {x.terminationReason}
        </Notice>
      )}

      <Panel title="الشروط">
        <dl className="grid grid-cols-1 gap-x-6 gap-y-3 p-4 text-sm sm:grid-cols-3">
          <div className="sm:col-span-3">
            <dt className="text-xs text-ink-3">الخدمات المتفق عليها</dt>
            <dd className="whitespace-pre-wrap">{x.serviceDescription}</dd>
          </div>
          <div>
            <dt className="text-xs text-ink-3">المدة</dt>
            <dd>
              من {fmtDay(x.startDate)} {x.endDate ? `لحد ${fmtDay(x.endDate)}` : "، مفتوح"}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-ink-3">الأتعاب الثابتة</dt>
            <dd>
              <Money amount={x.fixedFeeAmount} currency={cur} /> {feeBasisLabel[x.feeBasis]}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-ink-3">التسجيل والاعتماد</dt>
            <dd>
              كتبه {mine ? "انت" : x.createdBy.fullNameAr} في {fmtDate(x.createdAt)}
              {x.approvedBy && (
                <>
                  <br />
                  اعتمده {x.approvedBy.id === c.user.id ? "انت" : x.approvedBy.fullNameAr} في {fmtDate(x.approvedAt)}
                </>
              )}
            </dd>
          </div>
        </dl>
      </Panel>

      <Documents x={x} manages={manages} />

      <Panel
        title="فواتير الخدمات"
        actions={
          manages &&
          billable && (
            <Button tone="primary" className="px-2.5 py-1" onClick={() => setOpen("payment")}>
              سجّل فاتورة
            </Button>
          )
        }
      >
        {x.payments.length === 0 ? (
          <p className="p-4 text-sm text-ink-2">{noPayments[x.status]}</p>
        ) : (
          <>
            <dl className="grid grid-cols-3 gap-3 border-b border-line-2 px-4 py-3 text-sm">
              {(
                [
                  ["مستنية اعتماد", x.totals.submitted],
                  ["معتمدة، مستنية دفع", x.totals.approved],
                  ["اتدفعت", x.totals.paid],
                ] as const
              ).map(([label, amount]) => (
                <div key={label}>
                  <dt className="text-xs text-ink-3">{label}</dt>
                  <dd className="font-bold">
                    <Money amount={amount} currency={cur} />
                  </dd>
                </div>
              ))}
            </dl>
            <PaymentsTable items={x.payments} onNotice={setNotice} />
          </>
        )}
      </Panel>

      <Dialog open={open === "edit"} onClose={() => setOpen(null)} title="تعديل المسودة" wide>
        {open === "edit" && (
          <ContractForm
            draft={x}
            onDone={() => {
              setOpen(null);
              setNotice("اتحفظ التعديل.");
            }}
            onCancel={() => setOpen(null)}
          />
        )}
      </Dialog>
      <Dialog open={open === "delete"} onClose={() => setOpen(null)} title="مسح المسودة">
        {open === "delete" && <DeleteDraft x={x} onDone={() => router.replace("/doctors?tab=contracts")} onCancel={() => setOpen(null)} />}
      </Dialog>
      <Dialog open={open === "terminate"} onClose={() => setOpen(null)} title="إنهاء العقد">
        {open === "terminate" && (
          <Terminate
            x={x}
            onDone={() => {
              setOpen(null);
              setNotice("العقد انتهى. مفيش فواتير جديدة هتتسجل عليه.");
            }}
            onCancel={() => setOpen(null)}
          />
        )}
      </Dialog>
      <Dialog open={open === "payment"} onClose={() => setOpen(null)} title="فاتورة خدمة" wide>
        {open === "payment" && (
          <PaymentForm
            contract={x}
            onDone={(p) => {
              setOpen(null);
              setNotice(`اتسجلت ${p.paymentNo}، ومستنية حد تاني يعتمدها.`);
            }}
            onCancel={() => setOpen(null)}
          />
        )}
      </Dialog>
    </div>
  );
}

/** The signed contract and its annexes: added while the contract runs, removed only from a draft. */
function Documents({ x, manages }: { x: ContractDetail; manages: boolean }) {
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState("");
  const [picker, setPicker] = useState(0); // remounts the file input after an upload
  const upload = useLabMutation(
    () => labApi.upload<ContractDetail>(`/v1/doctor-contracts/${x.id}/documents${title.trim() ? `?title=${encodeURIComponent(title.trim())}` : ""}`, file!, "POST"),
    () => {
      setFile(null);
      setTitle("");
      setPicker((n) => n + 1);
    },
  );
  const remove = useLabMutation((documentId: string) => labApi.delete<ContractDetail>(`/v1/doctor-contracts/${x.id}/documents/${documentId}`));
  const canAdd = manages && x.status !== "TERMINATED" && x.documents.length < MAX_DOCUMENTS;
  return (
    <Panel title="المستندات">
      {x.documents.length === 0 ? (
        <p className="p-4 text-sm text-ink-2">مفيش مستندات. ارفع نسخة العقد الموقّعة (صورة أو PDF) عشان يتعتمد.</p>
      ) : (
        <ul className="divide-y divide-line-2 text-sm" data-testid="contract-documents">
          {x.documents.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center gap-3 px-4 py-2.5">
              <a href={`/api/v1/doctor-contracts/${x.id}/documents/${d.id}`} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate font-medium text-cobalt hover:underline">
                {d.title}
              </a>
              <span className="text-xs text-ink-3">
                {d.mime === "application/pdf" ? "PDF" : "صورة"} ، {kb(d.sizeBytes)} ، {fmtDate(d.createdAt)}
              </span>
              {manages && x.status === "DRAFT" && (
                <Button className="px-2 py-1 text-xs" busy={remove.isPending && remove.variables === d.id} onClick={() => remove.mutate(d.id)}>
                  امسح
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {remove.isError && (
        <div className="px-4 pb-3">
          <Notice>{errorText(remove.error)}</Notice>
        </div>
      )}
      {canAdd && (
        <form
          className="flex flex-wrap items-end gap-3 border-t border-line-2 p-4"
          onSubmit={(e) => {
            e.preventDefault();
            upload.mutate(undefined);
          }}
        >
          <div className="w-56">
            <Field label="اسم المستند" hint="اختياري، زي: العقد الموقّع أو ملحق 1">
              <Input value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} />
            </Field>
          </div>
          <div className="min-w-56 flex-1">
            <Field label="الملف" hint="صورة أو PDF، أقصى حجم 5 ميجا." error={fileProblem(file) ?? undefined}>
              <Input key={picker} type="file" accept={ACCEPT} onChange={(e) => setFile(e.target.files?.[0] ?? null)} data-testid="contract-file" />
            </Field>
          </div>
          <Button tone="primary" busy={upload.isPending} disabled={!file || !!fileProblem(file)}>
            ارفع
          </Button>
          {upload.isError && (
            <div className="w-full">
              <Notice>{errorText(upload.error)}</Notice>
            </div>
          )}
        </form>
      )}
      {!isDraft(x) && x.documents.length > 0 && <p className="px-4 pb-3 text-xs text-ink-3">مستندات العقد المعتمد مبتتمسحش، عشان تفضل سجل باللي اتمضى.</p>}
    </Panel>
  );
}

const isDraft = (x: ContractDetail) => x.status === "DRAFT";

function DeleteDraft({ x, onDone, onCancel }: { x: ContractDetail; onDone: () => void; onCancel: () => void }) {
  const del = useLabMutation(() => labApi.delete(`/v1/doctor-contracts/${x.id}`), onDone);
  return (
    <div className="space-y-3 text-sm">
      <p>
        هتتمسح مسودة <bdi dir="ltr">{x.contractNo}</bdi> مع {drName(x.doctor.fullNameAr)} و{x.documents.length ? `${x.documents.length} مستند مرفوع عليها` : "مفيش مستندات عليها"}. المسح بيتسجل في سجل العمليات.
      </p>
      {del.isError && <Notice>{errorText(del.error)}</Notice>}
      <div className="flex justify-end gap-2">
        <Button onClick={onCancel}>إلغاء</Button>
        <Button tone="danger" busy={del.isPending} onClick={() => del.mutate(undefined)}>
          امسح المسودة
        </Button>
      </div>
    </div>
  );
}

function Terminate({ x, onDone, onCancel }: { x: ContractDetail; onDone: () => void; onCancel: () => void }) {
  const [reason, setReason] = useState("");
  const end = useLabMutation(() => labApi.post<ContractDetail>(`/v1/doctor-contracts/${x.id}/terminate`, { reason: reason.trim() }), onDone);
  return (
    <form
      className="space-y-3 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        end.mutate(undefined);
      }}
    >
      <p>بعد الإنهاء مفيش فواتير جديدة هتتسجل على العقد ده. الفواتير اللي اتسجلت قبل كده بتكمل اعتماد ودفع عادي.</p>
      <Field label="سبب الإنهاء">
        <Textarea maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
      {end.isError && <Notice>{errorText(end.error)}</Notice>}
      <div className="flex justify-end gap-2">
        <Button type="button" onClick={onCancel}>
          إلغاء
        </Button>
        <Button tone="danger" busy={end.isPending} disabled={reason.trim().length < 3}>
          أنهِ العقد
        </Button>
      </div>
    </form>
  );
}
