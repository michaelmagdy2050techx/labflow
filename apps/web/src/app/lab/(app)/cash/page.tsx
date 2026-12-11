"use client";

import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { Dialog } from "@/components/dialog";
import { Money } from "@/components/lab";
import { Button, Field, Input, Notice, Panel, Select, Textarea } from "@/components/ui";
import { errorText, labApi, useLab, useLabMutation } from "../../context";
import { AMOUNT, fromPiastres, piastres } from "../catalog/hooks";
import { can, type CashSession, cashStatusLabel, type CashTotals, currencyLabel, fmtDate, payMethodLabel, Tag } from "../../model";

type Current = CashSession & CashTotals;

export default function Cash() {
  const c = useLab();
  const cur = currencyLabel(c.lab.currency);
  const branches = c.branches.filter((b) => b.isActive && (can(c.access, "finance.cash", b.id) || can(c.access, "finance.cash.review", b.id)));
  const [branchId, setBranchId] = useState(branches[0]?.id ?? "");
  // Kept here: once closed, the drawer panel gives way to the open form, but the closing figures stay shown.
  const [closed, setClosed] = useState<CashSession | null>(null);
  const [reviewing, setReviewing] = useState<CashSession | null>(null);
  const data = useQuery({
    queryKey: ["cash", branchId],
    queryFn: () => labApi.get<{ current: Current | null; history: CashSession[] }>(`/v1/cash-sessions?branchId=${branchId}`),
    enabled: !!branchId,
  });

  if (branches.length === 0) return <Notice>مش مسموحلك تشتغل على خزنة أي فرع شغال.</Notice>;

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold">الخزنة</h1>
          <p className="text-sm text-ink-2">افتح الخزنة أول اليوم بالفكّة اللي فيها، وكل دفعة كاش بتتسجل عليها. وانت بتقفل اعدّ الفلوس والسيستم يقولك الفرق.</p>
        </div>
        {branches.length > 1 && (
          <div className="w-56">
            <Field label="الفرع">
              <Select
                value={branchId}
                onChange={(e) => {
                  setBranchId(e.target.value);
                  setClosed(null);
                }}
              >
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.nameAr}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
        )}
      </div>

      {closed && <ClosedNotice result={closed} cur={cur} />}
      {data.isPending ? (
        <p className="text-sm text-ink-3">جاري التحميل…</p>
      ) : data.isError ? (
        <Notice>{errorText(data.error)}</Notice>
      ) : data.data.current ? (
        can(c.access, "finance.cash", branchId) ? (
          <OpenDrawer s={data.data.current} cur={cur} onClosed={setClosed} />
        ) : (
          <Notice tone="warn">خزنة الفرع مفتوحة دلوقتي. هتقدر تراجع التقفيل بعد ما تتقفل.</Notice>
        )
      ) : can(c.access, "finance.cash", branchId) ? (
        <OpenForm branchId={branchId} cur={cur} onOpened={() => setClosed(null)} />
      ) : (
        <Notice tone="warn">الخزنة مقفولة.</Notice>
      )}

      {data.data && data.data.history.length > 0 && (
        <Panel title="الأيام اللي فاتت">
          <div className="relative overflow-x-auto">
            <table className="w-full min-w-[60rem] text-sm">
              <thead className="text-xs text-ink-3">
                <tr className="border-b border-line">
                  <th className="px-4 py-2 text-start font-medium">من</th>
                  <th className="px-4 py-2 text-start font-medium">لحد</th>
                  <th className="px-4 py-2 text-end font-medium">المتوقع</th>
                  <th className="px-4 py-2 text-end font-medium">المعدود</th>
                  <th className="px-4 py-2 text-end font-medium">الفرق</th>
                  <th className="px-4 py-2 text-start font-medium">قفلها</th>
                  <th className="px-4 py-2 text-start font-medium">المراجعة</th>
                  <th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody>
                {data.data.history.map((h) => (
                  <tr key={h.id} className="border-b border-line-2 last:border-0">
                    <td className="px-4 py-3">{fmtDate(h.openedAt, true)}</td>
                    <td className="px-4 py-3">{fmtDate(h.closedAt, true)}</td>
                    <td className="px-4 py-3 text-end">{h.expectedCash ? <Money amount={h.expectedCash} currency={cur} /> : "—"}</td>
                    <td className="px-4 py-3 text-end">{h.countedCash ? <Money amount={h.countedCash} currency={cur} /> : "—"}</td>
                    <td className="px-4 py-3 text-end">{h.variance ? <Variance v={h.variance} cur={cur} /> : "—"}</td>
                    <td className="px-4 py-3 text-ink-2">
                      {h.closedBy?.fullNameAr ?? "—"}
                      {h.notes && <p className="text-xs text-ink-3">{h.notes}</p>}
                    </td>
                    <td className="px-4 py-3">
                      <Tag tone={h.status === "RECONCILED" ? "ok" : "warn"}>{cashStatusLabel[h.status]}</Tag>
                      {h.reconciledBy && (
                        <p className="mt-1 text-xs text-ink-3">
                          {h.reconciledBy.fullNameAr} ، {fmtDate(h.reconciledAt, true)}
                        </p>
                      )}
                      {h.reviewNote && <p className="text-xs text-ink-3">{h.reviewNote}</p>}
                    </td>
                    <td className="px-4 py-3 text-end whitespace-nowrap">
                      <a href={`/cash-sheet/${h.id}`} target="_blank" rel="noreferrer" className="text-cobalt underline-offset-2 hover:underline">
                        تقرير التقفيل
                      </a>
                      {h.status === "CLOSED" && can(c.access, "finance.cash.review", h.branchId) && h.closedBy?.id !== c.user.id && (
                        <Button className="ms-3" onClick={() => setReviewing(h)}>
                          راجع
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}
      <Dialog open={!!reviewing} onClose={() => setReviewing(null)} title="مراجعة تقفيل الخزنة">
        {reviewing && <Review s={reviewing} cur={cur} onDone={() => setReviewing(null)} />}
      </Dialog>
    </div>
  );
}

function Review({ s, cur, onDone }: { s: CashSession; cur: string; onDone: () => void }) {
  const [note, setNote] = useState("");
  const review = useLabMutation((b: { note: string | null }) => labApi.post<CashSession>(`/v1/cash-sessions/${s.id}/review`, b), onDone);
  const hasDiff = !!s.variance && piastres(s.variance.replace("-", "")) !== 0n;
  const needNote = hasDiff && note.trim().length < 3;
  return (
    <form
      className="space-y-3 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        review.mutate({ note: note.trim() || null });
      }}
    >
      <p className="text-ink-2">
        قفلها {s.closedBy?.fullNameAr ?? "—"} في {fmtDate(s.closedAt, true)}. راجع تقرير التقفيل والفلوس اللي اتسلمت قبل ما توافق، لأن التقفيل بعد المراجعة مبيتعدلش.
      </p>
      <dl className="space-y-1">
        <Line label="المتوقع">{s.expectedCash ? <Money amount={s.expectedCash} currency={cur} /> : "—"}</Line>
        <Line label="المعدود">{s.countedCash ? <Money amount={s.countedCash} currency={cur} /> : "—"}</Line>
        <Line label="الفرق">{s.variance ? <Variance v={s.variance} cur={cur} /> : "—"}</Line>
      </dl>
      {s.notes && <p className="rounded-md bg-bench p-2 text-ink-2">ملاحظة اللي قفل: {s.notes}</p>}
      <Field label="ملاحظة المراجعة" hint={hasDiff ? "مطلوبة لأن فيه فرق: اكتب اتعمل إيه فيه." : "اختياري."}>
        <Textarea value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
      </Field>
      {review.isError && <Notice>{errorText(review.error)}</Notice>}
      <div className="flex justify-end gap-2">
        <Button type="button" onClick={onDone}>
          إلغاء
        </Button>
        <Button tone="primary" busy={review.isPending} disabled={needNote}>
          وافق على التقفيل
        </Button>
      </div>
    </form>
  );
}

function Variance({ v, cur }: { v: string; cur: string }) {
  const neg = v.startsWith("-");
  const zero = piastres(v.replace("-", "")) === 0n;
  return (
    <span className={zero ? "text-ok" : neg ? "text-crit" : "text-warn"}>
      {zero ? "مظبوطة" : neg ? "عجز " : "زيادة "}
      {!zero && <Money amount={v.replace("-", "")} currency={cur} />}
    </span>
  );
}

function OpenForm({ branchId, cur, onOpened }: { branchId: string; cur: string; onOpened: () => void }) {
  const [float, setFloat] = useState("0");
  const open = useLabMutation((b: { branchId: string; openingFloat: string }) => labApi.post("/v1/cash-sessions/open", b), onOpened);
  const bad = !AMOUNT.test(float.trim());
  return (
    <Panel title="الخزنة مقفولة">
      <form
        className="flex flex-wrap items-end gap-3 p-4"
        onSubmit={(e) => {
          e.preventDefault();
          open.mutate({ branchId, openingFloat: float.trim() });
        }}
      >
        <div className="w-48">
          <Field label={`الفكّة في الدرج (${cur})`}>
            <Input ltr inputMode="decimal" value={float} onChange={(e) => setFloat(e.target.value)} invalid={bad} />
          </Field>
        </div>
        <Button tone="primary" busy={open.isPending} disabled={bad}>
          افتح الخزنة
        </Button>
        {open.isError && (
          <div className="w-full">
            <Notice>{errorText(open.error)}</Notice>
          </div>
        )}
      </form>
    </Panel>
  );
}

function OpenDrawer({ s, cur, onClosed }: { s: Current; cur: string; onClosed: (r: CashSession) => void }) {
  const [counted, setCounted] = useState("");
  const [notes, setNotes] = useState("");
  const close = useLabMutation((b: { countedCash: string; notes: string | null }) => labApi.post<CashSession>(`/v1/cash-sessions/${s.id}/close`, b), onClosed);
  const ok = AMOUNT.test(counted.trim());
  const diff = ok ? piastres(counted.trim()) - piastres(s.expectedCash) : null;
  const needReason = diff !== null && diff !== 0n && notes.trim().length < 3;

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <Panel title="الخزنة مفتوحة">
        <dl className="space-y-1.5 p-4 text-sm">
          <Line label="فتحها">
            {s.openedBy.fullNameAr} ، {fmtDate(s.openedAt, true)}
          </Line>
          <Line label="الفكّة">
            <Money amount={s.openingFloat} currency={cur} />
          </Line>
          <Line label="كاش دخل">
            <Money amount={s.cashIn} currency={cur} />
          </Line>
          <Line label="كاش رجع لمرضى">
            <Money amount={s.cashRefunds} currency={cur} />
          </Line>
          <Line label={`مصروفات اتصرفت كاش${s.cashExpenseCount ? ` (${s.cashExpenseCount})` : ""}`}>
            <Money amount={s.cashExpenses} currency={cur} />
          </Line>
          <div className="flex justify-between border-t border-line pt-2 font-bold">
            <dt>المفروض في الدرج</dt>
            <dd data-testid="expected-cash">
              <Money amount={s.expectedCash} currency={cur} />
            </dd>
          </div>
        </dl>
        {s.payments.length > 0 && (
          <div className="border-t border-line p-4 text-sm">
            <p className="mb-2 font-medium">المدفوعات بطريقة الدفع</p>
            <ul className="space-y-1">
              {s.payments.map((p) => (
                <li key={p.method} className="flex justify-between">
                  <span className="text-ink-2">
                    {payMethodLabel[p.method]} (<bdi>{p.count}</bdi>)
                  </span>
                  <Money amount={p.amount} currency={cur} />
                </li>
              ))}
            </ul>
          </div>
        )}
      </Panel>
      <Panel title="قفل الخزنة">
        <form
          className="space-y-3 p-4"
          onSubmit={(e) => {
            e.preventDefault();
            close.mutate({ countedCash: counted.trim(), notes: notes.trim() || null });
          }}
        >
          <Field label={`الكاش اللي اتعدّ فعلاً (${cur})`}>
            <Input ltr inputMode="decimal" value={counted} onChange={(e) => setCounted(e.target.value)} />
          </Field>
          {diff !== null && (
            <p className={`text-sm ${diff === 0n ? "text-ok" : diff < 0n ? "text-crit" : "text-warn"}`}>
              {diff === 0n ? "مظبوطة على المتوقع." : diff < 0n ? <>عجز <Money amount={fromPiastres(-diff)} currency={cur} /></> : <>زيادة <Money amount={fromPiastres(diff)} currency={cur} /></>}
            </p>
          )}
          <Field label="ملاحظات" hint={diff !== null && diff !== 0n ? "مطلوبة لأن فيه فرق: اكتب سببه." : "اختياري."}>
            <Textarea value={notes} maxLength={500} onChange={(e) => setNotes(e.target.value)} />
          </Field>
          {close.isError && <Notice>{errorText(close.error)}</Notice>}
          <Button tone="primary" busy={close.isPending} disabled={!ok || needReason}>
            اقفل الخزنة
          </Button>
        </form>
      </Panel>
    </div>
  );
}

function ClosedNotice({ result, cur }: { result: CashSession; cur: string }) {
  return (
    <Notice tone={result.variance && piastres(result.variance.replace("-", "")) === 0n ? "ok" : "warn"}>
      الخزنة اتقفلت. المتوقع <Money amount={result.expectedCash ?? "0.00"} currency={cur} /> والمعدود <Money amount={result.countedCash ?? "0.00"} currency={cur} />
      {result.variance && (
        <>
          {" ، "}
          <Variance v={result.variance} cur={cur} />
        </>
      )}
      .{" "}
      <a href={`/cash-sheet/${result.id}`} target="_blank" rel="noreferrer" className="font-medium underline">
        اطبع تقرير التقفيل
      </a>
    </Notice>
  );
}

function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-ink-2">{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}
