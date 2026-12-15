/**
 * 레이스 3D 화면의 장면 (Three.js) — 첫 단계: 서킷 위 출발점에 정지한 차를 보여 준다 (재생 없음)
 *  - 트랙: public/models/{monza,monaco}_track.glb + 경기장(나무·건물·조형물) {id}_venue.glb — 경기장은 높이 계산에는 안 쓰고, 건물·관중석만 카메라 가림 검사(자동 시점 후보 고르기·자유 시점 당기기)에 씀
 *  - 차: public/models/car.glb (이름·계층·colorZone 은 바꾸지 않고, 셋업 자세만 적용)
 *  - 차 높이: 앞·뒤 차축 아래 도로(Track_Asphalt)에 위에서 광선을 쏴서 맞춘다 (src/race/placement.ts)
 *  - 재생: raceView.ts 가 랩 결과를 시간으로 찾아(src/race/playback.ts) showSample 로 차를 옮긴다.
 *    재생 중이 아닐 때는 화면이 바뀔 때만 다시 그린다.
 *  - 추적 카메라: 차와 카메라 사이를 트랙 모델(방호벽·펜스 등)이 막으면 더 가깝고 높은 후보 위치로 옮긴다
 *  - 마우스: 오른쪽 버튼 끌기 = 차 둘레 360° 회전, 휠 = 부드러운 확대·축소, 왼쪽 버튼은 쓰지 않음.
 *    직접 돌리거나 확대하면 "자유 시점"이 되어 차를 따라가며 그 각도를 유지하고, 시점 버튼을 누르면 자동 카메라로 돌아간다.
 *    터치: 한 손가락 회전, 두 손가락 확대·축소.
 *  - 도로 높이: 도로 삼각형을 격자에 담아 찾는다 (src/race/heightField.ts, 위에서 쏜 광선과 같은 결과).
 *  - 도로 위 표시(흰 선·연석)가 도로 아래로 파묻히거나 높이 뜬 곳은 불러온 뒤 도로에 맞춘다 (GLB 파일은 그대로, src/ui/circuitScene.ts).
 *    고무 자국(고정 근사 라인의 어두운 띠)은 숨긴다.
 *  - 주행 가이드: 차 앞 도로에 짧은 띠 조각을 놓는다 (src/race/guide.ts)
 */
import { modelUrl } from './modelUrl';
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
import type { HeightField } from '../race/heightField';
import { prepareTrack } from './circuitScene';
import { clipCamera } from '../race/cameraClip';
import { guideDashes, guideNudge, type GuideKind } from '../race/guide';
import { CORNERS, wheelTravel, type Corner } from '../race/suspension';
import { SuspensionRig } from './suspensionRig';
import { MorningLight } from './morningLight';
import type { LapResult } from '../physics/lapsim';

export type CameraView = 'chase' | 'side' | 'top';

export { DECAL_BIAS } from './circuitScene';
/** 주행 가이드를 표면보다 얼마나 띄울지 (m, 가정값: 고무 자국 위한도 3 cm 와 겹치지 않게 그 위 1 cm) */
const GUIDE_LIFT = 0.01;
/** 주행 가이드 폭 (m, 가정값: 차 폭 약 2 m 의 절반. 세웠을 때 도미노 판처럼 보이도록 길이보다 조금 좁게) */
const GUIDE_WIDTH = 1.0;
/** 주행 가이드 색 (가정값): 제동 빨강, 코너 노랑, 가속 초록 */
export const GUIDE_COLORS: Record<GuideKind, number> = { brake: 0xe5484d, corner: 0xf5b524, accel: 0x34d17a };
/** 자유 시점 카메라 거리 범위 (m, 가정값): 차 길이 약 5.6 m 의 절반 + 여유 ~ 서킷 일부가 보이는 높이 */
const CAM_MIN = 3.5;
/** 자유 시점 카메라를 건물 면에서 띄우는 거리 m (가정값) */
const CAM_BUILDING_GAP = 0.5;
const CAM_MAX = 400;
/** 카메라가 도로보다 최소 이만큼 위 (m, 가정값) */
const CAM_ABOVE_ROAD = 0.3;
/** 휠 한 칸(deltaY 100) 에 거리 약 ×1.15 (가정값), 확대·축소를 따라가는 시간 상수 (s, 가정값) */
const ZOOM_RATE = 0.0014;
const ZOOM_TAU = 0.12;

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
  private venues = new Map<CircuitId, THREE.Object3D>();
  private venueBlockers: THREE.Object3D[] = [];
  private car: THREE.Object3D | null = null;
  private halfWheelbase = 1.7;
  /** 왼쪽·오른쪽 바퀴 사이 거리의 절반 (m): 바퀴 노드 z 위치에서 읽는다 */
  private halfTrack = 0;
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
  /** 도로(Track_Asphalt)와 달릴 수 있는 표면 전체(도로 + 도로 위 표시) 높이 */
  private roadField: HeightField | null = null;
  private surfaceField: HeightField | null = null;
  private fields = new Map<CircuitId, { road: HeightField; surface: HeightField; lifted: number }>();
  private guide: THREE.Mesh;
  private rig: SuspensionRig | null = null;
  private guideOn = true;
  /** 자유 시점 (사용자가 돌리거나 확대함) */
  private userOrbit = false;
  private interacting = false;
  private zoomGoal: number | null = null;
  private loopId = 0;
  private loopLast = 0;
  private lastExternal = 0;
  private moved = false;
  /** 도로에 맞춘 도로 위 표시 꼭짓점 수 (검증용) */
  liftedDecals = 0;
  placement: CarPlacement | null = null;
  /** 마지막으로 고른 카메라 후보 번호 (검증용) */
  cameraCandidate = 0;
  /** 그린 횟수 (검증용: 탭을 숨기면 늘지 않아야 한다) */
  frames = 0;
  /** 한낮 조명·하늘·그림자 */
  readonly light: MorningLight;

  constructor(private host: HTMLElement) {
    // 서킷이 수 km 라 가까운 차와 먼 풍경을 함께 그리려고 로그 깊이 버퍼를 쓴다
    this.renderer = new THREE.WebGLRenderer({ antialias: true, logarithmicDepthBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    host.appendChild(this.renderer.domElement);

    // 맑은 한낮 하늘·환경광·해 그림자 (톤 매핑·노출·그림자 설정 포함, src/ui/morningLight.ts)
    this.light = new MorningLight(this.renderer, this.scene);

    this.camera = new THREE.PerspectiveCamera(40, 1, 0.05, 8000);
    const dom = this.renderer.domElement;
    this.controls = new OrbitControls(this.camera, dom);
    this.controls.minDistance = CAM_MIN;
    this.controls.maxDistance = CAM_MAX;
    this.controls.enablePan = false;
    this.controls.enableZoom = false; // 휠은 아래에서 직접 부드럽게 처리
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.15; // 가정값
    this.controls.maxPolarAngle = (88 * Math.PI) / 180; // 수평보다 조금 위까지만 (가정값, 도로 아래로 못 들어가게)
    // 오른쪽 끌기 = 회전, 왼쪽 버튼은 아무 것도 안 함 (-1 = OrbitControls 의 "동작 없음")
    this.controls.mouseButtons = { LEFT: -1 as unknown as THREE.MOUSE, MIDDLE: -1 as unknown as THREE.MOUSE, RIGHT: THREE.MOUSE.ROTATE };
    this.controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_ROTATE };
    this.controls.addEventListener('start', () => {
      this.startUserOrbit();
      this.interacting = true;
      this.kick();
    });
    this.controls.addEventListener('end', () => {
      this.interacting = false;
      this.kick();
    });
    this.controls.addEventListener('change', () => {
      this.moved = true;
    });
    // 두 손가락 확대는 OrbitControls 의 확대를 쓰려면 enableZoom 이 필요하다 → 터치일 때만 켠다
    dom.addEventListener('pointerdown', (e) => (this.controls.enableZoom = e.pointerType === 'touch'));
    dom.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.startUserOrbit();
        const cur = this.zoomGoal ?? this.camera.position.distanceTo(this.controls.target);
        this.zoomGoal = Math.min(CAM_MAX, Math.max(CAM_MIN, cur * Math.exp(e.deltaY * ZOOM_RATE)));
        this.kick();
      },
      { passive: false },
    );
    // 입력이 걸려 남지 않게: 포인터 붙잡기를 잃거나(다른 창·메뉴) 창이 포커스를 잃으면 누른 버튼을 뗀 것으로 처리
    const release = (id: number): void => {
      dom.dispatchEvent(new PointerEvent('pointercancel', { pointerId: id, pointerType: 'mouse' }));
    };
    const pointers = (): number[] => (this.controls as unknown as { _pointers: number[] })._pointers ?? [];
    dom.addEventListener('lostpointercapture', (e) => {
      if (pointers().includes(e.pointerId)) release(e.pointerId);
    });
    window.addEventListener('blur', () => [...pointers()].forEach(release));
    dom.addEventListener('contextmenu', (e) => e.preventDefault());

    // 주행 가이드 띠 (꼭짓점은 updateGuide 에서 채운다)
    this.guide = new THREE.Mesh(
      new THREE.BufferGeometry(),
      new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.85, depthWrite: false, side: THREE.DoubleSide }),
    );
    this.guide.name = 'Race_Guide';
    this.guide.frustumCulled = false;
    this.guide.renderOrder = 1;
    this.scene.add(this.guide);

    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(host);
    this.resize();
  }

  /** 차를 한 번 불러오고 셋업 자세를 적용한다 */
  async loadCar(setup: AeroSetup, url = modelUrl('car.glb')): Promise<void> {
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
    const zs: number[] = [];
    this.car.traverse((o) => {
      if (o.userData?.role === 'wheel') zs.push(o.position.z);
    });
    if (zs.length) this.halfTrack = (Math.max(...zs) - Math.min(...zs)) / 2;
    this.rig = new SuspensionRig(this.car);
    this.rig.apply();
    this.car.rotation.order = 'YZX'; // 먼저 좌우 기울기(로컬 x, roll), 앞뒤 기울기(로컬 z), 그다음 방향(y)
    this.light.setCaster(this.car);
    this.scene.add(this.car);
  }

  /** 셋업 자세(윙·디퓨저·차고)를 바꾼다 (셋업 화면과 같은 applySetupPose) */
  setSetup(setup: AeroSetup): void {
    if (!this.poseTargets || !this.car) return;
    applySetupPose(this.poseTargets, setup);
    this.rig?.apply({ ...this.rig.travel }); // 차고가 바뀌어도 바퀴 쪽 부품을 바퀴에 붙여 둔다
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
      const [tr, ve] = await Promise.all([this.loader.loadAsync(modelUrl(`${id}_track.glb`)), this.loader.loadAsync(modelUrl(`${id}_venue.glb`)).catch(() => null)]);
      t = tr.scene;
      this.tracks.set(id, t);
      this.light.setReceiver(t); // 차 그림자를 받는 것은 트랙 모델만
      if (ve) this.venues.set(id, ve.scene);
    }
    for (const [k, o] of this.tracks) {
      if (k === id) this.scene.add(o);
      else this.scene.remove(o);
    }
    for (const [k, o] of this.venues) {
      if (k === id) this.scene.add(o);
      else this.scene.remove(o);
    }
    // 카메라가 건물 안으로 들어가지 않게, 경기장 건물·관중석도 카메라 가림 검사에 넣는다
    const blockers: THREE.Object3D[] = [];
    this.venues.get(id)?.traverse((o) => {
      if ((o as THREE.Mesh).isMesh && /^Venue_(Buildings|Grandstand)/.test(o.name)) blockers.push(o);
    });
    this.venueBlockers = blockers;
    t.updateMatrixWorld(true);
    this.trackObj = t;
    let f = this.fields.get(id);
    if (!f) {
      f = prepareTrack(t); // 도로 위 표시 맞추기·고무 자국 숨기기 (src/ui/circuitScene.ts)
      this.fields.set(id, f);
    }
    this.roadField = f.road;
    this.surfaceField = f.surface;
    this.liftedDecals = f.lifted;
  }

  /** 도로 표면 높이 (Three.js 의 x, z 위치). 도로 메시가 없거나 못 찾으면 null */
  groundAt = (x: number, z: number): number | null => this.roadField?.heightAt(x, z) ?? null;

  /** 달릴 수 있는 표면 맨 위 (도로 + 도로 위 표시) */
  surfaceAt = (x: number, z: number): number | null => this.surfaceField?.heightAt(x, z) ?? null;

  /** 물리 좌표 (x, y) 가 연석·흰 선 같은 도로 위 표시가 없는 맨 노면인지 (표시는 노면보다 DECAL_MIN 이상 높다) */
  private onBareRoad = (x: number, y: number): boolean => {
    const g = this.groundAt(x, -y);
    const s = this.surfaceAt(x, -y);
    return g !== null && (s === null || s - g < 0.002); // 0.002 m: 표시 최소 높이 0.004 m 의 절반 (가정값)
  };

  /** 주행 가이드 보이기 */
  setGuide(on: boolean): void {
    this.guideOn = on;
    this.guide.visible = on;
    this.render();
  }

  /** 주행 가이드를 차 앞(거리 carS)에 다시 놓는다. 표면 높이 + GUIDE_LIFT (+ 세운 조각의 높이), 가로는 평평 */
  updateGuide(lap: LapResult, carS: number): void {
    if (!this.guideOn) return;
    const pos: number[] = [];
    const col: number[] = [];
    const idx: number[] = [];
    const c = new THREE.Color();
    for (const d of guideDashes(lap, carS)) {
      c.setHex(GUIDE_COLORS[d.kind]);
      const base = pos.length / 3;
      for (const p of d.points) {
        const nx = -Math.sin(p.heading);
        const ny = Math.cos(p.heading);
        // 연석·흰 선 위로 걸치지 않게 맨 노면 안쪽으로 조금 민다 (표시만, src/race/guide.ts guideNudge)
        const d = guideNudge(p.x, p.y, nx, ny, GUIDE_WIDTH / 2, this.onBareRoad);
        for (const side of [-1, 1]) {
          const x = p.x + d * nx + (side * GUIDE_WIDTH * nx) / 2;
          const y = p.y + d * ny + (side * GUIDE_WIDTH * ny) / 2;
          const h = this.surfaceAt(x, -y) ?? this.groundAt(x, -y) ?? lap.track.z?.[0] ?? 0;
          pos.push(x, h + GUIDE_LIFT + p.up, -y);
          col.push(c.r, c.g, c.b);
        }
      }
      for (let q = 0; q < d.points.length - 1; q++) {
        const a = base + q * 2;
        idx.push(a, a + 1, a + 3, a, a + 3, a + 2);
      }
    }
    const g = this.guide.geometry;
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx);
    g.computeBoundingSphere();
  }

  /** 검증용: 가이드 꼭짓점 중 그 아래 달릴 수 있는 표면과의 높이 차 최소·최대 (m) */
  guideClearance(): { min: number; max: number; vertices: number } {
    const p = this.guide.geometry.getAttribute('position');
    let min = Infinity;
    let max = -Infinity;
    if (!p) return { min, max, vertices: 0 };
    for (let k = 0; k < p.count; k++) {
      const s = this.surfaceAt(p.getX(k), p.getZ(k));
      if (s === null) continue;
      min = Math.min(min, p.getY(k) - s);
      max = Math.max(max, p.getY(k) - s);
    }
    return { min, max, vertices: p.count };
  }

  /**
   * 서스펜션: 차체를 놓은 뒤 바퀴마다 타이어 바닥이 노면에 닿도록 위아래로 움직인다 (src/race/suspension.ts).
   * 바퀴 중심(움직이기 전)의 월드 위치 아래 도로 높이를 찾는다. 도로를 못 찾으면 그 바퀴는 움직이지 않는다.
   */
  private settleWheels(p: CarPlacement): void {
    if (!this.car || !this.rig?.ready) return;
    const travel: Partial<Record<Corner, number>> = {};
    const v = new THREE.Vector3();
    for (const c of CORNERS) {
      const w = this.rig.wheel(c)!;
      v.set(w.o.position.x, w.baseY, w.o.position.z);
      this.car.localToWorld(v);
      const g = this.groundAt(v.x, v.z);
      // 바퀴 앞뒤 ±반지름 의 노면 높이로 그 자리 경사
      const fx = Math.cos(p.yaw);
      const fz = -Math.sin(p.yaw);
      const ga = this.groundAt(v.x + fx * w.r, v.z + fz * w.r);
      const gb = this.groundAt(v.x - fx * w.r, v.z - fz * w.r);
      const slope = ga !== null && gb !== null ? Math.atan((ga - gb) / (2 * w.r)) : 0;
      if (g !== null) travel[c] = wheelTravel(v.y, g, w.r, p.pitch, p.roll, undefined, slope);
    }
    this.rig.apply(travel);
    this.car.updateMatrixWorld(true);
  }

  /** 검증용: 바퀴 움직임 (차 로컬 y, m) */
  suspensionTravel(): Record<Corner, number> | null {
    return this.rig ? { ...this.rig.travel } : null;
  }

  /** 레이싱 라인의 점 i 에 차를 놓는다 (출발점 = 0) */
  placeAt(track: Track, i: number): CarPlacement {
    const p = placeCar(track, i, this.halfWheelbase, this.groundAt, this.halfTrack);
    if (this.car) {
      this.car.position.set(p.position.x, p.position.y, p.position.z);
      this.light.follow(this.car.position);
      this.car.rotation.set(p.roll, p.yaw, p.pitch);
      this.car.updateMatrixWorld(true);
      this.settleWheels(p);
    }
    this.placement = p;
    this.setView(this.view);
    return p;
  }

  /** 재생: 보간된 한 순간에 차를 놓고 바퀴를 돌린다. followDt = 지난 프레임 뒤 실제 시간 (s). 없으면 카메라를 바로 옮긴다 */
  showSample(sm: LapSample, followDt?: number): CarPlacement {
    const p = placeCarAt(sm.x, sm.y, sm.z, sm.heading, this.halfWheelbase, this.groundAt, this.halfTrack);
    if (this.car) {
      this.car.position.set(p.position.x, p.position.y, p.position.z);
      this.light.follow(this.car.position);
      this.car.rotation.set(p.roll, p.yaw, p.pitch);
      for (const w of this.wheels) w.o.rotation.z = wheelAngle(sm.distance, w.r);
      this.car.updateMatrixWorld(true);
      this.settleWheels(p);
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
    const hit = this.ray.intersectObject(this.trackObj, true).length > 0 || this.ray.intersectObjects(this.venueBlockers, false).length > 0;
    this.ray.far = Infinity;
    return hit;
  }

  /**
   * 카메라: 차 뒤 위쪽 / 옆 / 위에서. 뒤·옆은 CAMERA_CANDIDATES 를 차례로 시험해 가려지지 않은 첫 위치를 쓴다
   * (모두 가려지면 마지막 = 가장 높은 후보). followDt = 재생 중 부드럽게 따라가기 (지난 프레임 뒤 실제 시간 s)
   */
  setView(v: CameraView, followDt?: number, external = true): void {
    const follow = followDt !== undefined;
    if (follow && external) this.lastExternal = performance.now();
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
    if (this.userOrbit) return this.orbitFollow(c, p.yaw, followDt, worldOf);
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

  /** 시점 버튼: 자유 시점을 끝내고 자동 카메라로 */
  selectView(v: CameraView): void {
    this.userOrbit = false;
    this.zoomGoal = null;
    this.setView(v);
  }

  /** 검증용: 카메라 상태 */
  cameraState(): { pos: number[]; target: number[]; dist: number; free: boolean; interacting: boolean; zooming: boolean } {
    const p = this.camera.position;
    const t = this.controls.target;
    return { pos: [p.x, p.y, p.z], target: [t.x, t.y, t.z], dist: p.distanceTo(t), free: this.userOrbit, interacting: this.interacting, zooming: this.zoomGoal !== null };
  }

  /** 자유 시점인지 (검증용) */
  get freeCamera(): boolean {
    return this.userOrbit;
  }

  /** 지금 카메라 위치를 차 기준 상대 위치로 저장하고 자유 시점을 시작 */
  private startUserOrbit(): void {
    if (this.userOrbit || !this.placement) return;
    this.userOrbit = true;
    this.camYaw = this.placement.yaw;
    this.camLocal.copy(this.toLocal(this.camera.position, this.controls.target, this.camYaw));
  }

  /** 월드 위치 → (보는 점 c 기준) 차 기준 상대 위치 (앞, 위+LOOK_UP, 왼쪽): setView 의 worldOf 의 반대 */
  private toLocal(w: THREE.Vector3, c: THREE.Vector3, yaw: number): THREE.Vector3 {
    const d = w.clone().sub(c);
    const f = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
    const l = new THREE.Vector3(f.z, 0, -f.x);
    return new THREE.Vector3(d.dot(f), d.y + LOOK_UP, d.dot(l));
  }

  /** 자유 시점: 차 방향을 따라 돌며 사용자가 고른 각도·거리를 유지. OrbitControls 회전과 휠 확대를 반영 */
  private orbitFollow(c: THREE.Vector3, yaw: number, dt: number | undefined, worldOf: (l: THREE.Vector3, y: number) => THREE.Vector3): void {
    this.camYaw = dt !== undefined ? lerpAngle(this.camYaw, yaw, followAlpha(dt, YAW_TAU)) : yaw;
    this.controls.target.copy(c);
    this.camera.position.copy(worldOf(this.camLocal, this.camYaw));
    this.moved = false;
    this.controls.update(); // 오른쪽 끌기 회전(감쇠 포함)을 반영
    // 휠 확대·축소: 보는 점까지 거리를 목표로 부드럽게
    if (this.zoomGoal !== null) {
      const off = this.camera.position.clone().sub(c);
      const cur = off.length();
      const next = cur + (this.zoomGoal - cur) * (dt !== undefined ? followAlpha(dt, ZOOM_TAU) : 1);
      this.camera.position.copy(c).add(off.multiplyScalar(next / cur));
      if (Math.abs(next - this.zoomGoal) < 0.01) this.zoomGoal = null;
      this.moved = true;
    }
    // 도로 아래로 못 들어가게
    const g = this.groundAt(this.camera.position.x, this.camera.position.z);
    if (g !== null && this.camera.position.y < g + CAM_ABOVE_ROAD) this.camera.position.y = g + CAM_ABOVE_ROAD;
    this.camLocal.copy(this.toLocal(this.camera.position, c, this.camYaw));
    // 건물에 막히면 보는 점 쪽으로 당긴다 (자유 시점이 건물 안으로 들어가지 않게).
    // 사용자가 고른 거리(camLocal)는 그대로 두어, 건물을 지나면 원래 거리로 돌아간다
    this.pullInFrontOfBuildings(c);
    this.camera.lookAt(c);
    this.render();
  }

  /** 보는 점 c → 카메라 사이에 경기장 건물이 있으면, 처음 닿는 면 CAM_BUILDING_GAP m 앞으로 카메라를 옮긴다 (src/race/cameraClip.ts) */
  private pullInFrontOfBuildings(c: THREE.Vector3): void {
    this.camera.position.copy(clipCamera(c, this.camera.position, this.venueBlockers, CAM_BUILDING_GAP));
  }

  /** 재생 중이 아닐 때도 회전 감쇠·확대가 끝날 때까지 그리는 짧은 루프 */
  private kick(): void {
    if (this.loopId) return;
    this.loopLast = performance.now();
    const step = (now: number): void => {
      this.loopId = 0;
      const dt = Math.min((now - this.loopLast) / 1000, 0.1);
      this.loopLast = now;
      // 재생 루프가 이미 매 프레임 카메라를 갱신 중이면 여기서는 그리지 않는다
      if (now - this.lastExternal > 50) this.setView(this.view, dt, false);
      if (this.interacting || this.zoomGoal !== null || this.moved) this.loopId = requestAnimationFrame(step);
    };
    this.loopId = requestAnimationFrame(step);
  }

  /** 검증용: 차체(타이어·바퀴 제외) 낮은 부분과 그 아래 도로의 최소 간격 (m) 과 그 부품 */
  bodyGap(): { gap: number; part: string } {
    let gap = Infinity;
    let part = '';
    if (!this.car) return { gap, part };
    const v = new THREE.Vector3();
    this.car.updateMatrixWorld(true);
    this.car.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || /^(Tyre|TyreBand|Rim|Brake|Wheel)/.test(m.name)) return;
      const pos = m.geometry.attributes.position;
      for (let k = 0; k < pos.count; k++) {
        v.fromBufferAttribute(pos, k).applyMatrix4(m.matrixWorld);
        const g = this.groundAt(v.x, v.z);
        if (g !== null && v.y - g < gap) {
          gap = v.y - g;
          part = m.name;
        }
      }
    });
    return { gap, part };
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
      // 꼭짓점마다 바로 아래 노면과의 간격 중 최소 (경사면에서는 가장 낮은 꼭짓점이 접점이 아니므로)
      const pos = m.geometry.attributes.position;
      let gap = Infinity;
      for (let k = 0; k < pos.count; k++) {
        v.fromBufferAttribute(pos, k).applyMatrix4(m.matrixWorld);
        const g = this.groundAt(v.x, v.z);
        if (g !== null) gap = Math.min(gap, v.y - g);
      }
      if (gap === Infinity) return;
      if (tyre) tyres[tyre[1]] = Math.min(tyres[tyre[1]] ?? Infinity, gap);
      else floor = Math.min(floor, gap);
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
