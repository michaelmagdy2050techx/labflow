"use client";

import { useState } from "react";
import { Button, Field, Input, Notice, Select, Textarea } from "@/components/ui";
import { errorText, labApi, useLabMutation } from "../../context";
import { type CallMethod, type CriticalItem, type CriticalRecipient, flagLabel, methodText, recipientText } from "../../model";

/** Who can be called about this value, as the list or the results sheet knows them. */
export interface CallTarget {
  resultId: string;
  value: string;
  patient: { fullNameAr: string; phone: string | null };
  doctor: { fullNameAr: string; phone: string | null } | null;
}

export const valueLine = (i: Pick<CriticalItem, "test" | "valueNumeric" | "valueText" | "unit" | "flag">) =>
  `${i.test.nameAr}: ${i.valueNumeric ?? i.valueText ?? "—"}${i.unit ? ` ${i.unit}` : ""}${i.flag ? `، ${flagLabel[i.flag]}` : ""}`;

/**
 * Logs one call about a critical value. "Reached" needs the person to have repeated the value back; a missed
 * call is logged too, so the next person sees who was already tried.
 */
export function CallForm({ target, onDone, onCancel }: { target: CallTarget; onDone: (reached: boolean) => void; onCancel: () => void }) {
  const first: CriticalRecipient = target.doctor ? "DOCTOR" : "PATIENT";
  const [recipient, setRecipient] = useState<CriticalRecipient>(first);
  const known = (r: CriticalRecipient) => (r === "DOCTOR" ? target.doctor : r === "PATIENT" ? target.patient : null);
  const [name, setName] = useState(known(first)?.fullNameAr ?? "");
  const [phone, setPhone] = useState(known(first)?.phone ?? "");
  const [method, setMethod] = useState<CallMethod>("PHONE");
  const [readBack, setReadBack] = useState(false);
  const [note, setNote] = useState("");
  const log = useLabMutation(
    (outcome: "REACHED" | "NO_ANSWER") =>
      labApi.post<CriticalItem>(`/v1/results/${target.resultId}/critical-calls`, { recipient, name: name.trim(), phone: phone.trim() || undefined, method, outcome, readBack: outcome === "REACHED" && readBack, note: note.trim() || undefined }),
    (r) => onDone(!!r.criticalNotifiedAt),
  );
  const pick = (r: CriticalRecipient) => {
    setRecipient(r);
    const k = known(r);
    setName(k?.fullNameAr ?? "");
    setPhone(k?.phone ?? "");
  };
  const ok = name.trim().length >= 2;

  return (
    <form className="space-y-4" onSubmit={(e) => e.preventDefault()}>
      <p className="rounded-md bg-crit-wash px-3 py-2 text-sm text-crit" data-testid="call-value">
        القيمة اللي هتبلّغ بيها: <b>{target.value}</b>
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="بلّغت مين">
          <Select value={recipient} onChange={(e) => pick(e.target.value as CriticalRecipient)}>
            {(Object.keys(recipientText) as CriticalRecipient[]).map((r) => (
              <option key={r} value={r}>
                {recipientText[r]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="إزاي">
          <Select value={method} onChange={(e) => setMethod(e.target.value as CallMethod)}>
            {(Object.keys(methodText) as CallMethod[]).map((m) => (
              <option key={m} value={m}>
                {methodText[m]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="اسمه">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
        </Field>
        <Field label="رقمه (اختياري)">
          <Input ltr value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={30} inputMode="tel" />
        </Field>
      </div>
      <Field label="ملاحظة (اختياري)">
        <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} />
      </Field>
      <label className="flex items-start gap-2 rounded-md border border-line px-3 py-2.5 text-sm">
        <input type="checkbox" className="mt-1" checked={readBack} onChange={(e) => setReadBack(e.target.checked)} data-testid="read-back" />
        <span>
          كرر القيمة قدامي صح
          <span className="block text-xs text-ink-3">اطلب منه يعيد اسم التحليل والرقم، واتأكد إنهم مطابقين للي فوق.</span>
        </span>
      </label>
      {log.isError && <Notice>{errorText(log.error)}</Notice>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" onClick={onCancel}>
          رجوع
        </Button>
        <Button type="button" busy={log.isPending && log.variables === "NO_ANSWER"} disabled={!ok || log.isPending} onClick={() => log.mutate("NO_ANSWER")}>
          ماردش، سجّل المحاولة
        </Button>
        <Button type="button" tone="primary" busy={log.isPending && log.variables === "REACHED"} disabled={!ok || !readBack || log.isPending} onClick={() => log.mutate("REACHED")}>
          بلّغته
        </Button>
      </div>
    </form>
  );
}
