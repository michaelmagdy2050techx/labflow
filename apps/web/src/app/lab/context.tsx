"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createContext, useContext } from "react";
import { ApiError, createApi } from "@/lib/api";
import type { LabContext } from "./model";

/** Lab staff calls: the staff refresh cookie is rotated on a 401. */
export const labApi = createApi("/v1/auth/staff/refresh");

export const LabCtx = createContext<LabContext | null>(null);

/** The signed-in staff member, their lab and access. Only inside the authenticated shell. */
export function useLab(): LabContext {
  const c = useContext(LabCtx);
  if (!c) throw new Error("useLab outside the lab shell");
  return c;
}

export const errorText = (e: unknown) => (e instanceof ApiError ? e.message : "حصلت مشكلة. جرب تاني.");

/** Mutation that refreshes every lab view an admin action can change (and the access context). */
export function useLabMutation<V, R = unknown>(fn: (v: V) => Promise<R>, after?: (r: R) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: async (r) => {
      await Promise.all(["context", "branches", "staff", "roles", "subscription", "patients", "patient", "catalog", "orders", "order", "cash", "refunds", "billing-settings", "specimens", "results", "worklist", "report", "rejection-reasons", "patient-notices", "access-code", "finance", "expenses", "expense-categories", "suppliers", "supplier", "inventory", "inventory-item", "inventory-items", "inventory-alerts", "purchase-orders", "purchase-order", "appointments", "availability", "booking-hours", "zones", "collectors", "dispatch", "my-visits", "visit-events", "online-settings", "portal-links", "doctors", "doctor", "referrals", "doctor-contracts", "doctor-contract", "doctor-payments", "discounts", "privacy-policy", "label-settings", "critical-results", "critical-summary", "critical-settings", "branding", "public-lab"].map((k) => qc.invalidateQueries({ queryKey: [k] })));
      after?.(r);
    },
  });
}
