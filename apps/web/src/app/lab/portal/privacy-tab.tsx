"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Dialog } from "@/components/dialog";
import { Button, Notice } from "@/components/ui";
import { type ConsentItem, type ConsentView, type DoctorConsent, drName, fmtDate, fmtDay } from "../model";
import { portalApi, type Relation, relationLabel, why } from "../patient-kit";

type Person = { patientId: string; fullNameAr: string; relation: Relation } & Omit<ConsentView, "policy">;
interface PortalConsents {
  policy: { version: string; publishedAt: string } | null;
  people: Person[];
}
type Body = { patientId: string; type: string; granted: boolean; doctorId?: string; policyVersion?: string };
/** What the patient is about to confirm: agreeing to the policy, taking it back, or stopping a doctor's access. */
type Confirm = { person: Person; kind: "agree-policy" | "withdraw-policy" } | { person: Person; kind: "stop-doctor"; d: DoctorConsent };

/**
 * The privacy choices of everyone on the account: result messages and offers (switches), the lab's privacy policy,
 * and which doctors may get results. Sharing with a doctor is set up at the lab; here it can only be stopped.
 */
export function PrivacyTab() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["portal-consents"], queryFn: () => portalApi.get<PortalConsents>("/v1/portal/consents") });
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const decide = useMutation({
    mutationFn: (b: Body) => portalApi.post<PortalConsents & { changed: boolean }>("/v1/portal/consents", b),
    onSuccess: (r) => {
      qc.setQueryData(["portal-consents"], { policy: r.policy, people: r.people });
      setConfirm(null);
    },
    onError: () => void qc.invalidateQueries({ queryKey: ["portal-consents"] }),
  });

  if (q.isPending) return <p className="text-sm text-ink-3">جاري التحميل…</p>;
  if (q.isError) return <Notice>{why(q.error)}</Notice>;
  const { policy, people } = q.data;

  return (
    <div className="space-y-3">
      <p className="text-sm text-ink-2">
        هنا بتختار المعمل يبعتلك إيه، وتشوف مين مسموحله ياخد نتايجك.{" "}
        {policy && (
          <a href="/privacy" target="_blank" rel="noopener" className="text-cobalt-ink underline">
            اقرا سياسة الخصوصية
          </a>
        )}
      </p>
      {decide.isError && !confirm && <Notice>{why(decide.error)}</Notice>}
      {people.length === 0 && <p className="text-sm text-ink-2">ضيف بياناتك الأول من تبويب «العيلة».</p>}
      {people.map((p) => (
        <section key={p.patientId} className="rounded-lg border border-line bg-paper" data-testid={`privacy-${p.fullNameAr}`}>
          <header className="flex items-center gap-3 border-b border-line px-4 py-3">
            <span className="grid size-9 place-items-center rounded-full bg-cobalt-wash font-bold text-cobalt-ink" aria-hidden>
              {p.fullNameAr.trim()[0]}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block font-semibold">{p.fullNameAr}</span>
              <span className="block text-sm text-ink-3">{relationLabel[p.relation]}</span>
            </span>
          </header>
          <ul className="divide-y divide-line-2">
            {p.consents
              .filter((c) => c.type !== "DATA_PROCESSING")
              .map((c) => (
                <Switch
                  key={c.type}
                  item={c}
                  busy={decide.isPending && decide.variables?.patientId === p.patientId && decide.variables.type === c.type}
                  onChange={(granted) => decide.mutate({ patientId: p.patientId, type: c.type, granted })}
                />
              ))}
            <PolicyRow item={p.consents.find((c) => c.type === "DATA_PROCESSING")!} policy={policy} onAgree={() => setConfirm({ person: p, kind: "agree-policy" })} onWithdraw={() => setConfirm({ person: p, kind: "withdraw-policy" })} />
          </ul>
          <div className="border-t border-line px-4 py-3">
            <p className="text-sm font-semibold">دكاترة مسموحلهم ياخدوا النتايج</p>
            {p.doctors.length === 0 ? (
              <p className="mt-1 text-sm text-ink-3">مفيش. لو عايز دكتورك ياخد نتايجك من المعمل، قولّهم في الزيارة.</p>
            ) : (
              <ul className="mt-1 divide-y divide-line-2">
                {p.doctors.map((d) => (
                  <li key={d.doctor.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
                    <span className="min-w-0 flex-1">
                      <span className="font-medium">{drName(d.doctor.fullNameAr)}</span>
                      <span className="block text-xs text-ink-3">
                        {d.state === "GRANTED" ? (d.expiresOn ? `مسموح لحد ${fmtDay(d.expiresOn)}` : "مسموح من غير ميعاد نهاية") : d.state === "EXPIRED" ? "انتهت المدة" : "اتوقفت"}
                      </span>
                    </span>
                    {d.state === "GRANTED" && (
                      <Button className="px-2.5 py-1" onClick={() => setConfirm({ person: p, kind: "stop-doctor", d })}>
                        وقّف
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      ))}

      <Dialog
        open={!!confirm}
        onClose={() => {
          decide.reset();
          setConfirm(null);
        }}
        title={confirm?.kind === "agree-policy" ? "الموافقة على سياسة الخصوصية" : confirm?.kind === "withdraw-policy" ? "سحب الموافقة على سياسة الخصوصية" : "وقّف مشاركة النتايج"}
      >
        {confirm && (
          <div className="space-y-3 text-sm">
            {confirm.kind === "agree-policy" && policy && (
              <>
                <p className="text-ink-2">
                  اقرا{" "}
                  <a href="/privacy" target="_blank" rel="noopener" className="text-cobalt-ink underline">
                    سياسة الخصوصية (نسخة {policy.version})
                  </a>{" "}
                  الأول.
                </p>
                <p className="rounded-md border-s-4 border-cobalt bg-cobalt-wash px-3 py-2">{confirm.person.consents.find((c) => c.type === "DATA_PROCESSING")!.statement}</p>
                {confirm.person.relation !== "SELF" && <p className="text-xs text-ink-3">بتوافق بالنيابة عن {confirm.person.fullNameAr}.</p>}
              </>
            )}
            {confirm.kind === "withdraw-policy" && (
              <p className="text-ink-2">سحب الموافقة مش بيمسح بياناتك من المعمل. لو عايز تمسحها أو تاخد نسخة منها، كلّم المعمل.</p>
            )}
            {confirm.kind === "stop-doctor" && (
              <p className="text-ink-2">{drName(confirm.d.doctor.fullNameAr)} مش هيبقى مسموحله ياخد نتايج {confirm.person.relation === "SELF" ? "حضرتك" : confirm.person.fullNameAr} من المعمل. تقدر ترجّعها بعدين من المعمل.</p>
            )}
            {decide.isError && <Notice>{why(decide.error)}</Notice>}
            <div className="flex justify-end gap-2">
              <Button onClick={() => setConfirm(null)}>رجوع</Button>
              <Button
                tone={confirm.kind === "agree-policy" ? "primary" : "danger"}
                busy={decide.isPending}
                onClick={() =>
                  decide.mutate(
                    confirm.kind === "stop-doctor"
                      ? { patientId: confirm.person.patientId, type: "DOCTOR_ACCESS", granted: false, doctorId: confirm.d.doctor.id }
                      : { patientId: confirm.person.patientId, type: "DATA_PROCESSING", granted: confirm.kind === "agree-policy", ...(policy && confirm.kind === "agree-policy" ? { policyVersion: policy.version } : {}) },
                  )
                }
              >
                {confirm.kind === "agree-policy" ? "موافق" : confirm.kind === "withdraw-policy" ? "اسحب الموافقة" : "وقّف المشاركة"}
              </Button>
            </div>
          </div>
        )}
      </Dialog>
    </div>
  );
}

function Switch({ item, busy, onChange }: { item: ConsentItem; busy: boolean; onChange: (granted: boolean) => void }) {
  const on = item.state === "GRANTED";
  return (
    <li className="flex items-start gap-3 px-4 py-3">
      <span className="min-w-0 flex-1">
        <span className="block font-medium">{item.title}</span>
        <span className="block text-sm text-ink-2">{item.statement}</span>
        {item.last && <span className="mt-0.5 block text-xs text-ink-3">آخر تغيير {fmtDate(item.last.at)}، {item.last.by.kind === "PORTAL" ? "من هنا" : "في المعمل"}</span>}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-label={item.title}
        disabled={busy}
        onClick={() => onChange(!on)}
        className="relative mt-1 h-6 w-11 shrink-0 rounded-full bg-line transition-colors aria-checked:bg-cobalt disabled:opacity-60"
      >
        <span aria-hidden className={`absolute top-0.5 size-5 rounded-full bg-paper shadow transition-all ${on ? "start-[1.375rem]" : "start-0.5"}`} />
      </button>
    </li>
  );
}

function PolicyRow({ item, policy, onAgree, onWithdraw }: { item: ConsentItem; policy: PortalConsents["policy"]; onAgree: () => void; onWithdraw: () => void }) {
  const on = item.state === "GRANTED";
  return (
    <li className="flex flex-wrap items-start gap-3 px-4 py-3" data-testid="portal-policy-row">
      <span className="min-w-0 flex-1">
        <span className="block font-medium">{item.title}</span>
        <span className="block text-sm text-ink-2">
          {!policy
            ? "المعمل لسه منشرش سياسة الخصوصية."
            : item.outdated
              ? `وافقت على نسخة ${item.last?.version}، والمعمل نزّل نسخة ${policy.version}.`
              : on
                ? `موافق على نسخة ${item.last?.version}.`
                : "لسه مش موافق عليها."}
        </span>
      </span>
      {policy && (
        <span className="flex gap-2">
          {(!on || item.outdated) && (
            <Button className="px-2.5 py-1" tone="primary" onClick={onAgree}>
              {item.outdated ? "وافق على الجديدة" : "اقرا ووافق"}
            </Button>
          )}
          {on && (
            <Button className="px-2.5 py-1" onClick={onWithdraw}>
              سحب
            </Button>
          )}
        </span>
      )}
    </li>
  );
}
