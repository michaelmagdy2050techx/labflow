"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { Dialog } from "@/components/dialog";
import { Money } from "@/components/lab";
import { Button, Field, Notice, Panel, Textarea } from "@/components/ui";
import { ApiError } from "@/lib/api";
import { errorText, labApi, useLab, useLabMutation } from "../../context";
import { can, currencyLabel, fmtDate, payMethodLabel, type RefundRow } from "../../model";

type Status = "REQUESTED" | "PROCESSED" | "REJECTED";
const tabs: { key: Status; label: string }[] = [
  { key: "REQUESTED", label: "مستنية موافقة" },
  { key: "PROCESSED", label: "اترجعت" },
  { key: "REJECTED", label: "اترفضت" },
];

export default function Refunds() {
  const c = useLab();
  const cur = currencyLabel(c.lab.currency);
  const [status, setStatus] = useState<Status>("REQUESTED");
  const [rejecting, setRejecting] = useState<RefundRow | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const list = useQuery({ queryKey: ["refunds", status], queryFn: () => labApi.get<RefundRow[]>(`/v1/refunds?status=${status}`) });
  const approve = useLabMutation(
    (id: string) => labApi.post(`/v1/refunds/${id}/approve`),
    () => setMsg("الاسترداد اتوافق عليه والفلوس اتسجلت إنها رجعت."),
  );
  const approveError =
    approve.error instanceof ApiError && approve.error.code === "MFA_REQUIRED"
      ? "الموافقة على الاسترداد محتاجة تأكيد بكود التطبيق. اخرج وادخل تاني بالكود، وبعدين وافق."
      : approve.error instanceof ApiError && approve.error.code === "CASH_DRAWER_CLOSED"
        ? "الاسترداد كاش لازم يطلع من خزنة مفتوحة. افتح خزنة الفرع الأول."
        : approve.isError
          ? errorText(approve.error)
          : null;

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <div>
        <h1 className="text-xl font-bold">الاسترداد</h1>
        <p className="text-sm text-ink-2">الاسترداد بيتطلب من صفحة الطلب بعد إلغائه، وبيحتاج موافقة شخص تاني غير اللي طلبه.</p>
      </div>
      <nav aria-label="حالة الاسترداد" className="flex gap-1 border-b border-line">
        {tabs.map((t) => (
          <button
            key={t.key}
            type="button"
            aria-current={status === t.key ? "page" : undefined}
            onClick={() => {
              setStatus(t.key);
              setMsg(null);
              approve.reset();
            }}
            className={`-mb-px border-b-2 px-3 py-2 text-sm ${status === t.key ? "border-cobalt font-medium text-ink" : "border-transparent text-ink-2 hover:text-ink"}`}
          >
            {t.label}
          </button>
        ))}
      </nav>
      {msg && <Notice tone="ok">{msg}</Notice>}
      {approveError && <Notice>{approveError}</Notice>}
      <Panel>
        {list.isPending ? (
          <p className="px-4 py-6 text-sm text-ink-3">جاري التحميل…</p>
        ) : list.isError ? (
          <p className="px-4 py-6 text-sm text-crit">{errorText(list.error)}</p>
        ) : list.data.length === 0 ? (
          <p className="px-4 py-8 text-center text-sm text-ink-2">مفيش طلبات استرداد هنا.</p>
        ) : (
          <ul className="divide-y divide-line-2">
            {list.data.map((r) => {
              const o = r.payment.invoice.order;
              const mayApprove = status === "REQUESTED" && can(c.access, "finance.refunds.approve", r.payment.invoice.branchId);
              const own = r.requestedBy.id === c.user.id;
              return (
                <li key={r.id} className="flex flex-wrap items-start gap-3 px-4 py-3 text-sm">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <p className="font-medium">
                      <Money amount={r.amount} currency={cur} /> من دفعة {payMethodLabel[r.payment.method]} (<Money amount={r.payment.amount} currency={cur} />)
                    </p>
                    {o && (
                      <p className="text-ink-2">
                        {o.patient.fullNameAr} ، طلب{" "}
                        <Link href={`/orders/${o.id}`} className="text-cobalt-ink hover:underline">
                          <bdi dir="ltr" className="font-mono text-xs">
                            {o.orderNo}
                          </bdi>
                        </Link>
                      </p>
                    )}
                    <p className="text-ink-2">السبب: {r.reason}</p>
                    <p className="text-xs text-ink-3">
                      طلبه {r.requestedBy.fullNameAr} ، {fmtDate(r.createdAt, true)}
                      {r.approvedBy && ` ، ${status === "REJECTED" ? "رفضه" : "وافق عليه"} ${r.approvedBy.fullNameAr}`}
                    </p>
                  </div>
                  {mayApprove &&
                    (own ? (
                      <p className="text-xs text-ink-3">انت اللي طلبته، لازم حد تاني يوافق.</p>
                    ) : (
                      <div className="flex gap-2">
                        <Button
                          tone="primary"
                          className="px-2.5 py-1"
                          busy={approve.isPending && approve.variables === r.id}
                          onClick={() => {
                            setMsg(null);
                            approve.mutate(r.id);
                          }}
                        >
                          وافق ورجّع الفلوس
                        </Button>
                        <Button tone="danger" className="px-2.5 py-1" onClick={() => setRejecting(r)}>
                          ارفض
                        </Button>
                      </div>
                    ))}
                </li>
              );
            })}
          </ul>
        )}
      </Panel>
      <RejectDialog refund={rejecting} onClose={() => setRejecting(null)} />
    </div>
  );
}

function RejectDialog({ refund, onClose }: { refund: RefundRow | null; onClose: () => void }) {
  const [reason, setReason] = useState("");
  const close = () => {
    setReason("");
    onClose();
  };
  const reject = useLabMutation((b: { id: string; reason: string }) => labApi.post(`/v1/refunds/${b.id}/reject`, { reason: b.reason }), close);
  return (
    <Dialog open={!!refund} onClose={close} title="رفض الاسترداد">
      {refund && (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            reject.mutate({ id: refund.id, reason: reason.trim() });
          }}
        >
          <Field label="سبب الرفض">
            <Textarea value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} required />
          </Field>
          {reject.isError && <Notice>{errorText(reject.error)}</Notice>}
          <div className="flex justify-end gap-2">
            <Button type="button" onClick={close}>
              رجوع
            </Button>
            <Button tone="danger" busy={reject.isPending} disabled={reason.trim().length < 3}>
              ارفض الاسترداد
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
