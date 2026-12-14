/**
 * 셋업 화면의 3D 차 보기 (Three.js)
 *  - public/models/car.glb 를 그대로 불러온다 (고디테일 차의 웹용 경량판: tools/blender/build_car_hq.py EXPORT=web).
 *    이름·계층·colorZone 은 바꾸지 않음. 예전 간단한 모델은 tools/blender/web/car_simple_legacy.glb
 *  - 마우스 드래그 회전, 휠 확대·축소 (OrbitControls)
 *  - 화면이 바뀔 때만 다시 그린다 (항상 돌리는 렌더 루프 없음)
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { applySetupPose, findPoseTargets, type PoseTargets } from '../app/carPose';
import { SuspensionRig } from './suspensionRig';
import type { AeroSetup } from '../physics/aero';

export class CarViewer {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private targets: PoseTargets = {};
  private pending: AeroSetup | null = null;
  private rig: SuspensionRig | null = null;
  private ro: ResizeObserver;

  constructor(private host: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    host.appendChild(this.renderer.domElement);

    this.scene.background = new THREE.Color(0x14171d);
    this.scene.add(new THREE.HemisphereLight(0xdfe8ff, 0x30333a, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 2.2);
    sun.position.set(4, 6, 3);
    this.scene.add(sun);
    const grid = new THREE.GridHelper(12, 24, 0x3a404c, 0x262a33);
    this.scene.add(grid);

    // 앞 3/4 위쪽: 프런트·리어 윙 플랩이 위에서 보여 각도 변화가 잘 드러난다.
    // 옆에 가까운 카메라는 엔드플레이트가 플랩을 가린다. 위치는 화면 비교로 고른 가정값:
    // 윙 0°↔20° 에서 바뀌는 화소가 예전 위치 (4.2, 2.0, 5.6) 보다 프런트 약 2.2배·리어 약 1.7배
    this.camera = new THREE.PerspectiveCamera(35, 1, 0.05, 200);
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
    this.scene.add(gltf.scene);
    this.targets = findPoseTargets(gltf.scene);
    this.rig = new SuspensionRig(gltf.scene);
    if (this.pending) applySetupPose(this.targets, this.pending);
    this.rig.apply();
    this.render();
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
