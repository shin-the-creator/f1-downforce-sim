/**
 * 레이스 3D: 서킷 위에 차를 놓는 계산 (화면·3D 없이 테스트 가능한 순수 함수)
 *
 * 좌표 변환 (근거: 트랙 GLB 루트 노드 extras "coords" = "data (x,y) m = Blender (X,Y) = Three.js (x, 0, -y)",
 * tools/blender/README.md 의 Blender (x, y, z) → Three.js (x, z, −y)):
 *   물리 데이터 (x, y, 고도 z) → Three.js (x, z, −y)
 *
 * 차 방향: 차 GLB 의 앞은 Three.js +x, 위는 +y (원점 = 앞·뒤 차축 가운데의 지면).
 *   진행 방향 heading = atan2(dy, dx) (데이터 좌표, 반시계 +) 일 때
 *   rotation.y = heading 이면 차의 +x 가 (cos h, 0, −sin h) = 데이터 방향 (dx, dy) 를 Three.js 로 옮긴 것과 같다.
 */
import type { Track } from '../physics/track';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** 물리 데이터 좌표 (x, y, 고도 z) → Three.js 좌표 */
export function toThree(x: number, y: number, z = 0): Vec3 {
  return { x, y: z, z: -y };
}

/** 점 i 에서의 진행 방향 (rad, 데이터 좌표 기준 반시계 +). 앞뒤 점의 중앙 차분, 닫힌 서킷이라 끝에서 처음으로 이어진다 */
export function headingAt(track: Track, i: number): number {
  const n = track.x.length;
  const a = (i - 1 + n) % n;
  const b = (i + 1) % n;
  return Math.atan2(track.y[b] - track.y[a], track.x[b] - track.x[a]);
}

/** heading → Three.js 차의 rotation.y (위 머리말 주석의 유도) */
export function yawForHeading(heading: number): number {
  return heading;
}

/** 도로 높이를 알려 주는 함수: Three.js 의 (x, z) 위치 → 도로 표면 y (못 찾으면 null) */
export type GroundFn = (x: number, z: number) => number | null;

export interface CarPlacement {
  /** 차 원점(앞·뒤 차축 가운데의 지면) 위치, Three.js */
  position: Vec3;
  /** rotation.y (좌우 방향) */
  yaw: number;
  /** 앞이 들리면 + (rad). 차의 옆 축(로컬 z) 회전 */
  pitch: number;
  /** 앞·뒤 차축 아래 도로 높이 (m) */
  groundFront: number;
  groundRear: number;
  /** 도로 높이를 광선으로 찾았는지 (false = 물리 고도 값 사용) */
  fromRoad: boolean;
}

/**
 * 점 i 에 차를 놓는다. 앞·뒤 차축 아래 도로 높이로 높이와 앞뒤 기울기를 정한다
 * (도로는 가로 방향으로 평평하게 만들어져 있어 좌우 기울기는 0: tools/blender/build_track.py 의 strip 이 중심선 고도를 가로로 그대로 씀).
 * halfWheelbase: 차 원점에서 앞·뒤 차축까지 거리 (car.glb 의 Wheel_* 위치에서 읽는다)
 */
export function placeCar(track: Track, i: number, halfWheelbase: number, ground: GroundFn): CarPlacement {
  return placeCarAt(track.x[i], track.y[i], track.z?.[i] ?? 0, headingAt(track, i), halfWheelbase, ground);
}

/** 점 사이(재생 중 보간 위치)에도 쓰는 일반형: 데이터 좌표 (x, y), 물리 고도 zPhys, 진행 방향 h */
export function placeCarAt(x: number, y: number, zPhys: number, h: number, halfWheelbase: number, ground: GroundFn): CarPlacement {
  const dx = Math.cos(h) * halfWheelbase;
  const dy = Math.sin(h) * halfWheelbase;
  const f = toThree(x + dx, y + dy);
  const r = toThree(x - dx, y - dy);
  const gf = ground(f.x, f.z);
  const gr = ground(r.x, r.z);
  const fromRoad = gf !== null && gr !== null;
  const groundFront = gf ?? zPhys;
  const groundRear = gr ?? zPhys;
  const c = toThree(x, y, (groundFront + groundRear) / 2);
  return {
    position: c,
    yaw: yawForHeading(h),
    pitch: Math.atan2(groundFront - groundRear, 2 * halfWheelbase),
    groundFront,
    groundRear,
    fromRoad,
  };
}
