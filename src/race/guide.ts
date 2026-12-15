/**
 * 주행 가이드: 차 앞쪽 도로에 놓는 짧은 띠 조각들 (화면·3D 없이 테스트 가능한 순수 함수)
 *
 * - 선: 지금 재생 중인 랩 결과의 주행선(lap.track.x/y). 셋업별 최소 시간 라인이면 그 선, 고정 근사 라인이면 그 선.
 * - 색 구분 (실시간): 지금 차 속도 v 와 앞쪽 조각 자리의 한계 속도 v_lim (랩 결과 lap.v: 코너 그립 한계·제동을 반영한 최고 속도)을 비교.
 *     그 자리까지 남은 거리 d 에서 v_lim 으로 줄이는 데 필요한 감속도 a_req = (v² − v_lim²) / (2d) 를
 *     이 랩에서 실제로 낸 최대 감속도 a_max (lap.v 에서 계산, 새 물리 계산 없음) 와 비교한다.
 *       v_lim ≥ v                     → 초록 (지금 속도로 통과 가능, 가속)
 *       a_req < redShare · a_max       → 노랑 (감속 준비·리프트 오프)
 *       a_req ≥ redShare · a_max       → 빨강 (지금 브레이크를 밟아야 함)
 *     차가 빠를수록 a_req 가 커져 빨강이 더 멀리서부터, 더 길게 나타난다. redShare 는 가정값.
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

/** 빨강 기준: 필요한 감속도가 이 랩 최대 감속도의 이 비율 이상. 가정값 */
export const GUIDE_RED_SHARE = 0.75;
/** 초록 판정 여유 (m/s): 한계 속도가 이만큼 낮아도 초록. 가정값 (속도 보간 오차 흡수) */
export const GUIDE_GREEN_MARGIN = 0.3;

/** 이 랩에서 낸 최대 감속도 (m/s², lap.v 의 이웃 점 차이로 계산) */
export function maxDecel(lap: LapResult): number {
  let a = 0;
  const v = lap.v;
  const ds = lap.track.ds;
  for (let i = 0; i + 1 < v.length; i++) a = Math.max(a, (v[i] * v[i] - v[i + 1] * v[i + 1]) / (2 * ds));
  return a;
}

/** 실시간 색: 지금 속도 vCar, 거리 d 앞의 한계 속도 vLim, 최대 감속도 aMax */
export function brakeKind(vCar: number, vLim: number, d: number, aMax: number, redShare = GUIDE_RED_SHARE): GuideKind {
  if (vLim >= vCar - GUIDE_GREEN_MARGIN) return 'accel';
  const aReq = (vCar * vCar - vLim * vLim) / (2 * Math.max(d, 0.1));
  return aReq >= redShare * aMax ? 'brake' : 'corner';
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
  const aMax = maxDecel(lap);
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
    // 조각 시작(가까운 끝)까지 거리와 그 자리 한계 속도
    out.push({ kind: brakeKind(vCar, speedAt(lap, a), a - carS, aMax), tilt, points });
  }
  return out;
}

/** 가이드 조각을 옆으로 밀어 볼 최대 거리 (m). 가정값: 연석 폭(1.2 m)보다 작게, 흰 선(폭 0.25 m + 0.1 m)과 조각 반폭을 비킬 만큼 */
export const GUIDE_NUDGE_MAX = 0.8;
/** 옆으로 미는 간격 (m). 가정값 */
export const GUIDE_NUDGE_STEP = 0.05;

/**
 * 가이드 조각 한 단면을 옆으로 얼마나 밀지 (m, 왼쪽 법선 (nx, ny) 방향 +).
 * 주행선이 노면 가장자리에 붙는 코너에서 폭 GUIDE_WIDTH 조각의 한쪽 끝이 연석·흰 선 위로 올라가 겹쳐 보였다.
 * clean(x, y) 가 양 끝 모두 참(맨 노면)이 되는 가장 작은 이동을 고른다. 그런 자리가 GUIDE_NUDGE_MAX 안에 없으면 0 (그대로).
 * 화면 표시만 바꾸며 주행선·물리·랩타임은 그대로다.
 */
export function guideNudge(x: number, y: number, nx: number, ny: number, halfW: number, clean: (x: number, y: number) => boolean): number {
  const ok = (d: number) => clean(x + (d - halfW) * nx, y + (d - halfW) * ny) && clean(x + (d + halfW) * nx, y + (d + halfW) * ny);
  if (ok(0)) return 0;
  for (let k = 1; k * GUIDE_NUDGE_STEP <= GUIDE_NUDGE_MAX + 1e-9; k++) {
    const d = k * GUIDE_NUDGE_STEP;
    if (ok(-d)) return -d;
    if (ok(d)) return d;
  }
  return 0;
}
