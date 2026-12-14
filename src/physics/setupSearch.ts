/**
 * 가장 빠른 셋업 찾기 (셋업 화면 "최고 랩타임 셋업 자동 완성" 버튼)
 * ==========================================================
 * 새 물리 계산은 없다. 셋업 화면과 같은 runSetup(같은 서킷·윙 데이터·모델 값)으로 랩타임을 재고,
 * 슬라이더 범위·간격(SETUP_SLIDERS) 안의 값만 시험해 랩타임이 가장 짧은 셋업을 고른다.
 *
 * 찾는 방법 (패턴 탐색):
 *  - 출발점: 기준 셋업과 프리셋들.
 *  - 한 번에 움직이는 크기를 슬라이더 간격의 8 → 4 → 2 → 1 배로 줄여 가며,
 *    네 값 중 하나 또는 둘을 동시에 ± 로 움직여 보고 빨라지면 옮긴다 (둘을 같이 움직이는 것은 앞·뒤 윙처럼 서로 얽힌 값 때문).
 *  - 마지막에는 슬라이더 한 칸 이웃(네 값 각각 −1·0·+1 칸, 80 곳)보다 느리지 않음을 보장한다.
 * 모든 조합(약 380 만 개)을 다 재지는 않으므로 "슬라이더 칸 위의 국소 최적"이다. 테스트가 성긴 전수 탐색보다 느리지 않음을 확인한다.
 */
import type { AeroSetup } from './aero';
import { SETUP_SLIDERS } from './setupRanges';

export type LapTimeFn = (s: AeroSetup) => number;

export interface SetupSearchResult {
  setup: AeroSetup;
  lapTime: number;
  /** 랩타임을 계산한 서로 다른 셋업 수 */
  evaluations: number;
}

const KEYS = SETUP_SLIDERS.map((d) => d.key);

/** 슬라이더 칸에 맞추고 범위 안으로 자르기 */
export function snapSetup(s: AeroSetup): AeroSetup {
  const out = { ...s };
  for (const d of SETUP_SLIDERS) {
    const k = Math.round((s[d.key] - d.min) / d.step);
    const v = d.min + Math.min(Math.round((d.max - d.min) / d.step), Math.max(0, k)) * d.step;
    out[d.key] = Number(v.toFixed(6));
  }
  return out;
}

/** 이웃 방향: 값 하나 또는 둘을 ±1 */
function directions(): number[][] {
  const dirs: number[][] = [];
  const n = KEYS.length;
  for (let a = 0; a < n; a++)
    for (const sa of [-1, 1]) {
      const d = new Array(n).fill(0);
      d[a] = sa;
      dirs.push(d);
      for (let b = a + 1; b < n; b++)
        for (const sb of [-1, 1]) {
          const e = [...d];
          e[b] = sb;
          dirs.push(e);
        }
    }
  return dirs;
}

/**
 * 생성기: 일정 횟수 계산마다 진행률(0~1)을 내보내고, 끝나면 결과를 돌려준다
 * (화면이 멈추지 않도록 화면 쪽에서 조금씩 나눠 돌린다).
 */
export function* searchFastestSetup(lapTime: LapTimeFn, starts: AeroSetup[]): Generator<number, SetupSearchResult> {
  const memo = new Map<string, number>();
  const keyOf = (s: AeroSetup) => KEYS.map((k) => s[k]).join('|');
  let since = 0;
  const evalSetup = (s: AeroSetup): number => {
    const k = keyOf(s);
    let t = memo.get(k);
    if (t === undefined) {
      t = lapTime(s);
      memo.set(k, t);
      since++;
    }
    return t;
  };
  const dirs = directions();
  const scales = [8, 4, 2, 1];
  let best: AeroSetup | null = null;
  let bestT = Infinity;
  for (let si = 0; si < starts.length; si++) {
    let cur = snapSetup(starts[si]);
    let curT = evalSetup(cur);
    for (let sc = 0; sc < scales.length; sc++) {
      const m = scales[sc];
      for (;;) {
        let moved = false;
        for (const d of dirs) {
          const cand = { ...cur };
          SETUP_SLIDERS.forEach((def, i) => (cand[def.key] = cur[def.key] + d[i] * m * def.step));
          const c = snapSetup(cand);
          const t = evalSetup(c);
          if (t < curT - 1e-9) {
            cur = c;
            curT = t;
            moved = true;
          }
          if (since >= 40) {
            since = 0;
            yield Math.min(0.99, (si + (sc + 0.5) / scales.length) / starts.length);
          }
        }
        if (!moved) break;
      }
    }
    // 마지막 확인: 한 칸 이웃 전부 (네 값 각각 −1·0·+1)
    for (;;) {
      let moved = false;
      for (let code = 0; code < 3 ** KEYS.length; code++) {
        const cand = { ...cur };
        let c2 = code;
        SETUP_SLIDERS.forEach((def) => {
          cand[def.key] = cur[def.key] + ((c2 % 3) - 1) * def.step;
          c2 = Math.floor(c2 / 3);
        });
        const c = snapSetup(cand);
        const t = evalSetup(c);
        if (t < curT - 1e-9) {
          cur = c;
          curT = t;
          moved = true;
        }
      }
      if (!moved) break;
    }
    if (curT < bestT) {
      best = cur;
      bestT = curT;
    }
  }
  return { setup: best!, lapTime: bestT, evaluations: memo.size };
}

/** 한 번에 끝까지 돌리기 (테스트·스크립트용) */
export function findFastestSetup(lapTime: LapTimeFn, starts: AeroSetup[]): SetupSearchResult {
  const g = searchFastestSetup(lapTime, starts);
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}
