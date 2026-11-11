// 技术指标计算测试
import { describe, expect, it } from 'vitest';
import { ma, ema, macd, rsi, kdj } from '../indicators';

describe('indicators', () => {
  it('MA 窗口与空窗期', () => {
    const out = ma([1, 2, 3, 4, 5], 3);
    expect(out).toEqual([null, null, 2, 3, 4]);
  });

  it('EMA 递推收敛', () => {
    const out = ema([10, 10, 10], 3);
    expect(out.every((v) => v === 10)).toBe(true);
  });

  it('MACD 常数序列 DIF=0', () => {
    const { dif, dea } = macd([5, 5, 5, 5, 5, 5]);
    expect(dif.slice(-1)[0]).toBeCloseTo(0, 10);
    expect(dea.slice(-1)[0]).toBeCloseTo(0, 10);
  });

  it('RSI 全涨=100、全跌=0', () => {
    expect(rsi([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]).slice(-1)[0]).toBeCloseTo(100, 6);
    expect(rsi([15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]).slice(-1)[0]).toBeCloseTo(0, 6);
  });

  it('KDJ 输出长度一致', () => {
    const bars = Array.from({ length: 30 }, (_, i) => ({ ts: String(i), o: 1, h: 2, l: 0.5, c: 1 + (i % 3) * 0.1, v: 100, a: 100 }));
    const { k, d, j } = kdj(bars);
    expect(k.length).toBe(30);
    expect(d.length).toBe(30);
    expect(j.length).toBe(30);
  });
});
