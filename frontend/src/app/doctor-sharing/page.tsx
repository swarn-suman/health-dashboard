import { AppShell } from "../../components/AppShell";

export default function DoctorSharingPage() {
  return (
    <AppShell
      title="Share with doctor"
      subtitle="Time-limited, revocable access — no sensitive details in email bodies."
    >
      <section className="panel">
        <h2>Secure sharing</h2>
        <p className="muted">
          Create a share link after reports exist. Recipients verify before viewing content.
        </p>
      </section>
    </AppShell>
  );
}