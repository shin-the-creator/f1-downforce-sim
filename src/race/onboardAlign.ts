/**
 * 온보드 녹음 ↔ 시뮬레이션 랩 시간 정렬.
 *  - 시뮬레이션: 랩 결과의 세로 가속도를 GRID_S 간격으로 다시 표본화해 제동 시작(직선 끝) 시각을 찾는다.
 *  - 녹음: tools/audio/analyze_onboard.py 가 미리 찾은 제동 후보 (직선 고회전 평탄 끝 + 음높이 하강, 신뢰도 포함).
 *  - 두 제동 목록을 시간 순서대로 짝지어(순서 뒤집힘 없음) 기준점을 만들고, 기준점 사이는 직선으로 잇는다.
 *    → 녹음 위치 = map(시뮬레이션 시각), 재생 속도 = 그 구간 기울기 (단조 증가, 역행 없음).
 *  - 짝 판정에 '전체 비율 위치에서 몇 초 이내' 같은 위치 허용폭은 쓰지 않는다.
 *    짝 사이 구간 재생 속도(음높이 유지 늘이기 정도)와 녹음 범위만 제약하고, 순서를 지키며 짝 수 최대 → 속도 편차 최소를 고른다.
 *  - 짝지은 기준점에서는 매핑 후 출력 시각 = 시뮬레이션 시각이다 (구성상 0). 실제 출력 오차는 tools/audio/eval_alignment.py 가
 *    매핑을 적용해 만든 출력 음원에서 사건을 다시 찾아 잰다.
 *  - 짝이 MIN_PAIRS 보다 적으면 기존 전체 녹음 매핑(녹음 길이 / 랩타임 비율 한 개)으로 돌아간다.
 * 모든 임계값은 가정값이다 (녹음·랩 결과를 보고 정함, 측정 근거 아님).
 */
import type { LapResult } from '../physics/lapsim';

/** 시뮬레이션 가속도 표본화 간격 (s, 가정값: 요청 범위 20~50 ms 의 하한) */
export const GRID_S = 0.02;
/** 제동 시작 판정: 세로 가속도가 이 값 아래로 내려가는 순간 (m/s², 가정값: 약 1.5 g) */
export const SIM_BRAKE_A = -15;
/** 그 앞에 가속도가 이 값 이상인 구간(직선)이 SIM_STRAIGHT_S 이상 있어야 제동 시작으로 본다 (가정값) */
export const SIM_STRAIGHT_A = -2;
export const SIM_STRAIGHT_S = 1.5;
/** 정렬에 쓰는 녹음 제동 후보의 최소 신뢰도 (가정값) */
export const MIN_CONF = 0.6;
/** 구간 재생 속도 허용 범위 (전체 비율 대비 배수, 가정값: 음높이 유지 늘이기를 최소로) */
export const RATE_REL_MIN = 0.75;
export const RATE_REL_MAX = 1.33;
/** 정렬 성공 판정 허용 오차 (s): 사용자가 정한 허용 기준 ±0.5 s (측정값 아님). 짝짓기 자체에는 쓰지 않는다 */
export const ALIGN_TOL_S = 0.5;

/**
 * 사건 하나의 정렬 성공 판정 (tools/audio/eval_alignment.py 와 같은 규칙).
 * 성공 = 기준점으로 짝지은 사건 + |매핑 후 출력 잔여| ≤ 허용 + 원본 사건 시각 불확실성 ≤ 허용.
 * 짝이 아닌 사건은 잔여가 작아도 성공이 아니다 (신뢰도 낮은 사건·다른 코너를 억지로 성공 처리하지 않음).
 */
export function judgeEvent(e: { anchor: boolean; residual: number | null; unc: number | null }, tol = ALIGN_TOL_S): boolean {
  return e.anchor && e.residual !== null && Math.abs(e.residual) <= tol && e.unc !== null && e.unc <= tol;
}

/** 구간 정렬을 쓰는 최소 짝 수 (가정값) */
export const MIN_PAIRS = 3;

export interface RecBrake {
  t: number;
  conf: number;
}
export interface Anchor {
  sim: number;
  rec: number;
}
export interface Alignment {
  mode: 'segment' | 'linear';
  /** 기준점 (sim, rec 모두 증가). 첫 짝 앞·마지막 짝 뒤는 전체 비율로 늘인 시작·끝 점 */
  anchors: Anchor[];
  /** 구간 정렬을 못 쓴 이유 (mode = linear 일 때) */
  reason: string;
  /** 짝지은 제동: 시뮬레이션 시각, 녹음 시각, 전체 비율 매핑과의 차이 (s) */
  pairs: { sim: number; rec: number; shift: number }[];
  /** 구간 재생 속도 최소·최대 */
  rateMin: number;
  rateMax: number;
}

/** 시뮬레이션 랩의 제동 시작 시각 (s). GRID_S 간격으로 세로 가속도를 표본화 (점 사이 값은 그 구간 값) */
export function simBrakeTimes(lap: LapResult): number[] {
  const T = lap.t[lap.t.length - 1];
  const out: number[] = [];
  let k = 0;
  let straight = 0;
  for (let time = 0; time < T; time += GRID_S) {
    while (k < lap.aLong.length - 1 && lap.t[k + 1] <= time) k++;
    const a = lap.aLong[k];
    if (a < SIM_BRAKE_A) {
      if (straight >= SIM_STRAIGHT_S) out.push(+time.toFixed(3));
      straight = 0;
    } else if (a >= SIM_STRAIGHT_A) straight += GRID_S;
  }
  return out;
}

/**
 * 제동 시각 목록 정렬. 순서를 지키는 짝 중 (짝 수 최대, 같으면 전체 비율 매핑과의 차이 합 최소) 를 고른다.
 * 기준점 사이 기울기가 허용 범위를 벗어나는 짝은 쓰지 않는다.
 */
export function alignOnboard(sim: number[], recAll: RecBrake[], lapTime: number, duration: number): Alignment {
  const ratio = duration / lapTime;
  const linear = (reason: string): Alignment => ({
    mode: 'linear',
    anchors: [{ sim: 0, rec: 0 }, { sim: lapTime, rec: duration }],
    reason,
    pairs: [],
    rateMin: ratio,
    rateMax: ratio,
  });
  const rec = recAll.filter((r) => r.conf >= MIN_CONF).map((r) => r.t);
  const okRate = (a: Anchor, b: Anchor): boolean => {
    if (b.sim <= a.sim || b.rec <= a.rec) return false;
    const r = (b.rec - a.rec) / (b.sim - a.sim) / ratio;
    return r >= RATE_REL_MIN && r <= RATE_REL_MAX;
  };
  // 후보 짝: 모든 조합. 첫 짝·마지막 짝은 양 끝을 전체 비율로 늘였을 때 녹음 범위 [0, 길이] 안이어야 한다
  const cand: Anchor[] = [];
  for (const s of sim) for (const r of rec) cand.push({ sim: s, rec: r });
  const headOk = (a: Anchor): boolean => a.rec - a.sim * ratio >= 0;
  const tailOk = (a: Anchor): boolean => a.rec + (lapTime - a.sim) * ratio <= duration;
  cand.sort((a, b) => a.sim - b.sim || a.rec - b.rec);
  // 동적 계획법: best[i] = 시작점에서 cand[i] 까지 짝 수 최대·차이 합 최소
  const n = cand.length;
  const cnt = new Array<number>(n).fill(-1);
  const cost = new Array<number>(n).fill(Infinity);
  const prev = new Array<number>(n).fill(-1);
  // 비용 = 짝 사이 구간 재생 속도의 전체 비율 대비 |log| 합 (늘이기를 적게)
  const segCost = (a: Anchor, b: Anchor): number => Math.abs(Math.log((b.rec - a.rec) / (b.sim - a.sim) / ratio));
  for (let i = 0; i < n; i++) {
    if (headOk(cand[i])) {
      cnt[i] = 1;
      cost[i] = 0;
    }
    for (let j = 0; j < i; j++) {
      if (cnt[j] < 0 || !okRate(cand[j], cand[i])) continue;
      const c = cnt[j] + 1;
      const e = cost[j] + segCost(cand[j], cand[i]);
      if (c > cnt[i] || (c === cnt[i] && e < cost[i])) {
        cnt[i] = c;
        cost[i] = e;
        prev[i] = j;
      }
    }
  }
  let best = -1;
  for (let i = 0; i < n; i++) {
    if (cnt[i] < 0 || !tailOk(cand[i])) continue;
    if (best < 0 || cnt[i] > cnt[best] || (cnt[i] === cnt[best] && cost[i] < cost[best])) best = i;
  }
  if (best < 0 || cnt[best] < MIN_PAIRS) {
    return linear(`짝지은 제동 ${best < 0 ? 0 : cnt[best]}개 < ${MIN_PAIRS}개 (시뮬레이션 제동 ${sim.length}개, 녹음 높은 신뢰도 제동 ${rec.length}개)`);
  }
  const chain: Anchor[] = [];
  for (let i = best; i >= 0; i = prev[i]) chain.unshift(cand[i]);
  // 첫 짝 앞·마지막 짝 뒤는 전체 비율로 늘인다 (녹음 앞에 출발선 전 구간이 있어도 맞춤). 녹음 범위 [0, 길이] 로 자름
  const first = chain[0];
  const last = chain[chain.length - 1];
  const start: Anchor = { sim: 0, rec: Math.max(0, first.rec - first.sim * ratio) };
  const end: Anchor = { sim: lapTime, rec: Math.min(duration, last.rec + (lapTime - last.sim) * ratio) };
  const anchors = [start, ...chain, end].filter((a, i, arr) => i === 0 || a.sim > arr[i - 1].sim);
  const rates = anchors.slice(1).map((b, i) => (b.rec - anchors[i].rec) / (b.sim - anchors[i].sim));
  return {
    mode: 'segment',
    anchors,
    reason: '',
    pairs: chain.map((a) => ({ sim: a.sim, rec: a.rec, shift: +(a.rec - a.sim * ratio).toFixed(3) })),
    rateMin: Math.min(...rates),
    rateMax: Math.max(...rates),
  };
}

/** 시뮬레이션 시각 → 녹음 위치·재생 속도 (기준점 사이 직선, 단조 증가) */
export function mapTime(al: Alignment, simT: number): { rec: number; rate: number } {
  const a = al.anchors;
  const t = Math.min(Math.max(simT, 0), a[a.length - 1].sim);
  let i = 0;
  while (i < a.length - 2 && a[i + 1].sim <= t) i++;
  const rate = (a[i + 1].rec - a[i].rec) / (a[i + 1].sim - a[i].sim);
  return { rec: a[i].rec + (t - a[i].sim) * rate, rate };
}
