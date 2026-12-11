"use client";

import { useState } from "react";
import { Dialog } from "@/components/dialog";
import { Button, Field, Input, Notice, Panel } from "@/components/ui";
import { errorText, labApi, useLab, useLabMutation } from "../../../context";
import { can, type RejectionReason, Tag } from "../../../model";
import { useRejectionReasons } from "../../specimens/order-panel";

/** Reasons the lab uses to reject a specimen. Starts empty; a standard list can be added with one click. */
export function RejectionReasonsPanel() {
  const c = useLab();
  const q = useRejectionReasons();
  const [editing, setEditing] = useState<RejectionReason | "new" | null>(null);
  const canEdit = can(c.access, "catalog.update");
  const standard = useLabMutation(() => labApi.post<RejectionReason[]>("/v1/catalog/rejection-reasons/standard"));
  return (
    <Panel
      title="أسباب رفض العينات"
      actions={
        canEdit ? (
          <Button className="px-2.5 py-1" onClick={() => setEditing("new")}>
            إضافة
          </Button>
        ) : null
      }
    >
      <p className="border-b border-line-2 px-4 py-2 text-xs text-ink-3">بتظهر لما حد يرفض عينة. السبب ممكن يطلب إعادة سحب أوتوماتيك.</p>
      {q.isPending ? (
        <p className="px-4 py-4 text-sm text-ink-3">جاري التحميل…</p>
      ) : q.isError ? (
        <p className="px-4 py-4 text-sm text-crit">{errorText(q.error)}</p>
      ) : q.data.length === 0 ? (
        <div className="space-y-2 px-4 py-4 text-sm text-ink-3">
          <p>لسه فاضية.</p>
          {canEdit && (
            <Button busy={standard.isPending} onClick={() => standard.mutate(undefined)}>
              ضيف الأسباب الشائعة
            </Button>
          )}
          {standard.isError && <Notice>{errorText(standard.error)}</Notice>}
        </div>
      ) : (
        <ul>
          {q.data.map((r) => (
            <li key={r.id} className="flex items-center gap-2 border-b border-line-2 px-4 py-2 text-sm last:border-0">
              <div className="min-w-0 flex-1">
                <p className={r.isActive ? "font-medium" : "text-ink-3"}>{r.nameAr}</p>
                <p className="text-xs text-ink-3">
                  {r.requiresRecollection ? "بيطلب إعادة سحب" : "من غير إعادة سحب"} {!r.isActive && <Tag>موقوف</Tag>}
                </p>
              </div>
              {canEdit && (
                <Button className="px-2 py-1" onClick={() => setEditing(r)}>
                  تعديل
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {editing && <ReasonDialog key={editing === "new" ? "new" : editing.id} item={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </Panel>
  );
}

function ReasonDialog({ item, onClose }: { item: RejectionReason | null; onClose: () => void }) {
  const [code, setCode] = useState(item?.code ?? "");
  const [nameAr, setNameAr] = useState(item?.nameAr ?? "");
  const [nameEn, setNameEn] = useState(item?.nameEn ?? "");
  const [recollect, setRecollect] = useState(item?.requiresRecollection ?? true);
  const [active, setActive] = useState(item?.isActive ?? true);
  const save = useLabMutation(
    (b: Record<string, unknown>) => (item ? labApi.patch(`/v1/catalog/rejection-reasons/${item.id}`, b) : labApi.post("/v1/catalog/rejection-reasons", b)),
    onClose,
  );
  return (
    <Dialog open onClose={onClose} title={item ? "تعديل سبب الرفض" : "سبب رفض جديد"}>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate({ code: code.trim(), nameAr: nameAr.trim(), nameEn: nameEn.trim(), requiresRecollection: recollect, isActive: active });
        }}
      >
        <Field label="الكود">
          <Input ltr value={code} maxLength={24} onChange={(e) => setCode(e.target.value.toUpperCase())} required />
        </Field>
        <Field label="السبب">
          <Input value={nameAr} maxLength={120} onChange={(e) => setNameAr(e.target.value)} required />
        </Field>
        <Field label="السبب بالإنجليزي">
          <Input ltr value={nameEn} maxLength={120} onChange={(e) => setNameEn(e.target.value)} required />
        </Field>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="size-4 accent-cobalt" checked={recollect} onChange={(e) => setRecollect(e.target.checked)} />
          اطلب إعادة سحب أوتوماتيك
        </label>
        {item && (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="size-4 accent-cobalt" checked={active} onChange={(e) => setActive(e.target.checked)} />
            شغال
          </label>
        )}
        {save.isError && <Notice>{errorText(save.error)}</Notice>}
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>
            إلغاء
          </Button>
          <Button tone="primary" busy={save.isPending}>
            حفظ
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
