/**
 * 레이스 3D 재생: 이미 계산된 랩 결과(LapResult)를 시간으로 찾아보는 순수 함수 (화면·3D 없이 테스트 가능)
 *
 * 재생은 물리 계산을 다시 하지 않는다. lapsim 이 낸 점마다 누적 시간 t[i]·속도 v[i] 를 보간할 뿐이다.
 *
 * 구간 안 보간 (근거: lapsim.ts 5단계 dt = 2 ds / (v[i] + v[i+1])):
 *   이 dt 는 구간 안에서 가속도가 일정할 때(속도가 시간에 대해 직선) 정확히 맞는 값이다.
 *   그래서 같은 가정으로 τ 초 뒤 속도 v = v0 + aτ, 간 거리 d = v0 τ + ½ a τ², a = (v1 − v0) / dt 로 보간한다.
 *   τ = dt 이면 d = ds, v = v1 이 되어 다음 점과 정확히 이어진다.
 *
 * 시간 범위와 끝점:
 *   - 시간은 [0, lapTime] (lapTime = t[N]) 로 자른다. 0 보다 작으면 출발점, lapTime 보다 크면 끝점. NaN 은 0 으로 본다.
 *   - 점 N 은 "다음 바퀴 출발점" = 트랙 점 0 과 같은 자리 (lapsim.ts LapResult 주석). 그래서 끝점 위치는 출발점,
 *     속도는 v[N] (플라잉 랩이면 v[0] 과 거의 같다).
 *   - 시간이 정확히 t[i] 이면 그 점 i 를 돌려준다.
 */
import type { LapResult } from '../physics/lapsim';
import { headingAt } from './placement';

export interface LapSample {
  /** 자른 뒤 시간 (s) */
  time: number;
  /** 구간 시작 점 (0 ~ N−1). 끝점이면 N−1 */
  index: number;
  /** 구간 안 거리 비율 0~1 */
  frac: number;
  /** 출발선부터 간 거리 (m), 0 ~ length */
  distance: number;
  /** 랩 진행률 (거리 기준) 0~1 */
  progress: number;
  /** 속도 (m/s) */
  v: number;
  /** 물리 데이터 좌표 (m) */
  x: number;
  y: number;
  z: number;
  /** 진행 방향 (rad, 데이터 좌표 반시계 +) */
  heading: number;
}

/** 랩 한 바퀴 시간 (s) */
export function lapDuration(lap: LapResult): number {
  return lap.t[lap.t.length - 1];
}

/** t[k] ≤ time < t[k+1] 인 k (0 ~ N−1). time 은 [0, lapTime) 안이어야 한다 */
function segmentAt(t: number[], time: number): number {
  let lo = 0;
  let hi = t.length - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (t[mid] <= time) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** 두 각도 사이를 짧은 쪽으로 보간 */
export function lerpAngle(a: number, b: number, f: number): number {
  let d = b - a;
  d = Math.atan2(Math.sin(d), Math.cos(d));
  return a + d * f;
}

export function sampleLap(lap: LapResult, time: number): LapSample {
  const tr = lap.track;
  const n = tr.x.length;
  const T = lapDuration(lap);
  const tc = Math.min(Math.max(Number.isNaN(time) ? 0 : time, 0), T);
  let k: number;
  let frac: number;
  let v: number;
  if (tc >= T) {
    // 끝점 = 다음 바퀴 출발점 (점 N−1 → 0 구간의 끝)
    k = n - 1;
    frac = 1;
    v = lap.v[n];
  } else {
    k = segmentAt(lap.t, tc);
    const dt = lap.t[k + 1] - lap.t[k];
    const v0 = lap.v[k];
    const v1 = lap.v[k + 1];
    const tau = tc - lap.t[k];
    if (dt > 0 && Number.isFinite(dt)) {
      const a = (v1 - v0) / dt;
      v = v0 + a * tau;
      const d = v0 * tau + 0.5 * a * tau * tau;
      frac = Math.min(Math.max(d / tr.ds, 0), 1);
    } else {
      v = v0;
      frac = 0;
    }
  }
  const j = (k + 1) % n;
  const lerp = (arr: number[]): number => arr[k] + (arr[j] - arr[k]) * frac;
  const distance = Math.min(tr.s[k] + tr.ds * frac, tr.length);
  const zArr = tr.z;
  return {
    time: tc,
    index: k,
    frac,
    distance,
    progress: tr.length > 0 ? distance / tr.length : 0,
    v,
    x: lerp(tr.x),
    y: lerp(tr.y),
    z: zArr ? lerp(zArr) : 0,
    heading: lerpAngle(headingAt(tr, k), headingAt(tr, j), frac),
  };
}

/**
 * 바퀴 회전각 (rad, 차 GLB 의 Wheel_* rotation.z).
 * 근거: 차 앞 = +x, 위 = +y, 바퀴 축 = z (GLB extras axis "z", README "rotation.z 로 굴러감").
 * 바퀴가 +x 로 미끄럼 없이 구르면 땅에 닿는 점(중심에서 −y 쪽)의 속도가 0 이어야 하므로
 * ω × (0, −r, 0) = (ω r, 0, 0) = (−v, 0, 0) → ω = −v / r. 따라서 각도 = −거리 / 반지름 (2π 로 접음).
 * 거리는 레이싱 라인 거리를 네 바퀴에 똑같이 쓴다 (코너 안쪽·바깥쪽 바퀴 거리 차는 무시하는 근사).
 */
export function wheelAngle(distance: number, radius: number): number {
  if (!(radius > 0)) return 0;
  const a = -(distance / radius) % (2 * Math.PI);
  return a === 0 ? 0 : a; // −0 정리
}

/**
 * 거리 d (m, 출발선부터) 에 도달하는 시간 (s). sampleLap 의 거리 계산을 거꾸로 푼 것 (같은 등가속도 가정):
 *   d − s[k] = v0 τ + ½ a τ² → τ = (−v0 + √(v0² + 2a·Δd)) / a  (a ≈ 0 이면 Δd / v0)
 * d 는 [0, length] 로 자른다. 셋업을 바꿀 때 같은 거리(진행률) 위치에서 이어 재생하는 데 쓴다.
 */
export function timeAtDistance(lap: LapResult, d: number): number {
  const tr = lap.track;
  const n = tr.x.length;
  const T = lapDuration(lap);
  const dc = Math.min(Math.max(Number.isNaN(d) ? 0 : d, 0), tr.length);
  if (dc >= tr.length) return T;
  let k = Math.min(Math.floor(dc / tr.ds), n - 1);
  while (k > 0 && tr.s[k] > dc) k--;
  while (k < n - 1 && tr.s[k + 1] <= dc) k++;
  const dd = dc - tr.s[k];
  const dt = lap.t[k + 1] - lap.t[k];
  const v0 = lap.v[k];
  const a = (lap.v[k + 1] - v0) / dt;
  let tau: number;
  if (Math.abs(a) < 1e-9) tau = v0 > 0 ? dd / v0 : 0;
  else tau = (-v0 + Math.sqrt(Math.max(v0 * v0 + 2 * a * dd, 0))) / a;
  return Math.min(lap.t[k] + Math.min(Math.max(tau, 0), dt), T);
}
