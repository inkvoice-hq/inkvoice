// app/api/inbound/route.ts
// Resend calls this when an email arrives at a forwarding address
// (event "email.received"). The request is signed; anything that fails the
// signature check is rejected. See lib/inbox.ts for what happens next.
import { Resend } from "resend";
import { processInboundEmail, type InboundEvent } from "@/lib/inbox";

export const dynamic = "force-dynamic";
export const maxDuration = 60; // reading a PDF statement can take a while

export async function POST(req: Request) {
  const secret = process.env.RESEND_INBOUND_WEBHOOK_SECRET;
  if (!secret) return new Response("Inbound email is not configured", { status: 503 });

  const payload = await req.text();
  const h = req.headers;
  let event: { type?: string; data?: InboundEvent };
  try {
    event = new Resend(process.env.RESEND_API_KEY || "re_unused").webhooks.verify({
      payload,
      headers: {
        id: h.get("svix-id") || h.get("webhook-id") || "",
        timestamp: h.get("svix-timestamp") || h.get("webhook-timestamp") || "",
        signature: h.get("svix-signature") || h.get("webhook-signature") || "",
      },
      webhookSecret: secret,
    }) as unknown as { type?: string; data?: InboundEvent };
  } catch {
    return new Response("Invalid signature", { status: 401 });
  }

  if (event?.type !== "email.received" || !event.data?.email_id) return Response.json({ ok: true, ignored: true });
  try {
    const status = await processInboundEmail(event.data);
    return Response.json({ ok: true, status });
  } catch (e: unknown) {
    // 500 makes Resend retry later; processing is safe to repeat.
    console.error("inbound email failed", e);
    return new Response("Processing failed", { status: 500 });
  }
}
