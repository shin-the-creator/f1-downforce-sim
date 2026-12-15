import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { loadGlb } from './glb';

// 모나코 옹벽 석재 (시안4) UV 검사
//  u = 벽 진행 방향 수평 누적 거리(호 길이) / TILE, v = 높이 / TILE. 고리 한 바퀴는 TILE 의 정수배로 보정한다.
//  예전 시안(법선에 따라 x/z 투영을 바꿈)은 방향 전환부에서 무늬가 수직으로 끊겼다.
const TILE = 24; // 질감 한 장 m (가정 연출, textures.STONE_TILE_M)
const EPS = 1e-3; // UV 비교 허용 오차 (가정값)
const STRETCH = [0.9, 1.1]; // 가로 늘어짐 허용 범위 (가정값: 벽 두께 0.3 m 안팎 곡률 차 + 길이 보정 0.3%)

const parts = (root: THREE.Object3D, name: string) => {
  const o = root.getObjectByName(name);
  expect(o, name).toBeTruthy();
  const meshes: THREE.Mesh[] = [];
  o!.traverse((c) => {
    if ((c as THREE.Mesh).isMesh) meshes.push(c as THREE.Mesh);
  });
  return meshes;
};

describe('모나코 옹벽 석재 UV 가 이어짐', async () => {
  const t = await loadGlb('../public/models/monaco_track.glb');
  for (const side of ['L', 'R']) {
    it(`Retaining_Wall_${side}`, () => {
      const ms = parts(t, `Retaining_Wall_${side}`);
      const mat = (m: THREE.Mesh) => m.material as THREE.MeshStandardMaterial;
      const stone = ms.filter((m) => mat(m).map);
      const cap = ms.filter((m) => !mat(m).map);
      expect(stone.length).toBe(1);
      expect(cap.length).toBe(1);
      expect(mat(stone[0]).name).toBe('Retaining_Wall_Stone');
      expect(mat(cap[0]).name).toBe('Retaining_Wall_Cap');

      const m = stone[0];
      m.updateMatrixWorld(true);
      const P = m.geometry.attributes.position;
      const UV = m.geometry.attributes.uv;
      const I = m.geometry.index!;
      const w = (k: number) => new THREE.Vector3().fromBufferAttribute(P, k).applyMatrix4(m.matrixWorld);

      // 1) 같은 자리 꼭짓점(벽 조각·고리 연결부)의 UV 는 정수 타일 차이만 남는다 → 무늬 점프 없음
      const seen = new Map<string, [number, number]>();
      let shared = 0;
      let jump = 0;
      for (let k = 0; k < P.count; k++) {
        const p = w(k);
        const key = `${Math.round(p.x * 1000)},${Math.round(p.y * 1000)},${Math.round(p.z * 1000)}`;
        const uv: [number, number] = [UV.getX(k), UV.getY(k)];
        const o = seen.get(key);
        if (!o) {
          seen.set(key, uv);
          continue;
        }
        shared++;
        const du = uv[0] - o[0];
        if (Math.abs(du - Math.round(du)) > EPS || Math.abs(uv[1] - o[1]) > EPS) jump++;
      }
      expect(shared).toBeGreaterThan(100);
      expect(jump).toBe(0);

      // 2) 삼각형 모서리: 가로 u 변화 × TILE ≈ 수평 거리 (늘어짐 없음), 세로 v 변화 × TILE = 높이 차
      let edges = 0;
      let stretched = 0;
      let vbad = 0;
      for (let f = 0; f < I.count; f += 3) {
        for (let e = 0; e < 3; e++) {
          const a = I.getX(f + e);
          const b = I.getX(f + ((e + 1) % 3));
          const pa = w(a);
          const pb = w(b);
          if (Math.abs(Math.abs(UV.getY(a) - UV.getY(b)) * TILE - Math.abs(pa.y - pb.y)) > 0.01) vbad++;
          const hz = Math.hypot(pa.x - pb.x, pa.z - pb.z);
          if (hz < 0.5) continue;
          edges++;
          const r = (Math.abs(UV.getX(a) - UV.getX(b)) * TILE) / hz;
          if (r < STRETCH[0] || r > STRETCH[1]) stretched++;
        }
      }
      expect(edges).toBeGreaterThan(1000);
      expect(stretched).toBe(0);
      expect(vbad).toBe(0);

      // 3) 캡(윗면)은 줄눈색 단색 (가정 연출 rgb(96, 88, 78))
      const c = mat(cap[0]).color.clone().convertLinearToSRGB();
      expect([c.r * 255, c.g * 255, c.b * 255].map(Math.round)).toEqual([96, 88, 78]);
    });
  }

  it('석재 질감이 GLB 안에 JPEG 로 들어 있음', () => {
    const buf = readFileSync(new URL('../public/models/monaco_track.glb', import.meta.url));
    const len = buf.readUInt32LE(12);
    const json = JSON.parse(buf.subarray(20, 20 + len).toString('utf8'));
    const m = json.materials.find((x: { name: string }) => x.name === 'Retaining_Wall_Stone');
    const tex = json.textures[m.pbrMetallicRoughness.baseColorTexture.index];
    expect(json.images[tex.source].mimeType).toBe('image/jpeg');
  });
});
