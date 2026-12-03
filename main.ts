// Tiny spreadsheet evaluator: the whole SPEC.md formula subset (make.fun).
// One program, Node 22, stdlib only. Reads /input/<id>/workbook.txt, writes
// /output/<id>/values.txt. Deterministic, no clock, no network.
// Local run: MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const ERR = ['#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#N/A', '#NUM!', '#CIRC!'];
const E = Object.fromEntries(ERR.map((c) => [c, { e: c }]));
const isErr = (v) => v !== null && typeof v === 'object' && typeof v.e === 'string';
const fail = (c) => E[c];
const fin = (x) => (Number.isFinite(x) ? x : fail('#NUM!'));
const fl = Math.floor;
const tr = Math.trunc;

// ------------------------------------------------------------ tokenizer
// number | string ("..." with "" escape) | ref-or-range ($-marks allowed) |
// word | two-char op | one-char op. A ref followed by a letter, digit,
// underscore, dot or ( is not a ref (it is a word, e.g. a function name).
const TOK = /\s*(?:(\d+(?:\.\d+)?)|("(?:[^"]|"")*")|(\$?[A-Z]\$?[1-9]\d{0,2}(?::\$?[A-Z]\$?[1-9]\d{0,2})?)(?![A-Za-z0-9_.(])|([A-Za-z_][A-Za-z0-9_.]*)|(<>|<=|>=|[-+*/^&=<>%(),]))/y;
function tokens(src) {
  const out = [];
  let at = 0, m;
  while (at < src.length) {
    if (/^\s*$/.test(src.slice(at))) break;
    TOK.lastIndex = at;
    m = TOK.exec(src);
    if (m === null) throw new SyntaxError('no token at ' + at);
    at = TOK.lastIndex;
    if (m[1] !== undefined) out.push(['n', Number(m[1])]);
    else if (m[2] !== undefined) out.push(['s', m[2].slice(1, -1).replaceAll('""', '"')]);
    else if (m[3] !== undefined) out.push(['r', m[3].replaceAll('$', '')]);
    else if (m[4] !== undefined) out.push(['w', m[4].toUpperCase()]);
    else out.push(['o', m[5]]);
  }
  return out;
}
const cellOf = (s) => [s.charCodeAt(0) - 64, Number(s.slice(1))];

// ------------------------------------------------------------ parser
// precedence, loosest first: comparison, &, +, *, ^ (left to right),
// postfix %, prefix -/+, primary. AST: ['l',v] ['r',c,r] ['g',c1,r1,c2,r2]
// ['m',name] ['f',name,args] ['n',op,a] ['p',a] ['b',op,a,b]
function parse(src) {
  const ts = tokens(src);
  let i = 0;
  const isOp = (v) => ts[i] !== undefined && ts[i][0] === 'o' && ts[i][1] === v;
  const bin = (next, ops) => () => {
    let a = next();
    while (ts[i] !== undefined && ts[i][0] === 'o' && ops.includes(ts[i][1])) {
      const op = ts[i++][1];
      a = ['b', op, a, next()];
    }
    return a;
  };
  const prim = () => {
    const t = ts[i++];
    if (t === undefined) throw new SyntaxError('unexpected end');
    if (t[0] === 'n' || t[0] === 's') return ['l', t[1]];
    if (t[0] === 'r') {
      const [p, q] = t[1].split(':');
      if (q === undefined) { const [c, r] = cellOf(p); return ['r', c, r]; }
      const [c1, r1] = cellOf(p), [c2, r2] = cellOf(q);
      return ['g', Math.min(c1, c2), Math.min(r1, r2), Math.max(c1, c2), Math.max(r1, r2)];
    }
    if (t[0] === 'w') {
      if (isOp('(')) {
        i++;
        const args = [];
        if (!isOp(')')) {
          args.push(cmp());
          while (isOp(',')) { i++; args.push(cmp()); }
        }
        if (!isOp(')')) throw new SyntaxError('expected )');
        i++;
        return ['f', t[1], args];
      }
      if (t[1] === 'TRUE' || t[1] === 'FALSE') return ['l', t[1] === 'TRUE'];
      return ['m', t[1]];
    }
    if (t[0] === 'o' && t[1] === '(') {
      const e = cmp();
      if (!isOp(')')) throw new SyntaxError('expected )');
      i++;
      return e;
    }
    throw new SyntaxError('unexpected ' + t[1]);
  };
  const un = () => {
    if (isOp('-') || isOp('+')) { const op = ts[i++][1]; return ['n', op, un()]; }
    return prim();
  };
  const pct = () => {
    let a = un();
    while (isOp('%')) { i++; a = ['p', a]; }
    return a;
  };
  const pow = bin(pct, ['^']);
  const mul = bin(pow, ['*', '/']);
  const add = bin(mul, ['+', '-']);
  const cat = bin(add, ['&']);
  const cmp = bin(cat, ['=', '<>', '<', '>', '<=', '>=']);
  const tree = cmp();
  if (i < ts.length) throw new SyntaxError('trailing ' + ts[i][1]);
  return tree;
}

// every cell a tree names (singles and rectangles)
function names(n, singles, rects) {
  if (n[0] === 'r') singles.push(n);
  else if (n[0] === 'g') rects.push(n);
  else if (n[0] === 'b') { names(n[2], singles, rects); names(n[3], singles, rects); }
  else if (n[0] === 'n') names(n[2], singles, rects);
  else if (n[0] === 'p') names(n[1], singles, rects);
  else if (n[0] === 'f') for (const a of n[2]) names(a, singles, rects);
}

// ------------------------------------------------------------ dates
// proleptic Gregorian day numbers (Howard Hinnant's algorithm), 1970 = 0.
function daysFromCivil(y, m, d) {
  y -= m <= 2 ? 1 : 0;
  const era = fl(y / 400), yoe = y - era * 400;
  const doy = fl((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  const doe = yoe * 365 + fl(yoe / 4) - fl(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}
function civilFromDays(z) {
  z += 719468;
  const era = fl(z / 146097), doe = z - era * 146097;
  const yoe = fl((doe - fl(doe / 1460) + fl(doe / 36524) - fl(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + fl(yoe / 4) - fl(yoe / 100));
  const mp = fl((5 * doy + 2) / 153);
  const d = doy - fl((153 * mp + 2) / 5) + 1;
  const m = mp + (mp < 10 ? 3 : -9);
  return [yoe + era * 400 + (m <= 2 ? 1 : 0), m, d];
}
const EPOCH = daysFromCivil(1899, 12, 30);
const S_MIN = 61, S_MAX = 2958465;

// ------------------------------------------------------------ the sheet
const NUM_RE = /^\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)\s*(%?)\s*$/;
function constantOf(s) {
  if (s.startsWith("'")) return s.slice(1);
  if (s === 'TRUE') return true;
  if (s === 'FALSE') return false;
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  return s;
}

function workbook(text) {
  const at = new Map(), refs = [];
  for (const line of text.split('\n')) {
    if (line === '') continue;
    const tab = line.indexOf('\t');
    const ref = line.slice(0, tab), s = line.slice(tab + 1);
    const [c, r] = cellOf(ref);
    const f = s.startsWith('=');
    if (f) refs.push(ref);
    at.set(r * 32 + c, { c, r, f, ast: f ? parse(s.slice(1)) : null, v: f ? undefined : constantOf(s) });
  }
  // reference graph + cycles (Tarjan): a formula cell on a cycle is #CIRC!
  const forms = [...at.values()].filter((x) => x.f);
  const deps = new Map();
  for (const x of forms) {
    const singles = [], rects = [];
    names(x.ast, singles, rects);
    const out = new Set();
    for (const s of singles) {
      const g = at.get(s[2] * 32 + s[1]);
      if (g !== undefined && g.f) out.add(g);
    }
    for (const q of rects) for (const g of forms) if (g.c >= q[1] && g.c <= q[3] && g.r >= q[2] && g.r <= q[4]) out.add(g);
    deps.set(x, [...out]);
  }
  const circ = new Set();
  {
    let n = 0;
    const idx = new Map(), low = new Map(), st = [], on = new Set();
    const visit = (v) => {
      idx.set(v, n); low.set(v, n); n++; st.push(v); on.add(v);
      for (const w of deps.get(v)) {
        if (!idx.has(w)) { visit(w); low.set(v, Math.min(low.get(v), low.get(w))); }
        else if (on.has(w)) low.set(v, Math.min(low.get(v), idx.get(w)));
      }
      if (low.get(v) === idx.get(v)) {
        const comp = [];
        let w;
        do { w = st.pop(); on.delete(w); comp.push(w); } while (w !== v);
        if (comp.length > 1 || deps.get(v).includes(v)) for (const x of comp) circ.add(x);
      }
    };
    for (const f of forms) if (!idx.has(f)) visit(f);
  }

  const toNum = (v) => {
    if (typeof v === 'number') return v;
    if (v === null) return 0;
    if (isErr(v)) return v;
    if (typeof v === 'boolean') return v ? 1 : 0;
    const m = NUM_RE.exec(v);
    if (m === null) return fail('#VALUE!');
    return m[2] === '%' ? Number(m[1]) / 100 : Number(m[1]);
  };
  const numText = (n) => {
    if (n === 0) return '0';
    return String(Number(n.toPrecision(15)));
  };
  const toText = (v) => {
    if (typeof v === 'string') return v;
    if (v === null) return '';
    if (isErr(v)) return v;
    if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
    return numText(v);
  };
  const toBool = (v) => {
    if (typeof v === 'boolean') return v;
    if (isErr(v)) return v;
    if (v === null) return false;
    if (typeof v === 'number') return v !== 0;
    const u = v.toUpperCase();
    if (u === 'TRUE') return true;
    if (u === 'FALSE') return false;
    return fail('#VALUE!');
  };
  const rank = (v) => (typeof v === 'number' ? 0 : typeof v === 'string' ? 1 : 2);
  const order = (a, b) => {
    if (a === null || b === null) {
      if (a === null && b === null) return 0;
      if (a === null) a = typeof b === 'number' ? 0 : typeof b === 'string' ? '' : false;
      else b = typeof a === 'number' ? 0 : typeof a === 'string' ? '' : false;
    }
    const ra = rank(a), rb = rank(b);
    if (ra !== rb) return ra < rb ? -1 : 1;
    if (ra === 1) {
      const la = a.toLowerCase(), lb = b.toLowerCase();
      return la < lb ? -1 : la > lb ? 1 : 0;
    }
    const x = Number(a), y = Number(b);
    return x < y ? -1 : x > y ? 1 : 0;
  };
  const sameType = (a, b) => a !== null && b !== null && !isErr(a) && !isErr(b) && rank(a) === rank(b);
  const rectOf = (n) => (n[0] === 'g' ? n : n[0] === 'r' ? ['g', n[1], n[2], n[1], n[2]] : null);
  const get = (c, r) => {
    const x = at.get(r * 32 + c);
    if (x === undefined) return null;
    if (!x.f) return x.v;
    if (circ.has(x)) return fail('#CIRC!');
    if (x.v === undefined) x.v = result(ev(x.ast));
    return x.v;
  };
  const result = (v) => (v === null ? 0 : v === undefined ? fail('#VALUE!') : v);
  const cellsOf = (q) => {
    const out = [];
    for (let r = q[2]; r <= q[4]; r++) for (let c = q[1]; c <= q[3]; c++) out.push(get(c, r));
    return out;
  };
  // the numbers SUM/AVERAGE/MIN/MAX read: a reference's numbers (its first
  // error stops them), a value coerced to number.
  const numbers = (args) => {
    const out = [];
    for (const a of args) {
      const q = rectOf(a);
      if (q !== null) {
        for (const v of cellsOf(q)) {
          if (isErr(v)) return v;
          if (typeof v === 'number') out.push(v);
        }
      } else {
        const v = toNum(ev(a));
        if (isErr(v)) return v;
        out.push(v);
      }
    }
    return out;
  };
  // the position (0-based) MATCH and VLOOKUP find for v in list by type t.
  const lookup = (v, list, t) => {
    let found = -1;
    for (let k = 0; k < list.length; k++) {
      const x = list[k];
      if (!sameType(x, v)) continue;
      const o = order(x, v);
      if (t === 0) { if (o === 0) return k; }
      else if (t === 1 ? o <= 0 : o >= 0) found = k;
      else break;
    }
    return found;
  };
  const whole = (v) => (isErr(v) ? v : tr(v));
  const cnt = (a, lo, hi) => a.length >= lo && a.length <= hi;
  const F = {
    SUM(a) {
      const xs = numbers(a);
      if (isErr(xs)) return xs;
      let s = 0;
      for (const x of xs) s += x;
      return fin(s);
    },
    AVERAGE(a) {
      const xs = numbers(a);
      if (isErr(xs)) return xs;
      if (xs.length === 0) return fail('#DIV/0!');
      let s = 0;
      for (const x of xs) s += x;
      return fin(s / xs.length);
    },
    MIN(a) {
      const xs = numbers(a);
      if (isErr(xs)) return xs;
      let m = xs.length === 0 ? 0 : xs[0];
      for (const x of xs) if (x < m) m = x;
      return m;
    },
    MAX(a) {
      const xs = numbers(a);
      if (isErr(xs)) return xs;
      let m = xs.length === 0 ? 0 : xs[0];
      for (const x of xs) if (x > m) m = x;
      return m;
    },
    COUNT(a) {
      let n = 0;
      for (const x of a) {
        const q = rectOf(x);
        if (q !== null) {
          for (const v of cellsOf(q)) if (typeof v === 'number') n++;
          continue;
        }
        const v = ev(x);
        if (typeof v === 'number') n++;
        else if (typeof v === 'boolean' || (typeof v === 'string' && !isErr(toNum(v)))) n++;
      }
      return n;
    },
    IF(a) {
      if (!cnt(a, 2, 3)) return fail('#VALUE!');
      const c = toBool(ev(a[0]));
      if (isErr(c)) return c;
      if (c) return ev(a[1]);
      return a.length === 3 ? ev(a[2]) : false;
    },
    VLOOKUP(a) {
      if (!cnt(a, 3, 4)) return fail('#VALUE!');
      const v = ev(a[0]);
      if (isErr(v)) return v;
      if (v === null) return fail('#N/A');
      const q = rectOf(a[1]);
      if (q === null) return fail('#VALUE!');
      const col = whole(toNum(ev(a[2])));
      if (isErr(col)) return col;
      const ap = a.length === 4 ? toBool(ev(a[3])) : true;
      if (isErr(ap)) return ap;
      if (col < 1) return fail('#VALUE!');
      if (col > q[3] - q[1] + 1) return fail('#REF!');
      const keys = cellsOf(['g', q[1], q[2], q[1], q[4]]);
      const k = lookup(v, keys, ap ? 1 : 0);
      if (k < 0) return fail('#N/A');
      return get(q[1] + col - 1, q[2] + k);
    },
    INDEX(a) {
      if (!cnt(a, 2, 3)) return fail('#VALUE!');
      const q = rectOf(a[0]);
      if (q === null) return fail('#VALUE!');
      let row = whole(toNum(ev(a[1])));
      if (isErr(row)) return row;
      let col = 1;
      if (a.length === 3) {
        col = whole(toNum(ev(a[2])));
        if (isErr(col)) return col;
      } else if (q[2] === q[4] && q[3] > q[1]) { col = row; row = 1; }
      if (row < 1 || col < 1) return fail('#VALUE!');
      if (row > q[4] - q[2] + 1 || col > q[3] - q[1] + 1) return fail('#REF!');
      return get(q[1] + col - 1, q[2] + row - 1);
    },
    MATCH(a) {
      if (!cnt(a, 2, 3)) return fail('#VALUE!');
      const v = ev(a[0]);
      if (isErr(v)) return v;
      if (v === null) return fail('#N/A');
      const q = rectOf(a[1]);
      if (q === null) return fail('#VALUE!');
      let t = 1;
      if (a.length === 3) {
        t = whole(toNum(ev(a[2])));
        if (isErr(t)) return t;
        t = Math.sign(t);
      }
      if (q[2] !== q[4] && q[1] !== q[3]) return fail('#N/A');
      const k = lookup(v, cellsOf(q), t);
      return k < 0 ? fail('#N/A') : k + 1;
    },
    CONCAT(a) {
      let s = '';
      for (const x of a) {
        const q = rectOf(x);
        for (const v of q !== null ? cellsOf(q) : [ev(x)]) {
          const t = toText(v);
          if (isErr(t)) return t;
          s += t;
        }
      }
      return s;
    },
    LEFT(a) { return side(a, true); },
    RIGHT(a) { return side(a, false); },
    LEN(a) {
      if (!cnt(a, 1, 1)) return fail('#VALUE!');
      const t = toText(ev(a[0]));
      return isErr(t) ? t : t.length;
    },
    DATE(a) {
      if (!cnt(a, 3, 3)) return fail('#VALUE!');
      const p = [];
      for (const x of a) {
        const v = whole(toNum(ev(x)));
        if (isErr(v)) return v;
        p.push(v);
      }
      const [y, m, d] = p;
      if (y < 1900 || y > 9999) return fail('#NUM!');
      const months = y * 12 + (m - 1);
      const yy = fl(months / 12);
      const s = daysFromCivil(yy, months - yy * 12 + 1, 1) + (d - 1) - EPOCH;
      if (s < S_MIN || s > S_MAX) return fail('#NUM!');
      return s;
    },
    YEAR(a) { return part(a, 0); },
    MONTH(a) { return part(a, 1); },
    DAY(a) { return part(a, 2); },
  };
  function side(a, left) {
    if (!cnt(a, 1, 2)) return fail('#VALUE!');
    const t = toText(ev(a[0]));
    if (isErr(t)) return t;
    const n = a.length === 2 ? whole(toNum(ev(a[1]))) : 1;
    if (isErr(n)) return n;
    if (n < 0) return fail('#VALUE!');
    return left ? t.slice(0, n) : n === 0 ? '' : t.slice(-n);
  }
  function part(a, k) {
    if (!cnt(a, 1, 1)) return fail('#VALUE!');
    let n = toNum(ev(a[0]));
    if (isErr(n)) return n;
    n = fl(n);
    if (n < S_MIN || n > S_MAX) return fail('#NUM!');
    return civilFromDays(n + EPOCH)[k];
  }
  function ev(n) {
    switch (n[0]) {
      case 'l': return n[1];
      case 'r': return get(n[1], n[2]);
      case 'g': return fail('#VALUE!');
      case 'm': return fail('#NAME?');
      case 'n': {
        const v = ev(n[2]);
        if (n[1] === '+') return v;
        const x = toNum(v);
        return isErr(x) ? x : x === 0 ? 0 : -x;
      }
      case 'p': {
        const x = toNum(ev(n[1]));
        return isErr(x) ? x : x / 100;
      }
      case 'f': {
        const f = F[n[1]];
        return f === undefined || !Object.hasOwn(F, n[1]) ? fail('#NAME?') : f(n[2]);
      }
      case 'b': return binary(n[1], n[2], n[3]);
    }
    throw new Error('no node ' + n[0]);
  }
  function binary(op, an, bn) {
    if (op === '&') {
      const s = toText(ev(an));
      if (isErr(s)) return s;
      const t = toText(ev(bn));
      return isErr(t) ? t : s + t;
    }
    if (op === '=' || op === '<>' || op === '<' || op === '>' || op === '<=' || op === '>=') {
      const a = ev(an);
      if (isErr(a)) return a;
      const b = ev(bn);
      if (isErr(b)) return b;
      const o = order(a, b);
      return op === '=' ? o === 0 : op === '<>' ? o !== 0 : op === '<' ? o < 0 : op === '>' ? o > 0 : op === '<=' ? o <= 0 : o >= 0;
    }
    const x = toNum(ev(an));
    if (isErr(x)) return x;
    const y = toNum(ev(bn));
    if (isErr(y)) return y;
    if (op === '+') return fin(x + y);
    if (op === '-') return fin(x - y);
    if (op === '*') return fin(x * y);
    if (op === '/') return y === 0 ? fail('#DIV/0!') : fin(x / y);
    if (x === 0 && y === 0) return fail('#NUM!');
    if (x === 0 && y < 0) return fail('#DIV/0!');
    const p = Math.pow(x, y);
    return Number.isNaN(p) ? fail('#NUM!') : fin(p);
  }
  const fmt = (v) => {
    if (isErr(v)) return v.e;
    if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
    if (typeof v === 'string') return JSON.stringify(v);
    if (v === null) return '0';
    return String(v === 0 ? 0 : v);
  };
  return refs.map((ref) => {
    const [c, r] = cellOf(ref);
    return `${ref}\t${fmt(get(c, r))}\n`;
  }).join('');
}

for (const id of readdirSync(I).sort()) {
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'values.txt'), workbook(readFileSync(join(I, id, 'workbook.txt'), 'utf8')));
}
