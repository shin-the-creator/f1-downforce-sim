import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { loadGlb } from './glb';
import { applySetupPose, findPoseTargets } from '../src/app/carPose';
import { buildCircuit, CIRCUITS } from '../src/physics/circuits';
import { DEFAULT_SETUP } from '../src/physics/model';
import { placeCar, placeCarAt } from '../src/race/placement';
import { HeightField } from '../src/race/heightField';

/**
 * 모나코 노면과 차 배치 (차체 관통 조사의 회귀 검사)
 *  - 노면 톱니: 1 m 간격 높이의 2차 차분 최대. 폭 방향을 나누기 전 0.139 1/m → 나눈 뒤 0.048 1/m (측정값)
 *  - 차체가 도로 아래로 들어가는 점 수 (고정 라인 2 m 마다): 전 36 → 후(+좌우 기울기) 9 (측정값)
 * 기준값은 측정값에 여유를 둔 가정값이다. 남은 관통(s≈518 m, 약 −88 mm)은 보고서의 한계 참고.
 */
describe('모나코 노면·차 배치', () => {
  const ready = (async () => {
    const scene = await loadGlb('../public/models/monaco_track.glb');
    scene.updateMatrixWorld(true);
    const field = new HeightField([scene.getObjectByName('Track_Asphalt')!]);
    const car = await loadGlb('../public/models/car.glb');
    applySetupPose(findPoseTargets(car), DEFAULT_SETUP);
    car.rotation.order = 'YZX';
    const c = CIRCUITS.monaco;
    const root = new URL('../', import.meta.url);
    const tr = buildCircuit('monaco', readFileSync(new URL(c.csvPath, root), 'utf8'), {}, readFileSync(new URL(c.zPath, root), 'utf8'));
    return { field, car, tr };
  })();

  it('노면 톱니(1 m 간격 2차 차분)가 0.07 1/m 미만 (폭 방향 1 m 칸 메시)', async () => {
    const { field, tr } = await ready;
    const n = tr.x.length;
    const g = (k: number) => field.heightAt(tr.x[(k + n) % n], -tr.y[(k + n) % n]);
    let saw = 0;
    for (let i = 0; i < n; i++) {
      const a = g(i - 1), b = g(i), c = g(i + 1);
      if (a !== null && b !== null && c !== null) saw = Math.max(saw, Math.abs(a - 2 * b + c) / tr.ds ** 2);
    }
    expect(saw).toBeLessThan(0.07);
  });

  it('좌우 기울기 부호: 왼쪽이 높은 도로면 roll + (왼쪽이 올라감)', () => {
    // 데이터 좌표 왼쪽(+y)으로 갈수록 높은 평면 z = 0.1 y, 진행 방향 +x
    const p = placeCarAt(0, 0, 0, 0, 1.7, (_x, z) => 0.1 * -z, 0.8);
    expect(p.roll).toBeCloseTo(Math.atan(0.1), 9);
    expect(p.pitch).toBeCloseTo(0, 9);
  });

  it('고정 라인을 2 m 마다 놓을 때 차체가 도로 아래로 가는 점이 15 곳 이하 (전 36 곳)', async () => {
    const { field, car, tr } = await ready;
    car.updateMatrixWorld(true);
    const v = new THREE.Vector3();
    const low: { m: THREE.Mesh; idx: number[] }[] = [];
    car.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || /^(Tyre|TyreBand|Rim|Brake|Wheel)/.test(m.name)) return;
      const p = m.geometry.attributes.position;
      const idx: number[] = [];
      for (let k = 0; k < p.count; k++) if (v.fromBufferAttribute(p, k).applyMatrix4(m.matrixWorld).y < 0.12) idx.push(k);
      if (idx.length) low.push({ m, idx });
    });
    let under = 0;
    for (let i = 0; i < tr.x.length; i += 2) {
      const p = placeCar(tr, i, 1.7, (x, z) => field.heightAt(x, z), 0.7925);
      car.position.set(p.position.x, p.position.y, p.position.z);
      car.rotation.set(p.roll, p.yaw, p.pitch);
      car.updateMatrixWorld(true);
      let mn = Infinity;
      for (const l of low) {
        const pa = l.m.geometry.attributes.position;
        for (const q of l.idx) {
          v.fromBufferAttribute(pa, q).applyMatrix4(l.m.matrixWorld);
          const g = field.heightAt(v.x, v.z);
          if (g !== null) mn = Math.min(mn, v.y - g);
        }
      }
      if (mn < 0) under++;
    }
    expect(under).toBeLessThanOrEqual(15);
  });
}, 300000);
