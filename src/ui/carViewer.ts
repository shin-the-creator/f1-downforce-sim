/**
 * 셋업 화면의 3D 차 보기 (Three.js)
 *  - public/models/car.glb 를 그대로 불러온다 (고디테일 차의 웹용 경량판: tools/blender/build_car_hq.py EXPORT=web).
 *    이름·계층·colorZone 은 바꾸지 않음. 예전 간단한 모델은 tools/blender/web/car_simple_legacy.glb
 *  - 마우스 드래그 회전, 휠 확대·축소 (OrbitControls)
 *  - 화면이 바뀔 때만 다시 그린다 (항상 돌리는 렌더 루프 없음)
 *  - 서킷 장면: 고른 서킷의 트랙 GLB(노면·지형)와 경기장 GLB(OpenStreetMap 건물 등)를 함께 보여 주고,
 *    차는 레이스 화면과 같은 규칙(src/race/placement.ts)으로 출발점(주행선 0번 점) 도로 위에 놓는다.
 *    서킷마다 한 번만 내려받아 저장한다. 불러오기 전에는 예전처럼 원점의 격자 위에 차를 보여 준다.
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { applySetupPose, findPoseTargets, type PoseTargets } from '../app/carPose';
import { SuspensionRig } from './suspensionRig';
import type { AeroSetup } from '../physics/aero';
import type { CircuitId } from '../physics/circuits';
import type { Track } from '../physics/track';
import { placeCar, type CarPlacement } from '../race/placement';
import { prepareTrack, sceneStats, type TrackSurfaces } from './circuitScene';

/** 셋업 화면 카메라의 차 기준 위치·바라보는 점 (차 로컬 좌표, 기존 값 그대로) */
const CAM_LOCAL = new THREE.Vector3(4.8, 3.2, 2.8);
const TARGET_LOCAL = new THREE.Vector3(0, 0.35, 0);

interface CircuitScene {
  root: THREE.Group;
  surfaces: TrackSurfaces;
  stats: { meshes: number; triangles: number };
}

export class CarViewer {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private targets: PoseTargets = {};
  private pending: AeroSetup | null = null;
  private rig: SuspensionRig | null = null;
  private ro: ResizeObserver;
  private car: THREE.Object3D | null = null;
  private grid: THREE.GridHelper;
  private sun: THREE.DirectionalLight;
  private circuits = new Map<CircuitId, Promise<CircuitScene>>();
  private shown: { id: CircuitId; scene: CircuitScene } | null = null;
  private request = 0;
  private halfWheelbase = 1.7;
  private halfTrack = 0;
  /** 검증용: 지금 차 배치 */
  placement: CarPlacement | null = null;

  constructor(private host: HTMLElement) {
    // 가까운 차와 수 km 떨어진 지형을 함께 그리려고 로그 깊이 버퍼 (레이스 화면과 같음)
    this.renderer = new THREE.WebGLRenderer({ antialias: true, logarithmicDepthBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    host.appendChild(this.renderer.domElement);

    this.scene.background = new THREE.Color(0x14171d);
    this.scene.add(new THREE.HemisphereLight(0xdfe8ff, 0x30333a, 1.6));
    this.sun = new THREE.DirectionalLight(0xffffff, 2.2);
    this.sun.position.set(4, 6, 3);
    this.scene.add(this.sun, this.sun.target);
    this.grid = new THREE.GridHelper(12, 24, 0x3a404c, 0x262a33);
    this.scene.add(this.grid);

    // 앞 3/4 위쪽: 프런트·리어 윙 플랩이 위에서 보여 각도 변화가 잘 드러난다.
    // 옆에 가까운 카메라는 엔드플레이트가 플랩을 가린다. 위치는 화면 비교로 고른 가정값:
    // 윙 0°↔20° 에서 바뀌는 화소가 예전 위치 (4.2, 2.0, 5.6) 보다 프런트 약 2.2배·리어 약 1.7배
    this.camera = new THREE.PerspectiveCamera(35, 1, 0.05, 8000); // 먼 거리 8 km: 서킷 지형까지 (가정값, 레이스 화면과 같음)
    this.camera.position.set(4.8, 3.2, 2.8);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.set(0, 0.35, 0);
    this.controls.minDistance = 1.5;
    this.controls.maxDistance = 16;
    this.controls.maxPolarAngle = Math.PI / 2 - 0.02; // 바닥 아래로 내려가지 않게
    this.controls.addEventListener('change', () => this.render());

    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(host);
    this.resize();
  }

  /** car.glb 불러오기 (배포 경로 base 를 따름) */
  async load(url = `${import.meta.env.BASE_URL}models/car.glb`): Promise<void> {
    const gltf = await new GLTFLoader().loadAsync(url);
    this.car = gltf.scene;
    this.car.rotation.order = 'YZX'; // 레이스 화면과 같음: roll(로컬 x) → pitch(로컬 z) → 방향(y)
    this.scene.add(gltf.scene);
    // 앞·뒤 차축 거리와 좌우 바퀴 간격: 바퀴 노드(role = wheel) 위치에서 읽는다 (레이스 화면과 같은 방법)
    const xs: number[] = [];
    const zs: number[] = [];
    this.car.traverse((o) => {
      if (o.userData?.role === 'wheel') {
        xs.push(o.position.x);
        zs.push(o.position.z);
      }
    });
    if (xs.length) this.halfWheelbase = (Math.max(...xs) - Math.min(...xs)) / 2;
    if (zs.length) this.halfTrack = (Math.max(...zs) - Math.min(...zs)) / 2;
    this.targets = findPoseTargets(gltf.scene);
    this.rig = new SuspensionRig(gltf.scene);
    if (this.pending) applySetupPose(this.targets, this.pending);
    this.rig.apply();
    if (this.shown) this.placeCarOn(this.shown.scene, this.lastTrack!);
    this.render();
  }

  private loader = new GLTFLoader();
  private lastTrack: Track | null = null;

  /** 서킷 트랙·경기장 GLB 를 불러온다 (서킷마다 한 번, 두 파일 동시에) */
  private loadCircuit(id: CircuitId): Promise<CircuitScene> {
    let p = this.circuits.get(id);
    if (!p) {
      const base = import.meta.env.BASE_URL;
      p = Promise.all([this.loader.loadAsync(`${base}models/${id}_track.glb`), this.loader.loadAsync(`${base}models/${id}_venue.glb`)]).then(
        ([t, v]) => {
          const root = new THREE.Group();
          root.name = `Circuit_${id}`;
          root.add(t.scene, v.scene);
          const surfaces = prepareTrack(t.scene);
          return { root, surfaces, stats: sceneStats(root) };
        },
      );
      p.catch(() => this.circuits.delete(id)); // 실패하면 다음에 다시 시도
      this.circuits.set(id, p);
    }
    return p;
  }

  /**
   * 서킷을 바꾼다. track = 물리 계산과 같은 주행선 (출발점 = 0번 점).
   * 다른 서킷을 고르는 사이 먼저 고른 것이 늦게 끝나면 무시한다.
   */
  async setCircuit(id: CircuitId, track: Track): Promise<void> {
    const req = ++this.request;
    const sc = await this.loadCircuit(id);
    if (req !== this.request) return;
    if (this.shown) this.scene.remove(this.shown.scene.root);
    this.scene.add(sc.root);
    this.shown = { id, scene: sc };
    this.lastTrack = track;
    this.grid.visible = false;
    this.scene.background = new THREE.Color(0x9fb8d0); // 하늘색 (레이스 화면과 같음)
    this.placeCarOn(sc, track);
    this.render();
  }

  /** 출발점 도로 위에 차를 놓고, 카메라를 차 기준 같은 자리로 옮긴다 */
  private placeCarOn(sc: CircuitScene, track: Track): void {
    if (!this.car) return;
    const ground = (x: number, z: number) => sc.surfaces.road.heightAt(x, z);
    const p = placeCar(track, 0, this.halfWheelbase, ground, this.halfTrack);
    this.car.position.set(p.position.x, p.position.y, p.position.z);
    this.car.rotation.set(p.roll, p.yaw, p.pitch);
    this.car.updateMatrixWorld(true);
    this.placement = p;
    this.controls.target.copy(this.car.localToWorld(TARGET_LOCAL.clone()));
    this.camera.position.copy(this.car.localToWorld(CAM_LOCAL.clone()));
    this.sun.position.copy(this.car.position).add(new THREE.Vector3(4, 6, 3));
    this.sun.target.position.copy(this.car.position);
    this.controls.update();
  }

  /** 검증용: 지금 서킷과 장면 크기, 타이어·차체 최저점과 도로의 간격 (m) */
  report(): { circuit: CircuitId | null; stats: { meshes: number; triangles: number } | null; tyreMin: number; tyreMax: number; placement: CarPlacement | null } {
    let tyreMin = Infinity;
    let tyreMax = -Infinity;
    if (this.car && this.shown) {
      const road = this.shown.scene.surfaces.road;
      const v = new THREE.Vector3();
      this.car.updateMatrixWorld(true);
      const low = new Map<string, number>();
      this.car.traverse((o) => {
        const m = o as THREE.Mesh;
        const t = /^Tyre_(FL|FR|RL|RR)$/.exec(m.name);
        if (!m.isMesh || !t) return;
        const pos = m.geometry.getAttribute('position');
        for (let k = 0; k < pos.count; k++) {
          v.fromBufferAttribute(pos, k).applyMatrix4(m.matrixWorld);
          const g = road.heightAt(v.x, v.z);
          if (g !== null) low.set(t[1], Math.min(low.get(t[1]) ?? Infinity, v.y - g));
        }
      });
      for (const g of low.values()) {
        tyreMin = Math.min(tyreMin, g);
        tyreMax = Math.max(tyreMax, g);
      }
    }
    return { circuit: this.shown?.id ?? null, stats: this.shown?.scene.stats ?? null, tyreMin, tyreMax, placement: this.placement };
  }

  /** 슬라이더 값 → 윙 플랩·디퓨저 각도, 차체 높이 */
  setSetup(s: AeroSetup): void {
    this.pending = s;
    applySetupPose(this.targets, s);
    this.rig?.apply(); // 차고를 바꿔도 업라이트·브레이크·링크 바깥 끝이 바퀴에 붙어 있게
    this.render();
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
