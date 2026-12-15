/**
 * 서킷 3D 장면 준비 (레이스 화면·셋업 화면 공통)
 *  - 트랙 GLB: public/models/{id}_track.glb — 노면·연석·방호벽·지형(EU-DEM 고도 격자)·바다
 *  - 경기장 GLB: public/models/{id}_venue.glb — OpenStreetMap 건물·관중석·도로·나무·물 (ODbL)
 *  두 GLB 모두 루트 extras "coords" = "data (x,y) m = Blender (X,Y) = Three.js (x, 0, -y)" 로 같은 좌표라 그대로 겹쳐 놓는다.
 *  - 도로 위 표시(흰 선·연석·출발선)는 불러온 뒤 도로에 맞춘다 (GLB 파일은 그대로).
 *  - 고무 자국(Track_Rubber, 고정 근사 라인을 따라 그린 어두운 띠)은 화면이 지저분해 숨긴다 (사용자 요청). 파일에는 남아 있다.
 */
import * as THREE from 'three';
import { decalDepthBias, HeightField, liftAboveRoad } from '../race/heightField';

/**
 * 도로 위 표시가 도로에서 떨어져 있어야 할 높이 범위 (m, 가정값).
 * 아래 한도 4 mm: 깊이 버퍼에서 도로와 확실히 갈리도록 (로그 깊이 24비트면 500 m 거리에서도 mm 단위로 구분됨).
 * 위 한도 3 cm: build_track.py 의 원래 높이(흰 선 6 mm, 고무 자국·연석 2 cm) + 1 cm.
 */
const DECAL_MIN = 0.004;
const DECAL_MAX = 0.03;
/**
 * 도로 위 표시의 깊이 비교 bias (m, 가정값). 꼭짓점을 맞춘 뒤에도 남는 최대 파묻힘(지금 모나코 11.3 mm,
 * tests/raceSurface.test.ts 측정)보다 크고, 차 바닥 높이(refRideHeight 30 mm)의 절반이라 표시가 차 바닥 위로 그려지지 않게.
 * (예전 80 mm 는 차 바닥보다 커서 출발선 흰 띠가 차 바닥을 덮어 보였다.) 표시에만 쓰고 차체에는 쓰지 않는다.
 */
export const DECAL_BIAS = 0.015;
/** 고쳐 맞출 도로 위 표시 (트랙 GLB 노드 이름) */
const DECALS = /^(Track_Line_[LR]|Track_Kerbs_[LR]|StartLine|Start_Grid)$/;
/** 화면에서 숨기는 노드 */
export const HIDDEN = /^Track_Rubber$/;

export interface TrackSurfaces {
  /** 도로(Track_Asphalt) 높이 */
  road: HeightField;
  /** 달릴 수 있는 표면 맨 위 (도로 + 보이는 도로 위 표시) */
  surface: HeightField;
  /** 도로에 맞춘 꼭짓점 수 */
  lifted: number;
}

/** 불러온 트랙 장면을 준비한다 (한 장면에 한 번만 부른다) */
export function prepareTrack(t: THREE.Object3D): TrackSurfaces {
  t.updateMatrixWorld(true);
  t.traverse((o) => {
    if (HIDDEN.test(o.name)) o.visible = false;
  });
  const roadObj = t.getObjectByName('Track_Asphalt');
  const road = new HeightField(roadObj ? [roadObj] : []);
  const decals: THREE.Object3D[] = [];
  t.traverse((o) => {
    if (DECALS.test(o.name)) decals.push(o);
  });
  let lifted = 0;
  for (const d of decals)
    d.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      lifted += liftAboveRoad(m, road, DECAL_MIN, DECAL_MAX);
      // 재질은 다른 물체와 나눠 쓸 수 있으므로 복사해서 표시에만 적용
      m.material = (Array.isArray(m.material) ? m.material : [m.material]).map((mt) => {
        const c = mt.clone();
        decalDepthBias(c, DECAL_BIAS);
        return c;
      });
      if ((m.material as THREE.Material[]).length === 1) m.material = (m.material as THREE.Material[])[0];
      m.renderOrder = 1;
    });
  return { road, surface: new HeightField([...(roadObj ? [roadObj] : []), ...decals]), lifted };
}

/** 장면 크기 (검증·보고용): 메시 수, 삼각형 수 */
export function sceneStats(o: THREE.Object3D): { meshes: number; triangles: number } {
  let meshes = 0;
  let triangles = 0;
  o.traverse((x) => {
    const m = x as THREE.Mesh;
    if (!m.isMesh) return;
    meshes++;
    const g = m.geometry;
    triangles += (g.index ? g.index.count : g.getAttribute('position').count) / 3;
  });
  return { meshes, triangles };
}
