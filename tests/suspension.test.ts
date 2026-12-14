import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { loadGlb } from './glb';
import { cornerOf, CORNERS, followWeight, SUSPENSION, wheelTravel } from '../src/race/suspension';
import { SuspensionRig } from '../src/ui/suspensionRig';

describe('서스펜션 규칙', () => {
  it('바퀴 위치 구분 (x 앞 +, z 오른쪽 +)', () => {
    expect(cornerOf(1.7, -0.79)).toBe('FL');
    expect(cornerOf(1.7, 0.79)).toBe('FR');
    expect(cornerOf(-1.7, -0.74)).toBe('RL');
    expect(cornerOf(-1.7, 0.74)).toBe('RR');
  });
  it('따라가는 비율: 안쪽 0, 바깥 1', () => {
    expect(followWeight(0.1)).toBe(0);
    expect(followWeight(SUSPENSION.inboardAbsZ)).toBe(0);
    expect(followWeight(SUSPENSION.outboardAbsZ)).toBe(1);
    expect(followWeight(0.6)).toBe(1);
  });
  it('바퀴 움직임: 평평하면 노면에 닿게, 한계에서 자름', () => {
    expect(wheelTravel(0.36, 0, 0.36, 0, 0)).toBeCloseTo(0, 12);
    expect(wheelTravel(0.40, 0, 0.36, 0, 0)).toBeCloseTo(-0.04, 12);
    expect(wheelTravel(0.36, 0.05, 0.36, 0, 0)).toBeCloseTo(0.05, 12);
    expect(wheelTravel(0.36, 1, 0.36, 0, 0)).toBe(SUSPENSION.travelLimit);
    expect(wheelTravel(0.36, -1, 0.36, 0, 0)).toBe(-SUSPENSION.travelLimit);
  });
});

describe('car.glb 에 적용: 바퀴 쪽 부품이 바퀴와 떨어지지 않음', () => {
  it('링크 꼭짓점은 두 끝(차체 쪽·바퀴 쪽)에만 있고, 업라이트·캘리퍼·덕트는 전부 바퀴를 따라감', async () => {
    const car = await loadGlb('../public/models/car.glb');
    let links = 0;
    let follow = 0;
    car.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const p = m.geometry.getAttribute('position');
      if (m.name === 'Suspension_Links') {
        for (let k = 0; k < p.count; k++) {
          const w = followWeight(Math.abs(p.getZ(k)));
          expect(w === 0 || w === 1).toBe(true);
          links++;
        }
      } else if (/^(Uprights|Brake_Caliper_|BrakeDuct_)/.test(m.name)) {
        for (let k = 0; k < p.count; k++) expect(followWeight(Math.abs(p.getZ(k)))).toBe(1);
        follow += p.count;
      }
    });
    expect(links).toBeGreaterThan(100);
    expect(follow).toBeGreaterThan(100);
  });

  it('바퀴를 움직이고 차고를 바꿔도, 바퀴 쪽 끝 꼭짓점은 바퀴 중심과의 상대 위치가 그대로', async () => {
    const car = await loadGlb('../public/models/car.glb');
    const rig = new SuspensionRig(car);
    expect(rig.ready).toBe(true);
    const snapshot = () => {
      car.updateMatrixWorld(true);
      const out: { rel: number[]; inner: number[] } = { rel: [], inner: [] };
      const v = new THREE.Vector3();
      const wc = new Map(CORNERS.map((c) => [c, rig.wheel(c)!.o.getWorldPosition(new THREE.Vector3())]));
      car.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh || !/^(Suspension_Links|Uprights|Brake_Caliper_|BrakeDuct_)/.test(m.name)) return;
        const p = m.geometry.getAttribute('position');
        for (let k = 0; k < p.count; k++) {
          const w = followWeight(Math.abs(p.getZ(k) + m.position.z));
          v.fromBufferAttribute(p, k).applyMatrix4(m.matrixWorld);
          const c = cornerOf(v.x, v.z);
          if (w === 1) out.rel.push(v.y - wc.get(c)!.y);
          else out.inner.push(v.y);
        }
      });
      return out;
    };
    rig.apply();
    const a = snapshot();
    let chassis: THREE.Object3D | null = null;
    car.traverse((o) => (o.userData?.role === 'rideHeight' ? (chassis = o) : 0));
    (chassis as unknown as THREE.Object3D).position.y += 0.02; // 차고 +20 mm
    rig.apply({ FL: 0.05, FR: -0.03, RL: 0.07, RR: -0.08 });
    const b = snapshot();
    expect(b.rel.length).toBe(a.rel.length);
    for (let k = 0; k < a.rel.length; k++) expect(Math.abs(b.rel[k] - a.rel[k])).toBeLessThan(1e-5);
    // 차체 쪽 끝은 차체와 함께 (차고만큼만) 움직임
    for (let k = 0; k < a.inner.length; k++) expect(b.inner[k] - a.inner[k]).toBeCloseTo(0.02, 5);
  });
});
