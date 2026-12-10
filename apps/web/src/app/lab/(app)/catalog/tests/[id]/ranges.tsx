"use client";

import { useState } from "react";
import { Dialog } from "@/components/dialog";
import { Button, Field, Input, Notice, Panel, Select } from "@/components/ui";
import { ApiError } from "@/lib/api";
import { errorText, labApi, useLab, useLabMutation } from "../../../../context";
import { ageBand, can, fmtDate, type Range, type Sex, sexLabel, Tag, type TestDetail } from "../../../../model";

const UNIT_DAYS = { d: 1, m: 30, y: 365 } as const;
type AgeUnit = keyof typeof UNIT_DAYS;
const VALUE = /^-?\d{1,12}(\.\d{1,6})?$/;

function splitDays(days: number | null): { n: string; u: AgeUnit } {
  if (days === null) return { n: "", u: "y" };
  if (days % 365 === 0) return { n: String(days / 365), u: "y" };
  if (days % 30 === 0) return { n: String(days / 30), u: "m" };
  return { n: String(days), u: "d" };
}

function bounds(r: Range): string {
  if (r.displayText) return r.displayText;
  if (r.textNormal) return r.textNormal;
  if (r.low !== null && r.high !== null) return `${r.low} – ${r.high}`;
  if (r.low !== null) return `≥ ${r.low}`;
  return `≤ ${r.high}`;
}

/**
 * Reference ranges are written by the lab, as drafts, and count only once a second person approves them.
 * Nothing is preloaded: an empty list means results of this test will show without a normal range.
 */
export function RangesPanel({ test }: { test: TestDetail }) {
  const c = useLab();
  const [editing, setEditing] = useState<Range | "new" | null>(null);
  const [msg, setMsg] = useState<{ tone: "crit" | "ok"; text: string } | null>(null);
  const canDraft = can(c.access, "catalog.ranges.edit");
  const canApprove = can(c.access, "catalog.ranges.approve");
  const textual = test.resultType === "TEXT" || test.resultType === "OPTION";

  const act = useLabMutation(
    async ({ r, action }: { r: Range; action: "approve" | "retire" | "delete" }): Promise<{ retired?: string[] } | undefined> => {
      if (action === "delete") return void (await labApi.delete(`/v1/catalog/ranges/${r.id}`));
      return labApi.post<{ retired?: string[] }>(`/v1/catalog/ranges/${r.id}/${action}`);
    },
    (res) => {
      const retired = res?.retired?.length;
      setMsg(retired ? { tone: "ok", text: `اتعتمدت، و${retired === 1 ? "قيمة قديمة اتوقفت" : `${retired} قيم قديمة اتوقفت`} لأنها بتغطي نفس الفئة.` } : null);
    },
  );
  const run = (r: Range, action: "approve" | "retire" | "delete") => {
    setMsg(null);
    act.mutate({ r, action });
  };

  const drafts = test.ranges.filter((r) => r.status === "DRAFT");
  const approved = test.ranges.filter((r) => r.status === "APPROVED");
  const actError =
    act.error instanceof ApiError && act.error.code === "MFA_REQUIRED"
      ? "اعتماد القيم المرجعية محتاج تأكيد بكود التطبيق. اخرج وادخل تاني بالكود، وبعدين اعتمد."
      : act.isError
        ? errorText(act.error)
        : null;

  return (
    <Panel
      title="القيم المرجعية"
      actions={
        canDraft ? (
          <Button className="px-2.5 py-1" onClick={() => setEditing("new")}>
            مسودة جديدة
          </Button>
        ) : null
      }
    >
      <div className="space-y-3 px-4 py-3 text-sm">
        <p className="text-xs text-ink-3">
          القيمة بتتكتب كمسودة، ومتتستخدمش في النتايج غير لما شخص تاني عنده صلاحية الاعتماد يعتمدها. اعتماد قيمة جديدة بيوقف القديمة اللي بتغطي نفس النوع والسن.
        </p>
        {actError && <Notice>{actError}</Notice>}
        {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}

        {test.ranges.length === 0 ? (
          <Notice tone="warn">مفيش قيم مرجعية للتحليل ده. النتايج هتطلع من غير مدى طبيعي لحد ما تتكتب قيمة وتتعتمد.</Notice>
        ) : (
          <div className="relative overflow-x-auto">
            <table className="w-full min-w-[44rem]">
              <thead className="text-xs text-ink-3">
                <tr className="border-b border-line">
                  <th className="py-2 text-start font-medium">الحالة</th>
                  <th className="py-2 text-start font-medium">النوع</th>
                  <th className="py-2 text-start font-medium">السن</th>
                  <th className="py-2 text-start font-medium">الطبيعي</th>
                  {!textual && <th className="py-2 text-start font-medium">الحرج</th>}
                  <th className="py-2 text-start font-medium">مين</th>
                  <th className="py-2">
                    <span className="sr-only">إجراءات</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {[...approved, ...drafts].map((r) => {
                  const mine = r.createdBy.id === c.user.id;
                  return (
                    <tr key={r.id} className="border-b border-line-2 align-top last:border-0">
                      <td className="py-2">{r.status === "APPROVED" ? <Tag tone="ok">معتمدة</Tag> : <Tag tone="warn">مسودة</Tag>}</td>
                      <td className="py-2">{r.sex ? sexLabel[r.sex] : "الاتنين"}</td>
                      <td className="py-2">{ageBand(r.ageMinDays, r.ageMaxDays)}</td>
                      <td className="py-2">
                        <bdi dir="ltr">
                          {bounds(r)} {!textual && r.unit}
                        </bdi>
                      </td>
                      {!textual && (
                        <td className="py-2 text-ink-2">
                          <bdi dir="ltr">
                            {r.criticalLow !== null && `< ${r.criticalLow}`}
                            {r.criticalLow !== null && r.criticalHigh !== null && " ، "}
                            {r.criticalHigh !== null && `> ${r.criticalHigh}`}
                            {r.criticalLow === null && r.criticalHigh === null && "—"}
                          </bdi>
                        </td>
                      )}
                      <td className="py-2 text-xs text-ink-3">
                        <p>كتبها {r.createdBy.fullNameAr}</p>
                        {r.reviewedBy && (
                          <p>
                            اعتمدها {r.reviewedBy.fullNameAr} {r.reviewedAt && fmtDate(r.reviewedAt)}
                          </p>
                        )}
                      </td>
                      <td className="py-2">
                        <div className="flex justify-end gap-1.5">
                          {r.status === "DRAFT" && canApprove && (
                            <Button
                              className="px-2 py-1"
                              tone="primary"
                              disabled={mine}
                              title={mine ? "اللي كتب القيمة ميقدرش يعتمدها" : undefined}
                              busy={act.isPending && act.variables?.r.id === r.id && act.variables.action === "approve"}
                              onClick={() => run(r, "approve")}
                            >
                              اعتماد
                            </Button>
                          )}
                          {r.status === "DRAFT" && canDraft && (
                            <>
                              <Button className="px-2 py-1" onClick={() => setEditing(r)}>
                                تعديل
                              </Button>
                              <Button
                                className="px-2 py-1"
                                tone="danger"
                                onClick={() => confirm("حذف المسودة دي؟") && run(r, "delete")}
                              >
                                حذف
                              </Button>
                            </>
                          )}
                          {r.status === "APPROVED" && canApprove && (
                            <Button
                              className="px-2 py-1"
                              tone="danger"
                              onClick={() => confirm("إيقاف القيمة دي؟ النتايج الجديدة مش هتستخدمها، والنتايج القديمة بتفضل زي ما هي.") && run(r, "retire")}
                            >
                              إيقاف
                            </Button>
                          )}
                        </div>
                        {r.status === "DRAFT" && canApprove && mine && <p className="mt-1 text-end text-xs text-ink-3">محتاجة حد تاني يعتمدها</p>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <RangeDialog test={test} range={editing} onClose={() => setEditing(null)} />
    </Panel>
  );
}

function RangeDialog({ test, range, onClose }: { test: TestDetail; range: Range | "new" | null; onClose: () => void }) {
  return range ? <RangeForm key={range === "new" ? "new" : range.id} test={test} range={range === "new" ? null : range} onClose={onClose} /> : null;
}

function RangeForm({ test, range, onClose }: { test: TestDetail; range: Range | null; onClose: () => void }) {
  const textual = test.resultType === "TEXT" || test.resultType === "OPTION";
  const min = splitDays(range?.ageMinDays ?? null);
  const max = splitDays(range?.ageMaxDays ?? null);
  const [f, setF] = useState({
    unit: range?.unit ?? test.defaultUnit ?? "",
    sex: (range?.sex ?? "") as Sex | "",
    minN: min.n,
    minU: min.u,
    maxN: max.n,
    maxU: max.u,
    low: range?.low ?? "",
    high: range?.high ?? "",
    criticalLow: range?.criticalLow ?? "",
    criticalHigh: range?.criticalHigh ?? "",
    textNormal: range?.textNormal ?? "",
    displayText: range?.displayText ?? "",
  });
  const [err, setErr] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const save = useLabMutation(
    (body: Record<string, unknown>) => (range ? labApi.patch(`/v1/catalog/ranges/${range.id}`, body) : labApi.post(`/v1/catalog/tests/${test.id}/ranges`, body)),
    onClose,
  );

  const submit = () => {
    const days = (n: string, u: AgeUnit) => (n.trim() === "" ? null : Number(n) * UNIT_DAYS[u]);
    if ([f.minN, f.maxN].some((n) => n.trim() !== "" && !/^\d{1,3}$/.test(n.trim()))) return setErr("السن رقم صحيح.");
    const nums = textual ? [] : [f.low, f.high, f.criticalLow, f.criticalHigh].map((v) => v.trim());
    if (nums.some((v) => v !== "" && !VALUE.test(v))) return setErr("القيم أرقام، بحد أقصى 6 خانات بعد العلامة.");
    const v = (s: string) => (s.trim() === "" ? null : s.trim());
    setErr(null);
    save.mutate({
      unit: textual ? f.unit.trim() || "-" : f.unit.trim(),
      sex: f.sex || null,
      ageMinDays: days(f.minN, f.minU),
      ageMaxDays: days(f.maxN, f.maxU),
      low: textual ? null : v(f.low),
      high: textual ? null : v(f.high),
      criticalLow: textual ? null : v(f.criticalLow),
      criticalHigh: textual ? null : v(f.criticalHigh),
      textNormal: textual ? v(f.textNormal) : null,
      displayText: v(f.displayText),
    });
  };

  const ageInput = (label: string, n: "minN" | "maxN", u: "minU" | "maxU", hint: string) => (
    <div className="flex items-start gap-2">
      <div className="w-24 shrink-0">
        <Field label={label} hint={hint}>
          <Input ltr inputMode="numeric" value={f[n]} onChange={set(n)} />
        </Field>
      </div>
      <Select aria-label={`وحدة ${label}`} className="mt-6 flex-1" value={f[u]} onChange={set(u)}>
        <option value="d">يوم</option>
        <option value="m">شهر</option>
        <option value="y">سنة</option>
      </Select>
    </div>
  );

  return (
    <Dialog open onClose={onClose} title={range ? "تعديل مسودة قيمة مرجعية" : `قيمة مرجعية جديدة لـ ${test.nameAr}`} wide>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <p className="text-sm text-ink-2">اكتب القيم من مرجع الجهاز أو الكيت اللي المعمل بيستخدمه. القيمة هتفضل مسودة لحد ما حد تاني يعتمدها.</p>
        {(err || save.isError) && <Notice>{err ?? errorText(save.error)}</Notice>}
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="النوع">
            <Select value={f.sex} onChange={set("sex")}>
              <option value="">الاتنين</option>
              <option value="MALE">{sexLabel.MALE}</option>
              <option value="FEMALE">{sexLabel.FEMALE}</option>
            </Select>
          </Field>
          {ageInput("من سن", "minN", "minU", "فاضي = من الولادة")}
          {ageInput("لأقل من سن", "maxN", "maxU", "فاضي = من غير حد")}
        </div>
        {textual ? (
          <Field label="النتيجة الطبيعية" hint="زي Negative">
            <Input ltr value={f.textNormal} onChange={set("textNormal")} />
          </Field>
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="الوحدة">
                <Input ltr value={f.unit} onChange={set("unit")} />
              </Field>
              <Field label="الحد الأدنى">
                <Input ltr inputMode="decimal" value={f.low} onChange={set("low")} />
              </Field>
              <Field label="الحد الأعلى">
                <Input ltr inputMode="decimal" value={f.high} onChange={set("high")} />
              </Field>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="حرج لو أقل من (اختياري)">
                <Input ltr inputMode="decimal" value={f.criticalLow} onChange={set("criticalLow")} />
              </Field>
              <Field label="حرج لو أعلى من (اختياري)">
                <Input ltr inputMode="decimal" value={f.criticalHigh} onChange={set("criticalHigh")} />
              </Field>
            </div>
          </>
        )}
        <Field label="طريقة العرض في التقرير (اختياري)" hint="لو عايز تكتبها بشكل معين، زي < 200">
          <Input ltr value={f.displayText} onChange={set("displayText")} />
        </Field>
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" onClick={onClose}>
            إلغاء
          </Button>
          <Button tone="primary" type="submit" busy={save.isPending}>
            {range ? "حفظ المسودة" : "حفظ كمسودة"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
