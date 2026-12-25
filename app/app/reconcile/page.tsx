import type { Metadata } from "next";
import { requireTenant } from "@/lib/db/context";
import { createClient } from "@/lib/supabase/server";
import { ReconcileView, type InboxItem } from "./ReconcileView";
import { freeMatchesLeft } from "@/lib/db/free-matches";
import { inboxAddress } from "@/lib/inbox";
import type { StatementLine } from "@/lib/statements";

export const metadata: Metadata = { title: "Match payments" };

export default async function ReconcilePage({ searchParams }: { searchParams: Promise<{ inbox?: string }> }) {
  const sp = await searchParams;
  const { tenantId } = await requireTenant();
  const supabase = await createClient();
  const { data: t } = await supabase.from("tenants").select("currency, plan").eq("id", tenantId).maybeSingle();
  const freeLeft = await freeMatchesLeft(supabase, tenantId);
  if (freeLeft !== null) {
    const { count } = await supabase.from("invoices").select("id", { count: "exact", head: true }).eq("tenant_id", tenantId).eq("status", "unpaid");
    return <ReconcileView homeCurrency={t?.currency || "ZAR"} openCount={count ?? 0} freeLeft={freeLeft} />;
  }
  const [{ count }, { data: tok }, { data: items }] = await Promise.all([
    supabase.from("invoices").select("id", { count: "exact", head: true }).eq("tenant_id", tenantId).eq("status", "unpaid"),
    supabase.from("tenants").select("inbox_token").eq("id", tenantId).maybeSingle(),
    supabase.from("statement_inbox").select("id, received_at, filename, source, status, line_count, match_count, error")
      .eq("tenant_id", tenantId).in("status", ["ready", "failed"]).order("received_at", { ascending: false }).limit(8),
  ]);
  // A forwarded statement opened from its email link.
  let inbox: { id: string; filename: string; source: string; lines: StatementLine[] } | null = null;
  if (sp.inbox && /^[0-9a-f-]{36}$/i.test(sp.inbox)) {
    const { data } = await supabase.from("statement_inbox").select("id, filename, source, status, lines")
      .eq("tenant_id", tenantId).eq("id", sp.inbox).maybeSingle();
    if (data && data.status === "ready" && Array.isArray(data.lines)) {
      inbox = { id: data.id, filename: data.filename || "forwarded statement", source: data.source || "bank", lines: data.lines as StatementLine[] };
    }
  }
  return (
    <ReconcileView key={inbox?.id || "upload"} homeCurrency={t?.currency || "ZAR"} openCount={count ?? 0}
      inbox={inbox} address={inboxAddress((tok as { inbox_token?: string } | null)?.inbox_token)}
      items={(items ?? []) as InboxItem[]} inboxMissing={!!sp.inbox && !inbox} />
  );
}
