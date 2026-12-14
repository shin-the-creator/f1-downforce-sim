import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseWingCsv } from '../src/physics/aero';
import { buildCircuit, CIRCUITS, type CircuitId } from '../src/physics/circuits';
import type { LapResult } from '../src/physics/lapsim';
import { DEFAULT_MODEL, DEFAULT_SETUP, runSetup } from '../src/physics/model';
import type { Track } from '../src/physics/track';
import { headingAt } from '../src/race/placement';
import { lapDuration, sampleLap, wheelAngle } from '../src/race/playback';

/**
 * 레이스 3D 재생: 랩 결과를 시간으로 찾는 보간 검사
 */

/** 손으로 만든 작은 랩: 한 변 10 m 정사각형 위 4점, ds = 10 m. 속도 10 → 20 → 20 → 10 → 10 m/s */
function toyLap(): LapResult {
  const track = {
    name: 'toy',
    source: '테스트용',
    ds: 10,
    length: 40,
    s: [0, 10, 20, 30],
    x: [0, 10, 10, 0],
    y: [0, 0, 10, 10],
    kappa: [0, 0, 0, 0],
    z: [0, 1, 2, 1],
  } as unknown as Track;
  const v = [10, 20, 20, 10, 10];
  const t = [0];
  for (let i = 0; i < 4; i++) t.push(t[i] + (2 * track.ds) / (v[i] + v[i + 1]));
  return { track, v, t } as unknown as LapResult;
}

describe('재생 보간 (손으로 만든 랩)', () => {
  const lap = toyLap();
  const T = lapDuration(lap); // 2/3 + 0.5 + 2/3 + 1 = 2.8333 s

  it('랩 시간 = t[N]', () => {
    expect(T).toBeCloseTo(2 / 3 + 0.5 + 2 / 3 + 1, 12);
  });

  it('시작 (t = 0): 점 0, 속도 v[0]', () => {
    const s = sampleLap(lap, 0);
    expect([s.index, s.frac, s.distance, s.progress, s.v, s.x, s.y, s.z]).toEqual([0, 0, 0, 0, 10, 0, 0, 0]);
  });

  it('점 시간과 정확히 같으면 그 점 (구간 경계)', () => {
    for (let i = 1; i < 4; i++) {
      const s = sampleLap(lap, lap.t[i]);
      expect(s.index).toBe(i);
      expect(s.frac).toBeCloseTo(0, 12);
      expect(s.v).toBeCloseTo(lap.v[i], 12);
      expect(s.x).toBeCloseTo(lap.track.x[i], 12);
      expect(s.y).toBeCloseTo(lap.track.y[i], 12);
      expect(s.distance).toBeCloseTo(lap.track.s[i], 12);
    }
  });

  it('구간 중간: 등가속도 보간 (속도는 시간에 직선, 거리는 v0τ + ½aτ²)', () => {
    // 구간 0: v 10 → 20, dt = 2/3 s, a = 15 m/s². 절반 시간 τ = 1/3 s
    const s = sampleLap(lap, 1 / 3);
    expect(s.v).toBeCloseTo(15, 12);
    const d = 10 / 3 + 0.5 * 15 * (1 / 9); // 4.1667 m (시간 절반이지만 가속 중이라 거리는 절반보다 적다)
    expect(s.distance).toBeCloseTo(d, 12);
    expect(s.frac).toBeCloseTo(d / 10, 12);
    expect(s.x).toBeCloseTo(d, 12);
    expect(s.z).toBeCloseTo(d / 10, 12);
    // 일정 속도 구간 1 (20 m/s): 0.25 s 뒤 5 m
    const u = sampleLap(lap, lap.t[1] + 0.25);
    expect(u.v).toBeCloseTo(20, 12);
    expect(u.distance).toBeCloseTo(15, 12);
    // 감속 구간 2 (20 → 10)
    const w = sampleLap(lap, (lap.t[2] + lap.t[3]) / 2);
    expect(w.v).toBeCloseTo(15, 12);
  });

  it('끝 (t = T) 과 범위 밖: 시간을 [0, T] 로 자른다. 끝점 = 출발점 자리, 속도 v[N]', () => {
    for (const tt of [T, T + 5, Infinity]) {
      const s = sampleLap(lap, tt);
      expect(s.time).toBe(T);
      expect(s.index).toBe(3);
      expect(s.frac).toBe(1);
      expect(s.progress).toBe(1);
      expect(s.v).toBe(lap.v[4]);
      expect(s.x).toBeCloseTo(0, 12);
      expect(s.y).toBeCloseTo(0, 12);
    }
    for (const tt of [-1, -Infinity, NaN]) {
      const s = sampleLap(lap, tt);
      expect(s.time).toBe(0);
      expect(s.distance).toBe(0);
    }
  });

  it('마지막 구간 (점 N−1 → 출발점) 도 이어진다', () => {
    const s = sampleLap(lap, lap.t[3] + 0.5); // 10 m/s 로 5 m
    expect(s.index).toBe(3);
    expect(s.x).toBeCloseTo(0, 12);
    expect(s.y).toBeCloseTo(5, 12);
    expect(s.distance).toBeCloseTo(35, 12);
  });
});

describe('바퀴 회전각', () => {
  it('앞(+x)으로 구르면 rotation.z 는 − 방향, 한 둘레(2πr)마다 한 바퀴', () => {
    const r = 0.36;
    expect(wheelAngle(0, r)).toBe(0);
    expect(wheelAngle(0.1, r)).toBeCloseTo(-0.1 / r, 12);
    expect(wheelAngle(2 * Math.PI * r, r)).toBeCloseTo(0, 9);
    expect(Math.abs(wheelAngle(12345, r))).toBeLessThan(2 * Math.PI);
    expect(wheelAngle(1, 0)).toBe(0);
  });
});

const wing = parseWingCsv(readFileSync(new URL('../data/wing_data.csv', import.meta.url), 'utf8'));
function realLap(id: CircuitId): LapResult {
  const c = CIRCUITS[id];
  const root = new URL('../', import.meta.url);
  const tr = buildCircuit(id, readFileSync(new URL(c.csvPath, root), 'utf8'), {}, readFileSync(new URL(c.zPath, root), 'utf8'));
  return runSetup(tr, DEFAULT_SETUP, wing, DEFAULT_MODEL).lap;
}

describe.each(['monza', 'monaco'] as CircuitId[])('실제 랩 재생 (%s, 기본 셋업)', (id) => {
  const lap = realLap(id);
  const T = lapDuration(lap);

  it('랩 시간 = lapTime, 시간이 늘면 거리도 늘고(되돌아가지 않음) 속도는 이웃 점 사이 값', () => {
    expect(T).toBeCloseTo(lap.lapTime, 6);
    let prev = -1;
    for (let k = 0; k <= 2000; k++) {
      const s = sampleLap(lap, (k / 2000) * T);
      expect(s.distance).toBeGreaterThanOrEqual(prev - 1e-9);
      prev = s.distance;
      const lo = Math.min(lap.v[s.index], lap.v[s.index + 1]);
      const hi = Math.max(lap.v[s.index], lap.v[s.index + 1]);
      expect(s.v).toBeGreaterThanOrEqual(lo - 1e-9);
      expect(s.v).toBeLessThanOrEqual(hi + 1e-9);
    }
    expect(prev).toBeCloseTo(lap.track.length, 6);
  });

  it('점 시간에서는 lapsim 의 점 값과 같다 (방향 포함)', () => {
    for (const i of [0, 100, Math.floor(lap.track.x.length / 2)]) {
      const s = sampleLap(lap, lap.t[i]);
      expect(s.v).toBeCloseTo(lap.v[i], 9);
      expect(s.x).toBeCloseTo(lap.track.x[i], 9);
      expect(s.heading).toBeCloseTo(headingAt(lap.track, i), 9);
    }
  });
});
