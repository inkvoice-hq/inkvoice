"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { money, CURRENCY_SYMBOLS } from "@/lib/format";
import { unwrap } from "@/lib/result";
import {
  SOURCES, FIELDS, readStatement, normaliseLines,
  type SourceId, type Mapping, type ParsedStatement, type StatementLine, type Skipped,
} from "@/lib/statements";
import { allocate, confidence, shortfall, type OpenInvoice, type Candidate, type ShortMode } from "@/lib/reconcile";
import { prepareMatches, applyMatches, type ApplyItem, type Prepared } from "@/lib/db/reconcile";
import { FREE_MATCHES } from "@/lib/plans";
import type { Result } from "@/lib/result";
import { closeInboxItem, newInboxAddress } from "@/lib/db/inbox";

export type InboxItem = {
  id: string; received_at: string; filename: string | null; source: string | null; status: string;
  line_count: number | null; match_count: number | null; error: string | null;
};
type ApplyResult = { created: number; duplicates: number; errors: string[] };
/** The public demo runs this same screen on example data, kept in the browser. */
export type DemoMode = {
  file: { name: string; text: string };
  prepare: (lines: StatementLine[], source: string) => Promise<Result<Prepared>>;
  apply: (source: string, items: ApplyItem[]) => Promise<Result<ApplyResult>>;
  onDone: () => void;
};
type InboxStatement = { id: string; filename: string; source: string; lines: StatementLine[] };

type Row = {
  line: StatementLine; candidates: Candidate[]; duplicate: boolean;
  invoiceId: string; amount: string; fee: string; home: string; estimated: boolean; note: string | null;
  checked: boolean; score: number; shortMode: ShortMode;
};

/** First view of a statement line: the suggested invoice (if any) and its amounts. */
function makeRow(r: Prepared["rows"][number], p: Prepared): Row {
  const inv = r.chosen ? p.invoices.find((i) => i.id === r.chosen!.invoiceId) ?? null : null;
  const a = inv ? allocate(r.line, inv, p.home, (f, t) => p.rates[f + ">" + t] ?? null) : null;
  return {
    line: r.line, candidates: r.candidates, duplicate: r.duplicate,
    invoiceId: inv?.id ?? "", score: r.chosen?.score ?? 0,
    amount: a ? a.amount.toFixed(2) : "", fee: a ? a.fee.toFixed(2) : "", home: a ? a.home.toFixed(2) : "",
    estimated: a?.estimated ?? false, note: a?.note ?? null,
    // Only clear, undisputed, not-yet-imported matches start ticked.
    checked: !!r.chosen && confidence(r.chosen.score) === "high" && !r.duplicate && !inv?.disputed,
    shortMode: "fee",
  };
}

/** Rows for a freshly matched statement. A Free account starts with no more ticked than it can record. */
function makeRows(p: Prepared, freeLeft: number | null): Row[] {
  let room = freeLeft ?? Infinity;
  return p.rows.map((x) => {
    const row = makeRow(x, p);
    if (!row.checked) return row;
    if (room <= 0) return { ...row, checked: false };
    room--;
    return row;
  });
}

export function ReconcileView({ homeCurrency, openCount, inbox = null, address = null, items = [], inboxMissing = false, freeLeft = null, demo }: {
  homeCurrency: string; openCount: number;
  inbox?: InboxStatement | null; address?: string | null; items?: InboxItem[]; inboxMissing?: boolean;
  /** Matched payments a Free account can still record; null on Pro. */
  freeLeft?: number | null;
  demo?: DemoMode;
}) {
  const router = useRouter();
  const [source, setSource] = useState<SourceId>("auto");
  const [fileName, setFileName] = useState("");
  const [st, setSt] = useState<ParsedStatement | null>(null);
  const [mapping, setMapping] = useState<Mapping>({});
  const [amountIsNet, setAmountIsNet] = useState(false);
  const [currency, setCurrency] = useState("USD");
  const [dateOrder, setDateOrder] = useState<"auto" | "dmy" | "mdy" | "ymd">("auto");
  const [showCols, setShowCols] = useState(false);
  const [prep, setPrep] = useState<Prepared | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [skipped, setSkipped] = useState<Skipped[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<{ created: number; duplicates: number; errors: string[] } | null>(null);

  // A statement forwarded by email: skip the upload and go straight to the matches.
  useEffect(() => {
    if (!inbox) return;
    let live = true;
    setFileName(inbox.filename); setBusy(true);
    prepareMatches(inbox.lines, inbox.source)
      .then((r) => { if (!live) return; const p = unwrap(r); setPrep(p); setRows(makeRows(p, null)); })
      .catch((e) => live && setErr(e?.message || "Couldn't load that statement."))
      .finally(() => live && setBusy(false));
    return () => { live = false; };
  }, [inbox]);

  // The demo opens with its example statement already chosen.
  useEffect(() => {
    if (!demo) return;
    loadText(demo.file.name, demo.file.text);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const invById = useMemo(() => new Map((prep?.invoices ?? []).map((i) => [i.id, i])), [prep]);
  const home = prep?.home || homeCurrency;

  function reset() {
    if (inbox) { router.push("/app/reconcile"); return; }
    setSt(null); setPrep(null); setRows([]); setSkipped([]); setDone(null); setErr(null); setFileName("");
  }

  async function onFile(f: File | undefined) {
    reset();
    if (!f) return;
    if (f.size > 8 * 1024 * 1024) { setErr("That file is over 8 MB. Export a shorter date range."); return; }
    loadText(f.name, await f.text());
  }

  function loadText(name: string, text: string) {
    const parsed = readStatement(text, source, homeCurrency);
    if (!parsed) { setErr("Couldn't read any rows. Make sure it's a CSV export, not a PDF."); return; }
    setFileName(name); setSt(parsed); setMapping(parsed.mapping);
    setAmountIsNet(parsed.amountIsNet); setCurrency(parsed.defaultCurrency);
    const missing = parsed.mapping.date === undefined || (parsed.mapping.amount === undefined && parsed.mapping.money_in === undefined);
    setShowCols(missing || parsed.source === "bank");
  }

  const crossRate = (from: string, to: string) => prep?.rates[from + ">" + to] ?? null;

  async function findMatches() {
    if (!st) return;
    setErr(null); setBusy(true);
    try {
      const { lines, skipped } = normaliseLines(st, mapping, { amountIsNet, currency, homeCurrency, dateOrder });
      setSkipped(skipped);
      if (lines.length === 0) { setErr("No incoming payments found in this file. Check the columns below."); setShowCols(true); return; }
      const p = unwrap(await (demo?.prepare ?? prepareMatches)(lines, st.source));
      setPrep(p);
      setRows(makeRows(p, freeLeft));
    } catch (e: any) { setErr(e?.message || "Couldn't read that statement."); }
    finally { setBusy(false); }
  }

  function chooseInvoice(idx: number, invoiceId: string) {
    setRows((rs) => rs.map((r, i) => {
      if (i !== idx) return r;
      const inv = invById.get(invoiceId);
      if (!inv) return { ...r, invoiceId: "", amount: "", fee: "", home: "", checked: false, note: null, score: 0 };
      const a = allocate(r.line, inv, home, crossRate, "fee");
      const c = r.candidates.find((x) => x.invoiceId === invoiceId);
      return { ...r, invoiceId, amount: a.amount.toFixed(2), fee: a.fee.toFixed(2), home: a.home.toFixed(2),
        estimated: a.estimated, note: a.note, checked: true, score: c?.score ?? 0, shortMode: "fee" };
    }));
  }
  /** A small shortfall: write it off as a transfer fee, or keep it owing. */
  function chooseShort(idx: number, mode: ShortMode) {
    setRows((rs) => rs.map((r, i) => {
      const inv = i === idx ? invById.get(r.invoiceId) : null;
      if (!inv) return r;
      const a = allocate(r.line, inv, home, crossRate, mode);
      return { ...r, amount: a.amount.toFixed(2), fee: a.fee.toFixed(2), home: a.home.toFixed(2), estimated: a.estimated, note: a.note, shortMode: mode, checked: true };
    }));
  }
  const edit = (idx: number, patch: Partial<Row>) => setRows((rs) => rs.map((r, i) => (i === idx ? { ...r, ...patch } : r)));

  const ticked = rows.filter((r) => r.checked && r.invoiceId && !r.duplicate);
  const overFree = freeLeft !== null && ticked.length > freeLeft;
  // What this statement shows, for the summary a Free account sees.
  const matched = rows.filter((r) => r.invoiceId && !r.duplicate);
  const sumOf = (list: Row[], k: "fee" | "home") => list.reduce((s, r) => s + (parseFloat(r[k]) || 0), 0);
  const counts = {
    high: rows.filter((r) => r.invoiceId && confidence(r.score) === "high" && !r.duplicate).length,
    check: rows.filter((r) => r.invoiceId && confidence(r.score) !== "high" && !r.duplicate).length,
    none: rows.filter((r) => !r.invoiceId && !r.duplicate).length,
    dup: rows.filter((r) => r.duplicate).length,
  };

  async function record() {
    const recSource = st?.source ?? inbox?.source;
    if (!recSource || ticked.length === 0) return;
    // Two lines can't both settle more than an invoice's balance.
    const per = new Map<string, number>();
    for (const r of ticked) per.set(r.invoiceId, (per.get(r.invoiceId) || 0) + (parseFloat(r.amount) || 0));
    for (const [id, sum] of per) {
      const inv = invById.get(id);
      if (inv && sum > inv.balance + 0.01) { setErr(`${inv.number}: the ticked payments add up to more than the ${money(inv.balance, inv.currency)} still owed.`); return; }
    }
    if (!demo && !confirm(`Record ${ticked.length} payment${ticked.length === 1 ? "" : "s"}?`)) return;
    setBusy(true); setErr(null);
    try {
      const res = unwrap(await (demo?.apply ?? applyMatches)(recSource, ticked.map((r) => ({
        invoiceId: r.invoiceId, amount: parseFloat(r.amount) || 0, fee: parseFloat(r.fee) || 0,
        home: parseFloat(r.home) || 0, estimated: r.estimated, date: r.line.date,
        sourceRef: r.line.sourceRef, payer: r.line.payer, reference: r.line.reference,
      }))));
      setDone(res);
      if (inbox && res.created > 0) await closeInboxItem(inbox.id, "applied");
      if (!demo) router.refresh();
    } catch (e: any) { setErr(e?.message || "Couldn't record the payments."); }
    finally { setBusy(false); }
  }

  const srcLabel = (id: string) => SOURCES.find((s) => s.id === id)?.label ?? id;

  return (
    <>
      <style>{css}</style>
      {!demo && <div className="ink-topbar"><div className="ink-tb-title">Match payments</div></div>}
      <div className={demo ? "rc-wrap" : "ink-page rc-wrap"}>
        {done ? (
          <div className="rc-card rc-done">
            <h3>{done.created} payment{done.created === 1 ? "" : "s"} recorded</h3>
            <p>
              Invoices, the dashboard and Insights now show what was paid, the fees, and what landed in {home}.
              {done.duplicates > 0 && ` ${done.duplicates} line${done.duplicates === 1 ? " was" : "s were"} already imported and skipped.`}
            </p>
            {done.errors.length > 0 && <ul className="rc-errs">{done.errors.map((e, i) => <li key={i}>{e}</li>)}</ul>}
            {freeLeft !== null && (
              <div className="rc-free">
                <strong>That&apos;s what Pro does with every statement.</strong>{" "}
                {freeLeft > 0
                  ? `You can record ${freeLeft} more matched payment${freeLeft === 1 ? "" : "s"} on the free plan.`
                  : "You've used your free matched payments."}{" "}
                Pro has no limit, and adds statements by email, the cost of each payment provider and the Tax pack.
              </div>
            )}
            <div className="rc-actions">
              {demo
                ? <button className="ink-btn ink-btn-primary" onClick={demo.onDone}>See what changed</button>
                : <a className={"ink-btn " + (freeLeft === null ? "ink-btn-primary" : "ink-btn-ghost")} href="/app/invoices">View invoices</a>}
              {freeLeft !== null && <a className="ink-btn ink-btn-primary" href="/app/upgrade">Upgrade to Pro</a>}
              {!demo && <button className="ink-btn ink-btn-ghost" onClick={reset}>Match another statement</button>}
            </div>
          </div>
        ) : inbox && !prep ? (
          <div className="rc-card">
            <h2 className="rc-h">{inbox.filename}</h2>
            <p className="rc-sub">{err ? "" : "Matching the payments from your forwarded statement..."}</p>
            {err && <p className="ink-err">{err}</p>}
            {err && <div className="rc-actions"><button className="ink-btn ink-btn-ghost" onClick={reset}>Back</button></div>}
          </div>
        ) : !prep ? (
          <>
          {freeLeft !== null && (
            <div className="rc-free">
              <strong>{freeLeft > 0 ? "Try it on your own statement, free." : "Check any statement, free."}</strong>{" "}
              {freeLeft > 0
                ? <>Check as many statements as you like, and record up to {FREE_MATCHES} matched payments ({freeLeft} left). After that, recording them is part of <a href="/app/upgrade">Pro</a>.</>
                : <>You&apos;ve used your {FREE_MATCHES} free matched payments. You can still see the matches; recording them is part of <a href="/app/upgrade">Pro</a>.</>}
            </div>
          )}
          {inboxMissing && <div className="rc-note">That forwarded statement has already been recorded or dismissed.</div>}
          <div className="rc-card">
            <h2 className="rc-h">Upload a statement</h2>
            <p className="rc-sub">
              Export your transactions from Payoneer, Wise, PayPal, Grey or your bank as a CSV file. Zarbill finds the client
              payments, matches each one to its invoice, and fills in the fees and what landed in {homeCurrency}. Nothing is
              saved until you confirm.
              {openCount === 0 && <strong> You have no unpaid invoices right now, so there&apos;s nothing to match yet.</strong>}
            </p>
            <div className="rc-grid">
              <div className="ink-fg">
                <label>Where is it from?</label>
                <select value={source} onChange={(e) => { setSource(e.target.value as SourceId); reset(); }}>
                  {SOURCES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
                </select>
                {SOURCES.find((s) => s.id === source)?.hint && <small className="rc-hint">Usually: {SOURCES.find((s) => s.id === source)!.hint}. Menus vary.</small>}
              </div>
              <label className="rc-drop">
                <input type="file" accept=".csv,text/csv" onChange={(e) => onFile(e.target.files?.[0])} />
                <strong>{fileName || "Choose a CSV file"}</strong>
                <span>{st ? `${srcLabel(st.source)} statement · ${st.rows.length} rows` : "or drag it here"}</span>
              </label>
            </div>

            {st && (
              <>
                <div className="rc-opts">
                  {(mapping.currency === undefined || mapping.currency < 0) && (
                    <div className="ink-fg">
                      <label>Currency of this statement</label>
                      <select value={currency} onChange={(e) => setCurrency(e.target.value)}>
                        {Object.keys(CURRENCY_SYMBOLS).map((c) => <option key={c} value={c}>{c}</option>)}
                      </select>
                    </div>
                  )}
                  <div className="ink-fg">
                    <label>Dates in the file</label>
                    <select value={dateOrder} onChange={(e) => setDateOrder(e.target.value as typeof dateOrder)}>
                      <option value="auto">Detect automatically</option>
                      <option value="dmy">Day first (31/12/2026)</option>
                      <option value="mdy">Month first (12/31/2026)</option>
                      <option value="ymd">Year first (2026-12-31)</option>
                    </select>
                  </div>
                  <label className="rc-check">
                    <input type="checkbox" checked={amountIsNet} onChange={(e) => setAmountIsNet(e.target.checked)} />
                    <span>Amounts are already after fees{st.source === "wise" ? " (normal for Wise)" : ""}</span>
                  </label>
                </div>

                <button className="rc-toggle" onClick={() => setShowCols(!showCols)}>{showCols ? "Hide" : "Check"} columns</button>
                {showCols && (
                  <div className="rc-map">
                    {FIELDS.map((f) => (
                      <div className="rc-map-row" key={f.key}>
                        <span>{f.label}{(f.key === "date" || f.key === "amount") && <b> *</b>}</span>
                        <select value={mapping[f.key] ?? -1} onChange={(e) => setMapping({ ...mapping, [f.key]: parseInt(e.target.value, 10) })}>
                          <option value={-1}>—</option>
                          {st.headers.map((h, i) => <option key={i} value={i}>{h || `Column ${i + 1}`}</option>)}
                        </select>
                      </div>
                    ))}
                  </div>
                )}

                <div className="rc-actions">
                  <button className="ink-btn ink-btn-primary" onClick={findMatches} disabled={busy}>{busy ? "Matching..." : "Find matches"}</button>
                </div>
              </>
            )}
            {err && <p className="ink-err">{err}</p>}
          </div>
          {address && <ForwardBox address={address} items={items} />}
          </>
        ) : (
          <>
            {freeLeft !== null && matched.length > 0 && (
              <div className="rc-free">
                <strong>{matched.length} invoice{matched.length === 1 ? "" : "s"} matched on this statement.</strong>{" "}
                Together, {money(sumOf(matched, "home"), home)} landed and {money(sumOf(matched, "fee"), home)} went on fees.{" "}
                {freeLeft >= matched.length ? "You can record them all free." : <>{freeLeft > 0 ? `You can record ${freeLeft} of them free, or all of them on ` : "Recording them is part of "}<a href="/app/upgrade">Pro</a>.</>}
              </div>
            )}
            <div className="rc-summary">
              <div><b>{rows.filter((r) => !r.line.split || r.line.split.part === 1).length}</b> incoming payments in {fileName}</div>
              <div className="ok"><b>{counts.high}</b> clear match{counts.high === 1 ? "" : "es"}</div>
              <div className="mid"><b>{counts.check}</b> to check</div>
              <div><b>{counts.none}</b> not matched</div>
              {counts.dup > 0 && <div><b>{counts.dup}</b> already imported</div>}
            </div>

            <div className="rc-card rc-tbl-wrap">
              <table className="rc-tbl">
                <thead>
                  <tr><th /><th>Received</th><th>From / reference</th><th className="r">Amount</th><th>Invoice</th><th className="r">Credit to invoice</th><th className="r">Fees ({home})</th><th className="r">Landed ({home})</th></tr>
                </thead>
                <tbody>
                  {rows.map((r, idx) => {
                    const inv = r.invoiceId ? invById.get(r.invoiceId) : null;
                    const conf = r.invoiceId ? confidence(r.score) : "none";
                    const reasons = r.candidates.find((c) => c.invoiceId === r.invoiceId)?.reasons ?? [];
                    return (
                      <tr key={r.line.key} className={(r.duplicate ? "dup" : "") + (r.invoiceId ? "" : " bare")}>
                        <td><input type="checkbox" checked={r.checked} disabled={!r.invoiceId || r.duplicate}
                          onChange={(e) => edit(idx, { checked: e.target.checked })} aria-label="Record this payment" /></td>
                        <td className="mono">{r.line.date || "—"}</td>
                        <td className="from">
                          <div>{r.line.payer || r.line.text.split(" · ")[0]}</div>
                          {r.line.payer && <small>{r.line.text}</small>}
                          {r.line.split && <span className="tag">Part {r.line.split.part} of {r.line.split.of} · one payment of {money(r.line.split.total, r.line.currency)}</span>}
                          {r.duplicate && <span className="tag">Already imported</span>}
                        </td>
                        <td className="r mono">
                          {money(r.line.gross, r.line.currency)}
                          {r.line.fee > 0 && <small>fee {money(r.line.fee, r.line.currency)}</small>}
                        </td>
                        <td className="inv">
                          <select aria-label="Invoice" value={r.invoiceId} disabled={r.duplicate} onChange={(e) => chooseInvoice(idx, e.target.value)}>
                            <option value="">— Not an invoice payment —</option>
                            {r.candidates.length > 0 && (
                              <optgroup label="Suggested">
                                {r.candidates.map((c) => { const i = invById.get(c.invoiceId)!; return <option key={c.invoiceId} value={c.invoiceId}>{i.number} · {i.client_name || "—"} · {money(i.balance, i.currency)} ({c.score})</option>; })}
                              </optgroup>
                            )}
                            <optgroup label="All unpaid invoices">
                              {(prep.invoices).map((i: OpenInvoice) => <option key={i.id} value={i.id}>{i.number} · {i.client_name || "—"} · {money(i.balance, i.currency)}</option>)}
                            </optgroup>
                          </select>
                          {r.invoiceId && (
                            <div className={"conf " + conf}>
                              {conf === "high" ? "Clear match" : conf === "check" ? "Please check" : "Your choice"}
                              {reasons.length > 0 && <span> · {reasons.join(" · ")}</span>}
                            </div>
                          )}
                          {inv?.disputed && <div className="conf check">Invoice is marked disputed</div>}
                          {inv && !r.duplicate && shortfall(r.line, inv) > 0 && (
                            <div className="rc-short" role="group" aria-label={`${inv.number} is ${money(shortfall(r.line, inv), inv.currency)} short`}>
                              <span>{money(shortfall(r.line, inv), inv.currency)} short. What is it?</span>
                              <button type="button" aria-pressed={r.shortMode === "fee"} onClick={() => chooseShort(idx, "fee")}>A transfer fee</button>
                              <button type="button" aria-pressed={r.shortMode === "owed"} onClick={() => chooseShort(idx, "owed")}>Still owed</button>
                            </div>
                          )}
                        </td>
                        <td className="r val" data-label="Credit">
                          {r.invoiceId && <><input className="num" aria-label="Credit to invoice" value={r.amount} onChange={(e) => edit(idx, { amount: e.target.value })} /><small>{inv?.currency}</small></>}
                        </td>
                        <td className="r val" data-label={`Fees (${home})`}>{r.invoiceId && <input className="num" aria-label={`Fees in ${home}`} value={r.fee} onChange={(e) => edit(idx, { fee: e.target.value })} />}</td>
                        <td className="r val" data-label={`Landed (${home})`}>
                          {r.invoiceId && <>
                            <input className="num" aria-label={`Landed in ${home}`} value={r.home} onChange={(e) => edit(idx, { home: e.target.value, estimated: false })} />
                            {r.estimated && <small className="est">estimate</small>}
                          </>}
                          {r.note && <small className="note">{r.note}</small>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {skipped.length > 0 && (
              <details className="rc-skipped">
                <summary>{skipped.length} line{skipped.length === 1 ? "" : "s"} skipped (conversions, transfers, pending)</summary>
                {skipped.slice(0, 50).map((s, i) => <div key={i}>Row {s.row}: {s.reason}{s.text ? " · " + s.text : ""}</div>)}
              </details>
            )}

            <div className="rc-bar">
              <span>
                {ticked.length} payment{ticked.length === 1 ? "" : "s"} ticked.
                {ticked.some((r) => r.estimated) && <> Money still sitting in a {ticked.find((r) => r.estimated)!.line.currency} balance shows an <em>estimate</em> in {home}; update it from the invoice&apos;s Payments panel once you&apos;ve converted.</>}
              </span>
              <div className="rc-actions">
                <button className="ink-btn ink-btn-ghost" onClick={reset} disabled={busy}>Start over</button>
                <button className="ink-btn ink-btn-primary" onClick={record} disabled={busy || ticked.length === 0 || overFree}>
                  {busy ? "Recording..." : `Record ${ticked.length} payment${ticked.length === 1 ? "" : "s"}`}
                </button>
              </div>
            </div>
            {overFree && <p className="ink-err">
              {freeLeft === 0 ? "You've used your free matched payments." : `The free plan can record ${freeLeft} more. Untick ${ticked.length - freeLeft!} to continue.`}{" "}
              <a href="/app/upgrade" style={{ color: "var(--electric)" }}>Upgrade to record them all</a>
            </p>}
            {err && <p className="ink-err">{err}</p>}
          </>
        )}
      </div>
    </>
  );
}

function ForwardBox({ address, items }: { address: string; items: InboxItem[] }) {
  const router = useRouter();
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  async function copy() {
    try { await navigator.clipboard.writeText(address); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* select manually */ }
  }
  async function dismiss(id: string) { setBusy(true); await closeInboxItem(id, "dismissed"); router.refresh(); setBusy(false); }
  async function rotate() {
    if (!confirm("Get a new forwarding address? The current one will stop working.")) return;
    setBusy(true); await newInboxAddress(); router.refresh(); setBusy(false);
  }
  const label = (s: string | null) => SOURCES.find((x) => x.id === s)?.label ?? "Statement";
  return (
    <div className="rc-card rc-fwd">
      <h2 className="rc-h">Or just forward it</h2>
      <p className="rc-sub">
        Email your statement (CSV or PDF) to your private Zarbill address. We read it, find the matches and email you a
        link to confirm them. Nothing is marked paid until you do. Tip: add it as a contact, or set your bank or Payoneer
        to send monthly statements straight to it.
      </p>
      <div className="rc-addr">
        <code>{address}</code>
        <button className="ink-btn ink-btn-primary" onClick={copy}>{copied ? "Copied" : "Copy address"}</button>
      </div>
      <small className="rc-hint">Password-protected PDFs can&apos;t be read: save an unlocked copy first. Keep this address private.</small>
      {items.length > 0 && (
        <div className="rc-inbox">
          {items.map((it) => (
            <div key={it.id} className={"rc-in-row " + it.status}>
              <div>
                <strong>{it.filename && it.filename !== "-" ? it.filename : "Email"}</strong>
                <span>{label(it.source)} · {new Date(it.received_at).toLocaleDateString("en-ZA", { day: "numeric", month: "short" })}
                  {it.status === "ready" ? ` · ${it.match_count ?? 0} of ${it.line_count ?? 0} matched` : ""}</span>
                {it.status === "failed" && it.error && <em>{it.error}</em>}
              </div>
              <div className="rc-in-go">
                {it.status === "ready" && <a className="ink-btn ink-btn-primary" href={`/app/reconcile?inbox=${it.id}`}>Review</a>}
                <button className="ink-btn ink-btn-ghost" disabled={busy} onClick={() => dismiss(it.id)}>Dismiss</button>
              </div>
            </div>
          ))}
        </div>
      )}
      <button className="rc-toggle" onClick={rotate} disabled={busy}>Get a new address</button>
    </div>
  );
}

const css = `
.rc-free { padding: 13px 16px; border-radius: 12px; background: rgba(79,255,176,0.06); border: 1px solid rgba(79,255,176,0.25); color: var(--muted2); font-size: 13px; line-height: 1.6; margin-bottom: 14px; max-width: 900px; }
.rc-free strong { color: var(--text); } .rc-free a { color: var(--electric); }
.rc-done .rc-free { margin: 18px 0 0; }
.rc-short { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin-top: 8px; font-size: 11.5px; color: var(--gold); }
.rc-short span { width: 100%; }
.rc-short button { background: var(--ink3); border: 1px solid var(--border2); color: var(--muted2); border-radius: 7px; padding: 6px 10px; font: inherit; font-family: 'Syne', sans-serif; cursor: pointer; }
.rc-short button[aria-pressed=true] { border-color: var(--electric); color: var(--electric); background: rgba(79,255,176,0.08); }
.rc-note { padding: 10px 14px; border-radius: 10px; background: rgba(255,201,64,0.08); border: 1px solid rgba(255,201,64,0.25); color: var(--gold); font-size: 13px; margin-bottom: 14px; }
.rc-fwd { margin-top: 18px; }
.rc-addr { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; margin: 4px 0 8px; }
.rc-addr code { flex: 1; min-width: 0; overflow-wrap: anywhere; font-family: 'JetBrains Mono', monospace; font-size: 13px; padding: 10px 12px; border-radius: 8px; background: var(--ink3); border: 1px solid var(--border2); color: var(--electric); }
.rc-inbox { margin-top: 16px; display: grid; gap: 8px; }
.rc-in-row { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; padding: 10px 12px; border: 1px solid var(--border); border-radius: 10px; background: var(--ink3); }
.rc-in-row > div:first-child { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.rc-in-row strong { font-size: 13px; overflow-wrap: anywhere; }
.rc-in-row span { font-size: 11px; color: var(--muted); font-family: 'JetBrains Mono', monospace; }
.rc-in-row em { font-size: 12px; color: var(--electric3); font-style: normal; }
.rc-in-row.ready { border-color: rgba(79,255,176,0.3); }
.rc-in-go { display: flex; gap: 8px; }
.ink-topbar { position: sticky; top: 0; z-index: 40; background: rgba(10,10,13,0.85); backdrop-filter: blur(20px); border-bottom: 1px solid var(--border); padding: 0 32px; height: 60px; display: flex; align-items: center; }
.ink-tb-title { font-size: 18px; font-weight: 700; letter-spacing: -0.3px; }
.ink-page { padding: 32px; }
.ink-btn { display: inline-flex; align-items: center; gap: 7px; padding: 9px 18px; border-radius: 8px; font-size: 13px; font-weight: 600; cursor: pointer; border: none; font-family: 'Syne', sans-serif; white-space: nowrap; text-decoration: none; }
.ink-btn-primary { background: var(--electric); color: var(--ink); box-shadow: 0 0 20px rgba(79,255,176,0.2); }
.ink-btn-primary:hover { background: #6fffbe; }
.ink-btn:disabled { opacity: 0.5; cursor: default; }
.ink-btn-ghost { background: rgba(255,255,255,0.04); color: var(--text); border: 1px solid var(--border2); }
.ink-fg label { display: block; font-family: 'JetBrains Mono', monospace; font-size: 10px; color: var(--muted); text-transform: uppercase; letter-spacing: 1.5px; margin-bottom: 7px; }
.ink-fg select, .rc-map select, .rc-tbl select { width: 100%; background: var(--ink3); border: 1px solid var(--border); border-radius: 8px; color: var(--text); padding: 9px 11px; font-family: 'Syne', sans-serif; font-size: 13px; outline: none; }
.ink-err { color: var(--electric3); font-size: 13px; margin: 14px 0 0; }
.rc-wrap { max-width: 1200px; }
.rc-card { background: var(--ink2); border: 1px solid var(--border); border-radius: 16px; padding: 24px; }
.rc-h { font-family: 'Instrument Serif', serif; font-weight: 400; font-size: 26px; margin: 0 0 8px; }
.rc-sub { color: var(--muted2); font-size: 13px; line-height: 1.7; margin: 0 0 20px; max-width: 760px; }
.rc-sub strong { color: var(--gold); font-weight: 600; }
.rc-grid { display: grid; grid-template-columns: 260px 1fr; gap: 18px; align-items: start; }
.rc-hint { display: block; color: var(--muted); font-size: 11px; margin-top: 7px; line-height: 1.5; }
.rc-drop { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; border: 1.5px dashed var(--border2); border-radius: 12px; padding: 26px 16px; cursor: pointer; position: relative; text-align: center; min-height: 92px; }
.rc-drop:hover { border-color: var(--electric); }
.rc-drop input { position: absolute; inset: 0; opacity: 0; cursor: pointer; }
.rc-drop strong { color: var(--electric); font-size: 14px; }
.rc-drop span { color: var(--muted); font-size: 12px; }
.rc-opts { display: grid; grid-template-columns: repeat(3, minmax(0, 240px)); gap: 16px; margin-top: 20px; align-items: end; }
.rc-check { display: flex; gap: 8px; align-items: center; font-size: 13px; color: var(--muted2); padding-bottom: 10px; cursor: pointer; }
.rc-check input { accent-color: var(--electric); }
.rc-toggle { background: none; border: none; color: var(--electric); font-size: 12px; cursor: pointer; padding: 0; margin-top: 14px; font-family: 'Syne', sans-serif; }
.rc-map { display: grid; grid-template-columns: 1fr 1fr; gap: 8px 24px; margin-top: 12px; }
.rc-map-row { display: grid; grid-template-columns: 1fr 1.2fr; gap: 10px; align-items: center; font-size: 12px; color: var(--muted2); }
.rc-map-row b { color: var(--electric3); }
.rc-actions { display: flex; gap: 10px; margin-top: 20px; justify-content: flex-end; flex-wrap: wrap; }
.rc-summary { display: flex; flex-wrap: wrap; gap: 8px 22px; font-size: 13px; color: var(--muted2); margin-bottom: 14px; }
.rc-summary b { color: var(--text); font-family: 'JetBrains Mono', monospace; }
.rc-summary .ok b { color: var(--electric); } .rc-summary .mid b { color: var(--gold); }
.rc-tbl-wrap { padding: 0; overflow-x: auto; }
.rc-tbl { width: 100%; border-collapse: collapse; font-size: 13px; }
.rc-tbl th { text-align: left; padding: 10px 12px; font-family: 'JetBrains Mono', monospace; font-size: 9.5px; letter-spacing: 1.3px; text-transform: uppercase; color: var(--muted); background: var(--ink3); white-space: nowrap; }
.rc-tbl td { padding: 12px; border-top: 1px solid var(--border); vertical-align: top; }
.rc-tbl .r { text-align: right; }
.rc-tbl .mono { font-family: 'JetBrains Mono', monospace; font-size: 12px; white-space: nowrap; }
.rc-tbl small { display: block; color: var(--muted); font-size: 10.5px; margin-top: 4px; line-height: 1.4; }
.rc-tbl .from { max-width: 260px; }
.rc-tbl .from small { overflow: hidden; text-overflow: ellipsis; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.rc-tbl .inv { min-width: 260px; }
.rc-tbl .conf { font-size: 11px; margin-top: 6px; line-height: 1.45; color: var(--muted2); }
.rc-tbl .conf.high { color: var(--electric); } .rc-tbl .conf.check { color: var(--gold); }
.rc-tbl .conf span { color: var(--muted); }
.rc-tbl .num { width: 96px; background: var(--ink3); border: 1px solid var(--border); border-radius: 6px; color: var(--text); padding: 7px 8px; font-family: 'JetBrains Mono', monospace; font-size: 12px; text-align: right; outline: none; }
.rc-tbl .num:focus { border-color: var(--electric); }
.rc-tbl .est { color: var(--gold); }
.rc-tbl .note { color: var(--electric2); max-width: 160px; margin-left: auto; }
.rc-tbl tr.dup td { opacity: 0.45; }
.rc-tbl .tag { display: inline-block; margin-top: 4px; font-size: 10px; background: rgba(110,110,136,0.25); padding: 2px 7px; border-radius: 8px; }
.rc-tbl input[type=checkbox] { accent-color: var(--electric); width: 16px; height: 16px; margin-top: 2px; }
.rc-skipped { margin: 14px 0 0; color: var(--muted); font-size: 12px; }
.rc-skipped summary { cursor: pointer; margin-bottom: 6px; }
.rc-skipped div { padding: 3px 0; }
.rc-bar { margin-top: 16px; display: flex; justify-content: space-between; align-items: center; gap: 16px; flex-wrap: wrap; font-size: 12px; color: var(--muted2); }
.rc-bar .rc-actions { margin-top: 0; }
.rc-done h3 { margin: 0 0 8px; font-size: 20px; }
.rc-done p { color: var(--muted2); font-size: 13px; line-height: 1.7; margin: 0; }
.rc-errs { color: var(--electric3); font-size: 12px; }
@media (max-width: 760px) {
  .ink-page { padding: 20px 16px; }
  .rc-grid, .rc-opts, .rc-map { grid-template-columns: 1fr; }
  /* Each payment becomes a card: who paid and how much, then the invoice, then the amounts. */
  .rc-tbl-wrap { background: none; border: 0; overflow: visible; }
  .rc-tbl, .rc-tbl tbody { display: block; } .rc-tbl thead { display: none; }
  .rc-tbl tr { display: grid; grid-template-columns: 26px repeat(3, minmax(0, 1fr)); gap: 4px 10px; background: var(--ink2); border: 1px solid var(--border); border-radius: 14px; padding: 14px; margin-bottom: 12px; }
  .rc-tbl td { padding: 0; border: 0; }
  .rc-tbl td:nth-child(1) { grid-area: 1 / 1 / 3 / 2; }
  .rc-tbl td.from { grid-area: 1 / 2 / 2 / 4; max-width: none; font-size: 14px; }
  .rc-tbl td:nth-child(4) { grid-area: 1 / 4 / 2 / 5; }
  .rc-tbl td:nth-child(2) { grid-area: 2 / 2 / 3 / 5; color: var(--muted2); font-size: 11.5px; }
  .rc-tbl td.inv { grid-area: 3 / 1 / 4 / 5; min-width: 0; margin-top: 8px; }
  .rc-tbl .conf { font-size: 12px; } .rc-tbl .conf span { color: var(--muted2); }
  .rc-tbl td.val { grid-row: 4; text-align: left; margin-top: 10px; min-width: 0; }
  .rc-tbl td.val:nth-child(6) { grid-column: 1 / 3; } .rc-tbl td.val:nth-child(7) { grid-column: 3; } .rc-tbl td.val:nth-child(8) { grid-column: 4; }
  .rc-tbl td.val::before { content: attr(data-label); display: block; font-size: 11px; color: var(--muted2); margin-bottom: 4px; white-space: nowrap; }
  .rc-tbl tr.bare td.val { display: none; }
  .rc-tbl .num { width: 100%; } .rc-tbl .note { margin: 4px 0 0; max-width: none; }
  .rc-short button { padding: 10px 14px; font-size: 13px; } .rc-short { font-size: 12.5px; }
}
`;
