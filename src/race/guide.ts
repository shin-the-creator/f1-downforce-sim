/**
 * 주행 가이드: 차 앞쪽 도로에 놓는 짧은 띠 조각들 (화면·3D 없이 테스트 가능한 순수 함수)
 *
 * - 선: 지금 재생 중인 랩 결과의 주행선(lap.track.x/y). 셋업별 최소 시간 라인이면 그 선, 고정 근사 라인이면 그 선.
 * - 색 구분: 지금 차 속도와 그 조각 자리의 랩 결과 속도(lap.v)를 비교한다 (새 물리 계산 없음).
 *     조각 속도가 지금보다 많이 낮음 → 빨강(그 전에 줄여야 함), 조금 낮음 → 노랑, 같거나 높음 → 초록.
 *     차가 감속해 그 속도에 가까워지면 같은 조각이 빨강 → 노랑 → 초록으로 바뀐다. 기준 비율은 가정값.
 *     brake  → 제동 구간,  corner → 코너 (그립 한계 속도로 도는 곳),  accel·top → 가속·최고 속도
 * - 조각은 서킷 위 고정 거리(조각+틈 간격의 배수)에서 시작해, 차가 달려도 조각이 도로에 붙어 있는 것처럼 보인다.
 * - 세움 → 눕힘: 멀리 있는 조각은 가까운 끝(경첩)을 도로에 붙인 채 세워 두고(90°), 차가 다가오면 앞으로 넘어져 도로에 눕는다(0°).
 *   경첩은 늘 도로 위라 조각이 뜨지 않는다. 세운 조각은 차에서 보면 정면을 보는 판이다.
 * 길이·간격·범위·세움/눕힘 거리는 화면에서 읽기 쉽게 고른 가정값이다.
 */
import type { LapResult } from '../physics/lapsim';

export type GuideKind = 'brake' | 'corner' | 'accel';

export interface GuideOptions {
  /** 차 원점에서 이만큼 앞부터 (m). 가정값: 앞바퀴(1.7 m)와 앞 날개 끝 앞 */
  startAhead: number;
  /** 이만큼 앞까지 (m). 가정값 */
  range: number;
  /** 조각 길이 (m) = 세웠을 때 높이. 가정값: 세운 조각이 장대가 아니라 낮은 도미노 판으로 보이도록 */
  dash: number;
  /** 조각 사이 틈 (m). 가정값 */
  gap: number;
  /** 조각 안 점 간격 (m): 곡선·경사를 따라가도록 잘게. 가정값 */
  step: number;
  /** 조각 시작이 차에서 이 거리 안이면 완전히 눕는다 (m). 가정값 */
  flatWithin: number;
  /** 이 거리보다 멀면 완전히 서 있다 (m). 가정값. 사이에서는 부드럽게 넘어진다 */
  uprightBeyond: number;
}

export const GUIDE_DEFAULTS: GuideOptions = { startAhead: 4, range: 120, dash: 1.5, gap: 1.0, step: 0.25, flatWithin: 20, uprightBeyond: 45 };

/** 차에서 조각 시작까지 거리 → 세운 각도 (rad, 0 = 누움, π/2 = 섬). 부드러운 계단 함수 */
export function guideTilt(ahead: number, opt: GuideOptions = GUIDE_DEFAULTS): number {
  const t = Math.min(1, Math.max(0, (ahead - opt.flatWithin) / (opt.uprightBeyond - opt.flatWithin)));
  return (Math.PI / 2) * t * t * (3 - 2 * t);
}

export interface GuidePoint {
  /** 물리 데이터 좌표 (m) */
  x: number;
  y: number;
  /** 진행 방향 (rad) */
  heading: number;
  /** 서킷 거리 (m, 0 ~ length) */
  s: number;
  /** 도로 위로 올릴 높이 (m): 세운 조각에서 경첩부터의 높이. 누우면 0 */
  up: number;
}

export interface GuideDash {
  kind: GuideKind;
  /** 세운 각도 (rad, 0 = 누움) */
  tilt: number;
  points: GuidePoint[];
}

/** 색 기준 (조각 속도 / 지금 차 속도). 가정값 */
export const GUIDE_SPEED_RATIO = { red: 0.9, yellow: 0.98 };

/** 조각 자리 속도와 지금 차 속도 → 가이드 색 종류 */
export function speedKind(vDash: number, vCar: number): GuideKind {
  const r = vDash / Math.max(1e-6, vCar);
  return r < GUIDE_SPEED_RATIO.red ? 'brake' : r < GUIDE_SPEED_RATIO.yellow ? 'corner' : 'accel';
}

/** 거리 s 의 랩 결과 속도 (앞뒤 점 직선 보간, m/s) */
export function speedAt(lap: LapResult, s: number): number {
  const p = pointAtDistance(lap, s);
  const tr = lap.track;
  const f = Math.min(1, Math.max(0, (p.s - tr.s[p.index]) / tr.ds));
  return lap.v[p.index] + (lap.v[p.index + 1] - lap.v[p.index]) * f;
}

/** 주행 상태 → 가이드 종류 (예전 색 기준, 참고용) */
export function guideKind(regime: string): GuideKind {
  return regime === 'brake' ? 'brake' : regime === 'corner' ? 'corner' : 'accel';
}

/** 거리 s (한 바퀴를 넘으면 다시 처음부터) 의 선 위 점 (앞뒤 점 직선 보간) */
export function pointAtDistance(lap: LapResult, s: number): Omit<GuidePoint, 'up'> & { index: number } {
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
  const vCar = speedAt(lap, carS);
  for (let a = Math.ceil(from / period) * period; a < to; a += period) {
    const b = Math.min(a + opt.dash, to);
    const tilt = guideTilt(a - carS, opt);
    const points: GuidePoint[] = [];
    const m = Math.max(1, Math.ceil((b - a) / opt.step));
    for (let q = 0; q <= m; q++) {
      // 경첩(a)에서 조각을 따라 u 만큼: 도로 방향으로 u·cos, 위로 u·sin
      const u = ((b - a) * q) / m;
      const p = pointAtDistance(lap, a + u * Math.cos(tilt));
      points.push({ x: p.x, y: p.y, heading: p.heading, s: p.s, up: u * Math.sin(tilt) });
    }
    const mid = pointAtDistance(lap, (a + b) / 2);
    out.push({ kind: speedKind(speedAt(lap, mid.s), vCar), tilt, points });
  }
  return out;
}
