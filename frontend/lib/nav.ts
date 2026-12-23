import { API_URL, type Role, type User } from "./api";

/**
 * Sidebar menu for each role.
 * An item without `href` is a planned feature: it is shown greyed out with "Soon" (its step of the
 * dashboards plan in the tooltip),
 * so the menu matches the plan without pretending the page exists.
 */
export type NavItem = { label: string; icon: string; href?: string; soon?: string; external?: boolean };

export const NAV: Record<Role, NavItem[]> = {
  patient: [
    { label: "Dashboard", icon: "grid", href: "/patient" },
    { label: "Notifications", icon: "bell", href: "/notifications" }, // every notification, with filters (2026-12-17)
    // Reference design: "Book Appointment" (the MediConnect hospitals and their doctors, where booking starts).
    { label: "Book Appointment", icon: "stethoscope", href: "/doctors" },
    { label: "My Appointments", icon: "calendar", href: "/patient/appointments" },
    { label: "My Medical Records", icon: "folder", href: "/patient/records" },
    // Doctors' prescriptions, what pharmacies see by patient ID (owner request 2026-12-07).
    { label: "My Prescriptions", icon: "file", href: "/patient/prescriptions" },
    { label: "My Lab Orders", icon: "flask", href: "/patient/lab-tests" }, // only what the patient ordered; booking is on a lab's page in Pharmacies & Labs (2026-12-23)
    { label: "Pharmacies & Labs", icon: "pin", href: "/patient/places" }, // every one on the map (2026-12-04)
    { label: "My Payments", icon: "rupee", href: "/patient/payments" }, // payment slips from hospitals (2026-11-21)
    // Profile = who you are; Settings = the account (owner request 2026-11-30: no detail shown in two places).
    { label: "My Profile", icon: "user", href: "/patient/profile" },
    { label: "Settings", icon: "settings", href: "/settings" },
  ],
  doctor: [
    { label: "Dashboard", icon: "grid", href: "/doctor" },
    { label: "Notifications", icon: "bell", href: "/notifications" }, // every notification, with filters (2026-12-17)
    { label: "Duty Schedule", icon: "clock", href: "/doctor/availability" },
    { label: "Appointments", icon: "calendar", href: "/doctor/appointments" },
    { label: "Patient Queue", icon: "queue", href: "/doctor/queue" },
    { label: "Patient Records", icon: "file", href: "/doctor/records" },
    // Prescriptions and recommended tests for a patient (owner requests 2026-12-01; was "Lab Orders", then
    // "Recommend Tests"): the patient picks the lab, and pharmacies find the prescription by patient ID.
    { label: "Patient Prescription & Tests", icon: "file", href: "/doctor/lab-tests" },
    { label: "My Profile", icon: "user", href: "/doctor/profile" }, // personal + practice details (2026-11-30)
    { label: "Settings", icon: "settings", href: "/settings" },
  ],
  // Hospital account (role "hospital"): one hospital's staff and patients (Step 4).
  hospital: [
    { label: "Dashboard", icon: "grid", href: "/admin" },
    { label: "Notifications", icon: "bell", href: "/notifications" }, // every notification, with filters (2026-12-17)
    { label: "Doctor Management", icon: "stethoscope", href: "/admin/doctors" },
    { label: "Nurse Management", icon: "nurse", href: "/admin/nurses" },
    { label: "Staff Management", icon: "user", href: "/admin/staff" },
    { label: "Patient Management", icon: "users", href: "/admin/patients" },
    // Patient Records live inside Patient Management since 2026-11-21 (owner request): no separate menu item.
    { label: "Appointments", icon: "calendar", href: "/admin/appointments" },
    { label: "Staff & Salary", icon: "rupee", href: "/admin/salary" },
    { label: "Reports", icon: "chart", href: "/admin/reports" },
    // Connections with pharmacies and labs (owner request 2026-12-01).
    { label: "Connect Pharmacy", icon: "pill", href: "/admin/connect-pharmacy" },
    { label: "Connect Labs", icon: "flask", href: "/admin/connect-labs" },
    // The profile sits just above Settings, as on the lab and pharmacy menus (owner request 2026-11-30).
    { label: "Hospital Profile", icon: "hospital", href: "/admin/hospital" },
    { label: "Settings", icon: "settings", href: "/settings" },
  ],
  // Lab and pharmacy accounts (2026-11-30). Items without href arrive in later steps of the lab & pharmacy plan.
  // Keep in step with the chatbot's GUIDE (backend/apps/chatbot/roles.py).
  lab: [
    { label: "Dashboard", icon: "grid", href: "/lab" },
    { label: "Notifications", icon: "bell", href: "/notifications" }, // every notification, with filters (2026-12-17)
    { label: "Test Orders", icon: "flask", href: "/lab/orders" },
    { label: "Revenue", icon: "rupee", href: "/lab/revenue" }, // total revenue and each hospital's share (2026-12-16)
    { label: "Patients", icon: "users", href: "/lab/patients" }, // reports + bills per patient (2026-12-15)
    { label: "Home Collection", icon: "pin", href: "/lab/home" },
    { label: "Connected Hospitals", icon: "hospital", href: "/lab/hospitals" }, // 2026-12-01
    { label: "Employees", icon: "users", href: "/lab/staff" },
    { label: "Lab Profile", icon: "flask", href: "/lab/profile" },
    { label: "Settings", icon: "settings", href: "/settings" },
  ],
  pharmacy: [
    { label: "Dashboard", icon: "grid", href: "/pharmacy" },
    { label: "Notifications", icon: "bell", href: "/notifications" }, // every notification, with filters (2026-12-17)
    { label: "Medicines", icon: "pill", href: "/pharmacy/medicines" },
    { label: "Shelves", icon: "grid", href: "/pharmacy/shelves" },
    { label: "Revenue", icon: "rupee", href: "/pharmacy/revenue" }, // total revenue and each hospital's share (2026-12-16)
    { label: "Customers", icon: "users", href: "/pharmacy/customers" }, // sales, bills, prescriptions per customer (2026-12-15)
    { label: "Connected Hospitals", icon: "hospital", href: "/pharmacy/hospitals" }, // 2026-12-01
    { label: "Employees", icon: "users", href: "/pharmacy/staff" },
    { label: "Pharmacy Profile", icon: "pill", href: "/pharmacy/profile" },
    { label: "Settings", icon: "settings", href: "/settings" },
  ],
  admin: [], // the platform admin's menu is built by navFor
};

/** Platform admin (Django superuser): connects hospitals, answers appointment requests and support messages. */
const PLATFORM: NavItem[] = [
  { label: "Reports & Analytics", icon: "chart", href: "/admin/reports" },
  // One page for hospitals, pharmacies, labs and doctors: waiting requests only; accepted ones are on the Connected pages (owner 2026-12-18).
  { label: "Connection Requests", icon: "hospital", href: "/admin/connections" },
  // Order Doctors, Hospitals, Pharmacies, Labs (owner request 2026-12-17).
  { label: "Connected Doctors", icon: "stethoscope", href: "/admin/connected-doctors" },
  { label: "Connected Hospitals", icon: "hospital", href: "/admin/hospitals" },
  { label: "Connected Pharmacies", icon: "pill", href: "/admin/pharmacies" },
  { label: "Connected Labs", icon: "flask", href: "/admin/labs" },
  { label: "Support Inbox", icon: "chat", href: "/admin/support" },
  { label: "Django Admin", icon: "external", href: `${API_URL}/admin/`, external: true },
];

/** The menu for this user: hospital accounts get their hospital's menu, platform admins the platform pages. */
export function navFor(role: Role, user: User | null): NavItem[] {
  if (role !== "admin") return NAV[role];
  const dashboard: NavItem = { label: "Dashboard", icon: "grid", href: "/admin" };
  const notifications: NavItem = { label: "Notifications", icon: "bell", href: "/notifications" };
  const settings: NavItem = { label: "Settings", icon: "settings", href: "/settings" };
  return user?.is_platform_admin ? [dashboard, notifications, ...PLATFORM, settings] : [dashboard, notifications, settings];
}

/** Pages that open inside the dashboard layout for a logged-in user (besides /patient, /doctor, /admin). */
export const SHELL_PATHS = ["/patient", "/doctor", "/admin", "/lab", "/pharmacy", "/doctors", "/hospitals", "/settings", "/support", "/notifications"];

/** Login, sign-up and password reset use their own full-screen layout. */
export const AUTH_PATHS = ["/login", "/register", "/forgot-password", "/reset-password"];

export const matches = (pathname: string, base: string) => pathname === base || pathname.startsWith(`${base}/`);

/** The most specific menu item for the current page ("/doctor/profile" beats "/doctor"). */
export function activeHref(pathname: string, items: NavItem[]) {
  return items
    .filter((i) => i.href && !i.external && matches(pathname, i.href))
    .sort((a, b) => b.href!.length - a.href!.length)[0]?.href;
}
