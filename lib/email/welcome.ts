import { Resend } from "resend";
import { createClient } from "@/lib/supabase/server";
import { FREE_MATCHES } from "@/lib/plans";

// Sends one short, personal welcome per new workspace. Never blocks the app.
export async function sendWelcomeEmail(tenantId: string, to: string | null) {
  if (!to) return;
  try {
    const supabase = await createClient();
    const { data } = await supabase
      .from("tenants").select("welcome_sent, name").eq("id", tenantId).maybeSingle();
    const row = data as { welcome_sent?: boolean; name?: string | null } | null;
    if (!row || row.welcome_sent) return;

    // Flag first so a slow page load can't trigger two sends.
    await supabase.from("tenants").update({ welcome_sent: true } as any).eq("id", tenantId);

    const key = process.env.RESEND_API_KEY;
    if (!key) return;

    const html =
      '<div style="font-family:Helvetica,Arial,sans-serif;max-width:520px;color:#111;line-height:1.6">' +
      "<p>Hi,</p>" +
      "<p>Thank you for creating an account. I built Zarbill in Cape Town, and I'd genuinely like to know " +
      "what brought you here. What are you using to invoice at the moment, and what annoys you about it?</p>" +
      "<p>Just reply to this email. It comes straight to me, not a support queue.</p>" +
      "<p>Two good places to start:</p>" +
      "<ul>" +
      '<li><a href="https://zarbill.com/app/clients">Add your first client</a>, then send them an invoice. Invoicing is free, with no limits.</li>' +
      '<li><a href="https://zarbill.com/app/reconcile">Match a statement</a> from Payoneer, Wise, PayPal or your bank to your invoices. ' +
      `Your first ${FREE_MATCHES} matched payments are free.</li>` +
      "</ul>" +
      '<p>Want to look around first? Try the <a href="https://zarbill.com/demo">live demo</a>.</p>' +
      "<p>Zarbill</p></div>";

    const resend = new Resend(key);
    await resend.emails.send({
      from: "Zarbill <support@zarbill.com>",
      replyTo: "support@zarbill.com",
      to,
      subject: "Welcome to Zarbill: one quick question",
      text:
        "Hi,\n\nThank you for creating an account. I built Zarbill in Cape Town, and I'd genuinely like to know " +
        "what brought you here. What are you using to invoice at the moment, and what annoys you about it?\n\n" +
        "Just reply to this email. It comes straight to me, not a support queue.\n\n" +
        "Two good places to start:\n\n" +
        "- Add your first client, then send them an invoice. Invoicing is free, with no limits. https://zarbill.com/app/clients\n" +
        "- Match a statement from Payoneer, Wise, PayPal or your bank to your invoices. " +
        `Your first ${FREE_MATCHES} matched payments are free. https://zarbill.com/app/reconcile\n\n` +
        "Want to look around first? Try the live demo: https://zarbill.com/demo\n\nZarbill",
      html,
    });
  } catch {
    // A welcome email should never break someone's first visit.
  }
}
