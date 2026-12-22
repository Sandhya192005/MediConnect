"use client";

import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useOwnPhoto } from "@/lib/photos";
import Icon from "./Icons";
import { Avatar } from "./PageHeader";

/** Who sees the picture, in plain words (owner decisions 2026-12-07). */
const WHO_SEES: Record<string, string> = {
  patient: "You, and the doctors and hospitals you give your patient ID to.",
  doctor: "Patients see it on your doctor page, in Book Appointment and on their appointments.",
  hospital: "Your logo: patients see it on your hospital page and in Book Appointment.",
  lab: "Your logo: patients see it on your lab's page and in Pharmacies & Labs.",
  pharmacy: "Your logo: patients see it on your pharmacy's page and in Pharmacies & Labs.",
  admin: "Only you (in the top bar).",
};

/**
 * Upload, change or remove your profile photo (or your business's logo), at the top of each role's Edit profile
 * (owner request 2026-12-22); the platform admin, who has no profile page, has it on Settings. The server checks it, crops the middle square, makes it 400×400
 * and removes hidden data such as the place where a phone photo was taken.
 */
export default function ProfilePhotoCard() {
  const { user, refresh } = useAuth();
  const own = useOwnPhoto(user?.photo_version);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  if (!user) return null;

  const business = ["hospital", "lab", "pharmacy"].includes(user.role);
  const word = business ? "logo" : "photo";
  const name = user.provider?.name ?? user.admin_hospital?.name ?? (`${user.first_name} ${user.last_name}`.trim() || user.email);

  async function upload(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    setError("");
    setDone("");
    try {
      const body = new FormData();
      body.append("photo", file);
      await api("/api/auth/me/photo/", { method: "POST", body });
      await refresh(); // the new version: the top bar and this card show the new picture
      setDone(`Your ${word} was saved.`);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!window.confirm(`Remove your ${word}? Your initials are shown instead.`)) return;
    setBusy(true);
    setError("");
    setDone("");
    try {
      await api("/api/auth/me/photo/", { method: "DELETE" });
      await refresh();
      setDone(`Your ${word} was removed.`);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label={business ? "Your logo" : "Your photo"} className="dash-card flex flex-wrap items-center gap-5 p-5">
      <Avatar name={name} size="xl" src={user.photo_version ? own : null} />
      <div className="min-w-0 flex-1">
        <h2 className="font-[650] text-[#00295c]">{business ? "Logo" : "Profile photo"}</h2>
        <p className="mt-0.5 text-sm text-slate-500">{WHO_SEES[user.role]}</p>
        <p className="mt-0.5 text-xs text-slate-400">
          JPG, PNG or WEBP, up to 5 MB. We crop the middle square and remove hidden details, like where a phone photo was taken.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <label className={`btn-solid cursor-pointer px-4 py-2 text-sm ${busy ? "pointer-events-none opacity-60" : ""}`}>
            <Icon name="pencil" className="h-4 w-4" /> {busy ? "Saving…" : user.photo_version ? `Change ${word}` : `Upload ${word}`}
            <input type="file" accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp" className="sr-only"
                   aria-label={user.photo_version ? `Change ${word}` : `Upload ${word}`}
                   onChange={(e) => { upload(e.target.files?.[0]); e.target.value = ""; }} />
          </label>
          {user.photo_version && (
            <button type="button" onClick={remove} disabled={busy} className="btn-ghost px-3 py-2 text-sm text-red-700">
              Remove
            </button>
          )}
        </div>
        {error && <p role="alert" className="mt-2 text-sm text-red-600">{error}</p>}
        {done && <p role="status" className="mt-2 text-sm text-emerald-700">{done}</p>}
      </div>
    </section>
  );
}
