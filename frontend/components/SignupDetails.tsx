"use client";

/**
 * A patient's My Profile details, asked at sign-up (owner request 2026-12-22). Date of birth and gender are
 * required (with the phone, asked above); address and the health details are optional and fold away under
 * "Health details". They are saved with the account in one step (POST /api/auth/register/ → `patient`).
 */

import { BLOOD_GROUPS, bloodGroupLabel, CONDITIONS, isoDate, type ConditionKey, type PatientDetails } from "@/lib/types";
import { YesNo, type Answer } from "./HealthDetailsForm";

export type SignupDetails = {
  date_of_birth: string;
  gender: PatientDetails["gender"];
  address: string;
  blood_group: PatientDetails["blood_group"];
  height_cm: string;
  weight_kg: string;
  allergies_answer: Answer;
  allergies: string;
  conditions_answer: Answer;
  conditions: ConditionKey[];
  conditions_other: string;
  medicines_answer: Answer;
  current_medicines: string;
  emergency_contact_name: string;
  emergency_contact_relation: string;
  emergency_contact_phone: string;
};

export const emptySignupDetails = (): SignupDetails => ({
  date_of_birth: "", gender: "", address: "", blood_group: "", height_cm: "", weight_kg: "",
  allergies_answer: "", allergies: "", conditions_answer: "", conditions: [], conditions_other: "",
  medicines_answer: "", current_medicines: "",
  emergency_contact_name: "", emergency_contact_relation: "", emergency_contact_phone: "",
});

/** What's missing or half-answered, in plain words ("" = fine). */
export function signupDetailsProblem(d: SignupDetails): string {
  if (!d.date_of_birth) return "Please enter your date of birth.";
  if (!d.gender) return "Please choose your gender.";
  if (d.allergies_answer === "yes" && !d.allergies.trim()) return "Please write what you're allergic to, or choose No.";
  if (d.conditions_answer === "yes" && d.conditions.length === 0 && !d.conditions_other.trim())
    return "Please tick or write your long-term conditions, or choose No.";
  if (d.medicines_answer === "yes" && !d.current_medicines.trim()) return "Please write which medicines you take, or choose No.";
  return "";
}

/** The `patient` part of the sign-up request: only what was answered. */
export function signupDetailsPayload(d: SignupDetails) {
  const out: Record<string, unknown> = { date_of_birth: d.date_of_birth, gender: d.gender };
  if (d.address.trim()) out.address = d.address.trim();
  if (d.blood_group) out.blood_group = d.blood_group;
  if (d.height_cm.trim()) out.height_cm = Number(d.height_cm);
  if (d.weight_kg.trim()) out.weight_kg = Number(d.weight_kg);
  if (d.allergies_answer === "no") out.no_known_allergies = true;
  if (d.allergies_answer === "yes") out.allergies = d.allergies.trim();
  if (d.conditions_answer === "no") out.no_conditions = true;
  if (d.conditions_answer === "yes") Object.assign(out, { conditions: d.conditions, conditions_other: d.conditions_other.trim() });
  if (d.medicines_answer === "no") out.no_current_medicines = true;
  if (d.medicines_answer === "yes") out.current_medicines = d.current_medicines.trim();
  for (const k of ["emergency_contact_name", "emergency_contact_relation", "emergency_contact_phone"] as const) {
    if (d[k].trim()) out[k] = d[k].trim();
  }
  return out;
}

const label = "block text-sm font-medium text-slate-700";

export default function SignupDetailsFields({ value: d, onChange }: { value: SignupDetails; onChange: (d: SignupDetails) => void }) {
  const set = <K extends keyof SignupDetails>(key: K, v: SignupDetails[K]) => onChange({ ...d, [key]: v });
  const toggleCondition = (c: ConditionKey) =>
    set("conditions", d.conditions.includes(c) ? d.conditions.filter((x) => x !== c) : [...d.conditions, c]);

  return (
    <fieldset className="space-y-3 rounded-2xl bg-slate-50 p-4">
      <legend className="sr-only">About you</legend>
      <p className="text-sm font-[650] text-[#00295c]">About you</p>
      <p className="-mt-2 text-xs text-slate-500">Saved in My Profile. Doctors see it when they open your records.</p>
      <div className="grid grid-cols-2 gap-3">
        <label className={label}>
          Date of birth
          <input className="input mt-1" type="date" required min="1900-01-01" max={isoDate(new Date())}
                 value={d.date_of_birth} onChange={(e) => set("date_of_birth", e.target.value)} />
        </label>
        <label className={label}>
          Gender
          <select className="input mt-1" required value={d.gender} onChange={(e) => set("gender", e.target.value as SignupDetails["gender"])}>
            <option value="">Choose…</option>
            <option value="female">Female</option>
            <option value="male">Male</option>
            <option value="other">Other</option>
          </select>
        </label>
      </div>
      <label className={label}>
        Address <span className="font-normal text-slate-400">(optional)</span>
        <input className="input mt-1" maxLength={300} autoComplete="street-address" placeholder="e.g. 12 Lake Road, Anna Nagar, Chennai"
               value={d.address} onChange={(e) => set("address", e.target.value)} />
      </label>

      <details className="group rounded-xl bg-white p-3 ring-1 ring-slate-200">
        <summary className="cursor-pointer text-sm font-[650] text-[#00295c]">
          Health details <span className="font-normal text-slate-400">(optional, you can add them later in My Profile)</span>
        </summary>
        <div className="mt-3 space-y-4">
          <div className="grid grid-cols-3 gap-3">
            <label className={label}>
              Blood group
              <select className="input mt-1" value={d.blood_group} onChange={(e) => set("blood_group", e.target.value as SignupDetails["blood_group"])}>
                <option value="">Not given</option>
                {BLOOD_GROUPS.map((g) => <option key={g} value={g}>{bloodGroupLabel(g)}</option>)}
                <option value="unknown">Don&apos;t know</option>
              </select>
            </label>
            <label className={label}>
              Height (cm)
              <input className="input mt-1" type="number" inputMode="numeric" min={30} max={250} step={1}
                     value={d.height_cm} onChange={(e) => set("height_cm", e.target.value)} />
            </label>
            <label className={label}>
              Weight (kg)
              <input className="input mt-1" type="number" inputMode="decimal" min={1} max={300} step={0.1}
                     value={d.weight_kg} onChange={(e) => set("weight_kg", e.target.value)} />
            </label>
          </div>

          <YesNo question="Do you have any allergies?" name="signup-allergies" value={d.allergies_answer}
                 onChange={(v) => set("allergies_answer", v)}>
            <label className={label}>
              What are you allergic to?
              <textarea className="input mt-1 min-h-[64px]" maxLength={1000} placeholder="e.g. Penicillin (rash), peanuts"
                        value={d.allergies} onChange={(e) => set("allergies", e.target.value)} />
            </label>
          </YesNo>

          <YesNo question="Do you have any long-term conditions?" name="signup-conditions" value={d.conditions_answer}
                 onChange={(v) => set("conditions_answer", v)}>
            <div className="grid grid-cols-2 gap-2">
              {(Object.keys(CONDITIONS) as ConditionKey[]).map((c) => (
                <label key={c} className="flex items-center gap-2 text-sm text-slate-700">
                  <input type="checkbox" checked={d.conditions.includes(c)} onChange={() => toggleCondition(c)} />
                  {CONDITIONS[c]}
                </label>
              ))}
            </div>
            <label className={`${label} mt-3`}>
              Other conditions
              <input className="input mt-1" maxLength={300} placeholder="e.g. Migraine"
                     value={d.conditions_other} onChange={(e) => set("conditions_other", e.target.value)} />
            </label>
          </YesNo>

          <YesNo question="Do you take any medicines regularly?" name="signup-medicines" value={d.medicines_answer}
                 onChange={(v) => set("medicines_answer", v)}>
            <label className={label}>
              Which medicines? With the dose if you know it
              <textarea className="input mt-1 min-h-[64px]" maxLength={1000} placeholder="e.g. Metformin 500 mg twice a day"
                        value={d.current_medicines} onChange={(e) => set("current_medicines", e.target.value)} />
            </label>
          </YesNo>

          <fieldset>
            <legend className="mb-2 text-sm font-[650] text-[#00295c]">Emergency contact</legend>
            <div className="grid grid-cols-3 gap-3">
              <label className={label}>
                Name
                <input className="input mt-1" maxLength={120} autoComplete="off" value={d.emergency_contact_name}
                       onChange={(e) => set("emergency_contact_name", e.target.value)} />
              </label>
              <label className={label}>
                Relation
                <input className="input mt-1" maxLength={60} placeholder="e.g. Mother" value={d.emergency_contact_relation}
                       onChange={(e) => set("emergency_contact_relation", e.target.value)} />
              </label>
              <label className={label}>
                Phone
                <input className="input mt-1" type="tel" maxLength={20} autoComplete="off" value={d.emergency_contact_phone}
                       onChange={(e) => set("emergency_contact_phone", e.target.value)} />
              </label>
            </div>
          </fieldset>
        </div>
      </details>
    </fieldset>
  );
}
