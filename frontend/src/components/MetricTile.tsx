import Link from "next/link";

type Tone = "heart" | "sleep" | "activity" | "report" | "share";

const TONE_CLASS: Record<Tone, string> = {
  heart: "tone-heart",
  sleep: "tone-sleep",
  activity: "tone-activity",
  report: "tone-report",
  share: "tone-share",
};

export function MetricTile({
  href,
  label,
  value,
  hint,
  tone,
}: {
  href: string;
  label: string;
  value: string;
  hint: string;
  tone: Tone;
}) {
  return (
    <Link href={href} className={`metric-tile ${TONE_CLASS[tone]}`}>
      <span className="metric-label">{label}</span>
      <span className="metric-value">{value}</span>
      <span className="metric-hint">{hint}</span>
    </Link>
  );
}
