// lib/db/free-matches.ts
// How many more matched payments a Free account can record (null = no limit).
// Plain module, server-only. Counts payments that came from a statement, so
// payments typed in by hand never use up the allowance.
import type { SupabaseClient } from "@supabase/supabase-js";
import { FREE_MATCHES, isPaidPlan } from "@/lib/plans";

export async function freeMatchesLeft(supabase: SupabaseClient, tenantId: string): Promise<number | null> {
  const { data, error } = await supabase.from("tenants").select("plan").eq("id", tenantId).maybeSingle();
  if (error) throw new Error(error.message);
  if (isPaidPlan(data?.plan)) return null;
  const { count, error: e2 } = await supabase.from("payments").select("id", { count: "exact", head: true })
    .eq("tenant_id", tenantId).not("source_ref", "is", null);
  if (e2) throw new Error(e2.message);
  return Math.max(0, FREE_MATCHES - (count ?? 0));
}
