import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { loadGlb } from './glb';

// 회귀 테스트 (모나코 지형 깎기 경계 단차)
//  예전: 높이가 다른 두 트랙 구간 사이에서, 낮은 구간의 깎는 범위 경계에서 지면이 그 구간 노면 높이 → 원래 지형으로 한 번에 바뀌어
//  이웃 격자 꼭짓점(5 m) 사이 높이 차가 최대 32.7 m 였고(10 m 초과 163곳), 그 사이 OSM 도로가 벽처럼 꺾였다.
//  검사: 트랙 노면에서 MARGIN m 넘게 떨어진 지형 꼭짓점끼리(옹벽 자리 제외) 이웃 높이 차가 MAX_STEP m 이하
const MARGIN = 10; // 트랙 노면 꼭짓점과의 거리 m (가정값: 깎는 범위 carve_in 8 m + 가장자리 1.2 m 근처)
const MAX_STEP = 10; // 이웃 꼭짓점 높이 차 상한 m (가정값: 원래 지형 격자 최대 5.2 m, 결함 단차 20~33 m 사이)

describe('모나코 지형 깎기 경계에 단차가 없음', () => {
  it('monaco', async () => {
    const t = await loadGlb('../public/models/monaco_track.glb');
    const ter = t.getObjectByName('Terrain') as THREE.Mesh;
    const asph = t.getObjectByName('Track_Asphalt') as THREE.Mesh;
    const world = (m: THREE.Mesh) => {
      m.updateMatrixWorld(true);
      const p = m.geometry.attributes.position;
      const out: THREE.Vector3[] = [];
      for (let k = 0; k < p.count; k++) out.push(new THREE.Vector3().fromBufferAttribute(p, k).applyMatrix4(m.matrixWorld));
      return out;
    };
    const tv = world(ter);
    const C = 20;
    const hash = new Map<string, THREE.Vector3[]>();
    for (const v of world(asph)) {
      const k = `${Math.floor(v.x / C)},${Math.floor(v.z / C)}`;
      if (!hash.has(k)) hash.set(k, []);
      hash.get(k)!.push(v);
    }
    const nearTrack = (v: THREE.Vector3) => {
      const i = Math.floor(v.x / C), j = Math.floor(v.z / C);
      for (let a = -1; a <= 1; a++)
        for (let b = -1; b <= 1; b++)
          for (const q of hash.get(`${i + a},${j + b}`) ?? []) if (Math.hypot(q.x - v.x, q.z - v.z) < MARGIN) return true;
      return false;
    };
    const step = 5;
    const key = (x: number, z: number) => `${Math.round(x / step)},${Math.round(z / step)}`;
    const h = new Map<string, number>();
    const far = new Set<string>();
    for (const v of tv) {
      h.set(key(v.x, v.z), v.y);
      if (!nearTrack(v)) far.add(key(v.x, v.z));
    }
    let pairs = 0;
    let bad = 0;
    let worst = 0;
    for (const v of tv) {
      const k0 = key(v.x, v.z);
      if (!far.has(k0)) continue;
      for (const [dx, dz] of [[step, 0], [0, step]]) {
        const k1 = key(v.x + dx, v.z + dz);
        if (!far.has(k1)) continue;
        pairs++;
        const d = Math.abs(h.get(k1)! - v.y);
        worst = Math.max(worst, d);
        if (d > MAX_STEP) bad++;
      }
    }
    expect(pairs).toBeGreaterThan(10000);
    expect(bad, `이웃 꼭짓점 높이 차 ${MAX_STEP} m 초과 (최대 ${worst.toFixed(2)} m)`).toBe(0);
  }, 120000);
});
