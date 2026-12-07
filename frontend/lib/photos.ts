"use client";

import { useEffect, useState } from "react";
import { API_URL, fetchFile } from "./api";

/**
 * Profile photos (2026-12-07). Public ones (a doctor's photo, a business's logo) are plain image links from the API;
 * private ones (your own photo, a patient's photo for their care team) are fetched with the login token and shown
 * from memory (a blob URL), the same way medical record files are.
 */

/** A photo link from the API ("/api/photos/…") made absolute; blob URLs and full links stay as they are. */
export function photoSrc(src: string): string {
  return src.startsWith("/api/") ? `${API_URL}${src}` : src;
}

// One fetch per private photo, shared by every component that shows it (the top bar and the profile card).
const cache = new Map<string, Promise<string | null>>();

function privatePhoto(path: string): Promise<string | null> {
  if (!cache.has(path)) {
    cache.set(path, fetchFile(path).then((blob) => URL.createObjectURL(blob)).catch(() => {
      cache.delete(path); // no photo (404) or offline: try again next time
      return null;
    }));
  }
  return cache.get(path)!;
}

/** A private photo as a blob URL; `key` changes when the photo does (its version), so a new photo is fetched. */
export function usePrivatePhoto(path: string | null, key: string | number | null = null): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    if (!path) {
      setUrl(null);
      return;
    }
    privatePhoto(key === null ? path : `${path}?v=${key}`).then((u) => live && setUrl(u));
    return () => {
      live = false;
    };
  }, [path, key]);
  return url;
}

/** Your own photo (any role): fetched again whenever you upload a new one. */
export function useOwnPhoto(version: number | null | undefined): string | null {
  return usePrivatePhoto(version ? "/api/auth/me/photo/" : null, version ?? null);
}

/** A patient's photo for the doctors and hospital accounts who look the patient up (null when there is none). */
export function usePatientPhoto(patientId: string | null | undefined): string | null {
  return usePrivatePhoto(patientId ? `/api/records/patients/${encodeURIComponent(patientId)}/photo/` : null);
}
