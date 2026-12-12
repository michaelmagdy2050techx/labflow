"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { Money } from "@/components/lab";
import { Button, Notice, Panel, Select } from "@/components/ui";
import { errorText, labApi, useLab } from "../../context";
import { can, currencyLabel, type DiscountLog as Log, fmtDate, orderCount } from "../../model";
import { dayLabel, downloadCsv, PeriodPicker, type Preset, rangeOf } from "../finance/period";

type Kind = "" | "RULE" | "MANUAL";

/**
 * Every discounted order in a period, within the branches the reader may see finance for: totals, each ready-made
 * discount, and the manual discounts each staff member gave with the largest share they took off.
 */
export function DiscountLog() {
  const c = useLab();
  const tz = c.lab.timezone;
  const cur = currencyLabel(c.lab.currency);
  const branches = c.branches.filter((b) => can(c.access, "finance.view", b.id));
  const everywhere = c.access.owner || c.access.global.includes("finance.view");
  const [branchId, setBranchId] = useState(everywhere || branches.length !== 1 ? "" : (branches[0]?.id ?? ""));
  const [preset, setPreset] = useState<Preset>("month");
  const [custom, setCustom] = useState(() => rangeOf("month", tz));
  const [kind, setKind] = useState<Kind>("");
  const [discountId, setDiscountId] = useState("");
  const [page, setPage] = useState(1);
  const range = preset === "custom" ? custom : rangeOf(preset, tz);
  const badRange = !range.from || !range.to || range.from > range.to;
  const qs = new URLSearchParams({
    from: range.from,
    to: range.to,
    page: String(page),
    pageSize: "50",
    ...(branchId ? { branchId } : {}),
    ...(kind ? { kind } : {}),
    ...(discountId ? { discountId } : {}),
  }).toString();
  const log = useQuery({ queryKey: ["finance", "discounts", qs], queryFn: () => labApi.get<Log>(`/v1/finance/discounts?${qs}`), enabled: !badRange, placeholderData: keepPreviousData });
  const reset = <T,>(f: (v: T) => void) => (v: T) => (f(v), setPage(1));
  const r = log.data;
  const pages = r ? Math.max(1, Math.ceil(r.rows.total / r.rows.pageSize)) : 1;
  const period = r ? (r.from === r.to ? dayLabel(r.from) : `${dayLabel(r.from)} لحد ${dayLabel(r.to)}`) : "";

  const exportCsv = async () => {
    // every row of the period, not just the page on screen
    const all = await labApi.get<Log>(`/v1/finance/discounts?${new URLSearchParams({ ...Object.fromEntries(new URLSearchParams(qs)), page: "1", pageSize: "200" })}`);
    const rows = [...all.rows.items];
    for (let p = 2; p <= Math.ceil(all.rows.total / 200); p++) {
      rows.push(...(await labApi.get<Log>(`/v1/finance/discounts?${new URLSearchParams({ ...Object.fromEntries(new URLSearchParams(qs)), page: String(p), pageSize: "200" })}`)).rows.items);
    }
    downloadCsv(`discounts-${range.from}-${range.to}.csv`, [
      ["رقم الطلب", "الوقت", "الفرع", "سجّله", "نوع الخصم", "الخصم", "الكود", "السبب", "التحاليل", "الخصم", "النسبة %", "المطلوب"],
      ...rows.map((x) => [x.orderNo, fmtDate(x.createdAt, true), x.branch.nameAr, x.createdBy, x.kind === "RULE" ? "جاهز" : "يدوي", x.name, x.code, x.reason, x.items, x.discount, x.percent, x.total]),
    ]);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <PeriodPicker preset={preset} setPreset={reset(setPreset)} custom={custom} setCustom={reset(setCustom)} badRange={badRange} />
        <div className="flex flex-wrap gap-2">
          {(everywhere || branches.length > 1) && (
            <Select aria-label="الفرع" value={branchId} onChange={(e) => reset(setBranchId)(e.target.value)} className="w-44! py-1.5 text-sm">
              <option value="">{everywhere ? "كل الفروع" : "كل فروعي"}</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.nameAr}
                </option>
              ))}
            </Select>
          )}
          <Select aria-label="نوع الخصم" value={kind} onChange={(e) => (reset(setKind)(e.target.value as Kind), setDiscountId(""))} className="w-52! py-1.5 text-sm">
            <option value="">الجاهز واليدوي</option>
            <option value="RULE">الخصومات الجاهزة بس</option>
            <option value="MANUAL">الخصم اليدوي بس</option>
          </Select>
        </div>
      </div>

      {badRange ? (
        <Notice tone="warn">اختار تاريخ بداية قبل تاريخ النهاية.</Notice>
      ) : log.isPending ? (
        <p className="text-sm text-ink-3">جاري التحميل…</p>
      ) : log.isError ? (
        <Notice>{errorText(log.error)}</Notice>
      ) : r ? (
        <div className={`space-y-4 ${log.isFetching ? "opacity-70" : ""}`}>
          <div className="grid gap-3 sm:grid-cols-3" data-testid="discount-totals">
            <Kpi label="كل الخصومات" amount={r.totals.amount} orders={r.totals.orders} cur={cur} strong />
            <Kpi label="خصومات جاهزة وأكواد" amount={r.totals.rule.amount} orders={r.totals.rule.orders} cur={cur} />
            <Kpi label="خصم يدوي" amount={r.totals.manual.amount} orders={r.totals.manual.orders} cur={cur} />
          </div>

          {r.totals.orders === 0 ? (
            <p className="rounded-md border border-dashed border-line px-4 py-6 text-center text-sm text-ink-3">مفيش طلبات عليها خصم في {period}.</p>
          ) : (
            <>
              <div className="grid gap-4 lg:grid-cols-2">
                <Panel title="حسب الخصم الجاهز">
                  {r.byDiscount.length === 0 ? (
                    <p className="p-4 text-sm text-ink-3">مفيش خصومات جاهزة اتطبقت في الفترة دي.</p>
                  ) : (
                    <table className="w-full text-sm" data-testid="by-discount">
                      <tbody>
                        {r.byDiscount.map((x) => (
                          <tr key={x.discountId} className="border-b border-line-2 last:border-0">
                            <td className="px-4 py-2">
                              <button
                                type="button"
                                className={`text-start hover:underline ${discountId === x.discountId ? "font-bold" : ""}`}
                                onClick={() => (setDiscountId(discountId === x.discountId ? "" : x.discountId), setKind(""), setPage(1))}
                                aria-pressed={discountId === x.discountId}
                              >
                                {x.name}
                              </button>
                              {x.code && (
                                <span className="ms-2 font-mono text-xs text-ink-3">
                                  <bdi dir="ltr">{x.code}</bdi>
                                </span>
                              )}
                            </td>
                            <td className="px-4 py-2 text-ink-2">{orderCount(x.orders)}</td>
                            <td className="px-4 py-2 text-end">
                              <Money amount={x.amount} currency={cur} />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </Panel>
                <Panel title="الخصم اليدوي حسب الموظف">
                  {r.byStaff.length === 0 ? (
                    <p className="p-4 text-sm text-ink-3">مفيش خصم يدوي في الفترة دي.</p>
                  ) : (
                    <table className="w-full text-sm" data-testid="by-staff">
                      <thead className="text-xs text-ink-3">
                        <tr className="border-b border-line">
                          <th className="px-4 py-2 text-start font-medium">الموظف</th>
                          <th className="px-4 py-2 text-start font-medium">الطلبات</th>
                          <th className="px-4 py-2 text-start font-medium">أكبر نسبة</th>
                          <th className="px-4 py-2 text-end font-medium">الإجمالي</th>
                        </tr>
                      </thead>
                      <tbody>
                        {r.byStaff.map((x) => (
                          <tr key={x.userId ?? "none"} className="border-b border-line-2 last:border-0">
                            <td className="px-4 py-2">{x.name ?? "—"}</td>
                            <td className="px-4 py-2 text-ink-2">{orderCount(x.orders)}</td>
                            <td className="px-4 py-2">{x.maxPercent === null ? "—" : <bdi>{x.maxPercent}%</bdi>}</td>
                            <td className="px-4 py-2 text-end">
                              <Money amount={x.amount} currency={cur} />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </Panel>
              </div>

              <Panel
                title={discountId ? `طلبات ${r.byDiscount.find((x) => x.discountId === discountId)?.name ?? "الخصم"}` : "الطلبات اللي عليها خصم"}
                actions={
                  <div className="flex gap-2">
                    {discountId && (
                      <Button className="px-2.5 py-1" onClick={() => (setDiscountId(""), setPage(1))}>
                        كل الخصومات
                      </Button>
                    )}
                    <Button className="px-2.5 py-1" onClick={() => void exportCsv()}>
                      نزّل CSV
                    </Button>
                  </div>
                }
              >
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[56rem] text-sm" data-testid="discount-rows">
                    <thead className="text-xs text-ink-3">
                      <tr className="border-b border-line">
                        <th className="px-4 py-2 text-start font-medium">الطلب</th>
                        <th className="px-4 py-2 text-start font-medium">الفرع</th>
                        <th className="px-4 py-2 text-start font-medium">سجّله</th>
                        <th className="px-4 py-2 text-start font-medium">الخصم</th>
                        <th className="px-4 py-2 text-end font-medium">التحاليل</th>
                        <th className="px-4 py-2 text-end font-medium">اتخصم</th>
                        <th className="px-4 py-2 text-end font-medium">المطلوب</th>
                      </tr>
                    </thead>
                    <tbody>
                      {r.rows.items.map((x) => (
                        <tr key={x.orderId} className="border-b border-line-2 align-top last:border-0">
                          <td className="px-4 py-2">
                            <Link href={`/orders/${x.orderId}`} className="font-mono text-xs text-cobalt-ink hover:underline">
                              <bdi dir="ltr">{x.orderNo}</bdi>
                            </Link>
                            <p className="text-xs text-ink-3">{fmtDate(x.createdAt, true)}</p>
                          </td>
                          <td className="px-4 py-2">{x.branch.nameAr}</td>
                          <td className="px-4 py-2">{x.createdBy ?? "—"}</td>
                          <td className="px-4 py-2">
                            {x.kind === "RULE" ? (
                              <>
                                {x.name}
                                {x.code && (
                                  <span className="ms-1.5 font-mono text-xs text-ink-3">
                                    <bdi dir="ltr">{x.code}</bdi>
                                  </span>
                                )}
                              </>
                            ) : (
                              <>
                                <span className="text-warn">يدوي</span>
                                {x.reason && <span className="block text-xs text-ink-2">{x.reason}</span>}
                              </>
                            )}
                          </td>
                          <td className="px-4 py-2 text-end">
                            <Money amount={x.items} currency={cur} />
                          </td>
                          <td className="px-4 py-2 text-end">
                            <Money amount={x.discount} currency={cur} />
                            <span className="block text-xs text-ink-3">
                              <bdi>{x.percent}%</bdi>
                            </span>
                          </td>
                          <td className="px-4 py-2 text-end">
                            <Money amount={x.total} currency={cur} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {pages > 1 && (
                  <div className="flex items-center justify-between border-t border-line px-4 py-2 text-sm">
                    <span className="text-ink-3">
                      صفحة <bdi>{page}</bdi> من <bdi>{pages}</bdi>
                    </span>
                    <div className="flex gap-2">
                      <Button className="px-2.5 py-1" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                        السابقة
                      </Button>
                      <Button className="px-2.5 py-1" disabled={page >= pages} onClick={() => setPage(page + 1)}>
                        اللي بعدها
                      </Button>
                    </div>
                  </div>
                )}
              </Panel>
              <p className="text-xs text-ink-3">
                الطلبات الملغية مش محسوبة (فواتيرها اتلغت). النسبة من سعر التحاليل قبل الخصم، من غير رسوم الزيارة المنزلية اللي مبيتعملهاش خصم.
              </p>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

function Kpi({ label, amount, orders, cur, strong }: { label: string; amount: string; orders: number; cur: string; strong?: boolean }) {
  return (
    <div className={`rounded-md border px-4 py-3 ${strong ? "border-cobalt/40 bg-cobalt/5" : "border-line bg-paper"}`}>
      <p className="text-xs text-ink-2">{label}</p>
      <p className="mt-1 text-lg font-bold">
        <Money amount={amount} currency={cur} />
      </p>
      <p className="text-xs text-ink-3">{orders === 0 ? "مفيش طلبات" : orderCount(orders)}</p>
    </div>
  );
}
