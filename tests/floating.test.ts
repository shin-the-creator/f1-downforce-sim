import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { ExtendedTriangle, MeshBVH } from 'three-mesh-bvh';
import { loadGlb } from './glb';

/**
 * 떠 있는 부품 검사: 앱 기본 차 모델(public/models/car.glb)의 모든 부품을 "이어진 덩어리"로 나누고,
 * 덩어리마다 다른 덩어리(다른 부품, 또는 같은 부품의 다른 덩어리)와 닿는지 확인한다.
 * 닿는다 = 삼각형 사이 거리가 TOL 이하 (관통하면 거리 0).
 *
 * 공중에 떠 있는 부품(서스펜션 링크 끝, S-덕트 판, 콕핏 테두리 등)이 다시 생기지 않게 막는다.
 * 떠 있으면 tools/blender/attach_fix.py 나 해당 부품 정의를 고친다.
 */
const APP = '../public/models/car.glb';

// 닿았다고 보는 거리 (가정값: 3 mm. 화면에서 틈으로 보이지 않을 정도)
const TOL = 0.003;
// 의도한 틈: 움직이는 플랩은 엔드플레이트와 부딪히지 않게 여유를 둔다
// (car_web_export.py: EP_MARGIN 5 mm + 끝 다듬기 1 mm → 상한 8 mm, 가정값)
const ALLOWED: Record<string, number> = { FrontWing_Flap1: 0.008, FrontWing_Flap2: 0.008, RearWing_Flap: 0.008 };
// 바퀴는 차체·서스펜션과 따로 굴러가는 부품이 아니라 같은 바퀴 노드 안의 부품끼리 닿으면 된다 → 일반 규칙 그대로 적용

interface Comp {
  name: string;
  tris: number[]; // 전체 삼각형 번호
  box: THREE.Box3;
}

/** 모든 메시를 월드 좌표의 삼각형 하나로 합치고, 삼각형마다 덩어리 번호를 붙인다 */
function build(root: THREE.Object3D) {
  root.updateMatrixWorld(true);
  const pos: number[] = [];
  const compOf: number[] = [];
  const comps: Comp[] = [];
  const v = new THREE.Vector3();
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const g = m.geometry;
    const p = g.attributes.position;
    const idx = g.index ? Array.from(g.index.array) : [...Array(p.count).keys()];
    // 같은 위치 정점은 하나로 (glTF 는 UV·법선 경계에서 정점을 나눈다)
    const key = (i: number) => `${Math.round(p.getX(i) * 1e4)},${Math.round(p.getY(i) * 1e4)},${Math.round(p.getZ(i) * 1e4)}`;
    const id = new Map<string, number>();
    const weld = idx.map((i) => {
      const k = key(i);
      if (!id.has(k)) id.set(k, id.size);
      return id.get(k)!;
    });
    const par = [...Array(id.size).keys()];
    const find = (a: number): number => (par[a] === a ? a : (par[a] = find(par[a])));
    for (let t = 0; t < weld.length; t += 3) {
      par[find(weld[t + 1])] = find(weld[t]);
      par[find(weld[t + 2])] = find(weld[t]);
    }
    const local = new Map<number, number>();
    for (let t = 0; t < idx.length; t += 3) {
      const r = find(weld[t]);
      if (!local.has(r)) {
        local.set(r, comps.length);
        comps.push({ name: m.name, tris: [], box: new THREE.Box3() });
      }
      const c = comps[local.get(r)!];
      c.tris.push(compOf.length);
      compOf.push(local.get(r)!);
      for (let k = 0; k < 3; k++) {
        v.fromBufferAttribute(p, idx[t + k]).applyMatrix4(m.matrixWorld);
        pos.push(v.x, v.y, v.z);
        c.box.expandByPoint(v);
      }
    }
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex([...Array(pos.length / 3).keys()]);
  return { geo, bvh: new MeshBVH(geo), compOf, comps };
}

function triangle(geo: THREE.BufferGeometry, t: number, out: ExtendedTriangle) {
  const p = geo.attributes.position;
  out.a.fromBufferAttribute(p, 3 * t);
  out.b.fromBufferAttribute(p, 3 * t + 1);
  out.c.fromBufferAttribute(p, 3 * t + 2);
  out.needsUpdate = true;
  return out;
}

/** 덩어리 c 가 다른 덩어리와 tol 이하로 가까운가 */
function touches(s: ReturnType<typeof build>, ci: number, tol: number) {
  const c = s.comps[ci];
  const box = c.box.clone().expandByScalar(tol);
  const own = c.tris.map((t) => triangle(s.geo, t, new ExtendedTriangle()));
  const ownBox = own.map((t) => new THREE.Box3().setFromPoints([t.a, t.b, t.c]).expandByScalar(tol));
  const tb = new THREE.Box3();
  return s.bvh.shapecast({
    intersectsBounds: (b) => b.intersectsBox(box),
    intersectsTriangle: (tri, t) => {
      // MeshBVH 는 index 버퍼를 다시 정렬한다. 위치 버퍼는 그대로라 정점 번호 / 3 = 원래 삼각형 번호
      if (s.compOf[Math.floor(s.geo.index!.getX(3 * t) / 3)] === ci) return false;
      tb.setFromPoints([tri.a, tri.b, tri.c]);
      if (!tb.intersectsBox(box)) return false;
      return own.some((o, k) => ownBox[k].intersectsBox(tb) && o.distanceToTriangle(tri) <= tol);
    },
  });
}

describe('떠 있는 부품 검사 (앱 기본 모델)', () => {
  it(`모든 부품 덩어리가 다른 부품에 닿아 있다 (틈 ${TOL * 1000} mm 이하, 의도한 플랩 틈 제외)`, async () => {
    const s = build(await loadGlb(APP));
    const floating = s.comps
      .map((c, i) => ({ c, i }))
      .filter(({ c, i }) => !touches(s, i, ALLOWED[c.name] ?? TOL))
      .map(({ c }) => `${c.name} (삼각형 ${c.tris.length}개, 중심 ${c.box.getCenter(new THREE.Vector3()).toArray().map((x) => x.toFixed(2))})`);
    expect(floating).toEqual([]);
  }, 120_000);

  it('검사가 실제로 떠 있는 부품을 잡아낸다 (스티어링 휠을 1 m 띄우면 실패)', async () => {
    const car = await loadGlb(APP);
    const sw = car.getObjectByName('Steering_Wheel');
    expect(sw).toBeTruthy();
    sw!.position.y += 1; // 위로 1 m (헬멧·헤일로까지 확실히 벗어나게)
    const s = build(car);
    const bad = s.comps.map((c, i) => ({ c, i })).filter(({ c, i }) => c.name === 'Steering_Wheel' && !touches(s, i, TOL));
    expect(bad.length).toBeGreaterThan(0);
  }, 120_000);
});
