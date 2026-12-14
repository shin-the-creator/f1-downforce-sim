/**
 * 서스펜션 (보이는 움직임만: 물리 계산·랩타임에는 쓰지 않음)
 * ======================================================
 * 차체는 지금처럼 네 바퀴 아래 노면의 평균 높이·기울기로 놓고(placement.ts),
 * 바퀴 하나하나를 차체에 대해 위아래로 움직여 타이어 바닥이 노면에 닿게 한다.
 * 바퀴를 잇는 부품이 떨어지지 않도록:
 *   - 업라이트·브레이크 캘리퍼·브레이크 덕트(바퀴 쪽, 꼭짓점 모두 |z| ≥ outboardAbsZ)는 바퀴와 똑같이 움직이고
 *   - 서스펜션 링크는 차체 쪽 끝(|z| ≤ inboardAbsZ)은 차체에 붙은 채, 바퀴 쪽 끝은 바퀴를 따라가도록
 *     |z| 에 비례해 늘린다 (링크 꼭짓점은 두 끝에만 있음: car.glb 측정 차체 쪽 |z| 0.01~0.20 m, 바퀴 쪽 앞 0.54~0.59 m·뒤 0.45~0.50 m).
 * 차고 슬라이더로 차체(Chassis)만 오르내릴 때도 같은 규칙으로 바퀴 쪽 끝을 바퀴에 붙여 둔다.
 * 움직임 한계 ±travelLimit 은 가정값 (모나코 급경사에서 잰 바퀴 높이 차 최대 약 7 cm 를 덮도록).
 */
export const SUSPENSION = {
  /** 바퀴가 차체에 대해 위아래로 움직일 수 있는 거리 (m). 가정값 */
  travelLimit: 0.08,
  /** 이보다 안쪽(|z|, m) 꼭짓점은 차체에 고정. car.glb 측정값 (링크 차체 쪽 끝 |z| ≤ 0.20) */
  inboardAbsZ: 0.2,
  /** 이보다 바깥 꼭짓점은 바퀴와 함께 움직임. car.glb 측정값 (바퀴 쪽 부품 가장 안쪽 |z|: 뒤 브레이크 덕트 0.41, 업라이트 0.447) */
  outboardAbsZ: 0.4,
};

export type Corner = 'FL' | 'FR' | 'RL' | 'RR';
export const CORNERS: Corner[] = ['FL', 'FR', 'RL', 'RR'];

/** 차 로컬 좌표 (x 앞 +, z 오른쪽 +) → 바퀴 위치 */
export function cornerOf(x: number, z: number): Corner {
  return ((x >= 0 ? 'F' : 'R') + (z < 0 ? 'L' : 'R')) as Corner;
}

/** 꼭짓점이 바퀴를 따라가는 비율 (0 = 차체에 고정, 1 = 바퀴와 같이) */
export function followWeight(absZ: number, s = SUSPENSION): number {
  return Math.min(1, Math.max(0, (absZ - s.inboardAbsZ) / (s.outboardAbsZ - s.inboardAbsZ)));
}

/**
 * 바퀴를 차체에 대해 얼마나 내릴지/올릴지 (차 로컬 y, m, + = 위로).
 * centerY: 움직이기 전 바퀴 중심의 높이, groundY: 그 아래 노면 높이, r: 반지름.
 * 차가 앞뒤·좌우로 기울면 로컬 y 가 세로와 cos 만큼 어긋나므로 나눠 준다.
 */
export function wheelTravel(centerY: number, groundY: number, r: number, pitch: number, roll: number, s = SUSPENSION, slope = 0): number {
  // slope: 바퀴 앞뒤 노면 경사 (rad). 경사면 위 원은 접점이 중심 바로 아래가 아니라 앞뒤로 밀려,
  // 중심이 바로 아래 노면보다 r / cos(slope) 위에 있어야 닿는다
  const c = Math.max(0.5, Math.cos(pitch) * Math.cos(roll));
  const t = (groundY + (r * Math.cos(roll)) / Math.max(0.5, Math.cos(slope)) - centerY) / c;
  return Math.min(s.travelLimit, Math.max(-s.travelLimit, t));
}
