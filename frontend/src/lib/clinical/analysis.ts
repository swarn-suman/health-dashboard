import type {
  ClinicalEvent,
  ClinicalProfile,
  ClinicalTargets,
  LoadedReportData,
  Metric,
  MetricCoverage,
  ReportPeriod,
} from "./types";
import { ageYears, daysBetween, dayStartMs, addDays, localHm, parseTs } from "./time";

export const METRIC_LABEL: Record<Metric, string> = {
  heart_rate: "Heart rate (intraday samples)",
  resting_heart_rate: "Resting heart rate",
  hrv_rmssd: "Heart rate variability (RMSSD)",
  spo2: "Blood oxygen (SpO2)",
  sleep: "Sleep duration",
  steps: "Daily steps",
};

/** General adult reference values, used only when the family/doctor has not set a target. */
export const DEFAULT_TARGETS: Required<ClinicalTargets> = {
  resting_hr_max: 100,
  spo2_min: 94,
  bp_systolic_max: 130,
  bp_diastolic_max: 80,
  daily_steps: 5000,
  sleep_hours_min: 7,
};

export type FlagLevel = "attention" | "watch" | "info";

export interface Flag {
  level: FlagLevel;
  title: string;
  detail: string;
}

export interface DayRow {
  day: string;
  rhr: number | null;
  hrMin: number | null;
  hrAvg: number | null;
  hrMax: number | null;
  hrSamples: number;
  hrv: number | null;
  spo2Avg: number | null;
  spo2Min: number | null;
  sleepMin: number | null;
  steps: number | null;
  bpSys: number | null;
  bpDia: number | null;
  symptoms: number;
}

export interface NumStats {
  n: number;
  min: number;
  max: number;
  avg: number;
  latest: number;
  latestDay: string;
}

export interface Trend {
  slopePerDay: number;
  delta: number;
  direction: "rising" | "falling" | "stable";
  basis: string;
}

export interface BpReading {
  at: number;
  day: string;
  hour: number;
  time: string;
  systolic: number;
  diastolic: number;
  pulse?: number;
}

export interface SymptomRow {
  at: number;
  day: string;
  time: string;
  symptom: string;
  severity: number | null;
  durationMin: number | null;
  hrAtTime: number | null;
  hrGapMin: number | null;
  note?: string;
}

export interface HeartZones {
  basis: string;
  maxHr: number | null;
  rows: { label: string; range: string; share: number; minutes: number | null }[];
  totalSamples: number;
}

export interface ReportAnalysis {
  period: ReportPeriod;
  periodDays: number;
  timezone: string;
  targets: Required<ClinicalTargets>;
  targetsCustom: Partial<Record<keyof ClinicalTargets, boolean>>;
  ageOnEnd: number | null;
  days: DayRow[];
  rhr: NumStats | null;
  rhrTrend: Trend | null;
  hrSamples: {
    n: number;
    min: number;
    max: number;
    avg: number;
    above100: number;
    below50: number;
    nightAvg: number | null;
    dayAvg: number | null;
    nightDipPct: number | null;
    hourly: { hour: number; avg: number | null; n: number }[];
  } | null;
  zones: HeartZones | null;
  hrv: NumStats | null;
  hrvTrend: Trend | null;
  spo2: (NumStats & { below95: number; below92: number; below90: number; lowDays: { day: string; min: number }[] }) | null;
  sleep: (NumStats & { belowTargetNights: number; below6Nights: number; stdevMin: number }) | null;
  steps: (NumStats & { daysAtTarget: number; lowDays: number }) | null;
  bp: {
    readings: BpReading[];
    avgSys: number;
    avgDia: number;
    maxSys: number;
    maxDia: number;
    minSys: number;
    minDia: number;
    avgPulse: number | null;
    aboveTarget: number;
    high140: number;
    crisis: number;
    low: number;
    morningAvg: { sys: number; dia: number; n: number } | null;
    eveningAvg: { sys: number; dia: number; n: number } | null;
  } | null;
  weight: { points: { day: string; kg: number }[]; first: number; last: number; delta: number } | null;
  symptoms: SymptomRow[];
  symptomCounts: { symptom: string; count: number; maxSeverity: number }[];
  notes: { day: string; text: string }[];
  flags: Flag[];
  coverage: MetricCoverage[];
  totalRecords: number;
  lastDataAt: number | null;
}

function mean(xs: number[]): number {
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

function stdev(xs: number[]): number {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(mean(xs.map((x) => (x - m) ** 2)));
}

function round(x: number, d = 1): number {
  const f = 10 ** d;
  return Math.round(x * f) / f;
}

function numStats(points: { day: string; v: number }[]): NumStats | null {
  if (!points.length) return null;
  const vs = points.map((p) => p.v);
  const last = points[points.length - 1]!;
  return {
    n: points.length,
    min: Math.min(...vs),
    max: Math.max(...vs),
    avg: round(mean(vs)),
    latest: last.v,
    latestDay: last.day,
  };
}

function trend(points: { day: string; v: number }[], unitThreshold: number, periodStart: string): Trend | null {
  if (points.length < 5) return null;
  const xs = points.map((p) => (Date.parse(`${p.day}T00:00:00Z`) - Date.parse(`${periodStart}T00:00:00Z`)) / 86400000);
  const ys = points.map((p) => p.v);
  const mx = mean(xs);
  const my = mean(ys);
  let num = 0;
  let den = 0;
  for (let i = 0; i < xs.length; i++) {
    num += (xs[i]! - mx) * (ys[i]! - my);
    den += (xs[i]! - mx) ** 2;
  }
  if (den === 0) return null;
  const slope = num / den;
  const span = xs[xs.length - 1]! - xs[0]!;
  const delta = slope * span;
  const direction = Math.abs(delta) < unitThreshold ? "stable" : delta > 0 ? "rising" : "falling";
  return {
    slopePerDay: round(slope, 2),
    delta: round(delta),
    direction,
    basis: `linear fit across ${points.length} daily values`,
  };
}

function bucket<T>(items: T[], key: (t: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const it of items) {
    const k = key(it);
    const arr = m.get(k);
    if (arr) arr.push(it);
    else m.set(k, [it]);
  }
  return m;
}

function resolveTargets(profile: ClinicalProfile): {
  targets: Required<ClinicalTargets>;
  custom: Partial<Record<keyof ClinicalTargets, boolean>>;
} {
  const targets = { ...DEFAULT_TARGETS };
  const custom: Partial<Record<keyof ClinicalTargets, boolean>> = {};
  for (const key of Object.keys(DEFAULT_TARGETS) as (keyof ClinicalTargets)[]) {
    const v = profile.targets?.[key];
    if (typeof v === "number" && Number.isFinite(v) && v > 0) {
      targets[key] = v;
      custom[key] = true;
    }
  }
  return { targets, custom };
}

export function analyze(data: LoadedReportData, period: ReportPeriod): ReportAnalysis {
  const tz = data.timezone;
  const days = daysBetween(period.fromDay, period.toDay);
  const dayIndex = new Set(days);
  const { targets, custom } = resolveTargets(data.profile);
  const startMs = dayStartMs(period.fromDay, tz);
  const endMs = dayStartMs(addDays(period.toDay, 1), tz);

  const byMetric = new Map<Metric, { ms: number; day: string; hour: number | null; v: number }[]>();
  let lastDataAt: number | null = null;
  const lastByMetric = new Map<Metric, number>();
  const countByMetric = new Map<Metric, number>();

  for (const m of data.measurements) {
    const parsed = parseTs(m.timestamp, tz);
    const v = Number(m.value);
    if (!parsed || !Number.isFinite(v)) continue;
    if (parsed.ms < startMs || parsed.ms >= endMs) continue;
    const metric = m.metric as Metric;
    let day = parsed.day;
    if (metric === "sleep" && parsed.hour !== null && parsed.hour >= 15) {
      // Sessions starting in the afternoon/evening belong to the night ending the next morning.
      day = addDays(day, 1);
    }
    if (!dayIndex.has(day)) continue;
    const arr = byMetric.get(metric) ?? [];
    arr.push({ ms: parsed.ms, day, hour: parsed.hour, v });
    byMetric.set(metric, arr);
    countByMetric.set(metric, (countByMetric.get(metric) ?? 0) + 1);
    if (parsed.ms > (lastByMetric.get(metric) ?? 0)) lastByMetric.set(metric, parsed.ms);
    if (lastDataAt === null || parsed.ms > lastDataAt) lastDataAt = parsed.ms;
  }

  const dayMap = new Map<string, DayRow>(
    days.map((day) => [
      day,
      {
        day,
        rhr: null,
        hrMin: null,
        hrAvg: null,
        hrMax: null,
        hrSamples: 0,
        hrv: null,
        spo2Avg: null,
        spo2Min: null,
        sleepMin: null,
        steps: null,
        bpSys: null,
        bpDia: null,
        symptoms: 0,
      },
    ]),
  );

  // --- Resting heart rate (one value per day; average if several) ---
  const rhrPoints: { day: string; v: number }[] = [];
  for (const [day, rows] of bucket(byMetric.get("resting_heart_rate") ?? [], (r) => r.day)) {
    const v = round(mean(rows.map((r) => r.v)));
    dayMap.get(day)!.rhr = v;
  }
  for (const d of days) if (dayMap.get(d)!.rhr !== null) rhrPoints.push({ day: d, v: dayMap.get(d)!.rhr! });
  const rhr = numStats(rhrPoints);
  const rhrTrend = trend(rhrPoints, 3, period.fromDay);

  // --- Intraday heart rate samples ---
  const hrRows = byMetric.get("heart_rate") ?? [];
  let hrSamples: ReportAnalysis["hrSamples"] = null;
  let zones: HeartZones | null = null;
  if (hrRows.length) {
    for (const [day, rows] of bucket(hrRows, (r) => r.day)) {
      const vs = rows.map((r) => r.v);
      const row = dayMap.get(day)!;
      row.hrMin = Math.min(...vs);
      row.hrMax = Math.max(...vs);
      row.hrAvg = round(mean(vs));
      row.hrSamples = vs.length;
    }
    const withHour = hrRows.filter((r) => r.hour !== null);
    const hourly = Array.from({ length: 24 }, (_, hour) => {
      const vs = withHour.filter((r) => r.hour === hour).map((r) => r.v);
      return { hour, avg: vs.length ? round(mean(vs)) : null, n: vs.length };
    });
    const night = withHour.filter((r) => r.hour! >= 0 && r.hour! < 6).map((r) => r.v);
    const dayVs = withHour.filter((r) => r.hour! >= 9 && r.hour! < 21).map((r) => r.v);
    const nightAvg = night.length >= 10 ? round(mean(night)) : null;
    const dayAvg = dayVs.length >= 10 ? round(mean(dayVs)) : null;
    const nightDipPct = nightAvg !== null && dayAvg !== null && dayAvg > 0 ? round(((dayAvg - nightAvg) / dayAvg) * 100) : null;
    const all = hrRows.map((r) => r.v);
    hrSamples = {
      n: all.length,
      min: Math.min(...all),
      max: Math.max(...all),
      avg: round(mean(all)),
      above100: all.filter((v) => v > 100).length,
      below50: all.filter((v) => v < 50).length,
      nightAvg,
      dayAvg,
      nightDipPct,
      hourly,
    };

    const age = ageYears(data.profile.date_of_birth, period.toDay);
    const maxHr = age !== null ? 220 - age : null;
    const bands: { label: string; lo: number; hi: number }[] = maxHr
      ? [
          { label: "Rest / very light", lo: 0, hi: 0.5 },
          { label: "Light", lo: 0.5, hi: 0.6 },
          { label: "Moderate", lo: 0.6, hi: 0.7 },
          { label: "Vigorous", lo: 0.7, hi: 0.85 },
          { label: "Near maximum", lo: 0.85, hi: 9 },
        ]
      : [
          { label: "Below 60 bpm", lo: 0, hi: 60 },
          { label: "60-79 bpm", lo: 60, hi: 80 },
          { label: "80-99 bpm", lo: 80, hi: 100 },
          { label: "100-119 bpm", lo: 100, hi: 120 },
          { label: "120 bpm and above", lo: 120, hi: 999 },
        ];
    const rowsZ = bands.map((b) => {
      const lo = maxHr ? b.lo * maxHr : b.lo;
      const hi = maxHr ? b.hi * maxHr : b.hi;
      const count = all.filter((v) => v >= lo && v < hi).length;
      return {
        label: b.label,
        range: maxHr
          ? b.hi > 1
            ? `${Math.round(lo)}+ bpm`
            : `${Math.round(lo)}-${Math.round(hi) - 1} bpm`
          : "",
        share: count / all.length,
        minutes: null as number | null,
      };
    });
    zones = {
      basis: maxHr
        ? `Share of recorded samples by % of estimated maximum heart rate (220 - age = ${maxHr} bpm)`
        : "Share of recorded samples by absolute heart rate (add date of birth in the clinical profile for age-based zones)",
      maxHr,
      rows: rowsZ,
      totalSamples: all.length,
    };
  }

  // --- HRV ---
  const hrvPoints: { day: string; v: number }[] = [];
  for (const [day, rows] of bucket(byMetric.get("hrv_rmssd") ?? [], (r) => r.day)) {
    const v = round(mean(rows.map((r) => r.v)));
    dayMap.get(day)!.hrv = v;
  }
  for (const d of days) if (dayMap.get(d)!.hrv !== null) hrvPoints.push({ day: d, v: dayMap.get(d)!.hrv! });
  const hrv = numStats(hrvPoints);
  const hrvTrend = trend(hrvPoints, 4, period.fromDay);

  // --- SpO2 ---
  const spo2Rows = byMetric.get("spo2") ?? [];
  let spo2: ReportAnalysis["spo2"] = null;
  if (spo2Rows.length) {
    const dailyPts: { day: string; v: number }[] = [];
    const lowDays: { day: string; min: number }[] = [];
    for (const [day, rows] of bucket(spo2Rows, (r) => r.day)) {
      const vs = rows.map((r) => r.v);
      const row = dayMap.get(day)!;
      row.spo2Avg = round(mean(vs));
      row.spo2Min = Math.min(...vs);
      if (row.spo2Min < 92) lowDays.push({ day, min: row.spo2Min });
    }
    for (const d of days) if (dayMap.get(d)!.spo2Avg !== null) dailyPts.push({ day: d, v: dayMap.get(d)!.spo2Avg! });
    const base = numStats(dailyPts)!;
    const all = spo2Rows.map((r) => r.v);
    spo2 = {
      ...base,
      min: Math.min(...all),
      max: Math.max(...all),
      below95: all.filter((v) => v < 95).length,
      below92: all.filter((v) => v < 92).length,
      below90: all.filter((v) => v < 90).length,
      lowDays: lowDays.sort((a, b) => a.day.localeCompare(b.day)),
    };
  }

  // --- Sleep (longest session per attributed night) ---
  const sleepPts: { day: string; v: number }[] = [];
  for (const [day, rows] of bucket(byMetric.get("sleep") ?? [], (r) => r.day)) {
    const v = Math.max(...rows.map((r) => r.v));
    dayMap.get(day)!.sleepMin = v;
  }
  for (const d of days) if (dayMap.get(d)!.sleepMin !== null) sleepPts.push({ day: d, v: dayMap.get(d)!.sleepMin! });
  let sleep: ReportAnalysis["sleep"] = null;
  if (sleepPts.length) {
    sleep = {
      ...numStats(sleepPts)!,
      belowTargetNights: sleepPts.filter((p) => p.v < targets.sleep_hours_min * 60).length,
      below6Nights: sleepPts.filter((p) => p.v < 360).length,
      stdevMin: round(stdev(sleepPts.map((p) => p.v)), 0),
    };
  }

  // --- Steps ---
  const stepPts: { day: string; v: number }[] = [];
  for (const [day, rows] of bucket(byMetric.get("steps") ?? [], (r) => r.day)) {
    dayMap.get(day)!.steps = Math.max(...rows.map((r) => r.v));
  }
  for (const d of days) if (dayMap.get(d)!.steps !== null) stepPts.push({ day: d, v: dayMap.get(d)!.steps! });
  let steps: ReportAnalysis["steps"] = null;
  if (stepPts.length) {
    steps = {
      ...numStats(stepPts)!,
      daysAtTarget: stepPts.filter((p) => p.v >= targets.daily_steps).length,
      lowDays: stepPts.filter((p) => p.v < 2000).length,
    };
  }

  // --- Manual clinical log ---
  const events = data.events
    .map((e) => ({ e, p: parseTs(e.at, tz) }))
    .filter((x): x is { e: ClinicalEvent; p: NonNullable<ReturnType<typeof parseTs>> } => !!x.p)
    .filter((x) => x.p.ms >= startMs && x.p.ms < endMs)
    .sort((a, b) => a.p.ms - b.p.ms);

  const bpReadings: BpReading[] = events
    .filter((x) => x.e.type === "bp" && Number(x.e.systolic) > 0 && Number(x.e.diastolic) > 0)
    .map((x) => ({
      at: x.p.ms,
      day: x.p.day,
      hour: x.p.hour ?? 12,
      time: x.p.hour === null ? "-" : localHm(x.p.ms, tz),
      systolic: Number(x.e.systolic),
      diastolic: Number(x.e.diastolic),
      pulse: x.e.pulse ? Number(x.e.pulse) : undefined,
    }));
  let bp: ReportAnalysis["bp"] = null;
  if (bpReadings.length) {
    const sys = bpReadings.map((r) => r.systolic);
    const dia = bpReadings.map((r) => r.diastolic);
    const pulses = bpReadings.filter((r) => r.pulse).map((r) => r.pulse!);
    const sliceAvg = (rows: BpReading[]) =>
      rows.length
        ? { sys: round(mean(rows.map((r) => r.systolic)), 0), dia: round(mean(rows.map((r) => r.diastolic)), 0), n: rows.length }
        : null;
    bp = {
      readings: bpReadings,
      avgSys: round(mean(sys), 0),
      avgDia: round(mean(dia), 0),
      maxSys: Math.max(...sys),
      maxDia: Math.max(...dia),
      minSys: Math.min(...sys),
      minDia: Math.min(...dia),
      avgPulse: pulses.length ? round(mean(pulses), 0) : null,
      aboveTarget: bpReadings.filter((r) => r.systolic > targets.bp_systolic_max || r.diastolic > targets.bp_diastolic_max).length,
      high140: bpReadings.filter((r) => r.systolic >= 140 || r.diastolic >= 90).length,
      crisis: bpReadings.filter((r) => r.systolic >= 180 || r.diastolic >= 120).length,
      low: bpReadings.filter((r) => r.systolic < 90 || r.diastolic < 60).length,
      morningAvg: sliceAvg(bpReadings.filter((r) => r.hour < 12)),
      eveningAvg: sliceAvg(bpReadings.filter((r) => r.hour >= 17)),
    };
    for (const [day, rows] of bucket(bpReadings, (r) => r.day)) {
      const row = dayMap.get(day);
      if (row) {
        row.bpSys = round(mean(rows.map((r) => r.systolic)), 0);
        row.bpDia = round(mean(rows.map((r) => r.diastolic)), 0);
      }
    }
  }

  const weightPts = events
    .filter((x) => x.e.type === "weight" && Number(x.e.weight_kg) > 0)
    .map((x) => ({ day: x.p.day, kg: Number(x.e.weight_kg) }));
  const weight = weightPts.length
    ? {
        points: weightPts,
        first: weightPts[0]!.kg,
        last: weightPts[weightPts.length - 1]!.kg,
        delta: round(weightPts[weightPts.length - 1]!.kg - weightPts[0]!.kg),
      }
    : null;

  const sortedHr = [...hrRows].sort((a, b) => a.ms - b.ms);
  const symptoms: SymptomRow[] = events
    .filter((x) => x.e.type === "symptom")
    .map((x) => {
      let best: { v: number; gap: number } | null = null;
      for (const s of sortedHr) {
        const gap = Math.abs(s.ms - x.p.ms);
        if (gap <= 20 * 60000 && (!best || gap < best.gap)) best = { v: s.v, gap };
        if (s.ms - x.p.ms > 20 * 60000) break;
      }
      const row = dayMap.get(x.p.day);
      if (row) row.symptoms += 1;
      return {
        at: x.p.ms,
        day: x.p.day,
        time: x.p.hour === null ? "" : localHm(x.p.ms, tz),
        symptom: x.e.symptom || "Symptom",
        severity: x.e.severity ? Number(x.e.severity) : null,
        durationMin: x.e.duration_min ? Number(x.e.duration_min) : null,
        hrAtTime: best ? best.v : null,
        hrGapMin: best ? Math.round(best.gap / 60000) : null,
        note: x.e.text || undefined,
      };
    });
  const symMap = new Map<string, { count: number; maxSeverity: number }>();
  for (const s of symptoms) {
    const cur = symMap.get(s.symptom) ?? { count: 0, maxSeverity: 0 };
    cur.count += 1;
    cur.maxSeverity = Math.max(cur.maxSeverity, s.severity ?? 0);
    symMap.set(s.symptom, cur);
  }
  const symptomCounts = [...symMap.entries()]
    .map(([symptom, v]) => ({ symptom, ...v }))
    .sort((a, b) => b.count - a.count);
  const notes = events
    .filter((x) => x.e.type === "note" && x.e.text)
    .map((x) => ({ day: x.p.day, text: String(x.e.text) }));

  // --- Coverage ---
  const coverage: MetricCoverage[] = (Object.keys(METRIC_LABEL) as Metric[]).map((metric) => {
    const rows = byMetric.get(metric) ?? [];
    const dset = new Set(rows.map((r) => r.day));
    const last = lastByMetric.get(metric);
    return {
      metric,
      label: METRIC_LABEL[metric],
      records: countByMetric.get(metric) ?? 0,
      daysWithData: dset.size,
      periodDays: days.length,
      lastAt: last ? new Date(last).toISOString() : null,
      truncated: Boolean(data.truncated[metric]),
    };
  });

  // --- Flags for clinician review (descriptive, never diagnostic) ---
  const flags: Flag[] = [];
  if (bp?.crisis) {
    flags.push({
      level: "attention",
      title: `${bp.crisis} blood pressure reading(s) at or above 180/120 mmHg`,
      detail: "Readings in this range need prompt medical attention when confirmed or accompanied by symptoms.",
    });
  }
  if (spo2 && spo2.below90 > 0) {
    flags.push({
      level: "attention",
      title: `SpO2 recorded below 90% (${spo2.below90} sample(s), lowest ${spo2.min}%)`,
      detail: `Days with readings under 92%: ${spo2.lowDays.map((d) => d.day).join(", ") || "none"}. Wrist sensors can under-read; confirm with a fingertip oximeter.`,
    });
  } else if (spo2 && spo2.below92 > 0) {
    flags.push({
      level: "watch",
      title: `SpO2 recorded below 92% (${spo2.below92} sample(s), lowest ${spo2.min}%)`,
      detail: `Days affected: ${spo2.lowDays.map((d) => d.day).join(", ")}.`,
    });
  }
  if (bp && bp.high140 > 0) {
    flags.push({
      level: "watch",
      title: `${bp.high140} of ${bp.readings.length} BP readings at or above 140/90 mmHg`,
      detail: `Average ${bp.avgSys}/${bp.avgDia} mmHg; highest ${bp.maxSys}/${bp.maxDia}. Target set at ${targets.bp_systolic_max}/${targets.bp_diastolic_max}.`,
    });
  } else if (bp && bp.aboveTarget > 0) {
    flags.push({
      level: "info",
      title: `${bp.aboveTarget} of ${bp.readings.length} BP readings above the ${targets.bp_systolic_max}/${targets.bp_diastolic_max} target`,
      detail: `Average ${bp.avgSys}/${bp.avgDia} mmHg.`,
    });
  }
  if (bp && bp.low > 0) {
    flags.push({
      level: "watch",
      title: `${bp.low} BP reading(s) below 90/60 mmHg`,
      detail: "Low readings matter if dizziness or fainting is reported alongside them.",
    });
  }
  if (rhr && rhr.avg > targets.resting_hr_max) {
    flags.push({
      level: "watch",
      title: `Average resting heart rate ${rhr.avg} bpm is above the ${targets.resting_hr_max} bpm target`,
      detail: `Range ${rhr.min}-${rhr.max} bpm across ${rhr.n} day(s).`,
    });
  }
  if (rhrTrend && rhrTrend.direction === "rising") {
    flags.push({
      level: "watch",
      title: `Resting heart rate trending up (about +${rhrTrend.delta} bpm over the period)`,
      detail: `Based on a ${rhrTrend.basis}. A sustained rise can reflect illness, medication change, stress or poor sleep.`,
    });
  }
  if (hrSamples && hrSamples.above100 > 0) {
    const pct = round((hrSamples.above100 / hrSamples.n) * 100);
    flags.push({
      level: pct >= 15 ? "watch" : "info",
      title: `${hrSamples.above100} heart rate sample(s) above 100 bpm (${pct}% of samples, peak ${hrSamples.max} bpm)`,
      detail: "Includes exercise and activity; compare with the symptom log and daily activity.",
    });
  }
  if (hrSamples && hrSamples.below50 > 0) {
    flags.push({
      level: "watch",
      title: `${hrSamples.below50} heart rate sample(s) below 50 bpm (lowest ${hrSamples.min} bpm)`,
      detail: "Normal for some people, especially during sleep or on rate-lowering medication; relevant if dizziness or fainting is reported.",
    });
  }
  if (hrSamples?.nightDipPct !== null && hrSamples?.nightDipPct !== undefined && hrSamples.nightDipPct < 10) {
    flags.push({
      level: "info",
      title: `Blunted night-time heart rate dip (${hrSamples.nightDipPct}%)`,
      detail: `Night average ${hrSamples.nightAvg} bpm vs daytime ${hrSamples.dayAvg} bpm. A dip under 10% is sometimes discussed with the cardiologist.`,
    });
  }
  if (hrvTrend && hrvTrend.direction === "falling") {
    flags.push({
      level: "info",
      title: `HRV trending down (about ${hrvTrend.delta} ms over the period)`,
      detail: `Based on a ${hrvTrend.basis}. HRV from a wrist device is a rough recovery indicator, not a diagnostic value.`,
    });
  }
  if (sleep && sleep.avg < targets.sleep_hours_min * 60) {
    flags.push({
      level: "info",
      title: `Average sleep ${fmtMinutes(sleep.avg)} is below the ${targets.sleep_hours_min} h target`,
      detail: `${sleep.below6Nights} night(s) under 6 h out of ${sleep.n} recorded.`,
    });
  }
  if (steps && steps.avg < targets.daily_steps) {
    flags.push({
      level: "info",
      title: `Average ${Math.round(steps.avg).toLocaleString("en-US")} steps/day is below the ${targets.daily_steps.toLocaleString("en-US")} target`,
      detail: `${steps.daysAtTarget} of ${steps.n} recorded day(s) reached the target.`,
    });
  }
  const severe = symptoms.filter((s) => (s.severity ?? 0) >= 4);
  if (severe.length) {
    flags.push({
      level: "attention",
      title: `${severe.length} symptom entr${severe.length === 1 ? "y" : "ies"} rated 4-5 out of 5`,
      detail: severe.map((s) => `${s.day} ${s.symptom}`).join("; "),
    });
  } else if (symptoms.length) {
    flags.push({
      level: "info",
      title: `${symptoms.length} symptom entr${symptoms.length === 1 ? "y" : "ies"} logged`,
      detail: symptomCounts.map((s) => `${s.symptom} x${s.count}`).join("; "),
    });
  }
  const wl = weight && Math.abs(weight.delta) >= 2 ? weight : null;
  if (wl) {
    flags.push({
      level: wl.delta > 0 ? "watch" : "info",
      title: `Weight changed ${wl.delta > 0 ? "+" : ""}${wl.delta} kg over the period`,
      detail: wl.delta > 0 ? "Rapid weight gain (about 2 kg in a few days) can indicate fluid retention in some heart conditions." : "Review alongside appetite and medication.",
    });
  }
  const sparse = coverage.filter((c) => ["resting_heart_rate", "heart_rate", "spo2", "sleep"].includes(c.metric) && c.daysWithData < c.periodDays * 0.5);
  if (sparse.length) {
    flags.push({
      level: "info",
      title: "Incomplete wearable data",
      detail: `${sparse.map((c) => `${c.label}: ${c.daysWithData}/${c.periodDays} days`).join("; ")}. Averages reflect only the days recorded.`,
    });
  }

  const order: Record<FlagLevel, number> = { attention: 0, watch: 1, info: 2 };
  flags.sort((a, b) => order[a.level] - order[b.level]);

  return {
    period,
    periodDays: days.length,
    timezone: tz,
    targets,
    targetsCustom: custom,
    ageOnEnd: ageYears(data.profile.date_of_birth, period.toDay),
    days: days.map((d) => dayMap.get(d)!),
    rhr,
    rhrTrend,
    hrSamples,
    zones,
    hrv,
    hrvTrend,
    spo2,
    sleep,
    steps,
    bp,
    weight,
    symptoms,
    symptomCounts,
    notes,
    flags,
    coverage,
    totalRecords: [...countByMetric.values()].reduce((a, b) => a + b, 0) + events.length,
    lastDataAt,
  };
}

export function fmtMinutes(min: number): string {
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return `${h}h ${String(m).padStart(2, "0")}m`;
}
