import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { loadGlb } from './glb';
import { HeightField } from '../src/race/heightField';

// 회귀 테스트 (OSM 도로·피트 레인 리본의 지형 관통)
//  예전: 도로 띠가 폭 방향으로 평평하고 8 m 마다 가운데 지면 높이만 따라, 모나코에서 표본 8.5% 에서 지형이 도로 위로 솟았다 (최대 15 m).
//  지금: build_venue.py 가 도로를 지형 삼각형으로 잘라 조각마다 그 삼각형 높이 + 띄움으로 둔다.
//  검사: 도로 삼각형마다 무게중심과 꼭짓점 쪽 세 점에서 지형 면 높이가 도로 면보다 높지 않아야 한다
const TOL = 0.005; // 부동소수·GLB 양자화 여유 m (가정값)
const meshes = (root: THREE.Object3D, re: RegExp) => {
  const a: THREE.Object3D[] = [];
  root.traverse((o) => { if (re.test(o.name) && (o as THREE.Mesh).isMesh) a.push(o); });
  return a;
};

describe('경기장 도로·피트 레인을 지형이 뚫지 않음', () => {
  for (const id of ['monza', 'monaco'] as const) {
    it(id, async () => {
      const t = await loadGlb(`../public/models/${id}_track.glb`);
      const v = await loadGlb(`../public/models/${id}_venue.glb`);
      const terrain = new HeightField(meshes(t, /^Terrain$/));
      const roads = meshes(v, /^Venue_(Roads|PitLane)$/);
      expect(roads.length).toBe(2);
      let n = 0;
      let bad = 0;
      let worst = 0;
      const p = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
      const ws = [[1 / 3, 1 / 3], [0.8, 0.1], [0.1, 0.8], [0.1, 0.1]];
      for (const o of roads) {
        const m = o as THREE.Mesh;
        m.updateMatrixWorld(true);
        const pos = m.geometry.attributes.position;
        const idx = m.geometry.index!;
        for (let k = 0; k < idx.count; k += 3) {
          for (let q = 0; q < 3; q++) p[q].fromBufferAttribute(pos, idx.getX(k + q)).applyMatrix4(m.matrixWorld);
          for (const [a, b] of ws) {
            const c = 1 - a - b;
            const x = a * p[0].x + b * p[1].x + c * p[2].x;
            const y = a * p[0].y + b * p[1].y + c * p[2].y;
            const z = a * p[0].z + b * p[1].z + c * p[2].z;
            const g = terrain.heightAt(x, z);
            n++;
            if (g !== null && g > y + TOL) {
              bad++;
              worst = Math.max(worst, g - y);
            }
          }
        }
      }
      expect(n).toBeGreaterThan(1000);
      expect(bad, `지형이 도로 위로 솟은 표본 (최대 ${worst.toFixed(3)} m)`).toBe(0);
    }, 300000);
  }

  // 면 방향: 도로 삼각형의 감김(위에서 본 앞면) 법선이 그 자리 지형 면 법선과 같은 쪽이어야 한다.
  // 예전: recalc_face_normals 가 열린 도로 띠 일부를 아래로 뒤집어(모나코 27,697개), 맵 밖 낮은 시점에서 도로 밑면이 검은 선으로 보였다
  for (const id of ['monza', 'monaco'] as const) {
    it(`${id} 도로 면이 지형 위쪽을 향함`, async () => {
      const t = await loadGlb(`../public/models/${id}_track.glb`);
      const v = await loadGlb(`../public/models/${id}_venue.glb`);
      const terrain = new HeightField(meshes(t, /^Terrain$/));
      const H = 0.5; // 지형 법선을 구하는 차분 간격 m (가정값, 지형 격자 5 m 보다 작게)
      let n = 0;
      let flipped = 0;
      const p = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
      const e1 = new THREE.Vector3();
      const e2 = new THREE.Vector3();
      for (const o of meshes(v, /^Venue_(Roads|PitLane)$/)) {
        const m = o as THREE.Mesh;
        m.updateMatrixWorld(true);
        const pos = m.geometry.attributes.position;
        const idx = m.geometry.index!;
        for (let k = 0; k < idx.count; k += 3) {
          for (let q = 0; q < 3; q++) p[q].fromBufferAttribute(pos, idx.getX(k + q)).applyMatrix4(m.matrixWorld);
          const fn = e1.subVectors(p[1], p[0]).cross(e2.subVectors(p[2], p[0]));
          if (fn.lengthSq() < 1e-12) continue;
          const cx = (p[0].x + p[1].x + p[2].x) / 3;
          const cz = (p[0].z + p[1].z + p[2].z) / 3;
          const g = terrain.heightAt(cx, cz);
          const gx = terrain.heightAt(cx + H, cz);
          const gz = terrain.heightAt(cx, cz + H);
          if (g === null || gx === null || gz === null) continue;
          // 높이 면 y = g(x, z) 의 위쪽 법선 (−∂g/∂x, 1, −∂g/∂z)
          const tn = new THREE.Vector3(-(gx - g) / H, 1, -(gz - g) / H);
          n++;
          if (fn.dot(tn) < 0) flipped++;
        }
      }
      expect(n).toBeGreaterThan(1000);
      expect(flipped, '지형 아래쪽을 향한 도로 삼각형').toBe(0);
    }, 300000);
  }
});
