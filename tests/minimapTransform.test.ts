import { describe, expect, it } from 'vitest';
import { boundsOf, canvasAngle, fitTransform, poseAt, toCanvas } from '../src/ui/minimapTransform';

describe('미니맵 좌표 변환', () => {
  const b = { minX: -100, maxX: 300, minY: 0, maxY: 200 }; // 가로 400 m × 세로 200 m
  it('y 축 반전: 북쪽(+y)이 캔버스 위쪽(작은 y)', () => {
    const t = fitTransform(b, 200, 200, 10);
    expect(toCanvas(t, 0, 200)[1]).toBeLessThan(toCanvas(t, 0, 0)[1]);
  });
  it('종횡비 유지 + 여백 안에 전체가 들어가고 가운데 정렬', () => {
    const t = fitTransform(b, 200, 200, 10);
    const [x0, y0] = toCanvas(t, b.minX, b.maxY);
    const [x1, y1] = toCanvas(t, b.maxX, b.minY);
    expect(x0).toBeCloseTo(10);
    expect(x1).toBeCloseTo(190);
    expect((x1 - x0) / (y1 - y0)).toBeCloseTo(2); // 400:200
    expect(y0).toBeCloseTo(100 - 45);
    expect(y1).toBeCloseTo(100 + 45);
  });
  it('세로로 긴 지도도 여백 안', () => {
    const t = fitTransform({ minX: 0, maxX: 10, minY: 0, maxY: 100 }, 300, 120, 8);
    expect(toCanvas(t, 0, 100)[1]).toBeCloseTo(8);
    expect(toCanvas(t, 0, 0)[1]).toBeCloseTo(112);
  });
  it('boundsOf', () => {
    expect(boundsOf([1, -2, 3], [5, 0, -1])).toEqual({ minX: -2, maxX: 3, minY: -1, maxY: 5 });
  });
  it('현재 위치 보간·한 바퀴 감기·진행 방향', () => {
    // 한 변 10 m 정사각형, ds 10, 길이 40
    const xs = [0, 10, 10, 0], ys = [0, 0, 10, 10];
    expect(poseAt(xs, ys, 10, 40, 5)).toMatchObject({ x: 5, y: 0, heading: 0 });
    const p = poseAt(xs, ys, 10, 40, 15);
    expect(p.x).toBeCloseTo(10);
    expect(p.y).toBeCloseTo(5);
    expect(p.heading).toBeCloseTo(Math.PI / 2);
    expect(poseAt(xs, ys, 10, 40, 45).x).toBeCloseTo(5); // 한 바퀴 넘김
    expect(poseAt(xs, ys, 10, 40, -5).y).toBeCloseTo(5); // 음수 거리
    expect(canvasAngle(Math.PI / 2)).toBeCloseTo(-Math.PI / 2); // 북쪽 = 캔버스 위
  });
});
