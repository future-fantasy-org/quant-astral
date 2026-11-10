/** K 线工具：bar 合并去重、技术指标、绘图数据坐标模型。 */

export interface Bar {
  ts: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  amount: number;
}

/** 翻页合并：按 ts 去重（同 ts 新数据覆盖旧值），升序排列。 */
export function mergeBars(existing: Bar[], incoming: Bar[]): Bar[] {
  const map = new Map<string, Bar>();
  for (const b of existing) map.set(b.ts, b);
  for (const b of incoming) map.set(b.ts, b);
  return [...map.values()].sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
}

/** 简单均线；预热不足为 null（不可得≠0）。 */
export function sma(closes: number[], n: number): (number | null)[] {
  return closes.map((_, i) => {
    if (i + 1 < n) return null;
    let s = 0;
    for (let k = i + 1 - n; k <= i; k++) s += closes[k];
    return s / n;
  });
}

export function ema(closes: number[], n: number): (number | null)[] {
  const out: (number | null)[] = [];
  const k = 2 / (n + 1);
  let prev: number | null = null;
  closes.forEach((c, i) => {
    if (i + 1 < n) {
      out.push(null);
      return;
    }
    if (prev === null) {
      let s = 0;
      for (let j = 0; j < n; j++) s += closes[j];
      prev = s / n;
    } else {
      prev = c * k + prev * (1 - k);
    }
    out.push(prev);
  });
  return out;
}

/** BOLL(N, K)：中轨 MA、上下轨 ±K 倍标准差。 */
export function boll(
  closes: number[],
  n = 20,
  k = 2
): { mid: (number | null)[]; upper: (number | null)[]; lower: (number | null)[] } {
  const mid = sma(closes, n);
  const upper: (number | null)[] = [];
  const lower: (number | null)[] = [];
  closes.forEach((_, i) => {
    if (mid[i] === null) {
      upper.push(null);
      lower.push(null);
      return;
    }
    let v = 0;
    for (let j = i + 1 - n; j <= i; j++) v += (closes[j] - (mid[i] as number)) ** 2;
    const sd = Math.sqrt(v / n);
    upper.push((mid[i] as number) + k * sd);
    lower.push((mid[i] as number) - k * sd);
  });
  return { mid, upper, lower };
}

export function macd(
  closes: number[],
  fast = 12,
  slow = 26,
  signal = 9
): { dif: (number | null)[]; dea: (number | null)[]; hist: (number | null)[] } {
  const ef = ema(closes, fast);
  const es = ema(closes, slow);
  const dif = closes.map((_, i) => (ef[i] !== null && es[i] !== null ? (ef[i] as number) - (es[i] as number) : null));
  const valid = dif.filter((v): v is number => v !== null);
  const deaValid = ema(valid, signal);
  let vi = 0;
  const dea = dif.map((v) => (v === null ? null : deaValid[vi++]));
  const hist = dif.map((v, i) => (v !== null && dea[i] !== null ? (v - (dea[i] as number)) * 2 : null));
  return { dif, dea, hist };
}

export function rsi(closes: number[], n = 14): (number | null)[] {
  return closes.map((_, i) => {
    if (i < n) return null;
    let up = 0;
    let dn = 0;
    for (let j = i - n + 1; j <= i; j++) {
      const ch = closes[j] - closes[j - 1];
      if (ch >= 0) up += ch;
      else dn -= ch;
    }
    if (up + dn === 0) return 50;
    return (up / (up + dn)) * 100;
  });
}

export function kdj(
  bars: Bar[],
  n = 9
): { k: (number | null)[]; d: (number | null)[]; j: (number | null)[] } {
  const k: (number | null)[] = [];
  const d: (number | null)[] = [];
  const j: (number | null)[] = [];
  let prevK = 50;
  let prevD = 50;
  bars.forEach((b, i) => {
    if (i + 1 < n) {
      k.push(null);
      d.push(null);
      j.push(null);
      return;
    }
    let hh = -Infinity;
    let ll = Infinity;
    for (let m = i + 1 - n; m <= i; m++) {
      hh = Math.max(hh, bars[m].high);
      ll = Math.min(ll, bars[m].low);
    }
    const rsv = hh === ll ? 50 : ((b.close - ll) / (hh - ll)) * 100;
    const kv = (2 / 3) * prevK + (1 / 3) * rsv;
    const dv = (2 / 3) * prevD + (1 / 3) * kv;
    prevK = kv;
    prevD = dv;
    k.push(kv);
    d.push(dv);
    j.push(3 * kv - 2 * dv);
  });
  return { k, d, j };
}

// ---------------------------------------------------------------------------
// 绘图：坐标绑定时间-价格（数据坐标），与屏幕像素解耦；切换标的清空由页面负责。
// ---------------------------------------------------------------------------

export type DrawTool =
  | "segment"
  | "ray"
  | "hline"
  | "vline"
  | "fib"
  | "text"
  | "clear";

export interface DataPoint {
  ts: string;
  price: number;
}

export interface Drawing {
  id: string;
  tool: Exclude<DrawTool, "clear">;
  points: DataPoint[];
  text?: string;
}

let drawSeq = 0;
export function newDrawing(tool: Drawing["tool"], points: DataPoint[], text?: string): Drawing {
  drawSeq += 1;
  return { id: `d${drawSeq}`, tool, points, text };
}

/** 将数据坐标映射为像素（时间索引 + 价格线性映射）。 */
export function toPixel(
  p: DataPoint,
  tsList: string[],
  priceLo: number,
  priceHi: number,
  width: number,
  height: number
): { x: number; y: number } {
  const idx = tsList.indexOf(p.ts);
  const n = Math.max(1, tsList.length - 1);
  const x = idx >= 0 ? 30 + (idx / n) * (width - 60) : 30;
  const y = priceHi === priceLo ? height / 2 : 10 + (1 - (p.price - priceLo) / (priceHi - priceLo)) * (height - 20);
  return { x, y };
}
