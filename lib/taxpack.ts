// lib/taxpack.ts
// -----------------------------------------------------------------------------
// The Tax pack: everything an accountant asks for at tax time, for one period,
// in the account's home currency. Pro feature. Pure function (no database), so
// it is easy to test; app/app/tax-pack/download/route.ts fetches rows and zips.
//
// Income is on a cash basis (when money was received). Invoices issued in the
// period are listed separately for anyone who reports on an invoice basis (VAT).
// -----------------------------------------------------------------------------
/* eslint-disable @typescript-eslint/no-explicit-any */
import { toCSV } from "@/lib/csv";
import { curOf, round2 } from "@/lib/format";
import { fxSummary, providerOf, type InvoiceRow, type PaymentRow } from "@/lib/insights";

export type TaxPackInput = {
  tenant: any; clients: any[]; invoices: any[]; payments: any[];
  from: string; to: string; today: string; // YYYY-MM-DD
};

export type TaxPackTotals = {
  invoiced: number; received: number; fees: number; gainLoss: number; gross: number;
  issuedCount: number; issuedExVat: number; issuedVat: number; issuedTotal: number;
  outstanding: number; paymentCount: number; estimatedCount: number;
};

const m2 = (n: number) => round2(n).toFixed(2);
const dmy = (iso: string | null | undefined) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : "");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const monthLabel = (ym: string) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));

/** South African tax years run 1 March to the end of February. */
export function saTaxYear(today: string, back = 0): { from: string; to: string; label: string } {
  const y = Number(today.slice(0, 4)), mo = Number(today.slice(5, 7));
  const start = (mo >= 3 ? y : y - 1) - back;
  const end = start + 1;
  const leap = (end % 4 === 0 && end % 100 !== 0) || end % 400 === 0;
  return { from: `${start}-03-01`, to: `${end}-02-${leap ? 29 : 28}`, label: `${start}/${String(end).slice(2)} tax year` };
}

/** Tax on an invoice, worked out the same way the invoice itself does (tax on the subtotal). */
export function invoiceTax(i: any): number {
  return round2(Number(i.subtotal || 0) * (Number(i.tax_rate || 0) / 100));
}

export function buildTaxPack(d: TaxPackInput): { files: { name: string; data: string }[]; totals: TaxPackTotals } {
  const { tenant, clients, from, to } = d;
  const home = tenant.currency || "ZAR";
  const clientName = new Map(clients.map((c) => [c.id, c.name as string]));
  const invoices = d.invoices.filter((i) => i.status !== "draft");
  const invById = new Map(invoices.map((i) => [i.id, i]));
  const files: { name: string; data: string }[] = [];
  const add = (name: string, header: string[], rows: (string | number | null | undefined)[][]) =>
    files.push({ name, data: toCSV(header, rows) });

  // ---- Income received (cash basis) -----------------------------------------
  const pays = d.payments
    .filter((p) => p.paid_on >= from && p.paid_on <= to && invById.has(p.invoice_id))
    .sort((a, b) => a.paid_on.localeCompare(b.paid_on));

  type Line = { p: any; inv: any; cur: string; invoiced: number; received: number; fee: number; gl: number; provider: string };
  const lines: Line[] = pays.map((p) => {
    const inv = invById.get(p.invoice_id);
    const cur = curOf(inv, home);
    const foreign = cur !== home;
    const rate = foreign && Number(inv.fx_rate) > 0 ? Number(inv.fx_rate) : 1;
    const fee = round2(Number(p.fee || 0));
    const invoiced = round2(Number(p.amount) * rate);             // value at the invoice's rate
    const received = p.home_amount != null ? round2(Number(p.home_amount)) : round2(invoiced - fee);
    const gl = foreign && Number(inv.fx_rate) > 0 ? round2(received + fee - invoiced) : 0;
    return { p, inv, cur, invoiced, received, fee, gl, provider: providerOf(p) };
  });

  const sum = (f: (l: Line) => number) => round2(lines.reduce((s, l) => s + f(l), 0));
  const totals: TaxPackTotals = {
    invoiced: sum((l) => l.invoiced), received: sum((l) => l.received), fees: sum((l) => l.fee),
    gainLoss: sum((l) => l.gl), gross: sum((l) => l.received + l.fee),
    issuedCount: 0, issuedExVat: 0, issuedVat: 0, issuedTotal: 0, outstanding: 0,
    paymentCount: lines.length, estimatedCount: lines.filter((l) => l.p.home_estimated).length,
  };

  add("income-received.csv",
    ["Date received", "Invoice", "Client", "Invoice currency", "Amount (invoice currency)", "Invoice rate",
     `Invoiced value (${home})`, `Fees (${home})`, `Exchange gain/loss (${home})`, `Landed in account (${home})`,
     "Effective rate", "Provider", `${home} amount estimated?`],
    [
      ...lines.map((l) => [dmy(l.p.paid_on), l.inv.number, clientName.get(l.inv.client_id) || "", l.cur, m2(Number(l.p.amount)),
        l.cur !== home && Number(l.inv.fx_rate) > 0 ? Number(l.inv.fx_rate).toFixed(4) : "",
        m2(l.invoiced), m2(l.fee), l.cur !== home ? m2(l.gl) : "", m2(l.received),
        l.cur !== home && Number(l.p.amount) > 0 ? ((l.received + l.fee) / Number(l.p.amount)).toFixed(4) : "",
        l.provider, l.p.home_estimated ? "yes - check" : ""]),
      [],
      ["TOTAL", "", "", "", "", "", m2(totals.invoiced), m2(totals.fees), m2(totals.gainLoss), m2(totals.received), "", "", ""],
    ]);

  // ---- By month ---------------------------------------------------------------
  const months: string[] = [];
  for (let y = Number(from.slice(0, 4)), mo = Number(from.slice(5, 7)); `${y}-${String(mo).padStart(2, "0")}` <= to.slice(0, 7); ) {
    months.push(`${y}-${String(mo).padStart(2, "0")}`);
    if (++mo > 12) { mo = 1; y++; }
    if (months.length > 60) break;
  }
  const byMonth = months.map((ym) => {
    const ls = lines.filter((l) => l.p.paid_on.startsWith(ym));
    const s = (f: (l: Line) => number) => round2(ls.reduce((a, l) => a + f(l), 0));
    return { ym, count: ls.length, gross: s((l) => l.received + l.fee), fees: s((l) => l.fee), gl: s((l) => l.gl), received: s((l) => l.received) };
  });
  add("income-by-month.csv",
    ["Month", "Payments", `Income before fees (${home})`, `Fees (${home})`, `Exchange gain/loss (${home})`, `Landed in account (${home})`],
    [...byMonth.map((r) => [monthLabel(r.ym), r.count, m2(r.gross), m2(r.fees), m2(r.gl), m2(r.received)]),
      [], ["TOTAL", totals.paymentCount, m2(totals.gross), m2(totals.fees), m2(totals.gainLoss), m2(totals.received)]]);

  // ---- By client --------------------------------------------------------------
  const perClient = new Map<string, { name: string; count: number; gross: number; fees: number; received: number }>();
  for (const l of lines) {
    const name = clientName.get(l.inv.client_id) || "(no client)";
    const r = perClient.get(name) ?? { name, count: 0, gross: 0, fees: 0, received: 0 };
    r.count++; r.gross = round2(r.gross + l.received + l.fee); r.fees = round2(r.fees + l.fee); r.received = round2(r.received + l.received);
    perClient.set(name, r);
  }
  const clientRows = Array.from(perClient.values()).sort((a, b) => b.gross - a.gross);
  add("income-by-client.csv", ["Client", "Payments", `Income before fees (${home})`, `Fees (${home})`, `Landed in account (${home})`],
    [...clientRows.map((r) => [r.name, r.count, m2(r.gross), m2(r.fees), m2(r.received)]),
      [], ["TOTAL", totals.paymentCount, m2(totals.gross), m2(totals.fees), m2(totals.received)]]);

  // ---- Fees by provider ---------------------------------------------------------
  const fx = fxSummary(d.payments as PaymentRow[], invoices as InvoiceRow[], home, from, to);
  add("fees-by-provider.csv",
    ["Provider", "Payments", `Fees (${home})`, `Exchange gain/loss (${home})`, `Total cost (${home})`, "Cost as % of invoiced", `Landed in account (${home})`],
    [...fx.byProvider.map((p) => [p.provider, p.count, m2(p.fees), m2(p.gainLoss), m2(p.cost), p.costPct === null ? "" : p.costPct.toFixed(1) + "%", m2(p.received)]),
      [], ["TOTAL", totals.paymentCount, m2(totals.fees), m2(totals.gainLoss), m2(round2(totals.fees - totals.gainLoss)), "", m2(totals.received)]]);

  // ---- Invoices issued in the period (invoice basis, with VAT) -------------------
  const issued = invoices.filter((i) => i.issue_date && i.issue_date >= from && i.issue_date <= to)
    .sort((a, b) => String(a.issue_date).localeCompare(String(b.issue_date)) || String(a.number).localeCompare(String(b.number)));
  const issuedRows = issued.map((i) => {
    const cur = curOf(i, home);
    const rate = cur !== home && Number(i.fx_rate) > 0 ? Number(i.fx_rate) : 1;
    const tax = invoiceTax(i);
    const exVat = round2(Number(i.total || 0) - tax);
    totals.issuedCount++;
    totals.issuedExVat = round2(totals.issuedExVat + exVat * rate);
    totals.issuedVat = round2(totals.issuedVat + tax * rate);
    totals.issuedTotal = round2(totals.issuedTotal + Number(i.total || 0) * rate);
    return [i.number, dmy(i.issue_date), dmy(i.due_date), clientName.get(i.client_id) || "", cur,
      m2(exVat), Number(i.tax_rate || 0), m2(tax), m2(Number(i.total || 0)),
      cur !== home ? rate.toFixed(4) : "", m2(exVat * rate), m2(tax * rate), m2(Number(i.total || 0) * rate),
      i.status === "paid" ? "paid" : Number(i.amount_paid || 0) > 0 ? "part paid" : "unpaid"];
  });
  add("invoices-issued.csv",
    ["Invoice", "Date", "Due", "Client", "Currency", "Excl. tax", "Tax %", "Tax", "Total", "Invoice rate",
     `Excl. tax (${home})`, `Tax (${home})`, `Total (${home})`, "Status now"],
    [...issuedRows, [], ["TOTAL", "", "", "", "", "", "", "", "", "", m2(totals.issuedExVat), m2(totals.issuedVat), m2(totals.issuedTotal), ""]]);

  // ---- Owed to you at the end of the period (debtors) -------------------------------
  const paidBy = new Map<string, number>();
  for (const p of d.payments) if (p.paid_on <= to) paidBy.set(p.invoice_id, round2((paidBy.get(p.invoice_id) || 0) + Number(p.amount)));
  const owed = invoices
    .filter((i) => i.issue_date && i.issue_date <= to)
    .map((i) => ({ i, bal: round2(Number(i.total || 0) - (paidBy.get(i.id) || 0)) }))
    .filter((x) => x.bal > 0.005)
    .sort((a, b) => String(a.i.issue_date).localeCompare(String(b.i.issue_date)));
  const owedRows = owed.map(({ i, bal }) => {
    const cur = curOf(i, home);
    const rate = cur !== home && Number(i.fx_rate) > 0 ? Number(i.fx_rate) : 1;
    totals.outstanding = round2(totals.outstanding + bal * rate);
    return [i.number, clientName.get(i.client_id) || "", dmy(i.issue_date), dmy(i.due_date), cur, m2(Number(i.total || 0)), m2(bal), m2(bal * rate)];
  });
  add("owed-to-you-at-period-end.csv",
    ["Invoice", "Client", "Date", "Due", "Currency", "Total", `Still owed on ${dmy(to)}`, `Still owed (${home}, invoice rate)`],
    [...owedRows, [], ["TOTAL", "", "", "", "", "", "", m2(totals.outstanding)]]);

  // ---- Xero sales invoice import ------------------------------------------------------
  // Follows Xero's "Import invoices" CSV template. One row per invoice line.
  const xeroRows: (string | number)[][] = [];
  for (const i of issued) {
    const items = (Array.isArray(i.items) ? i.items : []).filter((li: any) => li && (li.desc || Number(li.qty) || Number(li.rate)));
    const rows = items.length ? items : [{ desc: i.description || `Invoice ${i.number}`, qty: 1, rate: Number(i.subtotal || i.total || 0) }];
    const taxType = Number(i.tax_rate || 0) > 0 ? "Standard Rate Sales" : "No VAT";
    const base = (desc: string, qty: number, unit: number, tt = taxType) => [
      clientName.get(i.client_id) || "Unknown client", clients.find((c) => c.id === i.client_id)?.email || "",
      "", "", "", "", "", "", "", "",
      i.number, i.description ? String(i.description).slice(0, 255) : "", dmy(i.issue_date), dmy(i.due_date || i.issue_date), "",
      "", desc, qty, unit.toFixed(2), "", "200", tt, "", "", "", "", "", curOf(i, home), "",
    ];
    for (const li of rows) xeroRows.push(base(String(li.desc || "Services").slice(0, 4000), Number(li.qty) || 1, Number(li.rate) || 0));
    // Zarbill takes the discount off after tax, so the discount line carries no VAT.
    if (Number(i.discount) > 0) xeroRows.push(base("Discount", 1, -Number(i.discount), "No VAT"));
  }
  add("xero-sales-invoices.csv",
    ["*ContactName", "EmailAddress", "POAddressLine1", "POAddressLine2", "POAddressLine3", "POAddressLine4", "POCity", "PORegion",
     "POPostalCode", "POCountry", "*InvoiceNumber", "Reference", "*InvoiceDate", "*DueDate", "Total", "InventoryItemCode",
     "*Description", "*Quantity", "*UnitAmount", "Discount", "*AccountCode", "*TaxType", "TaxAmount", "TrackingName1",
     "TrackingOption1", "TrackingName2", "TrackingOption2", "Currency", "BrandingTheme"],
    xeroRows);

  // ---- Generic sales journal (Sage, QuickBooks, Excel) ----------------------------------
  add("sales-journal.csv",
    ["Date", "Document number", "Customer", "Description", "Currency", "Exchange rate", `Amount excl. tax (${home})`, `Tax (${home})`, `Amount incl. tax (${home})`],
    issued.map((i) => {
      const cur = curOf(i, home);
      const rate = cur !== home && Number(i.fx_rate) > 0 ? Number(i.fx_rate) : 1;
      const tax = invoiceTax(i);
      return [i.issue_date, i.number, clientName.get(i.client_id) || "", (i.description || `Invoice ${i.number}`).slice(0, 200),
        cur, rate.toFixed(4), m2((Number(i.total || 0) - tax) * rate), m2(tax * rate), m2(Number(i.total || 0) * rate)];
    }));

  // ---- Summary page and README -------------------------------------------------------
  files.unshift({ name: "summary.html", data: summaryHtml(d, home, totals, byMonth, clientRows, fx.byProvider) });
  files.unshift({ name: "README.txt", data: readme(d, home, totals) });
  return { files, totals };
}

function readme(d: TaxPackInput, home: string, t: TaxPackTotals): string {
  const biz = d.tenant.name || "your business";
  return [
    `Zarbill Tax pack for ${biz}`,
    `Period: ${dmy(d.from)} to ${dmy(d.to)}   (created ${dmy(d.today)})`,
    `All totals are in ${home}.`,
    "",
    "IN SHORT",
    `  Income received (before fees)   ${m2(t.gross)}   from ${t.paymentCount} payment(s)`,
    `  Fees paid                       ${m2(t.fees)}`,
    `  Exchange gain/loss              ${m2(t.gainLoss)}`,
    `  Landed in your account          ${m2(t.received)}`,
    `  Invoices issued in the period   ${m2(t.issuedTotal)}   (${t.issuedCount} invoice(s), of which tax ${m2(t.issuedVat)})`,
    `  Still owed to you at period end ${m2(t.outstanding)}`,
    "",
    "WHAT'S IN HERE",
    "  summary.html                   One-page summary. Open it in a browser; print or save as PDF for your accountant.",
    "  income-received.csv            Every payment received in the period, converted to " + home + ", with fees and exchange differences.",
    "  income-by-month.csv            The same, totalled per month (useful for provisional tax).",
    "  income-by-client.csv           The same, totalled per client.",
    "  fees-by-provider.csv           Fees and exchange-rate costs per provider (Payoneer, Wise, PayPal, bank...).",
    "  invoices-issued.csv            Invoices dated in the period, with tax, converted at each invoice's rate.",
    "  owed-to-you-at-period-end.csv  Invoices still unpaid on the last day of the period.",
    "  xero-sales-invoices.csv        The period's invoices in Xero's invoice import layout.",
    "  sales-journal.csv              The period's invoices as a simple sales journal for Sage, QuickBooks or Excel.",
    "",
    "HOW THE NUMBERS WORK",
    "  - Income is counted when the money arrived (cash basis). invoices-issued.csv is there if you report by invoice date.",
    "  - Foreign invoices are converted at the exchange rate saved on the invoice the day it was created.",
    `  - 'Landed' is what actually reached your account in ${home}. Fees and exchange differences explain the gap.`,
    "  - Fees charged by payment providers are usually a deductible business expense.",
    t.estimatedCount > 0
      ? `  - ${t.estimatedCount} payment(s) still use an estimated ${home} amount (marked 'yes - check'). Update them in Zarbill once you know what landed.`
      : `  - Every payment has a confirmed ${home} amount.`,
    "  - Xero import: check that account code 200 and the tax types ('Standard Rate Sales' / 'No VAT') match your",
    "    Xero chart of accounts before importing. Amounts are excluding tax.",
    "",
    "Zarbill prepares these figures from what you recorded. It isn't tax advice: please have your accountant",
    "or tax practitioner review them before you file.",
    "",
  ].join("\r\n");
}

function summaryHtml(d: TaxPackInput, home: string, t: TaxPackTotals,
  byMonth: { ym: string; count: number; gross: number; fees: number; gl: number; received: number }[],
  clients: { name: string; count: number; gross: number; fees: number; received: number }[],
  providers: { provider: string; count: number; fees: number; gainLoss: number; cost: number; costPct: number | null }[]): string {
  const f = (n: number) => Number(n).toLocaleString("en-ZA", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace(/ /g, " ");
  const row = (cells: (string | number)[], cls = "") => `<tr${cls ? ` class="${cls}"` : ""}>${cells.map((c, i) => `<td${i ? ' class="r"' : ""}>${esc(c)}</td>`).join("")}</tr>`;
  const biz = esc(d.tenant.name || "Your business");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Tax pack · ${biz} · ${dmy(d.from)} to ${dmy(d.to)}</title>
<style>
body{font-family:Helvetica,Arial,sans-serif;color:#111;max-width:820px;margin:32px auto;padding:0 20px;line-height:1.5;background:#fff}
h1{font-size:24px;margin:0 0 4px}h2{font-size:15px;margin:28px 0 8px;text-transform:uppercase;letter-spacing:1px;color:#444}
.sub{color:#666;font-size:13px;margin:0 0 20px}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}
.box{border:1px solid #ddd;border-radius:8px;padding:12px}.box b{display:block;font-size:20px;margin-top:4px}.box span{font-size:11px;color:#666;text-transform:uppercase;letter-spacing:.5px}
table{width:100%;border-collapse:collapse;font-size:13px}td,th{padding:6px 8px;border-bottom:1px solid #eee;text-align:left}th{font-size:11px;color:#666;text-transform:uppercase;letter-spacing:.5px}
.r{text-align:right;font-variant-numeric:tabular-nums}tr.tot td{font-weight:700;border-top:2px solid #111}
.note{font-size:12px;color:#555;margin-top:24px}
@media(max-width:600px){.grid{grid-template-columns:1fr 1fr}}
@media print{body{margin:0}}
</style></head><body>
<h1>Tax pack: ${biz}</h1>
<p class="sub">${dmy(d.from)} to ${dmy(d.to)} · all amounts in ${esc(home)} · prepared with Zarbill on ${dmy(d.today)}</p>
<div class="grid">
<div class="box"><span>Income before fees</span><b>${f(t.gross)}</b></div>
<div class="box"><span>Fees paid</span><b>${f(t.fees)}</b></div>
<div class="box"><span>Exchange gain / loss</span><b>${f(t.gainLoss)}</b></div>
<div class="box"><span>Landed in account</span><b>${f(t.received)}</b></div>
<div class="box"><span>Invoiced in period</span><b>${f(t.issuedTotal)}</b></div>
<div class="box"><span>Still owed at period end</span><b>${f(t.outstanding)}</b></div>
</div>
<h2>Income received per month</h2>
<table><tr><th>Month</th><th class="r">Payments</th><th class="r">Before fees</th><th class="r">Fees</th><th class="r">Exchange</th><th class="r">Landed</th></tr>
${byMonth.map((m) => row([monthLabel(m.ym), m.count, f(m.gross), f(m.fees), f(m.gl), f(m.received)])).join("\n")}
${row(["Total", t.paymentCount, f(t.gross), f(t.fees), f(t.gainLoss), f(t.received)], "tot")}</table>
<h2>Income per client</h2>
<table><tr><th>Client</th><th class="r">Payments</th><th class="r">Before fees</th><th class="r">Fees</th><th class="r">Landed</th></tr>
${clients.length ? clients.map((c) => row([c.name, c.count, f(c.gross), f(c.fees), f(c.received)])).join("\n") : row(["No payments in this period", "", "", "", ""])}</table>
<h2>Cost per payment provider</h2>
<table><tr><th>Provider</th><th class="r">Payments</th><th class="r">Fees</th><th class="r">Exchange</th><th class="r">Total cost</th><th class="r">% of invoiced</th></tr>
${providers.length ? providers.map((p) => row([p.provider, p.count, f(p.fees), f(p.gainLoss), f(p.cost), p.costPct === null ? "" : p.costPct.toFixed(1) + "%"])).join("\n") : row(["No payments in this period", "", "", "", "", ""])}</table>
<h2>Invoices issued in the period</h2>
<table><tr><th></th><th class="r">Invoices</th><th class="r">Excl. tax</th><th class="r">Tax</th><th class="r">Total</th></tr>
${row(["Converted at each invoice's rate", t.issuedCount, f(t.issuedExVat), f(t.issuedVat), f(t.issuedTotal)])}</table>
<p class="note">Income is counted when the money arrived. Foreign invoices are converted at the rate saved on each invoice.
${t.estimatedCount > 0 ? `${t.estimatedCount} payment(s) still use an estimated ${esc(home)} amount. ` : ""}Payment provider fees are usually a deductible
business expense. Figures come from what was recorded in Zarbill and are not tax advice. Please have an accountant or tax practitioner review them.
The CSV files in this pack have the detail behind every number.</p>
</body></html>`;
}
