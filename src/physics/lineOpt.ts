/**
 * 셋업별 근사 최소 시간 주행선 (다이나믹 레이싱 라인)
 *
 * 기존 근사 레이싱 라인(track.ts approximateRacingLine)은 한 바퀴 전체의 곡률 제곱 합을 똑같이 줄인다.
 * 그런데 랩타임에 중요한 곳은 타이어 그립을 다 쓰는 곳(코너·제동)이고, 엔진 힘이 한계인 고속 구간의 곡률은
 * 랩타임에 거의 영향이 없다. 그래서 다음을 되풀이한다:
 *
 *   1) 지금 선으로 랩을 계산한다 (simulateLap, 셋업의 다운포스·항력·마찰이 들어감)
 *   2) 점마다 가중치 w = 바닥값 + (1 − 바닥값) × u,  u = (v / v한계)² (가로 그립을 쓰는 비율), 제동 중이면 u = 1
 *   3) Σ w_i |Q_{i−1} − 2Q_i + Q_{i+1}|² (가중 곡률 제곱 합) 을 트랙 폭 안에서 경사하강으로 줄인 새 선을 만든다
 *   4) 새 선의 랩타임이 더 짧을 때만 받아들인다 (그래서 결과는 기존 선보다 느려지지 않는다)
 *
 * 셋업이 바뀌면 어디서 그립이 한계인지(u)가 바뀌어 선도 달라진다.
 * 한계: 최소 시간 최적화를 정확히 푼 것이 아니라 근사다 (연석 미사용, 여유 1.25 m 는 기존 가정값 그대로).
 * 가중치 지수 2, 바닥값 0.05, 반복 횟수는 몬차·모나코에서 시험해 고른 가정값이다
 * (지수 4·8 은 시험에서 오히려 느려져 받아들여지지 않았다).
 */
import { carAero, effectiveMu, type AeroSetup, type WingTable } from './aero';
import { simulateLap, type LapResult, type PointAero } from './lapsim';
import { DEFAULT_MODEL, type ModelParams } from './model';
import type { CarParams, Environment } from './params';
import { approximateRacingLine, buildTrack, centerlineNormals, type CenterlinePoint, type Track } from './track';

export interface LineOptOptions {
  /** 바깥 반복 (랩 계산 → 가중치 → 새 선) 횟수. 가정값 */
  rounds?: number;
  /** 한 번 선을 만들 때 경사하강 반복 횟수. 가정값 */
  innerIterations?: number;
  /** 가중치 바닥값 (그립을 안 쓰는 곳도 조금은 곧게). 가정값 */
  floor?: number;
  /** 그립 사용 비율 지수. 가정값 */
  power?: number;
  /** 트랙 가장자리 여유 (m). 기존 approximateRacingLine 과 같은 가정값 */
  marginM?: number;
  /** 시작 선 (중심선 점마다 왼쪽 + 옮김 m). 없으면 기존 근사 레이싱 라인 */
  start?: number[];
  /** 진행 알림 (0~1) */
  onProgress?: (f: number) => void;
}

export interface LineOptResult {
  /** 중심선 점마다 왼쪽 + 옮김 (m) */
  offset: number[];
  track: Track;
  lap: LapResult;
  /** 시작 선(기존 근사 레이싱 라인)의 랩타임 */
  startLapTime: number;
  /** 받아들인 바깥 반복 수 */
  accepted: number;
}

/** 점마다 가중치로 곡률 제곱 합을 줄인 선 (트랙 폭 [lo, hi] 안) */
export function weightedCurvatureLine(cl: CenterlinePoint[], w: number[], init: number[], iterations: number, marginM: number): number[] {
  const n = cl.length;
  const { nx, ny } = centerlineNormals(cl);
  const lo = cl.map((p) => -Math.max(0, p.wRight - marginM));
  const hi = cl.map((p) => Math.max(0, p.wLeft - marginM));
  const a = init.map((v, i) => Math.min(hi[i], Math.max(lo[i], v)));
  const qx = cl.map((p, i) => p.x + a[i] * nx[i]);
  const qy = cl.map((p, i) => p.y + a[i] * ny[i]);
  const dx = new Array<number>(n).fill(0);
  const dy = new Array<number>(n).fill(0);
  const I = (k: number) => ((k % n) + n) % n;
  const step = 0.05; // w ≤ 1 일 때 기존 approximateRacingLine 과 같은 보폭 (안정 조건 1/16 보다 작게)
  for (let t = 0; t < iterations; t++) {
    // 가중 2차 차분 w_j D_j 를 먼저 구하고, 기울기 g_i = w_{i−1}D_{i−1} − 2 w_i D_i + w_{i+1}D_{i+1} (법선 성분)
    for (let i = 0; i < n; i++) {
      dx[i] = w[i] * (qx[I(i - 1)] - 2 * qx[i] + qx[I(i + 1)]);
      dy[i] = w[i] * (qy[I(i - 1)] - 2 * qy[i] + qy[I(i + 1)]);
    }
    for (let i = 0; i < n; i++) {
      const gx = dx[I(i - 1)] - 2 * dx[i] + dx[I(i + 1)];
      const gy = dy[I(i - 1)] - 2 * dy[i] + dy[I(i + 1)];
      a[i] = Math.min(hi[i], Math.max(lo[i], a[i] - step * (gx * nx[i] + gy * ny[i])));
      qx[i] = cl[i].x + a[i] * nx[i];
      qy[i] = cl[i].y + a[i] * ny[i];
    }
  }
  return a;
}

/** 랩 결과 → 중심선 점마다 가중치 (거리 비율로 대응시키는 근사, 앞뒤 3점 평균) */
export function gripWeights(lap: LapResult, nCl: number, power: number, floor: number): number[] {
  const N = lap.v.length - 1;
  const u = new Array<number>(nCl);
  for (let i = 0; i < nCl; i++) {
    const j = Math.min(N - 1, Math.round((i / nCl) * N));
    const lim = lap.vLimit[j];
    const q = lim > 0 && Number.isFinite(lim) ? Math.min(1, lap.v[j] / lim) : 0;
    u[i] = lap.regime[j] === 'brake' ? 1 : q ** power;
  }
  const h = 3;
  return u.map((_, i) => {
    let s = 0;
    for (let k = -h; k <= h; k++) s += u[(i + k + nCl) % nCl];
    return floor + (1 - floor) * (s / (2 * h + 1));
  });
}

/** 셋업(공기력·마찰)에 맞춘 근사 최소 시간 선 */
export function optimizeLine(
  name: string,
  source: string,
  cl: CenterlinePoint[],
  car: CarParams,
  env: Environment,
  aero: PointAero,
  opt: LineOptOptions = {},
): LineOptResult {
  const rounds = opt.rounds ?? 25;
  const inner = opt.innerIterations ?? 3000;
  const floor = opt.floor ?? 0.05;
  const power = opt.power ?? 2;
  const margin = opt.marginM ?? 1.25;
  let offset = opt.start ?? approximateRacingLine(cl, margin).offset;
  let track = buildTrack(name, source, cl, { lineOffset: offset });
  let lap = simulateLap(track, car, env, aero);
  const startLapTime = lap.lapTime;
  let accepted = 0;
  for (let r = 0; r < rounds; r++) {
    const w = gripWeights(lap, cl.length, power, floor);
    const cand = weightedCurvatureLine(cl, w, offset, inner, margin);
    const t2 = buildTrack(name, source, cl, { lineOffset: cand });
    const l2 = simulateLap(t2, car, env, aero);
    opt.onProgress?.((r + 1) / rounds);
    if (l2.lapTime < lap.lapTime) {
      offset = cand;
      track = t2;
      lap = l2;
      accepted++;
    } else break; // 더 빨라지지 않으면 멈춘다
  }
  return { offset, track, lap, startLapTime, accepted };
}

/** 셋업 하나로 그 셋업의 근사 최소 시간 선을 찾고 플라잉 랩을 계산 (runSetup 과 같은 공기력·마찰 계산) */
export function runSetupDynamicLine(
  name: string,
  source: string,
  cl: CenterlinePoint[],
  setup: AeroSetup,
  wing: WingTable,
  p: ModelParams = DEFAULT_MODEL,
  opt: LineOptOptions = {},
): LineOptResult {
  const aero = carAero(setup, wing, p.aero);
  const mu = effectiveMu(p.car.mu, aero.balance, p.aero, p.balanceAffectsGrip);
  return optimizeLine(name, source, cl, p.car, p.env, { cls: aero.cls, cds: aero.cds, mu }, opt);
}
