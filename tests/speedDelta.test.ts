import { describe, expect, it } from 'vitest';
import { interpAt, speedDelta } from '../src/analysis/speedDelta';
import { getTrack, getWing } from '../src/app/data';
import { DEFAULT_MODEL, DEFAULT_SETUP, runSetup } from '../src/physics/model';

describe('거리별 속도 차이', () => {
  it('보간: 중간은 선형, 양 끝 밖은 끝 값', () => {
    const s = [0, 10, 20];
    const v = [0, 100, 50];
    expect(interpAt(s, v, 5)).toBeCloseTo(50);
    expect(interpAt(s, v, 15)).toBeCloseTo(75);
    expect(interpAt(s, v, -3)).toBe(0);
    expect(interpAt(s, v, 99)).toBe(50);
  });

  it('거리 표본이 달라도 거리 기준으로 대응시킨다', () => {
    // 기준: 2 m 간격, 현재: 3 m 간격. 둘 다 v = s 이면 차이는 모두 0
    const sB = Array.from({ length: 11 }, (_, i) => i * 2);
    const sC = Array.from({ length: 7 }, (_, i) => i * 3);
    const d = speedDelta(sC, sC, sB, sB);
    expect(d).toHaveLength(7);
    for (const p of d) expect(p.dv).toBeCloseTo(0);
  });

  it('부호: 현재가 빠르면 +, 느리면 −', () => {
    const s = [0, 1, 2];
    expect(speedDelta(s, [12, 12, 12], s, [10, 10, 10]).every((p) => p.dv > 0)).toBe(true);
    expect(speedDelta(s, [8, 8, 8], s, [10, 10, 10]).every((p) => p.dv < 0)).toBe(true);
  });

  it('양 끝: 현재 랩이 기준 랩보다 길어도 끝 값으로 처리 (NaN 없음)', () => {
    const d = speedDelta([-1, 0, 5, 12], [10, 10, 10, 10], [0, 10], [10, 20]);
    expect(d[0].dv).toBeCloseTo(0);
    expect(d[2].dv).toBeCloseTo(-5);
    expect(d[3].dv).toBeCloseTo(-10);
    expect(d.every((p) => Number.isFinite(p.dv))).toBe(true);
  });

  it('기준 셋업끼리 비교하면 0, 몬차 리어 윙을 올리면 직선 끝 속도가 줄어든다', () => {
    const track = getTrack('monza', true);
    const base = runSetup(track, DEFAULT_SETUP, getWing(), DEFAULT_MODEL);
    const same = speedDelta(track.s, base.lap.v, track.s, base.lap.v);
    expect(Math.max(...same.map((p) => Math.abs(p.dv)))).toBe(0);
    const hi = runSetup(track, { ...DEFAULT_SETUP, rearWingDeg: 18 }, getWing(), DEFAULT_MODEL);
    const d = speedDelta(track.s, hi.lap.v, track.s, base.lap.v);
    expect(Math.min(...d.map((p) => p.dv))).toBeLessThan(0);
  });
});
