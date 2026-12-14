/**
 * 표면 높이 찾기: 메시의 삼각형을 위에서 본 (x, z) 격자에 나눠 담아, 한 점 아래 표면의 높이를 빨리 구한다.
 *
 * 위에서 아래로 쏜 광선이 처음 만나는 면 = 그 점을 덮는 삼각형 중 가장 높은 것 이므로,
 * 결과는 Raycaster 로 위에서 아래로 쏜 것과 같다 (tests/raceSurface.test.ts 에서 비교).
 * 광선 검사는 매번 모든 삼각형을 훑어 도로 메시 하나에 수 ms 걸렸다. 이건 격자 칸 안 삼각형만 본다.
 */
import * as THREE from 'three';

/** 격자 한 칸 크기 (m). 가정값: 도로 삼각형 크기(수 m)와 비슷하게 */
const CELL = 4;

export class HeightField {
  /** 삼각형 꼭짓점 (월드 좌표) x0 y0 z0 x1 y1 z1 x2 y2 z2 를 이어 붙인 배열 */
  private tri: Float64Array;
  private cells = new Map<string, number[]>();
  readonly count: number;

  constructor(objects: THREE.Object3D[]) {
    const pts: number[] = [];
    const v = new THREE.Vector3();
    for (const root of objects) {
      root.updateMatrixWorld(true);
      root.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        const pos = m.geometry.attributes.position;
        const idx = m.geometry.index;
        const n = idx ? idx.count : pos.count;
        for (let k = 0; k < n; k++) {
          v.fromBufferAttribute(pos, idx ? idx.getX(k) : k).applyMatrix4(m.matrixWorld);
          pts.push(v.x, v.y, v.z);
        }
      });
    }
    this.tri = Float64Array.from(pts);
    this.count = pts.length / 9;
    for (let t = 0; t < this.count; t++) {
      const b = t * 9;
      const xs = [this.tri[b], this.tri[b + 3], this.tri[b + 6]];
      const zs = [this.tri[b + 2], this.tri[b + 5], this.tri[b + 8]];
      const i0 = Math.floor(Math.min(...xs) / CELL);
      const i1 = Math.floor(Math.max(...xs) / CELL);
      const j0 = Math.floor(Math.min(...zs) / CELL);
      const j1 = Math.floor(Math.max(...zs) / CELL);
      for (let i = i0; i <= i1; i++)
        for (let j = j0; j <= j1; j++) {
          const key = `${i},${j}`;
          let c = this.cells.get(key);
          if (!c) this.cells.set(key, (c = []));
          c.push(t);
        }
    }
  }

  /** (x, z) 를 덮는 면 중 가장 높은 곳의 y. 없으면 null */
  heightAt(x: number, z: number): number | null {
    const c = this.cells.get(`${Math.floor(x / CELL)},${Math.floor(z / CELL)}`);
    if (!c) return null;
    let best: number | null = null;
    const T = this.tri;
    for (const t of c) {
      const b = t * 9;
      const ax = T[b], ay = T[b + 1], az = T[b + 2];
      const bx = T[b + 3], by = T[b + 4], bz = T[b + 5];
      const cx = T[b + 6], cy = T[b + 7], cz = T[b + 8];
      // 위에서 본 (x, z) 평면의 무게중심 좌표
      const d = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
      if (Math.abs(d) < 1e-12) continue; // 세워진 면 (위에서 보면 선)
      const l1 = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / d;
      const l2 = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / d;
      const l3 = 1 - l1 - l2;
      const e = -1e-9;
      if (l1 < e || l2 < e || l3 < e) continue;
      const y = l1 * ay + l2 * by + l3 * cy;
      if (best === null || y > best) best = y;
    }
    return best;
  }
}

/**
 * 도로 위 표시(고무 자국·흰 선·연석·출발선)의 꼭짓점을 도로 + [minClear, maxClear] 높이 안으로 맞춘다.
 * 도로 아래로 들어간 곳(깜빡임·파묻힘)은 올리고, 너무 뜬 곳은 내린다. 그 사이는 그대로 둔다.
 * 아래에 도로가 없는 꼭짓점(도로 밖 연석 등)은 건드리지 않는다.
 * 트랙 GLB 파일은 그대로 두고, 불러온 뒤 메모리의 정점만 고친다. 바꾼 꼭짓점 수를 돌려준다.
 * 원인: build_track.py 가 표시 띠의 높이를 중심선 높이 보간으로 정해, 경사·곡선에서 도로 면과 어긋난다.
 * 한계: 꼭짓점만 맞추므로, 긴 표시 삼각형이 도로의 꺾인 곳을 건너는 곳은 삼각형 가운데가 여전히 도로 아래일 수 있다
 * (모나코 측정: 맞추기 전 −110 mm → 후 −66 mm). 그 부분은 화면에서 decalDepthBias 로 가린다. 근본 해결은 맵 재생성.
 */
export function liftAboveRoad(decal: THREE.Mesh, road: HeightField, minClear: number, maxClear: number): number {
  decal.updateMatrixWorld(true);
  const pos = decal.geometry.attributes.position as THREE.BufferAttribute;
  const inv = decal.matrixWorld.clone().invert();
  const v = new THREE.Vector3();
  let moved = 0;
  for (let k = 0; k < pos.count; k++) {
    v.fromBufferAttribute(pos, k).applyMatrix4(decal.matrixWorld);
    const g = road.heightAt(v.x, v.z);
    if (g === null) continue;
    const y = Math.min(g + maxClear, Math.max(g + minClear, v.y));
    if (y === v.y) continue;
    v.y = y;
    v.applyMatrix4(inv);
    pos.setXYZ(k, v.x, v.y, v.z);
    moved++;
  }
  if (moved) {
    pos.needsUpdate = true;
    decal.geometry.computeBoundingBox();
    decal.geometry.computeBoundingSphere();
  }
  return moved;
}


/**
 * 도로 위 표시 재질: 깊이 비교 때만 카메라 쪽으로 bias (m) 당겨서 도로와 겹쳐 깜빡이지 않게 한다.
 * three.js 의 로그 깊이 버퍼(logarithmicDepthBuffer)는 셰이더에서 gl_FragDepth 를 쓰므로 polygonOffset 이 듣지 않는다.
 * 그래서 로그 깊이 계산에 쓰는 시선 거리(vFragDepth = 1 + 거리)에서 bias 를 뺀다.
 * 깊이를 쓰지 않게(depthWrite false) 하고 차보다 나중에 그려(renderOrder 1), 표시가 차를 가리지 않게 한다
 * (예외: 차와 표시 사이가 bias 보다 가까운 타이어 접지부 아래쪽은 표시가 위에 보일 수 있다).
 * 이 처리는 도로 위 표시에만 쓴다. 차체가 도로를 뚫는 문제를 가리는 데 쓰지 않는다.
 */
export function decalDepthBias(mat: THREE.Material, bias: number): void {
  mat.depthWrite = false;
  mat.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader.replace(
      '#include <logdepthbuf_fragment>',
      `#if defined( USE_LOGDEPTHBUF )
        gl_FragDepth = vIsPerspective == 0.0 ? gl_FragCoord.z : log2( max( vFragDepth - ${bias.toFixed(4)}, 1.0 ) ) * logDepthBufFC * 0.5;
      #endif`,
    );
  };
  mat.customProgramCacheKey = () => `decalBias${bias}`;
  mat.needsUpdate = true;
}
