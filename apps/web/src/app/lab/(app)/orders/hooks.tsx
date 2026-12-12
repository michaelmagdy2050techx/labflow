"use client";

import { useQuery } from "@tanstack/react-query";
import { labApi } from "../../context";

export const useBillingSettings = () =>
  useQuery({ queryKey: ["billing-settings"], queryFn: () => labApi.get<{ discountLimitPercent: string }>("/v1/settings/billing") });

export interface PriceList {
  tests: { id: string; code: string; nameAr: string; nameEn: string; price: string; branchPrice: boolean }[];
  packages: { id: string; code: string; nameAr: string; nameEn: string; type: string; price: string }[];
}
export interface Quote {
  lines: { kind: "TEST" | "PACKAGE"; testId: string | null; packageId: string | null; nameAr: string; nameEn: string; unitPrice: string; tests: number }[];
  subtotal: string;
  discountTotal: string;
  /** home-visit fee when the order is registered from a home collection booking */
  travelFee?: string;
  total: string;
}
