import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { loadGlb } from './glb';

// 회귀 테스트: 모나코 분수(OSM amenity=fountain + natural=water)는 경사지에서도 지면 위 수면으로 남고,
// 지면에 거의 묻혀 조각만 드러나던 다른 물(수영장·저수지)은 계속 빠진다 (78cbcef 기준, tools/blender/build_venue.py)
// 좌표 = build_venue.py 가 OSM way 를 변환해 출력한 폴리곤 중심 (Three.js x, z)
const FOUNTAINS: [string, number, number][] = [
  ['way 572935477', 139.5, -279.9],
  ['way 572935479 Fontaine du Casino', 181.1, -249.5],
  ['way 778494661', 35.0, -358.9],
  ['way 778494663', 95.8, -314.0],
  ['way 835592936', 37.2, 594.7],
];
// 계속 빠져야 하는 묻힌 물 (78cbcef 생성 때 지면 위 노출 비율 0.01~0.03: 수영장 161752646, 669509746, 저수지 586262416)
const HIDDEN: [string, number, number][] = [
  ['way 161752646 수영장', 343, -449],
  ['way 669509746 수영장', 179, -401],
  ['way 586262416 저수지', 257, -318],
];
const LIFT_MIN = 0.02; // 수면이 지형보다 이만큼 위 m (가정값: 생성 값 FOUNTAIN_LIFT 0.05 의 절반 미만 여유)

describe('모나코 분수', async () => {
  const v = await loadGlb('../public/models/monaco_venue.glb');
  const t = await loadGlb('../public/models/monaco_track.glb');
  v.updateMatrixWorld(true);
  t.updateMatrixWorld(true);
  const water: THREE.Mesh[] = [];
  v.traverse((o) => {
    if ((o as THREE.Mesh).isMesh && /^Venue_Water/.test(o.name)) water.push(o as THREE.Mesh);
  });
  const terrain = t.getObjectByName('Terrain') as THREE.Mesh;
  const rc = new THREE.Raycaster();
  const hit = (objs: THREE.Object3D[], x: number, z: number) => {
    rc.set(new THREE.Vector3(x, 500, z), new THREE.Vector3(0, -1, 0));
    return rc.intersectObjects(objs, false)[0];
  };
  for (const [name, x, z] of FOUNTAINS) {
    it(`${name}: 수면이 지형 위에 있다`, () => {
      const w = hit(water, x, z);
      expect(w, `${name} 물 없음`).toBeTruthy();
      const g = hit([terrain], x, z);
      expect(w!.point.y - g!.point.y).toBeGreaterThan(LIFT_MIN);
    });
  }
  for (const [name, x, z] of HIDDEN) {
    it(`${name}: 계속 빠진다`, () => {
      expect(hit(water, x, z)).toBeUndefined();
    });
  }
});
