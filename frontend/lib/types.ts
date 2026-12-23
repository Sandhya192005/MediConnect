export type Department = { id: number; name: string; description: string };

export type Hospital = {
  id: number;
  name: string;
  address: string;
  city: string;
  state: string;
  country: string;
  phone: string;
  website: string;
  latitude: number | null;
  longitude: number | null;
  location_verified: boolean;
  departments: Department[];
  source: "manual" | "scraped";
  is_approved: boolean;
  /** The hospital account's logo (profile photos, 2026-12-07); null without one. */
  logo_url?: string | null;
};

export type NearbyHospital = Hospital & {
  distance_km: number | null;
  doctor_count: number;
  is_partner: boolean;
  has_website: boolean;
  scraped_at: string | null;
};

export type NearbyResponse = {
  center: LatLng;
  radius_km: number;
  count: number;
  loading_more: boolean;
  results: NearbyHospital[];
  place?: { name: string; display_name: string; lat: number; lng: number };
};

export type ScrapeJob = {
  id: number;
  hospital: number | null;
  query: string;
  url: string;
  status: "pending" | "running" | "done" | "failed" | "blocked";
  status_label: string;
  message: string;
  pages_visited: number;
  created_at: string;
  finished_at: string | null;
};

export type ScrapedDoctor = {
  id: number;
  name: string;
  specialization: string;
  qualification: string;
  timings: string;
  source_url: string;
  collected_at: string;
};

/** A doctor the hospital added in Doctor Management, without online booking (no account or no working hours). */
export type HospitalListedDoctor = {
  id: number;
  name: string;
  specialization: string;
  department: string;
  qualification: string;
  designation: string;
  bookable: false;
};

export type HospitalDetail = Hospital & {
  source_url: string;
  scraped_at: string | null;
  booking_url: string;
  scraped_info: {
    phones: string[];
    emails: string[];
    opd_timings: string;
    departments: string[];
    notes: string;
    address: string;
  } | null;
  scraped_doctors: ScrapedDoctor[];
  /** Doctors the hospital added itself who can't be booked online (connected hospitals only). */
  hospital_listed_doctors: HospitalListedDoctor[];
  is_fresh: boolean;
  has_bookable_doctors: boolean;
  active_job: ScrapeJob | null;
  /** Where the website came from: "osm" | "wikidata" | "patient" | "nearby" | "" (admin / the hospital). */
  website_source: string;
  /** No website saved and we haven't searched for one recently. */
  can_search_website: boolean;
};

/** Where a hospital is, for directions and a small map (latitude null = no pin yet). */
export type HospitalPlaceData = {
  id: number; address: string; city: string; phone: string;
  latitude: number | null; longitude: number | null; location_verified: boolean;
};

export type AppointmentRequest = {
  id: number;
  hospital: number;
  hospital_name: string;
  hospital_phone: string;
  hospital_place: HospitalPlaceData | null;
  scraped_doctor: number | null;
  /** A doctor the hospital added itself (not bookable online); then the hospital answers (`for_hospital`). */
  staff_doctor: number | null;
  doctor_name: string | null;
  doctor_department: string | null;
  for_hospital: boolean;
  /** Set when the hospital confirms: the doctor (maybe another one than asked for), date and time. */
  assigned_doctor: number | null;
  assigned_doctor_name: string | null;
  assigned_department: string | null;
  reassigned: boolean;
  confirmed_date: string | null;
  confirmed_time: string | null;
  preferred_date: string;
  preferred_time: string;
  reason: string;
  phone: string;
  status: "pending" | "confirmed" | "declined" | "cancelled";
  status_label: string;
  /** The answer's note; for a decline, the reason. */
  admin_note: string;
  patient_email: string;
  patient_name: string;
  patient_id: string | null;
  created_at: string;
};

export type ExternalAppointment = {
  id: number;
  hospital: number | null;
  hospital_name: string;
  display_hospital: string;
  /** null when the hospital was typed in by hand (directions then search its name). */
  hospital_place: HospitalPlaceData | null;
  doctor_name: string;
  start: string;
  booking_reference: string;
  notes: string;
  status: "upcoming" | "cancelled";
  label: string;
  created_at: string;
};

export function timeAgo(iso: string) {
  const s = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} days ago`;
}

export type LatLng = { lat: number; lng: number };

export type Availability = {
  id?: number;
  weekday: number;
  weekday_name?: string;
  start_time: string;
  end_time: string;
};

export type Doctor = {
  id: number;
  name: string;
  email: string;
  hospital: number | null;
  hospital_name: string | null;
  hospital_city: string | null;
  department: number | null;
  department_name: string | null;
  specialization: string;
  qualification: string;
  experience_years: number;
  fee: string;
  bio: string;
  slot_minutes: number;
  is_bookable: boolean;
  availability: Availability[];
  /** The doctor's profile photo (2026-12-07); null = initials. */
  photo_url: string | null;
};

export type Slot = { start: string; end: string; available: boolean };

/** no_show = the patient didn't come, marked by the doctor or hospital (2026-11-20). */
export type AppointmentStatus = "booked" | "confirmed" | "cancelled" | "completed" | "no_show";

export type Appointment = {
  id: number;
  doctor: number;
  doctor_name: string;
  doctor_photo_url: string | null;
  specialization: string;
  hospital_name: string | null;
  /** Where to go: the hospital's address and map pin. */
  hospital: HospitalPlaceData | null;
  patient_name: string;
  patient_email: string;
  start: string;
  end: string;
  status: AppointmentStatus;
  reason: string;
  cancelled_by: string;
  /** Why the hospital declined (cancelled_by "hospital"). */
  cancel_reason: string;
  /** Booked but waiting for the hospital's Confirm: the slot is held, the doctor doesn't see it yet. */
  awaiting_hospital: boolean;
  /** When the patient booked. */
  created_at: string;
  /** The patient's ID (for the doctor, to open their records). */
  patient_id: string | null;
  // Patient Queue (Step 3)
  queue_status: QueueStatus;
  token: number | null;
  checked_in_at: string | null;
  consultation_started_at: string | null;
  /** Waiting patients only: how many are ahead of them. */
  people_ahead: number | null;
  // No-show (2026-11-20): who marked it, and whether this viewer may mark it / undo it (server rules).
  no_show_by: string;
  can_mark_no_show: boolean;
  can_undo_no_show: boolean;
  // Booking flow (2026-11-21): personal request (to the doctor) or hospital request (hospital assigns).
  source: "personal" | "hospital";
  /** Given to the doctor, waiting for their Accept / Reject. */
  awaiting_doctor: boolean;
  /** The newest doctor rejection (the hospital sees who said no and why). */
  last_rejection: { doctor_name: string; reason: string; at: string } | null;
};

/** A doctor the hospital can assign a request to (GET /api/appointments/<id>/assignable-doctors/). */
export type AssignableDoctor = {
  id: number; name: string; specialization: string; department: string;
  chosen_by_patient: boolean; free: boolean; rejected: boolean;
};

/** One doctor's appointments for the hospital's Doctor Management page. */
export type DoctorAppointments = {
  doctor: { id: number; name: string; specialization: string; department: string; email: string; is_bookable: boolean };
  counts: { waiting: number; accepted: number; rejected: number };
  waiting: Appointment[];
  accepted: Appointment[];
  rejected: { id: number; reason: string; at: string; appointment: number; start: string; patient_name: string;
              patient_id: string | null; now_with: string; status: AppointmentStatus }[];
};

export type QueueStatus = "not_arrived" | "waiting" | "in_consultation" | "done" | "cancelled" | "no_show";

export type DoctorQueue = {
  date: string;
  in_consultation: Appointment[];
  waiting: Appointment[];
  not_arrived: Appointment[];
  done: Appointment[];
};

export type RecordType = "lab_report" | "scan" | "xray" | "prescription" | "discharge" | "other";

export const RECORD_TYPES: { value: RecordType; label: string; icon: string }[] = [
  { value: "lab_report", label: "Lab report", icon: "activity" },
  { value: "scan", label: "Scan (CT / MRI / ultrasound)", icon: "brain" },
  { value: "xray", label: "X-ray", icon: "bone" },
  { value: "prescription", label: "Prescription", icon: "file" },
  { value: "discharge", label: "Discharge summary", icon: "hospital" },
  { value: "other", label: "Other", icon: "folder" },
];

export type MedicalRecord = {
  id: number;
  title: string;
  record_type: RecordType;
  record_type_label: string;
  record_date: string | null;
  notes: string;
  original_name: string;
  content_type: string;
  size: number;
  created_at: string;
  /** Uploaded by a hospital (2026-11-21); null = the patient uploaded it. */
  uploaded_by_hospital_name: string | null;
  /** Uploaded by a lab (2026-11-30); null = not a lab's upload. */
  uploaded_by_provider_name: string | null;
  /** A prescription a doctor added (2026-12-01): "Dr. …"; null otherwise. */
  uploaded_by_doctor_name?: string | null;
  /** Hospital's patient page only: whether this hospital may delete it (its own upload). */
  can_delete?: boolean;
};

export type RecordAccess = {
  id: number;
  viewer_name: string;
  /** "doctor", "hospital" (a hospital account), "lab", "pharmacy" or "admin" (the platform admin). Older entries by hospitals say "admin". */
  viewer_role: "doctor" | "hospital" | "lab" | "pharmacy" | "admin";
  hospital_name: string;
  record_title: string;
  action: "view_list" | "download";
  action_label: string;
  created_at: string;
};

/** A patient's details and health details: their own (My Profile) or, read-only, for doctors and admins. */
export type PatientDetails = {
  patient_id: string;
  address: string; // home address (2026-12-15): labs and pharmacies fill it in from the patient ID
  date_of_birth: string | null;
  gender: "" | "female" | "male" | "other";
  age: number | null;
  height_cm: number | null;
  weight_kg: number | null;
  weight_updated_on: string | null;
  bmi: number | null;
  blood_group: "" | "A+" | "A-" | "B+" | "B-" | "AB+" | "AB-" | "O+" | "O-" | "unknown";
  allergies: string;
  no_known_allergies: boolean;
  conditions: ConditionKey[];
  conditions_other: string;
  no_conditions: boolean;
  current_medicines: string;
  no_current_medicines: boolean;
  emergency_contact_name: string;
  emergency_contact_relation: string;
  emergency_contact_phone: string;
  health_updated_at: string | null;
  /** Percent of the questions answered ("none" counts as an answer). */
  completeness: number;
};

/** Same keys as PatientProfile.CONDITIONS on the server. */
export const CONDITIONS = {
  diabetes: "Diabetes",
  high_bp: "High blood pressure",
  asthma: "Asthma",
  thyroid: "Thyroid problem",
  heart: "Heart disease",
  kidney: "Kidney disease",
} as const;
export type ConditionKey = keyof typeof CONDITIONS;

export const BLOOD_GROUPS = ["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"] as const;
/** "A-" is stored with a plain hyphen; shown with a real minus sign. */
export const bloodGroupLabel = (g: PatientDetails["blood_group"]) => (g === "unknown" ? "Don't know" : g.replace("-", "−"));

/** BMI bands (WHO adult cut-offs). */
export function bmiBand(bmi: number): string {
  if (bmi < 18.5) return "underweight";
  if (bmi < 25) return "healthy range";
  if (bmi < 30) return "overweight";
  return "obese range";
}

export type PatientLookup = {
  patient: { patient_id: string; name: string };
  details: PatientDetails;
  /** The viewer's own hospital (null if they have none). */
  hospital: string | null;
  records: MedicalRecord[];
};

export const fmtSize = (bytes: number) =>
  bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

export const fmtDate = (iso: string) =>
  new Date(`${iso.length === 10 ? `${iso}T00:00` : iso}`).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

// ---- Hospital admin (Step 4) ----

/** Other hospital staff (owner request 2026-11-18); same keys as StaffMember.Kind on the server. */
export const OTHER_STAFF_KINDS = {
  lab_technician: "Lab technician",
  pharmacist: "Pharmacist",
  receptionist: "Receptionist",
  office: "Office / admin staff",
  housekeeping: "Housekeeping",
  security: "Security",
  other: "Other",
} as const;
export type OtherStaffKind = keyof typeof OTHER_STAFF_KINDS;
export type StaffKind = "doctor" | "nurse" | OtherStaffKind;

export type StaffMember = {
  id: number;
  kind: StaffKind;
  kind_label: string;
  full_name: string;
  doctor: number | null;
  doctor_email: string | null;
  department: number | null;
  department_name: string | null;
  designation: string;
  /** e.g. "Cardiology", "ICU nursing" (2026-11-22). */
  specialization: string;
  /** e.g. "MBBS, MD", "B.Sc Nursing". */
  qualification: string;
  phone: string;
  email: string;
  address: string; // home address (2026-12-15); hospital pages only
  join_date: string;
  left_on: string | null;
  monthly_salary: string;
  is_active: boolean;
  /** A linked doctor's MediConnect profile (null without an account). */
  doctor_profile: { id: number; specialization: string; qualification: string; experience_years: number; fee: number | string;
                    slot_minutes: number; is_bookable: boolean } | null;
  created_at: string;
};

/** A hospital's request to connect with MediConnect (GET /api/hospital-admin/connection/, /api/platform/connection-requests/). */
export type ConnectionRequest = {
  id: number;
  hospital: number;
  hospital_name: string;
  hospital_city: string;
  hospital_address: string;
  hospital_phone: string;
  hospital_source: string;
  requested_by_email: string | null;
  message: string;
  status: ConnectionStatus;
  status_label: string;
  admin_note: string;
  decided_at: string | null;
  created_at: string;
  staff_count: number;
  doctor_count: number;
  documents: BusinessDocRow[];
  missing_documents: string[];
};

/** "changes" = MediConnect asked for changes to the documents (2026-12-04): fix them and send the request again. */
export type ConnectionStatus = "pending" | "approved" | "declined" | "disconnected" | "changes" | "withdrawn" | "left"; // withdrawn, left: from Settings (2026-12-17)
/** One document type a business sends with its connection request, and the uploaded file if any (2026-12-04). */
export type BusinessDocRow = {
  type: string;
  label: string;
  required: boolean;
  document: { id: number; original_name: string; size: number; content_type: string; uploaded_at: string } | null;
};
/** GET /api/business-documents/: the business's own list. */
export type BusinessDocuments = { kind: "hospital" | ProviderKind; editable: boolean; missing: string[]; documents: BusinessDocRow[] };

export type HospitalConnection = {
  connected: boolean;
  connected_since?: string | null; // 2026-12-17
  hospital: { name: string; city: string; address: string; phone: string };
  request: ConnectionRequest | null;
};
/** One month of the hospital's payroll (GET /api/hospital-admin/payroll/). Money values are rupees. */
export type PayrollMonth = { month: string; people: number; doctors: number | string; nurses: number | string; other_staff: number | string; total: number | string };

export type DoctorAccount = { id: number; name: string; email: string; specialization: string; department: number | null };

export type StaffChartPoint = { month: string; doctors: number; nurses: number };

export type Trend = { now: number; before: number; change_pct: number | null };

export type HospitalOverview = {
  /** connected = approved by MediConnect: patients can find and book it. Signed-up hospitals start unconnected. */
  hospital: { id: number; name: string; city: string; connected: boolean };
  counts: {
    doctors: number;
    nurses: number;
    other_staff: number;
    patients: number;
    appointments_today: number;
    /** Bookings waiting for the hospital's Confirm. */
    to_confirm: number;
    /** Requests given to doctors, waiting for their Accept / Reject (booking flow, 2026-11-21). */
    waiting_for_doctors: number;
    waiting_now: number;
    doctor_accounts_without_record: number;
  };
  payroll: { monthly_total: string | number; doctors: string | number; nurses: string | number; other_staff: string | number };
  staff_chart: StaffChartPoint[];
  /** % change per card (2026-11-21); change_pct null = nothing to compare with yet. */
  trends: Record<"doctors" | "nurses" | "other_staff" | "patients" | "appointments_today", Trend>;
  recent_activity: { kind: "staff" | "booking"; title: string; detail: string; at: string }[];
};

/** A patient's visit, by its date (2026-11-22). */
export type VisitStatus = "past" | "current" | "upcoming";
export const VISIT_STATUS: Record<VisitStatus, { label: string; cls: string }> = {
  past: { label: "Past", cls: "bg-slate-100 text-slate-600 ring-slate-200" },
  current: { label: "Current", cls: "bg-emerald-50 text-emerald-700 ring-emerald-200" },
  upcoming: { label: "Upcoming", cls: "bg-sky-50 text-sky-700 ring-sky-200" },
};

export type HospitalPatient = {
  patient_id: string | null;
  name: string;
  /** null = the patient has no email (added by a hospital without one). */
  email: string | null;
  phone: string;
  address: string; // from the patient's profile (2026-12-15)
  added_by_you: boolean;
  created_by_you: boolean;
  /** What the patient still owes this hospital: pending payment slips (2026-11-21). */
  pending_amount: number;
  last_bill: { id: number; number: string } | null; // the newest slip, for "Open bill" (2026-12-15)
  // Simple columns (2026-11-22):
  /** The visit date the hospital set, else today's / the next / the last appointment here. */
  visit_on: string | null;
  /** From the date: before today past, today current, after today upcoming. */
  visit_status: VisitStatus | null;
  visit_set_by_you: boolean;
  /** Records this hospital uploaded for the patient. */
  records: number;
  /** "pending" while anything is unpaid, "completed" when every slip is paid, null without slips. */
  payment: "pending" | "completed" | null;
};

// ---- Platform analytics (platform admin) ----

export type Growth = { total: number; new_this_month: number; change_pct: number | null };

export type PlatformOverview = {
  /** Hospitals that run their management (staff, patient records) on MediConnect: they have a Hospital login. */
  hospital_accounts: Growth & { with_staff_records: number };
  patients: Growth;
  doctors: Growth;
  hospitals: Growth & { bookable: number; listed_not_connected: number };
  appointments: { this_month: number; change_pct: number | null };
  activity: { months: string[]; active_patients: number[]; active_doctors: number[] };
  recent: { kind: "patient" | "doctor" | "hospital" | "hospital_account"; title: string; detail: string; at: string; estimated?: boolean }[];
};

export type PlatformReports = {
  months: string[];
  usage: Record<
    "new_patients" | "new_doctors" | "active_patients" | "active_doctors" | "appointments_booked" | "appointments_completed" | "records_uploaded" | "check_ins",
    number[]
  >;
  growth: Record<
    "new_hospitals" | "total_hospitals" | "new_hospital_accounts" | "total_hospital_accounts" | "total_patients" | "total_doctors",
    number[]
  >;
  hospitals: {
    id: number; name: string; city: string; connected_on: string | null; estimated: boolean;
    doctors: number; patients: number; appointments: number; appointments_30d: number;
    has_account: boolean; staff: number;
  }[];
};

/** One hospital's reports (/api/hospital-admin/reports/, 2026-11-20). Visits are counted by visit date. */
export type HospitalReports = {
  months: string[];
  appointments: { booked: number[]; completed: number[]; no_show: number[] };
  totals: {
    appointments: number; completed: number; no_show: number; upcoming: number;
    cancelled_by_patient: number; cancelled_by_doctor: number; declined_by_hospital: number;
  };
  patients: { new: number[]; returning: number[]; unique: number; new_total: number };
  doctors: { id: number; name: string; specialization: string; department: string; appointments: number; completed: number; cancelled: number; no_show: number; patients: number }[];
  departments: { name: string; doctors: number; appointments: number; completed: number; cancelled: number; no_show: number; patients: number }[];
};

/** ₹ in Indian grouping, no paise: 1250000 → "₹12,50,000". */
export const fmtRupees = (v: string | number) => `₹${Math.round(Number(v)).toLocaleString("en-IN")}`;

/** Short rupee amounts for chart axes, in the Indian system: ₹25k, ₹4.5L (lakh), ₹1.2Cr (crore). */
export function fmtRupeesShort(v: number): string {
  const short = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1).replace(/\.0$/, ""));
  if (v >= 1e7) return `₹${short(v / 1e7)}Cr`;
  if (v >= 1e5) return `₹${short(v / 1e5)}L`;
  if (v >= 1e3) return `₹${short(v / 1e3)}k`;
  return `₹${Math.round(v)}`;
}

export const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

export const fmtDateTime = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

/** YYYY-MM-DD in the user's local time zone. */
export const isoDate = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/**
 * The area to show for a hospital, e.g. "T. Nagar, Chennai": the last part of its address that's a name
 * (no digits, so never a postcode or house number; not the city itself), then the city.
 */
export function areaOf(h: { address?: string | null; city?: string | null }): string {
  const city = h.city ?? "";
  const parts = (h.address || "").split(",").map((p) => p.trim())
    .filter((p) => p && !/\d/.test(p) && p.toLowerCase() !== city.toLowerCase() && !/tamil nadu|india/i.test(p));
  const area = parts.at(-1);
  if (area && area.length <= 30) return city ? `${area}, ${city}` : area;
  return city || "Area not listed";
}
/** GET/PATCH /api/hospital-admin/profile/: the hospital account's own hospital (2026-11-20). */
export type HospitalProfile = {
  id: number;
  name: string;
  email: string; // the login: read-only
  address: string;
  city: string;
  state: string;
  phone: string;
  website: string;
  latitude: number | null;
  longitude: number | null;
  location_verified: boolean;
  departments: { id: number; name: string; mine?: boolean }[];
  written_department_ids: number[]; // departments this hospital wrote: it may delete them (2026-11-24)
  connected: boolean;
};

/** GET /api/platform/connected-hospitals/: hospitals patients can see and book (platform admin, 2026-11-20). */
export type ConnectedHospital = {
  id: number;
  name: string;
  city: string;
  address: string;
  phone: string;
  source: string;
  approved_at: string | null;
  approved_at_estimated: boolean;
  account_emails: string[];
  doctor_count: number;
  has_pin: boolean;
};

/** GET /api/support/inbox/: a support message as the platform admin sees it (2026-11-20). */
export type SupportInboxItem = {
  id: number;
  topic: string;
  topic_label: string;
  subject: string;
  message: string;
  status: "open" | "closed";
  status_label: string;
  reply: string;
  created_at: string;
  updated_at: string;
  sender_name: string;
  sender_email: string;
  sender_role: string;
};

/** A patient's page in the hospital's Patient Management (GET /api/hospital-admin/patients/<id>/, 2026-11-21). */
export type HospitalPatientPage = {
  patient: {
    patient_id: string; name: string; first_name: string; last_name: string; email: string | null; phone: string; address: string;
    has_login: boolean; in_list: boolean; added_by_you: boolean; created_by_you: boolean;
    /** The hospital may set or fix the email: none yet, or a patient it created who hasn't used the app (2026-11-22). */
    can_edit_email: boolean;
    visit_on: string | null;
    visit_status: VisitStatus | null;
    visit_set_by_you: boolean;
  };
  details: PatientDetails;
  records: MedicalRecord[];
  visits: { id: number; start: string; doctor_name: string; status: AppointmentStatus; reason: string }[];
};

// ---- Payment slips (2026-11-21) ----
export type PaymentStatus = "pending" | "completed" | "cancelled";
export type PaymentMethod = "cash" | "card" | "upi" | "insurance" | "other";
export const PAYMENT_METHODS: [PaymentMethod, string][] = [["cash", "Cash"], ["card", "Card"], ["upi", "UPI"], ["insurance", "Insurance"], ["other", "Other"]];
export type PaymentSlip = {
  id: number; number: string; issued_on: string; status: PaymentStatus; status_label: string;
  items: { description: string; quantity: number; unit_price: number; amount: number }[];
  subtotal: number; discount: number; total: number; notes: string;
  method: PaymentMethod | ""; method_label: string; paid_on: string | null;
  reopen_reason: string; cancel_reason: string;
  appointment: number | null; visit: { start: string; doctor_name: string } | null;
  hospital: { name: string; address: string; city: string; state: string; phone: string; email: string };
  patient: { name: string; patient_id: string | null; phone: string };
  created_at: string;
};
export type PaymentList = { totals: { pending: number; completed: number }; slips: PaymentSlip[] };

/** ₹ with paise, Indian grouping: 1100.5 → "₹1,100.50". */
export const fmtMoney = (v: string | number) =>
  `₹${Number(v).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/* ---------- Labs and pharmacies (2026-11-30, lab & pharmacy plan Step 1) ---------- */

export type ProviderKind = "lab" | "pharmacy";

/** A lab's or pharmacy's own profile (GET/PATCH /api/provider/profile/). */
export type Provider = {
  id: number;
  kind: ProviderKind;
  kind_label: string;
  name: string;
  email: string;
  phone: string;
  address: string;
  city: string;
  /** The hospital it belongs to (a connected hospital), if any. */
  hospital: number | null;
  hospital_name: string | null;
  is_approved: boolean;
  approved_at: string | null;
  created_at: string;
  /** Step 9: the business's own map pin (counts as confirmed). */
  latitude: number | null;
  longitude: number | null;
  location_verified: boolean;
};

export type ProviderConnectionRequest = {
  id: number;
  provider: number;
  provider_name: string;
  provider_kind: ProviderKind;
  provider_city: string;
  provider_address: string;
  provider_phone: string;
  hospital_name: string | null;
  requested_by_email: string | null;
  message: string;
  status: ConnectionStatus;
  status_label: string;
  admin_note: string;
  decided_at: string | null;
  created_at: string;
  staff_count: number;
  documents: BusinessDocRow[];
  missing_documents: string[];
};

/** A doctor's connection with MediConnect (2026-12-17): GET /api/doctors/me/connection/ and the platform list. */
export type DoctorConnectionRequest = {
  id: number;
  doctor: number;
  doctor_name: string;
  doctor_email: string;
  doctor_phone: string;
  specialization: string;
  qualification: string;
  hospital_name: string | null;
  connected: boolean;
  message: string;
  status: ConnectionStatus;
  status_label: string;
  admin_note: string;
  decided_at: string | null;
  created_at: string;
  documents: BusinessDocRow[];
  missing_documents: string[];
};
export type DoctorConnection = { connected: boolean; connected_since: string | null; request: DoctorConnectionRequest | null };

export type ProviderConnection = {
  connected: boolean;
  connected_since?: string | null; // 2026-12-17
  provider: { name: string; kind: ProviderKind; city: string; address: string; phone: string };
  request: ProviderConnectionRequest | null;
};

export type ProviderOverview = {
  provider: Provider;
  connected: boolean;
  request: ProviderConnectionRequest | null;
  staff: { active: number; left: number; monthly_salary: number; by_kind: { kind: string; label: string; count: number }[] };
  /** Labs only (Step 2): the lab's own uploads. Null for pharmacies. */
  reports: { total: number; this_month: number; patients: number; orders_open: number; home_today: number } | null;
};

/** What a lab sees about a patient: enough to know it's the right person, never health details. */
export type LabPatient = {
  // phone/address: what the lab's counter collected (2026-12-15); added_by_lab: the lab created the account.
  patient: { patient_id: string; name: string; age: number | null; gender: string; phone?: string; address?: string; added_by_lab?: boolean };
  records: MedicalRecord[];
};

/** One of the lab's uploads, with the patient it belongs to (GET /api/provider/reports/). */
export type LabReport = MedicalRecord & { patient_id: string | null; patient_name: string };

export type ProviderStaffMember = {
  id: number;
  kind: string;
  kind_label: string;
  full_name: string;
  designation: string;
  qualification: string;
  registration_no: string;
  phone: string;
  email: string;
  address: string;
  join_date: string;
  left_on: string | null;
  monthly_salary: string;
  is_active: boolean;
  created_at: string;
};

export type ConnectedProvider = {
  id: number;
  kind: ProviderKind;
  kind_label: string;
  name: string;
  city: string;
  address: string;
  phone: string;
  hospital_name: string | null;
  approved_at: string | null;
  account_emails: string[];
  staff_count: number;
};

/* ---------- Lab Tests, orders and results (2026-11-30, lab & pharmacy Step 3) ---------- */

export type LabParameter = { id?: number; name: string; unit: string; normal_low: string | null; normal_high: string | null };

export type SampleType = "blood" | "urine" | "stool" | "swab" | "imaging" | "other";
export const SAMPLE_TYPES: { value: SampleType; label: string }[] = [
  { value: "blood", label: "Blood" },
  { value: "urine", label: "Urine" },
  { value: "stool", label: "Stool" },
  { value: "swab", label: "Swab" },
  { value: "imaging", label: "Imaging (no sample)" },
  { value: "other", label: "Other" },
];

export type LabTest = {
  id: number;
  name: string;
  code: string;
  sample_type: SampleType;
  sample_type_label: string;
  price: string;
  turnaround_hours: number;
  home_collection: boolean;
  preparation: string;
  is_active?: boolean;
  parameters?: LabParameter[];
};

export type LabResult = {
  id: number;
  parameter: number | null;
  name: string;
  unit: string;
  value: string;
  normal_low: string | null;
  normal_high: string | null;
  flag: "" | "low" | "normal" | "high";
  flag_label: string;
};

export type LabOrderStatus = "ordered" | "sample_collected" | "processing" | "report_ready" | "cancelled";

/** Tests a doctor recommends; the patient books them at any lab (owner decision 2026-12-01). */
export type LabRecommendation = {
  id: number;
  tests: string[];
  notes: string;
  status: "open" | "booked" | "closed";
  status_label: string;
  doctor_name: string;
  patient: { name: string; patient_id: string | null };
  order: { id: number; lab_name: string; status: LabOrder["status"]; status_label: string; tests: string[]; report_ready_at: string | null } | null;
  closed_note: string;
  created_at: string;
  updated_at: string;
};

export type LabOrder = {
  id: number;
  lab: { id: number; name: string; city: string; phone: string; address: string };
  patient: { patient_id: string | null; name: string };
  source: "lab" | "doctor" | "patient";
  source_label: string;
  /** A walk-in whose prescription names a connected hospital (recorded by the lab, 2026-12-02). */
  referred_by_hospital_name: string | null;
  ordered_by_name: string | null;
  status: LabOrderStatus;
  status_label: string;
  sample_id: string;
  notes: string;
  /** results: the lab always; patients and doctors once the report is ready. parameters: the lab only. */
  items: { id: number; test: number | null; name: string; price: string; results?: LabResult[]; parameters?: LabParameter[] }[];
  total: string;
  collected_by_name: string | null;
  verified_by_name: string | null;
  report_id: number | null;
  cancel_reason: string;
  can_cancel: boolean;
  created_at: string;
  sample_collected_at: string | null;
  processing_at: string | null;
  report_ready_at: string | null;
  cancelled_at: string | null;
  /** Step 4: the latest home visit. address/phone are null for anyone but the patient and the lab. */
  home_visit: {
    id: number; slot_start: string; slot_end: string; status: "booked" | "done" | "cancelled"; status_label: string;
    collector_name: string; cancel_reason: string; address: string | null; phone: string | null;
  } | null;
  /** The patient may book a home visit now (every test allows it, sample not taken, none booked). */
  home_possible: boolean;
  /** Step 5: the order's live bill (the lab and the patient only; null for a doctor). */
  bill: { id: number; number: string; status: "pending" | "completed"; status_label: string; total: number } | null;
};

/** A connected lab and its tests (GET /api/labs/). */
export type ConnectedLab = {
  id: number;
  name: string;
  city: string;
  address: string;
  phone: string;
  hospital_name: string | null;
  /** Step 4: the lab has home-collection hours. */
  home_collection: boolean;
  /** The lab's profile on Book Lab Test (2026-12-23). weekday 0 = Monday; times "HH:MM". */
  collection_hours: { weekday: number; start: string; end: string }[];
  logo_url: string | null;
  connected_since: string | null;
  latitude: number | null;
  longitude: number | null;
  location_verified: boolean;
  tests: LabTest[];
};

export type LabTrend = {
  name: string;
  unit: string;
  points: { date: string; value: string; flag: LabResult["flag"]; normal_low: string | null; normal_high: string | null; test: string; lab: string }[];
  latest: LabTrend["points"][number];
};

/** The order's steps, for the progress line. */
export const LAB_STEPS: { status: LabOrderStatus; label: string }[] = [
  { status: "ordered", label: "Ordered" },
  { status: "sample_collected", label: "Sample collected" },
  { status: "processing", label: "Processing" },
  { status: "report_ready", label: "Report ready" },
];

/* ---------- Pharmacy medicines, shelves and stock (2026-11-30, lab & pharmacy Step 6) ---------- */

export type Rack = { id: number; name: string; rows: number; columns: number; notes: string; medicine_count: number };

export type MedicineForm = "tablet" | "capsule" | "syrup" | "injection" | "ointment" | "drops" | "inhaler" | "powder" | "other";
export const MEDICINE_FORMS: [MedicineForm, string][] = [
  ["tablet", "Tablet"], ["capsule", "Capsule"], ["syrup", "Syrup"], ["injection", "Injection"], ["ointment", "Ointment / cream"],
  ["drops", "Drops"], ["inhaler", "Inhaler"], ["powder", "Powder / sachet"], ["other", "Other"],
];

export type Medicine = {
  id: number;
  brand_name: string;
  generic_name: string;
  strength: string;
  form: MedicineForm;
  form_label: string;
  manufacturer: string;
  unit: string;
  prescription_required: boolean;
  reorder_level: number;
  sale_price: number | string;
  rack: number | null;
  rack_name: string | null;
  shelf_row: number | null;
  shelf_column: number | null;
  /** e.g. "A-3-2" (rack A, row 3, column 2); "" = no place yet. */
  place: string;
  is_active: boolean;
  /** Unexpired units; expired units are counted separately and never sold. */
  stock: number;
  expired_stock: number;
  next_expiry: string | null;
  low_stock: boolean;
};

export type StockBatch = {
  id: number;
  batch_no: string;
  expiry_date: string;
  quantity: number;
  received_quantity: number;
  purchase_price: number | string | null;
  supplier: string;
  received_on: string;
  expired: boolean;
};

export type RackGrid = {
  rack: Rack;
  cells: { row: number; column: number; medicines: { id: number; name: string; generic_name: string; stock: number; low: boolean; active: boolean }[] }[];
};

export type FoundMedicine = {
  id: number; name: string; generic_name: string; form: string; place: string; rack: number | null; row: number | null;
  column: number | null; stock: number; unit: string; active: boolean; prescription_required: boolean;
};

export type PharmacyDashboard = {
  medicines: number; low_stock: number; out_of_stock: number; expiring_batches: number; expiring_units: number;
  expired_units: number; no_place: number; racks: number;
  /** Step 7: paid sales (cancelled ones not counted). */
  sales_today: { count: number; total: number };
  sales_month: { count: number; total: number };
};
