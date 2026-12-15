"use client";

import { useCallback, useEffect, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import {
  fmtDate,
  fmtMoney,
  isoDate,
  MEDICINE_FORMS,
  type FoundMedicine,
  type Medicine,
  type PharmacyDashboard,
  type Rack,
  type RackGrid,
  type StockBatch,
} from "@/lib/types";
import { EmptyState, IconTile, Panel, SkeletonRows, StatCard } from "./DashboardShell";
import Icon from "./Icons";
import PageHeader from "./PageHeader";
import PlaceBadge from "./PlaceBadge";
import { PharmacySalesCards } from "./PharmacySales";
import RoleGuard from "./RoleGuard";

/**
 * A pharmacy's medicines, shelves and stock (owner request 2026-11-30, lab & pharmacy Step 6).
 * Places are written rack-row-column, e.g. "A-3-2" = rack A, 3rd row from the top, 2nd box from the left.
 */

const label = "block text-sm font-medium text-slate-700";

/* ---------- Medicines ---------- */

type Show = "" | "low" | "expiring" | "expired" | "no_place" | "off";
const SHOW: [Show, string][] = [["", "All"], ["low", "Low stock"], ["expiring", "Expiring in 30 days"], ["expired", "Expired stock"], ["no_place", "No place yet"], ["off", "Not stocked"]];

export function PharmacyMedicinesPage() {
  const [show, setShow] = useState<Show>("");
  const [q, setQ] = useState("");
  const [meds, setMeds] = useState<Medicine[] | null>(null);
  const [racks, setRacks] = useState<Rack[]>([]);
  const [editing, setEditing] = useState<Medicine | "new" | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [error, setError] = useState("");

  // /pharmacy/medicines?show=low (from the dashboard) opens with that filter.
  useEffect(() => {
    const v = new URLSearchParams(window.location.search).get("show") as Show | null;
    if (v && SHOW.some(([k]) => k === v)) setShow(v);
  }, []);

  const load = useCallback(() => {
    const p = new URLSearchParams({ ...(show && { show }), ...(q.trim() && { q: q.trim() }) });
    api<Medicine[]>(`/api/pharmacy/medicines/?${p}`).then(setMeds).catch((e) => setError(errorMessage(e)));
  }, [show, q]);
  useEffect(() => {
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [load]);
  useEffect(() => {
    api<Rack[]>("/api/pharmacy/racks/").then(setRacks).catch(() => {});
  }, []);

  return (
    <RoleGuard role="pharmacy">
      <PageHeader icon="pill" title="Medicines" subtitle="Your medicine list, stock by batch and expiry, and where each one sits on the shelves.">
        <button onClick={() => setEditing("new")} className="btn-solid rounded-xl px-4 py-2.5"><Icon name="pill" className="h-4 w-4" /> Add medicine</button>
      </PageHeader>
      <div className="mt-6 space-y-6">
        {error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>}
        {editing && (
          <MedicineForm med={editing === "new" ? null : editing} racks={racks}
                        onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load(); }} />
        )}
        <Panel title={`Medicines${meds ? ` (${meds.length})` : ""}`}>
          <div className="mb-4 space-y-3">
            <input className="input rounded-xl py-2" placeholder="Search by brand, generic name or maker (e.g. paracetamol)" aria-label="Search medicines"
                   value={q} onChange={(e) => setQ(e.target.value)} />
            <div role="group" aria-label="Show" className="flex flex-wrap gap-2">
              {SHOW.map(([v, l]) => (
                <button key={v || "all"} onClick={() => setShow(v)} aria-pressed={show === v} className={show === v ? "chip-active" : "chip"}>{l}</button>
              ))}
            </div>
          </div>
          {meds === null ? <SkeletonRows rows={4} /> : meds.length === 0 ? (
            <EmptyState icon="pill" title={q || show ? "No medicines match" : "No medicines yet"} text='Use "Add medicine", then receive its first batch of stock.' />
          ) : (
            <ul className="divide-y divide-slate-100">
              {meds.map((m) => (
                <li key={m.id} aria-label={m.brand_name} className="py-3 first:pt-0 last:pb-0">
                  <div className="flex flex-col gap-2 md:flex-row md:items-center">
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      <IconTile icon="pill" tone={m.is_active ? (m.low_stock ? "orange" : "teal") : "blue"} size="sm" />
                      <div className="min-w-0">
                        <p className="truncate text-sm font-[650] text-[#00295c]">
                          {m.brand_name} {m.strength && <span className="font-normal text-slate-500">{m.strength}</span>}
                          {m.prescription_required && <span className="ml-2 rounded-full bg-indigo-50 px-1.5 py-0.5 text-[10px] font-[650] text-indigo-700" title="Sold only against a prescription">Rx</span>}
                          {!m.is_active && <span className="ml-2 rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500">Not stocked</span>}
                        </p>
                        <p className="truncate text-xs text-slate-500">{[m.generic_name, m.form_label, m.manufacturer].filter(Boolean).join(" · ")}</p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-3 text-xs">
                      <PlaceBadge place={m.place} />
                      <span className={`font-[650] ${m.low_stock ? "text-amber-800" : "text-[#00295c]"}`} data-testid="stock">
                        {m.stock} {m.unit}{m.stock === 1 ? "" : "s"}{m.low_stock && " · low"}
                      </span>
                      {m.next_expiry && <span className="text-slate-500">exp {fmtDate(m.next_expiry)}</span>}
                      {m.expired_stock > 0 && <span className="rounded-full bg-rose-50 px-1.5 py-0.5 font-[650] text-rose-700">{m.expired_stock} expired</span>}
                      <span className="text-slate-500">{fmtMoney(m.sale_price)}</span>
                      <button onClick={() => setOpen(open === m.id ? null : m.id)} aria-expanded={open === m.id} className="btn-outline px-3 py-1.5" aria-label={`Stock of ${m.brand_name}`}>
                        {open === m.id ? "Close" : "Stock"}
                      </button>
                      <button onClick={() => setEditing(m)} className="btn-outline px-3 py-1.5" aria-label={`Edit ${m.brand_name}`}>Edit</button>
                    </div>
                  </div>
                  {open === m.id && <Batches med={m} onChange={load} />}
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </RoleGuard>
  );
}

function MedicineForm({ med, racks, onClose, onSaved }: { med: Medicine | null; racks: Rack[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({
    brand_name: med?.brand_name ?? "", generic_name: med?.generic_name ?? "", strength: med?.strength ?? "",
    form: med?.form ?? "tablet", manufacturer: med?.manufacturer ?? "", unit: med?.unit ?? "tablet",
    prescription_required: med?.prescription_required ?? false, reorder_level: String(med?.reorder_level ?? 10),
    sale_price: med ? String(Number(med.sale_price)) : "", is_active: med?.is_active ?? true,
    rack: med?.rack ? String(med.rack) : "", shelf_row: med?.shelf_row ? String(med.shelf_row) : "", shelf_column: med?.shelf_column ? String(med.shelf_column) : "",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  const rack = racks.find((r) => String(r.id) === f.rack);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const body = { ...f, rack: f.rack ? Number(f.rack) : null, shelf_row: f.rack ? Number(f.shelf_row) || null : null,
                   shelf_column: f.rack ? Number(f.shelf_column) || null : null, reorder_level: Number(f.reorder_level) || 0 };
    try {
      await api(med ? `/api/pharmacy/medicines/${med.id}/` : "/api/pharmacy/medicines/", { method: med ? "PATCH" : "POST", body: JSON.stringify(body) });
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} aria-label={med ? `Edit ${med.brand_name}` : "Add medicine"} className="dash-card grid gap-4 p-5 sm:grid-cols-3">
      <p className="text-base font-[650] text-[#00295c] sm:col-span-3">{med ? `Edit ${med.brand_name}` : "Add medicine"}</p>
      <label className={label}>Brand name<input className="input mt-1" required maxLength={120} placeholder="e.g. Dolo 650" value={f.brand_name} onChange={set("brand_name")} /></label>
      <label className={label}>Generic name<input className="input mt-1" maxLength={160} placeholder="e.g. Paracetamol" value={f.generic_name} onChange={set("generic_name")} /></label>
      <label className={label}>Strength<input className="input mt-1" maxLength={40} placeholder="e.g. 650 mg" value={f.strength} onChange={set("strength")} /></label>
      <label className={label}>Form
        <select className="input mt-1" value={f.form} onChange={set("form")}>{MEDICINE_FORMS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
      </label>
      <label className={label}>Maker <span className="font-normal text-slate-400">(optional)</span><input className="input mt-1" maxLength={120} value={f.manufacturer} onChange={set("manufacturer")} /></label>
      <label className={label}>One unit of stock is a<input className="input mt-1" maxLength={20} placeholder="tablet, strip, bottle…" value={f.unit} onChange={set("unit")} /></label>
      <label className={label}>Price per unit (₹)<input className="input mt-1" type="number" required min={0} step="0.01" value={f.sale_price} onChange={set("sale_price")} /></label>
      <label className={label}>Warn when stock is at<input className="input mt-1" type="number" min={0} value={f.reorder_level} onChange={set("reorder_level")} /></label>
      <div className="flex flex-col justify-end gap-2 text-sm text-slate-700">
        <label className="flex items-center gap-2"><input type="checkbox" className="h-4 w-4 accent-teal-600" checked={f.prescription_required} onChange={(e) => setF({ ...f, prescription_required: e.target.checked })} /> Needs a prescription</label>
        <label className="flex items-center gap-2"><input type="checkbox" className="h-4 w-4 accent-teal-600" checked={f.is_active} onChange={(e) => setF({ ...f, is_active: e.target.checked })} /> Stocked</label>
      </div>
      <fieldset className="grid gap-3 rounded-xl bg-slate-50 p-4 sm:col-span-3 sm:grid-cols-3">
        <legend className="sr-only">Place on the shelves</legend>
        <p className="text-sm font-[650] text-[#00295c] sm:col-span-3">Place on the shelves <span className="font-normal text-slate-400">(rows from the top, columns from the left)</span></p>
        <label className={label}>Rack
          <select className="input mt-1" value={f.rack} onChange={set("rack")}>
            <option value="">No place yet</option>
            {racks.map((r) => <option key={r.id} value={r.id}>Rack {r.name}</option>)}
          </select>
        </label>
        {rack && (
          <>
            <label className={label}>Row
              <select className="input mt-1" required value={f.shelf_row} onChange={set("shelf_row")}>
                <option value="" disabled>Choose</option>
                {Array.from({ length: rack.rows }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}
              </select>
            </label>
            <label className={label}>Column
              <select className="input mt-1" required value={f.shelf_column} onChange={set("shelf_column")}>
                <option value="" disabled>Choose</option>
                {Array.from({ length: rack.columns }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}
              </select>
            </label>
          </>
        )}
        {racks.length === 0 && <p className="text-xs text-slate-500 sm:col-span-2">Add racks on the Shelves page first.</p>}
      </fieldset>
      {error && <p role="alert" className="text-sm text-red-600 sm:col-span-3">{error}</p>}
      <div className="flex gap-2 sm:col-span-3">
        <button className="btn-solid rounded-xl px-5 py-2.5" disabled={busy}>{busy ? "Saving…" : med ? "Save changes" : "Add medicine"}</button>
        <button type="button" onClick={onClose} className="btn-ghost px-4 py-2.5">Cancel</button>
      </div>
    </form>
  );
}

function Batches({ med, onChange }: { med: Medicine; onChange: () => void }) {
  const [batches, setBatches] = useState<StockBatch[] | null>(null);
  const [f, setF] = useState({ batch_no: "", expiry_date: "", received_quantity: "", purchase_price: "", supplier: "", received_on: isoDate(new Date()) });
  const rcv = "block text-xs font-medium text-slate-700";
  const hint = "mt-1 block text-[11px] font-normal text-slate-500";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const load = useCallback(() => {
    api<StockBatch[]>(`/api/pharmacy/medicines/${med.id}/batches/`).then(setBatches).catch((e) => setError(errorMessage(e)));
  }, [med.id]);
  useEffect(load, [load]);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });

  async function receive(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api(`/api/pharmacy/medicines/${med.id}/batches/`, { method: "POST", body: JSON.stringify({ ...f, purchase_price: f.purchase_price || null }) });
      setF({ ...f, batch_no: "", expiry_date: "", received_quantity: "", purchase_price: "" });
      load();
      onChange();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function fix(b: StockBatch, quantity: number) {
    setError("");
    try {
      await api(`/api/pharmacy/batches/${b.id}/`, { method: "PATCH", body: JSON.stringify({ quantity }) });
      load();
      onChange();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <div className="mt-3 space-y-4 rounded-xl bg-slate-50 p-4">
      {batches === null ? <SkeletonRows rows={2} /> : batches.length === 0 ? (
        <p className="text-sm text-slate-500">No stock yet. Receive the first batch below.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[34rem] text-left text-sm">
            <thead className="text-xs text-slate-400">
              <tr><th className="py-1 font-medium">Batch</th><th className="font-medium">Expiry</th><th className="font-medium">Units left</th><th className="font-medium">Received</th><th className="font-medium">Supplier</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-200/70">
              {batches.map((b) => (
                <tr key={b.id} aria-label={`Batch ${b.batch_no}`}>
                  <td className="py-1.5 font-mono text-xs text-[#00295c]">{b.batch_no}</td>
                  <td className={b.expired ? "font-[650] text-rose-700" : "text-slate-600"}>{fmtDate(b.expiry_date)}{b.expired && " · expired"}</td>
                  <td>
                    <input className="input w-24 py-1" type="number" min={0} max={b.received_quantity} defaultValue={b.quantity} aria-label={`Units left in ${b.batch_no}`}
                           onBlur={(e) => Number(e.target.value) !== b.quantity && fix(b, Number(e.target.value))} />
                  </td>
                  <td className="text-slate-600">{b.received_quantity} on {fmtDate(b.received_on)}</td>
                  <td className="text-slate-600">{b.supplier || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-1 text-xs text-slate-400">Correct a count by typing the units really left (for example after a stock check). Sales take stock off automatically, from the batch that expires first.</p>
        </div>
      )}
      <form onSubmit={receive} aria-label={`Receive stock of ${med.brand_name}`} className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <p className="text-sm font-[650] text-[#00295c] sm:col-span-3 lg:col-span-6">
          Receive stock<span className="font-normal text-slate-500">: a new delivery of {med.brand_name}. Copy the details from the box.</span>
        </p>
        {/* Visible names over every box (owner request 2026-12-15): the box prints MFG and EXP dates; staff must copy EXP. */}
        <label className={rcv}>Batch no.
          <input className="input mt-1 py-2" required maxLength={40} placeholder="e.g. DG-2612-01" aria-label="Batch number" value={f.batch_no} onChange={set("batch_no")} />
          <span className={hint}>&quot;B.No.&quot; on the box</span>
        </label>
        <label className={rcv}>Expiry date
          <input className="input mt-1 py-2" required type="date" aria-label="Expiry date" value={f.expiry_date} onChange={set("expiry_date")} />
          <span className={hint}>The <b>EXP</b> date on the box, not MFG</span>
        </label>
        <label className={rcv}>Units received
          <input className="input mt-1 py-2" required type="number" min={1} placeholder={`${med.unit}s`} aria-label="Units received" value={f.received_quantity} onChange={set("received_quantity")} />
          <span className={hint}>How many {med.unit}s came</span>
        </label>
        <label className={rcv}>Cost per unit ₹ <span className="font-normal text-slate-400">(optional)</span>
          <input className="input mt-1 py-2" type="number" min={0} step="0.01" aria-label="Cost per unit" value={f.purchase_price} onChange={set("purchase_price")} />
          <span className={hint}>What you paid for one {med.unit}</span>
        </label>
        <label className={rcv}>Supplier <span className="font-normal text-slate-400">(optional)</span>
          <input className="input mt-1 py-2" maxLength={120} aria-label="Supplier" value={f.supplier} onChange={set("supplier")} />
          <span className={hint}>Who delivered it</span>
        </label>
        <div className="flex items-start pt-6">
          <button className="btn-solid px-4 py-2 text-sm" disabled={busy}>{busy ? "Saving…" : "Add batch"}</button>
        </div>
      </form>
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
    </div>
  );
}

/* ---------- Shelves ---------- */

export function PharmacyShelvesPage() {
  const [racks, setRacks] = useState<Rack[] | null>(null);
  const [current, setCurrent] = useState<number | null>(null);
  const [grid, setGrid] = useState<RackGrid | null>(null);
  const [adding, setAdding] = useState(false);
  const [q, setQ] = useState("");
  const [found, setFound] = useState<FoundMedicine[]>([]);
  const [lit, setLit] = useState<{ row: number; column: number } | null>(null);
  const [cell, setCell] = useState<RackGrid["cells"][number] | null>(null);
  const [error, setError] = useState("");

  const loadRacks = useCallback(() => {
    api<Rack[]>("/api/pharmacy/racks/").then((r) => {
      setRacks(r);
      setCurrent((c) => c ?? r[0]?.id ?? null);
    }).catch((e) => setError(errorMessage(e)));
  }, []);
  useEffect(loadRacks, [loadRacks]);
  useEffect(() => {
    if (current === null) return setGrid(null);
    api<RackGrid>(`/api/pharmacy/racks/${current}/grid/`).then(setGrid).catch((e) => setError(errorMessage(e)));
  }, [current, racks]);
  useEffect(() => {
    const t = setTimeout(() => {
      if (q.trim().length < 2) return setFound([]);
      api<FoundMedicine[]>(`/api/pharmacy/find/?q=${encodeURIComponent(q.trim())}`).then(setFound).catch(() => setFound([]));
    }, 250);
    return () => clearTimeout(t);
  }, [q]);

  function goTo(m: FoundMedicine) {
    if (!m.rack || !m.row || !m.column) return;
    setCurrent(m.rack);
    setLit({ row: m.row, column: m.column });
    setCell(null);
  }

  return (
    <RoleGuard role="pharmacy">
      <PageHeader icon="grid" title="Shelves" subtitle="Your racks, box by box. Search a medicine to light up the box it sits in.">
        <button onClick={() => setAdding(true)} className="btn-solid rounded-xl px-4 py-2.5"><Icon name="grid" className="h-4 w-4" /> Add rack</button>
      </PageHeader>
      <div className="mt-6 space-y-6">
        {error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>}
        {adding && <RackForm onClose={() => setAdding(false)} onSaved={(id) => { setAdding(false); setCurrent(id); loadRacks(); }} />}

        <Panel title="Find a Medicine on the shelves">
          <input className="input rounded-xl py-2" placeholder="Type a brand or generic name, e.g. dolo or paracetamol" aria-label="Find a Medicine"
                 value={q} onChange={(e) => setQ(e.target.value)} />
          {found.length > 0 && (
            <ul className="mt-3 divide-y divide-slate-100" aria-label="Found">
              {found.map((m) => (
                <li key={m.id} className="flex flex-wrap items-center gap-3 py-2">
                  <span className="min-w-0 flex-1 text-sm">
                    <span className="font-[650] text-[#00295c]">{m.name}</span>
                    <span className="text-slate-500"> · {m.generic_name || m.form} · {m.stock} {m.unit}s{!m.active && " · not stocked"}</span>
                  </span>
                  <PlaceBadge place={m.place} />
                  {m.place && <button onClick={() => goTo(m)} className="btn-outline px-3 py-1 text-xs" aria-label={`Show ${m.name} on the rack`}>Show on rack</button>}
                </li>
              ))}
            </ul>
          )}
          {q.trim().length >= 2 && found.length === 0 && <p className="mt-3 text-sm text-slate-500">No medicine matches.</p>}
        </Panel>

        {racks === null ? <SkeletonRows rows={3} /> : racks.length === 0 ? (
          <EmptyState icon="grid" title="No racks yet" text='Use "Add rack": give it a name (e.g. A) and how many rows and columns of boxes it has.' />
        ) : (
          <Panel title={grid ? `Rack ${grid.rack.name} · ${grid.rack.rows} rows × ${grid.rack.columns} columns` : "Rack"}>
            <div role="group" aria-label="Rack" className="mb-4 flex flex-wrap gap-2">
              {racks.map((r) => (
                <button key={r.id} onClick={() => { setCurrent(r.id); setLit(null); setCell(null); }} aria-pressed={current === r.id}
                        className={current === r.id ? "chip-active" : "chip"}>Rack {r.name} ({r.medicine_count})</button>
              ))}
            </div>
            {grid && (
              <div className="overflow-x-auto">
                <div className="inline-grid gap-1.5" style={{ gridTemplateColumns: `2rem repeat(${grid.rack.columns}, minmax(5.5rem, 1fr))` }}
                     role="grid" aria-label={`Rack ${grid.rack.name}`}>
                  <span />
                  {Array.from({ length: grid.rack.columns }, (_, c) => <span key={c} className="text-center text-xs text-slate-400">{c + 1}</span>)}
                  {Array.from({ length: grid.rack.rows }, (_, r) => (
                    <div key={r} role="row" className="contents">
                      <span className="flex items-center justify-center text-xs text-slate-400">{r + 1}</span>
                      {grid.cells.filter((x) => x.row === r + 1).map((x) => {
                        const on = lit?.row === x.row && lit?.column === x.column;
                        const low = x.medicines.some((m) => m.low);
                        return (
                          <button key={x.column} role="gridcell" onClick={() => setCell(x)} aria-label={`Row ${x.row}, column ${x.column}: ${x.medicines.length} medicines`}
                                  data-lit={on || undefined}
                                  className={`min-h-[4rem] rounded-lg border p-1.5 text-left text-[11px] leading-tight transition ${
                                    on ? "border-amber-500 bg-amber-50 ring-2 ring-amber-400" : x.medicines.length ? "border-teal-200 bg-teal-50/60 hover:bg-teal-50" : "border-dashed border-slate-200 bg-white"}`}>
                            {x.medicines.slice(0, 2).map((m) => <span key={m.id} className="block truncate text-[#00295c]">{m.name}</span>)}
                            {x.medicines.length > 2 && <span className="block text-slate-500">+{x.medicines.length - 2} more</span>}
                            {low && <span className="mt-0.5 block font-[650] text-amber-800">Low stock</span>}
                          </button>
                        );
                      })}
                    </div>
                  ))}
                </div>
              </div>
            )}
            {cell && grid && (
              <div className="mt-4 rounded-xl bg-slate-50 p-4" aria-label="Box">
                <p className="text-sm font-[650] text-[#00295c]">Box {grid.rack.name}-{cell.row}-{cell.column}</p>
                {cell.medicines.length === 0 ? <p className="text-sm text-slate-500">Empty. Give a medicine this place on the Medicines page.</p> : (
                  <ul className="mt-1 text-sm text-slate-700">
                    {cell.medicines.map((m) => <li key={m.id}>{m.name} · {m.stock} in stock{m.low && " · low"}{!m.active && " · not stocked"}</li>)}
                  </ul>
                )}
              </div>
            )}
            {grid && <RackEdit rack={grid.rack} onSaved={loadRacks} onDeleted={() => { setCurrent(null); loadRacks(); }} />}
          </Panel>
        )}
      </div>
    </RoleGuard>
  );
}

function RackForm({ onClose, onSaved }: { onClose: () => void; onSaved: (id: number) => void }) {
  const [f, setF] = useState({ name: "", rows: "5", columns: "6", notes: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const r = await api<Rack>("/api/pharmacy/racks/", { method: "POST", body: JSON.stringify({ ...f, rows: Number(f.rows), columns: Number(f.columns) }) });
      onSaved(r.id);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={save} aria-label="Add rack" className="dash-card grid gap-3 p-5 sm:grid-cols-4">
      <label className={label}>Rack name<input className="input mt-1" required maxLength={20} placeholder="e.g. A" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
      <label className={label}>Rows<input className="input mt-1" type="number" required min={1} max={30} value={f.rows} onChange={(e) => setF({ ...f, rows: e.target.value })} /></label>
      <label className={label}>Columns<input className="input mt-1" type="number" required min={1} max={30} value={f.columns} onChange={(e) => setF({ ...f, columns: e.target.value })} /></label>
      <label className={label}>Note <span className="font-normal text-slate-400">(optional)</span><input className="input mt-1" maxLength={200} placeholder="e.g. Near the counter" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></label>
      {error && <p role="alert" className="text-sm text-red-600 sm:col-span-4">{error}</p>}
      <div className="flex gap-2 sm:col-span-4">
        <button className="btn-solid rounded-xl px-5 py-2.5" disabled={busy}>{busy ? "Saving…" : "Add rack"}</button>
        <button type="button" onClick={onClose} className="btn-ghost px-4 py-2.5">Cancel</button>
      </div>
    </form>
  );
}

function RackEdit({ rack, onSaved, onDeleted }: { rack: Rack; onSaved: () => void; onDeleted: () => void }) {
  const [f, setF] = useState({ rows: String(rack.rows), columns: String(rack.columns) });
  const [error, setError] = useState("");
  useEffect(() => setF({ rows: String(rack.rows), columns: String(rack.columns) }), [rack]);
  async function run(method: "PATCH" | "DELETE") {
    setError("");
    try {
      await api(`/api/pharmacy/racks/${rack.id}/`, { method, ...(method === "PATCH" && { body: JSON.stringify({ rows: Number(f.rows), columns: Number(f.columns) }) }) });
      if (method === "DELETE") onDeleted();
      else onSaved();
    } catch (e) {
      setError(errorMessage(e));
    }
  }
  return (
    <div className="mt-4 flex flex-wrap items-end gap-2 border-t border-slate-100 pt-4 text-sm">
      <label className={label}>Rows<input className="input mt-1 w-20 py-1.5" type="number" min={1} max={30} value={f.rows} onChange={(e) => setF({ ...f, rows: e.target.value })} /></label>
      <label className={label}>Columns<input className="input mt-1 w-20 py-1.5" type="number" min={1} max={30} value={f.columns} onChange={(e) => setF({ ...f, columns: e.target.value })} /></label>
      <button onClick={() => run("PATCH")} className="btn-outline px-3 py-1.5 text-xs">Resize rack</button>
      <button onClick={() => window.confirm(`Delete rack ${rack.name}?`) && run("DELETE")} className="btn border border-red-200 bg-white px-3 py-1.5 text-xs text-red-700 hover:bg-red-50">Delete rack</button>
      {error && <p role="alert" className="w-full text-sm text-red-600">{error}</p>}
    </div>
  );
}

/* ---------- Dashboard ---------- */

export function PharmacyDashboardBlocks() {
  const [d, setD] = useState<PharmacyDashboard | null>(null);
  useEffect(() => {
    api<PharmacyDashboard>("/api/pharmacy/dashboard/").then(setD).catch(() => setD(null));
  }, []);
  if (!d) return <SkeletonRows rows={2} />;
  return (
    <>
    <PharmacySalesCards today={d.sales_today} month={d.sales_month} />
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <StatCard icon="pill" tone="teal" label="Medicines stocked" value={d.medicines}
                detail={d.no_place ? `${d.no_place} without a shelf place` : `On ${d.racks} rack${d.racks === 1 ? "" : "s"}`}
                link={{ href: "/pharmacy/medicines", label: "Open medicines" }} />
      <StatCard icon="activity" tone="orange" label="Low stock" value={d.low_stock} detail={`${d.out_of_stock} out of stock`}
                link={{ href: "/pharmacy/medicines?show=low", label: "See low stock" }} />
      <StatCard icon="clock" tone="indigo" label="Expiring in 30 days" value={`${d.expiring_units} units`} detail={`${d.expiring_batches} batch${d.expiring_batches === 1 ? "" : "es"}`} />
      <StatCard icon="siren" tone="rose" label="Expired stock" value={`${d.expired_units} units`} detail="Take off the shelf; never sold" />
    </div>
    </>
  );
}
