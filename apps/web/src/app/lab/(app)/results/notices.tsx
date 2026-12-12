"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { Dialog } from "@/components/dialog";
import { Button, Notice, Panel, Textarea } from "@/components/ui";
import { errorText, labApi, useLab, useLabMutation } from "../../context";
import { can, fmtDate, type PatientNotice, type NoticeOutcome, Tag } from "../../model";

const kindLabel: Record<string, string> = { result_ready: "رابط النتايج", result_amended: "رابط النسخة المعدّلة", result_link_manual: "رابط اتسلّم يدوي" };
const statusLabel: Record<PatientNotice["status"], string> = { QUEUED: "لسه بيتبعت", SENT: "اتبعت", DELIVERED: "وصل", READ: "اتفتح", FAILED: "مااتبعتش", CANCELLED: "اتلغى" };
const statusTone: Record<PatientNotice["status"], "ok" | "warn" | "crit" | "quiet"> = { QUEUED: "quiet", SENT: "ok", DELIVERED: "ok", READ: "ok", FAILED: "crit", CANCELLED: "quiet" };

interface ManualLink {
  url: string;
  expiresAt: string;
  message: string;
  whatsappTo: string | null;
}

/** What happened to the patient's email right after a release or an amendment. */
export function noticeText(n: NoticeOutcome | null | undefined, email: string | null): { tone: "ok" | "warn"; text: string } | null {
  if (n === "SENT") return { tone: "ok", text: `واتبعت للمريض رابط النتايج على ${email ?? "إيميله"}.` };
  if (n === "FAILED") return { tone: "warn", text: "بس إيميل المريض مااتبعتش. ابعته تاني من صفحة الطلب كمان شوية." };
  if (n === "NO_EMAIL") return { tone: "warn", text: "المريض ملوش إيميل، فمااتبعتلوش حاجة. من صفحة الطلب اعمل له رابط يفتحه بكود الإيصال وابعته على واتساب، أو سلّمه التقرير مطبوع." };
  if (n === "NO_CONSENT") return { tone: "warn", text: "المريض مش موافق إن المعمل يبعتله رسايل بالنتايج، فمااتبعتلوش حاجة. لو وافق، سجّل موافقته من ملفه وابعتله الرابط من صفحة الطلب." };
  return null;
}

/**
 * Messages to the patient about this order. Staff who manage reports load it themselves: they can email
 * the link again, make a link to hand over (it opens with the receipt code) and replace a lost receipt code.
 * Others see the list that came with the results sheet.
 */
export function PatientNotices({
  orderId,
  branchId,
  patientId,
  fallback,
}: {
  orderId: string;
  branchId: string;
  patientId: string;
  fallback?: { email: string | null; messagesAllowed: boolean; notifications: PatientNotice[]; released: boolean };
}) {
  const c = useLab();
  const manage = can(c.access, "reports.manage", branchId);
  const [link, setLink] = useState<ManualLink | null>(null);
  const [copied, setCopied] = useState(false);
  const [rotating, setRotating] = useState(false);
  const q = useQuery({
    queryKey: ["patient-notices", orderId],
    queryFn: () => labApi.get<{ released: boolean; messagesAllowed: boolean; email: string | null; hasPhone: boolean; notifications: PatientNotice[] }>(`/v1/orders/${orderId}/patient-notices`),
    enabled: manage,
  });
  const resend = useLabMutation(() => labApi.post<{ notice: NoticeOutcome }>(`/v1/orders/${orderId}/notify-patient`));
  const makeLink = useLabMutation(() => labApi.post<ManualLink>(`/v1/orders/${orderId}/result-link`), (l) => {
    setCopied(false);
    setLink(l);
  });
  const rotate = useLabMutation(() => labApi.post<{ code: string }>(`/v1/orders/${orderId}/access-code/rotate`));
  const data = manage ? q.data : fallback;
  if (!data || !data.released) return null;

  const copy = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link.message);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <Panel
      title="رسايل المريض"
      actions={
        manage && data.messagesAllowed ? (
          <div className="flex flex-wrap gap-2">
            {data.email && (
              <Button busy={resend.isPending} onClick={() => resend.mutate()}>
                {data.notifications.some((n) => n.channel === "EMAIL") ? "ابعت الرابط تاني" : "ابعت الرابط على الإيميل"}
              </Button>
            )}
            <Button busy={makeLink.isPending} onClick={() => makeLink.mutate()}>
              رابط بكود الإيصال
            </Button>
          </div>
        ) : undefined
      }
    >
      <div className="space-y-2 px-4 py-3 text-sm">
        {!data.messagesAllowed && (
          <p className="text-ink-2" data-testid="no-consent">
            المريض مش موافق إن المعمل يبعتله رسايل بالنتايج، فمش هيتبعتله إيميل ولا رابط.{" "}
            <Link href={`/patients/${patientId}`} className="text-cobalt-ink hover:underline">
              لو وافق، سجّل موافقته من ملفه
            </Link>
            .
          </p>
        )}
        {data.messagesAllowed && !data.email && (
          <p className="text-ink-2">
            المريض ملوش إيميل.{" "}
            {manage ? (
              <>اعمل له &quot;رابط بكود الإيصال&quot; وابعته على واتساب، وهو يفتحه بالكود المطبوع على إيصاله. أو </>
            ) : (
              "سلّمه التقرير مطبوع، أو "
            )}
            <Link href={`/patients/${patientId}`} className="text-cobalt-ink hover:underline">ضيف إيميله من ملف المريض</Link>.
          </p>
        )}
        {resend.isSuccess && <Notice tone="ok">اتبعت رابط جديد على {data.email}، والرابط القديم بطّل يشتغل.</Notice>}
        {resend.isError && <Notice>{errorText(resend.error)}</Notice>}
        {makeLink.isError && <Notice>{errorText(makeLink.error)}</Notice>}
        {data.notifications.length === 0 ? (
          <p className="text-ink-3">لسه مااتبعتش أي رسالة للمريض عن الطلب ده.</p>
        ) : (
          <ul className="divide-y divide-line-2" data-testid="patient-notices">
            {data.notifications.map((n) => (
              <li key={n.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                <span>{kindLabel[n.templateKey] ?? n.templateKey}</span>
                {n.reportVersion !== null && <span className="text-ink-3">نسخة <bdi>{n.reportVersion}</bdi></span>}
                {n.channel === "EMAIL" ? <span className="text-ink-3">إيميل <bdi dir="ltr">{n.to ?? "—"}</bdi></span> : <span className="text-ink-3">بيتفتح بكود الإيصال</span>}
                <span className="text-ink-3">{fmtDate(n.sentAt ?? n.createdAt, true)}</span>
                <Tag tone={n.channel === "EMAIL" ? statusTone[n.status] : "quiet"}>{n.channel === "EMAIL" ? statusLabel[n.status] : "اتعمل"}</Tag>
              </li>
            ))}
          </ul>
        )}
        <p className="text-xs text-ink-3">
          الرسايل فيها رابط بس، من غير أسامي تحاليل ولا نتايج. المريض بيفتح الرابط بكود بيوصله على الإيميل، أو بالكود المطبوع على إيصاله. أي رابط جديد بيلغي اللي قبله.
        </p>
        {manage && (
          <button type="button" className="text-xs text-cobalt-ink hover:underline" onClick={() => { rotate.reset(); setRotating(true); }}>
            المريض ضيّع الإيصال؟ اعمل كود جديد
          </button>
        )}
      </div>

      <Dialog open={!!link} onClose={() => setLink(null)} title="رابط النتايج للمريض">
        {link && (
          <div className="space-y-3">
            <p className="text-sm text-ink-2">
              ابعت الرسالة دي للمريض من موبايل المعمل. الرابط بيفتح بالكود المطبوع على إيصاله، فمتبعتش الكود معاه. صالح لحد {fmtDate(link.expiresAt)}.
            </p>
            <Textarea readOnly value={link.message} rows={5} aria-label="الرسالة" onFocus={(e) => e.currentTarget.select()} />
            {copied && <Notice tone="ok">الرسالة اتنسخت.</Notice>}
            <div className="flex flex-wrap justify-end gap-2">
              <Button onClick={() => setLink(null)}>قفل</Button>
              <Button onClick={copy}>انسخ الرسالة</Button>
              {link.whatsappTo && (
                <a
                  href={`https://wa.me/${link.whatsappTo}?text=${encodeURIComponent(link.message)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center rounded-md bg-cobalt px-3.5 py-2 text-sm font-medium text-white hover:bg-cobalt-ink"
                >
                  افتح واتساب
                </a>
              )}
            </div>
            <p className="text-xs text-ink-3">&quot;افتح واتساب&quot; بيفتح محادثة مع رقم المريض والرسالة جاهزة، والإرسال بيبقى منك. النظام مش متوصل بواتساب.</p>
          </div>
        )}
      </Dialog>

      <Dialog open={rotating} onClose={() => setRotating(false)} title="كود جديد للإيصال">
        {rotate.isSuccess ? (
          <div className="space-y-3 text-sm">
            <p>
              الكود الجديد: <bdi dir="ltr" className="font-mono text-base font-bold tracking-widest" data-testid="new-receipt-code">{rotate.data.code.slice(0, 4)}-{rotate.data.code.slice(4)}</bdi>
            </p>
            <p className="text-ink-2">الكود القديم بطّل يشتغل. اطبع للمريض الإيصال تاني عشان يبقى معاه الكود الجديد.</p>
            <div className="flex justify-end gap-2">
              <Button onClick={() => setRotating(false)}>قفل</Button>
              <a href={`/receipt/${orderId}`} target="_blank" rel="noopener" className="inline-flex items-center rounded-md bg-cobalt px-3.5 py-2 text-sm font-medium text-white hover:bg-cobalt-ink">
                اطبع الإيصال تاني
              </a>
            </div>
          </div>
        ) : (
          <div className="space-y-3 text-sm">
            <p className="text-ink-2">الكود اللي على الإيصال القديم هيبطّل يشتغل، وأي حد معاه الإيصال القديم مش هيقدر يفتح النتايج. اتأكد من شخصية المريض الأول.</p>
            {rotate.isError && <Notice>{errorText(rotate.error)}</Notice>}
            <div className="flex justify-end gap-2">
              <Button onClick={() => setRotating(false)}>رجوع</Button>
              <Button tone="primary" busy={rotate.isPending} onClick={() => rotate.mutate()}>اعمل كود جديد</Button>
            </div>
          </div>
        )}
      </Dialog>
    </Panel>
  );
}
