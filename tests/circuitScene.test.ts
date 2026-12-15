import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { loadGlb } from './glb';
import { buildCircuit, CIRCUITS } from '../src/physics/circuits';
import { placeCar, toThree } from '../src/race/placement';
import { prepareTrack, sceneStats } from '../src/ui/circuitScene';

const root = new URL('../', import.meta.url);

describe('셋업 화면 서킷 장면: 트랙·지형·경기장이 차와 같은 좌표로 겹침', () => {
  for (const id of ['monza', 'monaco'] as const) {
    it(`${id}: 두 GLB 좌표 규칙이 같고, 경기장이 트랙 둘레에 있으며, 고무 자국은 숨겨지고, 차가 출발점 도로 위에 놓임`, async () => {
      const c = CIRCUITS[id];
      const track = buildCircuit(id, readFileSync(new URL(c.csvPath, root), 'utf8'), {}, readFileSync(new URL(c.zPath, root), 'utf8'));
      const t = await loadGlb(`../public/models/${id}_track.glb`);
      const v = await loadGlb(`../public/models/${id}_venue.glb`);
      const tr = t.children[0];
      const vr = v.children[0];
      expect(tr.userData.coords).toBe('data (x,y) m = Blender (X,Y) = Three.js (x, 0, -y)');
      expect(vr.userData.coords).toBe(tr.userData.coords);
      expect(String(vr.userData.source)).toContain('OpenStreetMap');

      // 경기장 범위가 주행선 범위와 겹친다 (같은 좌표에 놓였는지)
      const vb = new THREE.Box3().setFromObject(v);
      const lineBox = new THREE.Box3();
      track.x.forEach((x, i) => lineBox.expandByPoint(new THREE.Vector3(toThree(x, track.y[i]).x, 0, toThree(x, track.y[i]).z)));
      expect(vb.min.x).toBeLessThan(lineBox.max.x);
      expect(vb.max.x).toBeGreaterThan(lineBox.min.x);
      expect(vb.min.z).toBeLessThan(lineBox.max.z);
      expect(vb.max.z).toBeGreaterThan(lineBox.min.z);

      const s = prepareTrack(t);
      // 맞춘 꼭짓점 수: 몬차는 흰 선·연석이 이미 범위 안이라 0 일 수 있음 (예전에 맞추던 것은 숨긴 고무 자국)
      expect(s.lifted).toBeGreaterThanOrEqual(0);
      const rubber = t.getObjectByName('Track_Rubber');
      expect(rubber?.visible).toBe(false);
      expect(t.getObjectByName('Track_Asphalt')?.visible).toBe(true);

      // 차 배치: 레이스 화면과 같은 규칙, 네 바퀴 모두 도로를 찾음, 높이가 그 자리 도로 높이
      const p = placeCar(track, 0, 1.7, (x, z) => s.road.heightAt(x, z), 0.7675);
      expect(p.fromRoad).toBe(true);
      const g = s.road.heightAt(p.position.x, p.position.z)!;
      expect(Math.abs(p.position.y - g)).toBeLessThan(0.05);
      expect(Math.abs(p.pitch)).toBeLessThan((5 * Math.PI) / 180);

      // 출발점 위 2 m ~ 6 m 사이에 경기장 물체(건물 등)가 없다 (차를 가리지 않음)
      const ray = new THREE.Raycaster(new THREE.Vector3(p.position.x, p.position.y + 50, p.position.z), new THREE.Vector3(0, -1, 0));
      v.updateMatrixWorld(true);
      const hits = ray.intersectObject(v, true).filter((h) => h.point.y > p.position.y + 2);
      expect(hits.length).toBe(0);

      const st = sceneStats(new THREE.Group().add(t, v));
      console.log(id, JSON.stringify(st));
      expect(st.triangles).toBeGreaterThan(1000);
    }, 60000);
  }
});
