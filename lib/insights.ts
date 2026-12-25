// lib/insights.ts
// -----------------------------------------------------------------------------
// Pure, explainable maths behind Insights, Follow-ups and smarter reminders.
// No database access here: callers pass rows in, so it is easy to test and the
// same rules are used everywhere.
//
//   clientProfiles  — how each client actually pays (average days late)
//   forecast        — expected cash in the next 30/60/90 days, in home currency
//   fxSummary       — fees and exchange-rate gains/losses on foreign payments,
//                     and what each payment provider (Payoneer, Wise…) costs
//   costOfGettingPaid — invoiced, minus fees and rate difference, equals landed
//   clientReport    — income, speed and risk per client, plus things worth knowing
//   nextStep        — the recommended collection action for one invoice
// -----------------------------------------------------------------------------
import { addInterval, balanceDue, daysBetween, round2, toHome } from "@/lib/format";

export type InvoiceRow = {
  id: string; number: string; client_id: string | null; status: string;
  issue_date: string | null; due_date: string | null; paid_date: string | null;
  total: number; amount_paid: number; currency: string | null; fx_rate: number | null;
  recurring: string | null; recur_next_date: string | null;
  viewed_at: string | null; reminders_sent: number; sent_at: string | null;
  last_reminder_at?: string | null;
  disputed_at?: string | null; dispute_note?: string | null;
};
export type PaymentRow = {
  invoice_id: string; amount: number; home_amount: number | null; fee: number; paid_on: string;
  source?: string | null; method?: string | null;
};

const PROVIDERS: Record<string, string> = {
  wise: "Wise", paypal: "PayPal", payoneer: "Payoneer", grey: "Grey", fnb: "FNB", capitec: "Capitec",
};

/** Which provider a payment came through: the statement it was matched from, else the method typed in. */
export function providerOf(p: { source?: string | null; method?: string | null }): string {
  if (p.source && PROVIDERS[p.source]) return PROVIDERS[p.source];
  const m = (p.method || "").trim();
  const low = m.toLowerCase();
  for (const [k, label] of Object.entries(PROVIDERS)) if (low.includes(k) || (k === "wise" && low.includes("transferwise"))) return label;
  if (p.source === "bank" || low === "bank" || low === "bank transfer" || low === "eft") return "Bank transfer";
  return m || "Not specified";
}

export type ProviderCost = {
  provider: string; count: number;
  gross: number;     // value before fees, in home currency
  received: number;  // what landed, in home currency
  fees: number;      // home currency
  gainLoss: number;  // exchange difference vs the invoice rate (foreign payments only)
  cost: number;      // fees minus any exchange gain (a loss adds to the cost) = invoiced value − received
  costPct: number | null; // cost as % of the invoiced value
  /** The same, for foreign-currency payments only: the fair basis for comparing providers. */
  foreign: { count: number; invoiced: number; cost: number };
};

export type ProfileLabel = "new" | "reliable" | "a little late" | "slow";
export type ClientProfile = { paidCount: number; avgDaysLate: number; label: ProfileLabel; summary: string };

/** How a client has paid in the past, from invoices with both a due date and a paid date. */
export function clientProfiles(invoices: InvoiceRow[]): Map<string, ClientProfile> {
  const late = new Map<string, number[]>();
  for (const i of invoices) {
    if (i.status !== "paid" || !i.client_id || !i.due_date || !i.paid_date) continue;
    const arr = late.get(i.client_id) ?? [];
    arr.push(daysBetween(i.due_date, i.paid_date));
    late.set(i.client_id, arr);
  }
  const out = new Map<string, ClientProfile>();
  for (const [id, arr] of late) {
    const avg = Math.round(arr.reduce((s, d) => s + d, 0) / arr.length);
    const label: ProfileLabel = avg <= 2 ? "reliable" : avg <= 10 ? "a little late" : "slow";
    const summary = label === "reliable" ? "Usually pays on time" : `Usually pays ${avg} days late`;
    out.set(id, { paidCount: arr.length, avgDaysLate: avg, label, summary: summary + ` (${arr.length} paid)` });
  }
  return out;
}

export function profileFor(profiles: Map<string, ClientProfile>, clientId: string | null): ClientProfile {
  return (clientId && profiles.get(clientId)) || { paidCount: 0, avgDaysLate: 0, label: "new", summary: "No payment history yet" };
}

// ---------------------------------------------------------------------------
export type ForecastRow = {
  date: string; ref: string; invoiceId: string | null; clientId: string | null;
  home: number; amount: number; currency: string; kind: "open" | "overdue" | "recurring"; basis: string;
};
export type Forecast = {
  overdue: { amount: number; count: number };
  buckets: { label: string; from: number; to: number; amount: number; count: number }[];
  rows: ForecastRow[];
};

export function forecast(invoices: InvoiceRow[], homeCur: string, today: string, horizon = 90): Forecast {
  const profiles = clientProfiles(invoices);
  const rows: ForecastRow[] = [];
  const end = addInterval(today, "weekly", Math.ceil(horizon / 7));

  for (const i of invoices) {
    if (i.status === "draft" || i.status === "paid") continue;
    const bal = balanceDue(i);
    if (bal <= 0 || !i.due_date) continue;
    const p = profileFor(profiles, i.client_id);
    const shift = Math.max(0, p.avgDaysLate);
    const expected = addDays(i.due_date, shift);
    const cur = i.currency || homeCur;
    if (i.due_date < today) {
      rows.push({ date: today, ref: i.number, invoiceId: i.id, clientId: i.client_id, home: toHome(bal, i.fx_rate), amount: bal, currency: cur, kind: "overdue",
        basis: `Overdue since ${i.due_date}` });
    } else {
      rows.push({ date: expected > today ? expected : today, ref: i.number, invoiceId: i.id, clientId: i.client_id, home: toHome(bal, i.fx_rate), amount: bal, currency: cur, kind: "open",
        basis: shift > 0 ? `Due ${i.due_date}; ${p.summary.toLowerCase()}` : `Due ${i.due_date}` });
    }
  }

  // Future copies of recurring invoices that haven't been created yet.
  for (const t of invoices) {
    if (!t.recurring || !t.recur_next_date || !t.issue_date || !["unpaid", "paid"].includes(t.status)) continue;
    const p = profileFor(profiles, t.client_id);
    const term = t.due_date ? Math.max(0, daysBetween(t.issue_date, t.due_date)) : 30;
    const cur = t.currency || homeCur;
    let k = 0, occ = t.recur_next_date;
    // walk the schedule anchored on the original issue date (no month-end drift)
    while (k < 1000 && addInterval(t.issue_date, t.recurring, k) < t.recur_next_date) k++;
    for (; k < 1000; k++) {
      occ = addInterval(t.issue_date, t.recurring, k);
      const payDate = addDays(occ, term + Math.max(0, p.avgDaysLate));
      if (payDate > end) break;
      if (payDate < today) continue;
      rows.push({ date: payDate, ref: `${t.number} (next ${t.recurring} copy, ${occ})`, invoiceId: null, clientId: t.client_id,
        home: toHome(t.total, t.fx_rate), amount: Number(t.total), currency: cur, kind: "recurring",
        basis: `Recurring ${t.recurring}; invoice on ${occ}, due ${addDays(occ, term)}` });
    }
  }

  rows.sort((a, b) => a.date.localeCompare(b.date));
  const buckets = [
    { label: "Next 30 days", from: 0, to: 30, amount: 0, count: 0 },
    { label: "31–60 days", from: 31, to: 60, amount: 0, count: 0 },
    { label: "61–90 days", from: 61, to: 90, amount: 0, count: 0 },
  ];
  const overdue = { amount: 0, count: 0 };
  for (const r of rows) {
    if (r.kind === "overdue") { overdue.amount = round2(overdue.amount + r.home); overdue.count++; continue; }
    const d = daysBetween(today, r.date);
    const b = buckets.find((x) => d >= x.from && d <= x.to);
    if (b) { b.amount = round2(b.amount + r.home); b.count++; }
  }
  return { overdue, buckets, rows };
}

function addDays(iso: string, n: number): string {
  const d = new Date(iso.slice(0, 10) + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
export type FxLine = {
  invoiceNumber: string; paidOn: string; currency: string; amount: number;
  expectedHome: number; receivedHome: number; fee: number; gainLoss: number; effectiveRate: number | null; invoiceRate: number | null;
};
export type FxSummary = {
  fees: number; feesForeign: number; gainLoss: number; foreignReceived: number;
  byCurrency: { currency: string; amount: number; received: number; fees: number; gainLoss: number }[];
  byProvider: ProviderCost[];
  lines: FxLine[];
};

/** Fees on all payments, exchange gain/loss on foreign ones, and the cost per provider (home currency). */
export function fxSummary(payments: PaymentRow[], invoices: InvoiceRow[], homeCur: string, since: string, until = "9999-12-31"): FxSummary {
  const byId = new Map(invoices.map((i) => [i.id, i]));
  const out: FxSummary = { fees: 0, feesForeign: 0, gainLoss: 0, foreignReceived: 0, byCurrency: [], byProvider: [], lines: [] };
  const per = new Map<string, { currency: string; amount: number; received: number; fees: number; gainLoss: number }>();
  const prov = new Map<string, ProviderCost>();

  for (const p of payments) {
    if (p.paid_on < since || p.paid_on > until) continue;
    const inv = byId.get(p.invoice_id);
    if (!inv) continue;
    const fee = Number(p.fee || 0);
    out.fees = round2(out.fees + fee);
    const cur = inv.currency || homeCur;

    // Per provider: every payment counts, home-currency ones too.
    const foreign = cur !== homeCur;
    const rateP = foreign && Number(inv.fx_rate) > 0 ? Number(inv.fx_rate) : 1;
    const recv = p.home_amount != null ? Number(p.home_amount) : round2(Number(p.amount) * rateP - fee);
    const glP = foreign && Number(inv.fx_rate) > 0 ? round2(recv + fee - Number(p.amount) * rateP) : 0;
    const name = providerOf(p);
    const pc = prov.get(name) ?? { provider: name, count: 0, gross: 0, received: 0, fees: 0, gainLoss: 0, cost: 0, costPct: null, foreign: { count: 0, invoiced: 0, cost: 0 } };
    pc.count++; pc.received = round2(pc.received + recv); pc.fees = round2(pc.fees + fee);
    pc.gross = round2(pc.gross + recv + fee); pc.gainLoss = round2(pc.gainLoss + glP);
    if (foreign) {
      pc.foreign.count++;
      pc.foreign.invoiced = round2(pc.foreign.invoiced + recv + fee - glP);
      pc.foreign.cost = round2(pc.foreign.cost + fee - glP);
    }
    prov.set(name, pc);

    if (!foreign) continue;

    const received = Number(p.home_amount ?? 0);
    const rate = Number(inv.fx_rate) > 0 ? Number(inv.fx_rate) : null;
    const expected = rate ? round2(Number(p.amount) * rate) : round2(received + fee);
    const gl = round2(received + fee - expected);
    out.feesForeign = round2(out.feesForeign + fee);
    out.gainLoss = round2(out.gainLoss + gl);
    out.foreignReceived = round2(out.foreignReceived + received);
    out.lines.push({
      invoiceNumber: inv.number, paidOn: p.paid_on, currency: cur, amount: Number(p.amount),
      expectedHome: expected, receivedHome: received, fee, gainLoss: gl,
      effectiveRate: Number(p.amount) > 0 ? round2(((received + fee) / Number(p.amount)) * 10000) / 10000 : null,
      invoiceRate: rate,
    });
    const c = per.get(cur) ?? { currency: cur, amount: 0, received: 0, fees: 0, gainLoss: 0 };
    c.amount = round2(c.amount + Number(p.amount)); c.received = round2(c.received + received);
    c.fees = round2(c.fees + fee); c.gainLoss = round2(c.gainLoss + gl);
    per.set(cur, c);
  }
  out.byCurrency = Array.from(per.values());
  out.byProvider = Array.from(prov.values()).map((pc) => {
    const cost = round2(pc.fees - pc.gainLoss);
    // cost = invoiced value (at the invoice rate) − what landed, so divide by the invoiced value.
    const invoiced = round2(pc.gross - pc.gainLoss);
    return { ...pc, cost, costPct: invoiced > 0 ? Math.round((cost / invoiced) * 1000) / 10 : null };
  }).sort((a, b) => b.cost - a.cost || b.gross - a.gross);
  out.lines.sort((a, b) => b.paidOn.localeCompare(a.paidOn));
  return out;
}

// ---------------------------------------------------------------------------
export type PaidCost = {
  invoiced: number; fees: number; rateDiff: number; landed: number; // home currency: invoiced − fees + rateDiff = landed
  cost: number; costPct: number | null; count: number; estimated: number;
};

/** The whole journey from invoiced to landed, for one period, in the home currency. */
export function costOfGettingPaid(fx: FxSummary, estimated = 0): PaidCost {
  const sum = (f: (p: ProviderCost) => number) => round2(fx.byProvider.reduce((s, p) => s + f(p), 0));
  const fees = sum((p) => p.fees), rateDiff = sum((p) => p.gainLoss), landed = sum((p) => p.received);
  const invoiced = round2(landed + fees - rateDiff), cost = round2(fees - rateDiff);
  return { invoiced, fees, rateDiff, landed, cost, estimated,
    costPct: invoiced > 0 ? Math.round((cost / invoiced) * 1000) / 10 : null,
    count: fx.byProvider.reduce((s, p) => s + p.count, 0) };
}

export type Period = { id: string; label: string; from: string; to: string };

/** Periods to look at. Rand accounts get the South African tax year (March to February). */
export function moneyPeriods(home: string, today: string): Period[] {
  const y = Number(today.slice(0, 4)), m = Number(today.slice(5, 7));
  const p2 = (n: number) => String(n).padStart(2, "0");
  const lastDay = (yy: number, mm: number) => new Date(Date.UTC(yy, mm, 0)).getUTCDate();
  const py = m === 1 ? y - 1 : y, pm = m === 1 ? 12 : m - 1;
  const sa = home === "ZAR", start = sa ? (m >= 3 ? y : y - 1) : y;
  return [
    sa ? { id: "year", label: "This tax year", from: `${start}-03-01`, to: today }
       : { id: "year", label: "This year", from: `${y}-01-01`, to: today },
    { id: "month", label: "This month", from: `${y}-${p2(m)}-01`, to: today },
    { id: "last", label: "Last month", from: `${py}-${p2(pm)}-01`, to: `${py}-${p2(pm)}-${p2(lastDay(py, pm))}` },
  ];
}

// ---------------------------------------------------------------------------
export type Risk = "low" | "medium" | "high" | "new";
export type ClientLine = {
  id: string; name: string;
  income: number;            // received in the last 12 months, before fees, home currency
  share: number;             // % of all income in that time
  avgDaysToPay: number | null; onTimePct: number | null; paidCount: number;
  owed: number; risk: Risk;
};
export type ClientNote = { tone: "warn" | "info"; title: string; detail: string };
export type ClientReport = { rows: ClientLine[]; notes: ClientNote[] };

/** Paid within 2 days of the due date counts as on time (weekends and bank delays). */
const GRACE_DAYS = 2;
const MIN_HISTORY = 3;

/** Income, speed and risk per client, with plain-language things worth knowing. */
export function clientReport(invoices: InvoiceRow[], payments: PaymentRow[], names: Map<string, string>, today: string): ClientReport {
  const yearAgo = addInterval(today, "annually", -1);
  const byId = new Map(invoices.map((i) => [i.id, i]));
  const income = new Map<string, number>();
  let total = 0;
  for (const p of payments) {
    const inv = byId.get(p.invoice_id);
    if (!inv?.client_id || p.paid_on < yearAgo) continue;
    const v = p.home_amount != null ? Number(p.home_amount) + Number(p.fee || 0) : toHome(p.amount, inv.fx_rate);
    income.set(inv.client_id, round2((income.get(inv.client_id) || 0) + v)); total += v;
  }

  const issued = invoices.filter((i) => i.status !== "draft" && i.client_id);
  const groups = new Map<string, InvoiceRow[]>();
  for (const i of issued) { const g = groups.get(i.client_id!) ?? []; g.push(i); groups.set(i.client_id!, g); }

  const rows: ClientLine[] = [];
  const notes: ClientNote[] = [];
  const avg = (a: number[]) => Math.round(a.reduce((s, x) => s + x, 0) / a.length);

  for (const [id, list] of groups) {
    const name = names.get(id) || "Unnamed client";
    const paid = list.filter((i) => i.status === "paid" && i.paid_date && i.due_date && i.issue_date)
      .sort((a, b) => a.paid_date!.localeCompare(b.paid_date!));
    const late = paid.map((i) => daysBetween(i.due_date!, i.paid_date!));
    const onTime = late.filter((d) => d <= GRACE_DAYS).length;
    const onTimePct = paid.length ? Math.round((onTime / paid.length) * 100) : null;
    const avgLate = paid.length ? avg(late) : 0;
    const owed = round2(list.filter((i) => i.status !== "paid").reduce((s, i) => s + toHome(balanceDue(i), i.fx_rate), 0));
    const risk: Risk = paid.length < MIN_HISTORY ? "new"
      : onTimePct! < 50 || avgLate > 14 ? "high" : onTimePct! < 80 || avgLate > 5 ? "medium" : "low";
    const inc = income.get(id) || 0;
    rows.push({ id, name, income: inc, share: total > 0 ? Math.round((inc / total) * 100) : 0,
      avgDaysToPay: paid.length ? avg(paid.map((i) => Math.max(0, daysBetween(i.issue_date!, i.paid_date!)))) : null,
      onTimePct, paidCount: paid.length, owed, risk });

    let streak = 0;
    for (let k = late.length - 1; k >= 0 && late[k] > GRACE_DAYS; k--) streak++;
    if (streak >= 3) notes.push({ tone: "warn", title: `${name} has paid late ${streak} times in a row`,
      detail: `On average ${avg(late.slice(-streak))} days after the due date. Consider asking for a deposit, or a shorter due date, on the next job.` });

    // Regular client who has stopped being invoiced.
    const dates = list.map((i) => i.issue_date).filter(Boolean).sort() as string[];
    if (dates.length >= 4 && !list.some((i) => i.recurring && i.recur_next_date)) {
      const gaps = dates.slice(1).map((d, k) => daysBetween(dates[k], d)).sort((a, b) => a - b);
      const usual = gaps[Math.floor(gaps.length / 2)], quiet = daysBetween(dates[dates.length - 1], today);
      if (quiet > Math.max(45, usual * 2) && quiet <= 365 && inc > 0) notes.push({ tone: "info", title: `${name} has gone quiet`,
        detail: `You usually invoice them every ${Math.max(1, usual)} days or so, but the last one was ${quiet} days ago. It might be worth getting in touch.` });
    }
  }
  rows.sort((a, b) => b.income - a.income || b.owed - a.owed);

  const top = rows[0];
  if (top && top.share >= 50 && rows.filter((r) => r.income > 0).length >= 2) notes.unshift({ tone: "warn", title: `${top.name} brings in ${top.share}% of your income`,
    detail: "That's a lot riding on one client. If they leave or pay late, you'll feel it. Winning one or two more regular clients would spread the risk." });

  // Is everyone paying faster or slower than before?
  const speeds = (from: string, to: string) => issued.filter((i) => i.status === "paid" && i.paid_date && i.issue_date && i.paid_date > from && i.paid_date <= to)
    .map((i) => Math.max(0, daysBetween(i.issue_date!, i.paid_date!)));
  const q = addDays(today, -90), recent = speeds(q, today), before = speeds(yearAgo, q);
  if (recent.length >= 3 && before.length >= 3) {
    const diff = avg(recent) - avg(before);
    if (Math.abs(diff) >= 5) notes.push({ tone: diff > 0 ? "warn" : "info", title: `Clients are paying ${Math.abs(diff)} days ${diff > 0 ? "slower" : "faster"} than before`,
      detail: `${avg(recent)} days on average over the last 3 months, against ${avg(before)} days in the months before that.` });
  }
  return { rows, notes };
}

// ---------------------------------------------------------------------------
export type NextStep = { priority: number; title: string; detail: string; tone: "friendly" | "firm" | "final" };

/** The most useful thing to do next about an unpaid invoice, and why. */
export function nextStep(inv: InvoiceRow, profile: ClientProfile, today: string): NextStep {
  const overdueDays = inv.due_date ? daysBetween(inv.due_date, today) : 0;
  const partial = Number(inv.amount_paid) > 0;
  if (inv.disputed_at) {
    return { priority: 5, tone: "friendly", title: "Disputed",
      detail: "Reminders are paused until you resolve it." + (inv.dispute_note ? " Note: " + inv.dispute_note : "") };
  }
  // Has Zarbill actually emailed this invoice (or a reminder) to the client?
  const emailed = !!inv.sent_at || !!inv.last_reminder_at;

  if (!emailed && overdueDays > -7) {
    return { priority: overdueDays > 0 ? 90 : 45, tone: "friendly", title: "Send the invoice",
      detail: "It hasn't been emailed from Zarbill, so there's no record the client has it. Send it so reminders and tracking can kick in." };
  }
  if (overdueDays <= 0) {
    return { priority: 10, tone: "friendly", title: "Nothing needed yet",
      detail: overdueDays === 0 ? "Due today." : `Due in ${-overdueDays} day${overdueDays === -1 ? "" : "s"}. A heads-up email goes out automatically 3 days before.` };
  }
  if (!inv.viewed_at) {
    return { priority: 85, tone: "friendly", title: "Check they received it",
      detail: `Overdue ${overdueDays} days and the invoice link hasn't been opened. The email may have gone to spam or the wrong address.` };
  }
  if (partial) {
    return { priority: 70, tone: "friendly", title: "Thank them and ask for the rest",
      detail: "Part of it is paid. Acknowledge that and ask when the balance will follow." };
  }
  if (inv.reminders_sent >= 3 && inv.last_reminder_at) {
    return { priority: 95, tone: "final", title: "Follow up personally",
      detail: `All automatic reminders have gone out and it's ${overdueDays} days overdue. A personal email or a call works best now.` };
  }
  if (profile.label === "slow" || overdueDays > 21) {
    return { priority: 80, tone: "firm", title: "Ask for a payment date",
      detail: profile.label === "slow"
        ? `${profile.summary}. Ask directly when payment will be made.`
        : `${overdueDays} days overdue. Ask directly when payment will be made.` };
  }
  if (profile.label === "reliable") {
    return { priority: 50, tone: "friendly", title: "Gentle nudge",
      detail: `${profile.summary}, so this has probably slipped through the cracks.` };
  }
  return { priority: 60, tone: "friendly", title: "Friendly reminder",
    detail: `Opened but unpaid, ${overdueDays} days overdue.` };
}
