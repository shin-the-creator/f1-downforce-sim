/**
 * 미니맵 좌표 변환 (순수 함수, DOM 없음)
 * 서킷 좌표 (x 동쪽, y 북쪽, m) → 캔버스 픽셀 (오른쪽 +x, 아래 +y).
 * - y 축 반전: 북쪽이 위
 * - 종횡비 유지: x·y 에 같은 축척
 * - 가장자리 여백 pad px 안에 서킷 전체가 들어가고 가운데 정렬
 */
export interface Bounds { minX: number; maxX: number; minY: number; maxY: number }
export interface MapTransform { s: number; ox: number; oy: number }

export function boundsOf(xs: ArrayLike<number>, ys: ArrayLike<number>): Bounds {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < xs.length; i++) {
    minX = Math.min(minX, xs[i]); maxX = Math.max(maxX, xs[i]);
    minY = Math.min(minY, ys[i]); maxY = Math.max(maxY, ys[i]);
  }
  return { minX, maxX, minY, maxY };
}

export function fitTransform(b: Bounds, w: number, h: number, pad: number): MapTransform {
  const bw = Math.max(1e-9, b.maxX - b.minX);
  const bh = Math.max(1e-9, b.maxY - b.minY);
  const s = Math.max(0, Math.min((w - 2 * pad) / bw, (h - 2 * pad) / bh));
  return { s, ox: (w - bw * s) / 2 - b.minX * s, oy: (h + bh * s) / 2 + b.minY * s };
}

export function toCanvas(t: MapTransform, x: number, y: number): [number, number] {
  return [t.ox + x * t.s, t.oy - y * t.s];
}

/**
 * 주행선 위 거리 s 의 위치와 진행 방향 (선형 보간, 한 바퀴 넘으면 감음)
 * xs/ys: 등간격 ds 의 닫힌 선, length: 한 바퀴 길이
 * heading: 서킷 좌표의 진행 방향 (rad, +x 기준 반시계)
 */
export function poseAt(xs: ArrayLike<number>, ys: ArrayLike<number>, ds: number, length: number, s: number): { x: number; y: number; heading: number } {
  const n = xs.length;
  const sw = ((s % length) + length) % length;
  const k = Math.min(n - 1, Math.floor(sw / ds));
  const j = (k + 1) % n;
  const f = Math.min(1, Math.max(0, (sw - k * ds) / ds));
  return {
    x: xs[k] + (xs[j] - xs[k]) * f,
    y: ys[k] + (ys[j] - ys[k]) * f,
    heading: Math.atan2(ys[j] - ys[k], xs[j] - xs[k]),
  };
}

/** 캔버스에서 그릴 화살표 각도 (y 축 반전 때문에 부호가 바뀜) */
export const canvasAngle = (heading: number): number => -heading;
