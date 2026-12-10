"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { Dialog } from "@/components/dialog";
import { Money } from "@/components/lab";
import { Button, Field, Input, Notice, Panel } from "@/components/ui";
import { errorText, labApi, useLab, useLabMutation } from "../../../../context";
import { can, canEverywhere, fmtDate, resultTypeLabel, Tag, type TestDetail } from "../../../../model";
import { AMOUNT, ContainerName, useCategories, useContainers, useSpecimens } from "../../hooks";
import { TestDialog } from "../test-form";
import { RangesPanel } from "./ranges";

export default function TestPage() {
  const { id } = useParams<{ id: string }>();
  const c = useLab();
  const test = useQuery({ queryKey: ["catalog", "test", id], queryFn: () => labApi.get<TestDetail>(`/v1/catalog/tests/${id}`) });
  const categories = useCategories();
  const specimens = useSpecimens();
  const containers = useContainers();
  const [editing, setEditing] = useState(false);
  const [pricing, setPricing] = useState(false);
  const toggle = useLabMutation((t: TestDetail) => labApi.patch(`/v1/catalog/tests/${t.id}`, { isActive: !t.isActive }));

  if (test.isPending) return <p className="text-sm text-ink-3">جاري التحميل…</p>;
  if (test.isError)
    return (
      <div className="space-y-3">
        <Notice>{errorText(test.error)}</Notice>
        <Link href="/catalog" className="text-sm text-cobalt-ink hover:underline">
          رجوع للتحاليل
        </Link>
      </div>
    );
  const t = test.data;
  const canEdit = can(c.access, "catalog.update");
  const canPrice = can(c.access, "catalog.pricing");

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link href="/catalog" className="text-xs text-ink-3 hover:underline">
            التحاليل
          </Link>
          <h1 className="text-xl font-bold">
            {t.nameAr}{" "}
            <span className="font-mono text-sm font-normal text-ink-3" dir="ltr">
              {t.code}
            </span>
          </h1>
          <p className="text-sm text-ink-2" dir="ltr">
            {t.nameEn}
          </p>
          <p className="mt-1 flex flex-wrap gap-1">
            {t.isActive ? <Tag tone="ok">شغال</Tag> : <Tag>موقوف</Tag>}
            {t.isOrderableOnline && <Tag tone="info">متاح أونلاين</Tag>}
            {t.isOutsourced && <Tag tone="info">بيتبعت لـ {t.outsourceLabName}</Tag>}
          </p>
        </div>
        {canEdit && (
          <div className="flex gap-2">
            <Button onClick={() => setEditing(true)}>تعديل البيانات</Button>
            <Button
              tone={t.isActive ? "danger" : "quiet"}
              busy={toggle.isPending}
              onClick={() => {
                if (t.isActive && !confirm(`إيقاف ${t.nameAr}؟ مش هيظهر في قايمة الأسعار ولا هينفع يتطلب.`)) return;
                toggle.mutate(t);
              }}
            >
              {t.isActive ? "إيقاف التحليل" : "تشغيل التحليل"}
            </Button>
          </div>
        )}
      </div>
      {toggle.isError && <Notice>{errorText(toggle.error)}</Notice>}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Panel title="البيانات">
          <dl className="grid grid-cols-[9rem_1fr] gap-x-3 gap-y-2 px-4 py-3 text-sm">
            <dt className="text-ink-3">القسم</dt>
            <dd>{categories.data?.find((x) => x.id === t.categoryId)?.nameAr ?? "—"}</dd>
            <dt className="text-ink-3">العينة</dt>
            <dd>{specimens.data?.find((x) => x.id === t.specimenTypeId)?.nameAr ?? "—"}</dd>
            <dt className="text-ink-3">الأنبوبة</dt>
            <dd>
              <ContainerName c={containers.data?.find((x) => x.id === t.containerTypeId)} />
            </dd>
            <dt className="text-ink-3">شكل النتيجة</dt>
            <dd>
              {resultTypeLabel[t.resultType]}
              {t.defaultUnit && (
                <>
                  {" "}
                  <bdi dir="ltr" className="text-ink-3">
                    {t.defaultUnit}
                  </bdi>
                </>
              )}
            </dd>
            {t.resultType === "CALCULATED" && (
              <>
                <dt className="text-ink-3">المعادلة</dt>
                <dd className="font-mono text-xs" dir="ltr">
                  {t.calculationFormula}
                </dd>
              </>
            )}
            <dt className="text-ink-3">النتيجة بتطلع بعد</dt>
            <dd>{t.turnaroundHours} ساعة</dd>
            <dt className="text-ink-3">صيام</dt>
            <dd>{t.fastingHours ? `${t.fastingHours} ساعة` : "مش محتاج"}</dd>
            {t.preparationAr && (
              <>
                <dt className="text-ink-3">التحضير</dt>
                <dd className="whitespace-pre-wrap">{t.preparationAr}</dd>
              </>
            )}
            {t.methodology && (
              <>
                <dt className="text-ink-3">طريقة القياس</dt>
                <dd dir="ltr" className="text-start">
                  {t.methodology}
                </dd>
              </>
            )}
          </dl>
        </Panel>

        <Panel
          title="السعر"
          actions={
            canPrice ? (
              <Button className="px-2.5 py-1" onClick={() => setPricing(true)}>
                تغيير السعر
              </Button>
            ) : null
          }
        >
          <div className="px-4 py-3 text-sm">
            <p className="text-2xl font-bold">
              <Money amount={t.price} />
            </p>
            {canPrice && t.internalCost && (
              <p className="text-ink-3">
                التكلفة الداخلية: <Money amount={t.internalCost} />
              </p>
            )}
            {canPrice && t.priceHistory.length > 0 && (
              <>
                <h3 className="mt-4 mb-1 text-xs font-medium text-ink-3">سجل تغيير الأسعار</h3>
                <ul className="divide-y divide-line-2">
                  {t.priceHistory.map((h) => {
                    const branch = h.branchId ? c.branches.find((b) => b.id === h.branchId) : null;
                    return (
                      <li key={h.id} className="py-1.5">
                        <p>
                          {h.oldPrice ? (
                            <>
                              <Money amount={h.oldPrice} /> ← <Money amount={h.newPrice} />
                            </>
                          ) : (
                            <Money amount={h.newPrice} />
                          )}
                          {branch && <span className="text-ink-3"> ، {branch.nameAr}</span>}
                        </p>
                        <p className="text-xs text-ink-3">
                          {h.reason ?? "بدون سبب"} ، {h.changedBy ?? "—"} ، {fmtDate(h.changedAt, true)}
                        </p>
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
          </div>
        </Panel>
      </div>

      <BranchesPanel test={t} />
      {t.resultType === "OPTION" && <OptionsPanel test={t} canEdit={canEdit} />}
      <RangesPanel test={t} />

      <TestDialog test={t} open={editing} onClose={() => setEditing(false)} />
      <PriceDialog test={t} open={pricing} onClose={() => setPricing(false)} />
    </div>
  );
}

function PriceDialog({ test, open, onClose }: { test: TestDetail; open: boolean; onClose: () => void }) {
  const [price, setPrice] = useState("");
  const [cost, setCost] = useState("");
  const [reason, setReason] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const close = () => {
    setPrice("");
    setCost("");
    setReason("");
    setErr(null);
    onClose();
  };
  const save = useLabMutation(() => labApi.post(`/v1/catalog/tests/${test.id}/price`, { price, ...(cost ? { internalCost: cost } : {}), reason }), close);
  return (
    <Dialog open={open} onClose={close} title={`تغيير سعر ${test.nameAr}`}>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!AMOUNT.test(price)) return setErr("اكتب السعر الجديد بالأرقام، بحد أقصى خانتين بعد العلامة.");
          if (cost && !AMOUNT.test(cost)) return setErr("اكتب التكلفة بالأرقام.");
          if (reason.trim().length < 3) return setErr("اكتب سبب التغيير.");
          setErr(null);
          save.mutate(undefined);
        }}
      >
        <p className="text-sm text-ink-2">
          السعر الحالي <Money amount={test.price} />. التغيير بيتسجل باسمك مع السبب، والطلبات القديمة بتفضل بسعرها.
        </p>
        {(err || save.isError) && <Notice>{err ?? errorText(save.error)}</Notice>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="السعر الجديد (ج.م)">
            <Input ltr inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value.trim())} autoFocus />
          </Field>
          <Field label="التكلفة الداخلية (اختياري)" hint={test.internalCost ? `الحالية ${test.internalCost}` : undefined}>
            <Input ltr inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value.trim())} />
          </Field>
        </div>
        <Field label="سبب التغيير">
          <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="مثلاً: زيادة سعر الكواشف" />
        </Field>
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" onClick={close}>
            إلغاء
          </Button>
          <Button tone="primary" type="submit" busy={save.isPending}>
            حفظ السعر الجديد
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Per branch: is the test offered there, and does that branch charge its own price. */
function BranchesPanel({ test }: { test: TestDetail }) {
  const c = useLab();
  const branches = c.branches.filter((b) => b.isActive);
  const initial = () =>
    Object.fromEntries(
      branches.map((b) => {
        const r = test.branches.find((x) => x.branchId === b.id);
        return [b.id, { isAvailable: r?.isAvailable ?? true, priceOverride: r?.priceOverride ?? "" }];
      }),
    );
  const [rows, setRows] = useState<Record<string, { isAvailable: boolean; priceOverride: string }> | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const save = useLabMutation(
    (body: { branchId: string; isAvailable: boolean; priceOverride: string | null }[]) => labApi.put(`/v1/catalog/tests/${test.id}/branches`, body),
    () => setRows(null),
  );
  const editable = branches.filter((b) => can(c.access, "catalog.update", b.id));
  if (branches.length < 2 && !test.branches.length) return null;

  const view = rows ?? initial();
  return (
    <Panel
      title="الفروع"
      actions={
        editable.length > 0 && !rows ? (
          <Button className="px-2.5 py-1" onClick={() => setRows(initial())}>
            تعديل
          </Button>
        ) : null
      }
    >
      <div className="px-4 py-3 text-sm">
        <p className="mb-2 text-xs text-ink-3">التحليل متاح في كل الفروع بنفس السعر إلا لو حددت غير كده هنا.</p>
        {(err || save.isError) && (
          <div className="mb-2">
            <Notice>{err ?? errorText(save.error)}</Notice>
          </div>
        )}
        <ul className="divide-y divide-line-2">
          {branches.map((b) => {
            const r = view[b.id]!;
            const mine = can(c.access, "catalog.update", b.id);
            return (
              <li key={b.id} className="flex flex-wrap items-center gap-3 py-2">
                <span className="min-w-32 flex-1 font-medium">{b.nameAr}</span>
                {rows && mine ? (
                  <>
                    <label className="flex items-center gap-2">
                      <input type="checkbox" checked={r.isAvailable} onChange={(e) => setRows({ ...rows, [b.id]: { ...r, isAvailable: e.target.checked } })} /> متاح
                    </label>
                    <label className="flex items-center gap-2">
                      <span className="text-ink-3">سعر خاص</span>
                      <Input
                        ltr
                        className="w-28"
                        inputMode="decimal"
                        placeholder={test.price}
                        disabled={!can(c.access, "catalog.pricing", b.id)}
                        value={r.priceOverride}
                        onChange={(e) => setRows({ ...rows, [b.id]: { ...r, priceOverride: e.target.value.trim() } })}
                      />
                    </label>
                  </>
                ) : (
                  <>
                    {r.isAvailable ? <Tag tone="ok">متاح</Tag> : <Tag>مش متاح</Tag>}
                    <span className="w-28 text-end">{r.priceOverride ? <Money amount={r.priceOverride} /> : <span className="text-ink-3">السعر العام</span>}</span>
                  </>
                )}
              </li>
            );
          })}
        </ul>
        {rows && (
          <div className="mt-2 flex justify-end gap-2">
            <Button
              onClick={() => {
                setRows(null);
                setErr(null);
              }}
            >
              إلغاء
            </Button>
            <Button
              tone="primary"
              busy={save.isPending}
              onClick={() => {
                const body = editable.map((b) => ({ branchId: b.id, isAvailable: rows[b.id]!.isAvailable, priceOverride: rows[b.id]!.priceOverride || null }));
                if (body.some((x) => x.priceOverride && !AMOUNT.test(x.priceOverride))) return setErr("سعر الفرع لازم يكون رقم، بحد أقصى خانتين بعد العلامة.");
                setErr(null);
                save.mutate(body);
              }}
            >
              حفظ الفروع
            </Button>
          </div>
        )}
        {!canEverywhere(c.access, "catalog.update") && editable.length > 0 && <p className="mt-2 text-xs text-ink-3">بتعدّل الفروع اللي ليك صلاحية عليها بس.</p>}
      </div>
    </Panel>
  );
}

type Opt = { id?: string; valueAr: string; valueEn: string; isAbnormal: boolean };
function OptionsPanel({ test, canEdit }: { test: TestDetail; canEdit: boolean }) {
  const [rows, setRows] = useState<Opt[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const save = useLabMutation((o: Opt[]) => labApi.put(`/v1/catalog/tests/${test.id}/options`, o), () => setRows(null));
  return (
    <Panel
      title="الاختيارات المتاحة للنتيجة"
      actions={
        canEdit && !rows ? (
          <Button className="px-2.5 py-1" onClick={() => setRows(test.options.map((o) => ({ ...o })))}>
            تعديل
          </Button>
        ) : null
      }
    >
      <div className="px-4 py-3 text-sm">
        {(err || save.isError) && (
          <div className="mb-2">
            <Notice>{err ?? errorText(save.error)}</Notice>
          </div>
        )}
        {!rows ? (
          test.options.length === 0 ? (
            <p className="text-ink-3">مفيش اختيارات. ضيف الاختيارات اللي الفني هيختار منها، زي Positive و Negative.</p>
          ) : (
            <ul className="flex flex-wrap gap-2">
              {test.options.map((o) => (
                <li key={o.id} className={`rounded-md border px-2.5 py-1 ${o.isAbnormal ? "border-crit text-crit" : "border-line"}`}>
                  {o.valueAr} <bdi dir="ltr" className="text-ink-3">({o.valueEn})</bdi>
                  {o.isAbnormal && <span className="sr-only"> (غير طبيعي)</span>}
                </li>
              ))}
            </ul>
          )
        ) : (
          <div className="space-y-2">
            {rows.map((o, i) => (
              <div key={o.id ?? `new-${i}`} className="flex flex-wrap items-center gap-2">
                <Input aria-label="الاختيار بالعربي" className="w-40 flex-1" value={o.valueAr} placeholder="بالعربي" onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, valueAr: e.target.value } : x)))} />
                <Input aria-label="الاختيار بالإنجليزي" ltr className="w-40 flex-1" value={o.valueEn} placeholder="English" onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, valueEn: e.target.value } : x)))} />
                <label className="flex items-center gap-1.5">
                  <input type="checkbox" checked={o.isAbnormal} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, isAbnormal: e.target.checked } : x)))} /> غير طبيعي
                </label>
                <Button className="px-2 py-1" tone="danger" onClick={() => setRows(rows.filter((_, j) => j !== i))}>
                  حذف
                </Button>
              </div>
            ))}
            <div className="flex flex-wrap justify-between gap-2 pt-1">
              <Button onClick={() => setRows([...rows, { valueAr: "", valueEn: "", isAbnormal: false }])}>إضافة اختيار</Button>
              <div className="flex gap-2">
                <Button onClick={() => setRows(null)}>إلغاء</Button>
                <Button
                  tone="primary"
                  busy={save.isPending}
                  onClick={() => {
                    if (rows.some((o) => !o.valueAr.trim() || !o.valueEn.trim())) return setErr("اكتب كل اختيار بالعربي والإنجليزي.");
                    setErr(null);
                    save.mutate(rows);
                  }}
                >
                  حفظ الاختيارات
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>
    </Panel>
  );
}
