"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { Dialog } from "@/components/dialog";
import { TubeCap } from "@/components/lab";
import { Button, Field, Notice, Panel, Select, Textarea } from "@/components/ui";
import { errorText, labApi, useLab, useLabMutation } from "../../context";
import { can, capColorLabel, fmtDate, type LabelSettings, type OrderSpecimens, type RejectionReason, type Specimen, specimenEventLabel, specimenStatusLabel, specimenTone, Tag } from "../../model";

export const useRejectionReasons = (enabled = true) =>
  useQuery({ queryKey: ["rejection-reasons"], queryFn: () => labApi.get<RejectionReason[]>("/v1/catalog/rejection-reasons"), enabled });

/** Tubes of one order: prepare them, print labels, collect, and reject with a reason. */
export function OrderSpecimensPanel({ orderId, branchId, cancelled }: { orderId: string; branchId: string; cancelled: boolean }) {
  const c = useLab();
  const q = useQuery({ queryKey: ["specimens", "order", orderId], queryFn: () => labApi.get<OrderSpecimens>(`/v1/orders/${orderId}/specimens`) });
  const [rejecting, setRejecting] = useState<Specimen | null>(null);
  const [openEvents, setOpenEvents] = useState<string | null>(null);
  const [printer, setPrinter] = useState(false);
  const generate = useLabMutation(() => labApi.post<OrderSpecimens>(`/v1/orders/${orderId}/specimens/generate`));
  const collect = useLabMutation((id: string) => labApi.post<OrderSpecimens>(`/v1/specimens/${id}/collect`));
  const recollect = useLabMutation((id: string) => labApi.post<OrderSpecimens>(`/v1/specimens/${id}/recollect`));
  const canLabel = can(c.access, "specimens.labels", branchId);
  const canCollect = can(c.access, "specimens.collect", branchId);
  const canReject = can(c.access, "specimens.reject");
  const err = generate.error ?? collect.error ?? recollect.error;

  if (q.isPending) return <Panel title="العينات"><p className="px-4 py-4 text-sm text-ink-3">جاري التحميل…</p></Panel>;
  if (q.isError) return <Panel title="العينات"><p className="px-4 py-4 text-sm text-crit">{errorText(q.error)}</p></Panel>;
  const { specimens, ungrouped } = q.data;
  const pending = specimens.filter((s) => s.status === "PENDING_COLLECTION");

  return (
    <Panel
      title="العينات"
      actions={
        <div className="flex flex-wrap gap-2">
          {can(c.access, "settings.manage") && <Button onClick={() => setPrinter(true)}>مقاس الملصق</Button>}
          {specimens.length > 0 && (
            <a href={`/labels/${orderId}`} target="_blank" rel="noopener" className="inline-flex items-center rounded-md border border-line bg-paper px-2.5 py-1 text-sm font-medium hover:bg-bench">
              اطبع الملصقات
            </a>
          )}
        </div>
      }
    >
      <LabelPrinterDialog open={printer} onClose={() => setPrinter(false)} />
      <div className="space-y-3 p-4">
        {ungrouped.length > 0 && !cancelled && (
          <div className="rounded-md border border-dashed border-line px-3 py-3 text-sm">
            <p className="text-ink-2">
              {specimens.length ? "فيه تحاليل لسه ملهاش أنبوبة: " : "لسه الأنابيب متجهزتش للتحاليل دي: "}
              {ungrouped.map((u) => u.nameAr).join("، ")}
            </p>
            {canLabel && (
              <Button tone="primary" className="mt-2" busy={generate.isPending} onClick={() => generate.mutate(undefined)}>
                جهّز الأنابيب والباركود
              </Button>
            )}
          </div>
        )}
        {err && <Notice>{errorText(err)}</Notice>}
        {specimens.length === 0 && ungrouped.length === 0 && <p className="text-sm text-ink-3">الطلب ده مفيهوش تحاليل محتاجة عينة.</p>}
        {specimens.length > 0 && (
          <ul className="divide-y divide-line-2 rounded-md border border-line">
            {specimens.map((s) => (
              <li key={s.id} className="px-3 py-2.5 text-sm">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  {s.containerType?.capColor && <TubeCap cap={s.containerType.capColor} size={16} title={capColorLabel[s.containerType.capColor]} />}
                  <span className="font-medium">
                    {s.specimenType.nameAr}
                    {s.containerType && <span className="text-ink-3"> ، {s.containerType.nameAr}</span>}
                  </span>
                  <bdi dir="ltr" className="font-mono text-xs" data-testid="barcode">
                    {s.barcode}
                  </bdi>
                  <Tag tone={specimenTone[s.status]}>{specimenStatusLabel[s.status]}</Tag>
                  <span className="ms-auto flex flex-wrap gap-2">
                    {s.status === "PENDING_COLLECTION" && canCollect && !cancelled && (
                      <Button tone="primary" className="px-2.5 py-1" busy={collect.isPending && collect.variables === s.id} onClick={() => collect.mutate(s.id)}>
                        اتسحبت
                      </Button>
                    )}
                    {(s.status === "COLLECTED" || s.status === "RECEIVED") && canReject && !cancelled && (
                      <Button tone="danger" className="px-2.5 py-1" onClick={() => setRejecting(s)}>
                        رفض
                      </Button>
                    )}
                    {s.status === "REJECTED" && canReject && !cancelled && !specimens.some((x) => x.recollectionOfId === s.id) && (
                      <Button className="px-2.5 py-1" busy={recollect.isPending} onClick={() => recollect.mutate(s.id)}>
                        اطلب إعادة سحب
                      </Button>
                    )}
                    <Button className="px-2.5 py-1" aria-expanded={openEvents === s.id} onClick={() => setOpenEvents(openEvents === s.id ? null : s.id)}>
                      السجل
                    </Button>
                  </span>
                </div>
                <p className="mt-1 text-xs text-ink-3">{s.tests.map((t) => t.nameAr).join("، ") || "اتنقلت تحاليلها لعينة إعادة السحب"}</p>
                {s.status === "REJECTED" && (
                  <p className="mt-1 text-xs text-crit">
                    اترفضت: {s.rejectionReason?.nameAr}
                    {s.rejectionNote && ` ، ${s.rejectionNote}`}
                  </p>
                )}
                {openEvents === s.id && (
                  <ol className="mt-2 space-y-1 border-s-2 border-line ps-3 text-xs text-ink-2">
                    {s.events.map((e) => (
                      <li key={e.id}>
                        {specimenEventLabel[e.type] ?? e.type} ، {fmtDate(e.at, true)}
                        {e.actor && ` ، ${e.actor}`}
                        {e.note && ` ، ${e.note}`}
                      </li>
                    ))}
                  </ol>
                )}
              </li>
            ))}
          </ul>
        )}
        {pending.length > 0 && canCollect && !cancelled && (
          <p className="text-xs text-ink-3">الزق ملصق كل أنبوبة عليها قبل السحب، وبعد السحب دوس &quot;اتسحبت&quot;.</p>
        )}
      </div>
      <RejectDialog specimen={rejecting} onClose={() => setRejecting(null)} />
    </Panel>
  );
}

export function RejectDialog({ specimen, onClose }: { specimen: Specimen | null; onClose: () => void }) {
  const c = useLab();
  const reasons = useRejectionReasons(!!specimen);
  const [reasonId, setReasonId] = useState("");
  const [note, setNote] = useState("");
  const close = () => {
    setReasonId("");
    setNote("");
    onClose();
  };
  const reject = useLabMutation((b: { reasonId: string; note: string | null }) => labApi.post(`/v1/specimens/${specimen!.id}/reject`, b), close);
  const active = (reasons.data ?? []).filter((r) => r.isActive);
  const chosen = active.find((r) => r.id === reasonId);
  return (
    <Dialog open={!!specimen} onClose={close} title="رفض العينة">
      {specimen && (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            reject.mutate({ reasonId, note: note.trim() || null });
          }}
        >
          <p className="text-sm text-ink-2">
            {specimen.specimenType.nameAr} <bdi dir="ltr" className="font-mono">{specimen.barcode}</bdi>: {specimen.tests.map((t) => t.nameAr).join("، ")}
          </p>
          {reasons.isSuccess && active.length === 0 ? (
            <Notice tone="warn">
              لسه مفيش أسباب رفض متسجلة.{" "}
              {can(c.access, "catalog.update") ? (
                <Link href="/catalog/setup" className="font-medium underline">
                  ضيفها من إعدادات الدليل
                </Link>
              ) : (
                "اطلب من مدير المعمل يضيفها."
              )}
            </Notice>
          ) : (
            <Field label="السبب">
              <Select value={reasonId} onChange={(e) => setReasonId(e.target.value)} required>
                <option value="">اختار السبب</option>
                {active.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.nameAr}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          {chosen && <p className="text-xs text-ink-3">{chosen.requiresRecollection ? "هتتعمل عينة جديدة بباركود جديد تاخد تحاليلها، ومستنية السحب." : "السبب ده مش بيطلب إعادة سحب لوحده. تقدر تطلبها بعدين."}</p>}
          <Field label="ملاحظة (اختياري)">
            <Textarea value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
          </Field>
          {reject.isError && <Notice>{errorText(reject.error)}</Notice>}
          <div className="flex justify-end gap-2">
            <Button type="button" onClick={close}>
              رجوع
            </Button>
            <Button tone="danger" busy={reject.isPending} disabled={!reasonId}>
              ارفض العينة
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

// width × height kept left to right inside the Arabic sentence
const sizeText: Record<LabelSettings["size"], string> = { "50x25": "\u206650 × 25\u2069 مم", "38x25": "\u206638 × 25\u2069 مم", "57x32": "\u206657 × 32\u2069 مم" };

/** The label roll and printer resolution every label of the lab is made for (PDF, ZPL and the browser print). */
function LabelPrinterDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const q = useQuery({ queryKey: ["label-settings"], queryFn: () => labApi.get<LabelSettings>("/v1/lab/label-settings"), enabled: open });
  const [draft, setDraft] = useState<Pick<LabelSettings, "size" | "dpi"> | null>(null);
  const save = useLabMutation((v: Pick<LabelSettings, "size" | "dpi">) => labApi.put<LabelSettings>("/v1/lab/label-settings", v), () => {
    setDraft(null);
    onClose();
  });
  const v = draft ?? (q.data ? { size: q.data.size, dpi: q.data.dpi } : null);
  return (
    <Dialog open={open} onClose={() => { setDraft(null); onClose(); }} title="مقاس الملصق والطابعة">
      {!v ? (
        <p className="text-sm text-ink-3">{q.isError ? errorText(q.error) : "جاري التحميل…"}</p>
      ) : (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(v);
          }}
        >
          <Field label="مقاس رول الملصقات">
            <Select value={v.size} onChange={(e) => setDraft({ ...v, size: e.target.value as LabelSettings["size"] })}>
              {(Object.keys(sizeText) as LabelSettings["size"][]).map((k) => (
                <option key={k} value={k}>{sizeText[k]}</option>
              ))}
            </Select>
          </Field>
          <Field label="دقة الطابعة الحرارية" hint="مكتوبة على الطابعة أو في دليلها: 203 أو 300 نقطة في البوصة (dpi). بتفرق في ملف ZPL بس.">
            <Select value={v.dpi} onChange={(e) => setDraft({ ...v, dpi: Number(e.target.value) as LabelSettings["dpi"] })}>
              <option value={203}>203 dpi</option>
              <option value={300}>300 dpi</option>
            </Select>
          </Field>
          {save.error && <Notice>{errorText(save.error)}</Notice>}
          <div className="flex justify-end gap-2">
            <Button type="button" onClick={() => { setDraft(null); onClose(); }}>إلغاء</Button>
            <Button type="submit" tone="primary" busy={save.isPending}>احفظ</Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
