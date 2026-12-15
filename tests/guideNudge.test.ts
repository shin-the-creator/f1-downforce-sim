import { describe, expect, it } from 'vitest';
import { guideNudge } from '../src/race/guide';

describe('가이드 조각 옆으로 밀기 (연석·흰 선 겹침 방지)', () => {
  // 왼쪽 법선 (0, 1): y ≥ 2 부터 연석이라고 하자
  const clean = (_x: number, y: number) => y < 2;
  it('겹치지 않으면 그대로', () => {
    expect(guideNudge(0, 0, 0, 1, 0.5, clean)).toBe(0);
  });
  it('한쪽 끝이 연석에 걸치면 반대쪽으로 가장 조금 민다', () => {
    const d = guideNudge(0, 1.8, 0, 1, 0.5, clean);
    expect(d).toBeLessThan(0);
    expect(1.8 + d + 0.5).toBeLessThan(2);
    expect(1.8 + d + 0.5 + 0.05).toBeGreaterThanOrEqual(2);
  });
  it('최대 거리 안에 맨 노면이 없으면 그대로', () => {
    expect(guideNudge(0, 5, 0, 1, 0.5, clean)).toBe(0);
  });
});
