"use server";
// lib/db/reconcile.ts — statement matching: suggest matches, then record the
// ones the user confirms as payments (with fees and landed amounts).
// Checking a statement is free for everyone. Recording is unlimited on Pro; a
// Free account can record its first FREE_MATCHES payments to try it out.
import { freeMatchesLeft } from "@/lib/db/free-matches";
import { attempt, type Result } from "@/lib/result";
import { createClient } from "@/lib/supabase/server";
import { requireTenant } from "@/lib/db/context";
import { recalcInvoice } from "@/lib/db/ledger";
import { round2 } from "@/lib/format";
import { buildPrepared, SOURCES, SOURCE_LABEL as LABEL, type Prepared } from "@/lib/db/reconcile-core";
import type { StatementLine } from "@/lib/statements";

export type { Prepared } from "@/lib/db/reconcile-core";

async function prepareImpl(lines: StatementLine[], source: string): Promise<Prepared> {
  const { tenantId } = await requireTenant();
  const supabase = await createClient();
  return buildPrepared(supabase, tenantId, lines, source);
}

export type ApplyItem = {
  invoiceId: string; amount: number; fee: number; home: number; estimated: boolean;
  date: string | null; sourceRef: string; payer: string; reference: string;
};

async function applyImpl(source: string, items: ApplyItem[]): Promise<{ created: number; duplicates: number; errors: string[] }> {
  const { tenantId } = await requireTenant();
  const supabase = await createClient();
  items = Array.isArray(items) ? items.slice(0, 500) : [];
  const left = await freeMatchesLeft(supabase, tenantId);
  if (left !== null && items.length > left) {
    throw new Error(left === 0
      ? "You've used your free matched payments. Upgrade to Pro to keep going."
      : `Your free plan can record ${left} more matched payment${left === 1 ? "" : "s"}. Untick some, or upgrade to Pro to record them all.`);
  }
  if (!SOURCES.includes(source)) source = "bank";
  const out = { created: 0, duplicates: 0, errors: [] as string[] };
  const touched = new Set<string>();
  const today = new Date().toISOString().slice(0, 10);

  for (const it of items) {
    const { data: inv } = await supabase.from("invoices").select("id, number, total, amount_paid, status")
      .eq("tenant_id", tenantId).eq("id", it.invoiceId).maybeSingle();
    if (!inv) { out.errors.push("Invoice not found"); continue; }
    const amount = round2(Number(it.amount) || 0);
    const bal = round2(Number(inv.total) - Number(inv.amount_paid || 0));
    if (amount <= 0) { out.errors.push(`${inv.number}: amount must be more than 0`); continue; }
    if (amount > bal + 0.01) { out.errors.push(`${inv.number}: ${amount.toFixed(2)} is more than the ${bal.toFixed(2)} still owed`); continue; }

    const note = [it.payer, it.reference].filter(Boolean).join(" · ").slice(0, 300) || null;
    const { error } = await supabase.from("payments").insert({
      tenant_id: tenantId, invoice_id: inv.id, amount,
      paid_on: it.date && /^\d{4}-\d{2}-\d{2}$/.test(it.date) ? it.date : today,
      method: LABEL[source], note,
      home_amount: round2(Math.max(0, Number(it.home) || 0)),
      fee: round2(Math.max(0, Number(it.fee) || 0)),
      home_estimated: !!it.estimated,
      source, source_ref: String(it.sourceRef || "").slice(0, 200) || null,
    });
    if (error) {
      if (error.code === "23505") out.duplicates++;
      else out.errors.push(`${inv.number}: ${error.message}`);
      continue;
    }
    out.created++;
    touched.add(inv.id);
  }
  for (const id of touched) await recalcInvoice(supabase, tenantId, id);
  return out;
}

export async function prepareMatches(lines: StatementLine[], source: string): Promise<Result<Prepared>> {
  return attempt(() => prepareImpl(lines, source));
}
export async function applyMatches(source: string, items: ApplyItem[]): Promise<Result<{ created: number; duplicates: number; errors: string[] }>> {
  return attempt(() => applyImpl(source, items));
}
