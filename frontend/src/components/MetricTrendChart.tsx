"use client";

import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

export type ChartPoint = {
  t: string;
  day: string;
  v: number;
  unit?: string | null;
  n?: number;
};

function shortDay(day: string): string {
  // YYYY-MM-DD → mon DD
  const d = new Date(`${day}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return day.slice(5);
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
}

function formatValue(metric: string, value: number): string {
  if (metric === "sleep") {
    const hours = Math.floor(value / 60);
    const mins = Math.round(value % 60);
    return `${hours}h ${String(mins).padStart(2, "0")}m`;
  }
  if (Number.isInteger(value)) return String(value);
  return value.toFixed(1);
}

export function MetricTrendChart({
  title,
  metric,
  points,
  color,
  soft,
  mode = "area",
  emptyHint,
}: {
  title: string;
  metric: string;
  points: ChartPoint[];
  color: string;
  soft: string;
  mode?: "area" | "bar";
  emptyHint?: string;
}) {
  if (!points.length) {
    return (
      <section className="chart-panel">
        <h3>{title}</h3>
        <p className="muted">{emptyHint || "No observations in this window."}</p>
      </section>
    );
  }

  const data = points.map((p) => ({
    ...p,
    label: shortDay(p.day),
    display: formatValue(metric, p.v),
  }));

  const latest = points[points.length - 1];

  return (
    <section className="chart-panel">
      <div className="chart-head">
        <h3>{title}</h3>
        <p className="chart-latest" style={{ color }}>
          {formatValue(metric, latest.v)}
          {latest.unit && metric !== "sleep" ? ` ${latest.unit}` : ""}
        </p>
      </div>
      <div className="chart-frame">
        <ResponsiveContainer width="100%" height={220}>
          {mode === "bar" ? (
            <BarChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid stroke="rgba(26,35,48,0.08)" vertical={false} />
              <XAxis dataKey="label" tickLine={false} axisLine={false} minTickGap={18} />
              <YAxis
                tickLine={false}
                axisLine={false}
                width={36}
                tickFormatter={(v) => (metric === "sleep" ? `${Math.round(Number(v) / 60)}h` : String(v))}
              />
              <Tooltip
                formatter={(value: number) => [formatValue(metric, value), title]}
                labelFormatter={(label) => String(label)}
                contentStyle={{ borderRadius: 12, borderColor: "rgba(26,35,48,0.08)" }}
              />
              <Bar dataKey="v" fill={color} radius={[8, 8, 0, 0]} />
            </BarChart>
          ) : (
            <AreaChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
              <defs>
                <linearGradient id={`fill-${metric}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={color} stopOpacity={0.35} />
                  <stop offset="100%" stopColor={soft} stopOpacity={0.05} />
                </linearGradient>
              </defs>
              <CartesianGrid stroke="rgba(26,35,48,0.08)" vertical={false} />
              <XAxis dataKey="label" tickLine={false} axisLine={false} minTickGap={18} />
              <YAxis
                tickLine={false}
                axisLine={false}
                width={36}
                domain={["auto", "auto"]}
                tickFormatter={(v) => (metric === "sleep" ? `${Math.round(Number(v) / 60)}h` : String(v))}
              />
              <Tooltip
                formatter={(value: number) => [formatValue(metric, value), title]}
                labelFormatter={(label) => String(label)}
                contentStyle={{ borderRadius: 12, borderColor: "rgba(26,35,48,0.08)" }}
              />
              <Area
                type="monotone"
                dataKey="v"
                stroke={color}
                strokeWidth={2.2}
                fill={`url(#fill-${metric})`}
                dot={{ r: 2.5, strokeWidth: 0, fill: color }}
                activeDot={{ r: 4 }}
              />
            </AreaChart>
          )}
        </ResponsiveContainer>
      </div>
    </section>
  );
}
