"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { type ReactNode, Suspense, useRef, useState } from "react";
import { Dialog } from "@/components/dialog";
import { Money } from "@/components/lab";
import { Button, Field, Input, Notice, Panel, Select, Textarea } from "@/components/ui";
import { ApiError } from "@/lib/api";
import { errorText, labApi, useLab, useLabMutation } from "../../../context";
import { AMOUNT, piastres } from "../../catalog/hooks";
import { DoctorPicker, type Picked as PickedDoctor } from "../../doctors/shared";
import { PatientNotices } from "../../results/notices";
import { OrderSpecimensPanel } from "../../specimens/order-panel";
import {
  ageText,
  can,
  currencyLabel,
  drName,
  fmtDate,
  invoiceStatusLabel,
  invoiceTone,
  newKey,
  type OrderDetail,
  orderStatusLabel,
  type Payment,
  type PayMethod,
  payMethodLabel,
  priorityLabel,
  Tag,
} from "../../../model";

const refundStatusLabel = { REQUESTED: "مستني موافقة", APPROVED: "اتوافق عليه", REJECTED: "اترفض", PROCESSED: "الفلوس رجعت" } as const;

export default function OrderPage() {
  return (
    <Suspense fallback={<p className="text-sm text-ink-3">جاري التحميل…</p>}>
      <Order />
    </Suspense>
  );
}

function Order() {
  const { id } = useParams<{ id: string }>();
  const over = useSearchParams().get("over") === "1";
  const c = useLab();
  const order = useQuery({ queryKey: ["order", id], queryFn: () => labApi.get<OrderDetail>(`/v1/orders/${id}`) });
  const [cancelling, setCancelling] = useState(false);
  const [refunding, setRefunding] = useState<Payment | null>(null);
  const [referral, setReferral] = useState(false);

  if (order.isPending) return <p className="text-sm text-ink-3">جاري التحميل…</p>;
  if (order.isError)
    return (
      <div className="mx-auto max-w-3xl space-y-3">
        <Notice>{errorText(order.error)}</Notice>
        <Link href="/orders" className="text-sm text-cobalt-ink hover:underline">
          رجوع للطلبات
        </Link>
      </div>
    );
  const o = order.data;
  const inv = o.invoice;
  const cur = currencyLabel(o.currency);
  const b = o.branch.id;
  const canPay = inv && (inv.status === "ISSUED" || inv.status === "PARTIALLY_PAID") && can(c.access, "finance.payments.create", b);
  const canCancel = o.status === "REGISTERED" && can(c.access, "orders.cancel", b);
  const canRefund = inv && (inv.status === "VOID" || inv.status === "REFUNDED") && can(c.access, "finance.refunds.request", b);
  const readsDoctors = can(c.access, "doctors.read") || can(c.access, "doctors.manage");
  const canRefer = o.status !== "CANCELLED" && readsDoctors && can(c.access, "orders.create", b);

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link href="/orders" className="text-xs text-ink-3 hover:underline">
            الطلبات
          </Link>
          <h1 className="flex flex-wrap items-center gap-2 text-xl font-bold">
            <bdi dir="ltr" className="font-mono">
              {o.orderNo}
            </bdi>
            <Tag tone={o.status === "CANCELLED" ? "quiet" : "info"}>{orderStatusLabel[o.status]}</Tag>
            {o.priority !== "ROUTINE" && <Tag tone="crit">{priorityLabel[o.priority]}</Tag>}
          </h1>
          <p className="text-sm text-ink-2">
            {o.branch.nameAr} ، {fmtDate(o.createdAt, true)}
            {o.createdBy && ` ، سجله ${o.createdBy}`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {can(c.access, "results.read") && o.status !== "REGISTERED" && o.status !== "CANCELLED" && (
            <Link href={`/results/${o.id}`} className="inline-flex items-center rounded-md border border-line bg-paper px-3.5 py-2 text-sm font-medium hover:bg-bench">
              النتايج
            </Link>
          )}
          {(o.status === "RELEASED" || o.status === "PARTIALLY_RELEASED") && (can(c.access, "reports.read", b) || can(c.access, "reports.manage", b)) && (
            <a href={`/report/${o.id}`} target="_blank" rel="noopener" className="inline-flex items-center rounded-md border border-line bg-paper px-3.5 py-2 text-sm font-medium hover:bg-bench">
              اطبع التقرير
            </a>
          )}
          {inv && (
            <a href={`/receipt/${o.id}`} target="_blank" rel="noopener" className="inline-flex items-center rounded-md border border-line bg-paper px-3.5 py-2 text-sm font-medium hover:bg-bench">
              اطبع الإيصال
            </a>
          )}
          {canCancel && (
            <Button tone="danger" onClick={() => setCancelling(true)}>
              إلغاء الطلب
            </Button>
          )}
        </div>
      </div>

      {over && <Notice tone="warn">الطلب اتسجل، بس المعمل عدّى حد الطلبات الشهري في الباقة. صاحب المعمل محتاج يرقّي الباقة قبل ما الهامش الإضافي يخلص.</Notice>}
      {o.status === "CANCELLED" && (
        <Notice tone="warn">
          الطلب اتلغى {fmtDate(o.cancelledAt, true)}. السبب: {o.cancelReason}
        </Notice>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1fr_20rem]">
        <div className="min-w-0 space-y-4">
          <Panel title="المريض">
            <div className="p-4 text-sm">
              <Link href={`/patients/${o.patient.id}`} className="font-medium text-cobalt-ink hover:underline">
                {o.patient.fullNameAr}
              </Link>
              <p className="text-ink-2">
                <bdi dir="ltr" className="font-mono">
                  {o.patient.patientNo}
                </bdi>
                {" ، "}
                {ageText(o.patient.birthDate)}
                {o.patient.phone && (
                  <>
                    {" ، "}
                    <bdi dir="ltr">{o.patient.phone}</bdi>
                  </>
                )}
              </p>
              {(o.referringDoctor || canRefer) && (
                <p className="mt-2 flex flex-wrap items-center gap-2 text-ink-2" data-testid="order-doctor">
                  <span>الدكتور المحوّل:</span>
                  {o.referringDoctor ? (
                    readsDoctors ? (
                      <Link href={`/doctors/${o.referringDoctor.id}`} className="font-medium text-cobalt-ink hover:underline">
                        {drName(o.referringDoctor.fullNameAr)}
                      </Link>
                    ) : (
                      <span className="font-medium text-ink">{drName(o.referringDoctor.fullNameAr)}</span>
                    )
                  ) : (
                    <span className="text-ink-3">مش متسجل</span>
                  )}
                  {canRefer && (
                    <button type="button" className="text-xs text-cobalt-ink underline" onClick={() => setReferral(true)}>
                      {o.referringDoctor ? "غيّر" : "سجّله"}
                    </button>
                  )}
                </p>
              )}
              {o.clinicalNotes && <p className="mt-2 whitespace-pre-wrap rounded-md bg-bench px-3 py-2 text-ink-2">{o.clinicalNotes}</p>}
            </div>
          </Panel>

          <Panel title="البنود">
            <div className="relative overflow-x-auto">
              <table className="w-full min-w-[30rem] text-sm">
                <thead className="text-xs text-ink-3">
                  <tr className="border-b border-line">
                    <th className="px-4 py-2 text-start font-medium">التحليل</th>
                    <th className="px-4 py-2 text-end font-medium">السعر</th>
                    <th className="px-4 py-2 text-end font-medium">الخصم</th>
                  </tr>
                </thead>
                <tbody>
                  {o.items.map((i) => (
                    <tr key={i.id} className="border-b border-line-2 align-top last:border-0">
                      <td className="px-4 py-3">
                        <p className="font-medium">{i.nameAr}</p>
                        {i.tests.length > 0 && (
                          <ul className="mt-1 list-inside list-disc text-xs text-ink-3">
                            {i.tests.map((t) => (
                              <li key={t.id}>{t.nameAr}</li>
                            ))}
                          </ul>
                        )}
                      </td>
                      <td className="px-4 py-3 text-end">
                        <Money amount={i.unitPrice} currency={cur} />
                      </td>
                      <td className="px-4 py-3 text-end text-ink-2">{i.discount === "0.00" ? "—" : <Money amount={i.discount} currency={cur} />}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>

          {can(c.access, "specimens.read") && <OrderSpecimensPanel orderId={o.id} branchId={b} cancelled={o.status === "CANCELLED"} />}
          <PatientNotices orderId={o.id} branchId={b} patientId={o.patient.id} />

          {inv && inv.payments.length > 0 && (
            <Panel title="المدفوعات">
              <ul className="divide-y divide-line-2">
                {inv.payments.map((p) => (
                  <li key={p.id} className="px-4 py-3 text-sm">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <bdi dir="ltr" className="font-mono text-xs">
                        {p.paymentNo}
                      </bdi>
                      <span className="font-medium">{payMethodLabel[p.method]}</span>
                      <Money amount={p.amount} currency={cur} />
                      {p.providerRef && (
                        <span className="text-xs text-ink-3">
                          مرجع <bdi dir="ltr">{p.providerRef}</bdi>
                        </span>
                      )}
                      <span className="text-xs text-ink-3">
                        {fmtDate(p.paidAt, true)}
                        {p.receivedBy && ` ، استلمها ${p.receivedBy.fullNameAr}`}
                      </span>
                      {canRefund && piastres(p.refundable) > 0n && (
                        <Button className="ms-auto px-2.5 py-1" onClick={() => setRefunding(p)}>
                          طلب استرداد
                        </Button>
                      )}
                    </div>
                    {p.refunds.length > 0 && (
                      <ul className="mt-2 space-y-1 border-s-2 border-line ps-3 text-xs text-ink-2">
                        {p.refunds.map((r) => (
                          <li key={r.id}>
                            استرداد <Money amount={r.amount} currency={cur} /> ، {refundStatusLabel[r.status]} ، {r.reason}
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                ))}
              </ul>
            </Panel>
          )}
        </div>

        <aside className="space-y-4">
          {inv ? (
            <Panel
              title={
                <span className="flex items-center gap-2">
                  الفاتورة <Tag tone={invoiceTone[inv.status]}>{invoiceStatusLabel[inv.status]}</Tag>
                </span>
              }
            >
              <dl className="space-y-1.5 p-4 text-sm">
                <Row label="رقم الفاتورة">
                  <bdi dir="ltr" className="font-mono text-xs">
                    {inv.invoiceNo}
                  </bdi>
                </Row>
                <Row label="المجموع">
                  <Money amount={inv.subtotal} currency={cur} />
                </Row>
                {inv.discountTotal !== "0.00" && (
                  <Row label="الخصم">
                    − <Money amount={inv.discountTotal} currency={cur} />
                  </Row>
                )}
                {o.discount && (
                  <p className="text-xs text-ink-3" data-testid="order-discount">
                    {o.discount.kind === "RULE" ? (
                      <>
                        خصم جاهز: {o.discount.name}
                        {o.discount.code && (
                          <>
                            {" "}
                            بالكود <bdi dir="ltr">{o.discount.code}</bdi>
                          </>
                        )}
                      </>
                    ) : o.discount.reason ? (
                      `خصم يدوي، السبب: ${o.discount.reason}`
                    ) : (
                      "خصم يدوي"
                    )}
                  </p>
                )}
                <Row label="الإجمالي" strong>
                  <Money amount={inv.total} currency={cur} />
                </Row>
                <Row label="المدفوع">
                  <Money amount={inv.amountPaid} currency={cur} />
                </Row>
                <Row label="الباقي" strong>
                  <span data-testid="balance-due" className={inv.balanceDue !== "0.00" ? "text-warn" : ""}>
                    <Money amount={inv.balanceDue} currency={cur} />
                  </span>
                </Row>
              </dl>
              {inv.status === "VOID" && piastres(inv.amountPaid) > 0n && (
                <p className="border-t border-line px-4 py-3 text-xs text-ink-2">الفاتورة اتلغت ولسه فيه فلوس مدفوعة. اطلب استرداد من جنب كل دفعة، والمحاسب يوافق عليه.</p>
              )}
            </Panel>
          ) : (
            <Notice tone="warn">الطلب ده مفيهوش فاتورة.</Notice>
          )}
          {canPay && inv && <PayPanel invoiceId={inv.id} balance={inv.balanceDue} cur={cur} />}
        </aside>
      </div>

      <CancelDialog id={o.id} open={cancelling} onClose={() => setCancelling(false)} paid={inv ? piastres(inv.amountPaid) > 0n : false} />
      <RefundDialog payment={refunding} onClose={() => setRefunding(null)} cur={cur} />
      <Dialog open={referral} onClose={() => setReferral(false)} title="الدكتور المحوّل" wide>
        {referral && <ReferralForm o={o} onDone={() => setReferral(false)} />}
      </Dialog>
    </div>
  );
}

function Row({ label, strong, children }: { label: string; strong?: boolean; children: ReactNode }) {
  return (
    <div className={`flex justify-between gap-3 ${strong ? "font-bold" : ""}`}>
      <dt className={strong ? "" : "text-ink-2"}>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

const METHODS: PayMethod[] = ["CASH", "CARD", "MOBILE_WALLET", "INSTAPAY", "BANK_TRANSFER"];

function PayPanel({ invoiceId, balance, cur }: { invoiceId: string; balance: string; cur: string }) {
  const [method, setMethod] = useState<PayMethod>("CASH");
  const [amount, setAmount] = useState(balance);
  const [ref, setRef] = useState("");
  const [done, setDone] = useState<string | null>(null);
  const attempt = useRef({ sig: "", key: "" });
  const pay = useLabMutation(
    (b: { method: PayMethod; amount: string; reference: string | null }) => {
      const sig = JSON.stringify(b);
      if (attempt.current.sig !== sig) attempt.current = { sig, key: newKey() };
      return labApi.post<{ order: OrderDetail }>(`/v1/invoices/${invoiceId}/payments`, b, attempt.current.key);
    },
    (r) => {
      // The next payment on this screen is a new action with its own key.
      attempt.current = { sig: "", key: "" };
      setDone(`اتسجلت دفعة ${payMethodLabel[method]}.`);
      setRef("");
      setAmount(r.order?.invoice?.balanceDue ?? "");
    },
  );
  const bad = !AMOUNT.test(amount.trim()) || piastres(amount.trim()) <= 0n;
  const tooMuch = !bad && piastres(amount.trim()) > piastres(balance);
  const drawerClosed = pay.error instanceof ApiError && pay.error.code === "CASH_DRAWER_CLOSED";
  return (
    <Panel title="تسجيل دفعة">
      <form
        className="space-y-3 p-4"
        onSubmit={(e) => {
          e.preventDefault();
          setDone(null);
          pay.mutate({ method, amount: amount.trim(), reference: method === "CASH" ? null : ref.trim() || null });
        }}
      >
        <Field label="طريقة الدفع">
          <Select value={method} onChange={(e) => setMethod(e.target.value as PayMethod)}>
            {METHODS.map((m) => (
              <option key={m} value={m}>
                {payMethodLabel[m]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={`المبلغ (${cur})`} error={amount && bad ? "اكتب مبلغ صحيح" : tooMuch ? "أكبر من الباقي على الفاتورة" : undefined}>
          <Input ltr inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} invalid={!!amount && (bad || tooMuch)} />
        </Field>
        {method !== "CASH" && (
          <Field label="رقم العملية" hint="من إيصال الماكينة أو رسالة التحويل.">
            <Input ltr value={ref} maxLength={80} onChange={(e) => setRef(e.target.value)} required />
          </Field>
        )}
        {drawerClosed ? (
          <Notice>
            الخزنة مقفولة في الفرع ده.{" "}
            <Link href="/cash" className="font-medium underline">
              افتح الخزنة
            </Link>{" "}
            وارجع سجّل الدفعة.
          </Notice>
        ) : (
          pay.isError && <Notice>{errorText(pay.error)}</Notice>
        )}
        {done && <Notice tone="ok">{done}</Notice>}
        <Button tone="primary" className="w-full" busy={pay.isPending} disabled={bad || tooMuch || (method !== "CASH" && !ref.trim())}>
          سجّل الدفعة
        </Button>
      </form>
    </Panel>
  );
}

/** Corrects who sent the patient. It is for follow-up only and changes nothing on the bill. */
function ReferralForm({ o, onDone }: { o: OrderDetail; onDone: () => void }) {
  const [doctor, setDoctor] = useState<PickedDoctor | null>(o.referringDoctor);
  const save = useLabMutation(() => labApi.put<OrderDetail>(`/v1/orders/${o.id}/referring-doctor`, { doctorId: doctor?.id ?? null }), onDone);
  const same = (doctor?.id ?? null) === (o.referringDoctor?.id ?? null);
  return (
    <div className="space-y-3 text-sm">
      <DoctorPicker value={doctor} onPick={setDoctor} />
      <p className="text-xs text-ink-3">التغيير بيتسجل في سجل العمليات، ومبيغيرش حاجة في الفاتورة.</p>
      {save.isError && <Notice>{errorText(save.error)}</Notice>}
      <div className="flex justify-end gap-2">
        <Button onClick={onDone}>إلغاء</Button>
        <Button tone="primary" busy={save.isPending} disabled={same} onClick={() => save.mutate(undefined)}>
          {doctor ? "احفظ" : "شيل الدكتور من الطلب"}
        </Button>
      </div>
    </div>
  );
}

function CancelDialog({ id, open, onClose, paid }: { id: string; open: boolean; onClose: () => void; paid: boolean }) {
  const [reason, setReason] = useState("");
  const cancel = useLabMutation((r: string) => labApi.post(`/v1/orders/${id}/cancel`, { reason: r }), onClose);
  return (
    <Dialog open={open} onClose={onClose} title="إلغاء الطلب">
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          cancel.mutate(reason.trim());
        }}
      >
        <p className="text-sm text-ink-2">
          الطلب والفاتورة هيتلغوا. ده مينفعش يترجع.
          {paid && " الفلوس المدفوعة مش بترجع لوحدها: بعد الإلغاء اطلب استرداد لكل دفعة."}
        </p>
        <Field label="سبب الإلغاء">
          <Textarea value={reason} minLength={3} maxLength={300} onChange={(e) => setReason(e.target.value)} required />
        </Field>
        {cancel.isError && <Notice>{errorText(cancel.error)}</Notice>}
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>
            رجوع
          </Button>
          <Button tone="danger" busy={cancel.isPending} disabled={reason.trim().length < 3}>
            ألغِ الطلب
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function RefundDialog({ payment, onClose, cur }: { payment: Payment | null; onClose: () => void; cur: string }) {
  const [amount, setAmount] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const close = () => {
    setAmount(null);
    setReason("");
    onClose();
  };
  const req = useLabMutation((b: { amount: string; reason: string }) => labApi.post(`/v1/payments/${payment!.id}/refunds`, b), close);
  const shown = amount ?? payment?.refundable ?? "";
  const bad = !AMOUNT.test(shown.trim()) || piastres(shown.trim()) <= 0n || (payment ? piastres(shown.trim()) > piastres(payment.refundable) : false);
  return (
    <Dialog open={!!payment} onClose={close} title="طلب استرداد">
      {payment && (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            req.mutate({ amount: shown.trim(), reason: reason.trim() });
          }}
        >
          <p className="text-sm text-ink-2">
            دفعة {payMethodLabel[payment.method]} بـ <Money amount={payment.amount} currency={cur} />. الممكن استرداده <Money amount={payment.refundable} currency={cur} />. الطلب هيروح
            للمحاسب يوافق عليه قبل ما الفلوس تطلع.
          </p>
          <Field label={`المبلغ (${cur})`}>
            <Input ltr inputMode="decimal" value={shown} onChange={(e) => setAmount(e.target.value)} invalid={bad} />
          </Field>
          <Field label="السبب">
            <Textarea value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} required />
          </Field>
          {req.isError && <Notice>{errorText(req.error)}</Notice>}
          <div className="flex justify-end gap-2">
            <Button type="button" onClick={close}>
              رجوع
            </Button>
            <Button tone="primary" busy={req.isPending} disabled={bad || reason.trim().length < 3}>
              ابعت طلب الاسترداد
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
