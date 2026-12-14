/**
 * 웹용 car.glb 장면에 셋업 자세를 적용한다.
 * 부품은 이름이 아니라 glTF extras 의 role 로 찾는다 (build_car.py: frontWing, rearWing, diffuser, rideHeight).
 * 부품 이름·계층·colorZone 은 건드리지 않고 회전·위치 값만 바꾼다.
 */
import type { Object3D } from 'three';
import type { AeroSetup } from '../physics/aero';
import { setupPose } from '../physics/setupRanges';

type Axis = 'x' | 'y' | 'z';

export interface PoseTargets {
  frontWing?: Object3D;
  rearWing?: Object3D;
  diffuser?: Object3D;
  chassis?: Object3D;
}

/** role 로 움직이는 부품 찾기 (한 번만 해 두고 재사용) */
export function findPoseTargets(root: Object3D): PoseTargets {
  const t: PoseTargets = {};
  root.traverse((o) => {
    const role = o.userData?.role;
    if (role === 'frontWing') t.frontWing = o;
    else if (role === 'rearWing') t.rearWing = o;
    else if (role === 'diffuser') t.diffuser = o;
    else if (role === 'rideHeight') t.chassis = o;
  });
  return t;
}

function rotate(o: Object3D | undefined, rad: number): void {
  if (!o) return;
  const axis = (o.userData.axis ?? 'z') as Axis;
  const sign = Number(o.userData.sign ?? 1);
  o.rotation[axis] = sign * rad;
}

export function applySetupPose(t: PoseTargets, s: AeroSetup): void {
  const p = setupPose(s);
  rotate(t.frontWing, p.frontWingRad);
  rotate(t.rearWing, p.rearWingRad);
  rotate(t.diffuser, p.diffuserRad);
  if (t.chassis) t.chassis.position.y = p.chassisY;
}
