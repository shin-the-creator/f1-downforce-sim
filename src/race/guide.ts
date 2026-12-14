/**
 * 주행 가이드: 차 앞쪽 도로에 놓는 짧은 띠 조각들 (화면·3D 없이 테스트 가능한 순수 함수)
 *
 * - 선: 지금 재생 중인 랩 결과의 주행선(lap.track.x/y). 셋업별 최소 시간 라인이면 그 선, 고정 근사 라인이면 그 선.
 * - 색 구분: 랩 결과의 주행 상태(lap.regime)를 그대로 쓴다. 새 물리 계산은 하지 않는다.
 *     brake  → 제동 구간,  corner → 코너 (그립 한계 속도로 도는 곳),  accel·top → 가속·최고 속도
 * - 조각은 서킷 위 고정 거리(조각+틈 간격의 배수)에서 시작해, 차가 달려도 조각이 도로에 붙어 있는 것처럼 보인다.
 * 길이·간격·범위는 화면에서 읽기 쉽게 고른 가정값이다.
 */
import type { LapResult } from '../physics/lapsim';

export type GuideKind = 'brake' | 'corner' | 'accel';

export interface GuideOptions {
  /** 차 원점에서 이만큼 앞부터 (m). 가정값: 앞바퀴(1.7 m)와 앞 날개 끝 앞 */
  startAhead: number;
  /** 이만큼 앞까지 (m). 가정값 */
  range: number;
  /** 조각 길이 (m). 가정값 */
  dash: number;
  /** 조각 사이 틈 (m). 가정값 */
  gap: number;
  /** 조각 안 점 간격 (m): 곡선·경사를 따라가도록 잘게. 가정값 */
  step: number;
}

export const GUIDE_DEFAULTS: GuideOptions = { startAhead: 4, range: 120, dash: 3, gap: 2, step: 0.5 };

export interface GuidePoint {
  /** 물리 데이터 좌표 (m) */
  x: number;
  y: number;
  /** 진행 방향 (rad) */
  heading: number;
  /** 서킷 거리 (m, 0 ~ length) */
  s: number;
}

export interface GuideDash {
  kind: GuideKind;
  points: GuidePoint[];
}

/** 주행 상태 → 가이드 종류 */
export function guideKind(regime: string): GuideKind {
  return regime === 'brake' ? 'brake' : regime === 'corner' ? 'corner' : 'accel';
}

/** 거리 s (한 바퀴를 넘으면 다시 처음부터) 의 선 위 점 (앞뒤 점 직선 보간) */
export function pointAtDistance(lap: LapResult, s: number): GuidePoint & { index: number } {
  const tr = lap.track;
  const n = tr.x.length;
  const L = tr.length;
  const sw = ((s % L) + L) % L;
  const k = Math.min(n - 1, Math.floor(sw / tr.ds));
  const j = (k + 1) % n;
  const f = Math.min(1, Math.max(0, (sw - tr.s[k]) / tr.ds));
  const x = tr.x[k] + (tr.x[j] - tr.x[k]) * f;
  const y = tr.y[k] + (tr.y[j] - tr.y[k]) * f;
  return { x, y, heading: Math.atan2(tr.y[j] - tr.y[k], tr.x[j] - tr.x[k]), s: sw, index: k };
}

/** 차가 거리 carS 에 있을 때 보여 줄 가이드 조각들 */
export function guideDashes(lap: LapResult, carS: number, opt: GuideOptions = GUIDE_DEFAULTS): GuideDash[] {
  const period = opt.dash + opt.gap;
  const from = carS + opt.startAhead;
  const to = carS + opt.startAhead + opt.range;
  const out: GuideDash[] = [];
  for (let a = Math.ceil(from / period) * period; a < to; a += period) {
    const b = Math.min(a + opt.dash, to);
    const points: GuidePoint[] = [];
    const m = Math.max(1, Math.ceil((b - a) / opt.step));
    for (let q = 0; q <= m; q++) {
      const p = pointAtDistance(lap, a + ((b - a) * q) / m);
      points.push({ x: p.x, y: p.y, heading: p.heading, s: p.s });
    }
    const mid = pointAtDistance(lap, (a + b) / 2);
    out.push({ kind: guideKind(lap.regime[mid.index]), points });
  }
  return out;
}
