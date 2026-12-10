"use client";

import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Dialog } from "@/components/dialog";
import { Money } from "@/components/lab";
import { Button, Field, Input, Notice, Panel, Select, Textarea } from "@/components/ui";
import { errorText, labApi, useLab, useLabMutation } from "../../../context";
import { can, type Package, packageTypeLabel, Tag, type TestRow } from "../../../model";
import { AMOUNT, fromPiastres, piastres } from "../hooks";

export default function Packages() {
  const c = useLab();
  const list = useQuery({ queryKey: ["catalog", "packages"], queryFn: () => labApi.get<Package[]>("/v1/catalog/packages") });
  const [editing, setEditing] = useState<Package | "new" | null>(null);
  const [pricing, setPricing] = useState<Package | null>(null);
  const canEdit = can(c.access, "catalog.update");
  const canPrice = can(c.access, "catalog.pricing");
  const toggle = useLabMutation((p: Package) => labApi.patch(`/v1/catalog/packages/${p.id}`, { isActive: !p.isActive }));

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold">الباقات</h1>
          <p className="text-sm text-ink-2">مجموعة تحاليل بسعر واحد. بيظهر جنبها مجموع أسعار التحاليل لو اتطلبت لوحدها.</p>
        </div>
        {canEdit && canPrice && (
          <Button tone="primary" onClick={() => setEditing("new")}>
            إضافة باقة
          </Button>
        )}
      </div>
      {toggle.isError && (
        <div className="mb-3">
          <Notice>{errorText(toggle.error)}</Notice>
        </div>
      )}
      {list.isPending ? (
        <p className="text-sm text-ink-3">جاري التحميل…</p>
      ) : list.isError ? (
        <Notice>{errorText(list.error)}</Notice>
      ) : list.data.length === 0 ? (
        <Panel>
          <p className="px-4 py-8 text-center text-sm text-ink-2">لسه مفيش باقات. الباقة محتاجة تحليلين على الأقل من الدليل.</p>
        </Panel>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {list.data.map((p) => (
            <Panel
              key={p.id}
              title={
                <span>
                  {p.nameAr}{" "}
                  <span className="font-mono text-xs font-normal text-ink-3" dir="ltr">
                    {p.code}
                  </span>
                </span>
              }
              actions={
                <>
                  {canPrice && (
                    <Button className="px-2 py-1" onClick={() => setPricing(p)}>
                      السعر
                    </Button>
                  )}
                  {canEdit && (
                    <>
                      <Button className="px-2 py-1" onClick={() => setEditing(p)}>
                        تعديل
                      </Button>
                      <Button className="px-2 py-1" tone={p.isActive ? "danger" : "quiet"} busy={toggle.isPending && toggle.variables?.id === p.id} onClick={() => toggle.mutate(p)}>
                        {p.isActive ? "إيقاف" : "تشغيل"}
                      </Button>
                    </>
                  )}
                </>
              }
            >
              <div className="px-4 py-3 text-sm">
                <p className="mb-2 flex flex-wrap items-baseline gap-2">
                  <span className="text-xl font-bold">
                    <Money amount={p.price} />
                  </span>
                  {p.itemsTotal !== p.price && (
                    <span className="text-ink-3">
                      بدل <s><Money amount={p.itemsTotal} /></s>
                    </span>
                  )}
                  <Tag>{packageTypeLabel[p.type]}</Tag>
                  {!p.isActive && <Tag>موقوفة</Tag>}
                </p>
                <ul className="flex flex-wrap gap-1.5">
                  {p.tests.map((t) => (
                    <li key={t.id} className={`rounded border border-line-2 px-2 py-0.5 text-xs ${t.isActive ? "" : "text-ink-3 line-through"}`}>
                      {t.nameAr}
                    </li>
                  ))}
                </ul>
              </div>
            </Panel>
          ))}
        </div>
      )}
      {editing && <PackageDialog key={editing === "new" ? "new" : editing.id} pkg={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
      {pricing && <PriceDialog pkg={pricing} onClose={() => setPricing(null)} />}
    </div>
  );
}

function PackageDialog({ pkg, onClose }: { pkg: Package | null; onClose: () => void }) {
  const tests = useQuery({ queryKey: ["catalog", "tests", "", "", "active"], queryFn: () => labApi.get<TestRow[]>("/v1/catalog/tests?active=active") });
  const [f, setF] = useState({
    type: pkg?.type ?? "PACKAGE",
    code: pkg?.code ?? "",
    nameAr: pkg?.nameAr ?? "",
    nameEn: pkg?.nameEn ?? "",
    descriptionAr: pkg?.descriptionAr ?? "",
    price: "",
    isOrderableOnline: pkg?.isOrderableOnline ?? true,
  });
  const [picked, setPicked] = useState<string[]>(pkg?.tests.map((t) => t.id) ?? []);
  const [filter, setFilter] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const save = useLabMutation((body: Record<string, unknown>) => (pkg ? labApi.patch(`/v1/catalog/packages/${pkg.id}`, body) : labApi.post("/v1/catalog/packages", body)), onClose);

  const byId = useMemo(() => new Map([...(pkg?.tests ?? []), ...(tests.data ?? [])].map((t) => [t.id, t])), [pkg, tests.data]);
  const total = picked.reduce((s, id) => s + piastres(byId.get(id)?.price ?? "0"), 0n);
  const shown = (tests.data ?? []).filter((t) => !picked.includes(t.id) && (!filter || t.nameAr.includes(filter) || t.nameEn.toLowerCase().includes(filter.toLowerCase()) || t.code.includes(filter.toUpperCase())));

  return (
    <Dialog open onClose={onClose} title={pkg ? `تعديل ${pkg.nameAr}` : "إضافة باقة"} wide>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,23}$/.test(f.code.trim())) return setErr("الكود حروف إنجليزي وأرقام.");
          if (f.nameAr.trim().length < 2 || f.nameEn.trim().length < 2) return setErr("اكتب الاسم بالعربي والإنجليزي.");
          if (!pkg && !AMOUNT.test(f.price)) return setErr("اكتب سعر الباقة بالأرقام.");
          if (picked.length < 2) return setErr("اختار تحليلين على الأقل.");
          setErr(null);
          save.mutate({
            type: f.type,
            code: f.code.trim(),
            nameAr: f.nameAr.trim(),
            nameEn: f.nameEn.trim(),
            descriptionAr: f.descriptionAr.trim() || null,
            isOrderableOnline: f.isOrderableOnline,
            testIds: picked,
            ...(pkg ? {} : { price: f.price }),
          });
        }}
      >
        {(err || save.isError) && <Notice>{err ?? errorText(save.error)}</Notice>}
        <div className="grid gap-3 sm:grid-cols-[9rem_1fr_1fr]">
          <Field label="الكود">
            <Input ltr className="uppercase" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} />
          </Field>
          <Field label="الاسم">
            <Input value={f.nameAr} onChange={(e) => setF({ ...f, nameAr: e.target.value })} />
          </Field>
          <Field label="الاسم بالإنجليزي">
            <Input ltr value={f.nameEn} onChange={(e) => setF({ ...f, nameEn: e.target.value })} />
          </Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="النوع">
            <Select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value as Package["type"] })}>
              {Object.entries(packageTypeLabel).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
          </Field>
          {!pkg && (
            <Field label="سعر الباقة (ج.م)" hint={`مجموع التحاليل لوحدها ${fromPiastres(total)}`}>
              <Input ltr inputMode="decimal" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value.trim() })} />
            </Field>
          )}
        </div>
        <Field label="وصف (اختياري)">
          <Textarea value={f.descriptionAr} onChange={(e) => setF({ ...f, descriptionAr: e.target.value })} />
        </Field>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={f.isOrderableOnline} onChange={(e) => setF({ ...f, isOrderableOnline: e.target.checked })} /> متاحة للحجز أونلاين
        </label>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <div>
            <p className="mb-1 text-sm font-medium">
              التحاليل في الباقة (<bdi>{picked.length}</bdi>)
            </p>
            <ul className="max-h-60 overflow-y-auto rounded-md border border-line">
              {picked.length === 0 && <li className="px-3 py-2 text-sm text-ink-3">اختار من القايمة</li>}
              {picked.map((id) => (
                <li key={id} className="flex items-center justify-between gap-2 border-b border-line-2 px-3 py-1.5 text-sm last:border-0">
                  <span>{byId.get(id)?.nameAr ?? "…"}</span>
                  <button type="button" className="text-xs text-crit hover:underline" onClick={() => setPicked(picked.filter((x) => x !== id))}>
                    شيل
                  </button>
                </li>
              ))}
            </ul>
          </div>
          <div>
            <Input type="search" aria-label="ابحث في التحاليل" placeholder="ابحث في التحاليل" className="mb-1" value={filter} onChange={(e) => setFilter(e.target.value)} />
            <ul className="max-h-52 overflow-y-auto rounded-md border border-line">
              {shown.slice(0, 100).map((t) => (
                <li key={t.id}>
                  <button type="button" className="flex w-full items-center justify-between gap-2 border-b border-line-2 px-3 py-1.5 text-start text-sm hover:bg-bench" onClick={() => setPicked([...picked, t.id])}>
                    <span>{t.nameAr}</span>
                    <Money amount={t.price} />
                  </button>
                </li>
              ))}
              {tests.data && shown.length === 0 && <li className="px-3 py-2 text-sm text-ink-3">مفيش تحاليل تانية.</li>}
            </ul>
          </div>
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" onClick={onClose}>
            إلغاء
          </Button>
          <Button tone="primary" type="submit" busy={save.isPending}>
            {pkg ? "حفظ التعديلات" : "إضافة الباقة"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function PriceDialog({ pkg, onClose }: { pkg: Package; onClose: () => void }) {
  const [price, setPrice] = useState("");
  const [reason, setReason] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const save = useLabMutation(() => labApi.post(`/v1/catalog/packages/${pkg.id}/price`, { price, reason }), onClose);
  return (
    <Dialog open onClose={onClose} title={`سعر ${pkg.nameAr}`}>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!AMOUNT.test(price)) return setErr("اكتب السعر بالأرقام.");
          if (reason.trim().length < 3) return setErr("اكتب سبب التغيير.");
          setErr(null);
          save.mutate(undefined);
        }}
      >
        <p className="text-sm text-ink-2">
          السعر الحالي <Money amount={pkg.price} />، ومجموع التحاليل لوحدها <Money amount={pkg.itemsTotal} />.
        </p>
        {(err || save.isError) && <Notice>{err ?? errorText(save.error)}</Notice>}
        <Field label="السعر الجديد (ج.م)">
          <Input ltr inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value.trim())} autoFocus />
        </Field>
        <Field label="سبب التغيير">
          <Input value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" onClick={onClose}>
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
