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
  /** 왼쪽이 높으면 + (rad). 차의 앞뒤 축(로컬 x) 회전. halfTrack 을 주지 않으면 0 */
  roll: number;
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
export function placeCar(track: Track, i: number, halfWheelbase: number, ground: GroundFn, halfTrack = 0): CarPlacement {
  return placeCarAt(track.x[i], track.y[i], track.z?.[i] ?? 0, headingAt(track, i), halfWheelbase, ground, halfTrack);
}

/**
 * 점 사이(재생 중 보간 위치)에도 쓰는 일반형: 데이터 좌표 (x, y), 물리 고도 zPhys, 진행 방향 h.
 * halfTrack > 0 이면 네 바퀴 아래(앞·뒤 × 왼쪽·오른쪽) 도로 높이로 앞뒤(pitch)와 좌우(roll) 기울기를 정한다.
 *   이유: 도로 단면은 중심선에 수직인 선 위에서 평평하지만, 급한 코너에서는 그 수직선들이 부채꼴로 모여
 *   차 진행 방향의 좌우로 보면 높이가 다르다 (모나코 미라보 내리막: 안쪽 바퀴 아래가 수 cm 높음).
 *   좌우 기울기 없이 놓으면 한쪽 바퀴가 뜨고 반대쪽 바퀴·앞 날개 끝판이 도로에 묻힌다.
 * 네 높이로 평면을 맞추는 대신 앞·뒤 평균과 왼쪽·오른쪽 평균의 차를 쓴다 (네 점이 한 평면에 없을 때의 근사).
 */
export function placeCarAt(x: number, y: number, zPhys: number, h: number, halfWheelbase: number, ground: GroundFn, halfTrack = 0): CarPlacement {
  const fx = Math.cos(h);
  const fy = Math.sin(h);
  // 데이터 좌표의 왼쪽 = 진행 방향을 반시계 90°
  const lx = -fy;
  const ly = fx;
  const at = (a: number, b: number): number | null => {
    const q = toThree(x + fx * a + lx * b, y + fy * a + ly * b);
    return ground(q.x, q.z);
  };
  const sides = halfTrack > 0 ? [halfTrack, -halfTrack] : [0];
  const front = sides.map((b) => at(halfWheelbase, b));
  const rear = sides.map((b) => at(-halfWheelbase, b));
  const all = [...front, ...rear];
  const fromRoad = all.every((g) => g !== null);
  const val = (g: number | null): number => g ?? zPhys;
  const mean = (a: (number | null)[]): number => a.reduce<number>((s, g) => s + val(g), 0) / a.length;
  const groundFront = mean(front);
  const groundRear = mean(rear);
  const roll = halfTrack > 0 ? Math.atan2(val(front[0]) + val(rear[0]) - val(front[1]) - val(rear[1]), 2 * (2 * halfTrack)) : 0;
  const c = toThree(x, y, (groundFront + groundRear) / 2);
  return {
    position: c,
    yaw: yawForHeading(h),
    pitch: Math.atan2(groundFront - groundRear, 2 * halfWheelbase),
    roll,
    groundFront,
    groundRear,
    fromRoad,
  };
}
