import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseWingCsv } from '../src/physics/aero';
import { CIRCUITS, type CircuitId } from '../src/physics/circuits';
import { PRESETS } from '../src/app/presets';
import { gripWeights, runSetupDynamicLine, weightedCurvatureLine } from '../src/physics/lineOpt';
import { DEFAULT_MODEL, runSetup } from '../src/physics/model';
import { approximateRacingLine, attachElevation, buildTrack, parseCenterlineCsv, type CenterlinePoint } from '../src/physics/track';

/** 셋업별 근사 최소 시간 주행선 (다이나믹 레이싱 라인) */
const wing = parseWingCsv(readFileSync(new URL('../data/wing_data.csv', import.meta.url), 'utf8'));
function centerline(id: CircuitId): CenterlinePoint[] {
  const c = CIRCUITS[id];
  const root = new URL('../', import.meta.url);
  return attachElevation(parseCenterlineCsv(readFileSync(new URL(c.csvPath, root), 'utf8')), readFileSync(new URL(c.zPath, root), 'utf8'));
}

describe('가중 곡률 선 (순수 함수)', () => {
  const cl = centerline('monaco');
  it('가중치가 모두 1 이면 기존 근사 레이싱 라인과 같은 목표(곡률 제곱 합)를 비슷하게 줄인다', () => {
    // 기존 함수는 점을 고치며 바로 다음 점 계산에 쓰고(가우스–자이델), 새 함수는 한 번에 계산(야코비)해서
    // 반복마다 값은 다르지만 목표는 같다. 같은 반복 수에서 목표값 차이 5 % 이내 (가정값)
    const obj = (off: number[]): number => {
      const n = cl.length;
      const q = cl.map((p, i) => {
        const a = cl[(i - 1 + n) % n];
        const b = cl[(i + 1) % n];
        const l = Math.hypot(b.x - a.x, b.y - a.y);
        return [p.x - (off[i] * (b.y - a.y)) / l, p.y + (off[i] * (b.x - a.x)) / l];
      });
      let s = 0;
      for (let i = 0; i < n; i++) {
        const a = q[(i - 1 + n) % n];
        const b = q[(i + 1) % n];
        s += (a[0] - 2 * q[i][0] + b[0]) ** 2 + (a[1] - 2 * q[i][1] + b[1]) ** 2;
      }
      return s;
    };
    const zero = new Array(cl.length).fill(0);
    const a = obj(weightedCurvatureLine(cl, new Array(cl.length).fill(1), zero, 4000, 1.25));
    const b = obj(approximateRacingLine(cl, 1.25, 4000).offset);
    expect(a).toBeLessThan(obj(zero));
    expect(Math.abs(a - b) / b).toBeLessThan(0.05);
  });
  it('선은 트랙 폭 − 여유 안에 있다', () => {
    const w = cl.map((_, i) => (i % 50 < 25 ? 1 : 0.05));
    const a = weightedCurvatureLine(cl, w, new Array(cl.length).fill(0), 2000, 1.25);
    a.forEach((v, i) => {
      expect(v).toBeLessThanOrEqual(Math.max(0, cl[i].wLeft - 1.25) + 1e-9);
      expect(v).toBeGreaterThanOrEqual(-Math.max(0, cl[i].wRight - 1.25) - 1e-9);
    });
  });
  it('그립 가중치는 [바닥값, 1] 안', () => {
    const tr = buildTrack('x', '', cl, {});
    const lap = runSetup(tr, PRESETS[0].setup, wing, DEFAULT_MODEL).lap;
    const w = gripWeights(lap, cl.length, 2, 0.05);
    expect(Math.min(...w)).toBeGreaterThanOrEqual(0.05 - 1e-12);
    expect(Math.max(...w)).toBeLessThanOrEqual(1 + 1e-12);
    expect(Math.max(...w)).toBeGreaterThan(0.9); // 코너에서는 그립을 거의 다 쓴다
  });
});

describe.each(['monza', 'monaco'] as CircuitId[])('셋업별 최소 시간 라인 (%s)', (id) => {
  const cl = centerline(id);
  const low = PRESETS.find((p) => p.id === 'low')!.setup;
  const high = PRESETS.find((p) => p.id === 'high')!.setup;
  const rl = runSetupDynamicLine('x', '', cl, low, wing);
  const rh = runSetupDynamicLine('x', '', cl, high, wing);

  it('고정 근사 라인보다 느려지지 않고, 실제로 한 번 이상 빨라진다', () => {
    for (const r of [rl, rh]) {
      expect(r.lap.lapTime).toBeLessThanOrEqual(r.startLapTime);
      expect(r.accepted).toBeGreaterThan(0);
    }
  });

  it('시작 랩타임 = 기존 고정 근사 라인 랩타임 (runSetup 과 같은 계산)', () => {
    const fixed = runSetup(buildTrack('x', '', cl, {}), low, wing, DEFAULT_MODEL).lap.lapTime;
    expect(rl.startLapTime).toBeCloseTo(fixed, 9);
  });

  it('셋업이 다르면 선이 다르다', () => {
    let m = 0;
    for (let i = 0; i < cl.length; i++) m = Math.max(m, Math.abs(rl.offset[i] - rh.offset[i]));
    expect(m).toBeGreaterThan(0.05);
  });

  it('선은 트랙 폭 − 여유 안', () => {
    rl.offset.forEach((v, i) => {
      expect(v).toBeLessThanOrEqual(Math.max(0, cl[i].wLeft - 1.25) + 1e-9);
      expect(v).toBeGreaterThanOrEqual(-Math.max(0, cl[i].wRight - 1.25) - 1e-9);
    });
  });
}, 60000);
