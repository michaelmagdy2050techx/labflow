"use client";

import type { UseQueryResult } from "@tanstack/react-query";
import { useState } from "react";
import { Dialog } from "@/components/dialog";
import { Button, Field, Input, Notice, Panel, Select } from "@/components/ui";
import { errorText, labApi, useLab, useLabMutation } from "../../../context";
import { can, capColorLabel, type CapColor, type Category, type Container, type Lookup, Tag } from "../../../model";
import { ContainerName, useCategories, useContainers, useSpecimens } from "../hooks";
import { RejectionReasonsPanel } from "./reasons";

type Kind = "categories" | "specimen-types" | "container-types";
type Item = Lookup & Partial<Category> & Partial<Container>;
const titles: Record<Kind, { title: string; one: string; hint: string }> = {
  categories: { title: "الأقسام", one: "قسم", hint: "زي الكيمياء والهرمونات وأمراض الدم. بتنظم الدليل والتقارير." },
  "specimen-types": { title: "أنواع العينات", one: "نوع عينة", hint: "زي دم كامل أو سيرم أو بول." },
  "container-types": { title: "الأنابيب", one: "أنبوبة", hint: "لون الغطا بيساعد اللي بيسحب العينة يختار الأنبوبة الصح." },
};

export default function Setup() {
  const categories = useCategories();
  const specimens = useSpecimens();
  const containers = useContainers();
  return (
    <div>
      <div className="mb-4">
        <h1 className="text-xl font-bold">الأقسام والعينات والأنابيب</h1>
        <p className="text-sm text-ink-2">القوايم دي بتستخدم في كل تحليل. مفيش حاجة بتتمسح: اللي مش محتاجه وقفه.</p>
      </div>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <LookupPanel kind="categories" q={categories} />
        <LookupPanel kind="specimen-types" q={specimens} />
        <LookupPanel kind="container-types" q={containers} />
        <RejectionReasonsPanel />
      </div>
    </div>
  );
}

function LookupPanel({ kind, q }: { kind: Kind; q: UseQueryResult<Item[]> }) {
  const c = useLab();
  const [editing, setEditing] = useState<Item | "new" | null>(null);
  const canEdit = can(c.access, "catalog.update");
  const t = titles[kind];
  const byId = new Map((q.data ?? []).map((x) => [x.id, x]));
  return (
    <Panel
      title={t.title}
      actions={
        canEdit ? (
          <Button className="px-2.5 py-1" onClick={() => setEditing("new")}>
            إضافة
          </Button>
        ) : null
      }
    >
      <p className="border-b border-line-2 px-4 py-2 text-xs text-ink-3">{t.hint}</p>
      {q.isPending ? (
        <p className="px-4 py-4 text-sm text-ink-3">جاري التحميل…</p>
      ) : q.isError ? (
        <p className="px-4 py-4 text-sm text-crit">{errorText(q.error)}</p>
      ) : q.data.length === 0 ? (
        <p className="px-4 py-4 text-sm text-ink-3">لسه فاضية.</p>
      ) : (
        <ul>
          {q.data.map((x) => (
            <li key={x.id} className="flex items-center gap-2 border-b border-line-2 px-4 py-2 text-sm last:border-0">
              <div className="min-w-0 flex-1">
                <p className={x.isActive ? "font-medium" : "text-ink-3"}>
                  {kind === "container-types" ? <ContainerName c={x as Container} /> : x.nameAr}
                  {x.parentId && <span className="text-xs text-ink-3"> ، تبع {byId.get(x.parentId)?.nameAr}</span>}
                </p>
                <p className="text-xs text-ink-3">
                  <bdi dir="ltr" className="font-mono">
                    {x.code}
                  </bdi>{" "}
                  ، {x.tests} تحليل {!x.isActive && <Tag>موقوف</Tag>}
                </p>
              </div>
              {canEdit && (
                <Button className="px-2 py-1" onClick={() => setEditing(x)}>
                  تعديل
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {editing && <LookupDialog key={editing === "new" ? "new" : editing.id} kind={kind} item={editing === "new" ? null : editing} all={q.data ?? []} onClose={() => setEditing(null)} />}
    </Panel>
  );
}

function LookupDialog({ kind, item, all, onClose }: { kind: Kind; item: Item | null; all: Item[]; onClose: () => void }) {
  const [f, setF] = useState({
    code: item?.code ?? "",
    nameAr: item?.nameAr ?? "",
    nameEn: item?.nameEn ?? "",
    isActive: item?.isActive ?? true,
    parentId: item?.parentId ?? "",
    capColor: (item?.capColor ?? "") as CapColor | "",
    volumeMl: item?.volumeMl ?? "",
  });
  const [err, setErr] = useState<string | null>(null);
  const save = useLabMutation((body: Record<string, unknown>) => (item ? labApi.patch(`/v1/catalog/${kind}/${item.id}`, body) : labApi.post(`/v1/catalog/${kind}`, body)), onClose);
  const one = titles[kind].one;
  return (
    <Dialog open onClose={onClose} title={item ? `تعديل ${item.nameAr}` : `إضافة ${one}`}>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,23}$/.test(f.code.trim())) return setErr("الكود حروف إنجليزي وأرقام.");
          if (f.nameAr.trim().length < 2 || f.nameEn.trim().length < 2) return setErr("اكتب الاسم بالعربي والإنجليزي.");
          if (f.volumeMl && !/^\d{1,4}(\.\d{1,2})?$/.test(f.volumeMl)) return setErr("الحجم رقم بالملّي.");
          setErr(null);
          save.mutate({
            code: f.code.trim(),
            nameAr: f.nameAr.trim(),
            nameEn: f.nameEn.trim(),
            isActive: f.isActive,
            ...(kind === "categories" ? { parentId: f.parentId || null } : {}),
            ...(kind === "container-types" ? { capColor: f.capColor || null, volumeMl: f.volumeMl || null } : {}),
          });
        }}
      >
        {(err || save.isError) && <Notice>{err ?? errorText(save.error)}</Notice>}
        <div className="grid gap-3 sm:grid-cols-[8rem_1fr]">
          <Field label="الكود">
            <Input ltr className="uppercase" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} autoFocus />
          </Field>
          <Field label="الاسم">
            <Input value={f.nameAr} onChange={(e) => setF({ ...f, nameAr: e.target.value })} />
          </Field>
        </div>
        <Field label="الاسم بالإنجليزي">
          <Input ltr value={f.nameEn} onChange={(e) => setF({ ...f, nameEn: e.target.value })} />
        </Field>
        {kind === "categories" && (
          <Field label="تبع قسم (اختياري)">
            <Select value={f.parentId} onChange={(e) => setF({ ...f, parentId: e.target.value })}>
              <option value="">قسم رئيسي</option>
              {all
                .filter((x) => x.id !== item?.id)
                .map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.nameAr}
                  </option>
                ))}
            </Select>
          </Field>
        )}
        {kind === "container-types" && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="لون الغطا">
              <Select value={f.capColor} onChange={(e) => setF({ ...f, capColor: e.target.value as CapColor | "" })}>
                <option value="">من غير لون</option>
                {Object.entries(capColorLabel).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="الحجم بالملّي (اختياري)">
              <Input ltr inputMode="decimal" value={f.volumeMl} onChange={(e) => setF({ ...f, volumeMl: e.target.value.trim() })} />
            </Field>
          </div>
        )}
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={f.isActive} onChange={(e) => setF({ ...f, isActive: e.target.checked })} /> شغال
        </label>
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" onClick={onClose}>
            إلغاء
          </Button>
          <Button tone="primary" type="submit" busy={save.isPending}>
            {item ? "حفظ التعديلات" : `إضافة ${one}`}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
