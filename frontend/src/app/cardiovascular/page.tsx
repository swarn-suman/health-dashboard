"use client";

import { AnalyticsBoard } from "../../components/AnalyticsBoard";
import { AppShell } from "../../components/AppShell";

export default function CardiovascularPage() {
  return (
    <AppShell
      title="Heart"
      subtitle="Resting rate, daily heart average, and HRV from stored observations."
    >
      <AnalyticsBoard focus="heart" />
    </AppShell>
  );
}
