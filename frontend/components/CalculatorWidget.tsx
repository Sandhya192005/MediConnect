"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useAuth } from "@/lib/auth";
import { evaluate, formatNumber } from "@/lib/calc";

/**
 * A floating calculator for doctors, hospitals, labs, pharmacies and the platform admin, and for patients on their bill
 * pages only (owner requests 2026-12-22), next to the chatbot
 * button: bills, fees, salaries, GST and discounts. Buttons or the keyboard; "%" after + or - is a percentage of
 * the left side (1000 + 18% = 1,180). The arithmetic is lib/calc.ts (never eval). Nothing is sent to the server.
 */
const ROLES = new Set(["doctor", "hospital", "lab", "pharmacy", "admin"]); // everywhere for these roles
// Patients get it only on their bills: My Payments and each hospital, lab or pharmacy bill (owner request 2026-12-22).
const PATIENT_BILL_PAGES = /^\/patient\/payments(\/|$)/;

const KEYS: { k: string; label?: string; aria: string; kind?: "op" | "fn" | "eq" }[] = [
  { k: "C", aria: "Clear", kind: "fn" }, { k: "(", aria: "Open bracket", kind: "fn" }, { k: ")", aria: "Close bracket", kind: "fn" }, { k: "÷", aria: "Divide", kind: "op" },
  { k: "7", aria: "7" }, { k: "8", aria: "8" }, { k: "9", aria: "9" }, { k: "×", aria: "Multiply", kind: "op" },
  { k: "4", aria: "4" }, { k: "5", aria: "5" }, { k: "6", aria: "6" }, { k: "−", aria: "Minus", kind: "op" },
  { k: "1", aria: "1" }, { k: "2", aria: "2" }, { k: "3", aria: "3" }, { k: "+", aria: "Plus", kind: "op" },
  { k: "%", aria: "Percent", kind: "fn" }, { k: "0", aria: "0" }, { k: ".", aria: "Decimal point" }, { k: "=", aria: "Equals", kind: "eq" },
];

export default function CalculatorWidget() {
  const { user } = useAuth();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [expr, setExpr] = useState("");
  const [result, setResult] = useState<string>("");
  const [error, setError] = useState("");
  const [history, setHistory] = useState<{ expr: string; result: string }[]>([]);
  const [justDone, setJustDone] = useState(false); // after "=", a digit starts a new sum and an operator continues
  const panelRef = useRef<HTMLElement>(null);

  // One floating panel at a time: opening the chat closes the calculator, and the other way round.
  useEffect(() => {
    const onOther = (e: Event) => { if ((e as CustomEvent<string>).detail !== "calculator") setOpen(false); };
    window.addEventListener("mc-panel-open", onOther);
    return () => window.removeEventListener("mc-panel-open", onOther);
  }, []);
  useEffect(() => {
    if (!open) return;
    window.dispatchEvent(new CustomEvent("mc-panel-open", { detail: "calculator" }));
    panelRef.current?.focus();
  }, [open]);

  const allowed = !!user && (ROLES.has(user.role) || (user.role === "patient" && PATIENT_BILL_PAGES.test(pathname ?? "")));
  // A patient leaving the bill pages: the panel closes, so it doesn't reappear open on the next visit.
  useEffect(() => { if (!allowed) setOpen(false); }, [allowed]);
  if (!allowed) return null;

  function press(k: string) {
    setError("");
    if (k === "C") { setExpr(""); setResult(""); setJustDone(false); return; }
    if (k === "⌫") { setExpr((e) => e.slice(0, -1)); setJustDone(false); return; }
    if (k === "=") {
      if (!expr.trim()) return;
      try {
        const v = formatNumber(evaluate(expr));
        setResult(v);
        setHistory((h) => [{ expr, result: v }, ...h].slice(0, 5));
        setExpr(v.replace(/,/g, ""));
        setJustDone(true);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Check the sum");
      }
      return;
    }
    const isDigit = /[0-9.(]/.test(k);
    setExpr((e) => (justDone && isDigit ? k : e + k));
    if (justDone) setResult("");
    setJustDone(false);
  }

  function onKey(e: React.KeyboardEvent) {
    const map: Record<string, string> = { "*": "×", "/": "÷", "-": "−", Enter: "=", "=": "=", Backspace: "⌫", Escape: "", Delete: "C", c: "C", C: "C" };
    if (e.key === "Escape") { setOpen(false); return; }
    const k = map[e.key] ?? (/^[0-9.+%()]$/.test(e.key) ? e.key : null);
    if (k === null) return;
    e.preventDefault();
    press(k);
  }

  // Live preview while typing (only when the sum is already valid).
  let preview = "";
  if (!justDone && expr && /[+−×÷%]/.test(expr)) {
    try { preview = formatNumber(evaluate(expr)); } catch { preview = ""; }
  }

  return (
    <>
      <button
        onClick={() => setOpen(!open)}
        aria-label={open ? "Close calculator" : "Open calculator"}
        className="fixed bottom-4 right-20 z-40 flex h-14 w-14 items-center justify-center rounded-full border border-slate-200 bg-white text-[#00295c] shadow-lg shadow-slate-900/10 transition hover:scale-105"
      >
        {open ? <span className="text-xl">✕</span> : (
          <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
            <rect x="5" y="3" width="14" height="18" rx="2.5" />
            <rect x="8" y="6" width="8" height="3.5" rx="0.8" />
            <path d="M8.5 13h.01M12 13h.01M15.5 13h.01M8.5 16.5h.01M12 16.5h.01M15.5 16.5h.01" strokeWidth="2.4" />
          </svg>
        )}
      </button>

      {open && (
        <section
          ref={panelRef}
          tabIndex={-1}
          onKeyDown={onKey}
          aria-label="Calculator"
          className="fixed bottom-20 right-4 z-40 w-[min(300px,calc(100vw-2rem))] overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl outline-none"
        >
          <header className="bg-brand-gradient flex items-center justify-between px-4 py-2.5 text-white">
            <p className="font-semibold">Calculator</p>
            <p className="text-xs text-teal-100">Type or tap · 1000 + 18% = 1,180</p>
          </header>
          <div className="border-b border-slate-100 bg-slate-50 px-4 py-3 text-right">
            <p className="min-h-5 break-all text-sm text-slate-500" data-testid="calc-expr">{expr || " "}</p>
            <p className="min-h-9 break-all text-3xl font-[650] text-[#00295c]" data-testid="calc-result" aria-live="polite">
              {result || preview || (expr ? "" : "0")}
            </p>
            {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
          </div>
          <div className="grid grid-cols-4 gap-1.5 p-3">
            {KEYS.map(({ k, aria, kind }) => (
              <button
                key={k}
                type="button"
                onClick={() => press(k)}
                aria-label={aria}
                className={`h-11 rounded-xl text-lg font-[650] transition active:scale-95 ${
                  kind === "eq" ? "bg-[#1f4f9e] text-white hover:bg-[#00295c]"
                    : kind === "op" ? "bg-blue-50 text-[#1f4f9e] hover:bg-blue-100"
                    : kind === "fn" ? "bg-slate-100 text-slate-700 hover:bg-slate-200"
                    : "border border-slate-200 bg-white text-[#00295c] hover:bg-slate-50"}`}
              >
                {k}
              </button>
            ))}
          </div>
          <div className="flex items-center justify-between px-3 pb-3 text-xs">
            <button type="button" onClick={() => press("⌫")} aria-label="Delete last" className="btn-ghost px-3 py-1.5 text-xs">⌫ Delete</button>
            {result && (
              <button type="button" aria-label="Copy result" className="btn-ghost px-3 py-1.5 text-xs"
                      onClick={() => navigator.clipboard?.writeText(result.replace(/,/g, "")).catch(() => {})}>
                Copy result
              </button>
            )}
          </div>
          {history.length > 0 && (
            <ul aria-label="Recent sums" className="max-h-28 overflow-y-auto border-t border-slate-100 px-4 py-2 text-xs text-slate-500">
              {history.map((h, i) => (
                <li key={i} className="flex justify-between gap-3 py-0.5">
                  <span className="truncate">{h.expr}</span>
                  <button type="button" className="font-[650] text-[#1f4f9e] hover:underline" aria-label={`Use ${h.result}`}
                          onClick={() => { setExpr(h.result.replace(/,/g, "")); setResult(""); setJustDone(true); }}>
                    = {h.result}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </>
  );
}
