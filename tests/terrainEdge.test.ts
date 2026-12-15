import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { loadGlb } from './glb';

// 회귀 테스트: 지형 격자 맨 끝 줄·칸이 격자 밖(바다 −1 m)으로 처리돼 가장자리가 꺾여 내려가던 문제 (검은 쐐기 면).
// 지형 메시 가장자리 칸의 경사가 바로 안쪽 칸의 경사와 2 m(가정값) 넘게 달라지면(꺾이면) 안 된다.
// 예전 결함은 가장자리가 해발 −1 m 로 떨어져 수십~수백 m 꺾였다. 실제 비탈은 경사가 이어지므로 통과한다
describe('지형 가장자리가 꺾여 내려가지 않음', () => {
  for (const id of ['monza', 'monaco'] as const) {
    it(id, async () => {
      const t = await loadGlb(`../public/models/${id}_track.glb`);
      const m = t.getObjectByName('Terrain') as THREE.Mesh;
      m.updateMatrixWorld(true);
      const p = m.geometry.attributes.position;
      const pts: THREE.Vector3[] = [];
      for (let k = 0; k < p.count; k++) pts.push(new THREE.Vector3().fromBufferAttribute(p, k).applyMatrix4(m.matrixWorld));
      const box = new THREE.Box3().setFromPoints(pts);
      // 격자 간격 = 가장 짧은 0 아닌 x 차이
      const xs = [...new Set(pts.map((v) => Math.round(v.x * 100) / 100))].sort((a, b) => a - b);
      const step = Math.min(...xs.slice(1).map((x, i) => x - xs[i]).filter((d) => d > 0.5));
      const key = (x: number, z: number) => `${Math.round(x / step)},${Math.round(z / step)}`;
      const h = new Map<string, number>();
      for (const v of pts) h.set(key(v.x, v.z), v.y);
      let edge = 0, bad = 0;
      for (const v of pts) {
        const onX = Math.abs(v.x - box.min.x) < 0.01 ? 1 : Math.abs(v.x - box.max.x) < 0.01 ? -1 : 0;
        const onZ = Math.abs(v.z - box.min.z) < 0.01 ? 1 : Math.abs(v.z - box.max.z) < 0.01 ? -1 : 0;
        if (!onX && !onZ) continue;
        edge++;
        const inner = h.get(key(v.x + onX * step, v.z + onZ * step));
        const inner2 = h.get(key(v.x + 2 * onX * step, v.z + 2 * onZ * step));
        if (inner === undefined || inner2 === undefined) continue;
        // 가장자리 칸의 경사가 바로 안쪽 칸의 경사와 2 m 넘게 다르면 꺾임 (실제 비탈은 이어지는 경사라 통과)
        if (Math.abs((inner - v.y) - (inner2 - inner)) > 2) bad++;
      }
      expect(edge).toBeGreaterThan(100);
      // 지형은 한쪽 면만 그린다 (양면이면 가장자리 밖·아래에서 아랫면이 검은 쐐기로 보임)
      expect((m.material as THREE.Material).side).toBe(THREE.FrontSide);
      expect(bad, `${id} 가장자리에서 꺾인 꼭짓점`).toBe(0);
    }, 60000);
  }
});
