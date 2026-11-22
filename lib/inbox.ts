// lib/inbox.ts
// -----------------------------------------------------------------------------
// Statements forwarded by email. Each Pro workspace gets a private address
// (stm-<token>@<INBOUND_EMAIL_DOMAIN>). Resend receives the email and calls
// app/api/inbound/route.ts, which hands it to processInboundEmail() below:
//
//   1. find the workspace from the address
//   2. read each CSV or PDF attachment into statement lines
//   3. save them to statement_inbox and work out the matches
//   4. email the owner: "7 payments found, 5 clear matches. Review →"
//
// Nothing is recorded as paid here. The owner opens the link, checks the
// matches on the usual screen and confirms, exactly like an upload.
// Server-only (uses the service-role client).
// -----------------------------------------------------------------------------
/* eslint-disable @typescript-eslint/no-explicit-any */
import { Resend } from "resend";
import { createAdminClient } from "@/lib/supabase/admin";
import { isPaidPlan } from "@/lib/plans";
import { readStatement, normaliseLines, type StatementLine } from "@/lib/statements";
import { readPdfStatement } from "@/lib/statement-pdf";
import { buildPrepared, summarise, SOURCE_LABEL } from "@/lib/db/reconcile-core";

export const INBOX_PREFIX = "stm-";
const MAX_FILES = 5;
const MAX_CSV_BYTES = 8 * 1024 * 1024;
const DAILY_LIMIT = 30;

export function inboxDomain(): string | null {
  const d = (process.env.INBOUND_EMAIL_DOMAIN || "").trim().toLowerCase();
  return d && /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d) ? d : null;
}

export function inboxAddress(token: string | null | undefined): string | null {
  const d = inboxDomain();
  return d && token ? `${INBOX_PREFIX}${token}@${d}` : null;
}

/** The workspace token in an address like "Zarbill <stm-ab12cd34ef56ab78@in.zarbill.com>". */
export function tokenFromAddress(addr: string): string | null {
  const m = String(addr || "").toLowerCase().match(/stm-([a-z0-9]{8,40})@([a-z0-9.-]+)/);
  if (!m) return null;
  const d = inboxDomain();
  return !d || m[2] === d ? m[1] : null;
}

/** Guess the provider from the sender, subject and file name. */
export function guessSource(...hints: (string | null | undefined)[]): string {
  const h = hints.filter(Boolean).join(" ").toLowerCase();
  if (h.includes("payoneer")) return "payoneer";
  if (h.includes("wise") || h.includes("transferwise")) return "wise";
  if (h.includes("paypal")) return "paypal";
  if (h.includes("grey")) return "grey";
  if (h.includes("fnb") || h.includes("firstnational") || h.includes("first national")) return "fnb";
  if (h.includes("capitec")) return "capitec";
  return "bank";
}

export type ReadResult = { source: string; lines: StatementLine[]; skipped: number };

/** CSV text → statement lines, with automatic column detection. */
export function readCsvAttachment(text: string, home: string, hint: string): ReadResult {
  const st = readStatement(text, "auto", home);
  if (!st) throw new Error("The file has no rows.");
  const m = st.mapping;
  if (m.date === undefined || (m.amount === undefined && m.money_in === undefined)) {
    throw new Error("Couldn't find the date and amount columns. Upload it on the Match payments page to choose them.");
  }
  // A plain "bank" layout may really be Payoneer/FNB etc.: use the email's hints for the label.
  const source = st.source === "bank" ? guessSource(hint) : st.source;
  const { lines, skipped } = normaliseLines(st, m, {
    amountIsNet: st.amountIsNet,
    currency: m.currency !== undefined ? st.defaultCurrency : (["fnb", "capitec", "bank"].includes(source) ? home : st.defaultCurrency),
    homeCurrency: home, dateOrder: "auto",
  });
  return { source, lines, skipped: skipped.length };
}

type Attachment = { id: string; filename?: string | null; content_type?: string; size?: number; download_url: string };

export type InboundEvent = {
  email_id: string; from: string; to?: string[]; cc?: string[]; received_for?: string[]; subject?: string;
};

/** Handle one received email. Returns a short status for logs. */
export async function processInboundEmail(ev: InboundEvent): Promise<string> {
  const admin = createAdminClient();
  const key = process.env.RESEND_API_KEY;
  if (!key) return "no RESEND_API_KEY";
  const resend = new Resend(key);

  const token = [...(ev.received_for ?? []), ...(ev.to ?? []), ...(ev.cc ?? [])].map(tokenFromAddress).find(Boolean);
  if (!token) return "no workspace address";
  const { data: tenant } = await admin.from("tenants").select("id, name, plan, currency, email").eq("inbox_token", token).maybeSingle();
  if (!tenant) return "unknown address";

  const home = tenant.currency || "ZAR";
  const owners = await ownerEmails(admin, tenant.id, tenant.email);

  // Never let one address run up costs: cap emails per day.
  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const { count } = await admin.from("statement_inbox").select("id", { count: "exact", head: true })
    .eq("tenant_id", tenant.id).gte("received_at", since);
  if ((count ?? 0) >= DAILY_LIMIT) return "daily limit";

  const save = async (row: Record<string, unknown>) => {
    const { data, error } = await admin.from("statement_inbox").insert({
      tenant_id: tenant.id, email_id: ev.email_id, from_email: String(ev.from || "").slice(0, 200),
      subject: String(ev.subject || "").slice(0, 300), ...row,
    }).select("id").maybeSingle();
    if (error?.code === "23505") return null; // this email+file was already processed (webhook retry)
    if (error) throw new Error(error.message);
    return data?.id as string;
  };

  if (!isPaidPlan(tenant.plan)) {
    const id = await save({ filename: "-", status: "failed", error: "Forwarding statements is part of Zarbill Pro." });
    if (id) await notify(resend, owners, "Your statement wasn't read: Pro needed",
      `<p>We received a statement at your Zarbill forwarding address, but reading statements is part of Zarbill Pro.</p>
       <p><a href="https://zarbill.com/app/upgrade">Upgrade to Pro</a> and forward it again.</p>`);
    return "not pro";
  }

  const { data: list } = await resend.emails.receiving.attachments.list({ emailId: ev.email_id });
  const files = ((list?.data ?? []) as Attachment[])
    .filter((a) => /\.(csv|pdf)$/i.test(a.filename || "") || /csv|pdf/i.test(a.content_type || ""))
    .slice(0, MAX_FILES);

  if (files.length === 0) {
    const id = await save({ filename: "-", status: "failed", error: "No CSV or PDF statement was attached." });
    if (id) await notify(resend, owners, "No statement found in your email",
      `<p>We got your email "${esc(ev.subject || "")}" but there was no CSV or PDF statement attached.</p>
       <p>Attach the statement file itself (not a link) and send it again.</p>`);
    return "no attachment";
  }

  const results: string[] = [];
  for (const a of files) {
    const name = (a.filename || "statement").slice(0, 200);
    const hint = [ev.from, ev.subject, name].join(" ");
    try {
      if ((a.size ?? 0) > MAX_CSV_BYTES) throw new Error("The file is over 8 MB. Send a shorter date range.");
      const res = await fetch(a.download_url, { signal: AbortSignal.timeout(20000) });
      if (!res.ok) throw new Error("Couldn't download the attachment.");
      const bytes = new Uint8Array(await res.arrayBuffer());
      const isPdf = /\.pdf$/i.test(name) || /pdf/i.test(a.content_type || "") || new TextDecoder("latin1").decode(bytes.subarray(0, 5)) === "%PDF-";

      let read: ReadResult;
      if (isPdf) {
        const pdf = await readPdfStatement(bytes, home);
        read = { source: guessSource(pdf.provider, hint), lines: pdf.lines, skipped: 0 };
      } else {
        read = readCsvAttachment(new TextDecoder("utf-8").decode(bytes), home, hint);
      }
      if (read.lines.length === 0) throw new Error("No incoming payments were found in this file.");

      const prep = await buildPrepared(admin, tenant.id, read.lines, read.source);
      const s = summarise(prep);
      const id = await save({
        filename: name, source: read.source, status: "ready", lines: read.lines,
        line_count: read.lines.length, match_count: s.clear + s.toCheck,
      });
      if (!id) { results.push(name + ": already processed"); continue; }
      const label = SOURCE_LABEL[read.source] || "bank";
      await notify(resend, owners, `${label} statement read: ${s.clear + s.toCheck} of ${s.payments} payment${s.payments === 1 ? "" : "s"} matched`,
        `<p>Your ${esc(label)} statement <b>${esc(name)}</b> is ready to review.</p>
         <ul>
           <li><b>${s.payments}</b> incoming payment${s.payments === 1 ? "" : "s"}</li>
           <li><b>${s.clear}</b> clear match${s.clear === 1 ? "" : "es"}${s.toCheck ? `, <b>${s.toCheck}</b> to check` : ""}</li>
           ${s.duplicates ? `<li>${s.duplicates} already recorded earlier (skipped)</li>` : ""}
         </ul>
         <p>Nothing has been marked paid yet. Check the matches and confirm with one click:</p>
         <p><a href="https://zarbill.com/app/reconcile?inbox=${id}" style="display:inline-block;background:#111;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">Review matches</a></p>`);
      results.push(name + ": ready");
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : "Couldn't read this file.";
      const id = await save({ filename: name, status: "failed", error: msg.slice(0, 500) }).catch(() => null);
      if (id) await notify(resend, owners, "We couldn't read your statement",
        `<p>We received <b>${esc(name)}</b> but couldn't read it:</p><p>${esc(msg)}</p>
         <p>You can also upload it on the <a href="https://zarbill.com/app/reconcile">Match payments</a> page.</p>`);
      results.push(name + ": failed");
    }
  }
  return results.join("; ");
}

async function ownerEmails(admin: ReturnType<typeof createAdminClient>, tenantId: string, fallback: string | null): Promise<string[]> {
  const { data: ms } = await admin.from("memberships").select("user_id").eq("tenant_id", tenantId).limit(5);
  const out = new Set<string>();
  for (const m of ms ?? []) {
    const { data } = await admin.auth.admin.getUserById((m as any).user_id);
    if (data?.user?.email) out.add(data.user.email);
  }
  if (out.size === 0 && fallback) out.add(fallback);
  return Array.from(out);
}

const esc = (s: string) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));

async function notify(resend: Resend, to: string[], subject: string, body: string) {
  if (to.length === 0) return;
  try {
    await resend.emails.send({
      from: "Zarbill <support@zarbill.com>",
      to,
      subject,
      html: `<div style="font-family:Helvetica,Arial,sans-serif;max-width:520px;color:#111;line-height:1.6">${body}
        <p style="color:#888;font-size:12px;margin-top:24px">You're getting this because a statement was sent to your private Zarbill forwarding address.
        You can change the address on the Match payments page.</p></div>`,
    });
  } catch { /* a notice should never break processing */ }
}
