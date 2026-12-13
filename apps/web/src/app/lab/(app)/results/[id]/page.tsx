"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { Dialog } from "@/components/dialog";
import { Money } from "@/components/lab";
import { Button, Field, Input, Notice, Panel, Select, Textarea } from "@/components/ui";
import { ApiError } from "@/lib/api";
import { errorText, labApi, useLab, useLabMutation } from "../../../context";
import { noticeText, PatientNotices } from "../notices";
import { CallForm, valueLine } from "../../critical/call-form";
import { PreviousLine, TrendList } from "../../../trends";
import {
  ageText,
  can,
  type CriticalItem,
  currencyLabel,
  fmtDate,
  flagLabel,
  type LabResult,
  type ResultFlag,
  type ResultSheet,
  type TrendSeries,
  resultStatusLabel,
  resultTone,
  priorityLabel,
  sexLabel,
  Tag,
} from "../../../model";

const flagTone: Record<ResultFlag, "ok" | "warn" | "crit"> = { NORMAL: "ok", LOW: "warn", HIGH: "warn", CRITICAL_LOW: "crit", CRITICAL_HIGH: "crit", ABNORMAL: "warn" };
const AT_LAB = ["RECEIVED", "IN_PROCESS", "STORED"];
const mfaText = "العملية دي محتاجة تأكيد بكود التطبيق. اخرج وادخل تاني بالكود، وبعدين كمّل.";
const why = (e: unknown) => (e instanceof ApiError && e.code === "MFA_REQUIRED" ? mfaText : errorText(e));

export default function ResultsPage() {
  const { id } = useParams<{ id: string }>();
  const c = useLab();
  const sheet = useQuery({ queryKey: ["results", id], queryFn: () => labApi.get<ResultSheet>(`/v1/orders/${id}/results`) });
  const [deciding, setDeciding] = useState<{ r: LabResult; kind: "review" | "approve" } | null>(null);
  const [amending, setAmending] = useState<LabResult | null>(null);
  const [history, setHistory] = useState<LabResult | null>(null);
  const [trend, setTrend] = useState<LabResult | null>(null);
  const [bulkMsg, setBulkMsg] = useState<string | null>(null);
  const [notify, setNotify] = useState(true);
  const [amendNotice, setAmendNotice] = useState<ResultSheet | null>(null);

  const release = useLabMutation(
    (allowUnpaid: boolean) => labApi.post<ResultSheet>(`/v1/orders/${id}/release`, { allowUnpaid, notifyPatient: notify }),
    () => setAmendNotice(null),
  );
  const bulk = useLabMutation(async (ids: string[]) => {
    let done = 0;
    for (const rid of ids) {
      await labApi.post(`/v1/results/${rid}/approve`, { decision: "APPROVED" });
      done++;
    }
    return done;
  }, (n) => setBulkMsg(`اتعتمدت ${n} نتيجة.`));

  if (sheet.isPending) return <p className="text-sm text-ink-3">جاري التحميل…</p>;
  if (sheet.isError)
    return (
      <div className="mx-auto max-w-3xl space-y-3">
        <Notice>{errorText(sheet.error)}</Notice>
        <Link href="/worklist" className="text-sm text-cobalt-ink hover:underline">
          رجوع لشغل المعمل
        </Link>
      </div>
    );
  const { order: o, results, reports } = sheet.data;
  const workBranch = (r: LabResult) => r.specimen?.receivedAtBranchId ?? o.branchId;
  const approvable = results.filter(
    (r) => (r.status === "ENTERED" || r.status === "TECHNICALLY_REVIEWED") && r.enteredBy?.id !== c.user.id && !(r.isCritical && !r.criticalNotifiedAt) && can(c.access, "results.approve", workBranch(r)),
  );
  const toRelease = results.filter((r) => r.status === "APPROVED" && can(c.access, "results.approve", workBranch(r)));
  const releaseErr = release.error instanceof ApiError && release.error.code === "BALANCE_DUE" ? null : release.error;
  const groups = new Map<string, LabResult[]>();
  for (const r of results) {
    const k = r.test.category?.nameAr ?? "تحاليل أخرى";
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link href="/worklist" className="text-xs text-ink-3 hover:underline">
            شغل المعمل
          </Link>
          <h1 className="text-xl font-bold">{o.patient.fullNameAr}</h1>
          <p className="text-sm text-ink-2">
            {o.patient.sex ? sexLabel[o.patient.sex] : "النوع مش متسجل"} ، {ageText(o.patient.birthDate)} ، طلب{" "}
            <Link href={`/orders/${o.id}`} className="font-mono text-cobalt-ink hover:underline" dir="ltr">
              {o.orderNo}
            </Link>
            {o.priority !== "ROUTINE" && <span className="ms-2 font-medium text-crit">{priorityLabel[o.priority]}</span>}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {approvable.length > 1 && (
            <Button busy={bulk.isPending} onClick={() => { setBulkMsg(null); bulk.mutate(approvable.map((r) => r.id)); }}>
              اعتمد الجاهز ({approvable.length})
            </Button>
          )}
          {toRelease.length > 0 && o.patient.email && o.patient.messagesAllowed && (
            <label className="inline-flex items-center gap-2 text-sm text-ink-2">
              <input type="checkbox" className="size-4 accent-cobalt" checked={notify} onChange={(e) => setNotify(e.target.checked)} />
              ابعت للمريض رابط النتايج على الإيميل
            </label>
          )}
          {toRelease.length > 0 && (
            <Button tone="primary" busy={release.isPending} onClick={() => release.mutate(false)}>
              أصدر النتايج المعتمدة ({toRelease.length})
            </Button>
          )}
          {reports.length > 0 && (
            <a href={`/report/${o.id}`} target="_blank" rel="noopener" className="inline-flex items-center rounded-md border border-line bg-paper px-3.5 py-2 text-sm font-medium hover:bg-bench">
              {/* one span: in a flex box the space before <bdi> would be trimmed */}
              <span>التقرير (نسخة <bdi>{reports[0]!.version}</bdi>)</span>
            </a>
          )}
        </div>
      </div>

      {(!o.patient.sex || !o.patient.birthDate) && (
        <Notice tone="warn">
          {!o.patient.sex && !o.patient.birthDate ? "نوع المريض وسنه مش متسجلين" : !o.patient.sex ? "نوع المريض مش متسجل" : "سن المريض مش متسجل"}، فالقيم المرجعية الخاصة بالنوع أو السن مش هتتطبق.{" "}
          <Link href={`/patients/${o.patient.id}`} className="font-medium underline">
            كمّل بيانات المريض
          </Link>
        </Notice>
      )}
      {o.clinicalNotes && <p className="whitespace-pre-wrap rounded-md bg-bench px-3 py-2 text-sm text-ink-2">ملاحظات إكلينيكية: {o.clinicalNotes}</p>}
      {bulkMsg && <Notice tone="ok">{bulkMsg}</Notice>}
      {bulk.isError && <Notice>{why(bulk.error)}</Notice>}
      {releaseErr && <Notice>{why(releaseErr)}</Notice>}
      {release.isSuccess && <AfterRelease head="النتايج اتصدرت في نسخة تقرير جديدة." r={release.data} />}
      {amendNotice && <AfterRelease head="التعديل اتسجل واتعملت نسخة تقرير جديدة." r={amendNotice} />}

      {[...groups.entries()].map(([cat, rows]) => (
        <Panel key={cat} title={cat}>
          <ul className="divide-y divide-line-2">
            {rows.map((r) => (
              <ResultLine
                key={r.id}
                r={r}
                orderId={o.id}
                branch={workBranch(r)}
                onDecide={(kind) => setDeciding({ r, kind })}
                onAmend={() => setAmending(r)}
                onHistory={() => setHistory(r)}
                onTrend={() => setTrend(r)}
              />
            ))}
          </ul>
        </Panel>
      ))}

      {reports.length > 0 && (
        <Panel title="نسخ التقرير">
          <ul className="divide-y divide-line-2 text-sm">
            {reports.map((rp) => (
              <li key={rp.id} className="flex flex-wrap gap-x-3 px-4 py-2">
                <span>نسخة <bdi>{rp.version}</bdi></span>
                <span className="text-ink-3">{fmtDate(rp.releasedAt, true)}</span>
                {rp.status === "AMENDED" && <span className="text-warn">تعديل: {rp.amendmentReason}</span>}
                {rp.version === reports[0]!.version && <Tag tone="ok">الحالية</Tag>}
              </li>
            ))}
          </ul>
        </Panel>
      )}

      <PatientNotices orderId={o.id} branchId={o.branchId} patientId={o.patient.id} fallback={{ email: o.patient.email, messagesAllowed: o.patient.messagesAllowed, notifications: sheet.data.notifications, released: reports.length > 0 }} />

      <DecisionDialog d={deciding} onClose={() => setDeciding(null)} />
      <AmendDialog r={amending} notifiable={!o.patient.messagesAllowed ? "no_consent" : o.patient.email ? "yes" : "no_email"} onClose={() => setAmending(null)} onDone={(s) => { release.reset(); setAmendNotice(s); }} />
      <HistoryDialog r={history} onClose={() => setHistory(null)} />
      <TrendDialog patientId={o.patient.id} r={trend} onClose={() => setTrend(null)} />
      <Dialog open={release.error instanceof ApiError && release.error.code === "BALANCE_DUE" && !release.isPending} onClose={() => { if (release.isError) release.reset(); }} title="فيه فلوس على الطلب">
        <p className="text-sm text-ink-2">
          لسه باقي <Money amount={o.balanceDue} currency={currencyLabel(c.lab.currency)} /> على الطلب ده. تصدر النتايج برضه؟
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <Button onClick={() => release.reset()}>استنى لما يدفع</Button>
          <Button tone="primary" busy={release.isPending} onClick={() => release.mutate(true)}>
            أصدرها برضه
          </Button>
        </div>
      </Dialog>
    </div>
  );
}

function ResultLine({ r, orderId, branch, onDecide, onAmend, onHistory, onTrend }: { r: LabResult; orderId: string; branch: string; onDecide: (k: "review" | "approve") => void; onAmend: () => void; onHistory: () => void; onTrend: () => void }) {
  const c = useLab();
  const editable = (r.status === "PENDING" || r.status === "ENTERED" || r.status === "TECHNICALLY_REVIEWED") && r.test.resultType !== "CALCULATED";
  const atLab = !r.specimen || AT_LAB.includes(r.specimen.status);
  const canEnter = editable && atLab && can(c.access, "results.enter", branch);
  const unit = r.unit ?? r.test.defaultUnit;
  return (
    <li className="grid grid-cols-1 gap-3 px-4 py-3 text-sm md:grid-cols-[minmax(10rem,1.2fr)_minmax(14rem,1.6fr)_minmax(8rem,1fr)_auto]" data-testid={`result-${r.test.code}`}>
      <div className="min-w-0">
        <p className="font-medium">{r.test.nameAr}</p>
        <p className="text-xs text-ink-3">
          <bdi dir="ltr" className="font-mono">{r.test.code}</bdi>
          {r.specimen && (
            <>
              {" ، "}
              <bdi dir="ltr" className="font-mono">{r.specimen.barcode}</bdi>
            </>
          )}
          {r.test.resultType === "CALCULATED" && " ، بيتحسب لوحده"}
        </p>
      </div>
      <div className="min-w-0">
        {canEnter ? (
          <EntryForm key={`${r.currentVersion}-${r.status}`} r={r} orderId={orderId} onTrend={onTrend} />
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <span className={`text-base font-semibold ${r.flag && r.flag !== "NORMAL" ? "text-crit" : ""}`} data-testid="value">
              {r.value === null ? <span className="text-sm font-normal text-ink-3">{editable && !atLab ? "العينة لسه موصلتش المعمل" : "—"}</span> : <bdi dir="ltr">{r.value}</bdi>}
            </span>
            {r.value !== null && unit && <span className="text-xs text-ink-3" dir="ltr">{unit}</span>}
            {r.flag && <Tag tone={flagTone[r.flag]}>{flagLabel[r.flag]}</Tag>}
          </div>
        )}
        {r.comment && !canEnter && <p className="mt-1 text-xs text-ink-2">ملاحظة: {r.comment}</p>}
        {!canEnter && <PreviousLine previous={r.previous} elsewhere={r.previousElsewhere} current={r.valueNumeric} unit={unit} decimals={r.test.decimals} onTrend={onTrend} />}
      </div>
      <div className="text-xs text-ink-2">
        {r.refText ? (
          <>
            المرجع: <bdi dir="ltr">{r.refText}</bdi> {unit && <bdi dir="ltr">{unit}</bdi>}
          </>
        ) : (
          r.test.resultType === "NUMERIC" && <span className="text-ink-3">مفيش قيمة مرجعية معتمدة تناسب المريض</span>
        )}
      </div>
      <div className="flex flex-wrap items-start gap-2 md:justify-end">
        <Tag tone={resultTone[r.status]}>{resultStatusLabel[r.status]}</Tag>
        {r.status === "ENTERED" && can(c.access, "results.review", branch) && r.enteredBy?.id !== c.user.id && (
          <Button className="px-2 py-1" onClick={() => onDecide("review")}>مراجعة</Button>
        )}
        {(r.status === "ENTERED" || r.status === "TECHNICALLY_REVIEWED") && can(c.access, "results.approve", branch) && (
          <Button className="px-2 py-1" onClick={() => onDecide("approve")}>اعتماد</Button>
        )}
        {(r.status === "RELEASED" || r.status === "AMENDED") && r.test.resultType !== "CALCULATED" && can(c.access, "results.amend", branch) && (
          <Button className="px-2 py-1" onClick={onAmend}>تعديل رسمي</Button>
        )}
        {r.currentVersion > 0 && (
          <Button className="px-2 py-1" onClick={onHistory}>السجل</Button>
        )}
      </div>
      {(r.returned || r.isCritical || r.enteredBy) && (
        <div className="space-y-1 md:col-span-4">
          {r.returned && (
            <p className="rounded-md bg-warn-wash px-3 py-1.5 text-xs text-warn">
              رجعها {r.returned.by}: {r.returned.comment}
            </p>
          )}
          {r.isCritical && <CriticalLine r={r} branch={branch} />}
          {r.enteredBy && (
            <p className="text-xs text-ink-3">
              دخّلها {r.enteredBy.fullNameAr} ، {fmtDate(r.enteredAt, true)}
              {r.lastDecision?.decision === "APPROVED" && ` ، ${r.lastDecision.stage === "TECHNICAL_REVIEW" ? "راجعها" : "اعتمدها"} ${r.lastDecision.actor.fullNameAr}`}
            </p>
          )}
        </div>
      )}
    </li>
  );
}

function EntryForm({ r, onTrend }: { r: LabResult; orderId: string; onTrend: () => void }) {
  const [value, setValue] = useState(r.valueNumeric ?? "");
  const [optionId, setOptionId] = useState(r.optionId ?? "");
  const [text, setText] = useState(r.valueText ?? "");
  const [comment, setComment] = useState(r.comment ?? "");
  const [showComment, setShowComment] = useState(!!r.comment);
  const save = useLabMutation((b: Record<string, unknown>) => labApi.put<ResultSheet>(`/v1/results/${r.id}`, b));
  const t = r.test.resultType;
  const body = { ...(t === "NUMERIC" ? { value: value.trim() } : t === "OPTION" ? { optionId } : { text: text.trim() }), comment: comment.trim() || null, version: r.currentVersion };
  const empty = t === "NUMERIC" ? !value.trim() : t === "OPTION" ? !optionId : !text.trim();
  const unchanged = r.status !== "PENDING" && (t === "NUMERIC" ? value.trim() === (r.valueNumeric ?? "") : t === "OPTION" ? optionId === (r.optionId ?? "") : text.trim() === (r.valueText ?? "")) && (comment.trim() || null) === r.comment;
  return (
    <form
      className="space-y-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        if (!empty && !unchanged) save.mutate(body);
      }}
    >
      <div className="flex flex-wrap items-center gap-2">
        {t === "NUMERIC" && (
          <Input
            ltr
            inputMode="decimal"
            aria-label={`نتيجة ${r.test.nameAr}`}
            className="w-32"
            value={value}
            onChange={(e) => setValue(e.target.value.replace(/[^\d.-]/g, ""))}
          />
        )}
        {t === "OPTION" && (
          <Select aria-label={`نتيجة ${r.test.nameAr}`} className="w-auto min-w-40" value={optionId} onChange={(e) => setOptionId(e.target.value)}>
            <option value="">اختار</option>
            {r.test.testOptions.map((o) => (
              <option key={o.id} value={o.id}>
                {o.valueAr}
              </option>
            ))}
          </Select>
        )}
        {t === "TEXT" && <Textarea aria-label={`نتيجة ${r.test.nameAr}`} className="min-h-12" value={text} maxLength={2000} onChange={(e) => setText(e.target.value)} />}
        {(r.unit ?? r.test.defaultUnit) && t !== "OPTION" && <span className="text-xs text-ink-3" dir="ltr">{r.unit ?? r.test.defaultUnit}</span>}
        <Button className="px-2.5 py-1" busy={save.isPending} disabled={empty || unchanged}>
          {r.status === "PENDING" ? "حفظ" : "حفظ التعديل"}
        </Button>
        {r.flag && <Tag tone={flagTone[r.flag]}>{flagLabel[r.flag]}</Tag>}
        {!showComment && (
          <button type="button" className="text-xs text-cobalt-ink hover:underline" onClick={() => setShowComment(true)}>
            ملاحظة
          </button>
        )}
      </div>
      <PreviousLine previous={r.previous} elsewhere={r.previousElsewhere} current={t === "NUMERIC" && /^-?\d+(\.\d+)?$/.test(value.trim()) ? value.trim() : null} unit={r.unit ?? r.test.defaultUnit} decimals={r.test.decimals} onTrend={onTrend} />
      {showComment && <Input aria-label={`ملاحظة على ${r.test.nameAr}`} placeholder="ملاحظة بتظهر في التقرير" value={comment} maxLength={500} onChange={(e) => setComment(e.target.value)} />}
      {save.isError && <p className="text-xs text-crit" role="alert">{why(save.error)}</p>}
    </form>
  );
}

function CriticalLine({ r, branch }: { r: LabResult; branch: string }) {
  const c = useLab();
  const [open, setOpen] = useState(false);
  const item = useQuery({
    queryKey: ["critical-results", "one", r.id],
    queryFn: () => labApi.get<CriticalItem>(`/v1/results/${r.id}/critical`),
    enabled: !r.criticalNotifiedAt,
  });
  if (r.criticalNotifiedAt)
    return (
      <p className="rounded-md bg-crit-wash px-3 py-1.5 text-xs text-crit">
        نتيجة حرجة. اتبلّغ {r.criticalNotifiedTo} ، {fmtDate(r.criticalNotifiedAt, true)}
        {r.criticalNotifiedBy && ` ، بلّغه ${r.criticalNotifiedBy.fullNameAr}`}
      </p>
    );
  const tries = item.data?.calls.length ?? 0;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md bg-crit-wash px-3 py-2 text-xs text-crit" data-testid={`critical-line-${r.id}`}>
      <p className="font-medium">
        نتيجة حرجة: لازم تبلّغ الطبيب أو المريض فوراً وتسجّل التبليغ قبل الاعتماد.
        {tries > 0 && ` اتعمل ${tries} محاولة لحد دلوقتي.`}
      </p>
      {can(c.access, "results.enter", branch) && (
        <Button className="px-2.5 py-1" disabled={!item.data} onClick={() => setOpen(true)}>
          سجّل التبليغ
        </Button>
      )}
      <Link href="/critical" className="underline">
        كل النتايج الحرجة
      </Link>
      {item.data && (
        <Dialog open={open} onClose={() => setOpen(false)} title="سجّل تبليغ بنتيجة حرجة" wide>
          <CallForm
            target={{ resultId: r.id, value: valueLine(item.data), patient: item.data.patient, doctor: item.data.order.referringDoctor }}
            onDone={(reached) => reached && setOpen(false)}
            onCancel={() => setOpen(false)}
          />
        </Dialog>
      )}
    </div>
  );
}

function DecisionDialog({ d, onClose }: { d: { r: LabResult; kind: "review" | "approve" } | null; onClose: () => void }) {
  const [comment, setComment] = useState("");
  const close = () => {
    setComment("");
    onClose();
  };
  const act = useLabMutation((b: { decision: "APPROVED" | "RETURNED"; comment: string | null }) => labApi.post(`/v1/results/${d!.r.id}/${d!.kind}`, b), close);
  const r = d?.r;
  return (
    <Dialog open={!!d} onClose={close} title={d?.kind === "review" ? "مراجعة فنية" : "اعتماد النتيجة"}>
      {r && (
        <div className="space-y-3">
          <p className="text-sm">
            {r.test.nameAr}: <bdi dir="ltr" className="font-semibold">{r.value}</bdi> {r.unit && <bdi dir="ltr">{r.unit}</bdi>}
            {r.flag && <span className="ms-2"><Tag tone={flagTone[r.flag]}>{flagLabel[r.flag]}</Tag></span>}
          </p>
          {r.refText && <p className="text-xs text-ink-2">المرجع: <bdi dir="ltr">{r.refText}</bdi></p>}
          <Field label="ملاحظة" hint="لازمة لو هترجّعها، عشان اللي هيعدّل يعرف السبب.">
            <Textarea value={comment} maxLength={300} onChange={(e) => setComment(e.target.value)} />
          </Field>
          {act.isError && <Notice>{why(act.error)}</Notice>}
          <div className="flex flex-wrap justify-end gap-2">
            <Button onClick={close}>رجوع</Button>
            <Button tone="danger" busy={act.isPending && act.variables?.decision === "RETURNED"} disabled={comment.trim().length < 1} onClick={() => act.mutate({ decision: "RETURNED", comment: comment.trim() })}>
              رجّعها للتعديل
            </Button>
            <Button tone="primary" busy={act.isPending && act.variables?.decision === "APPROVED"} onClick={() => act.mutate({ decision: "APPROVED", comment: comment.trim() || null })}>
              {d!.kind === "review" ? "سليمة فنياً" : "اعتمد"}
            </Button>
          </div>
        </div>
      )}
    </Dialog>
  );
}

function AfterRelease({ head, r }: { head: string; r: ResultSheet }) {
  const extra = noticeText(r.notice, r.order.patient.email);
  return <Notice tone={extra?.tone ?? "ok"}>{head} {extra?.text}</Notice>;
}

function AmendDialog({ r, notifiable, onClose, onDone }: { r: LabResult | null; notifiable: "yes" | "no_email" | "no_consent"; onClose: () => void; onDone: (s: ResultSheet) => void }) {
  const hasEmail = notifiable === "yes";
  const [notify, setNotify] = useState(true);
  const [value, setValue] = useState("");
  const [optionId, setOptionId] = useState("");
  const [text, setText] = useState("");
  const [reason, setReason] = useState("");
  const close = () => {
    setValue("");
    setOptionId("");
    setText("");
    setReason("");
    onClose();
  };
  const amend = useLabMutation((b: Record<string, unknown>) => labApi.post<ResultSheet>(`/v1/results/${r!.id}/amend`, b), (s) => {
    onDone(s);
    close();
  });
  if (!r) return <Dialog open={false} onClose={close} title="تعديل رسمي"><span /></Dialog>;
  const t = r.test.resultType;
  const ready = (t === "NUMERIC" ? !!value.trim() : t === "OPTION" ? !!optionId : !!text.trim()) && reason.trim().length >= 5;
  return (
    <Dialog open={!!r} onClose={close} title="تعديل رسمي بعد الإصدار">
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          amend.mutate({ ...(t === "NUMERIC" ? { value: value.trim() } : t === "OPTION" ? { optionId } : { text: text.trim() }), reason: reason.trim(), version: r.currentVersion, notifyPatient: hasEmail && notify });
        }}
      >
        <p className="text-sm text-ink-2">
          {r.test.nameAr}: القيمة الحالية <bdi dir="ltr" className="font-semibold">{r.value}</bdi>. التعديل بيعمل نسخة تقرير جديدة فيها السبب، والنسخة القديمة بتفضل في السجل.
        </p>
        {t === "NUMERIC" && (
          <Field label="القيمة الصحيحة">
            <Input ltr inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value.replace(/[^\d.-]/g, ""))} />
          </Field>
        )}
        {t === "OPTION" && (
          <Field label="القيمة الصحيحة">
            <Select value={optionId} onChange={(e) => setOptionId(e.target.value)}>
              <option value="">اختار</option>
              {r.test.testOptions.map((o) => (
                <option key={o.id} value={o.id}>{o.valueAr}</option>
              ))}
            </Select>
          </Field>
        )}
        {t === "TEXT" && (
          <Field label="القيمة الصحيحة">
            <Textarea value={text} maxLength={2000} onChange={(e) => setText(e.target.value)} />
          </Field>
        )}
        <Field label="سبب التعديل" hint="بيظهر في التقرير الجديد.">
          <Textarea value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
        </Field>
        {hasEmail ? (
          <label className="flex items-center gap-2 text-sm text-ink-2">
            <input type="checkbox" className="size-4 accent-cobalt" checked={notify} onChange={(e) => setNotify(e.target.checked)} />
            ابعت للمريض رابط النسخة الجديدة على الإيميل
          </label>
        ) : (
          <p className="text-xs text-ink-3">
            {notifiable === "no_consent" ? "المريض مش موافق على رسايل النتايج، فمش هيتبعتله رابط. بلّغه بالتعديل بنفسك." : "المريض ملوش إيميل متسجل، فبلّغه بالتعديل بنفسك."}
          </p>
        )}
        {amend.isError && <Notice>{why(amend.error)}</Notice>}
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={close}>رجوع</Button>
          <Button tone="primary" busy={amend.isPending} disabled={!ready}>عدّل وأصدر نسخة جديدة</Button>
        </div>
      </form>
    </Dialog>
  );
}

interface History {
  versions: { version: number; valueNumeric: string | null; valueText: string | null; unit: string | null; flag: ResultFlag | null; statusAtChange: string; reason: string | null; changedAt: string; changedBy: { fullNameAr: string } }[];
  approvals: { version: number; stage: string; decision: string; comment: string | null; at: string; actor: { fullNameAr: string } }[];
}

function HistoryDialog({ r, onClose }: { r: LabResult | null; onClose: () => void }) {
  const h = useQuery({ queryKey: ["results", "history", r?.id, r?.currentVersion], queryFn: () => labApi.get<History>(`/v1/results/${r!.id}/history`), enabled: !!r });
  const events = h.data
    ? [
        ...h.data.versions.map((v) => ({ at: v.changedAt, text: `نسخة ${v.version}: ${v.valueNumeric ?? v.valueText ?? "اختيار"}${v.flag ? ` (${flagLabel[v.flag]})` : ""} ، ${v.changedBy.fullNameAr}${v.reason ? ` ، السبب: ${v.reason}` : ""}` })),
        ...h.data.approvals.map((a) => ({ at: a.at, text: `${a.stage === "TECHNICAL_REVIEW" ? "مراجعة فنية" : "اعتماد"} للنسخة ${a.version}: ${a.decision === "APPROVED" ? "تمام" : "رجعت"} ، ${a.actor.fullNameAr}${a.comment ? ` ، ${a.comment}` : ""}` })),
      ].sort((x, y) => y.at.localeCompare(x.at))
    : [];
  return (
    <Dialog open={!!r} onClose={onClose} title={`سجل ${r?.test.nameAr ?? ""}`} wide>
      {h.isPending ? (
        <p className="text-sm text-ink-3">جاري التحميل…</p>
      ) : h.isError ? (
        <Notice>{errorText(h.error)}</Notice>
      ) : (
        <ol className="space-y-1.5 text-sm">
          {events.map((e, i) => (
            <li key={i} className="flex gap-3">
              <span className="w-36 shrink-0 text-xs text-ink-3">{fmtDate(e.at, true)}</span>
              <span>{e.text}</span>
            </li>
          ))}
        </ol>
      )}
      <div className="mt-4 flex justify-end">
        <Button onClick={onClose}>قفل</Button>
      </div>
    </Dialog>
  );
}

/** How this test moved for the patient across their released results (each opening is on record). */
function TrendDialog({ patientId, r, onClose }: { patientId: string; r: LabResult | null; onClose: () => void }) {
  const q = useQuery({
    queryKey: ["trends", patientId, r?.test.id],
    queryFn: () => labApi.get<{ series: TrendSeries[] }>(`/v1/patients/${patientId}/trends?testId=${r!.test.id}`),
    enabled: !!r,
  });
  const first = q.data?.series[0];
  return (
    <Dialog open={!!r} onClose={onClose} wide title={r ? `تطوّر ${r.test.nameAr}` : ""}>
      {q.isPending ? (
        <p className="text-sm text-ink-3">جاري التحميل…</p>
      ) : q.isError ? (
        <Notice>{errorText(q.error)}</Notice>
      ) : (
        <>
          <p className="mb-2 text-xs text-ink-3">القيم اللي اتسلّمت للمريض بس (اللي اتصدرت). النتيجة اللي على الشاشة دي مش هتظهر هنا قبل ما تتصدر.</p>
          <TrendList series={q.data.series} initial={first ? `${first.test.id}|${first.unit ?? ""}` : undefined} orderHref={(id) => `/results/${id}`} />
        </>
      )}
      <div className="mt-4 flex justify-end">
        <Button onClick={onClose}>قفل</Button>
      </div>
    </Dialog>
  );
}
