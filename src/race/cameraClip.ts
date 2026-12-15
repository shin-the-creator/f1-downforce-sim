/**
 * 카메라 당기기 (순수 계산, 화면 없음):
 * 보는 점 c → 카메라 cam 사이에 막는 물체가 있으면, 처음 닿는 면 gap m 앞(최소 gap m)으로 카메라를 옮긴 위치를 돌려준다.
 * 막는 것이 없으면 cam 그대로 (복사본).
 */
import * as THREE from 'three';

const ray = new THREE.Raycaster();

export function clipCamera(c: THREE.Vector3, cam: THREE.Vector3, blockers: THREE.Object3D[], gap: number): THREE.Vector3 {
  const d = cam.clone().sub(c);
  const len = d.length();
  if (!blockers.length || len < 1e-6) return cam.clone();
  d.divideScalar(len);
  ray.set(c, d);
  ray.far = len;
  const hit = ray.intersectObjects(blockers, false)[0];
  ray.far = Infinity;
  return hit ? c.clone().addScaledVector(d, Math.max(gap, hit.distance - gap)) : cam.clone();
}
