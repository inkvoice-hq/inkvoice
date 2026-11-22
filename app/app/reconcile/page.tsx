import type { Metadata } from "next";
import { requireTenant } from "@/lib/db/context";
import { createClient } from "@/lib/supabase/server";
import { ReconcileView, type InboxItem } from "./ReconcileView";
import { ProGate } from "@/components/ProGate";
import { MatchDemo } from "@/components/MatchDemo";
import { getRegion } from "@/lib/region";
import { isPaidPlan } from "@/lib/plans";
import { inboxAddress } from "@/lib/inbox";
import type { StatementLine } from "@/lib/statements";

export const metadata: Metadata = { title: "Match payments" };

export default async function ReconcilePage({ searchParams }: { searchParams: Promise<{ inbox?: string }> }) {
  const sp = await searchParams;
  const { tenantId } = await requireTenant();
  const supabase = await createClient();
  const { data: t } = await supabase.from("tenants").select("currency, plan").eq("id", tenantId).maybeSingle();
  if (!isPaidPlan(t?.plan)) {
    const { isZA } = await getRegion();
    return (
      <>
        <div style={{ position: "sticky", top: 0, zIndex: 40, background: "rgba(10,10,13,0.85)", borderBottom: "1px solid var(--border)", padding: "0 32px", height: 60, display: "flex", alignItems: "center" }}>
          <div style={{ fontSize: 18, fontWeight: 700 }}>Match payments</div>
        </div>
        <div style={{ padding: 32 }}>
          <ProGate title="Match payments from your statements"
            points={[
              "Upload a Wise, Payoneer, PayPal, FNB, Capitec or other bank statement",
              "Each payment is matched to its invoice, with the reason shown",
              "Fees and the amount that landed are recorded for you",
              "Or just forward the statement to your private Zarbill email address",
              "Re-uploading the same statement never doubles anything up",
            ]}>
            Stop cross-checking statements against invoices by hand. Zarbill reads your statement,
            finds the client payments and marks the right invoices paid, after you confirm.
          </ProGate>
          <h3 style={{ fontSize: 15, fontWeight: 700, margin: "28px 0 12px" }}>See how it works</h3>
          <div style={{ maxWidth: 760 }}><MatchDemo isZA={isZA} /></div>
        </div>
      </>
    );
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
