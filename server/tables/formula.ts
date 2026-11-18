import type { Expr } from "./contracts";

const functions: Record<string, string> = { SUM: "sum", SUMIF: "sumif", SUMIFS: "sumifs",
  COUNT: "count", COUNTIFS: "countifs", ROUND: "round", ABS: "abs", IF: "if", IFERROR: "iferror",
  AND: "and", OR: "or", N: "n", DATE: "date", YEAR: "year", MONTH: "month", SUMPRODUCT: "sumproduct" };
const operators: Record<string, [number, string]> = { "=": [1, "eq"], "<>": [1, "ne"], ">": [1, "gt"],
  "<": [1, "lt"], ">=": [1, "ge"], "<=": [1, "le"], "+": [2, "add"], "-": [2, "sub"], "*": [3, "mul"], "/": [3, "div"] };

/** A restricted formula parser, NOT JavaScript/SQL. Unknown Excel constructs stay unsupported. */
export function parseFormula(source: string, currentSheet: string, sheetIds: Record<string, string>): Expr {
  if (source.length > 8192 || /\[|\]|https?:|file:|\\|@/i.test(source)) throw new Error("UNSUPPORTED_FORMULA");
  const tokens: string[] = [];
  const re = new RegExp(String.raw`\s*("(?:[^"]|"")*"|'(?:[^']|'')*'|(?:\d+(?:\.\d*)?|\.\d+)|\$?[A-Za-z_А-Яа-я][A-Za-z_А-Яа-я0-9.$]*|<>|<=|>=|[!():,+*/%=<>-])`, "gy");
  const text = source.replace(/^=/, "").trim();
  let offset = 0;
  while (offset < text.length) {
    re.lastIndex = offset;
    const m = re.exec(text);
    if (!m || tokens.length > 1000) throw new Error("UNSUPPORTED_FORMULA");
    tokens.push(m[1]); offset = re.lastIndex;
  }
  let pos = 0, depth = 0;
  const peek = () => tokens[pos], take = () => tokens[pos++];
  const expect = (s: string) => { if (take() !== s) throw new Error("UNSUPPORTED_FORMULA"); };
  const literal = (value: string | number | boolean): Expr => ({ op: "value", value });
  const reference = (name: string, sheet: string): Expr => {
    const coord = name.replace(/\$/g, "").toUpperCase();
    const m = /^([A-Z]{1,2})([1-9]\d{0,4})$/.exec(coord);
    if (!m) throw new Error("UNSUPPORTED_FORMULA");
    if (peek() === ":") {
      take();
      const to = take()?.replace(/\$/g, "").toUpperCase();
      if (!/^[A-Z]{1,2}[1-9]\d{0,4}$/.test(to ?? "")) throw new Error("UNSUPPORTED_FORMULA");
      return { op: "range", sheet, from: coord, to };
    }
    return { op: "cell", sheet, row: `r${m[2]}`, column: m[1] };
  };
  const atom = (): Expr => {
    if (++depth > 50) throw new Error("FORMULA_DEPTH_LIMIT");
    try {
      const t = take();
      if (!t) throw new Error("UNSUPPORTED_FORMULA");
      if (t === "-") return { op: "sub", args: [literal(0), atom()] };
      if (t === "+") return atom();
      if (t === "(") { const v = expression(0); expect(")"); return v; }
      if (t.startsWith('"')) return literal(t.slice(1, -1).replace(/""/g, '"'));
      if (/^(?:\d|\.)/.test(t)) return literal(t);
      if (t.toUpperCase() === "TRUE" || t.toUpperCase() === "FALSE") return literal(t.toUpperCase() === "TRUE");
      if (peek() === "(") {
        const op = functions[t.toUpperCase()];
        if (!op) throw new Error("UNSUPPORTED_FORMULA");
        take(); const args: Expr[] = [];
        if (peek() !== ")") do {
          if (args.length >= 100) throw new Error("UNSUPPORTED_FORMULA");
          args.push(expression(0));
          if (peek() !== ",") break;
          take();
        } while (true);
        expect(")"); return { op, args };
      }
      if (peek() === "!") {
        take();
        const name = t.startsWith("'") ? t.slice(1, -1).replace(/''/g, "'") : t;
        const sheet = sheetIds[name];
        if (!sheet) throw new Error("UNSUPPORTED_FORMULA");
        return reference(take(), sheet);
      }
      return reference(t, currentSheet);
    } finally { depth--; }
  };
  const expression = (minimum: number): Expr => {
    let left = atom();
    if (peek() === "%") { take(); left = { op: "div", args: [left, literal(100)] }; }
    while (operators[peek()] && operators[peek()][0] >= minimum) {
      const [prec, op] = operators[take()];
      left = { op, args: [left, expression(prec + 1)] };
    }
    return left;
  };
  const result = expression(0);
  if (pos !== tokens.length) throw new Error("UNSUPPORTED_FORMULA");
  return result;
}
