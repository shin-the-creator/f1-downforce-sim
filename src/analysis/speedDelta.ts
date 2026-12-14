/**
 * 거리별 속도 차이: 현재 셋업 속도 − 기준 셋업 속도.
 * 두 랩의 거리 표본(간격·개수)이 다를 수 있으므로 인덱스끼리 빼지 않고,
 * 현재 랩의 각 거리 지점에서 기준 랩 속도를 선형 보간해 대응시킨다.
 * 기준 랩 범위 밖(양 끝)은 가장 가까운 끝 값을 쓴다 (외삽하지 않음).
 */

/** 오름차순 거리 s 위의 값 v 를 거리 x 에서 선형 보간 (범위 밖은 끝 값) */
export function interpAt(s: readonly number[], v: readonly number[], x: number): number {
  const n = s.length;
  if (n === 0) return NaN;
  if (x <= s[0]) return v[0];
  if (x >= s[n - 1]) return v[n - 1];
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (s[mid] <= x) lo = mid;
    else hi = mid;
  }
  const span = s[hi] - s[lo];
  const t = span > 0 ? (x - s[lo]) / span : 0;
  return v[lo] + (v[hi] - v[lo]) * t;
}

export interface DeltaPoint {
  /** 거리 (m) */
  s: number;
  /** 속도 차이 (현재 − 기준, 단위는 입력과 같음) */
  dv: number;
}

/** 현재 랩(sCur, vCur)의 거리 지점마다 기준 랩(sBase, vBase)과의 속도 차이 */
export function speedDelta(
  sCur: readonly number[],
  vCur: readonly number[],
  sBase: readonly number[],
  vBase: readonly number[],
): DeltaPoint[] {
  return sCur.map((s, i) => ({ s, dv: vCur[i] - interpAt(sBase, vBase, s) }));
}
