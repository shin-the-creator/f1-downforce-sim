import { describe, expect, it } from 'vitest';
import { SUN_AZIMUTH_DEG, SUN_ELEVATION_DEG, sunDirection } from '../src/ui/morningLight';

describe('아침 해 방향', () => {
  it('해 고도는 요청 범위 6~10° 안의 가정값이고, 방향 벡터 높이가 그 고도와 맞는다', () => {
    expect(SUN_ELEVATION_DEG).toBeGreaterThanOrEqual(6);
    expect(SUN_ELEVATION_DEG).toBeLessThanOrEqual(10);
    const d = sunDirection();
    expect(d.length()).toBeCloseTo(1, 9);
    expect((Math.asin(d.y) * 180) / Math.PI).toBeCloseTo(SUN_ELEVATION_DEG, 9);
  });
  it('방위 100° (동남동) → 동(+x)쪽, 남(+z)쪽으로 조금', () => {
    expect(SUN_AZIMUTH_DEG).toBe(100);
    const d = sunDirection();
    expect(d.x).toBeGreaterThan(0.9);
    expect(d.z).toBeGreaterThan(0);
  });
});
