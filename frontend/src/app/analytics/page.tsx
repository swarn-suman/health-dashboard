"use client";

import { AnalyticsBoard } from "../../components/AnalyticsBoard";
import { AppShell } from "../../components/AppShell";

export default function AnalyticsPage() {
  return (
    <AppShell
      title="Analytics"
      subtitle="All stored trends in one place — heart, sleep, steps, and SpO₂."
    >
      <AnalyticsBoard focus="all" />
    </AppShell>
  );
}
