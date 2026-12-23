"use client";

import Icon from "./Icons";

/**
 * Search for a list already on the page (no server call): a magnifier and a clear (✕) button; Esc clears it.
 * `label` names it for screen readers and tests. (SearchBox.tsx is the doctor search with suggestions.)
 */
export default function ListSearch({ value, onChange, label, placeholder }: {
  value: string; onChange: (v: string) => void; label: string; placeholder: string;
}) {
  return (
    <div className="relative">
      <Icon name="search" className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
      <input type="search" className="input rounded-xl py-2.5 pl-10 pr-10" aria-label={label} placeholder={placeholder}
             value={value} onChange={(e) => onChange(e.target.value)} onKeyDown={(e) => e.key === "Escape" && onChange("")} />
      {value && (
        <button type="button" onClick={() => onChange("")} aria-label="Clear search"
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600">
          <Icon name="close" className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}
