"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { Dialog } from "@/components/dialog";
import { Money } from "@/components/lab";
import { Button, Field, Input, Notice, Select, Textarea } from "@/components/ui";
import { errorText, labApi, useLab, useLabMutation } from "../../../context";
import {
  type ContractDetail,
  type ContractType,
  contractTypeLabel,
  currencyLabel,
  type Doctor,
  type DoctorPayment,
  drName,
  expenseTone,
  type FeeBasis,
  feeBasisLabel,
  feeUnitsLabel,
  fmtDay,
  payMethodLabel,
  Tag,
  unitsText,
} from "../../../model";
import { ACCEPT, fileProblem } from "../shared";

export const CONTRACTS_READ = ["doctors.contracts.read", "doctors.contracts.manage"];
export const MANAGE = "doctors.contracts.manage";
export const APPROVE_PAY = "finance.expenses.approve";
const AMOUNT = /^\d{1,10}(\.\d{1,2})?$/;

/** Contracts and their payments belong to the whole lab: the permission must not be limited to some branches. */
export const labWide = (a: ReturnType<typeof useLab>["access"], ...perms: string[]) => a.owner || perms.some((p) => a.global.includes(p));

/** Same words as the filters on the payments list. */
export const paymentStatusLabel: Record<DoctorPayment["status"], string> = { SUBMITTED: "مستنية اعتماد", APPROVED: "معتمدة، مستنية دفع", REJECTED: "مرفوضة", PAID: "اتدفعت" };

const labToday = (tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());

/** A new contract for documented services, as a draft that someone else approves; or changes to a draft. */
export function ContractForm({ doctor, draft, onDone, onCancel }: { doctor?: { id: string; fullNameAr: string }; draft?: ContractDetail; onDone: (c: ContractDetail) => void; onCancel: () => void }) {
  const c = useLab();
  const fixed = doctor ?? draft?.doctor;
  const doctors = useQuery({ queryKey: ["doctors", "contract-pick"], queryFn: () => labApi.get<Doctor[]>("/v1/doctors"), enabled: !fixed });
  const [f, setF] = useState({
    doctorId: fixed?.id ?? "",
    type: draft?.type ?? ("CONSULTING_SERVICES" as ContractType),
    serviceDescription: draft?.serviceDescription ?? "",
    startDate: draft?.startDate ?? labToday(c.lab.timezone),
    endDate: draft?.endDate ?? "",
    fixedFeeAmount: draft?.fixedFeeAmount ?? "",
    feeBasis: draft?.feeBasis ?? ("PER_MONTH" as FeeBasis),
  });
  const save = useLabMutation(() => {
    const body = { type: f.type, serviceDescription: f.serviceDescription.trim(), startDate: f.startDate, endDate: f.endDate || null, fixedFeeAmount: f.fixedFeeAmount.trim(), feeBasis: f.feeBasis };
    return draft ? labApi.patch<ContractDetail>(`/v1/doctor-contracts/${draft.id}`, body) : labApi.post<ContractDetail>("/v1/doctor-contracts", { ...body, doctorId: f.doctorId });
  }, onDone);
  const badFee = !!f.fixedFeeAmount.trim() && (!AMOUNT.test(f.fixedFeeAmount.trim()) || Number(f.fixedFeeAmount) <= 0);
  const badDates = !!f.endDate && f.endDate < f.startDate;
  const ready = f.doctorId && f.serviceDescription.trim().length >= 20 && f.startDate && f.fixedFeeAmount.trim() && !badFee && !badDates;
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <form
      className="grid grid-cols-1 gap-3 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(undefined);
      }}
    >
      <p className="rounded-md bg-bench px-3 py-2 text-sm text-ink-2 sm:col-span-2">
        العقد بيكون لخدمات حقيقية الدكتور بيقدمها للمعمل (استشارة، جودة، تدريب) بأتعاب ثابتة. مفيش أي نسبة ولا مبلغ على المرضى أو الطلبات اللي بيحوّلها.
      </p>
      {fixed ? (
        <p className="text-sm sm:col-span-2">
          الدكتور: <span className="font-medium">{drName(fixed.fullNameAr)}</span>
        </p>
      ) : (
        <div className="sm:col-span-2">
          <Field label="الدكتور">
            <Select value={f.doctorId} onChange={set("doctorId")}>
              <option value="">اختار الدكتور</option>
              {(doctors.data ?? []).map((d) => (
                <option key={d.id} value={d.id}>
                  {drName(d.fullNameAr)}
                  {d.specialty ? ` (${d.specialty})` : ""}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      )}
      <Field label="نوع الخدمة">
        <Select value={f.type} onChange={set("type")}>
          {(Object.keys(contractTypeLabel) as ContractType[]).map((k) => (
            <option key={k} value={k}>
              {contractTypeLabel[k]}
            </option>
          ))}
        </Select>
      </Field>
      <div className="grid grid-cols-2 gap-2">
        <Field label="من">
          <Input ltr type="date" value={f.startDate} onChange={set("startDate")} />
        </Field>
        <Field label="لحد" hint="سيبه فاضي لو مفتوح" error={badDates ? "قبل البداية" : undefined}>
          <Input ltr type="date" value={f.endDate} onChange={set("endDate")} />
        </Field>
      </div>
      <div className="sm:col-span-2">
        <Field label="الخدمات المتفق عليها" hint="اكتبها بالتفصيل زي ما هي في العقد (20 حرف على الأقل).">
          <Textarea value={f.serviceDescription} maxLength={2000} onChange={set("serviceDescription")} />
        </Field>
      </div>
      <Field label="الأتعاب الثابتة" hint="شاملة الضرايب" error={badFee ? "اكتب مبلغ صحيح أكبر من صفر" : undefined}>
        <Input ltr inputMode="decimal" value={f.fixedFeeAmount} onChange={set("fixedFeeAmount")} />
      </Field>
      <Field label="الأتعاب دي">
        <Select value={f.feeBasis} onChange={set("feeBasis")}>
          {(Object.keys(feeBasisLabel) as FeeBasis[]).map((k) => (
            <option key={k} value={k}>
              {feeBasisLabel[k]}
            </option>
          ))}
        </Select>
      </Field>
      {save.isError && (
        <div className="sm:col-span-2">
          <Notice>{errorText(save.error)}</Notice>
        </div>
      )}
      <div className="flex justify-end gap-2 sm:col-span-2">
        <Button type="button" onClick={onCancel}>
          إلغاء
        </Button>
        <Button tone="primary" busy={save.isPending} disabled={!ready}>
          {draft ? "احفظ التعديل" : "احفظ كمسودة"}
        </Button>
      </div>
    </form>
  );
}

/** The doctor's invoice for services already given, inside the contract's dates and within its fixed fee. */
export function PaymentForm({ contract, onDone, onCancel }: { contract: ContractDetail; onDone: (p: DoctorPayment) => void; onCancel: () => void }) {
  const cur = currencyLabel(useLab().lab.currency);
  const [file, setFile] = useState<File | null>(null);
  const [f, setF] = useState({ serviceDescription: "", servicePeriodStart: "", servicePeriodEnd: "", units: "1", supplierInvoiceNo: "", amount: "" });
  const units = Number(f.units);
  const max = Number.isInteger(units) && units >= 1 ? (Number(contract.fixedFeeAmount) * units).toFixed(2) : null;
  const save = useLabMutation(async () => {
    const up = await labApi.upload<{ fileId: string }>("/v1/doctor-payments/invoice-files", file!, "POST");
    return labApi.post<DoctorPayment>("/v1/doctor-payments", {
      contractId: contract.id, serviceDescription: f.serviceDescription.trim(), servicePeriodStart: f.servicePeriodStart, servicePeriodEnd: f.servicePeriodEnd,
      units, supplierInvoiceNo: f.supplierInvoiceNo.trim(), amount: f.amount.trim(), invoiceFileId: up.fileId,
    });
  }, onDone);
  const badAmount = !!f.amount.trim() && (!AMOUNT.test(f.amount.trim()) || Number(f.amount) <= 0 || (max !== null && Number(f.amount) > Number(max)));
  const ready =
    file && !fileProblem(file) && f.serviceDescription.trim().length >= 5 && f.servicePeriodStart && f.servicePeriodEnd && f.servicePeriodEnd >= f.servicePeriodStart && max && f.supplierInvoiceNo.trim() && f.amount.trim() && !badAmount;
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <form
      className="grid grid-cols-1 gap-3 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(undefined);
      }}
    >
      <p className="text-sm text-ink-2 sm:col-span-2">
        الأتعاب المتفق عليها <Money amount={contract.fixedFeeAmount} currency={cur} /> {feeBasisLabel[contract.feeBasis]}. الفاتورة لازم تكون عن خدمة اتقدمت جوه مدة العقد.
      </p>
      <div className="sm:col-span-2">
        <Field label="الخدمة اللي اتقدمت">
          <Textarea value={f.serviceDescription} maxLength={1000} onChange={set("serviceDescription")} />
        </Field>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Field label="من">
          <Input ltr type="date" value={f.servicePeriodStart} min={contract.startDate} onChange={set("servicePeriodStart")} />
        </Field>
        <Field label="لحد" error={f.servicePeriodEnd && f.servicePeriodStart && f.servicePeriodEnd < f.servicePeriodStart ? "قبل البداية" : undefined}>
          <Input ltr type="date" value={f.servicePeriodEnd} max={contract.endDate ?? undefined} onChange={set("servicePeriodEnd")} />
        </Field>
      </div>
      <Field label={feeUnitsLabel[contract.feeBasis]} hint={max ? `أقصى مبلغ ${max}` : undefined}>
        <Input ltr type="number" min={1} max={120} step={1} value={f.units} onChange={set("units")} />
      </Field>
      <Field label="رقم فاتورة الدكتور">
        <Input ltr value={f.supplierInvoiceNo} maxLength={60} onChange={set("supplierInvoiceNo")} />
      </Field>
      <Field label="المبلغ" error={badAmount ? (max && Number(f.amount) > Number(max) ? `أكبر من الأتعاب المتفق عليها (${max})` : "اكتب مبلغ صحيح") : undefined}>
        <Input ltr inputMode="decimal" value={f.amount} onChange={set("amount")} />
      </Field>
      <div className="sm:col-span-2">
        <Field label="صورة أو PDF الفاتورة" hint="مطلوبة. أقصى حجم 5 ميجا." error={fileProblem(file) ?? undefined}>
          <Input type="file" accept={ACCEPT} onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </Field>
      </div>
      {save.isError && (
        <div className="sm:col-span-2">
          <Notice>{errorText(save.error)}</Notice>
        </div>
      )}
      <div className="flex justify-end gap-2 sm:col-span-2">
        <Button type="button" onClick={onCancel}>
          إلغاء
        </Button>
        <Button tone="primary" busy={save.isPending} disabled={!ready}>
          سجّل الفاتورة
        </Button>
      </div>
    </form>
  );
}

/** Payments of documented services with the actions this person may take: approve or reject (not their own), pay. */
export function PaymentsTable({ items, showContract, onNotice }: { items: DoctorPayment[]; showContract?: boolean; onNotice: (s: string | null) => void }) {
  const c = useLab();
  const cur = currencyLabel(c.lab.currency);
  const decides = labWide(c.access, APPROVE_PAY);
  const readsContracts = labWide(c.access, ...CONTRACTS_READ);
  const [paying, setPaying] = useState<DoctorPayment | null>(null);
  const [rejecting, setRejecting] = useState<DoctorPayment | null>(null);
  const approve = useLabMutation((id: string) => labApi.post<DoctorPayment>(`/v1/doctor-payments/${id}/approve`), (p) => onNotice(`اتعتمدت ${p.paymentNo}.`));
  if (items.length === 0) return <p className="p-6 text-center text-sm text-ink-2">مفيش فواتير هنا.</p>;
  return (
    <>
      {approve.isError && (
        <div className="p-3">
          <Notice>{errorText(approve.error)}</Notice>
        </div>
      )}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[52rem] text-sm">
          <thead className="text-xs text-ink-3">
            <tr className="border-b border-line">
              <th className="px-4 py-2 text-start font-medium">الخدمة</th>
              {showContract && <th className="px-4 py-2 text-start font-medium">الدكتور والعقد</th>}
              <th className="px-4 py-2 text-end font-medium">المبلغ</th>
              <th className="px-4 py-2 text-start font-medium">الحالة</th>
              <th className="px-4 py-2 text-start font-medium">الفاتورة</th>
              <th className="px-4 py-2" />
            </tr>
          </thead>
          <tbody>
            {items.map((p) => {
              const mine = p.createdBy.id === c.user.id;
              return (
                <tr key={p.id} className="border-b border-line-2 align-top last:border-0" data-testid={`dpay-${p.paymentNo}`}>
                  <td className="px-4 py-3">
                    <p className="font-medium">{p.serviceDescription}</p>
                    <p className="text-xs text-ink-3">
                      <bdi dir="ltr">{p.paymentNo}</bdi> ، من {fmtDay(p.servicePeriodStart)} لحد {fmtDay(p.servicePeriodEnd)} ، {unitsText(p.units, p.contract.feeBasis)}
                    </p>
                    <p className="text-xs text-ink-3">سجلها {mine ? "انت" : p.createdBy.fullNameAr}</p>
                  </td>
                  {showContract && (
                    <td className="px-4 py-3">
                      {readsContracts ? (
                        <Link href={`/doctors/contracts/${p.contract.id}`} className="text-cobalt hover:underline">
                          {drName(p.contract.doctor.fullNameAr)}
                        </Link>
                      ) : (
                        drName(p.contract.doctor.fullNameAr)
                      )}
                      <p className="text-xs text-ink-3">
                        <bdi dir="ltr">{p.contract.contractNo}</bdi> ، {contractTypeLabel[p.contract.type]}
                      </p>
                    </td>
                  )}
                  <td className="px-4 py-3 text-end font-bold whitespace-nowrap">
                    <Money amount={p.amount} currency={cur} />
                  </td>
                  <td className="px-4 py-3">
                    <Tag tone={expenseTone[p.status]}>{paymentStatusLabel[p.status]}</Tag>
                    {p.approvedBy && p.status !== "SUBMITTED" && (
                      <p className="mt-1 text-xs text-ink-3">
                        {p.status === "REJECTED" ? "رفضها" : "اعتمدها"} {p.approvedBy.fullNameAr}
                      </p>
                    )}
                    {p.rejectionReason && <p className="text-xs text-ink-3">السبب: {p.rejectionReason}</p>}
                    {p.status === "PAID" && p.paymentMethod && (
                      <p className="text-xs text-ink-3">
                        {payMethodLabel[p.paymentMethod]} ، {p.paidBy?.fullNameAr} (<bdi dir="ltr" className="whitespace-nowrap">{p.paymentReference}</bdi>)
                      </p>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <a href={`/api/v1/doctor-payments/${p.id}/invoice`} target="_blank" rel="noreferrer" className="whitespace-nowrap text-cobalt hover:underline">
                      فاتورة <bdi dir="ltr">{p.supplierInvoiceNo}</bdi>
                    </a>
                  </td>
                  <td className="px-4 py-3 text-end whitespace-nowrap">
                    {p.status === "SUBMITTED" && decides && !mine && (
                      <div className="flex justify-end gap-2">
                        <Button
                          tone="primary"
                          busy={approve.isPending && approve.variables === p.id}
                          onClick={() => {
                            onNotice(null);
                            approve.mutate(p.id);
                          }}
                          data-testid={`dpay-approve-${p.paymentNo}`}
                        >
                          اعتمد
                        </Button>
                        <Button onClick={() => setRejecting(p)}>ارفض</Button>
                      </div>
                    )}
                    {p.status === "SUBMITTED" && mine && decides && <span className="text-xs text-ink-3">حد تاني يعتمدها</span>}
                    {p.status === "APPROVED" && decides && (
                      <Button tone="primary" onClick={() => setPaying(p)} data-testid={`dpay-pay-${p.paymentNo}`}>
                        ادفع
                      </Button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <Dialog open={!!paying} onClose={() => setPaying(null)} title="دفع أتعاب خدمة">
        {paying && (
          <PayForm
            p={paying}
            onDone={(p) => {
              setPaying(null);
              onNotice(`اتدفعت ${p.paymentNo}.`);
            }}
            onCancel={() => setPaying(null)}
          />
        )}
      </Dialog>
      <Dialog open={!!rejecting} onClose={() => setRejecting(null)} title="رفض الفاتورة">
        {rejecting && (
          <RejectForm
            p={rejecting}
            onDone={(p) => {
              setRejecting(null);
              onNotice(`اترفضت ${p.paymentNo}.`);
            }}
            onCancel={() => setRejecting(null)}
          />
        )}
      </Dialog>
    </>
  );
}

const PAY_METHODS = ["BANK_TRANSFER", "INSTAPAY", "MOBILE_WALLET"] as const;

function PayForm({ p, onDone, onCancel }: { p: DoctorPayment; onDone: (p: DoctorPayment) => void; onCancel: () => void }) {
  const cur = currencyLabel(useLab().lab.currency);
  const [method, setMethod] = useState<(typeof PAY_METHODS)[number]>("BANK_TRANSFER");
  const [reference, setReference] = useState("");
  const pay = useLabMutation(() => labApi.post<DoctorPayment>(`/v1/doctor-payments/${p.id}/pay`, { method, reference: reference.trim() }), onDone);
  return (
    <form
      className="space-y-3 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        pay.mutate(undefined);
      }}
    >
      <p>
        {drName(p.contract.doctor.fullNameAr)} ، {p.serviceDescription} ، <Money amount={p.amount} currency={cur} />
      </p>
      <p className="text-ink-2">أتعاب الدكاترة بتتدفع بتحويل يتراجع بعدين، مش كاش من الخزنة.</p>
      <Field label="طريقة الدفع">
        <Select value={method} onChange={(e) => setMethod(e.target.value as (typeof PAY_METHODS)[number])}>
          {PAY_METHODS.map((m) => (
            <option key={m} value={m}>
              {payMethodLabel[m]}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="رقم التحويل">
        <Input ltr value={reference} maxLength={80} onChange={(e) => setReference(e.target.value)} />
      </Field>
      {pay.isError && <Notice>{errorText(pay.error)}</Notice>}
      <div className="flex justify-end gap-2">
        <Button type="button" onClick={onCancel}>
          إلغاء
        </Button>
        <Button tone="primary" busy={pay.isPending} disabled={reference.trim().length < 3}>
          ادفع <Money amount={p.amount} currency={cur} />
        </Button>
      </div>
    </form>
  );
}

function RejectForm({ p, onDone, onCancel }: { p: DoctorPayment; onDone: (p: DoctorPayment) => void; onCancel: () => void }) {
  const cur = currencyLabel(useLab().lab.currency);
  const [reason, setReason] = useState("");
  const reject = useLabMutation(() => labApi.post<DoctorPayment>(`/v1/doctor-payments/${p.id}/reject`, { reason: reason.trim() }), onDone);
  return (
    <form
      className="space-y-3 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        reject.mutate(undefined);
      }}
    >
      <p>
        {p.serviceDescription} ، <Money amount={p.amount} currency={cur} />
      </p>
      <Field label="سبب الرفض" hint="اللي سجّل الفاتورة هيشوفه.">
        <Textarea maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
      {reject.isError && <Notice>{errorText(reject.error)}</Notice>}
      <div className="flex justify-end gap-2">
        <Button type="button" onClick={onCancel}>
          إلغاء
        </Button>
        <Button tone="danger" busy={reject.isPending} disabled={reason.trim().length < 3}>
          ارفض الفاتورة
        </Button>
      </div>
    </form>
  );
}
