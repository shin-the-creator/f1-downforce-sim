import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { loadGlb } from './glb';
import { buildCircuit, CIRCUITS, type CircuitId } from '../src/physics/circuits';
import { DEFAULT_MODEL, DEFAULT_SETUP, runSetup } from '../src/physics/model';
import { parseWingCsv } from '../src/physics/aero';
import { HeightField, liftAboveRoad } from '../src/race/heightField';
import { DECAL_BIAS } from '../src/ui/raceViewer';
import { GUIDE_DEFAULTS, guideDashes, guideKind, guideTilt, pointAtDistance, brakeKind, maxDecel } from '../src/race/guide';

/** 레이스 3D: 도로 높이 격자, 도로 위 표시 맞추기, 주행 가이드 */

const DECALS = /^(Track_Rubber|Track_Line_[LR]|Track_Kerbs_[LR]|StartLine|Start_Grid)$/;
// 앱(raceViewer.ts)과 같은 값 (가정값)
const MIN = 0.004;
const MAX = 0.03;

describe.each(['monaco', 'monza'] as CircuitId[])('트랙 표면 (%s)', (id) => {
  let scene: THREE.Object3D;
  let road: THREE.Object3D;
  let field: HeightField;
  const ready = (async () => {
    scene = await loadGlb(`../public/models/${id}_track.glb`);
    scene.updateMatrixWorld(true);
    road = scene.getObjectByName('Track_Asphalt')!;
    field = new HeightField([road]);
  })();

  it('격자 높이 = 위에서 쏜 광선이 처음 만난 도로 높이', async () => {
    await ready;
    const ray = new THREE.Raycaster();
    const pos = (road as THREE.Mesh).geometry?.attributes.position ?? (road.children[0] as THREE.Mesh).geometry.attributes.position;
    const v = new THREE.Vector3();
    let n = 0;
    for (let k = 0; k < pos.count && n < 60; k += Math.floor(pos.count / 60)) {
      v.fromBufferAttribute(pos, k).applyMatrix4((road as THREE.Mesh).isMesh ? road.matrixWorld : road.children[0].matrixWorld);
      // 꼭짓점에서 살짝 비킨 점 (삼각형 안쪽)
      const x = v.x + 0.37;
      const z = v.z - 0.21;
      ray.set(new THREE.Vector3(x, 2000, z), new THREE.Vector3(0, -1, 0));
      const hit = ray.intersectObject(road, true)[0];
      const h = field.heightAt(x, z);
      if (!hit) {
        expect(h).toBeNull();
        continue;
      }
      expect(h).not.toBeNull();
      expect(h!).toBeCloseTo(hit.point.y, 6);
      n++;
    }
    expect(n).toBeGreaterThan(20);
  });

  it('도로 위 표시를 맞춘 뒤: 꼭짓점은 도로 + [4 mm, 3 cm], 변·면 가운데의 남은 파묻힘은 깊이 bias 보다 작다', async () => {
    await ready;
    const decals: THREE.Mesh[] = [];
    scene.traverse((o) => {
      if (DECALS.test(o.name)) o.traverse((m) => (m as THREE.Mesh).isMesh && decals.push(m as THREE.Mesh));
    });
    expect(decals.length).toBeGreaterThan(3);
    let before = Infinity;
    let after = Infinity;
    const v = new THREE.Vector3();
    const tri = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    const worst = (m: THREE.Mesh): number => {
      const pos = m.geometry.attributes.position;
      const idx = m.geometry.index;
      const cnt = idx ? idx.count : pos.count;
      let w = Infinity;
      for (let t = 0; t < cnt; t += 3) {
        for (let q = 0; q < 3; q++) tri[q].fromBufferAttribute(pos, idx ? idx.getX(t + q) : t + q).applyMatrix4(m.matrixWorld);
        const samples = [tri[0], tri[1], tri[2], tri[0].clone().add(tri[1]).multiplyScalar(0.5), tri[1].clone().add(tri[2]).multiplyScalar(0.5), tri[2].clone().add(tri[0]).multiplyScalar(0.5), tri[0].clone().add(tri[1]).add(tri[2]).divideScalar(3)];
        for (const s of samples) {
          const g = field.heightAt(s.x, s.z);
          if (g !== null) w = Math.min(w, s.y - g);
        }
      }
      return w;
    };
    for (const m of decals) before = Math.min(before, worst(m));
    for (const m of decals) liftAboveRoad(m, field, MIN, MAX);
    for (const m of decals) {
      after = Math.min(after, worst(m));
      const pos = m.geometry.attributes.position;
      for (let k = 0; k < pos.count; k++) {
        v.fromBufferAttribute(pos, k).applyMatrix4(m.matrixWorld);
        const g = field.heightAt(v.x, v.z);
        if (g === null) continue;
        expect(v.y - g).toBeGreaterThanOrEqual(MIN - 1e-5) // 정점이 float32 라 수백 m 좌표에서 수 µm 반올림;
        expect(v.y - g).toBeLessThanOrEqual(MAX + 1e-5);
      }
    }
    console.log(`[${id}] 도로 위 표시 − 도로 최소: 맞추기 전 ${(before * 1000).toFixed(1)} mm → 후 ${(after * 1000).toFixed(1)} mm`);
    // 꼭짓점 사이(삼각형 가운데)는 도로의 꺾인 곳을 건너 파묻힐 수 있다 → 화면에서는 DECAL_BIAS 로 처리. 그보다 작아야 한다
    expect(after).toBeGreaterThan(-DECAL_BIAS);
    expect(after).toBeGreaterThanOrEqual(before);
  });
}, 120000);

const wing = parseWingCsv(readFileSync(new URL('../data/wing_data.csv', import.meta.url), 'utf8'));
describe('주행 가이드 (순수 함수)', () => {
  const c = CIRCUITS.monza;
  const root = new URL('../', import.meta.url);
  const tr = buildCircuit('monza', readFileSync(new URL(c.csvPath, root), 'utf8'), {}, readFileSync(new URL(c.zPath, root), 'utf8'));
  const lap = runSetup(tr, DEFAULT_SETUP, wing, DEFAULT_MODEL).lap;

  it('주행 상태 → 종류', () => {
    expect(guideKind('brake')).toBe('brake');
    expect(guideKind('corner')).toBe('corner');
    expect(guideKind('accel')).toBe('accel');
    expect(guideKind('top')).toBe('accel');
  });

  it('조각은 차 앞 [startAhead, startAhead + range] 안, 고정 간격에서 시작 (차가 움직여도 도로에 붙어 보임)', () => {
    const o = GUIDE_DEFAULTS;
    const period = o.dash + o.gap;
    for (const carS of [0, 123.4, 2000.7]) {
      const ds = guideDashes(lap, carS);
      expect(ds.length).toBeGreaterThan(o.range / period - 2);
      for (const d of ds) {
        const s0 = d.points[0].s;
        const along = (((s0 - carS) % tr.length) + tr.length) % tr.length;
        expect(along).toBeGreaterThanOrEqual(o.startAhead - 1e-6);
        expect(along).toBeLessThanOrEqual(o.startAhead + o.range + 1e-6);
        expect(Math.abs(s0 / period - Math.round(s0 / period))).toBeLessThan(1e-6);
      }
    }
  });

  it('조각 점은 주행선 위 (가장 가까운 선 점과 ds 이내), 한 바퀴 끝에서 처음으로 이어진다', () => {
    const ds = guideDashes(lap, tr.length - 30);
    expect(ds.some((d) => d.points[0].s < 50)).toBe(true);
    for (const d of ds.slice(0, 5))
      for (const p of d.points) {
        const q = pointAtDistance(lap, p.s);
        expect(Math.hypot(tr.x[q.index] - p.x, tr.y[q.index] - p.y)).toBeLessThanOrEqual(tr.ds + 1e-6);
      }
  });

  it('제동·코너·가속 세 종류가 한 바퀴 안에 모두 나온다', () => {
    const kinds = new Set<string>();
    for (let s = 0; s < tr.length; s += 100) for (const d of guideDashes(lap, s)) kinds.add(d.kind);
    expect([...kinds].sort()).toEqual(['accel', 'brake', 'corner']);
  });
});

describe('주행 가이드: 멀리서는 서 있다가 다가오면 눕는다', () => {
  const root = new URL('../', import.meta.url);
  const c = CIRCUITS.monza;
  const wing = parseWingCsv(readFileSync(new URL('data/wing_data.csv', root), 'utf8'));
  const tr = buildCircuit('monza', readFileSync(new URL(c.csvPath, root), 'utf8'), {}, readFileSync(new URL(c.zPath, root), 'utf8'));
  const lap = runSetup(tr, DEFAULT_SETUP, wing, DEFAULT_MODEL).lap;
  const o = GUIDE_DEFAULTS;

  it('각도: 가까우면 0, 멀면 90°, 그 사이는 거리에 따라 늘기만 함', () => {
    expect(guideTilt(o.startAhead)).toBe(0);
    expect(guideTilt(o.flatWithin)).toBe(0);
    expect(guideTilt(o.uprightBeyond)).toBeCloseTo(Math.PI / 2, 12);
    expect(guideTilt(o.startAhead + o.range)).toBeCloseTo(Math.PI / 2, 12);
    let prev = -1;
    for (let d = 0; d <= 130; d += 0.5) {
      const t = guideTilt(d);
      expect(t).toBeGreaterThanOrEqual(prev);
      prev = t;
    }
  });

  it('경첩(첫 점)은 늘 도로 위(up = 0), 조각 길이는 세워도 그대로, 누운 조각은 up = 0', () => {
    for (const carS of [0, 777.7, 3000]) {
      const ds = guideDashes(lap, carS);
      expect(ds.some((d) => d.tilt === 0)).toBe(true);
      expect(ds.some((d) => d.tilt > 1.5)).toBe(true);
      for (const [k, d] of ds.entries()) {
        expect(d.points[0].up).toBe(0);
        if (k === ds.length - 1) continue; // 마지막 조각은 범위 끝에서 잘릴 수 있음
        const last = d.points[d.points.length - 1];
        const along = (((last.s - d.points[0].s) % tr.length) + tr.length) % tr.length;
        expect(Math.hypot(along, last.up)).toBeCloseTo(o.dash, 1);
        if (d.tilt === 0) for (const p of d.points) expect(p.up).toBe(0);
      }
    }
  });
});

describe('주행 가이드 색: 실시간 제동 판단', () => {
  it('한계 속도 이상이면 초록, 필요 감속도가 작으면 노랑, 크면 빨강', () => {
    expect(brakeKind(50, 60, 100, 40)).toBe('accel');
    expect(brakeKind(80, 70, 200, 40)).toBe('corner'); // (6400−4900)/400 = 3.75 m/s²
    expect(brakeKind(80, 30, 80, 40)).toBe('brake'); // (6400−900)/160 = 34.4 m/s² ≥ 0.75·40
  });
  it('차가 빠를수록 빨강이 더 멀리서부터 (같은 코너)', () => {
    const redFrom = (v: number) => {
      let far = 0;
      for (let d = 1; d < 400; d++) if (brakeKind(v, 25, d, 40) === 'brake') far = d;
      return far;
    };
    expect(redFrom(90)).toBeGreaterThan(redFrom(70));
    expect(redFrom(70)).toBeGreaterThan(redFrom(50));
  });
  it('실제 랩 (몬차): 최대 감속도가 양수이고, 직선 끝 제동 전 빨강이 나온다', () => {
    const root = new URL('../', import.meta.url);
    const c = CIRCUITS.monza;
    const wing = parseWingCsv(readFileSync(new URL('data/wing_data.csv', root), 'utf8'));
    const tr = buildCircuit('monza', readFileSync(new URL(c.csvPath, root), 'utf8'), {}, readFileSync(new URL(c.zPath, root), 'utf8'));
    const lap = runSetup(tr, DEFAULT_SETUP, wing, DEFAULT_MODEL).lap;
    expect(maxDecel(lap)).toBeGreaterThan(5);
    let red = 0;
    for (let s = 0; s < tr.length; s += 20) red += guideDashes(lap, s).filter((d) => d.kind === 'brake').length;
    expect(red).toBeGreaterThan(0);
  });
});
