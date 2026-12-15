import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { loadGlb } from './glb';
import { HeightField } from '../src/race/heightField';

// 회귀 테스트: 지형(Terrain)이 노면(Track_Asphalt) 위로 올라와 도로를 덮으면 안 된다.
// 모나코 미라보~헤어핀처럼 높이가 다른 두 구간이 가까울 때 지형 삼각형이 낮은 도로를 덮던 문제.
// 노면 꼭짓점마다 그 자리 지형 높이를 재서, 노면보다 0.05 m(가정값: 부동소수 여유) 넘게 높은 곳이 0 개여야 한다.
describe('지형이 노면 위로 올라오지 않음', () => {
  for (const id of ['monza', 'monaco'] as const) {
    it(`${id}: 노면 꼭짓점 위로 지형이 없음`, async () => {
      const t = await loadGlb(`../public/models/${id}_track.glb`);
      const road = t.getObjectByName('Track_Asphalt')!;
      const terr = t.getObjectByName('Terrain')!;
      const hf = new HeightField([terr]);
      road.updateMatrixWorld(true);
      let n = 0;
      let bad = 0;
      const v = new THREE.Vector3();
      road.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        const p = m.geometry.attributes.position;
        for (let k = 0; k < p.count; k++) {
          v.fromBufferAttribute(p, k).applyMatrix4(m.matrixWorld);
          const h = hf.heightAt(v.x, v.z);
          n++;
          if (h !== null && h > v.y + 0.05) bad++;
        }
      });
      expect(n).toBeGreaterThan(1000);
      expect(bad).toBe(0);
    }, 60000);
  }
});
