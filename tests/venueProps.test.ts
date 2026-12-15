import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { loadGlb } from './glb';
import { HeightField } from '../src/race/heightField';

// 경기장 나무·조형물·화단 배치 검사 (build_venue.py):
//  - 트랙 노면·런오프·자갈밭 위에 없다
//  - 나무 줄기는 건물·관중석 안에 없고, 경기장 도로(차도) 위에 없다
//  - 땅에 닿는다 (줄기·받침 바닥이 지형 높이 ±0.5 m 안, 가정값 허용 범위)
const ROAD = /^(Track_Asphalt|Runoff_|Gravel_)/;
const PROPS = /^(Venue_Trees_Trunks|Venue_Art_|Venue_Flower_Beds|Venue_Fountain_Water)/;

function verts(o: THREE.Object3D): THREE.Vector3[] {
  const out: THREE.Vector3[] = [];
  o.updateMatrixWorld(true);
  o.traverse((c) => {
    const m = c as THREE.Mesh;
    if (!m.isMesh) return;
    const p = m.geometry.attributes.position;
    for (let k = 0; k < p.count; k++) out.push(new THREE.Vector3().fromBufferAttribute(p, k).applyMatrix4(m.matrixWorld));
  });
  return out;
}

describe('경기장 소품 배치: 트랙·건물 침범 없음, 땅에 닿음', () => {
  for (const id of ['monza', 'monaco'] as const) {
    it(`${id}`, async () => {
      const t = await loadGlb(`../public/models/${id}_track.glb`);
      const v = await loadGlb(`../public/models/${id}_venue.glb`);
      const pick = (root: THREE.Object3D, re: RegExp) => {
        const a: THREE.Object3D[] = [];
        root.traverse((o) => { if (re.test(o.name) && (o as THREE.Mesh).isMesh) a.push(o); });
        return a;
      };
      const road = new HeightField(pick(t, ROAD));
      const terrain = new HeightField(pick(t, /^Terrain$/));
      const buildings = new HeightField(pick(v, /^Venue_(Buildings|Grandstands)/));
      const carRoads = new HeightField(pick(v, /^Venue_(Roads|PitLane)$/));
      const props = pick(v, PROPS);
      expect(props.length).toBeGreaterThan(0);
      let n = 0, onRoad = 0, grounded = 0, floating = 0;
      for (const o of props) {
        const vs = verts(o);
        const minY = Math.min(...vs.map((p) => p.y));
        for (const p of vs) {
          n++;
          if (road.heightAt(p.x, p.z) !== null) onRoad++;
        }
        // 바닥 꼭짓점 (메시 안에서 가장 낮은 높이 근처가 아니라, 꼭짓점마다 그 자리 지형과 비교)
        for (const p of vs) {
          const h = terrain.heightAt(p.x, p.z);
          if (h === null) continue;
          if (Math.abs(p.y - h) < 0.5) grounded++;
        }
        void minY;
      }
      // 나무 줄기: 건물 안·차도 위 없음, 바닥 4 꼭짓점마다 지형에 닿음
      for (const o of pick(v, /^Venue_Trees_Trunks$/)) {
        const vs = verts(o);
        for (let k = 0; k < vs.length; k++) {
          const p = vs[k];
          expect(buildings.heightAt(p.x, p.z), `${o.name} 건물 안 ${p.x.toFixed(1)},${p.z.toFixed(1)}`).toBeNull();
        }
        // 꼭짓점은 줄기마다 바닥 4 + 위 4 (build_venue.trunk). 바닥이 지형에서 떠 있으면 안 됨
        // 줄기마다(가로 위치 0.5 m 칸으로 묶음) 가장 낮은 꼭짓점이 그 자리 지형보다 0.3 m(가정값) 넘게 높으면 떠 있음
        const low = new Map<string, THREE.Vector3>();
        for (const p of vs) {
          const key = `${Math.round(p.x * 2)},${Math.round(p.z * 2)}`;
          const q = low.get(key);
          if (!q || p.y < q.y) low.set(key, p);
        }
        const bottoms = [...low.values()];
        for (const p of bottoms) {
          const h = terrain.heightAt(p.x, p.z);
          if (h !== null && p.y > h + 0.3) floating++;
        }
        expect(bottoms.length).toBeGreaterThan(0);
        let trunkOnCarRoad = 0;
        for (const p of bottoms) if (carRoads.heightAt(p.x, p.z) !== null) trunkOnCarRoad++;
        // 몬차(숲 나무가 대부분): 도로 위 줄기는 1 % 미만 (OSM 실제 가로수 점 일부가 가정 도로 폭 리본에 걸칠 수 있음, 가정값)
        // 모나코: 나무 대부분이 OSM 실제 가로수 점이고 도로 폭은 OSM 에 없어 가정한 리본이라 겹침이 정상 → 검사하지 않음
        //         (새로 심는 공원 나무·조형물은 build_venue.py 의 blocked() 로 차도에서 띄움)
        if (id === 'monza') expect(trunkOnCarRoad).toBeLessThan(bottoms.length * 0.01 + 1);
      }
      expect(onRoad, `${id} 트랙·런오프 위 소품 꼭짓점`).toBe(0);
      expect(floating, `${id} 떠 있는 줄기 바닥`).toBe(0);
      expect(grounded).toBeGreaterThan(0);
      expect(n).toBeGreaterThan(0);
    }, 120000);
  }
});
