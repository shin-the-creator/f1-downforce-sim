import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { loadGlb } from './glb';
import { applySetupPose, findPoseTargets } from '../src/app/carPose';
import { parseWingCsv } from '../src/physics/aero';
import { buildCircuit } from '../src/physics/circuits';
import { DEFAULT_MODEL, DEFAULT_SETUP, runSetup } from '../src/physics/model';
import { clampSetup, SETUP_SLIDERS, setupPose } from '../src/physics/setupRanges';
import { PRESETS } from '../src/app/presets';

const wing = parseWingCsv(readFileSync(new URL('../data/wing_data.csv', import.meta.url), 'utf8'));

describe('셋업 화면: 슬라이더 범위', () => {
  it('윙 슬라이더 범위가 윙 데이터 받음각 범위 안', () => {
    const angles = wing.angle;
    for (const k of ['frontWingDeg', 'rearWingDeg'] as const) {
      const d = SETUP_SLIDERS.find((s) => s.key === k)!;
      expect(d.min).toBeGreaterThanOrEqual(angles[0]);
      expect(d.max).toBeLessThanOrEqual(angles[angles.length - 1]);
    }
  });

  it('기본 셋업과 예시 셋업이 모두 슬라이더 범위 안 (자르기 전후가 같음)', () => {
    for (const s of [DEFAULT_SETUP, ...PRESETS.map((p) => p.setup)]) expect(clampSetup(s)).toEqual(s);
  });

  it('범위 밖 값은 끝 값으로 잘림', () => {
    const c = clampSetup({ frontWingDeg: -5, rearWingDeg: 99, diffuserDeg: 12, rideHeightMm: 1 });
    expect(c.frontWingDeg).toBe(0);
    expect(c.rearWingDeg).toBe(20);
    expect(c.rideHeightMm).toBe(15);
  });

  it('리어 윙을 세우면 몬차 랩타임 계산값이 바뀜 (슬라이더 → 물리 엔진 연결)', () => {
    const csv = readFileSync(new URL('../data/tracks/monza_tum.csv', import.meta.url), 'utf8');
    const track = buildCircuit('monza', csv);
    const a = runSetup(track, DEFAULT_SETUP, wing, DEFAULT_MODEL);
    const b = runSetup(track, { ...DEFAULT_SETUP, rearWingDeg: 18 }, wing, DEFAULT_MODEL);
    expect(b.aero.cds).toBeGreaterThan(a.aero.cds);
    expect(b.lap.maxSpeed).toBeLessThan(a.lap.maxSpeed);
  });
});

describe('셋업 화면: 3D 부품 연동 (car.glb)', () => {
  it('움직이는 부품 4개를 role 로 찾음', async () => {
    const t = findPoseTargets(await loadGlb('../public/models/car.glb'));
    expect(t.frontWing?.name).toBe('FrontWing_Flap_Pivot');
    expect(t.rearWing?.name).toBe('RearWing_Flap_Pivot');
    expect(t.diffuser?.name).toBe('Diffuser_Pivot');
    expect(t.chassis?.name).toBe('Chassis');
  });

  it('슬라이더 값 그대로 회전·높이가 바뀌고, 이름·colorZone 은 그대로', async () => {
    const scene = await loadGlb('../public/models/car.glb');
    const before: string[] = [];
    scene.traverse((o) => before.push(`${o.name}|${o.userData.colorZone ?? ''}`));
    const t = findPoseTargets(scene);
    const s = { frontWingDeg: 15, rearWingDeg: 5, diffuserDeg: 20, rideHeightMm: 45 };
    applySetupPose(t, s);
    const p = setupPose(s);
    const ax = (o: THREE.Object3D) => o.rotation[o.userData.axis as 'x' | 'y' | 'z'] * Number(o.userData.sign);
    expect(ax(t.frontWing!)).toBeCloseTo(p.frontWingRad, 6);
    expect(ax(t.rearWing!)).toBeCloseTo(THREE.MathUtils.degToRad(5), 6);
    expect(ax(t.diffuser!)).toBeCloseTo(THREE.MathUtils.degToRad(20), 6);
    expect(t.chassis!.position.y).toBeCloseTo(0.045, 6);
    const after: string[] = [];
    scene.traverse((o) => after.push(`${o.name}|${o.userData.colorZone ?? ''}`));
    expect(after).toEqual(before);
  });
});
