import Link from "next/link";
import { LegalPage } from "@/components/LegalPage";

export const metadata = { title: "About", description: "Who builds Zarbill, why it exists, and how to reach a person.", alternates: { canonical: "https://zarbill.com/about" } };

export default function About() {
  return (
    <LegalPage title="About Zarbill">
      <p>
        I&apos;m Wasfi, and I build Zarbill in Cape Town. I&apos;m a business intelligence engineer. Part of my day job is
        building financial reconciliations: taking what was owed, taking what arrived, and explaining
        every difference between the two.
      </p>
      <p>
        People who work for themselves have the same problem, usually without anyone to help. You send an invoice for one
        amount and a different amount lands. Some of it went on fees, some on the exchange rate, and sometimes
        the client just paid short. Most invoicing tools stop at &ldquo;paid&rdquo;. Zarbill carries on until you know what
        you kept.
      </p>

      <h2>How it makes money</h2>
      <p>
        Invoicing is free, with no limits. The Pro plan pays for everything: it matches payments from your
        statements, tracks fees and exchange rates, and prepares a pack for your accountant. Your data is not sold,
        and there are no adverts inside Zarbill.
      </p>

      <h2>What to expect</h2>
      <ul>
        <li><strong>A small product, looked after by the person who wrote it.</strong> When you email, I&apos;m the one who answers.</li>
        <li><strong>You make the final call.</strong> Zarbill suggests which payment belongs to which invoice and says why. Nothing is recorded until you confirm.</li>
        <li><strong>You can always leave.</strong> Download all your data in one click, on any plan.</li>
      </ul>

      <h2>See for yourself</h2>
      <p>
        Try the <Link href="/demo">live demo</Link> without an account, or read <Link href="/security">how your data is protected</Link>.
        For anything else, email <a href="mailto:support@zarbill.com">support@zarbill.com</a>.
      </p>
    </LegalPage>
  );
}
