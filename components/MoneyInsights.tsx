// components/MoneyInsights.tsx
// -----------------------------------------------------------------------------
// The pieces of Insights that explain money, used by the Insights page and by
// the public demo. Display only: the maths lives in lib/insights.ts.
// Include <MoneyInsightsStyles /> once on the page.
// -----------------------------------------------------------------------------
import { money } from "@/lib/format";
import type { ClientNote, ClientLine, PaidCost, ProviderCost } from "@/lib/insights";

export function CostReceipt({ c, home, periodLabel }: { c: PaidCost; home: string; periodLabel: string }) {
  if (c.count === 0) {
    return <div className="mi-card mi-empty">No payments recorded for {periodLabel.toLowerCase()} yet. Once money comes in, this shows what you invoiced, what it cost to receive, and what you kept.</div>;
  }
  const signed = (n: number) => (n > 0 ? "+" : n < 0 ? "−" : "") + money(Math.abs(n), home);
  return (
    <div className="mi-card mi-receipt">
      <div className="mi-head">
        {c.cost > 0 ? (
          <><div className="mi-big">{money(c.cost, home)}</div>
          <p>is what getting paid cost you. That&apos;s <strong>{(c.costPct ?? 0).toFixed(1)}%</strong> of what you invoiced.</p></>
        ) : c.cost < 0 ? (
          <><div className="mi-big ok">{money(-c.cost, home)}</div><p>is how much you came out ahead: exchange rates moved your way by more than the fees.</p></>
        ) : (
          <><div className="mi-big ok">{money(0, home)}</div><p>lost to fees or exchange rates. Everything you invoiced landed.</p></>
        )}
      </div>
      <dl className="mi-lines">
        <div><dt>Invoiced<small>{c.count} payment{c.count === 1 ? "" : "s"}, at each invoice&apos;s rate</small></dt><dd>{money(c.invoiced, home)}</dd></div>
        <div><dt>Fees<small>Provider and transfer fees. Usually tax-deductible</small></dt><dd className={c.fees > 0 ? "neg" : ""}>{signed(-c.fees)}</dd></div>
        <div><dt>Exchange rate difference<small>The rate you got, against the rate when you invoiced</small></dt><dd className={c.rateDiff < 0 ? "neg" : c.rateDiff > 0 ? "pos" : ""}>{signed(c.rateDiff)}</dd></div>
        <div className="tot"><dt>What you kept</dt><dd>{money(c.landed, home)}</dd></div>
      </dl>
      {c.estimated > 0 && <p className="mi-fine">{c.estimated} payment{c.estimated === 1 ? " uses" : "s use"} an estimated {home} amount until you enter what landed.</p>}
    </div>
  );
}

type Rated = { provider: string; pct: number; invoiced: number };

/**
 * The dearest and cheapest way to receive foreign payments, when both have at
 * least 2 to go on. Local payments are left out: a free local transfer says
 * nothing about what it would cost to bring dollars in.
 */
export function compareProviders(list: ProviderCost[]): { worst: Rated; best: Rated; saving: number } | null {
  const ok = list.filter((p) => p.foreign.count >= 2 && p.foreign.invoiced > 0)
    .map((p) => ({ provider: p.provider, invoiced: p.foreign.invoiced, pct: Math.round((p.foreign.cost / p.foreign.invoiced) * 1000) / 10 }));
  if (ok.length < 2) return null;
  const worst = ok.reduce((a, b) => (b.pct > a.pct ? b : a)), best = ok.reduce((a, b) => (b.pct < a.pct ? b : a));
  if (worst.pct <= best.pct) return null;
  return { worst, best, saving: ((worst.pct - best.pct) / 100) * worst.invoiced };
}

export function ProviderTable({ list, home }: { list: ProviderCost[]; home: string }) {
  const cmp = compareProviders(list);
  return (
    <>
      <div className="mi-card mi-scroll">
        <table className="mi-tbl">
          <thead><tr><th>Provider</th><th className="r">Payments</th><th className="r">Landed</th><th className="r">Fees</th><th className="r">Rate difference</th><th className="r">Total cost</th><th className="r">% of invoiced</th></tr></thead>
          <tbody>
            {list.map((p) => (
              <tr key={p.provider}>
                <td className={cmp?.worst.provider === p.provider ? "neg" : cmp?.best.provider === p.provider ? "pos" : ""}>{p.provider}</td>
                <td className="r mono">{p.count}</td>
                <td className="r mono">{money(p.received, home)}</td>
                <td className="r mono">{money(p.fees, home)}</td>
                <td className={"r mono " + (p.gainLoss < 0 ? "neg" : p.gainLoss > 0 ? "pos" : "")}>{p.gainLoss === 0 ? "—" : (p.gainLoss > 0 ? "+" : "") + money(p.gainLoss, home)}</td>
                <td className="r mono"><strong>{money(p.cost, home)}</strong></td>
                <td className="r mono">{p.costPct === null ? "—" : p.costPct.toFixed(1) + "%"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {cmp && (
        <p className="mi-tip">
          On payments from abroad, {cmp.worst.provider} cost you {cmp.worst.pct.toFixed(1)}% and {cmp.best.provider} {cmp.best.pct.toFixed(1)}%.
          {" "}Receiving the same {money(cmp.worst.invoiced, home)} through {cmp.best.provider} would have saved about{" "}
          <strong>{money(cmp.saving, home)}</strong>. Check that your clients can pay you that way before you switch.
        </p>
      )}
    </>
  );
}

const RISK = { low: "Low", medium: "Medium", high: "High", new: "Too early" } as const;

export function ClientTable({ rows, home }: { rows: ClientLine[]; home: string }) {
  return (
    <div className="mi-card mi-scroll">
      <table className="mi-tbl">
        <thead><tr><th>Client</th><th className="r">Income, 12 months</th><th className="r">Share</th><th className="r">Days to pay</th><th className="r">On time</th><th>Late risk</th><th className="r">Owed now</th></tr></thead>
        <tbody>
          {rows.map((c) => (
            <tr key={c.id}>
              <td>{c.name}</td>
              <td className="r mono">{money(c.income, home)}</td>
              <td className="r mono">{c.share}%</td>
              <td className="r mono">{c.avgDaysToPay ?? "—"}</td>
              <td className="r mono">{c.onTimePct === null ? "—" : c.onTimePct + "%"}</td>
              <td><span className={"mi-risk " + c.risk}>{RISK[c.risk]}</span></td>
              <td className="r mono">{c.owed > 0 ? money(c.owed, home) : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ClientNotes({ notes }: { notes: ClientNote[] }) {
  if (notes.length === 0) return null;
  return (
    <ul className="mi-notes">
      {notes.map((n) => <li key={n.title} className={n.tone}><strong>{n.title}</strong><span>{n.detail}</span></li>)}
    </ul>
  );
}

export function MoneyInsightsStyles() { return <style>{css}</style>; }

const css = `
.mi-card, .mi-notes, .mi-tip { font-family: var(--font-geist-sans, 'Geist'), system-ui, sans-serif; }
.mi-card { background: var(--ink2); border: 1px solid var(--border); border-radius: 14px; }
.mi-empty { padding: 22px; color: var(--muted2); font-size: 13px; line-height: 1.6; }
.mi-receipt { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.35fr); gap: 32px; padding: 26px; align-items: center; }
.mi-big { font-size: clamp(32px, 4.4vw, 44px); font-weight: 600; letter-spacing: -0.03em; line-height: 1.05; color: var(--electric3); font-variant-numeric: tabular-nums; }
.mi-big.ok { color: var(--electric); }
.mi-head p { margin: 10px 0 0; font-size: 14px; line-height: 1.6; color: var(--muted2); }
.mi-head strong { color: var(--text); }
.mi-lines { margin: 0; }
.mi-lines > div { display: flex; justify-content: space-between; gap: 18px; padding: 10px 0; border-bottom: 1px solid var(--border); }
.mi-lines dt { font-size: 13.5px; } .mi-lines dt small { display: block; font-size: 11.5px; color: var(--muted2); margin-top: 2px; line-height: 1.4; }
.mi-lines dd { margin: 0; font-family: 'JetBrains Mono', monospace; font-size: 13.5px; white-space: nowrap; }
.mi-lines .tot { border-bottom: 0; padding-top: 14px; } .mi-lines .tot dt { font-weight: 700; font-size: 15px; }
.mi-lines .tot dd { color: var(--electric); font-size: 16px; font-weight: 500; }
.mi-lines .neg, .mi-tbl .neg { color: var(--electric3); } .mi-lines .pos, .mi-tbl .pos { color: var(--electric); }
.mi-fine { grid-column: 1 / -1; margin: 0; font-size: 11.5px; color: var(--gold); }
.mi-scroll { overflow-x: auto; }
.mi-tbl { width: 100%; border-collapse: collapse; font-size: 13px; }
.mi-tbl th { text-align: left; padding: 10px 14px; font-family: 'JetBrains Mono', monospace; font-weight: 400; font-size: 11px; color: var(--muted2); background: var(--ink3); white-space: nowrap; }
.mi-tbl td { padding: 11px 14px; border-top: 1px solid var(--border); white-space: nowrap; }
.mi-tbl .r { text-align: right; } .mi-tbl .mono { font-family: 'JetBrains Mono', monospace; font-size: 12px; }
.mi-tip { margin: 12px 0 0; padding: 12px 14px; border-radius: 10px; background: rgba(79,255,176,0.07); border: 1px solid rgba(79,255,176,0.2); font-size: 13px; line-height: 1.6; color: var(--text); }
.mi-tip strong { color: var(--electric); }
.mi-risk { font-size: 12px; font-weight: 600; } .mi-risk.low { color: var(--electric); } .mi-risk.medium { color: var(--gold); } .mi-risk.high { color: var(--electric3); } .mi-risk.new { color: var(--muted2); font-weight: 400; }
.mi-notes { list-style: none; padding: 0; margin: 14px 0 0; display: grid; gap: 10px; }
.mi-notes li { background: var(--ink2); border: 1px solid var(--border); border-radius: 12px; padding: 14px 16px; font-size: 13px; line-height: 1.6; }
.mi-notes li.warn { border-color: rgba(255,201,64,0.3); }
.mi-notes strong { display: block; font-size: 14px; } .mi-notes li.warn strong { color: var(--gold); }
.mi-notes span { color: var(--muted2); }
@media (max-width: 760px) { .mi-receipt { grid-template-columns: 1fr; gap: 18px; padding: 18px; } }
`;
