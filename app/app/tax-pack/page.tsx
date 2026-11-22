// app/app/tax-pack/page.tsx — pick a period, preview the totals, download the pack.
import type { Metadata } from "next";
import Link from "next/link";
import { requireTenant } from "@/lib/db/context";
import { createClient } from "@/lib/supabase/server";
import { isPaidPlan } from "@/lib/plans";
import { money, todayISO } from "@/lib/format";
import { ProGate } from "@/components/ProGate";
import { loadTaxPack, periodPresets, resolvePeriod } from "@/lib/db/taxpack";

export const metadata: Metadata = { title: "Tax pack" };

const dmy = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

export default async function TaxPackPage({ searchParams }: { searchParams: Promise<{ from?: string; to?: string }> }) {
  const sp = await searchParams;
  const { tenantId } = await requireTenant();
  const supabase = await createClient();
  const { data: t } = await supabase.from("tenants").select("plan, currency").eq("id", tenantId).maybeSingle();
  const home = t?.currency || "ZAR";
  const today = todayISO();
  const presets = periodPresets(home, today);
  const period = resolvePeriod(home, today, sp.from, sp.to);
  const paid = isPaidPlan(t?.plan);

  const top = (
    <div className="ink-topbar"><div className="ink-tb-title">Tax pack</div></div>
  );

  if (!paid) {
    return (
      <>
        <style>{css}</style>
        {top}
        <div className="ink-page">
          <ProGate title="Everything your accountant asks for, in one click"
            points={[
              home === "ZAR" ? "Pick a tax year or provisional tax period" : "Pick a year or any date range",
              `Income received per month and per client, in ${home}`,
              "Fees and exchange-rate costs per provider (usually tax-deductible)",
              "Invoices issued with tax, and what was still owed at period end",
              "Ready-to-import Xero file, plus a sales journal for Sage or QuickBooks",
            ]}>
            Zarbill already knows what you invoiced, what landed and what the fees were. The Tax pack puts it into the
            files your accountant needs, with a one-page summary on top.
          </ProGate>
        </div>
      </>
    );
  }

  let totals: Awaited<ReturnType<typeof loadTaxPack>>["totals"] | null = null;
  let err: string | null = null;
  try { totals = (await loadTaxPack(supabase, tenantId, period.from, period.to, today)).totals; }
  catch (e: unknown) { err = e instanceof Error ? e.message : "Couldn't load your figures."; }

  const dl = `/app/tax-pack/download?from=${period.from}&to=${period.to}`;

  return (
    <>
      <style>{css}</style>
      {top}
      <div className="ink-page tp-wrap">
        <p className="tp-lede">
          One download with everything your accountant asks for at tax time: income received, fees, exchange gains and
          losses, invoices issued and what you were still owed. All in {home}.
        </p>

        <div className="tp-card">
          <h2 className="tp-h">1. Choose the period</h2>
          <div className="tp-presets">
            {presets.map((p) => {
              const on = p.from === period.from && p.to === period.to;
              return (
                <Link key={p.label} href={`/app/tax-pack?from=${p.from}&to=${p.to}`} className={"tp-chip" + (on ? " on" : "")}>
                  <strong>{p.label}</strong><span>{dmy(p.from)} to {dmy(p.to)}</span>
                </Link>
              );
            })}
          </div>
          <form className="tp-custom" method="get" action="/app/tax-pack">
            <div className="ink-fg"><label>From</label><input type="date" name="from" defaultValue={period.from} required /></div>
            <div className="ink-fg"><label>To</label><input type="date" name="to" defaultValue={period.to} required /></div>
            <button className="ink-btn ink-btn-ghost" type="submit">Use these dates</button>
          </form>
        </div>

        <div className="tp-card">
          <h2 className="tp-h">2. Check the totals <span>{dmy(period.from)} to {dmy(period.to)}</span></h2>
          {err ? <p className="ink-err">{err}</p> : totals && (
            <>
              <div className="tp-stats">
                <Stat label="Income before fees" value={money(totals.gross, home)} note={`${totals.paymentCount} payment${totals.paymentCount === 1 ? "" : "s"} received`} />
                <Stat label="Fees paid" value={money(totals.fees, home)} note="Usually tax-deductible" />
                <Stat label="Exchange gain / loss" value={(totals.gainLoss > 0 ? "+" : "") + money(totals.gainLoss, home)} note="Against each invoice's rate" />
                <Stat label="Landed in your account" value={money(totals.received, home)} note="What actually arrived" />
                <Stat label="Invoiced in period" value={money(totals.issuedTotal, home)} note={`${totals.issuedCount} invoice${totals.issuedCount === 1 ? "" : "s"}, tax ${money(totals.issuedVat, home)}`} />
                <Stat label="Owed to you at the end" value={money(totals.outstanding, home)} note="Unpaid on the last day" />
              </div>
              {totals.estimatedCount > 0 && (
                <p className="tp-warn">
                  {totals.estimatedCount} payment{totals.estimatedCount === 1 ? " still uses" : "s still use"} an estimated {home} amount.
                  For exact figures, open the invoice and enter what actually landed, then come back.
                </p>
              )}
              {totals.paymentCount === 0 && totals.issuedCount === 0 && (
                <p className="tp-warn">Nothing was invoiced or received in this period. Try another period.</p>
              )}
            </>
          )}
        </div>

        <div className="tp-card">
          <h2 className="tp-h">3. Download and send it to your accountant</h2>
          <a className="ink-btn ink-btn-primary tp-dl" href={dl}>Download Tax pack (.zip)</a>
          <ul className="tp-files">
            <li><b>summary.html</b> One-page summary. Open it and print or save as PDF.</li>
            <li><b>income-received.csv</b> Every payment, with fees, exchange difference and what landed.</li>
            <li><b>income-by-month.csv</b> and <b>income-by-client.csv</b> Totals for provisional tax.</li>
            <li><b>fees-by-provider.csv</b> What Payoneer, Wise, PayPal or your bank cost you.</li>
            <li><b>invoices-issued.csv</b> Invoices dated in the period, with tax.</li>
            <li><b>owed-to-you-at-period-end.csv</b> Unpaid invoices on the last day.</li>
            <li><b>xero-sales-invoices.csv</b> Imports straight into Xero. <b>sales-journal.csv</b> for Sage, QuickBooks or Excel.</li>
          </ul>
          <p className="tp-fine">
            Income is counted when the money arrived. Zarbill prepares these figures from what you recorded; it isn&apos;t tax
            advice, so have your accountant review them before you file.
          </p>
        </div>
      </div>
    </>
  );
}

function Stat({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="tp-stat">
      <div className="tp-stat-l">{label}</div>
      <div className="tp-stat-v">{value}</div>
      <div className="tp-stat-n">{note}</div>
    </div>
  );
}

const css = `
.ink-topbar { position: sticky; top: 0; z-index: 40; background: rgba(10,10,13,0.85); backdrop-filter: blur(20px); border-bottom: 1px solid var(--border); padding: 0 32px; height: 60px; display: flex; align-items: center; }
.ink-tb-title { font-size: 18px; font-weight: 700; letter-spacing: -0.3px; }
.ink-page { padding: 32px; }
.tp-wrap { display: grid; gap: 18px; max-width: 900px; }
.tp-lede { color: var(--muted2); font-size: 14px; line-height: 1.6; margin: 0; max-width: 680px; }
.tp-card { background: var(--ink2); border: 1px solid var(--border); border-radius: 14px; padding: 22px; }
.tp-h { font-size: 16px; font-weight: 700; margin: 0 0 14px; }
.tp-h span { font-family: 'JetBrains Mono', monospace; font-size: 11px; font-weight: 400; color: var(--muted); margin-left: 8px; }
.tp-presets { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 10px; }
.tp-chip { display: flex; flex-direction: column; gap: 3px; padding: 12px 14px; border: 1px solid var(--border); border-radius: 10px; text-decoration: none; color: var(--text); background: var(--ink3); }
.tp-chip strong { font-size: 13px; }
.tp-chip span { font-size: 11px; color: var(--muted); font-family: 'JetBrains Mono', monospace; }
.tp-chip.on { border-color: var(--electric); background: rgba(79,255,176,0.08); }
.tp-chip.on strong { color: var(--electric); }
.tp-custom { display: flex; gap: 12px; align-items: flex-end; flex-wrap: wrap; margin-top: 16px; }
.tp-custom .ink-fg { margin: 0; }
.tp-stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; }
.tp-stat { background: var(--ink3); border: 1px solid var(--border); border-radius: 10px; padding: 14px; }
.tp-stat-l { font-family: 'JetBrains Mono', monospace; font-size: 10px; letter-spacing: 1.2px; text-transform: uppercase; color: var(--muted); }
.tp-stat-v { font-size: 22px; font-weight: 700; margin: 6px 0 4px; font-variant-numeric: tabular-nums; }
.tp-stat-n { font-size: 11px; color: var(--muted2); }
.tp-warn { margin: 14px 0 0; padding: 10px 14px; border-radius: 10px; background: rgba(255,201,64,0.08); border: 1px solid rgba(255,201,64,0.25); color: var(--gold); font-size: 13px; line-height: 1.5; }
.tp-dl { display: inline-block; }
.tp-files { margin: 16px 0 0; padding-left: 18px; color: var(--muted2); font-size: 13px; line-height: 1.9; }
.tp-files b { color: var(--text); font-family: 'JetBrains Mono', monospace; font-size: 12px; font-weight: 500; }
.tp-fine { color: var(--muted); font-size: 11px; margin: 12px 0 0; line-height: 1.6; }
@media (max-width: 760px) {
  .ink-page { padding: 20px 16px; }
  .tp-stats { grid-template-columns: 1fr 1fr; }
  .tp-card { padding: 16px; }
}
`;
