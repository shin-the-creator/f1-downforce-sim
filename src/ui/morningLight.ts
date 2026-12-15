/**
 * 레이스 3D 화면의 맑은 한낮 조명·하늘·그림자 (PC 브라우저 기준).
 *  - 하늘: three/addons Sky (대기 산란 셰이더)를 한 번만 큐브 텍스처로 구워 배경으로 쓴다.
 *    Sky 셰이더에는 로그 깊이 버퍼 코드가 없어, 매 프레임 장면 안 상자로 그리지 않고 배경 텍스처로 쓴다
 *    (깊이 버퍼를 건드려 문제를 가리려는 것이 아니라, 깊이를 쓰지 않는 배경 경로를 쓰는 것).
 *  - 환경광: 같은 하늘을 PMREMGenerator 로 구워 scene.environment (차 도장 반사·노면).
 *    하늘은 서킷과 상관없이 같으므로 뷰어당 한 번만 만들고, 서킷을 바꿔도 다시 만들지 않는다 (GPU 메모리 늘지 않음).
 *  - 그림자: 해 방향 DirectionalLight 하나, 그림자 카메라를 차 둘레에 따라 붙인다 (단일 그림자).
 *    그림자를 드리우는 것 = 차 메시만, 받는 것 = 트랙 모델 메시만 (경기장 건물·나무는 그림자 계산에서 뺌).
 *    CSM(계단식 그림자)은 비교 후 쓰지 않음 — 이유는 docs/rendering.md.
 * 숫자는 모두 가정값(눈으로 맞춘 값)이며 실제 측정·관측 값이 아니다.
 */
import * as THREE from 'three';
import { Sky } from 'three/examples/jsm/objects/Sky.js';

/** 해 고도 (도, 가정값: 맑은 한낮의 높은 해. 측정값 아님) */
export const SUN_ELEVATION_DEG = 60;
/** 해 방위 (도, 북 0° 시계 방향, 가정값: 한낮 남남동) */
export const SUN_AZIMUTH_DEG = 160;
/** 톤 매핑 노출 (가정값: 한낮은 빛이 세서 1.0) */
export const EXPOSURE = 1.0;
/** 대기 산란 값 (가정값: 탁도를 낮춰 맑고 푸른 하늘, 눈으로 맞춤) */
const SKY = { turbidity: 2, rayleigh: 1.2, mieCoefficient: 0.003, mieDirectionalG: 0.7 };
/** 배경 큐브 한 면 해상도 (가정값: 하늘은 부드러운 그러데이션이라 512 로 충분) */
const BG_SIZE = 512;
/** 그림자 지도 해상도·범위 (가정값: 해 고도 60° 면 1 m 높이 그림자가 약 0.6 m → 차 둘레 ±15 m, 칸 1.5 cm 로 더 선명) */
export const SHADOW_MAP = 2048;
export const SHADOW_HALF = 15;
/** 해 빛 세기·반구광 세기·환경광 세기 (가정값, 한낮 해 + 하늘빛, 눈으로 맞춤) */
const SUN_INTENSITY = 3.0;
const HEMI_INTENSITY = 0.3;
const ENV_INTENSITY = 0.4;
/** 배경 하늘 밝기 (가정값: Sky 셰이더 값이 커서 그대로면 ACES 에서 흰색으로 포화 → 낮춰 푸른색 유지, 환경광과는 따로) */
const BG_INTENSITY = 0.35;

/** 해 방향 단위 벡터 (Three.js 좌표: x = 동, y = 위, z = 남) */
export function sunDirection(elevDeg = SUN_ELEVATION_DEG, azDeg = SUN_AZIMUTH_DEG): THREE.Vector3 {
  const e = THREE.MathUtils.degToRad(elevDeg);
  const a = THREE.MathUtils.degToRad(azDeg);
  return new THREE.Vector3(Math.cos(e) * Math.sin(a), Math.sin(e), -Math.cos(e) * Math.cos(a));
}

export class MorningLight {
  readonly sun: THREE.DirectionalLight;
  readonly hemi: THREE.HemisphereLight;
  readonly dir = sunDirection();
  private bg: THREE.WebGLCubeRenderTarget;
  private env: THREE.WebGLRenderTarget;

  constructor(
    renderer: THREE.WebGLRenderer,
    private scene: THREE.Scene,
  ) {
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = EXPOSURE;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    // 하늘을 따로 만든 장면에 두고 한 번만 굽는다
    const skyScene = new THREE.Scene();
    const sky = new Sky();
    sky.scale.setScalar(1000);
    const u = sky.material.uniforms;
    u.turbidity.value = SKY.turbidity;
    u.rayleigh.value = SKY.rayleigh;
    u.mieCoefficient.value = SKY.mieCoefficient;
    u.mieDirectionalG.value = SKY.mieDirectionalG;
    u.sunPosition.value.copy(this.dir);
    skyScene.add(sky);

    this.bg = new THREE.WebGLCubeRenderTarget(BG_SIZE, { type: THREE.HalfFloatType });
    const cube = new THREE.CubeCamera(1, 2000, this.bg);
    cube.update(renderer, skyScene);
    scene.background = this.bg.texture;
    scene.backgroundIntensity = BG_INTENSITY;

    const pmrem = new THREE.PMREMGenerator(renderer);
    this.env = pmrem.fromScene(skyScene, 0, 1, 2000);
    pmrem.dispose();
    scene.environment = this.env.texture;
    scene.environmentIntensity = ENV_INTENSITY;
    sky.geometry.dispose();
    sky.material.dispose();

    this.hemi = new THREE.HemisphereLight(0xdfe8ff, 0x4a4f44, HEMI_INTENSITY);
    scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight(0xfffaf2, SUN_INTENSITY); // 한낮 해 색 (가정값: 거의 흰색, 황금빛 줄임)
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(SHADOW_MAP, SHADOW_MAP);
    const c = this.sun.shadow.camera;
    c.left = c.bottom = -SHADOW_HALF;
    c.right = c.top = SHADOW_HALF;
    c.near = 1;
    c.far = 400;
    this.sun.shadow.bias = -0.0003; // 가정값: 줄무늬 그림자(셀프 섀도 여드름) 방지
    this.sun.shadow.normalBias = 0.02;
    scene.add(this.sun, this.sun.target);
    this.follow(new THREE.Vector3());
  }

  /** 그림자 범위를 차 위치에 맞춘다 (그림자 지도 한 칸 단위로 맞춰 움직일 때 그림자 가장자리가 떨리지 않게) */
  follow(p: THREE.Vector3): void {
    const texel = (2 * SHADOW_HALF) / SHADOW_MAP;
    const q = new THREE.Vector3(Math.round(p.x / texel) * texel, p.y, Math.round(p.z / texel) * texel);
    this.sun.target.position.copy(q);
    this.sun.position.copy(q).addScaledVector(this.dir, 200);
    this.sun.target.updateMatrixWorld();
    this.sun.updateMatrixWorld();
  }

  /** 그림자를 드리우는 물체 (차) */
  setCaster(o: THREE.Object3D): void {
    o.traverse((m) => {
      if ((m as THREE.Mesh).isMesh) m.castShadow = true;
    });
  }

  /** 그림자를 받는 물체 (트랙 모델) */
  setReceiver(o: THREE.Object3D): void {
    o.traverse((m) => {
      if ((m as THREE.Mesh).isMesh) m.receiveShadow = true;
    });
  }

  dispose(): void {
    this.bg.dispose();
    this.env.dispose();
    this.sun.shadow.map?.dispose();
    this.scene.remove(this.sun, this.sun.target, this.hemi);
    if (this.scene.background === this.bg.texture) this.scene.background = null;
    this.scene.environment = null;
  }
}
