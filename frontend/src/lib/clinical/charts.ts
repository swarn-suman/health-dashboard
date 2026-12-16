import type { jsPDF } from "jspdf";
import { fmtDay } from "./time";

export type RGB = [number, number, number];

export const COLORS = {
  ink: [26, 35, 48] as RGB,
  muted: [95, 111, 130] as RGB,
  line: [211, 221, 232] as RGB,
  grid: [232, 238, 245] as RGB,
  heart: [217, 48, 37] as RGB,
  heartSoft: [250, 220, 217] as RGB,
  hrv: [0, 131, 143] as RGB,
  spo2: [26, 115, 232] as RGB,
  sleep: [91, 70, 196] as RGB,
  steps: [11, 128, 67] as RGB,
  bpSys: [176, 32, 32] as RGB,
  bpDia: [26, 90, 176] as RGB,
  weight: [120, 85, 40] as RGB,
  accent: [26, 115, 232] as RGB,
  okBand: [226, 243, 232] as RGB,
  warn: [227, 116, 0] as RGB,
  attention: [200, 40, 30] as RGB,
};

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ChartPoint {
  x: number;
  y: number | null;
}

export interface ChartSeries {
  label: string;
  color: RGB;
  kind: "line" | "bar" | "dots";
  points: ChartPoint[];
}

export interface RefLine {
  value: number;
  label: string;
  color: RGB;
}

export interface RefBand {
  from: number;
  to: number;
  color: RGB;
  label?: string;
}

export interface RangeBand {
  min: (number | null)[];
  max: (number | null)[];
  color: RGB;
  label: string;
}

export interface DayChartOptions {
  title: string;
  subtitle?: string;
  days: string[];
  series: ChartSeries[];
  unit?: string;
  yMin?: number;
  yMax?: number;
  refLines?: RefLine[];
  refBands?: RefBand[];
  rangeBand?: RangeBand;
  yFormat?: (v: number) => string;
  xLabels?: string[];
  emptyText?: string;
}

function opacity(doc: jsPDF, value: number): void {
  const GState = (doc as unknown as { GState: new (o: { opacity: number }) => unknown }).GState;
  (doc as unknown as { setGState: (g: unknown) => void }).setGState(new GState({ opacity: value }));
}

function niceStep(range: number, targetTicks: number): number {
  const raw = range / Math.max(1, targetTicks);
  const pow = 10 ** Math.floor(Math.log10(raw));
  const f = raw / pow;
  const nice = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
  return nice * pow;
}

function scaleY(values: number[], yMin?: number, yMax?: number): { lo: number; hi: number; ticks: number[] } {
  let lo = yMin ?? Math.min(...values);
  let hi = yMax ?? Math.max(...values);
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
    lo = 0;
    hi = 1;
  }
  if (hi === lo) {
    hi += 1;
    lo -= 1;
  }
  const step = niceStep(hi - lo, 4);
  if (yMin === undefined) lo = Math.floor(lo / step) * step;
  if (yMax === undefined) hi = Math.ceil(hi / step) * step;
  const ticks: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-6; v += step) ticks.push(Math.round(v * 1000) / 1000);
  return { lo, hi, ticks };
}

function drawLegend(doc: jsPDF, right: number, y: number, items: { label: string; color: RGB; kind: string }[]): void {
  doc.setFontSize(7);
  doc.setFont("helvetica", "normal");
  let x = right;
  for (const item of [...items].reverse()) {
    const w = doc.getTextWidth(item.label);
    x -= w;
    doc.setTextColor(...COLORS.muted);
    doc.text(item.label, x, y);
    x -= 4.2;
    doc.setFillColor(...item.color);
    doc.setDrawColor(...item.color);
    if (item.kind === "bar" || item.kind === "band") doc.rect(x, y - 2.2, 3, 2.6, "F");
    else {
      doc.setLineWidth(0.5);
      doc.line(x, y - 0.9, x + 3, y - 0.9);
    }
    x -= 4;
  }
}

export function drawDayChart(doc: jsPDF, rect: Rect, opts: DayChartOptions): void {
  const { x, y, w, h } = rect;
  const padL = 11;
  const padR = 2;
  const padT = 9;
  const padB = 7;
  const plot: Rect = { x: x + padL, y: y + padT, w: w - padL - padR, h: h - padT - padB };

  doc.setFillColor(255, 255, 255);
  doc.setDrawColor(...COLORS.line);
  doc.setLineWidth(0.2);
  doc.roundedRect(x, y, w, h, 1.5, 1.5, "FD");

  doc.setFont("helvetica", "bold");
  doc.setFontSize(8.5);
  doc.setTextColor(...COLORS.ink);
  doc.text(opts.title, x + 2.5, y + 5);
  const titleW = doc.getTextWidth(opts.title);
  if (opts.subtitle) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(6.8);
    doc.setTextColor(...COLORS.muted);
    doc.text(opts.subtitle, x + 2.5 + titleW + 2, y + 5);
  }

  const all: number[] = [];
  for (const s of opts.series) for (const p of s.points) if (p.y !== null) all.push(p.y);
  if (opts.rangeBand) {
    for (const v of opts.rangeBand.min) if (v !== null) all.push(v);
    for (const v of opts.rangeBand.max) if (v !== null) all.push(v);
  }
  if (!all.length) {
    doc.setFont("helvetica", "italic");
    doc.setFontSize(8);
    doc.setTextColor(...COLORS.muted);
    doc.text(opts.emptyText ?? "No data recorded in this period", x + w / 2, y + h / 2 + 1, { align: "center" });
    return;
  }
  const withRefs = [...all, ...(opts.refLines ?? []).map((r) => r.value)];
  const pad = (Math.max(...withRefs) - Math.min(...withRefs)) * 0.08 || 1;
  const sc = scaleY(
    withRefs,
    opts.yMin ?? undefined,
    opts.yMax ?? undefined,
  );
  let { lo, hi } = sc;
  let ticks = sc.ticks;
  if (opts.yMin === undefined && opts.yMax === undefined) {
    const padded = scaleY([Math.min(...withRefs) - pad, Math.max(...withRefs) + pad]);
    lo = padded.lo;
    hi = padded.hi;
    ticks = padded.ticks;
  }
  const n = Math.max(1, opts.days.length);
  const xAt = (i: number) => plot.x + (n === 1 ? plot.w / 2 : ((i + 0.5) / n) * plot.w);
  const yAt = (v: number) => plot.y + plot.h - ((v - lo) / (hi - lo)) * plot.h;
  const clampY = (v: number) => Math.min(plot.y + plot.h, Math.max(plot.y, yAt(v)));

  // reference bands
  for (const band of opts.refBands ?? []) {
    const top = clampY(Math.min(hi, band.to));
    const bottom = clampY(Math.max(lo, band.from));
    if (bottom > top) {
      doc.setFillColor(...band.color);
      doc.rect(plot.x, top, plot.w, bottom - top, "F");
    }
  }

  // grid + y ticks
  doc.setLineWidth(0.1);
  doc.setFontSize(6.5);
  doc.setFont("helvetica", "normal");
  const fmt = opts.yFormat ?? ((v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(1)));
  for (const t of ticks) {
    const yy = yAt(t);
    doc.setDrawColor(...COLORS.grid);
    doc.line(plot.x, yy, plot.x + plot.w, yy);
    doc.setTextColor(...COLORS.muted);
    doc.text(fmt(t), plot.x - 1.5, yy + 1, { align: "right" });
  }
  doc.setDrawColor(...COLORS.line);
  doc.setLineWidth(0.2);
  doc.line(plot.x, plot.y + plot.h, plot.x + plot.w, plot.y + plot.h);

  // x labels
  const labelEvery = Math.max(1, Math.ceil(n / 8));
  doc.setFontSize(6.3);
  doc.setTextColor(...COLORS.muted);
  for (let i = 0; i < n; i += labelEvery) {
    doc.text(opts.xLabels?.[i] ?? fmtDay(opts.days[i]!, false), xAt(i), plot.y + plot.h + 3.6, { align: "center" });
  }

  // range band (e.g. daily min-max)
  if (opts.rangeBand) {
    const { min, max, color } = opts.rangeBand;
    const bw = Math.min(plot.w / n, 8) * 0.55;
    doc.setFillColor(...color);
    opacity(doc, 0.35);
    for (let i = 0; i < n; i++) {
      const a = min[i];
      const b = max[i];
      if (a === null || a === undefined || b === null || b === undefined) continue;
      const top = clampY(b);
      const bottom = clampY(a);
      doc.roundedRect(xAt(i) - bw / 2, top, bw, Math.max(0.4, bottom - top), 0.4, 0.4, "F");
    }
    opacity(doc, 1);
  }

  // reference lines
  for (const ref of opts.refLines ?? []) {
    if (ref.value < lo || ref.value > hi) continue;
    const yy = yAt(ref.value);
    doc.setDrawColor(...ref.color);
    doc.setLineWidth(0.25);
    (doc as unknown as { setLineDashPattern: (a: number[], p: number) => void }).setLineDashPattern([1.2, 1], 0);
    doc.line(plot.x, yy, plot.x + plot.w, yy);
    (doc as unknown as { setLineDashPattern: (a: number[], p: number) => void }).setLineDashPattern([], 0);
    doc.setFontSize(6);
    doc.setTextColor(...ref.color);
    doc.text(ref.label, plot.x + plot.w - 0.8, yy - 0.8, { align: "right" });
  }

  // series
  const barSeries = opts.series.filter((s) => s.kind === "bar");
  const bwTotal = Math.min(plot.w / n, 9) * 0.7;
  const barW = bwTotal / Math.max(1, barSeries.length);
  for (const s of opts.series) {
    doc.setDrawColor(...s.color);
    doc.setFillColor(...s.color);
    if (s.kind === "bar") {
      const idx = barSeries.indexOf(s);
      for (const p of s.points) {
        if (p.y === null) continue;
        const bx = xAt(p.x) - bwTotal / 2 + idx * barW;
        const base = clampY(Math.max(lo, 0));
        const top = clampY(p.y);
        doc.rect(bx, Math.min(top, base), barW, Math.max(0.3, Math.abs(base - top)), "F");
      }
    } else if (s.kind === "line") {
      doc.setLineWidth(0.5);
      let prev: { x: number; y: number } | null = null;
      for (const p of s.points) {
        if (p.y === null) {
          prev = null;
          continue;
        }
        const cur = { x: xAt(p.x), y: clampY(p.y) };
        if (prev) doc.line(prev.x, prev.y, cur.x, cur.y);
        prev = cur;
      }
      for (const p of s.points) {
        if (p.y === null) continue;
        doc.circle(xAt(p.x), clampY(p.y), n > 45 ? 0.35 : 0.75, "F");
      }
    } else {
      for (const p of s.points) {
        if (p.y === null) continue;
        doc.circle(xAt(p.x), clampY(p.y), 0.9, "F");
      }
    }
  }

  const legend: { label: string; color: RGB; kind: string }[] = opts.series.map((s) => ({
    label: s.label,
    color: s.color,
    kind: s.kind,
  }));
  if (opts.rangeBand) legend.unshift({ label: opts.rangeBand.label, color: opts.rangeBand.color, kind: "band" });
  drawLegend(doc, x + w - 2.5, y + 5, legend);
}

export interface StackedBarRow {
  label: string;
  detail?: string;
  share: number;
  color: RGB;
}

export function drawShareBars(doc: jsPDF, rect: Rect, title: string, rows: StackedBarRow[], footnote?: string): void {
  const { x, y, w, h } = rect;
  doc.setFillColor(255, 255, 255);
  doc.setDrawColor(...COLORS.line);
  doc.setLineWidth(0.2);
  doc.roundedRect(x, y, w, h, 1.5, 1.5, "FD");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(8.5);
  doc.setTextColor(...COLORS.ink);
  doc.text(title, x + 2.5, y + 5);

  const top = y + 9;
  const rowH = Math.min(7, (h - 14) / Math.max(1, rows.length));
  const labelW = 38;
  const barX = x + 3 + labelW;
  const barW = w - labelW - 22;
  rows.forEach((row, i) => {
    const yy = top + i * rowH;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7);
    doc.setTextColor(...COLORS.ink);
    doc.text(row.label, x + 3, yy + 3.2);
    if (row.detail) {
      doc.setTextColor(...COLORS.muted);
      doc.setFontSize(6);
      doc.text(row.detail, x + 3, yy + 5.6);
    }
    doc.setFillColor(...COLORS.grid);
    doc.rect(barX, yy + 0.8, barW, rowH * 0.5, "F");
    doc.setFillColor(...row.color);
    doc.rect(barX, yy + 0.8, Math.max(0.2, barW * row.share), rowH * 0.5, "F");
    doc.setFontSize(7);
    doc.setTextColor(...COLORS.ink);
    doc.text(`${(row.share * 100).toFixed(row.share > 0 && row.share < 0.1 ? 1 : 0)}%`, x + w - 3, yy + 3.2, { align: "right" });
  });
  if (footnote) {
    doc.setFont("helvetica", "italic");
    doc.setFontSize(6);
    doc.setTextColor(...COLORS.muted);
    doc.text(doc.splitTextToSize(footnote, w - 6) as string[], x + 3, y + h - 3);
  }
}
