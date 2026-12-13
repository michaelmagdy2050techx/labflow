"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { Dialog } from "@/components/dialog";
import { Button, Field, Input, Notice, Select } from "@/components/ui";
import { errorText, labApi, useLab, useLabMutation } from "../../context";
import { can, type CriticalItem, type CriticalSettings, fmtDate, methodText, recipientText, Tag, waited } from "../../model";
import { CallForm, valueLine } from "./call-form";

type State = "open" | "done";

export default function CriticalPage() {
  const c = useLab();
  const [state, setState] = useState<State>("open");
  const [branchId, setBranchId] = useState("");
  const [calling, setCalling] = useState<CriticalItem | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const qs = new URLSearchParams({ state, ...(branchId ? { branchId } : {}) }).toString();
  const list = useQuery({
    queryKey: ["critical-results", qs],
    queryFn: () => labApi.get<{ settings: CriticalSettings; items: CriticalItem[] }>(`/v1/critical-results?${qs}`),
    refetchInterval: state === "open" ? 30_000 : false,
  });
  const branches = c.branches.filter((b) => b.isActive && can(c.access, "results.read", b.id));

  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold">النتايج الحرجة</h1>
          <p className="text-sm text-ink-2">كل نتيجة حرجة لازم حد يبلّغ بيها الطبيب أو المريض ويتسجل هنا، قبل ما تتعتمد.</p>
        </div>
        {can(c.access, "settings.manage") && <Button onClick={() => setSettingsOpen(true)}>تنبيه المديرين</Button>}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-1" role="group" aria-label="الحالة">
          {(
            [
              ["open", "مستنية تبليغ"],
              ["done", "اتبلّغ (آخر 7 أيام)"],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              aria-pressed={state === k}
              onClick={() => (setNotice(null), setState(k))}
              className={`rounded-md border px-3 py-1.5 text-sm ${state === k ? "border-cobalt bg-cobalt text-white" : "border-line bg-paper hover:bg-bench"}`}
            >
              {label}
            </button>
          ))}
        </div>
        {branches.length > 1 && (
          <Select aria-label="الفرع" className="w-48!" value={branchId} onChange={(e) => setBranchId(e.target.value)}>
            <option value="">كل الفروع</option>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.nameAr}
              </option>
            ))}
          </Select>
        )}
      </div>
      {notice && <Notice tone="ok">{notice}</Notice>}

      {list.isPending ? (
        <p className="text-sm text-ink-3">جاري التحميل…</p>
      ) : list.isError ? (
        <Notice>{errorText(list.error)}</Notice>
      ) : list.data.items.length === 0 ? (
        <p className="rounded-lg border border-line bg-paper p-6 text-center text-sm text-ink-2" data-testid="critical-empty">
          {state === "open" ? "مفيش نتايج حرجة مستنية تبليغ." : "مفيش نتايج حرجة اتبلّغ بيها في آخر 7 أيام."}
        </p>
      ) : (
        <>
          {state === "open" && (
            <p className="text-xs text-ink-3">
              الأقدم الأول. اللي يعدّي عليها {list.data.settings.escalateAfterMinutes} دقيقة بتتعلّم &quot;متأخرة&quot;
              {list.data.settings.emailManagers ? " وبيتبعت للمديرين إيميل تذكير." : "."}
            </p>
          )}
          <ul className="space-y-3">
            {list.data.items.map((i) => (
              <Card key={i.id} i={i} onCall={can(c.access, "results.enter", i.branch.id) ? () => (setNotice(null), setCalling(i)) : undefined} />
            ))}
          </ul>
        </>
      )}

      <Dialog open={!!calling} onClose={() => setCalling(null)} title="سجّل تبليغ بنتيجة حرجة" wide>
        {calling && (
          <CallForm
            target={{ resultId: calling.id, value: valueLine(calling), patient: calling.patient, doctor: calling.order.referringDoctor }}
            onCancel={() => setCalling(null)}
            onDone={(reached) => {
              setNotice(reached ? `اتسجل إن ${calling.patient.fullNameAr} (${calling.test.nameAr}) اتبلّغ بيها.` : "اتسجلت المحاولة. النتيجة لسه مستنية تبليغ.");
              setCalling(null);
            }}
          />
        )}
      </Dialog>
      <Dialog open={settingsOpen} onClose={() => setSettingsOpen(false)} title="تنبيه المديرين بالنتايج الحرجة">
        {settingsOpen && <SettingsForm onClose={() => setSettingsOpen(false)} />}
      </Dialog>
    </div>
  );
}

function Card({ i, onCall }: { i: CriticalItem; onCall?: () => void }) {
  const done = !!i.criticalNotifiedAt;
  const limits = [i.criticalLow && `أقل من ${i.criticalLow}`, i.criticalHigh && `أكتر من ${i.criticalHigh}`].filter(Boolean).join(" أو ");
  const dr = i.order.referringDoctor;
  return (
    <li className={`space-y-3 rounded-lg border bg-paper p-4 ${!done && i.overdue ? "border-crit/50" : "border-line"}`} data-testid={`critical-${i.order.orderNo}-${i.test.code}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-lg font-bold">
            {i.test.nameAr}: <bdi dir="ltr">{i.valueNumeric ?? i.valueText}</bdi>
            {i.unit && <span className="text-sm font-normal text-ink-2"> {i.unit}</span>}
          </p>
          {i.flag && <p className="text-sm text-crit">{i.flag === "CRITICAL_LOW" ? "منخفض جداً" : i.flag === "CRITICAL_HIGH" ? "مرتفع جداً" : ""}{limits && ` ، الحد الحرج ${limits}`}</p>}
        </div>
        {done ? (
          <Tag tone="ok">اتبلّغ</Tag>
        ) : i.overdue ? (
          <Tag tone="crit">متأخرة {waited(i.waitingMin)}</Tag>
        ) : (
          <Tag tone="warn">مستنية من {waited(i.waitingMin)}</Tag>
        )}
      </div>
      <div className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
        <p>
          المريض:{" "}
          <Link href={`/patients/${i.patient.id}`} className="font-medium text-cobalt hover:underline">
            {i.patient.fullNameAr}
          </Link>
        </p>
        <p>
          الطلب:{" "}
          <Link href={`/results/${i.order.id}`} className="text-cobalt hover:underline">
            <bdi dir="ltr">{i.order.orderNo}</bdi>
          </Link>
          <span className="text-ink-3"> ، {i.branch.nameAr}</span>
        </p>
        <p className="text-ink-2">
          الطبيب: {dr ? `${dr.fullNameAr}${dr.clinicName ? ` (${dr.clinicName})` : ""}` : "مفيش طبيب مسجّل على الطلب"}
        </p>
        <p className="text-ink-3">
          {i.enteredBy ? `دخّلها ${i.enteredBy.fullNameAr}` : "اتحسبت من نتايج تانية"} ، {fmtDate(i.enteredAt, true)}
        </p>
      </div>
      {!done && (
        <div className="flex flex-wrap gap-2">
          {dr?.phone && (
            <a href={`tel:${dr.phone}`} className="rounded-md border border-line px-3 py-2 text-sm hover:bg-bench">
              كلّم الطبيب <bdi dir="ltr">{dr.phone}</bdi>
            </a>
          )}
          {i.patient.phone && (
            <a href={`tel:${i.patient.phone}`} className="rounded-md border border-line px-3 py-2 text-sm hover:bg-bench">
              كلّم المريض <bdi dir="ltr">{i.patient.phone}</bdi>
            </a>
          )}
          {onCall && (
            <Button tone="primary" onClick={onCall}>
              سجّل التبليغ
            </Button>
          )}
        </div>
      )}
      {done && (
        <p className="rounded-md bg-ok-wash px-3 py-1.5 text-sm text-ok">
          اتبلّغ {i.criticalNotifiedTo} ، {fmtDate(i.criticalNotifiedAt, true)}
          {i.criticalNotifiedBy && ` ، سجّله ${i.criticalNotifiedBy.fullNameAr}`} ، بعد {waited(i.waitingMin)} من دخول النتيجة
        </p>
      )}
      {i.calls.length > 0 && (
        <ol className="space-y-1 border-s-2 border-line ps-3 text-xs text-ink-2" aria-label="المحاولات">
          {i.calls.map((x) => (
            <li key={x.id}>
              <span className={x.outcome === "REACHED" ? "text-ok" : "text-warn"}>{x.outcome === "REACHED" ? "اتبلّغ" : "ماردش"}</span> ، {recipientText[x.recipient]} {x.name} ({methodText[x.method]}) ،{" "}
              {fmtDate(x.at, true)} ، {x.by.fullNameAr}
              {x.note && <span className="text-ink-3"> ، {x.note}</span>}
            </li>
          ))}
        </ol>
      )}
      {!done && i.criticalEscalatedAt && <p className="text-xs text-crit">اتبعت للمديرين إيميل تذكير {fmtDate(i.criticalEscalatedAt, true)}.</p>}
    </li>
  );
}

function SettingsForm({ onClose }: { onClose: () => void }) {
  const q = useQuery({ queryKey: ["critical-settings"], queryFn: () => labApi.get<CriticalSettings>("/v1/lab/critical-settings") });
  if (!q.data) return q.isError ? <Notice>{errorText(q.error)}</Notice> : <p className="text-sm text-ink-3">جاري التحميل…</p>;
  return <SettingsFields initial={q.data} onClose={onClose} />;
}

function SettingsFields({ initial, onClose }: { initial: CriticalSettings; onClose: () => void }) {
  const [minutes, setMinutes] = useState(String(initial.escalateAfterMinutes));
  const [email, setEmail] = useState(initial.emailManagers);
  const save = useLabMutation(() => labApi.put<CriticalSettings>("/v1/lab/critical-settings", { escalateAfterMinutes: Number(minutes), emailManagers: email }), onClose);
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(undefined);
      }}
    >
      <Field label="النتيجة تتعلّم متأخرة بعد كام دقيقة من غير تبليغ" hint="من 5 لـ 240 دقيقة.">
        <Input ltr type="number" min={5} max={240} value={minutes} onChange={(e) => setMinutes(e.target.value)} className="w-32!" />
      </Field>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1" checked={email} onChange={(e) => setEmail(e.target.checked)} />
        <span>
          ابعت إيميل تذكير للي بيعتمدوا النتايج في الفرع
          <span className="block text-xs text-ink-3">مرة واحدة لكل نتيجة. الإيميل مفيهوش اسم المريض ولا التحليل ولا القيمة، فيه عددها ورابط القايمة بس. بيوصل للي ليهم إيميل متسجل.</span>
        </span>
      </label>
      {save.isError && <Notice>{errorText(save.error)}</Notice>}
      <div className="flex justify-end gap-2">
        <Button type="button" onClick={onClose}>
          رجوع
        </Button>
        <Button tone="primary" busy={save.isPending}>
          احفظ
        </Button>
      </div>
    </form>
  );
}
