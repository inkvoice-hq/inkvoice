import Link from "next/link";
import { LegalPage } from "@/components/LegalPage";

export const metadata = { title: "Security", description: "What happens to your bank statement, how PDFs are read, and how Zarbill protects your data.", alternates: { canonical: "https://zarbill.com/security" } };

export default function Security() {
  return (
    <LegalPage title="How your data is protected" updated="25 December 2026">
      <p>
        Zarbill works with invoices and bank statements, so you should know exactly what happens to them. This page is the
        plain version. The <Link href="/privacy">privacy policy</Link> has the full detail.
      </p>

      <h2>What Zarbill can&apos;t do</h2>
      <ul>
        <li><strong>It can&apos;t log in to your bank.</strong> We never ask for your banking username, password or PIN.</li>
        <li><strong>It can&apos;t move your money.</strong> Zarbill only reads the statement you choose to give it.</li>
        <li><strong>It never sees your card number.</strong> Subscriptions are handled by Paystack.</li>
      </ul>

      <h2>When you upload a statement (CSV)</h2>
      <ol>
        <li>The file is read in your browser. The file itself is not uploaded or stored.</li>
        <li>The incoming payment lines are sent to our server, encrypted, to look for matching invoices.</li>
        <li>You check the suggestions. Only the payments you confirm are saved: the date, amount, fees, payer and reference.</li>
      </ol>
      <p>No AI is used for this. Matching follows fixed rules, and every suggestion shows its reason.</p>

      <h2>When you forward a statement by email (Pro)</h2>
      <ol>
        <li>It goes to a private address that only you have. You can replace the address at any time.</li>
        <li>Resend, our email provider, receives it, and our server reads the attached CSV or PDF.</li>
        <li>PDFs differ from bank to bank, so they are read by Claude, an AI model made by Anthropic. The PDF is sent to Anthropic for that purpose only. Under its commercial terms, it is not used to train AI models.</li>
        <li>Zarbill keeps the payment lines so you can review them. They are deleted when you record or dismiss them, and after 90 days at the latest.</li>
      </ol>
      <p>If you would rather not have a PDF read by AI, upload a CSV instead.</p>

      <h2>How your account is protected</h2>
      <ul>
        <li><strong>Encrypted</strong> in transit and at rest.</li>
        <li><strong>Kept separate.</strong> Rules in the database itself stop one account from reading another account&apos;s records.</li>
        <li><strong>Passwords</strong> are stored as a hash, never as plain text.</li>
        <li><strong>Invoice links</strong> use long, random addresses. Anyone you give a link to can open that invoice, so share it only with your client.</li>
      </ul>

      <h2>Leaving</h2>
      <p>
        Download everything in one click, on any plan. If you ask us to delete your account, your personal data is removed
        within 30 days, except where the law requires a limited record.
      </p>

      <h2>Found a problem?</h2>
      <p>
        If you think you&apos;ve found a security issue, email <a href="mailto:support@zarbill.com">support@zarbill.com</a>{" "}with
        &ldquo;Security&rdquo; in the subject line. Please give us a chance to fix it before sharing it publicly.
      </p>
    </LegalPage>
  );
}
