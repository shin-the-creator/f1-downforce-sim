import { beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { getSharedSetup, lapCacheKey, resetSharedSetupForTest, sameSetup, setSharedSetup, subscribeSetup } from '../src/app/setupState';
import { parseWingCsv } from '../src/physics/aero';
import { buildCircuit, CIRCUITS, type CircuitId } from '../src/physics/circuits';
import type { LapResult } from '../src/physics/lapsim';
import { DEFAULT_MODEL, DEFAULT_SETUP, runSetup } from '../src/physics/model';
import { PRESETS } from '../src/app/presets';
import { lapDuration, sampleLap, timeAtDistance } from '../src/race/playback';
import { advanceTime, followAlpha, MAX_FRAME_DT } from '../src/race/timing';

/** 레이스 3D: 셋업 공유, 랩 캐시 키, 셋업을 바꿀 때 진행률 유지, 시간 진행 */

describe('셋업 공유 상태', () => {
  beforeEach(() => resetSharedSetupForTest());

  it('처음엔 기본 셋업, 바꾸면 구독자에게 복사본을 알린다', () => {
    expect(getSharedSetup()).toEqual(DEFAULT_SETUP);
    const got: unknown[] = [];
    const off = subscribeSetup((s) => got.push(s));
    const next = { ...DEFAULT_SETUP, rearWingDeg: 14 };
    setSharedSetup(next);
    expect(got).toEqual([next]);
    expect(getSharedSetup()).toEqual(next);
    // 받은 값·돌려받은 값을 고쳐도 공유 값은 그대로
    (got[0] as typeof next).rearWingDeg = 99;
    getSharedSetup().rearWingDeg = 99;
    next.rearWingDeg = 99;
    expect(getSharedSetup().rearWingDeg).toBe(14);
    off();
    setSharedSetup(DEFAULT_SETUP);
    expect(got.length).toBe(1);
  });

  it('같은 값이면 알리지 않는다', () => {
    let n = 0;
    subscribeSetup(() => n++);
    setSharedSetup({ ...DEFAULT_SETUP });
    expect(n).toBe(0);
    expect(sameSetup(DEFAULT_SETUP, { ...DEFAULT_SETUP, rideHeightMm: 31 })).toBe(false);
  });

  it('캐시 키: 서킷·네 값이 모두 들어가고 하나만 달라도 다르다', () => {
    const base = lapCacheKey('monza', DEFAULT_SETUP);
    expect(lapCacheKey('monza', { ...DEFAULT_SETUP })).toBe(base);
    expect(lapCacheKey('monaco', DEFAULT_SETUP)).not.toBe(base);
    for (const k of ['frontWingDeg', 'rearWingDeg', 'diffuserDeg', 'rideHeightMm'] as const) {
      expect(lapCacheKey('monza', { ...DEFAULT_SETUP, [k]: DEFAULT_SETUP[k] + 1 })).not.toBe(base);
    }
  });
});

describe('시간 진행 (advanceTime)', () => {
  it('실제 시간 × 배율, 최대 프레임 시간과 랩 끝에서 자른다', () => {
    expect(advanceTime(10, 0.25, 1, 80)).toBeCloseTo(10.25, 12); // 4 fps 에서도 1배속 = 실제 시간
    expect(advanceTime(10, 0.25, 4, 80)).toBeCloseTo(11, 12);
    expect(advanceTime(10, 5, 1, 80)).toBeCloseTo(10 + MAX_FRAME_DT, 12);
    expect(advanceTime(79.9, 0.2, 8, 80)).toBe(80);
    expect(advanceTime(10, -1, 1, 80)).toBe(10);
    expect(advanceTime(10, NaN, 1, 80)).toBe(10);
    expect(advanceTime(10, 0.1, NaN, 80)).toBe(10);
  });

  it('MAX_FRAME_DT 는 2 fps (0.5 s) 까지는 자르지 않는다', () => {
    expect(MAX_FRAME_DT).toBeGreaterThanOrEqual(0.5);
    let t = 0;
    for (let k = 0; k < 8; k++) t = advanceTime(t, 0.5, 1, 100);
    expect(t).toBeCloseTo(4, 12);
  });
});

describe('카메라 따라가기 비율 (followAlpha)', () => {
  it('프레임을 나눠도 같은 실제 시간이면 같은 만큼 따라간다', () => {
    const one = followAlpha(0.3, 0.12);
    const three = 1 - (1 - followAlpha(0.1, 0.12)) ** 3;
    expect(three).toBeCloseTo(one, 12);
    expect(followAlpha(0, 0.12)).toBe(0);
    expect(followAlpha(1, 0)).toBe(1);
    expect(followAlpha(0.12, 0.12)).toBeCloseTo(1 - Math.exp(-1), 12);
  });
});

const wing = parseWingCsv(readFileSync(new URL('../data/wing_data.csv', import.meta.url), 'utf8'));
function lapOf(id: CircuitId, s = DEFAULT_SETUP): LapResult {
  const c = CIRCUITS[id];
  const root = new URL('../', import.meta.url);
  const tr = buildCircuit(id, readFileSync(new URL(c.csvPath, root), 'utf8'), {}, readFileSync(new URL(c.zPath, root), 'utf8'));
  return runSetup(tr, s, wing, DEFAULT_MODEL).lap;
}

describe.each(['monza', 'monaco'] as CircuitId[])('셋업을 바꿀 때 진행률 유지 (%s)', (id) => {
  const a = lapOf(id);
  const other = PRESETS.find((p) => !sameSetup(p.setup, DEFAULT_SETUP))!.setup;
  const b = lapOf(id, other);

  it('다른 셋업이면 랩타임이 다르다 (전환이 실제로 의미 있음)', () => {
    expect(Math.abs(lapDuration(a) - lapDuration(b))).toBeGreaterThan(0.01);
  });

  it('timeAtDistance 는 sampleLap 거리의 역함수 (끝점 포함)', () => {
    const T = lapDuration(a);
    for (let k = 0; k <= 200; k++) {
      const t = (k / 200) * T;
      expect(timeAtDistance(a, sampleLap(a, t).distance)).toBeCloseTo(t, 6);
    }
    expect(timeAtDistance(a, -5)).toBe(0);
    expect(timeAtDistance(a, a.track.length + 5)).toBe(T);
  });

  it('A 의 시간 t 위치 → B 의 같은 거리 시간: 거리·진행률이 같다', () => {
    for (const f of [0, 0.123, 0.5, 0.987, 1]) {
      const sa = sampleLap(a, f * lapDuration(a));
      const sb = sampleLap(b, timeAtDistance(b, sa.distance));
      expect(sb.distance).toBeCloseTo(sa.distance, 6);
      expect(sb.progress).toBeCloseTo(sa.progress, 9);
    }
  });
});
