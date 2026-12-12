"use client";

import { useQuery } from "@tanstack/react-query";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { Dialog } from "@/components/dialog";
import { Money } from "@/components/lab";
import { Button, Notice, Panel, Select } from "@/components/ui";
import { errorText, labApi, useLab, useLabMutation } from "../../context";
import {
  can,
  currencyLabel,
  type DiscountRule,
  type DiscountState,
  discountStateLabel,
  discountStateTone,
  discountTermsText,
  fmtDay,
  Tag,
} from "../../model";
import { useBillingSettings } from "../orders/hooks";
import { DiscountForm, DiscountLimitDialog } from "./form";
import { DiscountLog } from "./log";

type Tab = "rules" | "log";

export default function DiscountsPage() {
  return (
    <Suspense fallback={<p className="text-sm text-ink-3">جاري التحميل…</p>}>
      <Discounts />
    </Suspense>
  );
}

function Discounts() {
  const c = useLab();
  const router = useRouter();
  const params = useSearchParams();
  const tabs: { key: Tab; label: string }[] = [
    ...(can(c.access, "catalog.discounts") ? [{ key: "rules" as const, label: "الخصومات الجاهزة" }] : []),
    ...(can(c.access, "finance.view") ? [{ key: "log" as const, label: "سجل الخصومات" }] : []),
  ];
  const tab = tabs.find((t) => t.key === params.get("tab"))?.key ?? tabs[0]?.key;
  if (!tab) return <Notice>مش مسموحلك تشوف حاجة هنا.</Notice>;
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div>
        <h1 className="text-xl font-bold">الخصومات</h1>
        <p className="text-sm text-ink-2">خصومات جاهزة بشروط واضحة يطبقها الاستقبال من قائمة أو بكود، وسجل بكل خصم اتعمل ومين عمله.</p>
      </div>
      {tabs.length > 1 && (
        <div className="flex gap-1 border-b border-line" role="tablist">
          {tabs.map((t) => (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={tab === t.key}
              onClick={() => router.replace(`/discounts?tab=${t.key}`)}
              className={`-mb-px border-b-2 px-3 py-2 text-sm ${tab === t.key ? "border-cobalt font-medium text-cobalt-ink" : "border-transparent text-ink-2 hover:text-ink"}`}
            >
              {t.label}
            </button>
          ))}
        </div>
      )}
      {tab === "rules" ? <Rules /> : <DiscountLog />}
    </div>
  );
}

const times = (n: number) => (n === 0 ? "ولا مرة" : n === 1 ? "مرة واحدة" : n === 2 ? "مرتين" : n <= 10 ? `${n} مرات` : `${n} مرة`);

const FILTERS: { key: "" | DiscountState; label: string }[] = [
  { key: "", label: "كل الخصومات" },
  { key: "ACTIVE", label: discountStateLabel.ACTIVE },
  { key: "SCHEDULED", label: discountStateLabel.SCHEDULED },
  { key: "USED_UP", label: discountStateLabel.USED_UP },
  { key: "EXPIRED", label: discountStateLabel.EXPIRED },
  { key: "OFF", label: discountStateLabel.OFF },
];

function Rules() {
  const c = useLab();
  const cur = currencyLabel(c.lab.currency);
  // discounts apply in every branch, so only someone holding the permission everywhere defines them
  const manages = c.access.owner || c.access.global.includes("catalog.discounts");
  const list = useQuery({ queryKey: ["discounts", "list"], queryFn: () => labApi.get<{ items: DiscountRule[] }>("/v1/catalog/discounts") });
  const settings = useBillingSettings();
  const [state, setState] = useState<"" | DiscountState>("");
  const [editing, setEditing] = useState<DiscountRule | "new" | null>(null);
  const [removing, setRemoving] = useState<DiscountRule | null>(null);
  const [limitOpen, setLimitOpen] = useState(false);
  const toggle = useLabMutation((r: DiscountRule) => labApi.patch(`/v1/catalog/discounts/${r.id}`, { isActive: !r.isActive }));
  const rows = (list.data?.items ?? []).filter((r) => !state || r.state === state);

  return (
    <div className="space-y-4">
      {settings.data && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-bench px-4 py-3 text-sm" data-testid="manual-limit">
          <p>
            {settings.data.discountLimitPercent === "0" ? (
              "الخصم اليدوي محتاج صلاحية الخصومات. الموظفين التانيين يقدروا يطبقوا الخصومات الجاهزة والأكواد بس."
            ) : (
              <>
                أي موظف بيسجل طلبات يقدر يدي خصم يدوي لحد <bdi>{settings.data.discountLimitPercent}</bdi>% بسبب مكتوب. أكتر من كده محتاج صلاحية الخصومات.
              </>
            )}
          </p>
          {can(c.access, "settings.manage") && (
            <Button className="px-2.5 py-1" onClick={() => setLimitOpen(true)}>
              غيّر الحد
            </Button>
          )}
        </div>
      )}

      <Panel
        title="الخصومات الجاهزة"
        actions={
          <div className="flex items-center gap-2">
            <Select aria-label="الحالة" value={state} onChange={(e) => setState(e.target.value as "" | DiscountState)} className="py-1 text-sm">
              {FILTERS.map((f) => (
                <option key={f.key} value={f.key}>
                  {f.label}
                </option>
              ))}
            </Select>
            {manages && (
              <Button tone="primary" className="whitespace-nowrap px-3 py-1" onClick={() => setEditing("new")}>
                خصم جديد
              </Button>
            )}
          </div>
        }
      >
        {list.isError ? (
          <div className="p-4">
            <Notice>{errorText(list.error)}</Notice>
          </div>
        ) : !list.data ? (
          <p className="p-4 text-sm text-ink-3">جاري التحميل…</p>
        ) : rows.length === 0 ? (
          <p className="p-6 text-center text-sm text-ink-3">
            {list.data.items.length === 0
              ? manages
                ? "مفيش خصومات جاهزة لسه. ضيف خصم بشروطه (زي خصم كبار السن، أو كود لعرض)، والاستقبال يطبقه من غير ما يحسب بإيده."
                : "مفيش خصومات جاهزة لسه."
              : "مفيش خصومات بالحالة دي."}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[52rem] text-sm" data-testid="discount-rules">
              <thead className="text-xs text-ink-3">
                <tr className="border-b border-line">
                  <th className="px-4 py-2 text-start font-medium">الخصم</th>
                  <th className="px-4 py-2 text-start font-medium">الشروط</th>
                  <th className="px-4 py-2 text-start font-medium">المدة</th>
                  <th className="px-4 py-2 text-start font-medium">الاستخدام</th>
                  <th className="px-4 py-2 text-start font-medium">الحالة</th>
                  {manages && <th className="px-4 py-2" />}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className="border-b border-line-2 align-top last:border-0" data-testid={`discount-${r.code ?? r.nameAr}`}>
                    <td className="px-4 py-3">
                      <p className="font-medium">{r.nameAr}</p>
                      <p className="text-xs text-ink-3">
                        {r.code ? (
                          <>
                            بكود{" "}
                            <bdi dir="ltr" className="font-mono text-ink-2">
                              {r.code}
                            </bdi>
                          </>
                        ) : (
                          "من قائمة الاستقبال"
                        )}
                      </p>
                      {r.requiresPermission && (
                        <p className="mt-1" title="يطبقه بس اللي معاه صلاحية الخصومات في الفرع">
                          <Tag>بصلاحية الخصومات</Tag>
                        </p>
                      )}
                    </td>
                    <td className="px-4 py-3">{discountTermsText(r, cur)}</td>
                    <td className="px-4 py-3 text-ink-2">
                      {r.validFrom && <span className="block whitespace-nowrap">من {fmtDay(r.validFrom)}</span>}
                      {r.validTo ? <span className="block whitespace-nowrap">لحد {fmtDay(r.validTo)}</span> : <span className="block">{r.validFrom ? "ومفتوح" : "مفتوح"}</span>}
                    </td>
                    <td className="px-4 py-3">
                      <p className="whitespace-nowrap">
                        {r.maxUses === null ? (
                          times(r.uses)
                        ) : (
                          <>
                            <bdi>{r.uses}</bdi> من <bdi>{r.maxUses}</bdi>
                          </>
                        )}
                      </p>
                      {r.uses > 0 && (
                        <p className="whitespace-nowrap text-xs text-ink-3">
                          خصم <Money amount={r.given} currency={cur} />
                        </p>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <Tag tone={discountStateTone[r.state]}>{discountStateLabel[r.state]}</Tag>
                    </td>
                    {manages && (
                      <td className="px-4 py-3">
                        <div className="flex justify-end gap-1.5">
                          <Button className="px-2 py-1" onClick={() => setEditing(r)}>
                            عدّل
                          </Button>
                          <Button className="px-2 py-1" busy={toggle.isPending && toggle.variables?.id === r.id} onClick={() => toggle.mutate(r)}>
                            {r.isActive ? "وقّفه" : "شغّله"}
                          </Button>
                          {!r.locked && (
                            <Button tone="danger" className="px-2 py-1" onClick={() => setRemoving(r)}>
                              امسح
                            </Button>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {toggle.isError && (
          <div className="border-t border-line p-4">
            <Notice>{errorText(toggle.error)}</Notice>
          </div>
        )}
      </Panel>
      <p className="text-xs text-ink-3">
        الخصم اللي اتستخدم في طلب شروطه بتتقفل عشان السجل يفضل صحيح، وميتمسحش؛ تقدر توقّفه وتعمل غيره. الطلب الملغي بيرجّع مرة الاستخدام بتاعته.
      </p>

      {editing && <DiscountForm key={editing === "new" ? "new" : editing.id} rule={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
      {removing && <RemoveDialog rule={removing} onClose={() => setRemoving(null)} />}
      <DiscountLimitDialog open={limitOpen} onClose={() => setLimitOpen(false)} />
    </div>
  );
}

function RemoveDialog({ rule, onClose }: { rule: DiscountRule; onClose: () => void }) {
  const remove = useLabMutation(() => labApi.delete(`/v1/catalog/discounts/${rule.id}`), onClose);
  return (
    <Dialog open onClose={onClose} title={`مسح ${rule.nameAr}`}>
      <div className="space-y-3">
        <p className="text-sm text-ink-2">الخصم ده متستخدمش في أي طلب، فهيتمسح خالص.</p>
        {remove.isError && <Notice>{errorText(remove.error)}</Notice>}
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>
            إلغاء
          </Button>
          <Button tone="danger" busy={remove.isPending} onClick={() => remove.mutate(undefined)}>
            امسحه
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
