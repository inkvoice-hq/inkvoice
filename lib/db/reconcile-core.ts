// lib/db/reconcile-core.ts
// -----------------------------------------------------------------------------
// The matching step shared by the Match payments page and statements forwarded
// by email. Plain module (NOT "use server"): it takes a tenant id, so it must
// only be called from trusted server code that has already checked who's asking.
// -----------------------------------------------------------------------------
/* eslint-disable @typescript-eslint/no-explicit-any */
import type { SupabaseClient } from "@supabase/supabase-js";
import { balanceDue, curOf } from "@/lib/format";
import { fxRate } from "@/lib/fx";
import { matchStatement, confidence, type OpenInvoice, type Suggestion } from "@/lib/reconcile";
import type { StatementLine } from "@/lib/statements";

export const SOURCES = ["wise", "paypal", "payoneer", "grey", "fnb", "capitec", "bank"];
export const SOURCE_LABEL: Record<string, string> = { wise: "Wise", paypal: "PayPal", payoneer: "Payoneer", grey: "Grey", fnb: "FNB", capitec: "Capitec", bank: "Bank" };

export type Prepared = {
  home: string;
  invoices: OpenInvoice[];
  rates: Record<string, number>;
  rows: Suggestion[];
};

export async function buildPrepared(supabase: SupabaseClient, tenantId: string, lines: StatementLine[], source: string): Promise<Prepared> {
  if (!SOURCES.includes(source)) source = "bank";
  lines = (Array.isArray(lines) ? lines : []).slice(0, 2000);

  const [{ data: t }, { data: inv }, { data: clients }, { data: existing }] = await Promise.all([
    supabase.from("tenants").select("currency").eq("id", tenantId).maybeSingle(),
    supabase.from("invoices").select("id, number, issue_date, currency, total, amount_paid, status, fx_rate, client_id, disputed_at")
      .eq("tenant_id", tenantId).in("status", ["unpaid"]),
    supabase.from("clients").select("id, name, contact, email").eq("tenant_id", tenantId),
    supabase.from("payments").select("source_ref").eq("tenant_id", tenantId).eq("source", source).not("source_ref", "is", null),
  ]);
  const home = t?.currency || "ZAR";
  const cmap = new Map((clients ?? []).map((c: any) => [c.id, c]));
  const invoices: OpenInvoice[] = (inv ?? [])
    .map((i: any) => {
      const c: any = i.client_id ? cmap.get(i.client_id) : null;
      return {
        id: i.id, number: i.number, issue_date: i.issue_date, currency: curOf(i, home),
        total: Number(i.total), balance: balanceDue(i), fx_rate: i.fx_rate,
        client_id: i.client_id, client_name: c?.name || "", client_contact: c?.contact || "", client_email: c?.email || "",
        disputed: !!i.disputed_at,
      };
    })
    .filter((i) => i.balance > 0);

  // Rates for any statement currency that's neither home nor an invoice currency.
  const rates: Record<string, number> = {};
  const curs = new Set(lines.map((l) => l.currency));
  for (const from of curs) {
    for (const to of new Set([home, ...invoices.map((i) => i.currency)])) {
      if (from === to) continue;
      const r = await fxRate(from, to);
      if (r) rates[from + ">" + to] = r;
    }
  }

  const seen = new Set<string>((existing ?? []).map((p: any) => p.source_ref));
  const rows = matchStatement(lines, invoices, home, seen);
  return { home, invoices, rates, rows };
}

/** Counts for a one-line summary ("7 payments, 5 clear matches"). */
export function summarise(p: Prepared) {
  // A payment divided over several invoices still counts as one payment.
  const all = p.rows.filter((r) => !r.line.split || r.line.split.part === 1);
  const fresh = all.filter((r) => !r.duplicate);
  return {
    payments: fresh.length,
    clear: fresh.filter((r) => r.chosen && confidence(r.chosen.score) === "high").length,
    toCheck: fresh.filter((r) => r.chosen && confidence(r.chosen.score) !== "high").length,
    duplicates: all.length - fresh.length,
  };
}
