/**
 * 레이스 3D 화면의 장면 (Three.js) — 첫 단계: 서킷 위 출발점에 정지한 차를 보여 준다 (재생 없음)
 *  - 트랙: public/models/{monza,monaco}_track.glb (경기장 glb 는 아직 안 씀)
 *  - 차: public/models/car.glb (이름·계층·colorZone 은 바꾸지 않고, 셋업 자세만 적용)
 *  - 차 높이: 앞·뒤 차축 아래 도로(Track_Asphalt)에 위에서 광선을 쏴서 맞춘다 (src/race/placement.ts)
 *  - 화면이 바뀔 때만 다시 그린다 (재생 루프는 다음 단계)
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { applySetupPose, findPoseTargets } from '../app/carPose';
import type { AeroSetup } from '../physics/aero';
import type { CircuitId } from '../physics/circuits';
import type { Track } from '../physics/track';
import { placeCar, type CarPlacement } from '../race/placement';

export type CameraView = 'chase' | 'side' | 'top';

/** 도로 위에서 광선을 쏘는 높이 (m). 두 서킷 고도(약 0~210 m)보다 충분히 높은 가정값 */
const RAY_TOP = 2000;

export interface GapReport {
  /** 바퀴 4개: 타이어 최저점 − 그 아래 도로 높이 (m) */
  tyres: Record<string, number>;
  /** 바닥판 최저점 − 그 아래 도로 높이 (m) */
  floor: number;
}

export class RaceViewer {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private loader = new GLTFLoader();
  private tracks = new Map<CircuitId, THREE.Object3D>();
  private road: THREE.Object3D | null = null;
  private car: THREE.Object3D | null = null;
  private halfWheelbase = 1.7;
  private ray = new THREE.Raycaster();
  private ro: ResizeObserver;
  private view: CameraView = 'chase';
  placement: CarPlacement | null = null;

  constructor(private host: HTMLElement) {
    // 서킷이 수 km 라 가까운 차와 먼 풍경을 함께 그리려고 로그 깊이 버퍼를 쓴다
    this.renderer = new THREE.WebGLRenderer({ antialias: true, logarithmicDepthBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    host.appendChild(this.renderer.domElement);

    this.scene.background = new THREE.Color(0x9fb8d0);
    this.scene.add(new THREE.HemisphereLight(0xe8f0ff, 0x4a4f44, 1.8));
    const sun = new THREE.DirectionalLight(0xffffff, 2.0);
    sun.position.set(300, 600, 200);
    this.scene.add(sun);

    this.camera = new THREE.PerspectiveCamera(40, 1, 0.05, 8000);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.minDistance = 2;
    this.controls.maxDistance = 3000;
    this.controls.addEventListener('change', () => this.render());

    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(host);
    this.resize();
  }

  /** 차를 한 번 불러오고 셋업 자세를 적용한다 */
  async loadCar(setup: AeroSetup, url = `${import.meta.env.BASE_URL}models/car.glb`): Promise<void> {
    const gltf = await this.loader.loadAsync(url);
    this.car = gltf.scene;
    applySetupPose(findPoseTargets(this.car), setup);
    // 앞·뒤 차축 거리: 바퀴 노드(role = wheel)의 x 위치에서 읽는다
    const xs: number[] = [];
    this.car.traverse((o) => {
      if (o.userData?.role === 'wheel') xs.push(o.position.x);
    });
    if (xs.length) this.halfWheelbase = (Math.max(...xs) - Math.min(...xs)) / 2;
    this.car.rotation.order = 'YZX'; // 먼저 앞뒤 기울기(로컬 z), 그다음 좌우 방향(y)
    this.scene.add(this.car);
  }

  /** 서킷 트랙 glb 를 불러와 보여 준다 (서킷마다 한 번만 내려받고 저장) */
  async showTrack(id: CircuitId): Promise<void> {
    let t = this.tracks.get(id);
    if (!t) {
      t = (await this.loader.loadAsync(`${import.meta.env.BASE_URL}models/${id}_track.glb`)).scene;
      this.tracks.set(id, t);
    }
    for (const [k, o] of this.tracks) {
      if (k === id) this.scene.add(o);
      else this.scene.remove(o);
    }
    t.updateMatrixWorld(true);
    this.road = t.getObjectByName('Track_Asphalt') ?? null;
  }

  /** 도로 표면 높이 (Three.js 의 x, z 위치). 도로 메시가 없거나 못 찾으면 null */
  groundAt = (x: number, z: number): number | null => {
    if (!this.road) return null;
    this.ray.set(new THREE.Vector3(x, RAY_TOP, z), new THREE.Vector3(0, -1, 0));
    const hit = this.ray.intersectObject(this.road, true)[0];
    return hit ? hit.point.y : null;
  };

  /** 레이싱 라인의 점 i 에 차를 놓는다 (출발점 = 0) */
  placeAt(track: Track, i: number): CarPlacement {
    const p = placeCar(track, i, this.halfWheelbase, this.groundAt);
    if (this.car) {
      this.car.position.set(p.position.x, p.position.y, p.position.z);
      this.car.rotation.set(0, p.yaw, p.pitch);
      this.car.updateMatrixWorld(true);
    }
    this.placement = p;
    this.setView(this.view);
    return p;
  }

  /** 카메라: 차 뒤 위쪽 / 옆 / 위에서 (거리·높이는 보기 좋게 고른 가정값) */
  setView(v: CameraView): void {
    this.view = v;
    const p = this.placement;
    if (!p) return this.render();
    const c = new THREE.Vector3(p.position.x, p.position.y, p.position.z);
    const fwd = new THREE.Vector3(Math.cos(p.yaw), 0, -Math.sin(p.yaw));
    const left = new THREE.Vector3(-fwd.z, 0, fwd.x).multiplyScalar(-1);
    const off =
      v === 'chase'
        ? fwd.clone().multiplyScalar(-9).add(new THREE.Vector3(0, 3.2, 0))
        : v === 'side'
          ? left.clone().multiplyScalar(8).add(new THREE.Vector3(0, 1.2, 0))
          : fwd.clone().multiplyScalar(-0.01).add(new THREE.Vector3(0, 60, 0));
    this.controls.target.copy(c).add(new THREE.Vector3(0, 0.5, 0));
    this.camera.position.copy(c).add(off);
    this.controls.update();
    this.render();
  }

  /** 검증용: 타이어·바닥판 최저점과 그 아래 도로의 높이 차 */
  measureGaps(): GapReport {
    const tyres: Record<string, number> = {};
    let floor = Infinity;
    if (!this.car) return { tyres, floor };
    const v = new THREE.Vector3();
    this.car.updateMatrixWorld(true);
    this.car.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const tyre = /^Tyre_(FL|FR|RL|RR)/.exec(m.name);
      const isFloor = /^Floor/.test(m.name);
      if (!tyre && !isFloor) return;
      const pos = m.geometry.attributes.position;
      let low = new THREE.Vector3(0, Infinity, 0);
      for (let k = 0; k < pos.count; k++) {
        v.fromBufferAttribute(pos, k).applyMatrix4(m.matrixWorld);
        if (v.y < low.y) low = v.clone();
      }
      const g = this.groundAt(low.x, low.z);
      if (g === null) return;
      if (tyre) tyres[tyre[1]] = Math.min(tyres[tyre[1]] ?? Infinity, low.y - g);
      else floor = Math.min(floor, low.y - g);
    });
    return { tyres, floor };
  }

  private resize(): void {
    const w = this.host.clientWidth || 1;
    const h = this.host.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.render();
  }

  private render(): void {
    this.renderer.render(this.scene, this.camera);
  }
}
