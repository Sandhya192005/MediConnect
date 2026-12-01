"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import AuthLayout, { IconInput } from "@/components/AuthLayout";
import Icon from "@/components/Icons";
import { errorMessage } from "@/lib/api";
import { dashboardFor, useAuth, WrongRoleError, type LoginTab } from "@/lib/auth";

/**
 * The chosen role must match the account (owner requests 2026-11-17/18): Patient, Doctor, Hospital (the
 * hospital's own account) and Admin (the MediConnect platform team). A mismatch stores nothing and offers to
 * log in as the right role. The server still checks the account on every request; this is about clarity.
 * Layout (owner request 2026-11-28): role cards; the platform team's sign-in is a small link at the bottom.
 * Lab and Pharmacy cards added 2026-11-30 (their business's own account, like a hospital).
 * Look (owner's reference image, 2026-12-01): five role cards in one row, the chosen one filled navy; a deep navy
 * "Log in" button; "Forgot Password?" centred under it.
 */
type RoleOption = { tab: LoginTab; label: string; icon: string; short: string; hint: string; signup?: { href: string; label: string } };
const ROLES: RoleOption[] = [
  {
    tab: "patient", label: "Patient", icon: "user", short: "Book visits, see records",
    hint: "See your appointments, records and hospitals near you.", signup: { href: "/register?as=patient", label: "Create a patient account" },
  },
  {
    tab: "doctor", label: "Doctor", icon: "stethoscope", short: "Schedule and queue",
    hint: "See today's schedule, your queue and your patients.", signup: { href: "/register?as=doctor", label: "Create a doctor account" },
  },
  {
    tab: "hospital", label: "Hospital", icon: "hospital", short: "Staff and patients",
    hint: "Use your hospital's email to manage its doctors, staff and patients.", signup: { href: "/register?as=hospital", label: "Create a hospital account" },
  },
  {
    tab: "pharmacy", label: "Pharmacy", icon: "pill", short: "Medicines and stock",
    hint: "Use your pharmacy's email to manage its employees, medicines and shelves.", signup: { href: "/register?as=pharmacy", label: "Create a pharmacy account" },
  },
  {
    tab: "lab", label: "Lab", icon: "flask", short: "Tests and reports",
    hint: "Use your lab's email to manage its employees, test orders and reports.", signup: { href: "/register?as=lab", label: "Create a lab account" },
  },
];
const TEAM: RoleOption = { tab: "admin", label: "Admin", icon: "shield", short: "Platform administration", hint: "For the MediConnect platform team only." };
const ALL = [...ROLES, TEAM];
const optionFor = (tab: LoginTab) => ALL.find((r) => r.tab === tab)!;
const withArticle = (w: string) => `${/^[aeiou]/i.test(w) ? "an" : "a"} ${w.toLowerCase()}`;

export default function LoginPage() {
  const { login } = useAuth();
  const router = useRouter();
  const [tab, setTab] = useState<LoginTab>("patient");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [remember, setRemember] = useState(true);
  const [error, setError] = useState("");
  const [rightRole, setRightRole] = useState<LoginTab | null>(null); // set when the account belongs to another role
  const [busy, setBusy] = useState(false);
  const current = optionFor(tab);

  function choose(next: LoginTab) {
    setTab(next);
    setError("");
    setRightRole(null);
  }

  async function logIn(as: LoginTab) {
    setBusy(true);
    setError("");
    setRightRole(null);
    try {
      const user = await login(email, password, remember, as);
      router.push(dashboardFor(user.role));
    } catch (err) {
      if (err instanceof WrongRoleError) {
        setError(`This is ${withArticle(optionFor(err.actual).label)} account, not ${withArticle(optionFor(as).label)} account.`);
        setRightRole(err.actual);
      } else {
        setError(errorMessage(err));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthLayout title="Welcome Back!" subtitle={tab === "admin" ? "Sign in to the MediConnect platform." : "Choose your role to continue"}>
      {tab === "admin" ? (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
          <span className="flex items-center gap-3">
            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#00295c] text-white">
              <Icon name="shield" className="h-5 w-5" />
            </span>
            <span>
              <span className="block text-sm font-[650] text-[#00295c]">MediConnect team</span>
              <span className="block text-xs text-slate-500">{TEAM.short}</span>
            </span>
          </span>
          <button type="button" onClick={() => choose("patient")} className="text-sm font-medium text-teal-700 hover:underline">
            Back
          </button>
        </div>
      ) : (
        <>
          <p id="role-label" className="sr-only">Sign in as</p>
          <div role="tablist" aria-labelledby="role-label" className="grid grid-cols-3 gap-2.5 sm:grid-cols-5 sm:gap-3">
            {ROLES.map((r) => {
              const on = tab === r.tab;
              return (
                <button
                  key={r.tab}
                  type="button"
                  role="tab"
                  aria-selected={on}
                  aria-label={r.label}
                  aria-describedby={`role-${r.tab}`}
                  onClick={() => choose(r.tab)}
                  className={`flex flex-col items-center justify-center gap-2 rounded-2xl border px-2 py-4 text-center transition ${
                    on
                      ? "border-[#0a2250] bg-[#0a2250] text-white shadow-lg shadow-[#0a2250]/25"
                      : "border-[#d6deeb] bg-white text-[#082149] hover:border-[#8badde] hover:bg-[#f3f7fd]"
                  }`}
                >
                  <Icon name={r.icon} className="h-8 w-8" />
                  <span className="text-[15px] font-medium">{r.label}</span>
                  <span id={`role-${r.tab}`} className="sr-only">{r.short}</span>
                </button>
              );
            })}
          </div>
        </>
      )}
      <p className="mt-3 text-center text-xs text-slate-500">{current.hint}</p>

      <div className="my-5 flex items-center gap-4 text-sm font-medium text-[#082149]">
        <span className="h-px flex-1 bg-[#d6deeb]" />
        {tab === "admin" ? "MediConnect team" : `Sign in as ${current.label}`}
        <span className="h-px flex-1 bg-[#d6deeb]" />
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          logIn(tab);
        }}
        className="space-y-4"
      >
        <IconInput
          icon="mail"
          label="Email"
          type="email"
          autoComplete="email"
          placeholder="Email address"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <IconInput
          icon="lock"
          label="Password"
          type={showPassword ? "text" : "password"}
          autoComplete="current-password"
          placeholder="Password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          trailing={
            <button
              type="button"
              onClick={() => setShowPassword(!showPassword)}
              aria-label={showPassword ? "Hide password" : "Show password"}
              aria-pressed={showPassword}
              className="rounded-lg p-1.5 text-[#082149] hover:bg-slate-100"
            >
              <Icon name={showPassword ? "eyeOff" : "eye"} className="h-[18px] w-[18px]" />
            </button>
          }
        />
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2 text-sm text-slate-600" title="Unticked: you're logged out when the browser closes">
            <input
              type="checkbox"
              checked={remember}
              onChange={(e) => setRemember(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 accent-teal-600"
            />
            Remember me
          </label>
        </div>
        {error && (
          <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-3 text-sm text-red-700">
            {error}
            {rightRole && (
              <button
                type="button"
                onClick={() => {
                  setTab(rightRole);
                  logIn(rightRole);
                }}
                className="mt-1.5 block font-[650] text-[#00295c] underline underline-offset-2 hover:no-underline"
              >
                Log in as {rightRole === "admin" ? "MediConnect team" : optionFor(rightRole).label}
              </button>
            )}
          </div>
        )}
        <button className="btn-primary py-3.5 text-base" disabled={busy}>
          {busy ? "Logging in…" : <>Log in <Icon name="arrow" className="h-5 w-5" /></>}
        </button>
      </form>

      <div className="mt-5 flex items-center gap-4">
        <span className="h-px flex-1 bg-[#d6deeb]" />
        <Link href="/forgot-password" className="text-sm font-medium text-[#183c78] hover:underline">Forgot Password?</Link>
        <span className="h-px flex-1 bg-[#d6deeb]" />
      </div>

      {current.signup && (
        <>
          <p className="mt-4 text-center text-sm text-slate-600">
            New to MediConnect?{" "}
            <Link href={current.signup.href} className="font-medium text-[#183c78] hover:underline">{current.signup.label}</Link>
          </p>
          <p className="mt-2 text-center text-xs text-slate-500">
            Part of the MediConnect team?{" "}
            <button type="button" onClick={() => choose("admin")} className="font-medium text-[#183c78] hover:underline">
              Team sign-in
            </button>
          </p>
        </>
      )}
    </AuthLayout>
  );
}
