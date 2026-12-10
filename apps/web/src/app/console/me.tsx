"use client";

import { createContext, useContext } from "react";
import type { Me } from "./model";

export const MeContext = createContext<Me | null>(null);

/** The signed-in console user. Only available inside the authenticated shell. */
export function useMe(): Me {
  const me = useContext(MeContext);
  if (!me) throw new Error("useMe outside console shell");
  return me;
}

/** Mirrors @RequirePlatformRoles on the API; the API still enforces it. */
export const canManage = (me: Me) => me.role === "SUPER_ADMIN";
export const canBill = (me: Me) => me.role === "SUPER_ADMIN" || me.role === "BILLING";
