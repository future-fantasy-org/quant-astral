// 技术指标前端计算：MA/EMA/BOLL/MACD/RSI/KDJ
import type { Bar } from './marketApi';

type Series = (number | null)[];

export function ma(values: number[], n: number): Series {
  const out: Series = [];
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= n) sum -= values[i - n];
    out.push(i >= n - 1 ? sum / n : null);
  }
  return out;
}

export function ema(values: number[], n: number): Series {
  const k = 2 / (n + 1);
  const out: Series = [];
  let prev: number | null = null;
  for (const v of values) {
    prev = prev === null ? v : v * k + prev * (1 - k);
    out.push(prev);
  }
  return out;
}

export function boll(values: number[], n = 20, k = 2): { mid: Series; upper: Series; lower: Series } {
  const mid = ma(values, n);
  const upper: Series = [];
  const lower: Series = [];
  for (let i = 0; i < values.length; i++) {
    const m = mid[i];
    if (m === null) {
      upper.push(null);
      lower.push(null);
      continue;
    }
    const win = values.slice(i - n + 1, i + 1);
    const variance = win.reduce((s, v) => s + (v - m) ** 2, 0) / n;
    const sd = Math.sqrt(variance);
    upper.push(m + k * sd);
    lower.push(m - k * sd);
  }
  return { mid, upper, lower };
}

export function macd(values: number[], fast = 12, slow = 26, signalN = 9): { dif: Series; dea: Series; hist: Series } {
  const ef = ema(values, fast);
  const es = ema(values, slow);
  const dif = values.map((_, i) => (ef[i] !== null && es[i] !== null ? (ef[i] as number) - (es[i] as number) : null));
  const validDif = dif.map((d) => d ?? 0);
  const deaRaw = ema(validDif, signalN);
  const dea = dif.map((d, i) => (d === null ? null : deaRaw[i]));
  const hist = dif.map((d, i) => (d !== null && dea[i] !== null ? (d - (dea[i] as number)) * 2 : null));
  return { dif, dea, hist };
}

export function rsi(values: number[], n = 14): Series {
  const out: Series = [null];
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i < values.length; i++) {
    const change = values[i] - values[i - 1];
    const gain = Math.max(change, 0);
    const loss = Math.max(-change, 0);
    if (i <= n) {
      avgGain += gain / n;
      avgLoss += loss / n;
      out.push(i === n ? 100 - 100 / (1 + avgGain / (avgLoss || 1e-10)) : null);
    } else {
      avgGain = (avgGain * (n - 1) + gain) / n;
      avgLoss = (avgLoss * (n - 1) + loss) / n;
      out.push(100 - 100 / (1 + avgGain / (avgLoss || 1e-10)));
    }
  }
  return out;
}

/** KDJ（9,3,3） */
export function kdj(bars: Bar[], n = 9): { k: Series; d: Series; j: Series } {
  const k: Series = [];
  const d: Series = [];
  const j: Series = [];
  let prevK = 50;
  let prevD = 50;
  for (let i = 0; i < bars.length; i++) {
    const win = bars.slice(Math.max(0, i - n + 1), i + 1);
    const hn = Math.max(...win.map((b) => b.h));
    const ln = Math.min(...win.map((b) => b.l));
    const rsv = hn === ln ? 50 : ((bars[i].c - ln) / (hn - ln)) * 100;
    const curK = (2 / 3) * prevK + (1 / 3) * rsv;
    const curD = (2 / 3) * prevD + (1 / 3) * curK;
    k.push(i >= n - 1 ? curK : null);
    d.push(i >= n - 1 ? curD : null);
    j.push(i >= n - 1 ? 3 * curK - 2 * curD : null);
    prevK = curK;
    prevD = curD;
  }
  return { k, d, j };
}
