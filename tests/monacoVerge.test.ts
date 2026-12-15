import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { loadGlb } from './glb';

// 회귀 테스트 (모나코 노면 가장자리 ~ 방호벽 사이 도랑)
//  예전: 연석이 없는 구간은 노면 가장자리와 방호벽 사이(연석 폭 1.2 m + 0.3 m)가 비어, 낮게 깎인 지형이 구멍처럼 내려다보였다.
//  검사: Track_Verge_L/R 가 있고, 위를 보며, 각 꼭짓점 높이가 가장 가까운 노면 꼭짓점 높이와 같다 (노면 높이로 채움)
const NEAR = 2.5; // 가장 가까운 노면 꼭짓점 탐색 반경 m (가정값: 띠 폭 1.5 m + 여유)
const TOL = 0.2; // 높이 차 허용 m (가정값: 가장 가까운 노면 꼭짓점이 앞뒤 단면일 수 있어, 세로 경사 약 10 % × 1.5 m 를 허용. 측정 최대 0.13 m)

describe('모나코 노면 가장자리와 방호벽 사이가 채워짐', async () => {
  const t = await loadGlb('../public/models/monaco_track.glb');
  const asph = t.getObjectByName('Track_Asphalt') as THREE.Mesh;
  asph.updateMatrixWorld(true);
  const C = 5;
  const grid = new Map<string, THREE.Vector3[]>();
  const AP = asph.geometry.attributes.position;
  for (let k = 0; k < AP.count; k++) {
    const v = new THREE.Vector3().fromBufferAttribute(AP, k).applyMatrix4(asph.matrixWorld);
    const key = `${Math.floor(v.x / C)},${Math.floor(v.z / C)}`;
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key)!.push(v);
  }
  for (const side of ['L', 'R']) {
    it(`Track_Verge_${side}`, () => {
      const m = t.getObjectByName(`Track_Verge_${side}`) as THREE.Mesh;
      expect(m).toBeTruthy();
      m.updateMatrixWorld(true);
      const P = m.geometry.attributes.position;
      const I = m.geometry.index!;
      const w = (k: number) => new THREE.Vector3().fromBufferAttribute(P, k).applyMatrix4(m.matrixWorld);
      let down = 0;
      for (let f = 0; f < I.count; f += 3) {
        const a = w(I.getX(f)), b = w(I.getX(f + 1)), c = w(I.getX(f + 2));
        if (new THREE.Vector3().crossVectors(b.clone().sub(a), c.clone().sub(a)).y <= 0) down++;
      }
      expect(down).toBe(0);
      let far = 0;
      let off = 0;
      for (let k = 0; k < P.count; k++) {
        const v = w(k);
        let best: THREE.Vector3 | null = null;
        let bd = NEAR;
        const i = Math.floor(v.x / C), j = Math.floor(v.z / C);
        for (let a = -1; a <= 1; a++)
          for (let b = -1; b <= 1; b++)
            for (const q of grid.get(`${i + a},${j + b}`) ?? []) {
              const d = Math.hypot(q.x - v.x, q.z - v.z);
              if (d < bd) { bd = d; best = q; }
            }
        if (!best) far++;
        else if (Math.abs(best.y - v.y) > TOL) off++;
      }
      expect(far).toBe(0);
      expect(off).toBe(0);
    });
  }
});
