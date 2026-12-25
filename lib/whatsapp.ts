// lib/whatsapp.ts
// Opens WhatsApp with a ready-written message and the invoice link. Uses the
// normal wa.me link, so it sends from the user's own WhatsApp and costs
// nothing. The user always sees the message and presses send themselves.
import { balanceDue, isOverdue, money } from "@/lib/format";

/** A number in the form wa.me needs (country code, digits only), or null to let the user pick a contact. */
export function waNumber(phone: string | null | undefined, homeCurrency: string): string | null {
  const raw = (phone || "").trim();
  if (!raw) return null;
  const digits = raw.replace(/\(0\)/g, "").replace(/\D/g, "");
  let n = "";
  if (raw.startsWith("+")) n = digits;
  else if (digits.startsWith("00")) n = digits.slice(2);
  else if (homeCurrency === "ZAR" && /^0\d{9}$/.test(digits)) n = "27" + digits.slice(1); // 082 123 4567
  else if (homeCurrency === "ZAR" && /^27\d{9}$/.test(digits)) n = digits;
  return n.length >= 8 && n.length <= 15 ? n : null;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const longDate = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;

export function waMessage(o: {
  contact: string | null | undefined; business: string | null | undefined; url: string; currency: string;
  invoice: { number: string; status: string; total: number | string; amount_paid?: number | string | null; due_date: string | null };
}): string {
  const i = o.invoice, first = (o.contact || "").trim().split(/\s+/)[0];
  const hi = first ? `Hi ${first},` : "Hi,";
  const from = o.business ? ` from ${o.business}` : "";
  const amount = money(balanceDue(i), o.currency);
  const part = Number(i.amount_paid || 0) > 0;
  let line: string;
  if (i.status === "paid") line = `thank you for your payment. Here is invoice ${i.number}${from} for your records.`;
  else if (isOverdue(i.status, i.due_date)) line = `a friendly reminder that ${amount} is ${part ? "still outstanding" : "due"} on invoice ${i.number}${from}. It was due on ${longDate(i.due_date!)}.`;
  else line = `here is invoice ${i.number}${from}. ${part ? "The balance is" : "The total is"} ${amount}${i.due_date ? `, due on ${longDate(i.due_date)}` : ""}.`;
  return `${hi} ${line}\n\n${i.status === "paid" ? "View it here" : "View the invoice and payment details here"}:\n${o.url}`;
}

export function waLink(number: string | null, message: string): string {
  return `https://wa.me/${number ?? ""}?text=${encodeURIComponent(message)}`;
}
