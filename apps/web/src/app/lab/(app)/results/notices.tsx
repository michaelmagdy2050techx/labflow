"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { Button, Notice, Panel } from "@/components/ui";
import { errorText, labApi, useLab, useLabMutation } from "../../context";
import { can, fmtDate, type PatientNotice, type NoticeOutcome, Tag } from "../../model";

const kindLabel: Record<string, string> = { result_ready: "رابط النتايج", result_amended: "رابط النسخة المعدّلة" };
const statusLabel: Record<PatientNotice["status"], string> = { QUEUED: "لسه بيتبعت", SENT: "اتبعت", DELIVERED: "وصل", READ: "اتفتح", FAILED: "مااتبعتش", CANCELLED: "اتلغى" };
const statusTone: Record<PatientNotice["status"], "ok" | "warn" | "crit" | "quiet"> = { QUEUED: "quiet", SENT: "ok", DELIVERED: "ok", READ: "ok", FAILED: "crit", CANCELLED: "quiet" };

/** What happened to the patient's email right after a release or an amendment. */
export function noticeText(n: NoticeOutcome | null | undefined, email: string | null): { tone: "ok" | "warn"; text: string } | null {
  if (n === "SENT") return { tone: "ok", text: `واتبعت للمريض رابط النتايج على ${email ?? "إيميله"}.` };
  if (n === "FAILED") return { tone: "warn", text: "بس إيميل المريض مااتبعتش. ابعته تاني من صفحة الطلب كمان شوية." };
  if (n === "NO_EMAIL") return { tone: "warn", text: "المريض ملوش إيميل متسجل، فمااتبعتلوش حاجة. ضيف إيميله من صفحة المريض وابعت الرابط من صفحة الطلب، أو سلّمه التقرير مطبوع." };
  return null;
}

/**
 * Emails sent to the patient about this order. Staff who manage reports load it themselves and can send
 * the link again; others see the list that came with the results sheet.
 */
export function PatientNotices({ orderId, branchId, patientId, fallback }: { orderId: string; branchId: string; patientId: string; fallback?: { email: string | null; notifications: PatientNotice[]; released: boolean } }) {
  const c = useLab();
  const manage = can(c.access, "reports.manage", branchId);
  const q = useQuery({
    queryKey: ["patient-notices", orderId],
    queryFn: () => labApi.get<{ released: boolean; email: string | null; notifications: PatientNotice[] }>(`/v1/orders/${orderId}/patient-notices`),
    enabled: manage,
  });
  const resend = useLabMutation(() => labApi.post<{ notice: NoticeOutcome }>(`/v1/orders/${orderId}/notify-patient`));
  const data = manage ? q.data : fallback;
  if (!data || !data.released) return null;

  return (
    <Panel
      title="رسايل المريض"
      actions={
        manage && data.email ? (
          <Button busy={resend.isPending} onClick={() => resend.mutate()}>
            {data.notifications.length ? "ابعت الرابط تاني" : "ابعت الرابط للمريض"}
          </Button>
        ) : undefined
      }
    >
      <div className="space-y-2 px-4 py-3 text-sm">
        {!data.email && (
          <p className="text-ink-2">
            المريض ملوش إيميل متسجل، فمش هيوصله رابط النتايج.{" "}
            <Link href={`/patients/${patientId}`} className="text-cobalt-ink hover:underline">ضيف إيميله من ملف المريض</Link>
            {manage ? " وارجع ابعت الرابط من هنا." : "، أو سلّمه التقرير مطبوع."}
          </p>
        )}
        {resend.isSuccess && <Notice tone="ok">اتبعت رابط جديد على {data.email}، والرابط القديم بطّل يشتغل.</Notice>}
        {resend.isError && <Notice>{errorText(resend.error)}</Notice>}
        {data.notifications.length === 0 ? (
          data.email && <p className="text-ink-3">لسه مااتبعتش أي رسالة للمريض عن الطلب ده.</p>
        ) : (
          <ul className="divide-y divide-line-2" data-testid="patient-notices">
            {data.notifications.map((n) => (
              <li key={n.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                <span>{kindLabel[n.templateKey] ?? n.templateKey}</span>
                {n.reportVersion !== null && <span className="text-ink-3">نسخة <bdi>{n.reportVersion}</bdi></span>}
                <span className="text-ink-3">إيميل <bdi dir="ltr">{n.to ?? "—"}</bdi></span>
                <span className="text-ink-3">{fmtDate(n.sentAt ?? n.createdAt, true)}</span>
                <Tag tone={statusTone[n.status]}>{statusLabel[n.status]}</Tag>
              </li>
            ))}
          </ul>
        )}
        <p className="text-xs text-ink-3">الإيميل فيه رابط بس، من غير أسامي تحاليل ولا نتايج. المريض بيفتحه بكود بيوصله على نفس الإيميل.</p>
      </div>
    </Panel>
  );
}
