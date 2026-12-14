/**
 * 셋업 화면 슬라이더 범위와 3D 부품 움직임 규칙
 * ============================================
 * 범위·간격은 모두 이 시뮬레이터에서 경향을 보기 위해 정한 가정값이다 (실제 규정·팀 셋업 범위 아님).
 * docs/assumptions.md 의 "셋업 화면" 표가 이 목록에서 자동으로 만들어진다.
 */
import type { AeroSetup } from './aero';

export interface SliderDef {
  key: keyof AeroSetup;
  label: string;
  unit: string;
  min: number;
  max: number;
  step: number;
  /** 범위를 정한 이유 (출처 또는 가정) */
  note: string;
  assumed: boolean;
}

export const SETUP_SLIDERS: SliderDef[] = [
  {
    key: 'frontWingDeg',
    label: '프런트 윙 각도',
    unit: '°',
    min: 0,
    max: 20,
    step: 0.5,
    note: '윙 데이터(data/wing_data.csv, NeuralFoil 계산값)의 받음각 범위 0~20° 에 맞춤. 범위 밖 값은 계산하지 않도록 막음',
    assumed: false,
  },
  {
    key: 'rearWingDeg',
    label: '리어 윙 각도',
    unit: '°',
    min: 0,
    max: 20,
    step: 0.5,
    note: '프런트 윙과 같은 윙 데이터 범위 0~20°',
    assumed: false,
  },
  {
    key: 'diffuserDeg',
    label: '디퓨저 확장각',
    unit: '°',
    min: 0,
    max: 24,
    step: 0.5,
    note: '가정값: 가정 모델의 최적 확장각 12° 의 두 배까지 (최적을 넘으면 흐름이 떨어져 다운포스가 줄어드는 구간을 볼 수 있게)',
    assumed: true,
  },
  {
    key: 'rideHeightMm',
    label: '차고',
    unit: 'mm',
    min: 15,
    max: 60,
    step: 1,
    note: '가정값: 포퍼싱 임계 차고 18 mm 아래(15 mm)부터, 기준 차고 40 mm 보다 높은 60 mm 까지',
    assumed: true,
  },
];

/** 슬라이더 범위 안으로 자르기 */
export function clampSetup(s: AeroSetup): AeroSetup {
  const out = { ...s };
  for (const d of SETUP_SLIDERS) out[d.key] = Math.min(d.max, Math.max(d.min, s[d.key]));
  return out;
}

/**
 * 셋업 → 3D 부품 자세 (웹용 car.glb, tools/blender/build_car.py 의 규칙)
 *  - 윙 플랩·디퓨저: rotation[axis] = sign × 각도. 각도는 셋업 값 그대로 1:1 (과장·축소 없음)
 *  - 차체(Chassis): position.y = 차고(m). 모델의 기준 차고는 30 mm (refRideHeight_m)
 */
export interface CarPose {
  frontWingRad: number;
  rearWingRad: number;
  diffuserRad: number;
  chassisY: number;
}

export function setupPose(s: AeroSetup): CarPose {
  const r = Math.PI / 180;
  return { frontWingRad: s.frontWingDeg * r, rearWingRad: s.rearWingDeg * r, diffuserRad: s.diffuserDeg * r, chassisY: s.rideHeightMm / 1000 };
}
