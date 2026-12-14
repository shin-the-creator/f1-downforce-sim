import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, statSync } from 'node:fs';
import * as THREE from 'three';
import { loadGlb } from './glb';
import { applySetupPose, findPoseTargets } from '../src/app/carPose';
import { DEFAULT_SETUP } from '../src/physics/model';

/**
 * 고디테일 차의 웹용 경량판 (tools/blender/web/car_hq_web.glb, build_car_hq.py EXPORT=web) 호환성 검사.
 * 앱 기본 모델 public/models/car.glb 는 이 파일의 복사본이다. 예전 간단한 모델(car_simple_legacy.glb)과
 * 이름·계층·extras·colorZone·움직임 규칙이 같은지 확인한다.
 */
// 비교 기준: 예전 간단한 모델 (앱 기본 모델을 고디테일로 바꾸면서 여기에 보관)
const OLD = '../tools/blender/web/car_simple_legacy.glb';
const APP = '../public/models/car.glb';
const NEW = '../tools/blender/web/car_hq_web.glb';
const NEW_FILE = new URL(NEW, import.meta.url);

// 예산 (프로젝트용 가정값, 외부 표준 아님) — car_web_export.py 와 같은 값
const BUDGET_BYTES = 8 * 1024 * 1024;
const BUDGET_TRIS = 250_000;

/** 메시가 아닌 노드(회전축·바퀴·부착점)의 이름 → (부모 이름, extras) */
function rig(root: THREE.Object3D) {
  const m = new Map<string, { parent: string | undefined; data: Record<string, unknown> }>();
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh || !o.userData.role) return;
    m.set(o.name, { parent: o.parent?.name, data: { ...o.userData } });
  });
  return m;
}

function triangles(root: THREE.Object3D) {
  let n = 0;
  root.traverse((o) => {
    const g = (o as THREE.Mesh).isMesh ? (o as THREE.Mesh).geometry : null;
    if (g) n += (g.index ? g.index.count : g.attributes.position.count) / 3;
  });
  return n;
}

describe.runIf(existsSync(NEW_FILE))('웹용 고디테일 차 (car_hq_web.glb) — 기존 car.glb 와 호환', () => {
  it('앱 기본 모델(public/models/car.glb)이 이 웹용 고디테일 모델과 같은 파일이다', () => {
    expect(readFileSync(new URL(APP, import.meta.url)).equals(readFileSync(NEW_FILE))).toBe(true);
  });

  it('예산 (가정값): 8 MB 이하, 삼각형 250,000 개 이하', async () => {
    expect(statSync(NEW_FILE).size).toBeLessThan(BUDGET_BYTES);
    expect(triangles(await loadGlb(NEW))).toBeLessThan(BUDGET_TRIS);
  });

  it('움직이는 부품·부착점: 이름·부모·extras(role, axis, sign, refRideHeight_m, radius_m …)가 기존과 같다', async () => {
    const a = rig(await loadGlb(OLD));
    const b = rig(await loadGlb(NEW));
    expect([...b.keys()].sort()).toEqual([...a.keys()].sort());
    for (const [name, v] of a) {
      const w = b.get(name)!;
      expect(w.parent, name).toBe(v.parent);
      const { note: _n1, ...va } = v.data; // note(설명 글)만 다를 수 있음
      const { note: _n2, ...wb } = w.data;
      expect(wb, name).toEqual(va);
    }
  });

  it('부착점 위치는 기존과 같고, 바퀴 중심은 지름 0.72 m 타이어가 지면에 닿는 높이', async () => {
    const a = await loadGlb(OLD);
    const b = await loadGlb(NEW);
    for (const n of ['Anchor_Floor', 'Anchor_FrontWing', 'Anchor_RearWing', 'Anchor_CoG', 'Chassis']) {
      expect(b.getObjectByName(n)!.position.toArray(), n).toEqual(a.getObjectByName(n)!.position.toArray());
    }
    const box = new THREE.Box3().setFromObject(b);
    expect(box.min.y).toBeCloseTo(0, 2);
    const size = box.getSize(new THREE.Vector3());
    expect(size.x).toBeGreaterThan(5); // 앞뒤 길이 (디자인 근사값)
    expect(size.x).toBeLessThan(6);
    expect(size.z).toBeGreaterThan(1.8); // 전폭 약 1.9 m (2026 규정 보도값)
    expect(size.z).toBeLessThan(2.0);
    // 앞이 +X (Three.js): 프런트 윙이 리어 윙보다 앞
    const x = (n: string) => new THREE.Box3().setFromObject(b.getObjectByName(n)!).getCenter(new THREE.Vector3()).x;
    expect(x('FrontWing_Main')).toBeGreaterThan(x('RearWing_Main'));
    // 왼쪽(_L) = Three.js −Z (Blender +Y)
    const z = (n: string) => new THREE.Box3().setFromObject(b.getObjectByName(n)!).getCenter(new THREE.Vector3()).z;
    expect(z('Wheel_FL')).toBeLessThan(z('Wheel_FR'));
    expect(z('Sidepod_L')).toBeLessThan(0);
  });

  it('색 구역: 모든 메시에 colorZone, 구역마다 재질 하나, 재질에 색이 들어 있다', async () => {
    const car = await loadGlb(NEW);
    const zoneMats = new Map<string, Set<string>>();
    car.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const zone = (m.userData.colorZone ?? m.parent?.userData.colorZone) as string | undefined;
      expect(zone, m.name).toBeDefined();
      const mat = m.material as THREE.MeshStandardMaterial;
      expect(mat.isMeshStandardMaterial, m.name).toBe(true);
      if (!zoneMats.has(zone!)) zoneMats.set(zone!, new Set());
      zoneMats.get(zone!)!.add(mat.name);
    });
    for (const z of ['body', 'accent', 'flap', 'carbon', 'helmet', 'rim', 'tyre', 'tyreBand']) {
      expect(zoneMats.get(z)?.size, z).toBe(1);
    }
  });

  it('셋업 자세: 윙 플랩 + 각도 = 뒤끝 위로, 디퓨저 + = 뒤끝 위로, 차고는 차체만', async () => {
    const car = await loadGlb(NEW);
    const t = findPoseTargets(car);
    expect(t.frontWing && t.rearWing && t.diffuser && t.chassis).toBeTruthy();
    const back = (n: string) => {
      car.updateWorldMatrix(true, true);
      return new THREE.Box3().setFromObject(car.getObjectByName(n)!);
    };
    const rf0 = back('RearWing_Flap').max.y;
    const d0 = back('Diffuser_Ramp').max.y;
    applySetupPose(t, { ...DEFAULT_SETUP, rearWingDeg: 20, diffuserDeg: 20 });
    expect(back('RearWing_Flap').max.y).toBeGreaterThan(rf0);
    expect(back('Diffuser_Ramp').max.y).toBeGreaterThan(d0);
    const w0 = car.getObjectByName('Wheel_FL')!.getWorldPosition(new THREE.Vector3()).y;
    applySetupPose(t, { ...DEFAULT_SETUP, rideHeightMm: 60 });
    car.updateWorldMatrix(true, true);
    expect(car.getObjectByName('Chassis')!.position.y).toBeCloseTo(0.06, 6);
    expect(car.getObjectByName('Wheel_FL')!.getWorldPosition(new THREE.Vector3()).y).toBeCloseTo(w0, 9);
  });

  // 최소·기준·최대 셋업 각도 (setupRanges.ts 윙 범위 0~20°, 기준 DEFAULT_SETUP 8°)
  // 허용오차 1 cm 는 tests/models.test.ts (기존 car.glb) 와 같은 값 (프로젝트용 가정값)
  const TOL = 0.01;
  for (const deg of [0, DEFAULT_SETUP.frontWingDeg, 20]) {
    it(`플랩 ${deg}°: 플랩이 엔드플레이트 높이·앞뒤 범위 안 (프런트 Flap1·Flap2, 리어)`, async () => {
      const car = await loadGlb(NEW);
      applySetupPose(findPoseTargets(car), { ...DEFAULT_SETUP, frontWingDeg: deg, rearWingDeg: deg });
      car.updateWorldMatrix(true, true);
      // precise = true: 회전한 메시의 실제 꼭짓점으로 경계 상자를 잰다 (기본값은 회전 전 상자의 모서리를 돌려 높이를 과대평가)
      const bb = (n: string) => new THREE.Box3().setFromObject(car.getObjectByName(n)!, true);
      const over: string[] = [];
      for (const [flap, plate] of [
        ['FrontWing_Flap1', 'FrontWing_Endplate_L'],
        ['FrontWing_Flap2', 'FrontWing_Endplate_L'],
        ['FrontWing_Flap2', 'FrontWing_Endplate_R'],
        ['RearWing_Flap', 'RearWing_Endplate_L'],
        ['RearWing_Flap', 'RearWing_Endplate_R'],
      ]) {
        const f = bb(flap);
        const e = bb(plate);
        over.push(`${flap}: 위끝 ${f.max.y.toFixed(3)} / 윗변 ${e.max.y.toFixed(3)} m`);
        expect(f.max.y, `${flap} 위끝 ≤ ${plate} 윗변`).toBeLessThanOrEqual(e.max.y + TOL);
        expect(f.min.y, `${flap} 아래끝 ≥ ${plate} 아랫변`).toBeGreaterThanOrEqual(e.min.y - TOL);
        expect(f.min.x >= e.min.x - TOL && f.max.x <= e.max.x + TOL, `${flap} 앞뒤`).toBe(true);
      }
      console.log(`[플랩 ${deg}°] ${over.join(' · ')}`);
    });

    it(`플랩 ${deg}°: 옆에서 보면 플랩 끝이 엔드플레이트에 가려진다 (광선 검사, 양쪽)`, async () => {
      // 엔드플레이트 안쪽 면보다 바깥에 있는 플랩 끝 꼭짓점마다, 차 바깥에서 안쪽으로 쏜 광선이
      // 그 꼭짓점보다 바깥에서 엔드플레이트에 먼저 닿아야 한다 (뚫고 나오거나 엔드플레이트 밖에 걸치면 실패).
      // 0.5 mm 는 부동소수점 여유 (가정값)
      const car = await loadGlb(NEW);
      applySetupPose(findPoseTargets(car), { ...DEFAULT_SETUP, frontWingDeg: deg, rearWingDeg: deg });
      car.updateWorldMatrix(true, true);
      const rc = new THREE.Raycaster();
      const v = new THREE.Vector3();
      for (const [flap, base] of [
        ['FrontWing_Flap1', 'FrontWing_Endplate'],
        ['FrontWing_Flap2', 'FrontWing_Endplate'],
        ['RearWing_Flap', 'RearWing_Endplate'],
      ]) {
        const f = car.getObjectByName(flap) as THREE.Mesh;
        for (const [sideName, s] of [['L', -1], ['R', 1]] as const) {
          // Three.js 에서 왼쪽(_L) = −Z
          const e = car.getObjectByName(`${base}_${sideName}`) as THREE.Mesh;
          const eb = new THREE.Box3().setFromObject(e, true);
          const zInner = s < 0 ? eb.max.z : eb.min.z;
          const pos = f.geometry.attributes.position;
          let tips = 0;
          let exposed = 0;
          for (let i = 0; i < pos.count; i++) {
            v.fromBufferAttribute(pos, i).applyMatrix4(f.matrixWorld);
            if (s * (v.z - zInner) < -0.002) continue; // 안쪽 면에 닿지 않는 꼭짓점은 제외
            tips++;
            rc.set(new THREE.Vector3(v.x, v.y, s * 3), new THREE.Vector3(0, 0, -s));
            const covered = rc.intersectObject(e, false).some((h) => s * (h.point.z - v.z) >= -0.0005);
            if (!covered) exposed++;
          }
          expect(tips, `${flap} ${sideName} 끝 꼭짓점`).toBeGreaterThan(0);
          expect(exposed, `${flap} ${sideName}: 끝 ${tips}개 중 노출`).toBe(0);
        }
      }
    });
  }
});
