import type { jsPDF as JsPdf } from "jspdf";
import {
  COLORS,
  drawDayChart,
  drawShareBars,
  type ChartSeries,
  type RGB,
  type Rect,
} from "./charts";
import { fmtMinutes, type DayRow, type Flag, type ReportAnalysis } from "./analysis";
import { fmtDateTime, fmtDay } from "./time";
import type { LoadedReportData } from "./types";

export const REPORT_SITE = "health.saketsuman.com";

const PAGE_W = 210;
const PAGE_H = 297;
const M = 14;
const CW = PAGE_W - 2 * M;
const TOP = 22;
const BOTTOM = PAGE_H - 16;

export interface BuiltReport {
  bytes: ArrayBuffer;
  filename: string;
  pages: number;
  reportId: string;
}

/** Standard PDF fonts only cover Latin-1; keep user text printable instead of silently corrupting it. */
function safe(text: unknown): string {
  return String(text ?? "")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u2265/g, ">=")
    .replace(/\u2264/g, "<=")
    .replace(/\u2082/g, "2")
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/[^\x20-\x7E\u00A0-\u00FF]/g, "?");
}

class Page {
  y = TOP;
  constructor(readonly doc: JsPdf) {}

  ensure(h: number): void {
    if (this.y + h > BOTTOM) this.add();
  }

  add(): void {
    this.doc.addPage();
    this.y = TOP;
  }

  gap(n: number): void {
    this.y += n;
  }

  text(
    str: string,
    opts: { size?: number; bold?: boolean; italic?: boolean; color?: RGB; x?: number; width?: number; lh?: number } = {},
  ): void {
    const { doc } = this;
    const size = opts.size ?? 9;
    doc.setFont("helvetica", opts.bold ? "bold" : opts.italic ? "italic" : "normal");
    doc.setFontSize(size);
    doc.setTextColor(...(opts.color ?? COLORS.ink));
    const lines = doc.splitTextToSize(safe(str), opts.width ?? CW) as string[];
    const lh = opts.lh ?? size * 0.42;
    for (const line of lines) {
      this.ensure(lh + 0.5);
      doc.text(line, opts.x ?? M, this.y + size * 0.3);
      this.y += lh;
    }
  }

  section(title: string, color: RGB = COLORS.accent, note?: string, need = 14): void {
    this.ensure(need);
    const { doc } = this;
    doc.setFillColor(...color);
    doc.rect(M, this.y, 1.6, 6, "F");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(12);
    doc.setTextColor(...COLORS.ink);
    doc.text(safe(title), M + 4, this.y + 4.7);
    if (note) {
      doc.setFont("helvetica", "normal");
      doc.setFontSize(7.5);
      doc.setTextColor(...COLORS.muted);
      doc.text(safe(note), PAGE_W - M, this.y + 4.7, { align: "right" });
    }
    this.y += 9;
  }

  sub(title: string): void {
    this.ensure(8);
    this.doc.setFont("helvetica", "bold");
    this.doc.setFontSize(9);
    this.doc.setTextColor(...COLORS.ink);
    this.doc.text(safe(title), M, this.y + 3);
    this.y += 5.5;
  }

  chart(h: number, draw: (rect: Rect) => void, w = CW, x = M): void {
    this.ensure(h + 3);
    draw({ x, y: this.y, w, h });
    this.y += h + 3;
  }

  table(
    cols: { header: string; w: number; align?: "left" | "right" | "center" }[],
    rows: string[][],
    opts: { rowH?: number; size?: number; highlight?: (row: string[], i: number) => RGB | null } = {},
  ): void {
    const { doc } = this;
    const rowH = opts.rowH ?? 5.4;
    const size = opts.size ?? 7.6;
    const drawHeader = () => {
      doc.setFillColor(...COLORS.ink);
      doc.rect(M, this.y, CW, rowH + 0.6, "F");
      doc.setFont("helvetica", "bold");
      doc.setFontSize(size);
      doc.setTextColor(255, 255, 255);
      let x = M;
      for (const c of cols) {
        const tx = c.align === "right" ? x + c.w - 1.5 : c.align === "center" ? x + c.w / 2 : x + 1.5;
        doc.text(safe(c.header), tx, this.y + rowH * 0.72, { align: c.align ?? "left" });
        x += c.w;
      }
      this.y += rowH + 0.6;
    };
    this.ensure(rowH * 3);
    drawHeader();
    rows.forEach((row, i) => {
      if (this.y + rowH > BOTTOM) {
        this.add();
        drawHeader();
      }
      const hl = opts.highlight?.(row, i);
      if (hl) {
        doc.setFillColor(...hl);
        doc.rect(M, this.y, CW, rowH, "F");
      } else if (i % 2 === 1) {
        doc.setFillColor(246, 249, 252);
        doc.rect(M, this.y, CW, rowH, "F");
      }
      doc.setFont("helvetica", "normal");
      doc.setFontSize(size);
      doc.setTextColor(...COLORS.ink);
      let x = M;
      cols.forEach((c, ci) => {
        const raw = safe(row[ci] ?? "");
        const fitted = doc.splitTextToSize(raw, c.w - 3)[0] as string;
        const tx = c.align === "right" ? x + c.w - 1.5 : c.align === "center" ? x + c.w / 2 : x + 1.5;
        doc.text(fitted ?? "", tx, this.y + rowH * 0.7, { align: c.align ?? "left" });
        x += c.w;
      });
      this.y += rowH;
    });
    doc.setDrawColor(...COLORS.line);
    doc.setLineWidth(0.2);
    doc.line(M, this.y, M + CW, this.y);
    this.y += 3;
  }
}

function kpi(
  doc: JsPdf,
  rect: Rect,
  label: string,
  value: string,
  hint: string,
  color: RGB,
): void {
  doc.setFillColor(255, 255, 255);
  doc.setDrawColor(...COLORS.line);
  doc.setLineWidth(0.2);
  doc.roundedRect(rect.x, rect.y, rect.w, rect.h, 1.5, 1.5, "FD");
  doc.setFillColor(...color);
  doc.rect(rect.x, rect.y + 2, 1, rect.h - 4, "F");
  doc.setFont("helvetica", "normal");
  doc.setFontSize(6.8);
  doc.setTextColor(...COLORS.muted);
  doc.text(safe(label), rect.x + 3.2, rect.y + 4.6);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(13);
  doc.setTextColor(...COLORS.ink);
  doc.text(safe(value), rect.x + 3.2, rect.y + 11.2);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(6.3);
  doc.setTextColor(...COLORS.muted);
  doc.text(doc.splitTextToSize(safe(hint), rect.w - 5).slice(0, 2) as string[], rect.x + 3.2, rect.y + 15);
}

const FLAG_COLOR: Record<Flag["level"], RGB> = {
  attention: COLORS.attention,
  watch: COLORS.warn,
  info: COLORS.accent,
};
const FLAG_LABEL: Record<Flag["level"], string> = {
  attention: "REVIEW SOON",
  watch: "WATCH",
  info: "NOTE",
};

function num(v: number | null | undefined, digits = 0): string {
  if (v === null || v === undefined || Number.isNaN(v)) return "-";
  return digits ? v.toFixed(digits) : String(Math.round(v));
}

function seriesFromDays(
  days: DayRow[],
  pick: (d: DayRow) => number | null,
  label: string,
  color: RGB,
  kind: ChartSeries["kind"],
): ChartSeries {
  return { label, color, kind, points: days.map((d, i) => ({ x: i, y: pick(d) })) };
}

export async function sha256Hex(text: string): Promise<string> {
  const buf = new TextEncoder().encode(text);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", buf);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function buildReportPdf(
  data: LoadedReportData,
  a: ReportAnalysis,
  opts: { generatedAt?: Date; site?: string } = {},
): Promise<BuiltReport> {
  const { jsPDF } = await import("jspdf");
  const site = opts.site ?? REPORT_SITE;
  const generatedAt = opts.generatedAt ?? new Date();
  const tz = a.timezone;
  const doc = new jsPDF({ unit: "mm", format: "a4", compress: true });
  const periodText = `${fmtDay(a.period.fromDay)} - ${fmtDay(a.period.toDay)}`;

  const fingerprint = await sha256Hex(
    JSON.stringify({
      p: data.patientId,
      period: a.period,
      days: a.days,
      bp: a.bp?.readings,
      sym: a.symptoms,
      cov: a.coverage.map((c) => [c.metric, c.records]),
    }),
  );
  const reportId = `FH-${a.period.toDay.replace(/-/g, "")}-${fingerprint.slice(0, 8).toUpperCase()}`;

  doc.setProperties({
    title: `Cardiac monitoring report - ${safe(data.patientName)} - ${periodText}`,
    subject: `Generated from ${site}`,
    author: site,
    creator: site,
    keywords: `${reportId}, ${a.period.fromDay}, ${a.period.toDay}`,
  });

  const pg = new Page(doc);
  const profile = data.profile;

  // ---------------------------------------------------------------- cover
  doc.setFillColor(...COLORS.accent);
  doc.rect(0, 0, PAGE_W, 34, "F");
  doc.setFillColor(23, 78, 166);
  doc.rect(0, 34, PAGE_W, 1.2, "F");
  doc.setTextColor(255, 255, 255);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(20);
  doc.text("Cardiac Monitoring Report", M, 17);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.text("Wearable and home-monitoring summary prepared for clinical review", M, 24);
  doc.setFontSize(8);
  doc.text(site, M, 29.5);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(9);
  doc.text(`Period  ${periodText}`, PAGE_W - M, 17, { align: "right" });
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  doc.text(`${a.periodDays} days  -  ${tz}`, PAGE_W - M, 23, { align: "right" });
  doc.text(`Report ID ${reportId}`, PAGE_W - M, 29.5, { align: "right" });
  pg.y = 42;

  // patient + report details
  const age = a.ageOnEnd;
  const sex = profile.sex ? profile.sex.charAt(0).toUpperCase() + profile.sex.slice(1) : null;
  const leftRows: [string, string][] = [
    ["Patient", data.patientName],
    ["Age / sex", [age !== null ? `${age} years` : null, sex].filter(Boolean).join(" / ") || "Not recorded"],
    ["Date of birth", profile.date_of_birth ? fmtDay(profile.date_of_birth) : "Not recorded"],
    ["Height", profile.height_cm ? `${profile.height_cm} cm` : "Not recorded"],
    ["Emergency contact", profile.emergency_contact || "Not recorded"],
  ];
  const rightRows: [string, string][] = [
    ["Reporting period", periodText],
    ["Generated", `${fmtDateTime(generatedAt.getTime(), tz)} (${tz})`],
    ["Cardiologist", profile.cardiologist_name || "Not recorded"],
    ["Hospital / clinic", profile.hospital || "Not recorded"],
    ["Last wearable data", a.lastDataAt ? fmtDateTime(a.lastDataAt, tz) : "None in period"],
  ];
  const colW = CW / 2 - 2;
  const boxY = pg.y;
  doc.setFillColor(246, 249, 252);
  doc.setDrawColor(...COLORS.line);
  doc.roundedRect(M, boxY, CW, 34, 1.5, 1.5, "FD");
  [leftRows, rightRows].forEach((rows, ci) => {
    rows.forEach(([k, v], i) => {
      const x = M + 3 + ci * (colW + 4);
      const y = boxY + 6 + i * 6.2;
      doc.setFont("helvetica", "normal");
      doc.setFontSize(7);
      doc.setTextColor(...COLORS.muted);
      doc.text(safe(k), x, y);
      doc.setFont("helvetica", "bold");
      doc.setFontSize(8.4);
      doc.setTextColor(...COLORS.ink);
      doc.text(doc.splitTextToSize(safe(v), colW - 30)[0] as string, x + 30, y);
    });
  });
  pg.y = boxY + 38;

  // clinical background
  pg.section("Clinical background", COLORS.heart);
  const bg: [string, string][] = [
    ["Diagnoses / conditions", profile.conditions.join("; ") || "Not recorded"],
    ["Implanted devices / procedures", profile.implanted_devices.join("; ") || "None recorded"],
    ["Allergies", profile.allergies.join("; ") || "None recorded"],
  ];
  if (profile.history_notes) bg.push(["History notes", profile.history_notes]);
  for (const [k, v] of bg) {
    pg.ensure(6);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8);
    doc.setTextColor(...COLORS.muted);
    doc.text(safe(k), M, pg.y + 2.6);
    pg.text(v, { size: 8.6, x: M + 48, width: CW - 48, lh: 4 });
    pg.gap(1.2);
  }
  if (profile.medications.length) {
    pg.gap(1);
    pg.sub("Current medications (as entered by the family - verify against the prescription)");
    pg.table(
      [
        { header: "Medicine", w: 52 },
        { header: "Dose", w: 30 },
        { header: "Schedule", w: 46 },
        { header: "Purpose", w: 54 },
      ],
      profile.medications.map((m) => [m.name, m.dose, m.schedule, m.purpose ?? ""]),
    );
  } else {
    pg.text("Medications: none recorded in the app.", { size: 8.4, color: COLORS.muted });
    pg.gap(2);
  }

  // KPI grid
  pg.section("Period at a glance", COLORS.accent);
  const cardW = (CW - 9) / 4;
  const cardH = 20;
  const cards: { label: string; value: string; hint: string; color: RGB }[] = [
    {
      label: "Resting heart rate",
      value: a.rhr ? `${num(a.rhr.avg)} bpm` : "-",
      hint: a.rhr ? `range ${a.rhr.min}-${a.rhr.max}, ${a.rhr.n} day(s)` : "No data",
      color: COLORS.heart,
    },
    {
      label: "Heart rate peak / low",
      value: a.hrSamples ? `${a.hrSamples.max} / ${a.hrSamples.min}` : "-",
      hint: a.hrSamples ? `${a.hrSamples.n.toLocaleString("en-US")} samples, avg ${num(a.hrSamples.avg)}` : "No intraday samples",
      color: COLORS.heart,
    },
    {
      label: "HRV (RMSSD)",
      value: a.hrv ? `${num(a.hrv.avg)} ms` : "-",
      hint: a.hrv ? `range ${num(a.hrv.min)}-${num(a.hrv.max)}` : "No data",
      color: COLORS.hrv,
    },
    {
      label: "Blood oxygen",
      value: a.spo2 ? `${num(a.spo2.avg, 1)} %` : "-",
      hint: a.spo2 ? `lowest ${a.spo2.min}%, ${a.spo2.below92} sample(s) <92%` : "No data",
      color: COLORS.spo2,
    },
    {
      label: "Blood pressure (home)",
      value: a.bp ? `${a.bp.avgSys}/${a.bp.avgDia}` : "-",
      hint: a.bp ? `${a.bp.readings.length} reading(s), max ${a.bp.maxSys}/${a.bp.maxDia}` : "No readings logged",
      color: COLORS.bpSys,
    },
    {
      label: "Sleep (avg per night)",
      value: a.sleep ? fmtMinutes(a.sleep.avg) : "-",
      hint: a.sleep ? `${a.sleep.n} night(s), <6h on ${a.sleep.below6Nights}` : "No data",
      color: COLORS.sleep,
    },
    {
      label: "Steps (avg per day)",
      value: a.steps ? Math.round(a.steps.avg).toLocaleString("en-US") : "-",
      hint: a.steps ? `target ${a.targets.daily_steps.toLocaleString("en-US")}, met on ${a.steps.daysAtTarget} day(s)` : "No data",
      color: COLORS.steps,
    },
    {
      label: "Symptoms logged",
      value: String(a.symptoms.length),
      hint: a.symptomCounts[0] ? `most frequent: ${a.symptomCounts[0].symptom}` : "None reported",
      color: COLORS.warn,
    },
  ];
  pg.ensure(cardH * 2 + 6);
  cards.forEach((c, i) => {
    kpi(
      doc,
      { x: M + (i % 4) * (cardW + 3), y: pg.y + Math.floor(i / 4) * (cardH + 3), w: cardW, h: cardH },
      c.label,
      c.value,
      c.hint,
      c.color,
    );
  });
  pg.y += 2 * cardH + 6;

  // flags
  pg.section("Items for clinician review", COLORS.warn, "Prompts for discussion - not diagnoses");
  if (!a.flags.length) {
    pg.text("No threshold-based items were raised from the data available in this period.", { size: 8.6, color: COLORS.muted });
  }
  for (const f of a.flags) {
    const bodyLines = doc.splitTextToSize(safe(f.detail), CW - 32) as string[];
    const titleLines = doc.splitTextToSize(safe(f.title), CW - 32) as string[];
    const h = titleLines.length * 4 + bodyLines.length * 3.5 + 3;
    pg.ensure(h + 1.5);
    const col = FLAG_COLOR[f.level];
    doc.setFillColor(...col);
    doc.roundedRect(M, pg.y, 24, 4.6, 1, 1, "F");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(6.4);
    doc.setTextColor(255, 255, 255);
    doc.text(FLAG_LABEL[f.level], M + 12, pg.y + 3.2, { align: "center" });
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8.6);
    doc.setTextColor(...COLORS.ink);
    doc.text(titleLines, M + 28, pg.y + 3.4);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.6);
    doc.setTextColor(...COLORS.muted);
    doc.text(bodyLines, M + 28, pg.y + 3.4 + titleLines.length * 4);
    pg.y += h + 1.5;
  }

  // ---------------------------------------------------------------- heart
  pg.add();
  pg.section("Heart rate and rhythm", COLORS.heart, "Wearable optical sensor", 80);
  const days = a.days;
  const dayLabels = days.map((d) => d.day);
  pg.chart(66, (rect) =>
    drawDayChart(doc, rect, {
      title: "Daily heart rate",
      subtitle: "bpm",
      days: dayLabels,
      rangeBand: {
        min: days.map((d) => d.hrMin),
        max: days.map((d) => d.hrMax),
        color: COLORS.heart,
        label: "Daily min-max",
      },
      series: [
        seriesFromDays(days, (d) => d.hrAvg, "Daily average", COLORS.ink, "line"),
        seriesFromDays(days, (d) => d.rhr, "Resting HR", COLORS.heart, "line"),
      ],
      refLines: [{ value: a.targets.resting_hr_max, label: `resting limit ${a.targets.resting_hr_max}`, color: COLORS.warn }],
      emptyText: "No heart rate data recorded in this period",
    }),
  );

  const half = (CW - 4) / 2;
  pg.ensure(56);
  const rowY = pg.y;
  if (a.hrSamples) {
    const hs = a.hrSamples;
    drawDayChart(doc, { x: M, y: rowY, w: half, h: 52 }, {
      title: "Average by hour of day",
      subtitle: "bpm",
      days: hs.hourly.map((h) => String(h.hour)),
      xLabels: hs.hourly.map((h) => `${String(h.hour).padStart(2, "0")}h`),
      series: [
        {
          label: "Hourly average",
          color: COLORS.heart,
          kind: "bar",
          points: hs.hourly.map((h, i) => ({ x: i, y: h.avg })),
        },
      ],
      yMin: Math.max(0, Math.floor(Math.min(...hs.hourly.filter((h) => h.avg !== null).map((h) => h.avg!)) / 10) * 10 - 10),
      emptyText: "Not enough samples",
    });
  } else {
    drawDayChart(doc, { x: M, y: rowY, w: half, h: 52 }, {
      title: "Average by hour of day",
      days: [],
      series: [],
      emptyText: "No intraday samples recorded",
    });
  }
  if (a.zones) {
    const zoneColors: RGB[] = [[190, 205, 220], [140, 180, 225], [90, 150, 230], [240, 150, 60], [217, 48, 37]];
    drawShareBars(
      doc,
      { x: M + half + 4, y: rowY, w: half, h: 52 },
      "Time spent by heart rate range",
      a.zones.rows.map((r, i) => ({ label: r.label, detail: r.range, share: r.share, color: zoneColors[i]! })),
      `${a.zones.basis}. n = ${a.zones.totalSamples.toLocaleString("en-US")} samples.`,
    );
  } else {
    drawShareBars(doc, { x: M + half + 4, y: rowY, w: half, h: 52 }, "Time spent by heart rate range", [], "No intraday samples recorded");
  }
  pg.y = rowY + 56;
  pg.sub("Heart rate summary");
  const hs = a.hrSamples;
  pg.table(
    [
      { header: "Measure", w: 70 },
      { header: "Value", w: 42, align: "right" },
      { header: "Context", w: 70 },
    ],
    [
      ["Average resting heart rate", a.rhr ? `${num(a.rhr.avg, 1)} bpm` : "-", a.rhr ? `lowest ${a.rhr.min}, highest ${a.rhr.max}` : "no resting HR data"],
      [
        "Resting heart rate trend",
        a.rhrTrend ? `${a.rhrTrend.delta > 0 ? "+" : ""}${a.rhrTrend.delta} bpm` : "-",
        a.rhrTrend ? `${a.rhrTrend.direction}; ${a.rhrTrend.basis}` : "needs at least 5 days of data",
      ],
      ["Peak recorded heart rate", hs ? `${hs.max} bpm` : "-", hs ? `${hs.n.toLocaleString("en-US")} samples in period` : "no intraday samples"],
      ["Lowest recorded heart rate", hs ? `${hs.min} bpm` : "-", ""],
      [
        "Samples above 100 bpm",
        hs ? `${hs.above100} (${num((hs.above100 / hs.n) * 100, 1)}%)` : "-",
        "includes exercise and activity",
      ],
      ["Samples below 50 bpm", hs ? `${hs.below50} (${num((hs.below50 / hs.n) * 100, 1)}%)` : "-", "normal for some people, esp. asleep"],
      [
        "Night-time dip (00:00-06:00 vs 09:00-21:00)",
        hs?.nightDipPct !== null && hs?.nightDipPct !== undefined ? `${hs.nightDipPct}%` : "-",
        hs && hs.nightAvg !== null ? `night ${hs.nightAvg} vs day ${hs.dayAvg} bpm` : "not enough samples at night/day",
      ],
    ],
  );

  // ---------------------------------------------------------------- oxygen + hrv
  pg.gap(3);
  pg.section("Blood oxygen and heart rate variability", COLORS.spo2, undefined, 76);
  const spoMin = a.spo2 ? Math.min(88, Math.floor(a.spo2.min) - 1) : 88;
  pg.chart(58, (rect) =>
    drawDayChart(doc, rect, {
      title: "Blood oxygen (SpO2)",
      subtitle: "% - daily average and daily lowest",
      days: dayLabels,
      yMin: spoMin,
      yMax: 100,
      series: [
        seriesFromDays(days, (d) => d.spo2Avg, "Daily average", COLORS.spo2, "line"),
        seriesFromDays(days, (d) => (d.spo2Min !== null && d.spo2Avg !== null && d.spo2Min < d.spo2Avg - 0.3 ? d.spo2Min : null), "Daily lowest", COLORS.attention, "dots"),
      ],
      refLines: [
        { value: a.targets.spo2_min, label: `target ${a.targets.spo2_min}%`, color: COLORS.warn },
        { value: 90, label: "90%", color: COLORS.attention },
      ],
      emptyText: "No SpO2 data recorded in this period",
    }),
  );
  pg.chart(58, (rect) =>
    drawDayChart(doc, rect, {
      title: "Heart rate variability (RMSSD)",
      subtitle: "ms - higher generally means better recovery",
      days: dayLabels,
      series: [seriesFromDays(days, (d) => d.hrv, "Daily HRV", COLORS.hrv, "line")],
      emptyText: "No HRV data recorded in this period",
    }),
  );
  pg.sub("Oxygen readings below 92%");
  if (a.spo2 && a.spo2.lowDays.length) {
    pg.table(
      [
        { header: "Date", w: 60 },
        { header: "Lowest reading", w: 60, align: "right" },
        { header: "Daily average", w: 62, align: "right" },
      ],
      a.spo2.lowDays.map((d) => {
        const row = a.days.find((x) => x.day === d.day)!;
        return [fmtDay(d.day), `${d.min}%`, `${num(row.spo2Avg, 1)}%`];
      }),
    );
  } else {
    pg.text(a.spo2 ? "No readings below 92% were recorded." : "No SpO2 data in this period.", { size: 8.6, color: COLORS.muted });
    pg.gap(2);
  }
  pg.text(
    `HRV summary: ${a.hrv ? `average ${num(a.hrv.avg, 1)} ms, range ${num(a.hrv.min)}-${num(a.hrv.max)} ms${a.hrvTrend ? `, trend ${a.hrvTrend.direction} (${a.hrvTrend.delta > 0 ? "+" : ""}${a.hrvTrend.delta} ms)` : ""}.` : "no data in this period."} Wrist-device SpO2 and HRV vary with sensor fit and movement; use them for trends, not single values.`,
    { size: 8, color: COLORS.muted, lh: 3.8 },
  );

  // ---------------------------------------------------------------- sleep + activity
  pg.gap(3);
  pg.section("Sleep and activity", COLORS.sleep, undefined, 76);
  pg.chart(58, (rect) =>
    drawDayChart(doc, rect, {
      title: "Sleep duration",
      subtitle: "hours per night (longest session)",
      days: dayLabels,
      yMin: 0,
      series: [
        {
          label: "Sleep",
          color: COLORS.sleep,
          kind: "bar",
          points: days.map((d, i) => ({ x: i, y: d.sleepMin === null ? null : Math.round((d.sleepMin / 60) * 10) / 10 })),
        },
      ],
      refLines: [{ value: a.targets.sleep_hours_min, label: `target ${a.targets.sleep_hours_min} h`, color: COLORS.warn }],
      emptyText: "No sleep data recorded in this period",
    }),
  );
  pg.chart(58, (rect) =>
    drawDayChart(doc, rect, {
      title: "Daily steps",
      days: dayLabels,
      yMin: 0,
      yFormat: (v) => (v >= 1000 ? `${Math.round(v / 100) / 10}k` : String(v)),
      series: [seriesFromDays(days, (d) => d.steps, "Steps", COLORS.steps, "bar")],
      refLines: [{ value: a.targets.daily_steps, label: `target ${a.targets.daily_steps.toLocaleString("en-US")}`, color: COLORS.warn }],
      emptyText: "No step data recorded in this period",
    }),
  );
  pg.table(
    [
      { header: "Measure", w: 70 },
      { header: "Value", w: 42, align: "right" },
      { header: "Context", w: 70 },
    ],
    [
      ["Average sleep per night", a.sleep ? fmtMinutes(a.sleep.avg) : "-", a.sleep ? `${a.sleep.n} night(s) recorded` : ""],
      [
        `Nights under ${a.targets.sleep_hours_min} h / under 6 h`,
        a.sleep ? `${a.sleep.belowTargetNights} / ${a.sleep.below6Nights}` : "-",
        a.sleep ? `variability (std dev) ${Math.round(a.sleep.stdevMin)} min` : "",
      ],
      ["Average steps per day", a.steps ? Math.round(a.steps.avg).toLocaleString("en-US") : "-", a.steps ? `best day ${Math.round(a.steps.max).toLocaleString("en-US")}` : ""],
      [
        "Days meeting step target / under 2,000",
        a.steps ? `${a.steps.daysAtTarget} / ${a.steps.lowDays}` : "-",
        a.steps ? `${a.steps.n} day(s) recorded` : "",
      ],
    ],
  );

  // ---------------------------------------------------------------- bp + symptoms
  pg.gap(3);
  pg.section("Blood pressure, symptoms and weight", COLORS.bpSys, "Entered manually by the family", 82);
  const bpPts = (pick: (r: NonNullable<ReportAnalysis["bp"]>["readings"][number]) => number): { x: number; y: number }[] =>
    (a.bp?.readings ?? []).map((r) => {
      const idx = days.findIndex((d) => d.day === r.day);
      return { x: idx + r.hour / 24, y: pick(r) };
    });
  pg.chart(64, (rect) =>
    drawDayChart(doc, rect, {
      title: "Home blood pressure",
      subtitle: "mmHg",
      days: dayLabels,
      series: [
        { label: "Systolic", color: COLORS.bpSys, kind: "line", points: bpPts((r) => r.systolic) },
        { label: "Diastolic", color: COLORS.bpDia, kind: "line", points: bpPts((r) => r.diastolic) },
      ],
      refLines: [
        { value: a.targets.bp_systolic_max, label: `systolic target ${a.targets.bp_systolic_max}`, color: COLORS.bpSys },
        { value: a.targets.bp_diastolic_max, label: `diastolic target ${a.targets.bp_diastolic_max}`, color: COLORS.bpDia },
      ],
      emptyText: "No blood pressure readings were logged in this period",
    }),
  );
  if (a.bp) {
    const bp = a.bp;
    pg.text(
      `${bp.readings.length} reading(s). Average ${bp.avgSys}/${bp.avgDia} mmHg (range ${bp.minSys}-${bp.maxSys} / ${bp.minDia}-${bp.maxDia})${bp.avgPulse ? `, average pulse ${bp.avgPulse} bpm` : ""}. ` +
        `${bp.aboveTarget} above target, ${bp.high140} at or above 140/90, ${bp.low} below 90/60.` +
        `${bp.morningAvg ? ` Morning average ${bp.morningAvg.sys}/${bp.morningAvg.dia} (n=${bp.morningAvg.n}).` : ""}` +
        `${bp.eveningAvg ? ` Evening average ${bp.eveningAvg.sys}/${bp.eveningAvg.dia} (n=${bp.eveningAvg.n}).` : ""}`,
      { size: 8.2, lh: 3.9 },
    );
    pg.gap(2);
    const notable = bp.readings.filter((r) => r.systolic >= 140 || r.diastolic >= 90 || r.systolic < 90 || r.diastolic < 60);
    pg.sub(`Readings outside the safe range (140/90 or higher, or below 90/60) - ${notable.length} of ${bp.readings.length}`);
    if (notable.length) {
      pg.table(
        [
          { header: "Date", w: 30 },
          { header: "Time", w: 20, align: "center" },
          { header: "Systolic", w: 28, align: "right" },
          { header: "Diastolic", w: 28, align: "right" },
          { header: "Pulse", w: 26, align: "right" },
          { header: "Assessment", w: 50 },
        ],
        notable.slice(-30).map((r) => [
          fmtDay(r.day),
          r.time,
          String(r.systolic),
          String(r.diastolic),
          r.pulse ? String(r.pulse) : "-",
          r.systolic >= 180 || r.diastolic >= 120 ? "Very high" : r.systolic >= 140 || r.diastolic >= 90 ? "High" : "Low",
        ]),
        {
          highlight: (row) => (row[5] === "Very high" ? [250, 220, 217] : row[5] === "High" ? [253, 236, 214] : [222, 234, 252]),
        },
      );
      if (notable.length > 30) pg.text(`Showing the latest 30 of ${notable.length}. The full log is in the appendix.`, { size: 7, italic: true, color: COLORS.muted });
    } else {
      pg.text("None. The complete log is in the appendix.", { size: 8.4, color: COLORS.muted });
      pg.gap(2);
    }
  }

  pg.sub("Symptom log");
  if (a.symptoms.length) {
    pg.table(
      [
        { header: "Date", w: 24 },
        { header: "Time", w: 14, align: "center" },
        { header: "Symptom", w: 52 },
        { header: "Sev.", w: 12, align: "center" },
        { header: "Duration", w: 18, align: "right" },
        { header: "Heart rate then", w: 28, align: "right" },
        { header: "Note", w: 34 },
      ],
      a.symptoms.map((s) => [
        fmtDay(s.day, false),
        s.time || "-",
        s.symptom,
        s.severity ? `${s.severity}/5` : "-",
        s.durationMin ? `${s.durationMin} min` : "-",
        s.hrAtTime !== null ? `${s.hrAtTime} bpm (${s.hrGapMin}m)` : "no sample",
        s.note ?? "",
      ]),
      { highlight: (row) => (/^[45]\/5$/.test(row[3] ?? "") ? [250, 220, 217] : null) },
    );
    pg.text("'Heart rate then' is the nearest wearable sample within 20 minutes of the logged symptom (gap shown in minutes).", {
      size: 7,
      italic: true,
      color: COLORS.muted,
    });
  } else {
    pg.text("No symptoms were logged in this period.", { size: 8.6, color: COLORS.muted });
    pg.gap(2);
  }

  if (a.weight) {
    pg.gap(2);
    const w = a.weight;
    pg.chart(46, (rect) =>
      drawDayChart(doc, rect, {
        title: "Body weight",
        subtitle: `kg - ${w.delta > 0 ? "+" : ""}${w.delta} kg over the period`,
        days: dayLabels,
        series: [
          {
            label: "Weight",
            color: COLORS.weight,
            kind: "line",
            points: w.points.map((p) => ({ x: Math.max(0, days.findIndex((d) => d.day === p.day)), y: p.kg })),
          },
        ],
      }),
    );
  }

  // ---------------------------------------------------------------- daily table
  pg.gap(3);
  pg.section("Day-by-day data", COLORS.ink, `${a.periodDays} days`, 40);
  pg.table(
    [
      { header: "Date", w: 22 },
      { header: "Rest HR", w: 16, align: "right" },
      { header: "HR min/avg/max", w: 30, align: "right" },
      { header: "HRV", w: 14, align: "right" },
      { header: "SpO2 avg/min", w: 24, align: "right" },
      { header: "Sleep", w: 18, align: "right" },
      { header: "Steps", w: 18, align: "right" },
      { header: "BP avg", w: 24, align: "right" },
      { header: "Sx", w: 16, align: "right" },
    ],
    a.days.map((d) => [
      fmtDay(d.day, false),
      num(d.rhr),
      d.hrAvg !== null ? `${d.hrMin}/${num(d.hrAvg)}/${d.hrMax}` : "-",
      num(d.hrv),
      d.spo2Avg !== null ? `${num(d.spo2Avg, 1)}/${d.spo2Min}` : "-",
      d.sleepMin !== null ? fmtMinutes(d.sleepMin) : "-",
      d.steps !== null ? Math.round(d.steps).toLocaleString("en-US") : "-",
      d.bpSys !== null ? `${d.bpSys}/${d.bpDia}` : "-",
      d.symptoms ? String(d.symptoms) : "-",
    ]),
    { rowH: 4.9, size: 7.2 },
  );
  pg.text("'-' means no reading was recorded; values are never estimated or filled in.", { size: 7, italic: true, color: COLORS.muted });

  // ---------------------------------------------------------------- bp appendix
  if (a.bp && a.bp.readings.length) {
    pg.ensure(40);
    pg.gap(3);
    pg.section("Appendix - complete blood pressure log", COLORS.bpSys, `${a.bp.readings.length} readings, mmHg (pulse in brackets)`, 40);
    const colWidth = CW / 3;
    const rowsPerCol = Math.ceil(a.bp.readings.length / 3);
    const lines = a.bp.readings.map(
      (r) => `${fmtDay(r.day, false)} ${r.time}   ${r.systolic}/${r.diastolic}${r.pulse ? `  (${r.pulse})` : ""}`,
    );
    let idx = 0;
    while (idx < lines.length) {
      const room = Math.max(8, Math.floor((BOTTOM - pg.y) / 4));
      const perCol = Math.min(rowsPerCol, room);
      const chunk = lines.slice(idx, idx + perCol * 3);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(7.4);
      doc.setTextColor(...COLORS.ink);
      chunk.forEach((line, i) => {
        const col = Math.floor(i / perCol);
        doc.text(safe(line), M + col * colWidth + 1, pg.y + 3 + (i % perCol) * 4);
      });
      pg.y += perCol * 4 + 3;
      idx += chunk.length;
      if (idx < lines.length) pg.add();
    }
  }

  // ---------------------------------------------------------------- quality + notes
  pg.ensure(70);
  pg.gap(3);
  pg.section("Data quality and methods", COLORS.hrv);
  pg.table(
    [
      { header: "Data stream", w: 66 },
      { header: "Records", w: 22, align: "right" },
      { header: "Days with data", w: 30, align: "right" },
      { header: "Most recent", w: 44, align: "right" },
      { header: "Note", w: 20 },
    ],
    a.coverage.map((c) => [
      c.label,
      c.records.toLocaleString("en-US"),
      `${c.daysWithData} of ${c.periodDays}`,
      c.lastAt ? fmtDateTime(Date.parse(c.lastAt), tz) : "none",
      c.truncated ? "capped" : "",
    ]),
  );
  const methods = [
    "Source: consumer wearable (Fitbit / Google Health) readings synced every few minutes, plus blood pressure, symptoms and weight entered by the family. Wearable sensors are not medical-grade devices.",
    `Days are the patient's local calendar days (${tz}). Overnight sleep is counted on the morning it ended. If several readings fall on one day, the average is used (longest session for sleep, highest total for steps).`,
    `Reference lines use the targets set in the clinical profile where present, otherwise general adult values (resting HR up to ${a.targets.resting_hr_max} bpm, SpO2 at least ${a.targets.spo2_min}%, BP below ${a.targets.bp_systolic_max}/${a.targets.bp_diastolic_max} mmHg, sleep ${a.targets.sleep_hours_min} h, ${a.targets.daily_steps.toLocaleString("en-US")} steps).`,
    "Items for clinician review are rule-based prompts. They are not a diagnosis and do not replace medical advice. Seek urgent care for chest pain, fainting, severe breathlessness or any emergency regardless of what this report shows.",
    "'capped' means the app limited how many records it read for that stream to protect free-tier quotas; summaries use the most recent records in the period.",
    `Report ID ${reportId} is derived from the data included in this document. Regenerating the report from the same data in ${site} produces the same ID.`,
  ];
  for (const m of methods) {
    pg.text(`-  ${m}`, { size: 7.8, color: COLORS.ink, lh: 3.7, x: M + 1, width: CW - 2 });
    pg.gap(0.8);
  }

  if (a.notes.length) {
    pg.gap(2);
    pg.sub("Caregiver notes");
    for (const n of a.notes) pg.text(`${fmtDay(n.day)}: ${n.text}`, { size: 8, lh: 3.8 });
  }

  pg.ensure(60);
  pg.gap(3);
  pg.section("For the doctor", COLORS.accent);
  doc.setDrawColor(...COLORS.line);
  doc.setLineWidth(0.2);
  for (let i = 0; i < 6; i++) {
    doc.line(M, pg.y + 6 + i * 7, M + CW, pg.y + 6 + i * 7);
  }
  doc.setFont("helvetica", "italic");
  doc.setFontSize(7);
  doc.setTextColor(...COLORS.muted);
  doc.text("Clinical notes / changes to treatment", M, pg.y + 3);
  pg.y += 50;
  doc.setDrawColor(...COLORS.ink);
  doc.line(M, pg.y, M + 70, pg.y);
  doc.line(M + 100, pg.y, M + CW, pg.y);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7);
  doc.text("Doctor's signature", M, pg.y + 3.5);
  doc.text("Date", M + 100, pg.y + 3.5);

  // ---------------------------------------------------------------- headers, footers, watermark
  const total = doc.getNumberOfPages();
  for (let p = 1; p <= total; p++) {
    doc.setPage(p);
    if (p > 1) {
      doc.setFont("helvetica", "bold");
      doc.setFontSize(7.5);
      doc.setTextColor(...COLORS.muted);
      doc.text(`Cardiac Monitoring Report  -  ${safe(data.patientName)}`, M, 11);
      doc.setFont("helvetica", "normal");
      doc.text(periodText, PAGE_W - M, 11, { align: "right" });
      doc.setDrawColor(...COLORS.line);
      doc.setLineWidth(0.3);
      doc.line(M, 13.5, PAGE_W - M, 13.5);
    }
    doc.setDrawColor(...COLORS.line);
    doc.setLineWidth(0.3);
    doc.line(M, PAGE_H - 12, PAGE_W - M, PAGE_H - 12);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(6.8);
    doc.setTextColor(...COLORS.muted);
    doc.text(
      `${site}  |  Report ${reportId}  |  Period ${periodText}  |  Generated ${fmtDateTime(generatedAt.getTime(), tz)}`,
      M,
      PAGE_H - 8,
    );
    doc.text(`Page ${p} of ${total}`, PAGE_W - M, PAGE_H - 8, { align: "right" });
    doc.setFontSize(6.2);
    doc.text("Wellness observations from consumer devices. Not a diagnosis. Confirm clinically.", M, PAGE_H - 4.6);

    drawWatermark(doc, site, periodText, safe(data.patientName), reportId);
  }

  const filename = `cardiac-report_${safe(data.patientName).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "patient"}_${a.period.fromDay}_to_${a.period.toDay}.pdf`;
  const bytes = doc.output("arraybuffer");
  return { bytes, filename, pages: total, reportId };
}

function drawWatermark(doc: JsPdf, site: string, period: string, patient: string, reportId: string): void {
  const GState = (doc as unknown as { GState: new (o: { opacity: number }) => unknown }).GState;
  const setG = (o: number) => (doc as unknown as { setGState: (g: unknown) => void }).setGState(new GState({ opacity: o }));

  // fine security tile across the page
  setG(0.055);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(7.5);
  doc.setTextColor(23, 78, 166);
  const tile = `${site}  *  ${period}  *  ${reportId}`;
  for (let row = -2; row < 16; row++) {
    for (let col = -1; col < 3; col++) {
      doc.text(tile, col * 105 + (row % 2) * 34 - 10, row * 22 + 30, { angle: 30 });
    }
  }

  // large central mark
  setG(0.1);
  doc.setFontSize(40);
  doc.setTextColor(23, 78, 166);
  doc.text(site, PAGE_W / 2, PAGE_H / 2 + 6, { angle: 35, align: "center" });
  doc.setFontSize(12);
  doc.text(`${period}  -  ${patient}`, PAGE_W / 2 + 5, PAGE_H / 2 + 18, { angle: 35, align: "center" });
  setG(1);
}
