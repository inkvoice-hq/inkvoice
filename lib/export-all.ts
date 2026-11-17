// lib/export-all.ts
// -----------------------------------------------------------------------------
// The "download all my data" export: spreadsheet-friendly CSVs plus one
// complete JSON copy. Free on every plan. Pure function so it can be tested;
// the route (app/app/export/[kind]) fetches the rows and zips the result.
// -----------------------------------------------------------------------------
/* eslint-disable @typescript-eslint/no-explicit-any */
import { toCSV } from "@/lib/csv";
import { displayStatus, balanceDue, curOf, daysBetween } from "@/lib/format";

const money2 = (v: unknown) => (v == null || v === "" ? "" : Number(v).toFixed(2));

export type ExportData = {
  tenant: any; clients: any[]; invoices: any[]; quotes: any[]; payments: any[]; products: any[];
  today: string; // YYYY-MM-DD
};

/** Every file in the "download all my data" export. Pure: no database access. */
export function buildExportFiles(d: ExportData): { name: string; data: string }[] {
  const { tenant, clients, invoices, quotes, payments, products } = d;
  const stamp = d.today;
  const cur = tenant.currency || "ZAR";
  const byId = new Map(clients.map((x) => [x.id, x]));
  const invById = new Map(invoices.map((x) => [x.id, x]));
  const quoteById = new Map(quotes.map((x) => [x.id, x]));
  const today = stamp;

  const files: { name: string; data: string }[] = [];
  const add = (name: string, header: string[], rows: (string | number | null | undefined)[][]) =>
    files.push({ name, data: toCSV(header, rows) });

  add("business-details.csv", ["Field", "Value"], [
    ["Business name", tenant.name], ["Email", tenant.email], ["Phone", tenant.phone], ["Address", tenant.address],
    ["Website", tenant.website], ["Tax/VAT number", tenant.tax_reg], ["Business type", tenant.business_type],
    ["Main currency", cur], ["Payment terms (days)", tenant.payment_terms], ["Default tax rate %", tenant.default_tax_rate],
    ["Next invoice number", tenant.next_invoice_number], ["Next quote number", tenant.next_quote_number],
    ["Payment link", tenant.payment_link], ["Invoice notes", tenant.invoice_notes], ["Footer message", tenant.footer_message],
    ["Logo URL", tenant.logo_url], ["Automatic reminders on", tenant.reminders_enabled ? "yes" : "no"],
    ["Plan", tenant.plan], ["Account created", tenant.created_at],
  ]);

  add("clients.csv",
    ["Name", "Contact", "Email", "Phone", "Address", "Website", "Tax/VAT number", "Industry", "Currency", "Notes", "Created"],
    clients.map((x) => [x.name, x.contact, x.email, x.phone, x.address, x.website, x.tax_id, x.industry, x.currency || cur, x.notes, x.created_at?.slice(0, 10)]));

  add("services.csv", ["Name", "Description", "Price", "Unit", "Category"],
    products.map((x) => [x.name, x.description, money2(x.price), x.unit, x.category]));

  add("invoices.csv",
    ["Invoice Number", "Client", "Client Email", "Issue Date", "Due Date", "Status", "Currency", "Subtotal", "Tax Rate %",
     "Discount", "Total", "Amount Paid", "Balance Due", "Paid Date", "Sent", "Opened by client", "Description", "Notes",
     "Recurring", "From quote", "Disputed", "Dispute note"],
    invoices.map((i) => {
      const cl = byId.get(i.client_id);
      return [i.number, cl?.name, cl?.email, i.issue_date, i.due_date, displayStatus(i.status, i.due_date, i.amount_paid), curOf(i, cur),
        money2(i.subtotal), Number(i.tax_rate || 0), money2(i.discount), money2(i.total), money2(i.amount_paid || 0),
        balanceDue(i).toFixed(2), i.paid_date, i.sent_at?.slice(0, 10), i.viewed_at?.slice(0, 10), i.description, i.notes,
        i.recurring, quoteById.get(i.quote_id)?.number, i.disputed_at ? "yes" : "", i.dispute_note];
    }));

  add("invoice-line-items.csv", ["Invoice Number", "Line", "Description", "Quantity", "Rate", "Amount", "Currency"],
    invoices.flatMap((i) => (Array.isArray(i.items) ? i.items : []).map((li: any, n: number) =>
      [i.number, n + 1, li.desc, li.qty, money2(li.rate), money2(li.total ?? Number(li.qty) * Number(li.rate)), curOf(i, cur)])));

  add("quotes.csv",
    ["Quote Number", "Client", "Date", "Valid Until", "Status", "Currency", "Subtotal", "Tax Rate %", "Discount", "Total",
     "Description", "Notes", "Accepted", "Declined"],
    quotes.map((x) => [x.number, byId.get(x.client_id)?.name, x.issue_date, x.valid_until, x.status, curOf(x, cur),
      money2(x.subtotal), Number(x.tax_rate || 0), money2(x.discount), money2(x.total), x.description, x.notes,
      x.accepted_at?.slice(0, 10), x.declined_at?.slice(0, 10)]));

  add("quote-line-items.csv", ["Quote Number", "Line", "Description", "Quantity", "Rate", "Amount", "Currency"],
    quotes.flatMap((x) => (Array.isArray(x.items) ? x.items : []).map((li: any, n: number) =>
      [x.number, n + 1, li.desc, li.qty, money2(li.rate), money2(li.total ?? Number(li.qty) * Number(li.rate)), curOf(x, cur)])));

  add("payments.csv",
    ["Date", "Invoice Number", "Client", "Amount", "Currency", `Received (${cur})`, `Fees (${cur})`, `${cur} estimated?`, "Method", "Source", "Note"],
    payments.map((p) => {
      const i = invById.get(p.invoice_id);
      return [p.paid_on, i?.number, byId.get(i?.client_id)?.name, money2(p.amount), curOf(i, cur), money2(p.home_amount),
        money2(p.fee || 0), p.home_estimated ? "estimate" : "", p.method, p.source, p.note];
    }));

  // What is still owed: every unpaid invoice, then a total per client and currency.
  const open = invoices.filter((i) => i.status !== "draft" && i.status !== "paid" && balanceDue(i) > 0.005);
  const perClient = new Map<string, { client: string; currency: string; count: number; owed: number; overdue: number }>();
  for (const i of open) {
    const ccy = curOf(i, cur);
    const name = byId.get(i.client_id)?.name || "(no client)";
    const k = name + "|" + ccy;
    const row = perClient.get(k) ?? { client: name, currency: ccy, count: 0, owed: 0, overdue: 0 };
    row.count++; row.owed += balanceDue(i);
    if (i.due_date && i.due_date < today) row.overdue += balanceDue(i);
    perClient.set(k, row);
  }
  add("outstanding-balances.csv",
    ["Invoice Number", "Client", "Currency", "Total", "Paid", "Balance Due", "Due Date", "Days Overdue", "Status"],
    [
      ...open.map((i) => [i.number, byId.get(i.client_id)?.name, curOf(i, cur), money2(i.total), money2(i.amount_paid || 0),
        balanceDue(i).toFixed(2), i.due_date, i.due_date && i.due_date < today ? daysBetween(i.due_date, today) : 0,
        displayStatus(i.status, i.due_date, i.amount_paid)]),
      [],
      ["TOTAL OWED PER CLIENT", "Client", "Currency", "Open invoices", "", "Balance Due", "Of which overdue", "", ""],
      ...Array.from(perClient.values()).sort((a, b) => a.client.localeCompare(b.client))
        .map((r) => ["", r.client, r.currency, r.count, "", r.owed.toFixed(2), r.overdue.toFixed(2), "", ""]),
    ]);

  // One complete copy of everything, for moving to another system.
  const strip = (rows: any[]) => rows.map(({ tenant_id: _t, public_token: _p, ...rest }) => rest);
  const { id: _id, ...tenantRest } = tenant;
  files.push({
    name: "zarbill-data.json",
    data: JSON.stringify({
      exported_at: new Date().toISOString(),
      format: "zarbill-export-v1",
      business: tenantRest,
      clients: strip(clients), services: strip(products), invoices: strip(invoices),
      quotes: strip(quotes), payments: strip(payments),
    }, null, 2),
  });

  files.unshift({
    name: "README.txt",
    data: [
      `Zarbill export for ${tenant.name || "your business"}, created ${stamp}.`,
      "",
      "Everything in your Zarbill account. The CSV files open in Excel, Google Sheets, Numbers",
      "or any accounting tool. Amounts are in each invoice's own currency unless a column says otherwise.",
      "",
      `  business-details.csv      Your business details and settings`,
      `  clients.csv               ${clients.length} client(s)`,
      `  services.csv              ${products.length} saved service(s)`,
      `  invoices.csv              ${invoices.length} invoice(s), with totals, amounts paid and balances`,
      `  invoice-line-items.csv    Every line on every invoice`,
      `  quotes.csv                ${quotes.length} quote(s)`,
      `  quote-line-items.csv      Every line on every quote`,
      `  payments.csv              ${payments.length} payment(s), with fees and the amount received in ${cur}`,
      `  outstanding-balances.csv  ${open.length} unpaid invoice(s) and the total owed per client`,
      `  zarbill-data.json         All of the above in one file, for moving to another system`,
      "",
      "Invoice PDFs can be downloaded one by one from the Invoices page.",
      "Questions: support@zarbill.com",
    ].join("\r\n"),
  });

  return files;
}
