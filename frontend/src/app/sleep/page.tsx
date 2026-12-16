"use client";

import { AnalyticsBoard } from "../../components/AnalyticsBoard";
import { AppShell } from "../../components/AppShell";

export default function SleepPage() {
  return (
    <AppShell title="Sleep" subtitle="Nightly sleep duration from synced sessions — never invented.">
      <AnalyticsBoard focus="sleep" />
    </AppShell>
  );
}
