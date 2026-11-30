import Icon from "./Icons";

/** "A-3-2" as a small badge (or "No place" in grey). */
export default function PlaceBadge({ place }: { place: string }) {
  return place ? (
    <span className="inline-flex items-center gap-1 rounded-md bg-teal-50 px-2 py-0.5 font-mono text-xs font-[650] text-teal-700" title="Rack-row-column">
      <Icon name="pin" className="h-3 w-3" /> {place}
    </span>
  ) : (
    <span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs text-slate-500">No place</span>
  );
}
