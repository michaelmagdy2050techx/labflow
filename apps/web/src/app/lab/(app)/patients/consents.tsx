"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { Dialog } from "@/components/dialog";
import { Button, Field, Input, Notice, Panel } from "@/components/ui";
import { ApiError } from "@/lib/api";
import { errorText, labApi, useLab, useLabMutation } from "../../context";
import {
  can,
  type ConsentBy,
  type ConsentItem,
  type ConsentState,
  consentStateLabel,
  consentTone,
  type ConsentType,
  type ConsentView,
  type DoctorConsent,
  drName,
  fmtDate,
  fmtDay,
  type PrivacyPolicy,
  Tag,
} from "../../model";
import { DoctorPicker, type Picked } from "../doctors/shared";

interface Decision {
  type: ConsentType;
  granted: boolean;
  /** taking back a consent in force (rather than a first refusal) */
  withdraw?: boolean;
  title: string;
  statement: string;
  doctor?: Picked | null;
}

export const byText = (by: ConsentBy) =>
  by.kind === "PORTAL" ? "من حساب المريض على الموقع" : by.name ? `سجّلها ${by.name}` : "سجّلها المعمل";

/** What saying no means, told before the decision is recorded. */
const withdrawEffect: Record<ConsentType, string> = {
  DATA_PROCESSING: "سحب الموافقة مش بيمسح بيانات المريض. لو طلب مسحها أو نسخة منها، كلّم مدير المعمل.",
  RESULT_MESSAGES: "مش هيتبعتله إيميل ولا رابط لما نتايجه تجهز. هياخدها من المعمل، أو من حسابه على الموقع لو عنده حساب.",
  MARKETING_MESSAGES: "مش هيتبعتله عروض ولا أخبار من المعمل.",
  DOCTOR_ACCESS: "الدكتور ده مش هيبقى مسموحله ياخد نتايج المريض.",
};

const labToday = (timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date());

/**
 * What the patient agreed to: the lab's privacy policy, result messages, offers, and which doctors may get their
 * results. Anyone who can open the patient sees it; staff with patients.consents record what the patient says.
 */
export function ConsentsPanel({ patientId }: { patientId: string }) {
  const c = useLab();
  const manage = can(c.access, "patients.consents");
  const q = useQuery({ queryKey: ["patient", patientId, "consents"], queryFn: () => labApi.get<ConsentView>(`/v1/patients/${patientId}/consents`) });
  const [deciding, setDeciding] = useState<Decision | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const v = q.data;

  const ask = (item: ConsentItem, granted: boolean) => setDeciding({ type: item.type, granted, withdraw: !granted && item.state === "GRANTED", title: item.title, statement: item.statement });
  const askDoctor = (granted: boolean, doctor: Picked | null) =>
    v && setDeciding({ type: "DOCTOR_ACCESS", granted, title: v.statements.DOCTOR_ACCESS.title, statement: v.statements.DOCTOR_ACCESS.statement, doctor });

  return (
    <Panel
      title="موافقات المريض"
      actions={
        manage && v ? (
          <Button className="px-2.5 py-1" onClick={() => askDoctor(true, null)} data-testid="share-with-doctor">
            شارك النتايج مع دكتور
          </Button>
        ) : null
      }
    >
      {q.isPending ? (
        <p className="px-4 py-4 text-sm text-ink-3">جاري التحميل…</p>
      ) : q.isError ? (
        <p className="px-4 py-4 text-sm text-crit">{errorText(q.error)}</p>
      ) : (
        <>
          <ul className="divide-y divide-line-2" data-testid="consents">
            {v!.consents.map((item) => (
              <ConsentRow key={item.type} item={item} manage={manage} policy={v!.policy} canPublish={can(c.access, "settings.manage")} onDecide={(g) => ask(item, g)} />
            ))}
          </ul>

          <div className="border-t border-line px-4 py-3">
            <h3 className="text-sm font-semibold">مشاركة النتايج مع دكاترة</h3>
            {v!.doctors.length === 0 ? (
              <p className="mt-1 text-sm text-ink-3">النتايج مش متشاركة مع أي دكتور.</p>
            ) : (
              <ul className="mt-1 divide-y divide-line-2" data-testid="consent-doctors">
                {v!.doctors.map((d) => (
                  <DoctorRow
                    key={d.doctor.id}
                    d={d}
                    manage={manage}
                    onStop={() => askDoctor(false, { id: d.doctor.id, fullNameAr: d.doctor.fullNameAr, doctorNo: d.doctor.doctorNo, specialty: d.doctor.specialty })}
                    onAgain={() => askDoctor(true, { id: d.doctor.id, fullNameAr: d.doctor.fullNameAr, doctorNo: d.doctor.doctorNo, specialty: d.doctor.specialty })}
                  />
                ))}
              </ul>
            )}
            <p className="mt-2 text-xs text-ink-3">
              الدكاترة لسه مش بيدخلوا على LabFlow بنفسهم. لحد ما ده يحصل، ارجع للقايمة دي قبل ما تدّي نتايج المريض لدكتور بيسأل عليها.
            </p>
          </div>

          {v!.history.length > 0 && (
            <div className="border-t border-line px-4 py-3 text-sm">
              <button type="button" className="text-cobalt-ink hover:underline" aria-expanded={historyOpen} onClick={() => setHistoryOpen((o) => !o)}>
                {historyOpen ? "اخفي سجل القرارات" : `سجل القرارات (${v!.history.length})`}
              </button>
              {historyOpen && (
                <ol className="mt-2 divide-y divide-line-2" data-testid="consent-history">
                  {v!.history.map((h) => (
                    <li key={h.id} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 py-2">
                      <span className="text-ink-3">{fmtDate(h.at, true)}</span>
                      <span>
                        {h.title}
                        {h.doctor && <>: {drName(h.doctor.fullNameAr)}</>}
                        {h.type === "DATA_PROCESSING" && <span className="text-ink-3"> (نسخة <bdi>{h.version}</bdi>)</span>}
                      </span>
                      <Tag tone={h.granted ? "ok" : "quiet"}>{h.granted ? (h.expiresOn ? `وافق لحد ${fmtDay(h.expiresOn)}` : "وافق") : h.withdrawn ? (h.type === "DOCTOR_ACCESS" ? "وقّف المشاركة" : "سحب الموافقة") : "رفض"}</Tag>
                      <span className="text-xs text-ink-3">{byText(h.by)}</span>
                    </li>
                  ))}
                </ol>
              )}
              <p className="mt-2 text-xs text-ink-3">القرارات مبتتعدّلش ولا بتتمسح. أي تغيير بيتسجل قرار جديد باسم اللي سجّله ووقته.</p>
            </div>
          )}
        </>
      )}
      <DecisionDialog patientId={patientId} d={deciding} policy={v?.policy ?? null} onClose={() => setDeciding(null)} />
    </Panel>
  );
}

function ConsentRow({ item, manage, policy, canPublish, onDecide }: { item: ConsentItem; manage: boolean; policy: ConsentView["policy"]; canPublish: boolean; onDecide: (granted: boolean) => void }) {
  const noPolicy = item.type === "DATA_PROCESSING" && !policy;
  const granted = item.state === "GRANTED";
  return (
    <li className="flex flex-wrap items-start gap-x-3 gap-y-2 px-4 py-3 text-sm" data-testid={`consent-${item.type}`}>
      <div className="min-w-0 grow basis-56">
        <p className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{item.title}</span>
          <Tag tone={consentTone[item.state]}>{consentStateLabel[item.state]}</Tag>
          {item.outdated && <Tag tone="warn">على نسخة قديمة ({item.last?.version})</Tag>}
        </p>
        {item.last && (
          <p className="mt-0.5 text-xs text-ink-3">
            {item.last.granted ? "وافق" : item.last.withdrawn ? "سحب موافقته" : "رفض"}
            {item.type === "DATA_PROCESSING" && <> على نسخة <bdi>{item.last.version}</bdi></>} ، {byText(item.last.by)} ، {fmtDate(item.last.at, true)}
          </p>
        )}
        {noPolicy && (
          <p className="mt-0.5 text-xs text-ink-3">
            المعمل لسه منشرش سياسة الخصوصية.{" "}
            {canPublish && (
              <Link href="/privacy-policy" className="text-cobalt-ink hover:underline">
                اكتبها وانشرها
              </Link>
            )}
          </p>
        )}
        {item.type === "RESULT_MESSAGES" && !granted && <p className="mt-0.5 text-xs text-ink-3">مش هيتبعتله إيميل ولا رابط لما نتايجه تجهز.</p>}
        {item.type === "DATA_PROCESSING" && item.state === "REFUSED" && <p className="mt-0.5 text-xs text-warn">{withdrawEffect.DATA_PROCESSING}</p>}
      </div>
      {manage && (
        <div className="flex flex-wrap gap-2">
          {item.outdated && (
            <Button className="px-2.5 py-1" onClick={() => onDecide(true)}>
              وافق على نسخة {item.currentVersion}
            </Button>
          )}
          {granted ? (
            <Button className="px-2.5 py-1" onClick={() => onDecide(false)}>
              سحب الموافقة
            </Button>
          ) : (
            <>
              <Button className="px-2.5 py-1" disabled={noPolicy} onClick={() => onDecide(true)}>
                سجّل موافقة
              </Button>
              {item.state === "NONE" && (
                <Button className="px-2.5 py-1" disabled={noPolicy} onClick={() => onDecide(false)}>
                  سجّل رفض
                </Button>
              )}
            </>
          )}
        </div>
      )}
    </li>
  );
}

const doctorStateText = (d: DoctorConsent): string =>
  d.state === "GRANTED" ? (d.expiresOn ? `موافق لحد ${fmtDay(d.expiresOn)}` : "موافق") : d.state === "EXPIRED" ? `انتهت ${d.expiresOn ? fmtDay(d.expiresOn) : ""}` : "اتوقفت";

function DoctorRow({ d, manage, onStop, onAgain }: { d: DoctorConsent; manage: boolean; onStop: () => void; onAgain: () => void }) {
  const tone: Record<ConsentState, "ok" | "quiet"> = { GRANTED: "ok", REFUSED: "quiet", EXPIRED: "quiet", NONE: "quiet" };
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
      {/* a real basis, so on a phone the tag and button wrap below instead of squeezing the name */}
      <span className="min-w-0 grow basis-56">
        <span className="font-medium">{drName(d.doctor.fullNameAr)}</span>
        {d.doctor.specialty && <span className="ms-2 text-xs text-ink-3">{d.doctor.specialty}</span>}
        <span className="block text-xs text-ink-3">
          {byText(d.by)} ، {fmtDate(d.at, true)}
        </span>
      </span>
      <Tag tone={tone[d.state]}>{doctorStateText(d)}</Tag>
      {manage &&
        (d.state === "GRANTED" ? (
          <Button className="px-2.5 py-1" onClick={onStop}>
            وقّف المشاركة
          </Button>
        ) : (
          d.doctor.isActive && (
            <Button className="px-2.5 py-1" onClick={onAgain}>
              شاركها تاني
            </Button>
          )
        ))}
    </li>
  );
}

/** Confirms one decision, with the words the patient is agreeing to (or taking back) in front of the person recording it. */
function DecisionDialog({ patientId, d, policy, onClose }: { patientId: string; d: Decision | null; policy: ConsentView["policy"]; onClose: () => void }) {
  const c = useLab();
  const qc = useQueryClient();
  const [doctor, setDoctor] = useState<Picked | null>(null);
  const [until, setUntil] = useState("");
  const [showPolicy, setShowPolicy] = useState(false);
  const [opened, setOpened] = useState<Decision | null>(null);
  // a new decision starts clean (the doctor of "share again" comes preselected)
  if (d !== opened) {
    setOpened(d);
    setDoctor(d?.doctor ?? null);
    setUntil("");
    setShowPolicy(false);
  }
  const isPolicy = d?.type === "DATA_PROCESSING";
  const text = useQuery({
    queryKey: ["privacy-policy", "version", policy?.version],
    queryFn: () => labApi.get<PrivacyPolicy>(`/v1/privacy-policy/versions/${policy!.version}`),
    enabled: showPolicy && isPolicy && !!policy,
    staleTime: Infinity,
  });
  const save = useLabMutation((b: Record<string, unknown>) => labApi.post<ConsentView & { changed: boolean }>(`/v1/patients/${patientId}/consents`, b), () => onClose());
  const close = () => {
    save.reset();
    onClose();
  };
  if (!d) return null;
  const doctorStep = d.type === "DOCTOR_ACCESS";
  const ready = !doctorStep || !!doctor;
  const today = labToday(c.lab.timezone);

  const submit = () =>
    save.mutate(
      {
        type: d.type,
        granted: d.granted,
        ...(doctorStep ? { doctorId: doctor?.id } : {}),
        ...(doctorStep && d.granted && until ? { expiresOn: until } : {}),
        ...(isPolicy && d.granted && policy ? { policyVersion: policy.version } : {}),
      },
      {
        onError: (e) => {
          // the policy changed while the dialog was open: show the new version
          if (e instanceof ApiError && e.code === "POLICY_CHANGED") void qc.invalidateQueries({ queryKey: ["patient", patientId, "consents"] });
        },
      },
    );

  const title = doctorStep
    ? d.granted ? "مشاركة النتايج مع دكتور" : "وقّف مشاركة النتايج"
    : d.granted ? `سجّل موافقة: ${d.title}` : d.withdraw ? `سحب الموافقة: ${d.title}` : `سجّل رفض: ${d.title}`;
  const action = d.granted ? "سجّل الموافقة" : doctorStep ? "وقّف المشاركة" : d.withdraw ? "اسحب الموافقة" : "سجّل الرفض";
  return (
    <Dialog open onClose={close} title={title}>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) submit();
        }}
      >
        {doctorStep && (
          <Field label="الدكتور">
            {d.granted && !d.doctor ? (
              <DoctorPicker value={doctor} onPick={setDoctor} />
            ) : (
              <p className="rounded-md border border-line px-3 py-2 text-sm font-medium">{doctor ? drName(doctor.fullNameAr) : "—"}</p>
            )}
          </Field>
        )}
        <div className={`rounded-md border-s-4 px-3 py-2 text-sm ${d.granted ? "border-cobalt bg-cobalt-wash" : "border-line bg-bench"}`}>
          <p className="text-xs text-ink-3">{d.granted ? "المريض بيقول:" : "المريض مش موافق على:"}</p>
          <p className="mt-0.5" data-testid="consent-statement">
            {d.statement}
            {isPolicy && policy && <span className="text-ink-3"> (نسخة <bdi>{policy.version}</bdi>)</span>}
          </p>
        </div>
        {isPolicy && policy && d.granted && (
          <div className="space-y-2 text-sm">
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              <button type="button" className="text-cobalt-ink hover:underline" aria-expanded={showPolicy} onClick={() => setShowPolicy((s) => !s)}>
                {showPolicy ? "اخفي نص السياسة" : "اعرض نص السياسة"}
              </button>
              <a href="/privacy" target="_blank" rel="noopener" className="text-cobalt-ink hover:underline">
                افتح صفحة السياسة للمريض
              </a>
            </div>
            {showPolicy && (
              <div className="max-h-56 overflow-y-auto whitespace-pre-wrap rounded-md border border-line px-3 py-2 text-ink-2" data-testid="policy-text">
                {text.isPending ? "جاري التحميل…" : text.isError ? errorText(text.error) : text.data.content}
              </div>
            )}
          </div>
        )}
        {doctorStep && d.granted && (
          <Field label="لحد يوم (اختياري)" hint="سيبه فاضي لو المشاركة مالهاش ميعاد نهاية. المريض يقدر يوقفها في أي وقت.">
            <Input ltr type="date" min={today} value={until} onChange={(e) => setUntil(e.target.value)} />
          </Field>
        )}
        {!d.granted && <p className="text-sm text-ink-2">{withdrawEffect[d.type]}</p>}
        <p className="text-xs text-ink-3">سجّلها بس لو المريض نفسه، أو ولي أمره، قال كده. القرار بيتسجل باسمك ووقته، ومبيتعدّلش بعد كده.</p>
        {save.isError && <Notice>{errorText(save.error)}</Notice>}
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={close}>
            رجوع
          </Button>
          <Button tone={d.granted ? "primary" : "danger"} type="submit" busy={save.isPending} disabled={!ready}>
            {action}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
