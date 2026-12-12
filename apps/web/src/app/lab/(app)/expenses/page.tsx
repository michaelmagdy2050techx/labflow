"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { Dialog } from "@/components/dialog";
import { Money } from "@/components/lab";
import { Button, Field, Input, Notice, Panel, Select, Textarea } from "@/components/ui";
import { errorText, labApi, useLab, useLabMutation } from "../../context";
import { AMOUNT } from "../catalog/hooks";
import {
  can,
  currencyLabel,
  type Expense,
  type ExpenseCategory,
  type ExpensePage,
  type ExpenseStatus,
  expenseStatusLabel,
  expenseTone,
  fmtDate,
  type PayMethod,
  payMethodLabel,
  type Supplier,
  Tag,
} from "../../model";

const SUBMIT = "finance.expenses.submit";
const APPROVE = "finance.expenses.approve";
const ACCEPT = "image/jpeg,image/png,image/webp,application/pdf";
const MAX_MB = 5;
const filters: { key: ExpenseStatus | "ALL"; label: string }[] = [
  { key: "SUBMITTED", label: "مستنية اعتماد" },
  { key: "APPROVED", label: "معتمدة ولسه متصرفتش" },
  { key: "PAID", label: "اتصرفت" },
  { key: "REJECTED", label: "مرفوضة" },
  { key: "ALL", label: "الكل" },
];

/** A file the user picked, checked here for size and type before it is sent (the server checks again). */
function fileProblem(f: File | null): string | null {
  if (!f) return null;
  if (f.size > MAX_MB * 1024 * 1024) return `أقصى حجم للملف ${MAX_MB} ميجا.`;
  if (!ACCEPT.split(",").includes(f.type)) return "ارفع صورة (JPG أو PNG أو WEBP) أو ملف PDF.";
  return null;
}

export default function Expenses() {
  const c = useLab();
  const cur = currencyLabel(c.lab.currency);
  const branches = c.branches.filter((b) => can(c.access, SUBMIT, b.id) || can(c.access, APPROVE, b.id));
  const approver = can(c.access, APPROVE);
  const [status, setStatus] = useState<ExpenseStatus | "ALL">(approver ? "SUBMITTED" : "ALL");
  const [branchId, setBranchId] = useState("");
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const [paying, setPaying] = useState<Expense | null>(null);
  const [rejecting, setRejecting] = useState<Expense | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const qs = new URLSearchParams({ page: String(page), pageSize: "25", ...(status !== "ALL" ? { status } : {}), ...(branchId ? { branchId } : {}) }).toString();
  const list = useQuery({ queryKey: ["expenses", qs], queryFn: () => labApi.get<ExpensePage>(`/v1/expenses?${qs}`) });
  const approve = useLabMutation((id: string) => labApi.post<Expense>(`/v1/expenses/${id}/approve`), (e) => setNotice(`اتعتمد المصروف ${e.expenseNo}.`));

  if (branches.length === 0) return <Notice>مش مسموحلك تشتغل على المصروفات في أي فرع.</Notice>;
  const totals = list.data?.totals;

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold">المصروفات</h1>
          <p className="text-sm text-ink-2">سجّل المصروف بإيصاله، وحد تاني يعتمده، وبعدها يتصرف كاش من الخزنة أو بتحويل.</p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          {branches.length > 1 && (
            <div className="w-48">
              <Field label="الفرع">
                <Select
                  value={branchId}
                  onChange={(e) => {
                    setBranchId(e.target.value);
                    setPage(1);
                  }}
                >
                  <option value="">كل الفروع</option>
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.nameAr}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
          )}
          {can(c.access, SUBMIT) && (
            <Button tone="primary" onClick={() => setCreating(true)}>
              سجّل مصروف
            </Button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap gap-1" role="group" aria-label="الحالة">
        {filters.map((f) => {
          const t = f.key === "ALL" ? null : totals?.[f.key];
          return (
            <button
              key={f.key}
              type="button"
              aria-pressed={status === f.key}
              onClick={() => {
                setStatus(f.key);
                setPage(1);
              }}
              className={`rounded-md border px-3 py-1.5 text-start text-sm ${status === f.key ? "border-cobalt bg-cobalt text-white" : "border-line bg-paper hover:bg-bench"}`}
            >
              {f.label}
              {t && (
                <span className={`ms-1.5 text-xs ${status === f.key ? "text-white/80" : "text-ink-3"}`}>
                  ({t.count}) <bdi dir="ltr">{t.amount}</bdi>
                </span>
              )}
            </button>
          );
        })}
      </div>

      {notice && <Notice tone="ok">{notice}</Notice>}
      {approve.isError && <Notice>{errorText(approve.error)}</Notice>}

      <Panel>
        {list.isPending ? (
          <p className="p-4 text-sm text-ink-3">جاري التحميل…</p>
        ) : list.isError ? (
          <div className="p-4">
            <Notice>{errorText(list.error)}</Notice>
          </div>
        ) : list.data.items.length === 0 ? (
          <p className="p-6 text-center text-sm text-ink-2">{status === "SUBMITTED" ? "مفيش مصروفات مستنية اعتماد." : "مفيش مصروفات هنا."}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[56rem] text-sm">
              <thead className="text-xs text-ink-3">
                <tr className="border-b border-line">
                  <th className="px-4 py-2 text-start font-medium">المصروف</th>
                  <th className="px-4 py-2 text-start font-medium">البند والمورد</th>
                  <th className="px-4 py-2 text-end font-medium">المبلغ</th>
                  <th className="px-4 py-2 text-start font-medium">الحالة</th>
                  <th className="px-4 py-2 text-start font-medium">الإيصال</th>
                  <th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody>
                {list.data.items.map((e) => (
                  <Row
                    key={e.id}
                    e={e}
                    cur={cur}
                    onApprove={() => {
                      setNotice(null);
                      approve.mutate(e.id);
                    }}
                    approving={approve.isPending && approve.variables === e.id}
                    onReject={() => setRejecting(e)}
                    onPay={() => setPaying(e)}
                    onNotice={setNotice}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
        {list.data && list.data.total > list.data.pageSize && (
          <div className="flex items-center justify-between border-t border-line px-4 py-2 text-sm">
            <span className="text-ink-3">
              {list.data.total} مصروف ، صفحة {page} من {Math.ceil(list.data.total / list.data.pageSize)}
            </span>
            <div className="flex gap-2">
              <Button disabled={page === 1} onClick={() => setPage(page - 1)}>
                اللي قبله
              </Button>
              <Button disabled={page * list.data.pageSize >= list.data.total} onClick={() => setPage(page + 1)}>
                اللي بعده
              </Button>
            </div>
          </div>
        )}
      </Panel>

      {approver && <Categories />}

      <Dialog open={creating} onClose={() => setCreating(false)} title="مصروف جديد" wide>
        {creating && (
          <NewExpense
            cur={cur}
            onDone={(e, warn) => {
              setCreating(false);
              setStatus("SUBMITTED");
              setNotice(warn ?? `اتسجل المصروف ${e.expenseNo} ومستني اعتماد.`);
            }}
            onCancel={() => setCreating(false)}
          />
        )}
      </Dialog>
      <Dialog open={!!paying} onClose={() => setPaying(null)} title="صرف المصروف">
        {paying && (
          <Pay
            e={paying}
            cur={cur}
            onDone={(e) => {
              setPaying(null);
              setNotice(`اتصرف المصروف ${e.expenseNo} (${e.paymentMethod ? payMethodLabel[e.paymentMethod] : ""}).`);
            }}
            onCancel={() => setPaying(null)}
          />
        )}
      </Dialog>
      <Dialog open={!!rejecting} onClose={() => setRejecting(null)} title="رفض المصروف">
        {rejecting && (
          <Reject
            e={rejecting}
            onDone={(e) => {
              setRejecting(null);
              setNotice(`اترفض المصروف ${e.expenseNo}.`);
            }}
            onCancel={() => setRejecting(null)}
          />
        )}
      </Dialog>
    </div>
  );
}

function Row({
  e,
  cur,
  onApprove,
  approving,
  onReject,
  onPay,
  onNotice,
}: {
  e: Expense;
  cur: string;
  onApprove: () => void;
  approving: boolean;
  onReject: () => void;
  onPay: () => void;
  onNotice: (s: string | null) => void;
}) {
  const c = useLab();
  const mine = e.createdBy.id === c.user.id;
  const decides = e.status === "SUBMITTED" && can(c.access, APPROVE, e.branchId) && !mine;
  const pays = e.status === "APPROVED" && (can(c.access, "finance.cash", e.branchId) || can(c.access, APPROVE, e.branchId));
  const canAttach = (e.status === "SUBMITTED" || e.status === "APPROVED") && (mine || can(c.access, APPROVE, e.branchId));
  const upload = useLabMutation((f: File) => labApi.upload<Expense>(`/v1/expenses/${e.id}/receipt`, f), () => onNotice(`اترفع إيصال المصروف ${e.expenseNo}.`));
  const [fileError, setFileError] = useState<string | null>(null);

  return (
    <tr className="border-b border-line-2 align-top last:border-0" data-testid={`expense-${e.expenseNo}`}>
      <td className="px-4 py-3">
        <p className="font-medium">{e.description}</p>
        {e.purchaseOrder && (
          <Link href={`/purchase-orders/${e.purchaseOrder.id}`} className="text-xs text-cobalt hover:underline">
            شوف أمر الشراء
          </Link>
        )}
        <p className="text-xs text-ink-3">
          <bdi dir="ltr">{e.expenseNo}</bdi> ، {fmtDate(e.incurredOn)} ، {e.branch.nameAr}
        </p>
        <p className="text-xs text-ink-3">سجله {mine ? "انت" : e.createdBy.fullNameAr}</p>
      </td>
      <td className="px-4 py-3">
        {e.category.nameAr}
        {e.supplier && (
          <p className="text-xs">
            <Link href={`/suppliers/${e.supplier.id}`} className="text-cobalt hover:underline">
              {e.supplier.name}
            </Link>
          </p>
        )}
      </td>
      <td className="px-4 py-3 text-end font-bold whitespace-nowrap">
        <Money amount={e.amount} currency={cur} />
      </td>
      <td className="px-4 py-3">
        <Tag tone={expenseTone[e.status]}>{expenseStatusLabel[e.status]}</Tag>
        {e.approvedBy && e.status !== "SUBMITTED" && (
          <p className="mt-1 text-xs text-ink-3">
            {e.status === "REJECTED" ? "رفضه" : "اعتمده"} {e.approvedBy.fullNameAr}
          </p>
        )}
        {e.rejectionReason && <p className="text-xs text-ink-3">السبب: {e.rejectionReason}</p>}
        {e.status === "PAID" && e.paymentMethod && (
          <p className="text-xs text-ink-3">
            {payMethodLabel[e.paymentMethod]}
            {e.cashSessionId ? " من الخزنة" : ""} ، {e.paidBy?.fullNameAr}
            {e.paymentReference && (
              <>
                {" "}
                (<bdi dir="ltr">{e.paymentReference}</bdi>)
              </>
            )}
          </p>
        )}
      </td>
      <td className="px-4 py-3">
        {e.receipt ? (
          <a href={`/api/v1/expenses/${e.id}/receipt`} target="_blank" rel="noreferrer" className="text-cobalt hover:underline">
            {e.receipt.mime === "application/pdf" ? "افتح الـ PDF" : "شوف الصورة"}
          </a>
        ) : (
          <span className="text-xs text-warn">من غير إيصال</span>
        )}
        {canAttach && (
          <label className="mt-1 block cursor-pointer text-xs text-cobalt hover:underline">
            {upload.isPending ? "جاري الرفع…" : e.receipt ? "غيّر الإيصال" : "ارفع إيصال"}
            <input
              type="file"
              accept={ACCEPT}
              className="sr-only"
              aria-label={`إيصال ${e.expenseNo}`}
              onChange={(ev) => {
                const f = ev.target.files?.[0] ?? null;
                ev.target.value = "";
                const bad = fileProblem(f);
                setFileError(bad);
                if (f && !bad) {
                  onNotice(null);
                  upload.mutate(f);
                }
              }}
            />
          </label>
        )}
        {(fileError || upload.isError) && <p className="mt-1 text-xs text-crit">{fileError ?? errorText(upload.error)}</p>}
      </td>
      <td className="px-4 py-3 text-end whitespace-nowrap">
        {decides && (
          <div className="flex justify-end gap-2">
            <Button tone="primary" busy={approving} onClick={onApprove}>
              اعتمد
            </Button>
            <Button onClick={onReject}>ارفض</Button>
          </div>
        )}
        {e.status === "SUBMITTED" && mine && can(c.access, APPROVE, e.branchId) && <span className="text-xs text-ink-3">حد تاني يعتمده</span>}
        {pays && (
          <Button tone="primary" onClick={onPay}>
            اصرف
          </Button>
        )}
      </td>
    </tr>
  );
}

function NewExpense({ cur, onDone, onCancel }: { cur: string; onDone: (e: Expense, warn?: string) => void; onCancel: () => void }) {
  const c = useLab();
  const branches = c.branches.filter((b) => b.isActive && can(c.access, SUBMIT, b.id));
  const cats = useQuery({ queryKey: ["expense-categories"], queryFn: () => labApi.get<ExpenseCategory[]>("/v1/expense-categories") });
  const sups = useQuery({ queryKey: ["suppliers", "active"], queryFn: () => labApi.get<Supplier[]>("/v1/suppliers?active=1") });
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: c.lab.timezone }).format(new Date());
  const [f, setF] = useState({ branchId: branches[0]?.id ?? "", categoryId: "", supplierId: "", description: "", amount: "", incurredOn: today });
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const create = useLabMutation((b: typeof f) => labApi.post<Expense>("/v1/expenses", { ...b, supplierId: b.supplierId || null }));
  const active = (cats.data ?? []).filter((x) => x.isActive);
  const badAmount = f.amount !== "" && (!AMOUNT.test(f.amount.trim()) || Number(f.amount) === 0);
  const ready = f.branchId && f.categoryId && f.description.trim() && f.amount && !badAmount && f.incurredOn && !fileProblem(file);

  if (cats.data && active.length === 0) {
    return (
      <div className="space-y-3 text-sm">
        <Notice tone="warn">مفيش بنود مصروفات لسه. {can(c.access, APPROVE) ? "ضيف بنود (زي إيجار، كهربا، صيانة) من قسم «بنود المصروفات» تحت." : "اطلب من المحاسب أو المدير يضيف بنود المصروفات."}</Notice>
        <div className="flex justify-end">
          <Button onClick={onCancel}>قفل</Button>
        </div>
      </div>
    );
  }

  return (
    <form
      className="grid grid-cols-1 gap-3 sm:grid-cols-2"
      onSubmit={async (ev) => {
        ev.preventDefault();
        setError(null);
        setBusy(true);
        try {
          const e = await create.mutateAsync({ ...f, amount: f.amount.trim(), description: f.description.trim() });
          if (file) {
            try {
              await labApi.upload(`/v1/expenses/${e.id}/receipt`, file);
            } catch (err) {
              onDone(e, `اتسجل المصروف ${e.expenseNo} بس الإيصال ماترفعش: ${errorText(err)} ارفعه تاني من الجدول.`);
              return;
            }
          }
          onDone(e);
        } catch (err) {
          setError(errorText(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      {branches.length > 1 && (
        <Field label="الفرع">
          <Select value={f.branchId} onChange={(e) => setF({ ...f, branchId: e.target.value })}>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.nameAr}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <Field label="البند">
        <Select value={f.categoryId} onChange={(e) => setF({ ...f, categoryId: e.target.value })}>
          <option value="">اختار البند</option>
          {active.map((x) => (
            <option key={x.id} value={x.id}>
              {x.nameAr}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="المورد" hint="اختياري">
        <Select value={f.supplierId} onChange={(e) => setF({ ...f, supplierId: e.target.value })}>
          <option value="">من غير مورد</option>
          {(sups.data ?? []).map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
            </option>
          ))}
        </Select>
      </Field>
      <Field label={`المبلغ (${cur})`} error={badAmount ? "رقم أكبر من صفر بحد أقصى خانتين عشريتين" : undefined}>
        <Input ltr inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} invalid={badAmount} />
      </Field>
      <Field label="تاريخ المصروف">
        <Input type="date" ltr max={today} value={f.incurredOn} onChange={(e) => setF({ ...f, incurredOn: e.target.value })} />
      </Field>
      <div className="sm:col-span-2">
        <Field label="الوصف">
          <Textarea maxLength={300} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
        </Field>
      </div>
      <div className="sm:col-span-2">
        <Field label="الإيصال" hint={`صورة أو PDF، أقصى حجم ${MAX_MB} ميجا. ممكن ترفعه بعدين.`} error={fileProblem(file) ?? undefined}>
          <Input type="file" accept={ACCEPT} onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </Field>
      </div>
      {error && (
        <div className="sm:col-span-2">
          <Notice>{error}</Notice>
        </div>
      )}
      <div className="flex justify-end gap-2 sm:col-span-2">
        <Button type="button" onClick={onCancel}>
          إلغاء
        </Button>
        <Button tone="primary" busy={busy} disabled={!ready}>
          سجّل المصروف
        </Button>
      </div>
    </form>
  );
}

function Pay({ e, cur, onDone, onCancel }: { e: Expense; cur: string; onDone: (e: Expense) => void; onCancel: () => void }) {
  const c = useLab();
  const methods: PayMethod[] = [
    ...(can(c.access, "finance.cash", e.branchId) ? (["CASH"] as const) : []),
    ...(can(c.access, APPROVE, e.branchId) ? (["BANK_TRANSFER", "INSTAPAY", "MOBILE_WALLET", "CARD"] as const) : []),
  ];
  const [method, setMethod] = useState<PayMethod>(methods[0]!);
  const [reference, setReference] = useState("");
  const pay = useLabMutation((b: { method: PayMethod; reference: string | null }) => labApi.post<Expense>(`/v1/expenses/${e.id}/pay`, b), onDone);
  const needRef = method !== "CASH";
  return (
    <form
      className="space-y-3 text-sm"
      onSubmit={(ev) => {
        ev.preventDefault();
        pay.mutate({ method, reference: reference.trim() || null });
      }}
    >
      <p>
        {e.description} ، <Money amount={e.amount} currency={cur} />
      </p>
      <Field label="طريقة الصرف">
        <Select value={method} onChange={(ev) => setMethod(ev.target.value as PayMethod)}>
          {methods.map((m) => (
            <option key={m} value={m}>
              {m === "CASH" ? "كاش من خزنة الفرع" : payMethodLabel[m]}
            </option>
          ))}
        </Select>
      </Field>
      {method === "CASH" ? (
        <p className="text-ink-2">المبلغ هيتخصم من الكاش المفروض في درج {e.branch.nameAr}، والخزنة لازم تكون مفتوحة.</p>
      ) : (
        <Field label="رقم العملية أو التحويل">
          <Input ltr value={reference} maxLength={80} onChange={(ev) => setReference(ev.target.value)} />
        </Field>
      )}
      {pay.isError && <Notice>{errorText(pay.error)}</Notice>}
      <div className="flex justify-end gap-2">
        <Button type="button" onClick={onCancel}>
          إلغاء
        </Button>
        <Button tone="primary" busy={pay.isPending} disabled={needRef && !reference.trim()}>
          اصرف <Money amount={e.amount} currency={cur} />
        </Button>
      </div>
    </form>
  );
}

function Reject({ e, onDone, onCancel }: { e: Expense; onDone: (e: Expense) => void; onCancel: () => void }) {
  const [reason, setReason] = useState("");
  const reject = useLabMutation((r: string) => labApi.post<Expense>(`/v1/expenses/${e.id}/reject`, { reason: r }), onDone);
  return (
    <form
      className="space-y-3 text-sm"
      onSubmit={(ev) => {
        ev.preventDefault();
        reject.mutate(reason.trim());
      }}
    >
      <p>{e.description}</p>
      <Field label="سبب الرفض" hint="اللي سجّل المصروف هيشوفه.">
        <Textarea maxLength={300} value={reason} onChange={(ev) => setReason(ev.target.value)} />
      </Field>
      {reject.isError && <Notice>{errorText(reject.error)}</Notice>}
      <div className="flex justify-end gap-2">
        <Button type="button" onClick={onCancel}>
          إلغاء
        </Button>
        <Button tone="danger" busy={reject.isPending} disabled={!reason.trim()}>
          ارفض المصروف
        </Button>
      </div>
    </form>
  );
}

function Categories() {
  const cats = useQuery({ queryKey: ["expense-categories"], queryFn: () => labApi.get<ExpenseCategory[]>("/v1/expense-categories") });
  const [name, setName] = useState("");
  const add = useLabMutation((nameAr: string) => labApi.post<ExpenseCategory>("/v1/expense-categories", { nameAr }), () => setName(""));
  const toggle = useLabMutation((x: ExpenseCategory) => labApi.patch<ExpenseCategory>(`/v1/expense-categories/${x.id}`, { isActive: !x.isActive }));
  return (
    <Panel title="بنود المصروفات">
      <div className="space-y-3 p-4 text-sm">
        <p className="text-ink-2">البنود اللي المصروفات بتتقسم عليها في التقارير. البند الموقوف مبيظهرش في تسجيل مصروف جديد.</p>
        {cats.data && cats.data.length === 0 && <p className="text-ink-3">مفيش بنود لسه. ضيف أول بند تحت.</p>}
        <ul className="flex flex-wrap gap-2">
          {(cats.data ?? []).map((x) => (
            <li key={x.id} className={`flex items-center gap-2 rounded-md border border-line px-2.5 py-1 ${x.isActive ? "" : "text-ink-3"}`}>
              {x.nameAr}
              <button type="button" className="text-xs text-cobalt hover:underline" onClick={() => toggle.mutate(x)}>
                {x.isActive ? "وقّفه" : "رجّعه"}
              </button>
            </li>
          ))}
        </ul>
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            add.mutate(name.trim());
          }}
        >
          <div className="w-64">
            <Field label="بند جديد">
              <Input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
            </Field>
          </div>
          <Button busy={add.isPending} disabled={!name.trim()}>
            ضيف البند
          </Button>
        </form>
        {(add.isError || toggle.isError) && <Notice>{errorText(add.error ?? toggle.error)}</Notice>}
      </div>
    </Panel>
  );
}
