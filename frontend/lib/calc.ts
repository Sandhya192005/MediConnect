/**
 * The calculator's arithmetic (owner request 2026-12-22). A small hand-written parser, never `eval`, so typed text
 * can only ever be arithmetic. Grammar:
 *   expr   = term (("+" | "-") term)*
 *   term   = factor (("*" | "/") factor)*
 *   factor = ("-" | "+") factor | number "%"? | "(" expr ")" "%"?
 * "%" works like a shop calculator: after + or - it is a percentage of the left side (1000 + 18% = 1180,
 * 500 - 10% = 450); anywhere else it divides by 100 (50% × 200 = 100).
 */

type Tok = { t: "num"; v: number } | { t: "op"; v: string };

function tokenize(src: string): Tok[] {
  const s = src.replace(/×/g, "*").replace(/÷/g, "/").replace(/−/g, "-").replace(/,/g, "");
  const out: Tok[] = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === " ") { i++; continue; }
    if (/[0-9.]/.test(c)) {
      let j = i;
      while (j < s.length && /[0-9.]/.test(s[j])) j++;
      const text = s.slice(i, j);
      if ((text.match(/\./g) ?? []).length > 1 || text === ".") throw new Error("Check the number " + text);
      out.push({ t: "num", v: parseFloat(text) });
      i = j;
      continue;
    }
    if ("+-*/()%".includes(c)) { out.push({ t: "op", v: c }); i++; continue; }
    throw new Error(`"${c}" isn't something the calculator understands`);
  }
  return out;
}

/** Evaluates an expression. Throws an Error with a plain message when it isn't valid. */
export function evaluate(src: string): number {
  const toks = tokenize(src);
  let p = 0;
  const peek = () => toks[p];
  const isOp = (v: string) => peek()?.t === "op" && peek()!.v === v;

  // Returns the value and whether it ended with "%" (so + and - can treat it as a percentage of the left side).
  function factor(): { v: number; pct: boolean } {
    if (isOp("-")) { p++; const f = factor(); return { v: -f.v, pct: f.pct }; }
    if (isOp("+")) { p++; return factor(); }
    let v: number;
    const tok = peek();
    if (tok?.t === "num") { p++; v = tok.v; }
    else if (isOp("(")) {
      p++;
      v = expr();
      if (!isOp(")")) throw new Error("A bracket is not closed");
      p++;
    } else throw new Error("The sum is not complete");
    if (isOp("%")) { p++; return { v, pct: true }; }
    return { v, pct: false };
  }

  function term(): { v: number; pct: boolean } {
    let left = factor();
    while (isOp("*") || isOp("/")) {
      const op = (toks[p++] as { v: string }).v;
      const right = factor();
      const a = left.pct ? left.v / 100 : left.v;
      const b = right.pct ? right.v / 100 : right.v;
      if (op === "/" && b === 0) throw new Error("Can't divide by zero");
      left = { v: op === "*" ? a * b : a / b, pct: false };
    }
    return left;
  }

  function expr(): number {
    const first = term();
    let v = first.pct ? first.v / 100 : first.v;
    while (isOp("+") || isOp("-")) {
      const op = (toks[p++] as { v: string }).v;
      const right = term();
      const b = right.pct ? (v * right.v) / 100 : right.v; // 1000 + 18% → 1000 + 180
      v = op === "+" ? v + b : v - b;
    }
    return v;
  }

  if (toks.length === 0) throw new Error("Type a sum first");
  const v = expr();
  if (p < toks.length) throw new Error(isOp(")") ? "There is an extra closing bracket" : "The sum is not complete");
  if (!Number.isFinite(v)) throw new Error("The answer is too large");
  return Math.round(v * 1e10) / 1e10; // hide floating-point dust: 0.1 + 0.2 = 0.3
}

/** 123456.5 → "1,23,456.5" (Indian grouping, up to 10 decimals). */
export function formatNumber(v: number): string {
  return v.toLocaleString("en-IN", { maximumFractionDigits: 10 });
}
