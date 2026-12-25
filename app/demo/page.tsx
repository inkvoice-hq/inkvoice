// app/demo/page.tsx: try Zarbill on example data, without an account.
import type { Metadata } from "next";
import { getRegion } from "@/lib/region";
import { todayISO } from "@/lib/format";
import { DemoView } from "./DemoView";

export const metadata: Metadata = {
  title: "Live demo: match payments and see what you kept",
  description: "Try Zarbill with example data. Match a statement to invoices, see what fees and exchange rates cost, and check who pays late. No sign-up needed.",
  alternates: { canonical: "https://zarbill.com/demo" },
};

export default async function DemoPage() {
  const { isZA } = await getRegion();
  return (
    <>
      <link href="https://fonts.googleapis.com/css2?family=Syne:wght@400;500;600;700;800&family=Instrument+Serif:ital@0;1&family=JetBrains+Mono:wght@300;400;500&display=swap" rel="stylesheet" />
      <DemoView today={todayISO()} isZA={isZA} />
    </>
  );
}
