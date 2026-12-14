import { describe, expect, it } from 'vitest';
import { getTrack, getWing } from '../src/app/data';
import { PRESETS } from '../src/app/presets';
import type { AeroSetup } from '../src/physics/aero';
import { DEFAULT_MODEL, DEFAULT_SETUP, runSetup } from '../src/physics/model';
import { SETUP_SLIDERS } from '../src/physics/setupRanges';
import { findFastestSetup, snapSetup } from '../src/physics/setupSearch';

const starts = [DEFAULT_SETUP, ...PRESETS.map((p) => p.setup)];

describe('가장 빠른 셋업 찾기 (셋업 화면과 같은 runSetup)', () => {
  for (const c of ['monza', 'monaco'] as const) {
    it(`${c}: 기준·프리셋보다 느리지 않고, 성긴 전수 탐색보다도 느리지 않고, 한 칸 이웃보다 빠름`, () => {
      const tr = getTrack(c, true);
      const lt = (s: AeroSetup) => runSetup(tr, s, getWing(), DEFAULT_MODEL).lap.lapTime;
      const r = findFastestSetup(lt, starts);
      console.log(c, r.setup, r.lapTime.toFixed(3), '계산', r.evaluations);
      // 슬라이더 범위·칸 안의 값
      expect(snapSetup(r.setup)).toEqual(r.setup);
      expect(r.lapTime).toBeCloseTo(lt(r.setup), 9);
      for (const s of starts) expect(r.lapTime).toBeLessThanOrEqual(lt(s) + 1e-9);
      // 성긴 전수 탐색 (윙 5°, 디퓨저 6°, 차고 15 mm 간격, 500 곳)
      let coarse = Infinity;
      for (let f = 0; f <= 20; f += 5)
        for (let w = 0; w <= 20; w += 5)
          for (let d = 0; d <= 24; d += 6)
            for (let h = 15; h <= 60; h += 15) coarse = Math.min(coarse, lt({ frontWingDeg: f, rearWingDeg: w, diffuserDeg: d, rideHeightMm: h }));
      expect(r.lapTime).toBeLessThanOrEqual(coarse + 1e-9);
      // 각 값을 한 칸씩 움직이면 빨라지지 않음
      for (const def of SETUP_SLIDERS)
        for (const sg of [-1, 1]) {
          const n = snapSetup({ ...r.setup, [def.key]: r.setup[def.key] + sg * def.step });
          expect(lt(n)).toBeGreaterThanOrEqual(r.lapTime - 1e-9);
        }
    }, 60000);
  }
});
