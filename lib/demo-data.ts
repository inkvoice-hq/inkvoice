// lib/demo-data.ts
// -----------------------------------------------------------------------------
// Example data for the public demo (/demo): an invented studio, its invented
// clients, a year of invoices and payments, and one statement to match. Dates
// are worked out from today so the demo never looks old. Everything the demo
// shows is calculated from this by the same code real accounts use.
// -----------------------------------------------------------------------------
import { addDaysISO, addInterval, balanceDue, round2 } from "@/lib/format";
import type { InvoiceRow, PaymentRow } from "@/lib/insights";
import type { OpenInvoice } from "@/lib/reconcile";

export type DemoClient = { id: string; name: string; contact: string; email: string; currency: string };
export type DemoInvoice = InvoiceRow & {
  description: string; subtotal: number; tax_rate: number; discount: number;
  items: { desc: string; qty: number; rate: number; total: number }[];
};
export type DemoPayment = PaymentRow & { id: string; source_ref: string | null; home_estimated: boolean };
export type DemoData = {
  business: string; home: string; provider: string; today: string;
  clients: DemoClient[]; invoices: DemoInvoice[]; payments: DemoPayment[];
  statement: { name: string; text: string };
};

export function buildDemo(today: string, isZA: boolean): DemoData {
  const home = isZA ? "ZAR" : "USD";
  const provider = isZA ? "Payoneer" : "Wise";
  const local = isZA ? "Kloof Coffee" : "Harbour Coffee";
  const clients: DemoClient[] = [
    { id: "lum", name: "Luminary Media", contact: "Sarah Lind", email: "accounts@luminary.example", currency: "USD" },
    { id: "bri", name: "Bright Side, Inc.", contact: "Tom Reyes", email: "ap@brightside.example", currency: "USD" },
    { id: "nor", name: "Northwind Studio", contact: "Priya Nair", email: "priya@northwind.example", currency: "USD" },
    { id: "loc", name: local, contact: "Lerato Mokoena", email: "hello@coffee.example", currency: home },
    { id: "atl", name: "Atlas Films", contact: "Ben Carter", email: "ben@atlas.example", currency: "GBP" },
  ];
  const cur = new Map(clients.map((c) => [c.id, c.currency]));

  // Exchange rate on the day of each invoice: a gentle, fixed wobble.
  const base: Record<string, number> = isZA ? { USD: 17.5, GBP: 23.1 } : { GBP: 1.32 };
  const rateAt = (currency: string, daysAgo: number) =>
    currency === home ? null : Math.round(base[currency] * (1 + 0.022 * Math.sin(daysAgo / 37)) * 10000) / 10000;

  const invoices: DemoInvoice[] = [];
  const payments: DemoPayment[] = [];
  let n = 1012;

  const add = (client: string, desc: string, amount: number, daysAgo: number, terms: number, taxRate = 0): DemoInvoice => {
    const subtotal = round2(amount);
    const t = { subtotal, total: round2(subtotal * (1 + taxRate / 100)) };
    const issue = addDaysISO(-daysAgo, today);
    const inv: DemoInvoice = {
      id: "i" + n, number: "INV-" + n++, client_id: client, status: "unpaid", issue_date: issue, due_date: addDaysISO(terms, issue),
      paid_date: null, total: t.total, subtotal: t.subtotal, tax_rate: taxRate, discount: 0, amount_paid: 0,
      currency: cur.get(client)!, fx_rate: rateAt(cur.get(client)!, daysAgo), recurring: null, recur_next_date: null,
      viewed_at: addDaysISO(1, issue), reminders_sent: 0, sent_at: issue, description: desc,
      items: [{ desc, qty: 1, rate: t.subtotal, total: t.subtotal }],
    };
    invoices.push(inv);
    return inv;
  };

  // What each route typically cost: [fee %, how much worse the rate was].
  const COST: Record<string, [number, number]> = { Payoneer: [0.02, 0.009], Wise: [0.006, 0.001], PayPal: [0.044, 0.026], Grey: [0.01, 0.008], "Bank transfer": [0, 0] };
  const pay = (inv: DemoInvoice, daysToPay: number, via: string) => {
    const foreign = inv.currency !== home;
    const [feePct, spread] = COST[via];
    const value = inv.total * (inv.fx_rate ?? 1);
    const fee = foreign || via === "PayPal" ? round2(value * feePct) : 0;
    const landed = round2(value * (1 - (foreign ? spread : 0)) - fee);
    const on = addDaysISO(daysToPay, inv.issue_date!);
    payments.push({ id: "p" + inv.id, invoice_id: inv.id, amount: inv.total, home_amount: landed, fee, paid_on: on, method: via, source: null, source_ref: null, home_estimated: false });
    inv.amount_paid = inv.total; inv.status = "paid"; inv.paid_date = on;
  };

  // A year of paid work: [client, what, amount, days ago, terms, days to pay, paid through, tax %]
  const intl2 = isZA ? "Grey" : "Wise";
  const v = isZA ? 15 : 0, k = isZA ? 1 : 0.08; // local client amounts are in the home currency
  const past: [string, string, number, number, number, number, string, number?][] = [
    ["lum", "Brand video", 1850, 352, 30, 27, provider], ["atl", "Documentary edit", 1400, 340, 30, 29, intl2],
    ["bri", "Product photos", 960, 331, 30, 28, "PayPal"], ["loc", "Menu design", 5200 * k, 322, 14, 12, "Bank transfer", v],
    ["lum", "Social cutdowns", 1240, 318, 30, 24, provider], ["nor", "Showreel", 700, 301, 30, 31, "PayPal"],
    ["atl", "Trailer cut", 1150, 296, 30, 31, intl2], ["lum", "Campaign film", 2400, 287, 30, 29, provider],
    ["loc", "Monthly content", 4200 * k, 270, 14, 13, "Bank transfer", v], ["bri", "Launch video", 1650, 262, 30, 31, "PayPal"],
    ["atl", "Colour grade", 820, 251, 30, 28, intl2], ["lum", "Brand video", 1980, 240, 30, 26, provider],
    ["nor", "Title sequence", 640, 226, 30, 47, "PayPal"], ["loc", "Monthly content", 4200 * k, 212, 14, 15, "Bank transfer", v],
    ["lum", "Event coverage", 1700, 199, 30, 30, provider], ["atl", "Festival cut", 1300, 191, 30, 30, intl2],
    ["bri", "Product photos", 1080, 183, 30, 30, provider], ["nor", "Showreel update", 520, 163, 30, 52, provider],
    ["lum", "Campaign film", 2250, 151, 30, 27, provider], ["loc", "Monthly content", 4200 * k, 138, 14, 12, "Bank transfer", v],
    ["bri", "Tutorial series", 1420, 121, 30, 44, "PayPal"], ["lum", "Social cutdowns", 1360, 108, 30, 25, provider],
    ["nor", "Interview edit", 580, 101, 30, 58, provider], ["loc", "Monthly content", 4200 * k, 77, 14, 14, "Bank transfer", v],
    ["lum", "Brand video", 1900, 66, 30, 28, provider],
  ];
  for (const [c, what, amount, ago, terms, days, via, tax] of past) pay(add(c, what, amount, ago, terms, tax ?? 0), days, via);

  // Still unpaid. INV-1038 to INV-1042 are on the statement.
  n = 1038;
  const bri = add("bri", "Launch video, part 2", 1200, 49, 30);
  bri.reminders_sent = 2;
  const coffee = add("loc", "Monthly content", 4200 * k, 10, 14, v);
  const nor1 = add("nor", "Podcast trailer", 450, 44, 30); nor1.reminders_sent = 1;
  const nor2 = add("nor", "Podcast artwork", 380, 31, 30);
  const lum = add("lum", "Brand video, 90 seconds", 2060, 24, 30);
  coffee.recurring = "monthly"; coffee.recur_next_date = addInterval(coffee.issue_date!, "monthly", 1);

  return { business: "Studio Kaya", home, provider, today, clients, invoices, payments,
    statement: statementFor(today, isZA, { lum: lum.number, nor: [nor1.number, nor2.number], rate: rateAt("USD", 5) ?? 1 }) };
}

/** A small statement in the provider's real column layout. */
function statementFor(today: string, isZA: boolean, x: { lum: string; nor: string[]; rate: number }): { name: string; text: string } {
  const day = (ago: number) => addDaysISO(-ago, today);
  const q = (s: string | number) => (/[",]/.test(String(s)) ? `"${String(s).replace(/"/g, '""')}"` : String(s));
  const ins: [number, string, string, string, number][] = [
    [9, "Luminary Media", "Payment received", x.lum, 2060], [7, "BRIGHTSIDE INC", "Payment received", "", 1180],
    [5, "Northwind Studio", "Payment received", "Podcast work", 830], [3, "J. Peters", "Payment received", "", 75],
  ];
  if (isZA) {
    const rate = x.rate * 0.991;
    const rows = ins.map(([ago, from, desc, ref, amt], i) => {
      const fee = round2(amt * 0.02);
      return [day(ago), desc, from, ref, amt.toFixed(2), fee.toFixed(2), "USD", round2((amt - fee) * rate).toFixed(2), "Completed", "PN-" + (88310 + i)];
    });
    rows.push([day(2), "Withdrawal to bank account", "", "", "-4000.00", "0.00", "USD", "", "Completed", "PN-88314"]);
    return { name: "payoneer-statement.csv", text: [["Date", "Description", "From", "Reference", "Amount", "Fee", "Currency", "Amount in ZAR", "Status", "Payoneer transaction ID"], ...rows].map((r) => r.map(q).join(",")).join("\n") };
  }
  const rows = ins.map(([ago, from, desc, ref, amt], i) => {
    const fee = round2(amt * 0.006);
    return ["TRANSFER-" + (7710 + i), day(ago), round2(amt - fee).toFixed(2), "USD", desc + " from " + from, ref, from, fee.toFixed(2)];
  });
  rows.push(["TRANSFER-7714", day(2), "-3500.00", "USD", "Sent money to your bank", "", "", "0.00"]);
  return { name: "wise-statement.csv", text: [["TransferWise ID", "Date", "Amount", "Currency", "Description", "Payment Reference", "Payer Name", "Total fees"], ...rows].map((r) => r.map(q).join(",")).join("\n") };
}

/** The unpaid invoices, in the shape the matching code expects. */
export function openInvoices(d: DemoData): OpenInvoice[] {
  const c = new Map(d.clients.map((x) => [x.id, x]));
  return d.invoices.filter((i) => i.status === "unpaid" && balanceDue(i) > 0).map((i) => {
    const cl = c.get(i.client_id!)!;
    return { id: i.id, number: i.number, issue_date: i.issue_date, currency: i.currency!, total: i.total, balance: balanceDue(i), fx_rate: i.fx_rate,
      client_id: i.client_id, client_name: cl.name, client_contact: cl.contact, client_email: cl.email, disputed: false };
  });
}
