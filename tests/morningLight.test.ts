import { describe, expect, it } from 'vitest';
import { SUN_AZIMUTH_DEG, SUN_ELEVATION_DEG, sunDirection } from '../src/ui/morningLight';

describe('한낮 해 방향', () => {
  it('해 고도가 높아(45° 이상) 그림자 길이가 물체 높이보다 짧고, 방향 벡터 높이가 그 고도와 맞는다', () => {
    expect(SUN_ELEVATION_DEG).toBeGreaterThanOrEqual(45);
    const d = sunDirection();
    expect(d.length()).toBeCloseTo(1, 9);
    expect((Math.asin(d.y) * 180) / Math.PI).toBeCloseTo(SUN_ELEVATION_DEG, 9);
    const shadowPerHeight = Math.hypot(d.x, d.z) / d.y;
    expect(shadowPerHeight).toBeLessThan(1);
  });
  it('방위 160° (남남동) → 남(+z)쪽, 동(+x)쪽으로 조금', () => {
    expect(SUN_AZIMUTH_DEG).toBe(160);
    const d = sunDirection();
    expect(d.z).toBeGreaterThan(0);
    expect(d.x).toBeGreaterThan(0);
    expect(d.z).toBeGreaterThan(d.x);
  });
});
