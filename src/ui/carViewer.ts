/**
 * 셋업 화면의 3D 차 보기 (Three.js)
 *  - public/models/car.glb (tools/blender/build_car.py) 를 그대로 불러온다. 이름·계층·colorZone 은 바꾸지 않음
 *  - 마우스 드래그 회전, 휠 확대·축소 (OrbitControls)
 *  - 화면이 바뀔 때만 다시 그린다 (항상 돌리는 렌더 루프 없음)
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { applySetupPose, findPoseTargets, type PoseTargets } from '../app/carPose';
import type { AeroSetup } from '../physics/aero';

export class CarViewer {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private targets: PoseTargets = {};
  private pending: AeroSetup | null = null;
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

    // 옆에서 약간 앞·위 (차 길이 약 5.5 m 가 한 화면에 들어오게)
    this.camera = new THREE.PerspectiveCamera(35, 1, 0.05, 200);
    this.camera.position.set(4.2, 2.0, 5.6);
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
    if (this.pending) applySetupPose(this.targets, this.pending);
    this.render();
  }

  /** 슬라이더 값 → 윙 플랩·디퓨저 각도, 차체 높이 */
  setSetup(s: AeroSetup): void {
    this.pending = s;
    applySetupPose(this.targets, s);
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
