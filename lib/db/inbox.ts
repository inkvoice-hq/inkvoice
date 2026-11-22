"use server";
// lib/db/inbox.ts — the signed-in user's side of forwarded statements.
import { attempt, type Result } from "@/lib/result";
import { createClient } from "@/lib/supabase/server";
import { requireTenant } from "@/lib/db/context";

/** Mark a forwarded statement as done (after its payments were recorded) or dismissed. */
async function closeImpl(id: string, status: "applied" | "dismissed"): Promise<void> {
  const { tenantId } = await requireTenant();
  const supabase = await createClient();
  const { error } = await supabase.from("statement_inbox")
    .update({ status, applied_at: new Date().toISOString(), lines: null })
    .eq("tenant_id", tenantId).eq("id", id);
  if (error) throw new Error(error.message);
}

/** Give the workspace a new forwarding address (the old one stops working). */
async function newAddressImpl(): Promise<void> {
  const { tenantId } = await requireTenant();
  const supabase = await createClient();
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  const token = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  const { error } = await supabase.from("tenants").update({ inbox_token: token }).eq("id", tenantId);
  if (error) throw new Error(error.message);
}

export async function closeInboxItem(id: string, status: "applied" | "dismissed"): Promise<Result<void>> {
  return attempt(() => closeImpl(id, status === "applied" ? "applied" : "dismissed"));
}
export async function newInboxAddress(): Promise<Result<void>> {
  return attempt(newAddressImpl);
}
