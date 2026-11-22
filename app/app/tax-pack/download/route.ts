// app/app/tax-pack/download/route.ts — the Tax pack .zip for one period (Pro).
import { createClient } from "@/lib/supabase/server";
import { requireTenant } from "@/lib/db/context";
import { isPaidPlan } from "@/lib/plans";
import { loadTaxPack, resolvePeriod } from "@/lib/db/taxpack";
import { makeZip } from "@/lib/zip";
import { todayISO } from "@/lib/format";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const { tenantId } = await requireTenant();
  const supabase = await createClient();
  const { data: t } = await supabase.from("tenants").select("plan, currency").eq("id", tenantId).maybeSingle();
  if (!isPaidPlan(t?.plan)) return new Response("The Tax pack is part of Zarbill Pro.", { status: 402 });

  const q = new URL(req.url).searchParams;
  const today = todayISO();
  const period = resolvePeriod(t?.currency || "ZAR", today, q.get("from"), q.get("to"));
  try {
    const { files } = await loadTaxPack(supabase, tenantId, period.from, period.to, today);
    return new Response(makeZip(files) as unknown as BodyInit, {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="zarbill-tax-pack-${period.from}-to-${period.to}.zip"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (e: unknown) {
    return new Response("Tax pack failed: " + (e instanceof Error ? e.message : "unknown error"), { status: 500 });
  }
}
