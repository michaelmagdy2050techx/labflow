"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { Dialog } from "@/components/dialog";
import { Money } from "@/components/lab";
import { Button, Field, Input, Notice, Panel, Select, Textarea } from "@/components/ui";
import { errorText, labApi, useLab, useLabMutation } from "../../../context";
import { can, currencyLabel, type ExpenseCategory, expenseStatusLabel, fmtDate, type PoLine, type PurchaseOrder, poStatusLabel, poTone, Tag } from "../../../model";
import { goodQty, todayIn } from "../../inventory/forms";
import { PO_APPROVE, PoForm, PURCHASE } from "../po-form";

type Ask = "return" | "cancel" | "close" | "receive" | "bill" | "edit";

export default function PurchaseOrderPage() {
  const { id } = useParams<{ id: string }>();
  const c = useLab();
  const cur = currencyLabel(c.lab.currency);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const q = useQuery({ queryKey: ["purchase-order", id], queryFn: () => labApi.get<PurchaseOrder>(`/v1/purchase-orders/${id}`) });
  const act = useLabMutation((path: "submit" | "approve") => labApi.post<PurchaseOrder>(`/v1/purchase-orders/${id}/${path}`), (po) =>
    setNotice(po.status === "SUBMITTED" ? "اتبعت للاعتماد." : "اتعتمد الأمر. ابعته للمورد، ولما البضاعة توصل استلمها من هنا."),
  );

  if (q.isPending) return <p className="text-sm text-ink-3">جاري التحميل…</p>;
  if (q.isError) return <Notice>{errorText(q.error)}</Notice>;
  const po = q.data;
  const b = po.branchId;
  const buyer = can(c.access, PURCHASE, b);
  const approver = can(c.access, PO_APPROVE, b);
  const mine = po.createdBy.id === c.user.id;
  const receiver = buyer || can(c.access, "inventory.manage", b);
  const billable = po.status === "RECEIVED" && !po.expense && can(c.access, "finance.expenses.submit", b) && po.receivedValue !== "0.00";
  const done = (msg: string) => {
    setAsk(null);
    setNotice(msg);
  };

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link href="/purchase-orders" className="text-sm text-ink-3 hover:underline">
            أوامر الشراء
          </Link>
          <h1 className="flex flex-wrap items-center gap-2 text-xl font-bold">
            أمر شراء <bdi dir="ltr">{po.poNo}</bdi> <Tag tone={poTone[po.status]}>{poStatusLabel[po.status]}</Tag>
          </h1>
          <p className="text-sm text-ink-2">
            من {po.supplier.name}
            {po.supplier.phone && (
              <>
                {" "}
                (<bdi dir="ltr">{po.supplier.phone}</bdi>)
              </>
            )}{" "}
            لمخزن {po.branch.nameAr}
            {po.expectedAt && ` ، متوقع يوصل ${fmtDate(po.expectedAt)}`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {po.status === "DRAFT" && buyer && (
            <>
              <Button tone="primary" busy={act.isPending} onClick={() => (setNotice(null), act.mutate("submit"))}>
                ابعته للاعتماد
              </Button>
              <Button onClick={() => setAsk("edit")}>عدّل</Button>
            </>
          )}
          {po.status === "SUBMITTED" && approver && !mine && (
            <>
              <Button tone="primary" busy={act.isPending} onClick={() => (setNotice(null), act.mutate("approve"))}>
                اعتمد الأمر
              </Button>
              <Button onClick={() => setAsk("return")}>رجّعه للتعديل</Button>
            </>
          )}
          {(po.status === "APPROVED" || po.status === "PARTIALLY_RECEIVED") && receiver && (
            <Button tone="primary" onClick={() => (setNotice(null), setAsk("receive"))}>
              استلم البضاعة
            </Button>
          )}
          {po.status === "PARTIALLY_RECEIVED" && buyer && <Button onClick={() => setAsk("close")}>اقفله، الباقي مش جاي</Button>}
          {billable && (
            <Button tone="primary" onClick={() => (setNotice(null), setAsk("bill"))}>
              سجّله كمصروف
            </Button>
          )}
          {["DRAFT", "SUBMITTED", "APPROVED"].includes(po.status) && (buyer || approver) && (
            <Button tone="danger" onClick={() => setAsk("cancel")}>
              الغي الأمر
            </Button>
          )}
        </div>
      </div>
      {po.status === "SUBMITTED" && mine && approver && <Notice tone="warn">انت اللي عملت الأمر ده، فلازم حد تاني يعتمده.</Notice>}
      {notice && <Notice tone="ok">{notice}</Notice>}
      {act.isError && <Notice>{errorText(act.error)}</Notice>}
      {po.status === "CANCELLED" && (
        <Notice>
          اتلغى {po.cancelledAt && fmtDate(po.cancelledAt, true)} بواسطة {po.cancelledBy?.fullNameAr}. السبب: {po.cancelReason}
        </Notice>
      )}
      {po.expense && (
        <Notice tone="ok">
          اتسجل كمصروف <bdi dir="ltr">{po.expense.expenseNo}</bdi> ({expenseStatusLabel[po.expense.status]}).{" "}
          <Link href="/expenses" className="underline">
            روح للمصروفات
          </Link>{" "}
          عشان يتعتمد ويتدفع للمورد.
        </Notice>
      )}

      <Panel title="الأصناف">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[44rem] text-sm">
            <thead className="text-xs text-ink-3">
              <tr className="border-b border-line">
                <th className="px-4 py-2 text-start font-medium">الصنف</th>
                <th className="px-4 py-2 text-end font-medium">المطلوب</th>
                <th className="px-4 py-2 text-end font-medium">اتستلم</th>
                <th className="px-4 py-2 text-end font-medium">سعر الوحدة</th>
                <th className="px-4 py-2 text-end font-medium">الإجمالي</th>
              </tr>
            </thead>
            <tbody>
              {po.lines.map((l) => (
                <tr key={l.id} className="border-b border-line-2 last:border-0">
                  <td className="px-4 py-3">
                    <Link href={`/inventory/items/${l.item.id}?branch=${b}`} className="hover:underline">
                      {l.item.nameAr}
                    </Link>
                    <p className="text-xs text-ink-3">
                      <bdi dir="ltr">{l.item.sku}</bdi>
                    </p>
                  </td>
                  <td className="px-4 py-3 text-end whitespace-nowrap">
                    {l.quantityOrdered} <span className="text-ink-3">{l.item.unit}</span>
                  </td>
                  <td className={`px-4 py-3 text-end whitespace-nowrap ${l.remaining === "0" ? "text-ok" : ""}`}>{l.quantityReceived}</td>
                  <td className="px-4 py-3 text-end whitespace-nowrap">
                    <Money amount={l.unitCost} currency={cur} />
                  </td>
                  <td className="px-4 py-3 text-end font-medium whitespace-nowrap">
                    <Money amount={l.lineTotal} currency={cur} />
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t border-line font-bold">
                <td className="px-4 py-3" colSpan={4}>
                  إجمالي الأمر
                  {po.receivedValue !== "0.00" && po.receivedValue !== po.total && (
                    <span className="ms-2 text-xs font-normal text-ink-2">
                      (قيمة اللي اتستلم <Money amount={po.receivedValue} currency={cur} />)
                    </span>
                  )}
                </td>
                <td className="px-4 py-3 text-end whitespace-nowrap" data-testid="po-total">
                  <Money amount={po.total} currency={cur} />
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </Panel>

      <Panel title="مين عمل إيه">
        <ul className="space-y-1 p-4 text-sm text-ink-2">
          <li>
            كتبه {po.createdBy.fullNameAr} في {fmtDate(po.createdAt, true)}
          </li>
          {po.submittedAt && <li>اتبعت للاعتماد {fmtDate(po.submittedAt, true)}</li>}
          {po.approvedBy && po.approvedAt && (
            <li>
              اعتمده {po.approvedBy.fullNameAr} في {fmtDate(po.approvedAt, true)}
            </li>
          )}
          {po.receivedAt && <li>اتقفل الاستلام {fmtDate(po.receivedAt, true)}</li>}
        </ul>
        {po.notes && <p className="border-t border-line px-4 py-3 text-sm whitespace-pre-wrap">{po.notes}</p>}
      </Panel>

      <Dialog open={ask === "edit"} onClose={() => setAsk(null)} title={`تعديل ${po.poNo}`} wide>
        {ask === "edit" && <PoForm po={po} onDone={() => done("اتحفظ التعديل.")} onCancel={() => setAsk(null)} />}
      </Dialog>
      <Dialog open={ask === "receive"} onClose={() => setAsk(null)} title="استلام بضاعة" wide>
        {ask === "receive" && <Receive po={po} onDone={(p) => done(p.status === "RECEIVED" ? "اتستلم الأمر بالكامل ودخل المخزن." : "اتستلم الجزء ده ودخل المخزن.")} onCancel={() => setAsk(null)} />}
      </Dialog>
      <Dialog open={ask === "bill"} onClose={() => setAsk(null)} title="تسجيل الأمر كمصروف">
        {ask === "bill" && <Bill po={po} onDone={() => (setAsk(null), setNotice(null))} onCancel={() => setAsk(null)} />}
      </Dialog>
      {(ask === "return" || ask === "cancel" || ask === "close") && (
        <Dialog open onClose={() => setAsk(null)} title={ask === "return" ? "رجّع الأمر للتعديل" : ask === "cancel" ? "إلغاء الأمر" : "قفل الأمر"}>
          <Reason
            path={ask}
            id={po.id}
            label={ask === "return" ? "المطلوب تعديله" : ask === "cancel" ? "سبب الإلغاء" : "ليه الباقي مش جاي"}
            action={ask === "return" ? "رجّعه" : ask === "cancel" ? "الغي الأمر" : "اقفل الأمر"}
            onDone={() => done(ask === "return" ? "رجع للي كتبه عشان يعدّله." : ask === "cancel" ? "اتلغى الأمر." : "اتقفل الأمر، وتقدر تسجله كمصروف دلوقتي.")}
            onCancel={() => setAsk(null)}
          />
        </Dialog>
      )}
    </div>
  );
}

function Reason({ path, id, label, action, onDone, onCancel }: { path: "return" | "cancel" | "close"; id: string; label: string; action: string; onDone: () => void; onCancel: () => void }) {
  const [reason, setReason] = useState("");
  const m = useLabMutation((r: string) => labApi.post(`/v1/purchase-orders/${id}/${path}`, { reason: r }), onDone);
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        m.mutate(reason.trim());
      }}
    >
      <Field label={label}>
        <Textarea value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
      </Field>
      {m.isError && <Notice>{errorText(m.error)}</Notice>}
      <div className="flex justify-end gap-2">
        <Button type="button" onClick={onCancel}>
          إلغاء
        </Button>
        <Button tone={path === "cancel" ? "danger" : "primary"} busy={m.isPending} disabled={reason.trim().length < 3}>
          {action}
        </Button>
      </div>
    </form>
  );
}

interface Got {
  take: boolean;
  quantity: string;
  batchNo: string;
  expiresAt: string;
}

/** What arrived: per line the quantity (up to what is left), and the lot and expiry when the item tracks them. */
function Receive({ po, onDone, onCancel }: { po: PurchaseOrder; onDone: (po: PurchaseOrder) => void; onCancel: () => void }) {
  const c = useLab();
  const open = po.lines.filter((l) => l.remaining !== "0");
  const [got, setGot] = useState<Record<string, Got>>(() => Object.fromEntries(open.map((l) => [l.id, { take: true, quantity: l.remaining, batchNo: "", expiresAt: "" }])));
  const m = useLabMutation(
    () =>
      labApi.post<PurchaseOrder>(`/v1/purchase-orders/${po.id}/receive`, {
        lines: open
          .filter((l) => got[l.id]!.take)
          .map((l) => ({ lineId: l.id, quantity: got[l.id]!.quantity.trim(), batchNo: l.item.trackBatches ? got[l.id]!.batchNo.trim() || null : null, expiresAt: l.item.trackBatches && got[l.id]!.expiresAt ? got[l.id]!.expiresAt : null })),
      }),
    onDone,
  );
  const set = (id: string, p: Partial<Got>) => setGot({ ...got, [id]: { ...got[id]!, ...p } });
  const lineOk = (l: PoLine) => {
    const g = got[l.id]!;
    return !g.take || (goodQty(g.quantity) && Number(g.quantity) <= Number(l.remaining) && (!l.item.trackBatches || g.batchNo.trim()));
  };
  const ready = open.some((l) => got[l.id]!.take) && open.every(lineOk);
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        m.mutate(undefined);
      }}
    >
      <p className="text-sm text-ink-2">اكتب اللي وصل فعلاً. الأصناف اللي بتتتبع بالدفعة محتاجة رقم الدفعة (Lot) وتاريخ الصلاحية اللي على العلبة.</p>
      <div className="divide-y divide-line-2 rounded-md border border-line">
        {open.map((l) => {
          const g = got[l.id]!;
          const over = goodQty(g.quantity) && Number(g.quantity) > Number(l.remaining);
          return (
            <div key={l.id} className="space-y-2 p-3" data-testid={`receive-${l.item.sku}`}>
              <label className="flex items-center gap-2 text-sm font-medium">
                <input type="checkbox" checked={g.take} onChange={(e) => set(l.id, { take: e.target.checked })} />
                {l.item.nameAr}
                <span className="text-xs font-normal text-ink-3">
                  باقي {l.remaining} {l.item.unit}
                </span>
              </label>
              {g.take && (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <Field label={`وصل (${l.item.unit})`} error={over ? `الباقي ${l.remaining} بس` : undefined}>
                    <Input ltr inputMode="decimal" value={g.quantity} invalid={over || (!!g.quantity && !goodQty(g.quantity))} onChange={(e) => set(l.id, { quantity: e.target.value })} />
                  </Field>
                  {l.item.trackBatches && (
                    <>
                      <Field label="رقم الدفعة (Lot)">
                        <Input ltr value={g.batchNo} maxLength={60} onChange={(e) => set(l.id, { batchNo: e.target.value })} />
                      </Field>
                      <Field label="الصلاحية">
                        <Input ltr type="date" min={todayIn(c.lab.timezone)} value={g.expiresAt} onChange={(e) => set(l.id, { expiresAt: e.target.value })} />
                      </Field>
                    </>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {m.isError && <Notice>{errorText(m.error)}</Notice>}
      <div className="flex justify-end gap-2">
        <Button type="button" onClick={onCancel}>
          إلغاء
        </Button>
        <Button tone="primary" busy={m.isPending} disabled={!ready}>
          دخّل للمخزن
        </Button>
      </div>
    </form>
  );
}

function Bill({ po, onDone, onCancel }: { po: PurchaseOrder; onDone: (e: { expenseNo: string }) => void; onCancel: () => void }) {
  const c = useLab();
  const cats = useQuery({ queryKey: ["expense-categories"], queryFn: () => labApi.get<ExpenseCategory[]>("/v1/expense-categories") });
  const [categoryId, setCategoryId] = useState("");
  const m = useLabMutation((id: string) => labApi.post<{ expenseNo: string }>(`/v1/purchase-orders/${po.id}/bill`, { categoryId: id }), onDone);
  const active = (cats.data ?? []).filter((x) => x.isActive);
  return (
    <form
      className="space-y-3 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        m.mutate(categoryId);
      }}
    >
      <p>
        هيتسجل مصروف على {po.supplier.name} بقيمة اللي اتستلم فعلاً: <strong><Money amount={po.receivedValue} currency={currencyLabel(c.lab.currency)} /></strong>. بعدها بيتعتمد ويتدفع من شاشة المصروفات زي أي مصروف.
      </p>
      <Field label="بند المصروف">
        <Select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
          <option value="">اختار البند</option>
          {active.map((x) => (
            <option key={x.id} value={x.id}>
              {x.nameAr}
            </option>
          ))}
        </Select>
      </Field>
      {cats.data && active.length === 0 && <Notice tone="warn">مفيش بنود مصروفات. المحاسب يضيف بند زي &quot;مستلزمات معمل&quot; من شاشة المصروفات.</Notice>}
      {m.isError && <Notice>{errorText(m.error)}</Notice>}
      <div className="flex justify-end gap-2">
        <Button type="button" onClick={onCancel}>
          إلغاء
        </Button>
        <Button tone="primary" busy={m.isPending} disabled={!categoryId}>
          سجّل المصروف
        </Button>
      </div>
    </form>
  );
}
