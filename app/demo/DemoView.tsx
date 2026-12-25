"use client";
// The public demo. State lives only in this component: recording payments
// updates the example invoices, and every tab recalculates from them.
import { useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ReconcileView, type DemoMode } from "@/app/app/reconcile/ReconcileView";
import { ClientNotes, ClientTable, CostReceipt, MoneyInsightsStyles, ProviderTable } from "@/components/MoneyInsights";
import { buildDemo, openInvoices, type DemoData } from "@/lib/demo-data";
import { addInterval, balanceDue, displayStatus, money, round2, toHome } from "@/lib/format";
import { clientReport, costOfGettingPaid, forecast, fxSummary } from "@/lib/insights";
import { matchStatement } from "@/lib/reconcile";
import { buildTaxPack } from "@/lib/taxpack";
import { makeZip } from "@/lib/zip";

const TABS = [["home", "Overview"], ["match", "Match payments"], ["cost", "What you kept"], ["cash", "Cash forecast"], ["clients", "Clients"], ["tax", "Tax pack"]] as const;
type Tab = (typeof TABS)[number][0];

export function DemoView({ today, isZA }: { today: string; isZA: boolean }) {
  const [data, setData] = useState<DemoData>(() => buildDemo(today, isZA));
  const [tab, setTab] = useState<Tab>("home");
  const [recorded, setRecorded] = useState<string[]>([]);
  const [run, setRun] = useState(0);
  const top = useRef<HTMLDivElement>(null);
  const { home } = data;

  const m = useMemo(() => {
    const year = { label: "Last 12 months", from: addInterval(today, "annually", -1), to: today };
    const names = new Map(data.clients.map((c) => [c.id, c.name]));
    const fx = fxSummary(data.payments, data.invoices, home, year.from, year.to);
    return {
      year, names, fx, cost: costOfGettingPaid(fx, data.payments.filter((p) => p.home_estimated).length),
      fc: forecast(data.invoices, home, today), report: clientReport(data.invoices, data.payments, names, today),
      outstanding: data.invoices.filter((i) => i.status === "unpaid").reduce((s, i) => s + toHome(balanceDue(i), i.fx_rate), 0),
    };
  }, [data, home, today]);

  function go(t: Tab) {
    setTab(t);
    if (top.current && top.current.getBoundingClientRect().top < 0) top.current.scrollIntoView();
  }
  function restart() { setData(buildDemo(today, isZA)); setRecorded([]); setRun((r) => r + 1); go("home"); }

  const demo: DemoMode = {
    file: data.statement,
    prepare: async (lines) => {
      const invoices = openInvoices(data);
      const seen = new Set(data.payments.map((p) => p.source_ref).filter(Boolean) as string[]);
      return { ok: true, data: { home, invoices, rates: {}, rows: matchStatement(lines, invoices, home, seen) } };
    },
    apply: async (source, items) => {
      const payments = [...data.payments];
      const invoices = data.invoices.map((i) => {
        const mine = items.filter((x) => x.invoiceId === i.id);
        if (mine.length === 0) return i;
        for (const x of mine) payments.push({ id: "n" + payments.length, invoice_id: i.id, amount: x.amount, home_amount: x.home, fee: x.fee, paid_on: x.date || today, source, method: null, source_ref: x.sourceRef, home_estimated: x.estimated });
        const amount_paid = round2(Number(i.amount_paid) + mine.reduce((s, x) => s + x.amount, 0));
        const full = amount_paid >= i.total - 0.005;
        return { ...i, amount_paid, status: full ? "paid" : "unpaid", paid_date: full ? mine[mine.length - 1].date || today : null };
      });
      setData({ ...data, invoices, payments });
      setRecorded(items.map((x) => x.invoiceId));
      return { ok: true, data: { created: items.length, duplicates: 0, errors: [] } };
    },
    onDone: () => go("home"),
  };

  function downloadPack() {
    const { files } = buildTaxPack({ tenant: { name: data.business + " (example data)", currency: home }, clients: data.clients, invoices: data.invoices, payments: data.payments, from: m.year.from, to: m.year.to, today });
    const url = URL.createObjectURL(new Blob([makeZip(files) as BlobPart], { type: "application/zip" }));
    const a = document.createElement("a");
    a.href = url; a.download = "zarbill-example-tax-pack.zip"; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  const latest = [...data.invoices].sort((a, b) => (b.issue_date || "").localeCompare(a.issue_date || "")).slice(0, 8);
  const maxBar = Math.max(1, m.fc.overdue.amount, ...m.fc.buckets.map((b) => b.amount));
  const done = recorded.length > 0;

  return (
    <div className="dm">
      <style>{css}</style>
      <MoneyInsightsStyles />
      <header className="dm-top">
        <Link href="/" className="dm-brand"><span>Z</span>Zarbill</Link>
        <p>Live demo with example data. Nothing you do here is saved or sent.</p>
        <Link href="/login?mode=signup" className="dm-btn">Start free</Link>
      </header>

      <main className="dm-main" ref={top}>
        <div className="dm-title">
          <h1>{data.business}</h1>
          {done && <button className="dm-link" onClick={restart}>Start the demo again</button>}
        </div>
        <div className="dm-tabs" role="tablist" aria-label="Demo sections">
          {TABS.map(([id, label]) => (
            <button key={id} role="tab" aria-selected={tab === id} onClick={() => go(id)}>{label}</button>
          ))}
        </div>

        {tab === "home" && (
          <section>
            <div className="dm-next">
              {done ? (
                <><div><strong>{recorded.length} invoices updated from one statement.</strong><span>The fees and exchange rates are recorded too. See what the last 12 months of payments really cost the studio.</span></div>
                <button className="dm-btn" onClick={() => go("cost")}>See what was kept</button></>
              ) : (
                <><div><strong>A {data.provider} statement has 4 payments on it.</strong><span>Let Zarbill work out which invoices they belong to.</span></div>
                <button className="dm-btn" onClick={() => go("match")}>Match the statement</button></>
              )}
            </div>
            <div className="dm-stats">
              <div><span>Still owed</span><b>{money(m.outstanding, home)}</b></div>
              <div><span>Kept {m.year.label.toLowerCase()}</span><b>{money(m.cost.landed, home)}</b></div>
              <div><span>Expected in 30 days</span><b>{money(m.fc.buckets[0].amount, home)}</b></div>
            </div>
            <div className="mi-card mi-scroll">
              <table className="mi-tbl">
                <thead><tr><th>Invoice</th><th>Client</th><th className="r">Amount</th><th>Due</th><th>Status</th></tr></thead>
                <tbody>
                  {latest.map((i) => {
                    const st = displayStatus(i.status, i.due_date, i.amount_paid);
                    return (
                      <tr key={i.id} className={recorded.includes(i.id) ? "dm-new" : ""}>
                        <td className="mono">{i.number}</td><td>{m.names.get(i.client_id!)}</td>
                        <td className="r mono">{money(i.total, i.currency!)}</td><td className="mono">{i.due_date}</td>
                        <td><span className={"dm-st " + st}>{st}</span>{recorded.includes(i.id) && st !== "paid" ? ` ${money(balanceDue(i), i.currency!)} still owed` : ""}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {/* Kept mounted so choices survive switching tabs. */}
        <section hidden={tab !== "match"}>
          <h2>Match a statement to your invoices</h2>
          <p className="dm-sub">This is the same screen and the same matching you get in Pro. The example file is already chosen, so press Find matches.</p>
          <ReconcileView key={run} homeCurrency={home} openCount={5} demo={demo} />
        </section>

        {tab === "cost" && (
          <section>
            <h2>What getting paid cost <small>{m.year.label.toLowerCase()}</small></h2>
            <CostReceipt c={m.cost} home={home} periodLabel={m.year.label} />
            <h3>By provider</h3>
            <ProviderTable list={m.fx.byProvider} home={home} />
          </section>
        )}

        {tab === "cash" && (
          <section>
            <h2>Cash coming in</h2>
            <p className="dm-sub">Based on due dates, moved later for clients who usually pay late.</p>
            <div className="mi-card dm-bars">
              {[{ label: "Overdue now", amount: m.fc.overdue.amount }, ...m.fc.buckets].map((b, i) => (
                <div key={b.label}><span>{b.label}</span><div><i className={i === 0 ? "warn" : ""} style={{ width: (b.amount / maxBar) * 100 + "%" }} /></div><b>{money(b.amount, home)}</b></div>
              ))}
            </div>
            <div className="mi-card mi-scroll dm-gap">
              <table className="mi-tbl">
                <thead><tr><th>Expected</th><th>Client</th><th className="r">Amount</th><th>Why this date</th></tr></thead>
                <tbody>{m.fc.rows.slice(0, 8).map((r, i) => (
                  <tr key={i}><td className="mono">{r.kind === "overdue" ? "Overdue" : r.date}</td><td>{m.names.get(r.clientId!)}</td><td className="r mono">{money(r.home, home)}</td><td className="dm-why">{r.basis}</td></tr>
                ))}</tbody>
              </table>
            </div>
          </section>
        )}

        {tab === "clients" && (
          <section>
            <h2>How your clients pay</h2>
            <ClientTable rows={m.report.rows} home={home} />
            <ClientNotes notes={m.report.notes} />
          </section>
        )}

        {tab === "tax" && (
          <section>
            <h2>One download for your accountant</h2>
            <p className="dm-sub">A one-page summary, income per month and per client, fees per provider, invoices with tax, a file in Xero&apos;s import layout and a sales journal. Download the example and open summary.html first.</p>
            <button className="dm-btn" onClick={downloadPack}>Download the example Tax pack</button>
          </section>
        )}

        <aside className="dm-end">
          <div><strong>Try it with your own invoices.</strong><span>Invoicing is free with no limits, and you can record 5 matched payments before deciding on Pro. No card needed.</span></div>
          <Link href="/login?mode=signup" className="dm-btn">Start free</Link>
        </aside>
      </main>
    </div>
  );
}

const css = `
:root { --ink: #0a0a0d; --ink2: #111116; --ink3: #18181f; --ink4: #222230; --border: rgba(255,255,255,0.09); --border2: rgba(255,255,255,0.16); --text: #f0f0f8; --muted: #8b8ba6; --muted2: #a5a5c0; --electric: #4fffb0; --electric2: #00d4ff; --electric3: #ff7d7d; --gold: #ffc940; --violet: #b87dff; }
* { box-sizing: border-box; }
body { margin: 0; background: var(--ink); color: var(--text); font-family: 'Syne', sans-serif; }
.dm { font-family: var(--font-geist-sans, 'Geist'), system-ui, sans-serif; }
.dm-top { position: sticky; top: 0; z-index: 50; display: flex; align-items: center; gap: 20px; padding: 12px 32px; background: rgba(10,10,13,0.95); border-bottom: 1px solid var(--border); }
.dm-top p { flex: 1; margin: 0; font-size: 13px; color: var(--muted2); }
.dm-brand { display: flex; align-items: center; gap: 10px; color: var(--text); text-decoration: none; font-weight: 700; font-size: 17px; }
.dm-brand span { width: 28px; height: 28px; border-radius: 8px; display: grid; place-items: center; background: linear-gradient(135deg, #4fffb0, #00d4ff); color: #0a0a0d; font-size: 14px; }
.dm-btn { background: var(--electric); color: #0a0a0d; border: 0; border-radius: 9px; padding: 11px 18px; font: 700 14px var(--font-geist-sans, 'Geist'), system-ui, sans-serif; cursor: pointer; text-decoration: none; white-space: nowrap; display: inline-block; }
.dm-btn:hover { background: #7dffc5; }
.dm-main { max-width: 1120px; margin: 0 auto; padding: 32px 32px 72px; scroll-margin-top: 60px; }
.dm-title { display: flex; justify-content: space-between; align-items: baseline; gap: 16px; }
.dm h1 { font-size: 26px; font-weight: 700; letter-spacing: -0.5px; margin: 0; }
.dm h2 { font-size: 22px; font-weight: 700; letter-spacing: -0.4px; margin: 0 0 14px; } .dm h2 small { font-size: 14px; font-weight: 500; color: var(--muted2); }
.dm h3 { font-size: 16px; margin: 28px 0 12px; }
.dm .rc-h { display: none; }
.dm-link { background: none; border: 0; color: var(--electric); font: 500 13px var(--font-geist-sans, 'Geist'), system-ui, sans-serif; cursor: pointer; padding: 6px 0; }
.dm-tabs { display: flex; gap: 4px; overflow-x: auto; margin: 18px 0 26px; border-bottom: 1px solid var(--border); }
.dm-tabs button { background: none; border: 0; border-bottom: 2px solid transparent; color: var(--muted2); font: 600 14px var(--font-geist-sans, 'Geist'), system-ui, sans-serif; padding: 12px 14px; cursor: pointer; white-space: nowrap; }
.dm-tabs button[aria-selected=true] { color: var(--text); border-bottom-color: var(--electric); }
.dm-sub { color: var(--muted2); font-size: 14px; line-height: 1.6; margin: -6px 0 18px; max-width: 680px; }
.dm-next, .dm-end { display: flex; justify-content: space-between; align-items: center; gap: 20px; flex-wrap: wrap; border-radius: 14px; padding: 20px 22px; border: 1px solid rgba(79,255,176,0.3); background: rgba(79,255,176,0.05); }
.dm-next div, .dm-end div { flex: 1 1 320px; } .dm-next strong, .dm-end strong { display: block; font-size: 16px; } .dm-next span, .dm-end span { display: block; color: var(--muted2); font-size: 13.5px; line-height: 1.6; margin-top: 4px; }
.dm-end { margin-top: 48px; border-color: var(--border); background: var(--ink2); }
.dm-stats { display: grid; grid-template-columns: repeat(3, 1fr); margin: 24px 0; }
.dm-stats div + div { border-left: 1px solid var(--border); padding-left: 24px; }
.dm-stats span { display: block; font-size: 13px; color: var(--muted2); } .dm-stats b { display: block; font-size: 24px; letter-spacing: -0.5px; margin-top: 4px; font-variant-numeric: tabular-nums; }
.dm-st { text-transform: capitalize; font-weight: 600; color: var(--muted2); } .dm-st.paid { color: var(--electric); } .dm-st.overdue { color: var(--electric3); } .dm-st.partial { color: var(--gold); }
.dm-new td { background: rgba(79,255,176,0.05); }
.dm-bars { padding: 10px 20px; } .dm-bars > div { display: grid; grid-template-columns: 120px 1fr 130px; gap: 16px; align-items: center; padding: 11px 0; font-size: 13.5px; }
.dm-bars > div > div { height: 10px; border-radius: 5px; background: var(--ink4); overflow: hidden; } .dm-bars i { display: block; height: 100%; border-radius: 5px; background: var(--electric); } .dm-bars i.warn { background: var(--electric3); }
.dm-bars b { text-align: right; font: 500 13px 'JetBrains Mono', monospace; } .dm-gap { margin-top: 16px; } .dm-why { color: var(--muted2); }
.dm :focus-visible { outline: 2px solid var(--electric); outline-offset: 2px; }
@media (max-width: 760px) {
  .dm-top { padding: 10px 16px; gap: 12px; } .dm-top p { font-size: 11.5px; line-height: 1.4; } .dm-main { padding: 22px 16px 56px; }
  .dm-stats { grid-template-columns: 1fr; gap: 12px; } .dm-stats div + div { border-left: 0; padding-left: 0; } .dm-stats div { display: flex; justify-content: space-between; align-items: baseline; } .dm-stats b { font-size: 18px; margin: 0; }
  .dm-bars > div { grid-template-columns: 1fr auto; gap: 6px 12px; } .dm-bars > div > div { grid-column: 1 / -1; grid-row: 2; }
}
`;
