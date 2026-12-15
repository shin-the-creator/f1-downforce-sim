import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { clipCamera } from '../src/race/cameraClip';

// 회귀 테스트: 레이스 화면 자유 시점(마우스 회전·휠)이 건물 안으로 들어가던 문제.
// 자유 시점은 매 프레임 clipCamera 로 건물 면 앞까지 당긴다 (raceViewer.pullInFrontOfBuildings)
describe('자유 시점 카메라를 건물 앞으로 당기기', () => {
  // 한 변 10 m 상자 건물, 중심 (20, 5, 0) → x 15~25
  const box = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  box.position.set(20, 5, 0);
  box.updateMatrixWorld(true);
  const c = new THREE.Vector3(0, 1, 0);
  it('카메라가 건물 안이면 건물 앞면 0.5 m 앞으로', () => {
    const p = clipCamera(c, new THREE.Vector3(20, 1, 0), [box], 0.5);
    expect(p.x).toBeCloseTo(14.5);
    expect(p.y).toBeCloseTo(1);
  });
  it('건물 너머에 있어도 앞면 앞으로', () => {
    expect(clipCamera(c, new THREE.Vector3(40, 1, 0), [box], 0.5).x).toBeCloseTo(14.5);
  });
  it('막는 것이 없으면 그대로', () => {
    const cam = new THREE.Vector3(-10, 3, 4);
    expect(clipCamera(c, cam, [box], 0.5).equals(cam)).toBe(true);
    expect(clipCamera(c, cam, [], 0.5).equals(cam)).toBe(true);
  });
  it('건물이 보는 점 바로 옆이어도 최소 0.5 m', () => {
    const near = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    near.position.set(1.3, 1, 0); // x 0.3~2.3: 보는 점 0.3 m 앞
    near.updateMatrixWorld(true);
    expect(clipCamera(c, new THREE.Vector3(10, 1, 0), [near], 0.5).x).toBeCloseTo(0.5);
  });
});
