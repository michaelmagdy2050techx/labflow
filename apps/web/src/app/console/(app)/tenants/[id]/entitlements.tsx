"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Dialog } from "@/components/dialog";
import { Button, Field, Input, Ltr, Notice, Panel } from "@/components/ui";
import { platformApi } from "@/lib/api";
import { canManage, useMe } from "../../../me";
import { Badge, fmtDate, type Feature, type TenantDetail } from "../../../model";
import { errorText, useConsoleMutation } from "../../../shared";

const categories: { key: Feature["category"]; label: string }[] = [
  { key: "limits", label: "الحدود" },
  { key: "modules", label: "الأقسام" },
  { key: "features", label: "المميزات" },
];

export function Entitlements({ t }: { t: TenantDetail }) {
  const me = useMe();
  const features = useQuery({ queryKey: ["features"], queryFn: () => platformApi.get<Feature[]>("/v1/platform/features"), staleTime: Infinity });
  const [editing, setEditing] = useState<Feature | null>(null);
  const remove = useConsoleMutation((key: string) => platformApi.delete(`/v1/platform/tenants/${t.id}/overrides/${encodeURIComponent(key)}`));
  if (!t.subscription) return null;
  const eff = t.entitlements.features;

  return (
    <Panel title="المميزات والحدود">
      {remove.isError && (
        <div className="px-4 pt-3">
          <Notice>{errorText(remove.error)}</Notice>
        </div>
      )}
      {categories.map((c) => (
        <table key={c.key} className="w-full text-sm">
          <caption className="border-t border-line-2 bg-bench/60 px-4 py-1.5 text-start text-xs font-medium text-ink-2 first:border-t-0">{c.label}</caption>
          <tbody>
            {features.data
              ?.filter((f) => f.category === c.key)
              .map((f) => {
                const e = eff[f.key];
                const override = t.overrides.find((o) => o.featureKey === f.key);
                const used = t.usage[f.key];
                return (
                  <tr key={f.key} className="border-t border-line-2">
                    <th scope="row" className="w-1/2 px-4 py-2 text-start font-normal">
                      {f.nameAr}
                    </th>
                    <td className="px-4 py-2">
                      {!e?.enabled ? (
                        <span className="text-ink-3">غير متاح</span>
                      ) : f.type === "LIMIT" ? (
                        <span>
                          {used !== undefined && (
                            <>
                              <Ltr>{used}</Ltr> من{" "}
                            </>
                          )}
                          <Ltr>{e.limit ?? "∞"}</Ltr>
                        </span>
                      ) : (
                        <span className="text-ok">متاح</span>
                      )}
                    </td>
                    <td className="px-4 py-2">
                      {override && (
                        <span title={override.reason}>
                          <Badge tone="info">استثناء{override.expiresAt ? ` لحد ${fmtDate(override.expiresAt)}` : ""}</Badge>
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2 text-end whitespace-nowrap">
                      {canManage(me) && (
                        <>
                          <button className="text-cobalt hover:underline" onClick={() => setEditing(f)}>
                            {override ? "تعديل" : "استثناء"}
                          </button>
                          {override && (
                            <button className="ms-3 text-crit hover:underline" disabled={remove.isPending} onClick={() => remove.mutate(f.key)}>
                              إلغاء الاستثناء
                            </button>
                          )}
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
          </tbody>
        </table>
      ))}
      <Dialog open={!!editing} onClose={() => setEditing(null)} title={editing ? `استثناء: ${editing.nameAr}` : ""}>
        {editing && <OverrideForm t={t} feature={editing} onDone={() => setEditing(null)} />}
      </Dialog>
    </Panel>
  );
}

function OverrideForm({ t, feature, onDone }: { t: TenantDetail; feature: Feature; onDone: () => void }) {
  const current = t.overrides.find((o) => o.featureKey === feature.key);
  const eff = t.entitlements.features[feature.key];
  const [enabled, setEnabled] = useState(current?.enabled ?? eff?.enabled ?? true);
  const [limit, setLimit] = useState(current?.limitValue ?? eff?.limit ?? "");
  const [reason, setReason] = useState(current?.reason ?? "");
  const [expires, setExpires] = useState(current?.expiresAt?.slice(0, 10) ?? "");
  const isLimit = feature.type === "LIMIT";
  const save = useConsoleMutation(
    () =>
      platformApi.put(`/v1/platform/tenants/${t.id}/overrides/${encodeURIComponent(feature.key)}`, {
        enabled,
        limitValue: isLimit && enabled && limit.trim() ? limit.trim() : null,
        reason: reason.trim(),
        expiresAt: expires ? new Date(`${expires}T23:59:59`).toISOString() : null,
      }),
    onDone,
  );

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(undefined);
      }}
    >
      <p className="text-sm text-ink-2">الاستثناء بيتقدم على الباقة للمعمل ده بس، وبيتسجل مين عمله وليه.</p>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} className="size-4" />
        متاح للمعمل
      </label>
      {isLimit && enabled && (
        <Field label="الحد" hint="فاضي = من غير حد">
          <Input ltr inputMode="numeric" pattern="\d{1,15}" value={limit} onChange={(e) => setLimit(e.target.value)} />
        </Field>
      )}
      <Field label="السبب">
        <Input required minLength={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
      <Field label="ينتهي في" hint="فاضي = مستمر لحد ما يتلغي">
        <Input ltr type="date" value={expires} onChange={(e) => setExpires(e.target.value)} />
      </Field>
      {save.isError && <Notice>{errorText(save.error)}</Notice>}
      <div className="flex justify-end gap-2">
        <Button type="button" onClick={onDone}>
          إلغاء
        </Button>
        <Button tone="primary" type="submit" busy={save.isPending} disabled={reason.trim().length < 3}>
          حفظ
        </Button>
      </div>
    </form>
  );
}
