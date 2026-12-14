import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { loadGlb } from './glb';
import { applySetupPose, findPoseTargets } from '../src/app/carPose';
import { buildCircuit, CIRCUITS, type CircuitId } from '../src/physics/circuits';
import { DEFAULT_SETUP } from '../src/physics/model';
import type { Track } from '../src/physics/track';
import { headingAt, placeCar, toThree, yawForHeading } from '../src/race/placement';

/**
 * 레이스 3D 첫 단계: 서킷 위 차 배치 검사.
 * 앱(raceViewer.ts)과 같은 방법으로 실제 트랙 GLB 의 도로(Track_Asphalt)에 광선을 쏴 높이를 맞춘다.
 */
// 타이어 바닥과 도로 사이 허용 차 (가정값: 2 cm. 화면에서 뜨거나 파묻혀 보이지 않을 정도)
const TYRE_TOL = 0.02;

function track(id: CircuitId): Track {
  const c = CIRCUITS[id];
  const root = new URL('../', import.meta.url);
  return buildCircuit(id, readFileSync(new URL(c.csvPath, root), 'utf8'), {}, readFileSync(new URL(c.zPath, root), 'utf8'));
}

/** 출발점, 가장 곧은 곳(앞뒤 50점 안의 최대 곡률이 가장 작은 점), 가장 급한 코너 */
function samplePoints(t: Track): Record<string, number> {
  const n = t.kappa.length;
  let corner = 0;
  for (let i = 0; i < n; i++) if (Math.abs(t.kappa[i]) > Math.abs(t.kappa[corner])) corner = i;
  let straight = 0;
  let best = Infinity;
  for (let i = 0; i < n; i += 10) {
    let m = 0;
    for (let k = -50; k <= 50; k++) m = Math.max(m, Math.abs(t.kappa[(i + k + n) % n]));
    if (m < best) [best, straight] = [m, i];
  }
  return { 출발점: 0, 직선: straight, 코너: corner };
}

describe('좌표 변환과 방향 (순수 함수)', () => {
  it('데이터 (x, y, z) → Three.js (x, z, −y)', () => {
    expect(toThree(1, 2, 3)).toEqual({ x: 1, y: 3, z: -2 });
  });
  it('rotation.y = heading 이면 차의 앞(+x)이 데이터 진행 방향을 향한다 (8방향)', () => {
    for (let k = 0; k < 8; k++) {
      const h = (k * Math.PI) / 4 - Math.PI;
      const fwd = new THREE.Vector3(1, 0, 0).applyEuler(new THREE.Euler(0, yawForHeading(h), 0));
      const want = toThree(Math.cos(h), Math.sin(h));
      expect(fwd.x).toBeCloseTo(want.x, 9);
      expect(fwd.z).toBeCloseTo(want.z, 9);
    }
  });
});

describe.each(['monza', 'monaco'] as CircuitId[])('서킷 위 차 배치: %s', (id) => {
  it('출발점·직선·코너에서 차 앞이 진행 방향, 네 바퀴가 도로에 닿고 바닥판은 도로 위', async () => {
    const t = track(id);
    const tr = await loadGlb(`../public/models/${id}_track.glb`);
    tr.updateMatrixWorld(true);
    const road = tr.getObjectByName('Track_Asphalt')!;
    expect(road).toBeTruthy();
    const ray = new THREE.Raycaster();
    const ground = (x: number, z: number) => {
      ray.set(new THREE.Vector3(x, 2000, z), new THREE.Vector3(0, -1, 0));
      return ray.intersectObject(road, true)[0]?.point.y ?? null;
    };
    const car = await loadGlb('../public/models/car.glb');
    applySetupPose(findPoseTargets(car), DEFAULT_SETUP);
    const xs: number[] = [];
    car.traverse((o) => o.userData?.role === 'wheel' && xs.push(o.position.x));
    const half = (Math.max(...xs) - Math.min(...xs)) / 2;
    car.rotation.order = 'YZX';

    for (const [where, i] of Object.entries(samplePoints(t))) {
      const p = placeCar(t, i, half, ground);
      expect(p.fromRoad, `${where}: 도로 표면을 찾음`).toBe(true);
      car.position.set(p.position.x, p.position.y, p.position.z);
      car.rotation.set(0, p.yaw, p.pitch);
      car.updateMatrixWorld(true);

      // 진행 방향: 차 앞(+x)과 바로 다음 레이싱 라인 점(약 1 m 앞)으로 가는 방향의 사잇각 (데이터 → Three.js 변환 후).
      // 더 먼 점을 쓰면 급한 코너에서 두 점을 잇는 선 자체가 접선과 벌어진다 (5 m 앞이면 모나코 최급 코너에서 약 18°)
      const n = t.x.length;
      const a = toThree(t.x[i], t.y[i]);
      const b = toThree(t.x[(i + 1) % n], t.y[(i + 1) % n]);
      const want = new THREE.Vector3(b.x - a.x, 0, b.z - a.z).normalize();
      const fwd = new THREE.Vector3(1, 0, 0).applyQuaternion(car.quaternion).setY(0).normalize();
      expect(fwd.dot(want), `${where}: 방향`).toBeGreaterThan(Math.cos((5 * Math.PI) / 180)); // 5° 안 (가정값)
      expect(Math.abs(headingAt(t, i) - p.yaw)).toBe(0);

      // 바퀴·바닥판 최저점과 그 아래 도로 높이 차
      const v = new THREE.Vector3();
      let floor = Infinity;
      const tyres: Record<string, number> = {};
      car.traverse((o) => {
        const m = o as THREE.Mesh;
        const ty = /^Tyre_(FL|FR|RL|RR)/.exec(m.name);
        if (!m.isMesh || (!ty && !/^Floor/.test(m.name))) return;
        const pos = m.geometry.attributes.position;
        let low = new THREE.Vector3(0, Infinity, 0);
        for (let k = 0; k < pos.count; k++) {
          v.fromBufferAttribute(pos, k).applyMatrix4(m.matrixWorld);
          if (v.y < low.y) low = v.clone();
        }
        const g = ground(low.x, low.z)!;
        if (ty) tyres[ty[1]] = Math.min(tyres[ty[1]] ?? Infinity, low.y - g);
        else floor = Math.min(floor, low.y - g);
      });
      expect(Object.keys(tyres).sort(), `${where}: 바퀴 4개`).toEqual(['FL', 'FR', 'RL', 'RR']);
      for (const [w, gap] of Object.entries(tyres)) expect(Math.abs(gap), `${where} ${w} 타이어-도로`).toBeLessThan(TYRE_TOL);
      expect(floor, `${where}: 바닥판이 도로 위`).toBeGreaterThan(0);
    }
  }, 120_000);
});
