export type Metric = "heart_rate" | "resting_heart_rate" | "hrv_rmssd" | "spo2" | "sleep" | "steps";

export const REPORT_METRICS: Metric[] = [
  "heart_rate",
  "resting_heart_rate",
  "hrv_rmssd",
  "spo2",
  "sleep",
  "steps",
];

export interface Measurement {
  metric: string;
  value: number;
  unit?: string | null;
  timestamp: string;
  device?: string | null;
}

export interface Medication {
  name: string;
  dose: string;
  schedule: string;
  purpose?: string;
}

export interface ClinicalTargets {
  resting_hr_max?: number;
  spo2_min?: number;
  bp_systolic_max?: number;
  bp_diastolic_max?: number;
  daily_steps?: number;
  sleep_hours_min?: number;
}

export interface ClinicalProfile {
  date_of_birth?: string;
  sex?: "female" | "male" | "other" | "";
  height_cm?: number;
  conditions: string[];
  history_notes?: string;
  allergies: string[];
  implanted_devices: string[];
  cardiologist_name?: string;
  hospital?: string;
  emergency_contact?: string;
  medications: Medication[];
  targets: ClinicalTargets;
  updated_at?: string;
}

export const EMPTY_PROFILE: ClinicalProfile = {
  conditions: [],
  allergies: [],
  implanted_devices: [],
  medications: [],
  targets: {},
};

export type ClinicalEventType = "bp" | "symptom" | "weight" | "note";

export const SYMPTOMS = [
  "Chest pain or pressure",
  "Palpitations",
  "Shortness of breath",
  "Dizziness or lightheadedness",
  "Fainting or near-fainting",
  "Swelling in legs or ankles",
  "Unusual fatigue",
  "Other",
] as const;

export interface ClinicalEvent {
  id?: string;
  type: ClinicalEventType;
  at: string;
  systolic?: number;
  diastolic?: number;
  pulse?: number;
  symptom?: string;
  severity?: number;
  duration_min?: number;
  weight_kg?: number;
  text?: string;
  created_by?: string;
}

export interface MetricCoverage {
  metric: Metric;
  label: string;
  records: number;
  daysWithData: number;
  periodDays: number;
  lastAt: string | null;
  truncated: boolean;
}

export interface LoadedReportData {
  patientId: string;
  patientName: string;
  timezone: string;
  profile: ClinicalProfile;
  measurements: Measurement[];
  events: ClinicalEvent[];
  truncated: Partial<Record<Metric, boolean>>;
  readCount: number;
}

export interface ReportPeriod {
  fromDay: string;
  toDay: string;
}
