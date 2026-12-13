import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { loadGlb } from './glb';
import { parseCenterlineCsv } from '../src/physics/track';


describe('경기장 디테일 (OpenStreetMap)', () => {
  for (const [id, root, csv] of [
    ['monza', 'Monza_Venue', '../data/tracks/monza_tum.csv'],
    ['monaco', 'Monaco_Venue', '../data/tracks/monaco.csv'],
  ] as const) {
    it(`${id}: 출처 표시가 있고, 건물이 트랙(가장자리 안쪽)을 막지 않는다`, async () => {
      const venue = await loadGlb(`../public/models/${id}_venue.glb`);
      const r = venue.getObjectByName(root)!;
      expect(r.userData.source).toContain('OpenStreetMap');
      const cl = parseCenterlineCsv(readFileSync(new URL(csv, import.meta.url), 'utf-8'));
      // 중심선 점 공간 해시
      const cell = 30;
      const grid = new Map<string, typeof cl>();
      for (const p of cl) {
        const k = `${Math.floor(p.x / cell)},${Math.floor(p.y / cell)}`;
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k)!.push(p);
      }
      /** 점에서 트랙 가장자리까지 거리 (음수면 트랙 안) */
      const edgeDist = (x: number, y: number) => {
        let best = Infinity;
        const cx = Math.floor(x / cell);
        const cy = Math.floor(y / cell);
        for (let dx = -1; dx <= 1; dx++)
          for (let dy = -1; dy <= 1; dy++)
            for (const p of grid.get(`${cx + dx},${cy + dy}`) ?? []) best = Math.min(best, Math.hypot(p.x - x, p.y - y) - Math.max(p.wLeft, p.wRight));
        return best;
      };
      let checked = 0;
      venue.updateWorldMatrix(true, true);
      for (const name of ['Venue_Buildings', 'Venue_Buildings_Warm', 'Venue_Buildings_White', 'Venue_Buildings_Industrial', 'Venue_Grandstands']) {
        const obj = venue.getObjectByName(name);
        if (!obj) continue;
        // 재질이 여러 개(외벽·지붕)인 메시는 glTF 로더가 그룹 + 자식 메시로 나눈다
        obj.traverse((o) => {
          const m = o as THREE.Mesh;
          if (!m.isMesh) return;
          const pos = m.geometry.attributes.position;
          const v = new THREE.Vector3();
          for (let i = 0; i < pos.count; i++) {
            v.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld);
            // Three.js (x, y, z) → 데이터 (x, −z)
            expect(edgeDist(v.x, -v.z), `${name} 꼭짓점 ${i}`).toBeGreaterThan(0.3);
            checked++;
          }
        });
      }
      expect(checked).toBeGreaterThan(1000);
    });
  }

  it('몬차: 실제 관중석과 피트 레인이 들어 있다', async () => {
    const venue = await loadGlb('../public/models/monza_venue.glb');
    let standVerts = 0;
    venue.getObjectByName('Venue_Grandstands')!.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) standVerts += (o as THREE.Mesh).geometry.attributes.position.count;
    });
    expect(standVerts).toBeGreaterThan(200);
    expect(venue.getObjectByName('Venue_PitLane')).toBeDefined();
    // 나무 두 종류(침엽수·활엽수), 큰 관중석의 지붕·기둥, 관중석 앞 철망 (배치는 가정)
    for (const n of ['Venue_Trees_Trunks', 'Venue_Trees_Conifer', 'Venue_Trees_Broadleaf', 'Venue_Grandstand_Roofs', 'Venue_Grandstand_Columns', 'Venue_Catch_Fences']) {
      expect(venue.getObjectByName(n), n).toBeDefined();
    }
  });

  it('질감: 외벽·좌석·노면 재질에 이미지와 UV 가 있다', async () => {
    const venue = await loadGlb('../public/models/monza_venue.glb');
    const track = await loadGlb('../public/models/monza_track.glb');
    const found = new Set<string>();
    for (const g of [venue, track]) {
      g.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        const mat = m.material as THREE.MeshStandardMaterial;
        if (mat.map && m.geometry.attributes.uv) found.add(mat.name);
      });
    }
    for (const n of ['Facade_Light', 'Grandstand_Seats', 'Asphalt', 'Grass', 'Gravel', 'Rubber_Line']) expect(found.has(n), n).toBe(true);
  });

  it('몬차 서킷: 고무 자국·출발 그리드·신호등·런오프가 있고, 가짜 관중석 상자는 없다', async () => {
    const track = await loadGlb('../public/models/monza_track.glb');
    for (const n of ['Track_Rubber', 'Start_Grid', 'Gantry_Beam', 'Runoff_L', 'Gravel_L']) expect(track.getObjectByName(n), n).toBeDefined();
    let fake = 0;
    track.traverse((o) => {
      if (/^Grandstand/.test(o.name)) fake++;
    });
    expect(fake).toBe(0);
  });

  it('모나코 터널: OSM tunnel=yes 구간(주 터널 Boulevard Louis II, 중심선 점 약 125~198)에 있다', async () => {
    const track = await loadGlb('../public/models/monaco_track.glb');
    const tunnels: THREE.Object3D[] = [];
    track.traverse((o) => {
      if (o.userData.role === 'tunnel') tunnels.push(o);
    });
    expect(tunnels.length).toBeGreaterThanOrEqual(1);
    const main = tunnels.find((t) => (t.userData.centerlineRange as number[])[1] - (t.userData.centerlineRange as number[])[0] > 40)!;
    expect(main).toBeDefined();
    const [a, b] = main.userData.centerlineRange as number[];
    expect(a).toBeGreaterThan(115);
    expect(b).toBeLessThan(210);
    expect(String(main.userData.source)).toContain('OpenStreetMap');
    // 터널 안 높이: 천장이 노면보다 6 m 이상 위 (차가 지나갈 수 있음)
    const box = new THREE.Box3().setFromObject(main);
    expect(box.max.y - box.min.y).toBeGreaterThan(6);
  });
});

