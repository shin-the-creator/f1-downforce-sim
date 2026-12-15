import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { loadGlb } from './glb';

// 회귀 테스트 (모나코 수영장 쪽 직선, 경주 인덱스 i≈1680~1730)
//  예전: 도로 오른쪽 방호벽 바깥과 부두 지형 사이에 바다가 들어와, 도로가 바다 위 다리처럼 보였다.
//  수정: 오른쪽에만 비주행용 콘크리트 띠 Track_Apron_R 을 방호벽 바깥 ~ 지형 경계까지 채운다. 왼쪽 항구 바다는 그대로.
// 대상 구역 (Three.js x, z) — 조사 레이캐스트에서 Sea 가 맞은 범위 x −230~−248, z 267~287 에 여유 10 m (가정값)
const BOX = { x0: -260, x1: -215, z0: 255, z1: 300 };
const OUT = 1.5; // 방호벽 바깥면에서 바깥으로 떨어진 표본 거리 m (조사 때와 같은 값)
const NEAR = 6; // 높이 비교용 노면 꼭짓점 탐색 반경 m (가정값)
const H_TOL = 0.2; // 노면과의 높이 차 허용 m (가정값, monacoVerge 와 같음)
const STEP_TOL = 0.15; // 길이 방향 이웃 꼭짓점 높이 급변 허용 m (가정값)
const GAP_TOL = 0.05; // 방호벽 바깥면과 띠 안쪽 가장자리 사이 수평 틈 허용 m (가정값)
const COPLANAR = 0.02; // 이 거리 안에 다른 면이 평행하게 겹치면 Z 파이팅으로 본다 m (가정값)

const inBox = (v: THREE.Vector3, m = 0) => v.x >= BOX.x0 - m && v.x <= BOX.x1 + m && v.z >= BOX.z0 - m && v.z <= BOX.z1 + m;

function verts(m: THREE.Mesh) {
  m.updateMatrixWorld(true);
  const P = m.geometry.attributes.position;
  const out: THREE.Vector3[] = [];
  for (let k = 0; k < P.count; k++) out.push(new THREE.Vector3().fromBufferAttribute(P, k).applyMatrix4(m.matrixWorld));
  return out;
}
function tris(m: THREE.Mesh) {
  const v = verts(m);
  const I = m.geometry.index;
  const out: [THREE.Vector3, THREE.Vector3, THREE.Vector3][] = [];
  const n = I ? I.count : v.length;
  for (let f = 0; f < n; f += 3) out.push([v[I ? I.getX(f) : f], v[I ? I.getX(f + 1) : f + 1], v[I ? I.getX(f + 2) : f + 2]]);
  return out;
}
const normalOf = (t: THREE.Vector3[]) => new THREE.Vector3().crossVectors(t[1].clone().sub(t[0]), t[2].clone().sub(t[0]));

/**
 * Z 파이팅 후보 찾기: target 의 삼각형 중심마다 위·아래 0.5 m 에서 수직으로 광선을 쏴,
 * 중심 높이 COPLANAR m 안에서 거의 수평(법선 |y| > 0.9)인 다른 메시 면을 맞으면 "메시이름@(x,y,z)" 로 보고한다.
 * 위에서 쏜 광선은 위를 보는 면의 앞면을, 아래에서 쏜 광선은 아래를 보는 면의 앞면을 맞힌다 (단면 재질도 검출).
 */
function findCoplanar(target: THREE.Mesh, others: THREE.Object3D[]) {
  const rc = new THREE.Raycaster();
  const hits: string[] = [];
  for (const tr of tris(target)) {
    const c = tr[0].clone().add(tr[1]).add(tr[2]).divideScalar(3);
    for (const dir of [1, -1]) {
      rc.set(c.clone().add(new THREE.Vector3(0, dir * 0.5, 0)), new THREE.Vector3(0, -dir, 0));
      for (const h of rc.intersectObjects(others, false)) {
        if (Math.abs(h.point.y - c.y) < COPLANAR && h.face && Math.abs(h.face.normal.clone().transformDirection(h.object.matrixWorld).y) > 0.9) {
          hits.push(`${h.object.name}@(${c.x.toFixed(1)},${c.y.toFixed(2)},${c.z.toFixed(1)})`);
        }
      }
    }
  }
  return hits;
}

// 검사 자체의 탐지력 확인 (테스트 전용 임시 메시, GLB 에는 넣지 않음)
describe('Z 파이팅 검사 탐지력', () => {
  const quad = (name: string, y: number, dx = 0, flip = false) => {
    const g = new THREE.PlaneGeometry(4, 4).rotateX(flip ? Math.PI / 2 : -Math.PI / 2); // 위(또는 아래)를 보는 4 m 판 (가정 크기)
    const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial());
    m.name = name;
    m.position.set(dx, y, 0);
    m.updateMatrixWorld(true);
    return m;
  };
  const base = quad('기준면', 1.0);
  it('겹치지 않는 면 (옆으로 10 m 떨어짐): 검출 없음', () => {
    expect(findCoplanar(base, [quad('옆면', 1.0, 10)])).toEqual([]);
  });
  it('같은 위치에 복제한 공면: 검출', () => {
    const hits = findCoplanar(base, [quad('복제면', 1.0)]);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]).toMatch(/^복제면@\(/);
  });
  it('1 cm 위 거의 공면 / 아래를 보는 복제면: 검출', () => {
    expect(findCoplanar(base, [quad('1cm면', 1.01)]).length).toBeGreaterThan(0);
    expect(findCoplanar(base, [quad('뒤집힌면', 1.0, 0, true)]).length).toBeGreaterThan(0);
  });
  it('0.25 m 떨어진 평행 면 (에이프런 아래 지면 최소 간격): 오검출 없음', () => {
    expect(findCoplanar(base, [quad('아래평행면', 0.75), quad('위평행면', 1.25)])).toEqual([]);
  });
});

describe('모나코 수영장 쪽 직선 오른쪽 에이프런', async () => {
  const t = await loadGlb('../public/models/monaco_track.glb');
  t.updateMatrixWorld(true);
  const apron = t.getObjectByName('Track_Apron_R') as THREE.Mesh | undefined;
  const asph = t.getObjectByName('Track_Asphalt') as THREE.Mesh;
  const rays = new THREE.Raycaster();
  const scene: THREE.Mesh[] = [];
  t.traverse((o) => {
    if ((o as THREE.Mesh).isMesh && !/Fence/.test(o.name)) scene.push(o as THREE.Mesh);
  });
  const asphV = verts(asph).filter((v) => inBox(v, NEAR + 5));
  const nearestRoad = (p: THREE.Vector3) => {
    let b = asphV[0], bd = 1e9;
    for (const q of asphV) {
      const d = Math.hypot(q.x - p.x, q.z - p.z);
      if (d < bd) { bd = d; b = q; }
    }
    return { q: b, d: bd };
  };
  // 방호벽 꼭짓점에서 가장 가까운 노면 꼭짓점 반대 방향(바깥)으로 OUT m 떨어진 지점 표본
  const samples = (side: 'L' | 'R') => {
    const bar = verts(t.getObjectByName(`Barrier_${side}`) as THREE.Mesh);
    const out: { p: THREE.Vector3; roadY: number }[] = [];
    for (const b of bar) {
      if (!inBox(b)) continue;
      const r = nearestRoad(b);
      const d = new THREE.Vector3(b.x - r.q.x, 0, b.z - r.q.z);
      if (d.length() < 0.5) continue;
      d.normalize();
      out.push({ p: b.clone().addScaledVector(d, OUT), roadY: r.q.y });
    }
    return out;
  };
  const firstHit = (p: THREE.Vector3, y: number) => {
    rays.set(new THREE.Vector3(p.x, y + 30, p.z), new THREE.Vector3(0, -1, 0));
    return rays.intersectObjects(scene, false)[0];
  };

  it('Track_Apron_R 이 있고 대상 구역 안에만 있다', () => {
    expect(apron, 'Track_Apron_R 없음').toBeTruthy();
    const out = verts(apron!).filter((v) => !inBox(v));
    expect(out.length, `구역 밖 꼭짓점 예: ${out[0]?.toArray().map((n) => n.toFixed(1))}`).toBe(0);
  });

  it('오른쪽 방호벽 바깥 표본이 바다를 맞지 않는다 (빈틈 없이 연속으로 덮음)', () => {
    const ss = samples('R');
    expect(ss.length).toBeGreaterThan(5);
    const sea = ss.filter((s) => firstHit(s.p, s.roadY)?.object.name === 'Sea').map((s) => `(${s.p.x.toFixed(1)},${s.p.z.toFixed(1)})`);
    expect(sea, `바다가 보이는 곳: ${sea.join(' ')}`).toEqual([]);
  });

  it('왼쪽 항구 바다는 그대로다', () => {
    const ss = samples('L');
    const sea = ss.filter((s) => firstHit(s.p, s.roadY)?.object.name === 'Sea');
    expect(sea.length).toBeGreaterThan(5);
  });

  it('삼각형이 위를 보고 넓이가 0 이 아니다', () => {
    const bad = tris(apron!).filter((tr) => {
      const n = normalOf(tr);
      return n.y <= 0 || n.length() / 2 < 0.01;
    });
    expect(bad.length, `불량 삼각형 예: ${bad[0]?.[0].toArray().map((n) => n.toFixed(1))}`).toBe(0);
  });

  it('높이가 노면을 따라 이어지고 급변하지 않는다', () => {
    const v = verts(apron!);
    const off = v.map((p) => ({ p, r: nearestRoad(p) })).filter(({ p, r }) => r.d < NEAR && Math.abs(p.y - r.q.y) > H_TOL);
    expect(off.length, `노면과 높이 차 큰 곳: ${off.slice(0, 3).map(({ p, r }) => `${p.x.toFixed(1)},${p.z.toFixed(1)} Δ${(p.y - r.q.y).toFixed(2)}`)}`).toBe(0);
    const jumps = tris(apron!).filter((tr) => Math.max(...tr.map((a) => a.y)) - Math.min(...tr.map((a) => a.y)) > STEP_TOL);
    expect(jumps.length).toBe(0);
  });

  it('방호벽 바깥면과 틈 없이 맞닿는다', () => {
    const bar = verts(t.getObjectByName('Barrier_R') as THREE.Mesh);
    const outerFace = bar.filter((b) => inBox(b, 5));
    // 띠 안쪽 꼭짓점은 같은 단면의 방호벽 바깥면 꼭짓점과 수평으로 같은 자리여야 한다
    const v = verts(apron!);
    const dist = v.map((p) => Math.min(...outerFace.map((q) => Math.hypot(q.x - p.x, q.z - p.z))));
    const onFace = dist.filter((d) => d <= GAP_TOL).length;
    // 단면마다 안쪽 꼭짓점 1개 → 단면 수 이상
    expect(onFace).toBeGreaterThanOrEqual(Math.floor(v.length / 40));
    const near = dist.filter((d) => d > GAP_TOL && d < 0.3);
    expect(near.length, '방호벽 바깥면에서 살짝 떨어진 꼭짓점(틈)').toBe(0);
  });

  it('다른 메시와 같은 평면으로 겹치지 않는다 (Z 파이팅)', () => {
    const area = new THREE.Box3(new THREE.Vector3(BOX.x0, -50, BOX.z0), new THREE.Vector3(BOX.x1, 200, BOX.z1));
    const others = scene.filter((m) => m !== apron && m.name !== 'Sea' && new THREE.Box3().setFromObject(m).intersectsBox(area));
    const hits = findCoplanar(apron!, others);
    expect(hits.slice(0, 5), `겹침 ${hits.length}곳`).toEqual([]);
  }, 120000);

  it('메모리에서 Track_Apron_R 을 복제해 겹치면 검출한다 (GLB 는 그대로)', () => {
    const dup = apron!.clone();
    dup.name = 'Track_Apron_R_복제';
    dup.updateMatrixWorld(true);
    const hits = findCoplanar(apron!, [dup]);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]).toMatch(/^Track_Apron_R_복제@/);
  }, 60000);

  it('주행 표면·물리 계산 대상 이름이 아니다', () => {
    const src = readFileSync(new URL('../src/ui/circuitScene.ts', import.meta.url), 'utf8');
    const m = src.match(/const DECALS = \/(.+)\/;/);
    expect(m).toBeTruthy();
    expect(new RegExp(m![1]).test('Track_Apron_R')).toBe(false);
    expect(src.includes("'Track_Apron")).toBe(false);
  });
});
