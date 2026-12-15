import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { loadGlb } from './glb';

// 회귀 테스트 (몬차 시케인 런오프·자갈밭 접힘)
//  예전: 12~28 m 띠가 반대편 코너 안쪽에서 접혀, 위에서 보면 검은 쐐기와 방사형 선이 보였다 (뒤집히거나 넓이가 거의 0 인 삼각형).
//  검사: 띠의 모든 삼각형이 위(+Y)를 보고, 위에서 본 넓이가 MIN_AREA m² 이상
const MIN_AREA = 0.01; // m² (가정값: 정상 삼각형은 수 m², 접힌 조각은 0 에 가깝다)

describe('몬차 런오프·자갈밭이 접히지 않음', async () => {
  const t = await loadGlb('../public/models/monza_track.glb');
  for (const name of ['Runoff_L', 'Runoff_R', 'Gravel_L', 'Gravel_R']) {
    it(name, () => {
      const m = t.getObjectByName(name) as THREE.Mesh;
      expect(m).toBeTruthy();
      m.updateMatrixWorld(true);
      const P = m.geometry.attributes.position;
      const I = m.geometry.index!;
      const w = (k: number) => new THREE.Vector3().fromBufferAttribute(P, k).applyMatrix4(m.matrixWorld);
      let bad = 0;
      for (let f = 0; f < I.count; f += 3) {
        const a = w(I.getX(f)), b = w(I.getX(f + 1)), c = w(I.getX(f + 2));
        const n = new THREE.Vector3().crossVectors(b.clone().sub(a), c.clone().sub(a));
        if (n.y < 0 || n.y / 2 < MIN_AREA) bad++;
      }
      expect(bad).toBe(0);
    });
  }
});
