/**
 * 레이스 3D 화면의 장면 (Three.js) — 첫 단계: 서킷 위 출발점에 정지한 차를 보여 준다 (재생 없음)
 *  - 트랙: public/models/{monza,monaco}_track.glb (경기장 glb 는 아직 안 씀)
 *  - 차: public/models/car.glb (이름·계층·colorZone 은 바꾸지 않고, 셋업 자세만 적용)
 *  - 차 높이: 앞·뒤 차축 아래 도로(Track_Asphalt)에 위에서 광선을 쏴서 맞춘다 (src/race/placement.ts)
 *  - 재생: raceView.ts 가 랩 결과를 시간으로 찾아(src/race/playback.ts) showSample 로 차를 옮긴다.
 *    재생 중이 아닐 때는 화면이 바뀔 때만 다시 그린다.
 *  - 추적 카메라: 차와 카메라 사이를 트랙 모델(방호벽·펜스 등)이 막으면 더 가깝고 높은 후보 위치로 옮긴다
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { applySetupPose, findPoseTargets, type PoseTargets } from '../app/carPose';
import type { AeroSetup } from '../physics/aero';
import type { CircuitId } from '../physics/circuits';
import type { Track } from '../physics/track';
import { placeCar, placeCarAt, type CarPlacement } from '../race/placement';
import { lerpAngle, wheelAngle, type LapSample } from '../race/playback';
import { followAlpha } from '../race/timing';

export type CameraView = 'chase' | 'side' | 'top';

/** 도로 위에서 광선을 쏘는 높이 (m). 두 서킷 고도(약 0~210 m)보다 충분히 높은 가정값 */
const RAY_TOP = 2000;

/**
 * 카메라 후보 위치 (차 기준: 앞(+)/뒤(−) m, 옆(왼쪽 +) m, 위 m). 앞 것부터 시험해 처음으로 안 가려진 것을 쓴다.
 * 첫 후보는 1차 슬라이스의 위치 그대로, 뒤로 갈수록 가깝고 높아진다. 모두 보기 좋게 고른 가정값
 * (모나코 방호벽+펜스 높이를 넘겨 내려다보도록 위로 올림).
 */
const CAMERA_CANDIDATES: Record<Exclude<CameraView, 'top'>, [number, number, number][]> = {
  chase: [
    [-9, 0, 3.2],
    [-8, 0, 4.5],
    [-6.5, 0, 6],
    [-4.5, 0, 8],
    [-2.5, 0, 11],
  ],
  side: [
    [0, 8, 1.2],
    [0, 7, 3.5],
    [0, 5.5, 5.5],
    [0, 4, 7.5],
    [0, 2.5, 10],
  ],
};
/** 위에서 보기 높이 (m, 가정값) */
const TOP_HEIGHT = 60;
/** 카메라가 보는 점: 차 원점 위 0.5 m (가정값, 차체 가운데 높이쯤) */
const LOOK_UP = 0.5;
/**
 * 재생 중 카메라 따라가기 시간 상수 (s, 실제 시간 기준, 가정값).
 *  - 방향(yaw): 짧게 → 코너에서 차 뒤에 붙어 있도록. 0.12 s 면 0.3 s 뒤 약 92 % 따라감
 *  - 후보 위치(높이·거리) 바뀜: 길게 → 가림을 피해 올라갈 때 툭 튀지 않게
 */
const YAW_TAU = 0.12;
const OFFSET_TAU = 0.4;
/** 재생 중 가림 검사를 몇 프레임마다 할지 (가정값: 광선 검사가 프레임당 수 ms 라 줄임. 그 사이엔 앞서 고른 후보를 씀) */
const OCCLUSION_EVERY = 8;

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
  private wheels: { o: THREE.Object3D; r: number }[] = [];
  private trackObj: THREE.Object3D | null = null;
  /** 카메라의 차 기준 상대 위치 (앞 +, 왼쪽 +, 위 +) 와 그 기준 방향. 따로 부드럽게 한다 */
  private camLocal = new THREE.Vector3();
  private camYaw = 0;
  private poseTargets: PoseTargets | null = null;
  private followCount = 0;
  private lastCheckedView: CameraView | null = null;
  placement: CarPlacement | null = null;
  /** 마지막으로 고른 카메라 후보 번호 (검증용) */
  cameraCandidate = 0;
  /** 그린 횟수 (검증용: 탭을 숨기면 늘지 않아야 한다) */
  frames = 0;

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
    this.poseTargets = findPoseTargets(this.car);
    applySetupPose(this.poseTargets, setup);
    // 앞·뒤 차축 거리: 바퀴 노드(role = wheel)의 x 위치에서 읽는다
    const xs: number[] = [];
    this.car.traverse((o) => {
      if (o.userData?.role === 'wheel') xs.push(o.position.x);
    });
    this.car.traverse((o) => {
      const r = Number(o.userData?.radius_m);
      if (o.userData?.role === 'wheel' && o.userData?.axis === 'z' && r > 0) this.wheels.push({ o, r });
    });
    if (xs.length) this.halfWheelbase = (Math.max(...xs) - Math.min(...xs)) / 2;
    this.car.rotation.order = 'YZX'; // 먼저 앞뒤 기울기(로컬 z), 그다음 좌우 방향(y)
    this.scene.add(this.car);
  }

  /** 셋업 자세(윙·디퓨저·차고)를 바꾼다 (셋업 화면과 같은 applySetupPose) */
  setSetup(setup: AeroSetup): void {
    if (!this.poseTargets || !this.car) return;
    applySetupPose(this.poseTargets, setup);
    this.car.updateMatrixWorld(true);
    this.render();
  }

  /** 검증용: 지금 차 자세 (윙·디퓨저 회전 rad, 차체 높이 m) */
  poseReport(): Record<string, number> {
    const t = this.poseTargets;
    const rot = (o: THREE.Object3D | undefined | null): number => (o ? o.rotation[(o.userData.axis ?? 'z') as 'x' | 'y' | 'z'] : NaN);
    return { frontWing: rot(t?.frontWing), rearWing: rot(t?.rearWing), diffuser: rot(t?.diffuser), chassisY: t?.chassis?.position.y ?? NaN };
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
    this.trackObj = t;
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

  /** 재생: 보간된 한 순간에 차를 놓고 바퀴를 돌린다. followDt = 지난 프레임 뒤 실제 시간 (s). 없으면 카메라를 바로 옮긴다 */
  showSample(sm: LapSample, followDt?: number): CarPlacement {
    const p = placeCarAt(sm.x, sm.y, sm.z, sm.heading, this.halfWheelbase, this.groundAt);
    if (this.car) {
      this.car.position.set(p.position.x, p.position.y, p.position.z);
      this.car.rotation.set(0, p.yaw, p.pitch);
      for (const w of this.wheels) w.o.rotation.z = wheelAngle(sm.distance, w.r);
      this.car.updateMatrixWorld(true);
    }
    this.placement = p;
    this.setView(this.view, followDt);
    return p;
  }

  /** 바퀴 회전에 쓰는 바퀴 수 (role=wheel, axis=z, radius_m 있는 것) */
  get wheelCount(): number {
    return this.wheels.length;
  }

  /** 점 c(보는 점) → 카메라 위치 사이를 트랙 모델이 막는지 */
  private blocked(c: THREE.Vector3, cam: THREE.Vector3): boolean {
    if (!this.trackObj) return false;
    const d = cam.clone().sub(c);
    const len = d.length();
    this.ray.set(c, d.divideScalar(len));
    this.ray.far = len;
    const hit = this.ray.intersectObject(this.trackObj, true).length > 0;
    this.ray.far = Infinity;
    return hit;
  }

  /**
   * 카메라: 차 뒤 위쪽 / 옆 / 위에서. 뒤·옆은 CAMERA_CANDIDATES 를 차례로 시험해 가려지지 않은 첫 위치를 쓴다
   * (모두 가려지면 마지막 = 가장 높은 후보). followDt = 재생 중 부드럽게 따라가기 (지난 프레임 뒤 실제 시간 s)
   */
  setView(v: CameraView, followDt?: number): void {
    const follow = followDt !== undefined;
    this.view = v;
    const p = this.placement;
    if (!p) return this.render();
    const c = new THREE.Vector3(p.position.x, p.position.y + LOOK_UP, p.position.z);
    // 가림 검사는 목표 방향(차 방향) 기준 후보 위치로 한다
    const worldOf = (local: THREE.Vector3, yaw: number): THREE.Vector3 => {
      const f = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
      const l = new THREE.Vector3(f.z, 0, -f.x); // 진행 방향 기준 왼쪽 (위에서 볼 때 반시계 90°)
      return c.clone().add(f.multiplyScalar(local.x)).add(l.multiplyScalar(local.z)).add(new THREE.Vector3(0, local.y - LOOK_UP, 0));
    };
    let goalLocal: THREE.Vector3;
    if (v === 'top') {
      goalLocal = new THREE.Vector3(-0.01, TOP_HEIGHT + LOOK_UP, 0);
      this.cameraCandidate = 0;
    } else {
      const list = CAMERA_CANDIDATES[v];
      const at = (k: number): THREE.Vector3 => new THREE.Vector3(list[k][0], list[k][2], list[k][1]);
      const check = !follow || v !== this.lastCheckedView || this.followCount++ % OCCLUSION_EVERY === 0;
      if (check) {
        let k = 0;
        while (k < list.length - 1 && this.blocked(c, worldOf(at(k), p.yaw))) k++;
        this.cameraCandidate = k;
        this.lastCheckedView = v;
      }
      goalLocal = at(Math.min(this.cameraCandidate, list.length - 1));
    }
    if (follow) {
      this.camYaw = lerpAngle(this.camYaw, p.yaw, followAlpha(followDt, YAW_TAU));
      this.camLocal.lerp(goalLocal, followAlpha(followDt, OFFSET_TAU));
    } else {
      this.camYaw = p.yaw;
      this.camLocal.copy(goalLocal);
    }
    this.controls.target.copy(c);
    this.camera.position.copy(worldOf(this.camLocal, this.camYaw));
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

  render(): void {
    this.frames++;
    this.renderer.render(this.scene, this.camera);
  }
}
