"use client";

/**
 * Notifications open the exact item (owner request 2026-12-17, phase 2): a notification's link may end in
 * "#<kind>-<id>" (e.g. /patient/appointments#appointment-12). The list page gives that item the same `id`,
 * and `useHighlight` scrolls to it and outlines it for a few seconds.
 *
 * Why not just the browser's own #hash scrolling? The lists load after the page (from the API), so the item
 * doesn't exist yet when the browser looks for it; and Next.js doesn't tell a page when only the hash changes.
 * So the notification bell also hands the target over directly (`highlightNext`).
 */
import { useEffect, useRef, useState } from "react";

const EVENT = "mediconnect:highlight";
// Set by the bell just before it navigates; the next page's hook picks it up (only within a few seconds,
// so an old click never highlights something later).
let pending = { hash: "", at: 0 };

/** Called by the notification bell with the link it is about to open. */
export function highlightNext(link: string) {
  const hash = link.split("#")[1] ?? "";
  pending = { hash, at: Date.now() };
  if (hash) window.dispatchEvent(new CustomEvent(EVENT, { detail: hash })); // the page is already open
}

/**
 * The "#<kind>-<id>" target for this page (e.g. "appointment-12"), or "". Pass the loaded list as `ready`:
 * once it is there, the item with that id is scrolled into view and outlined. Opening the same notification
 * again highlights it again.
 */
export function useHighlight(ready: unknown): string {
  const [target, setTarget] = useState({ id: "", n: 0 });
  const done = useRef(-1);

  useEffect(() => {
    // Not cleared here: a page may have several lists (each with its own hook); only one has the item.
    const fresh = Date.now() - pending.at < 5000 ? pending.hash : "";
    const first = fresh || window.location.hash.slice(1);
    if (first) setTarget((t) => ({ id: first, n: t.n + 1 }));
    const onEvent = (e: Event) => {
      setTarget((t) => ({ id: String((e as CustomEvent).detail ?? ""), n: t.n + 1 }));
    };
    const onHash = () => setTarget((t) => ({ id: window.location.hash.slice(1), n: t.n + 1 }));
    window.addEventListener(EVENT, onEvent);
    window.addEventListener("hashchange", onHash);
    return () => {
      window.removeEventListener(EVENT, onEvent);
      window.removeEventListener("hashchange", onHash);
    };
  }, []);

  useEffect(() => {
    if (!target.id || !ready || done.current === target.n) return;
    const el = document.getElementById(target.id);
    if (!el) return; // not in this list (yet): the page may switch tabs and render again
    done.current = target.n;
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    el.classList.add("highlight-flash");
    // Not cleared on re-render: a live reload of the list must not leave the outline on for good.
    window.setTimeout(() => el.classList.remove("highlight-flash"), 4000);
  }, [target, ready]);

  return target.id;
}
