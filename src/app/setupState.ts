/**
 * 셋업 화면의 현재 설정을 다른 화면(레이스 3D)과 나누는 최소 상태 모듈
 *  - 셋업 화면이 값을 바꿀 때 setSharedSetup 을 부르고, 레이스 화면은 subscribeSetup 으로 받는다.
 *  - 셋업 화면을 한 번도 열지 않았으면 기본 셋업(DEFAULT_SETUP).
 *  - 값은 복사해서 저장·전달한다 (받는 쪽이 고쳐도 공유 값이 바뀌지 않게).
 */
import type { AeroSetup } from '../physics/aero';
import type { CircuitId } from '../physics/circuits';
import { DEFAULT_SETUP } from '../physics/model';

type Listener = (s: AeroSetup) => void;

let current: AeroSetup = { ...DEFAULT_SETUP };
const listeners = new Set<Listener>();

/** 같은 셋업인지 (네 값이 모두 같으면 같다) */
export function sameSetup(a: AeroSetup, b: AeroSetup): boolean {
  return a.frontWingDeg === b.frontWingDeg && a.rearWingDeg === b.rearWingDeg && a.diffuserDeg === b.diffuserDeg && a.rideHeightMm === b.rideHeightMm;
}

export function getSharedSetup(): AeroSetup {
  return { ...current };
}

/** 셋업을 바꾼다. 값이 실제로 바뀌었을 때만 알린다 */
export function setSharedSetup(s: AeroSetup): void {
  if (sameSetup(s, current)) return;
  current = { ...s };
  for (const f of listeners) f({ ...current });
}

/** 바뀔 때마다 부를 함수를 등록. 돌려준 함수로 해제 */
export function subscribeSetup(f: Listener): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}

/** 랩 결과 캐시 키: 서킷 + 셋업 네 값 */
export function lapCacheKey(circuit: CircuitId, s: AeroSetup): string {
  return `${circuit}|${s.frontWingDeg}|${s.rearWingDeg}|${s.diffuserDeg}|${s.rideHeightMm}`;
}

/** 테스트용: 기본 셋업으로 되돌리고 구독을 모두 지운다 */
export function resetSharedSetupForTest(): void {
  current = { ...DEFAULT_SETUP };
  listeners.clear();
}
