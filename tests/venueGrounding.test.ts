import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { loadGlb } from './glb';
import { HeightField } from '../src/race/heightField';
import { DECAL_BIAS } from '../src/ui/circuitScene';

// 회귀 테스트 (지형·도로·건물 관통 수정)
//  1. 경기장 벽·생울타리가 트랙 노면을 가로지르지 않는다 (몬차 다리 위 벽 layer=1, 모나코 트랙 옆 옹벽이 땅에 세워져 트랙을 막던 문제)
//  2. 건물 바닥이 지형 격자 밖(높이 데이터 없음)으로 나가지 않는다 (모나코 서·남쪽 가장자리 건물이 바다 높이로 끌려 내려가 허공에 서던 문제)
//  (바다 칸 위 건물 제외는 build_venue.py 에서 건물 중심 기준으로 한다. 중심이 땅인 해안 건물은 바닥 일부가 바다 칸에 걸쳐
//   −1.2 m 까지 내려가는 것이 정상이라, 합쳐진 메시 꼭짓점 높이로는 검사하지 않는다)
function verts(objs: THREE.Object3D[]): THREE.Vector3[] {
  const out: THREE.Vector3[] = [];
  for (const o of objs) {
    o.updateMatrixWorld(true);
    const m = o as THREE.Mesh;
    const p = m.geometry.attributes.position;
    for (let k = 0; k < p.count; k++) out.push(new THREE.Vector3().fromBufferAttribute(p, k).applyMatrix4(m.matrixWorld));
  }
  return out;
}
const meshes = (root: THREE.Object3D, re: RegExp) => {
  const a: THREE.Object3D[] = [];
  root.traverse((o) => { if (re.test(o.name) && (o as THREE.Mesh).isMesh) a.push(o); });
  return a;
};

describe('경기장 벽·건물이 트랙·지형 밖을 침범하지 않음', () => {
  for (const id of ['monza', 'monaco'] as const) {
    it(id, async () => {
      const t = await loadGlb(`../public/models/${id}_track.glb`);
      const v = await loadGlb(`../public/models/${id}_venue.glb`);
      const road = new HeightField(meshes(t, /^Track_Asphalt$/));
      const terrain = new HeightField(meshes(t, /^Terrain$/));
      const walls = verts(meshes(v, /^Venue_(Walls|Hedges)/));
      expect(walls.length).toBeGreaterThan(0);
      expect(walls.filter((p) => road.heightAt(p.x, p.z) !== null).length, '트랙 노면 위 벽 꼭짓점').toBe(0);
      const bld = verts(meshes(v, /^Venue_Buildings/));
      expect(bld.length).toBeGreaterThan(0);
      expect(bld.filter((p) => terrain.heightAt(p.x, p.z) === null).length, '지형 밖 건물 꼭짓점').toBe(0);
    }, 120000);
  }
  it('도로 위 표시 깊이 bias 가 차 바닥 높이(refRideHeight 0.03 m)보다 작다 (출발선이 차 바닥을 덮지 않게)', () => {
    expect(DECAL_BIAS).toBeLessThan(0.03);
  });
});
