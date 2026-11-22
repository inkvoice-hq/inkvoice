// lib/db/taxpack.ts — loads the rows the Tax pack needs (plain module, server-only).
/* eslint-disable @typescript-eslint/no-explicit-any */
import type { SupabaseClient } from "@supabase/supabase-js";
import { buildTaxPack, saTaxYear } from "@/lib/taxpack";

export type Period = { from: string; to: string; label: string };

const iso = (v: string | null | undefined) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);

/** Ready-made periods: SA tax years for rand accounts, calendar years otherwise. */
export function periodPresets(home: string, today: string): Period[] {
  if (home === "ZAR") {
    const cur = saTaxYear(today), prev = saTaxYear(today, 1);
    const firstHalfEnd = cur.from.slice(0, 4) + "-08-31";
    const out: Period[] = [
      { from: cur.from, to: today < cur.to ? today : cur.to, label: `This tax year so far (${cur.label})` },
      { from: prev.from, to: prev.to, label: `Last tax year (${prev.label})` },
    ];
    if (today > firstHalfEnd) out.push({ from: cur.from, to: firstHalfEnd, label: "First provisional period (Mar to Aug)" });
    return out;
  }
  const y = Number(today.slice(0, 4));
  return [
    { from: `${y}-01-01`, to: today, label: `${y} so far` },
    { from: `${y - 1}-01-01`, to: `${y - 1}-12-31`, label: `${y - 1}` },
  ];
}

/** Clean up a requested period; falls back to the first preset. Max 3 years. */
export function resolvePeriod(home: string, today: string, from?: string | null, to?: string | null): Period {
  const f = iso(from), t = iso(to);
  if (f && t && f <= t) {
    const maxFrom = `${Number(t.slice(0, 4)) - 3}${t.slice(4)}`;
    const preset = periodPresets(home, today).find((p) => p.from === f && p.to === t);
    return { from: f < maxFrom ? maxFrom : f, to: t, label: preset?.label || "Custom period" };
  }
  return periodPresets(home, today)[0];
}

export async function loadTaxPack(supabase: SupabaseClient, tenantId: string, from: string, to: string, today: string) {
  const [t, c, inv, pay] = await Promise.all([
    supabase.from("tenants").select("*").eq("id", tenantId).maybeSingle(),
    supabase.from("clients").select("id, name, email").eq("tenant_id", tenantId),
    supabase.from("invoices").select("*").eq("tenant_id", tenantId),
    supabase.from("payments").select("*").eq("tenant_id", tenantId).lte("paid_on", to),
  ]);
  const failed = [t, c, inv, pay].find((r) => r.error);
  if (failed?.error) throw new Error(failed.error.message);
  return buildTaxPack({
    tenant: t.data ?? {}, clients: c.data ?? [], invoices: (inv.data ?? []) as any[], payments: (pay.data ?? []) as any[],
    from, to, today,
  });
}
