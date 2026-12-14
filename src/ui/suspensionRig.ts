/**
 * 서스펜션 움직임을 3D 차에 적용 (규칙은 src/race/suspension.ts).
 * car.glb 의 부품 이름·계층은 바꾸지 않는다: 바퀴 노드(role = wheel)의 y 위치와,
 * 바퀴 쪽 부품(업라이트·캘리퍼·덕트·링크) 메시의 꼭짓점 높이만 화면에서 움직인다.
 */
import * as THREE from 'three';
import { cornerOf, CORNERS, followWeight, type Corner } from '../race/suspension';

/** 바퀴와 함께 움직이는 차체 쪽 메시 (이름 앞부분) */
const FOLLOW = /^(Suspension_Links|Uprights|Brake_Caliper_|BrakeDuct_)/;

interface Part {
  attr: THREE.BufferAttribute;
  base: Float32Array;
  corner: Corner[];
  weight: Float32Array;
}

export class SuspensionRig {
  private wheels = new Map<Corner, { o: THREE.Object3D; baseY: number; r: number }>();
  private parts: Part[] = [];
  private chassis: THREE.Object3D | null = null;
  private chassisRefY = 0;
  /** 마지막으로 적용한 바퀴 움직임 (차 로컬 y, m) */
  readonly travel: Record<Corner, number> = { FL: 0, FR: 0, RL: 0, RR: 0 };

  constructor(car: THREE.Object3D) {
    car.traverse((o) => {
      if (o.userData?.role === 'wheel') {
        const c = cornerOf(o.position.x, o.position.z);
        this.wheels.set(c, { o, baseY: o.position.y, r: Number(o.userData.radius_m) || 0 });
      }
      if (o.userData?.role === 'rideHeight') {
        this.chassis = o;
        this.chassisRefY = Number(o.userData.refRideHeight_m ?? o.position.y);
      }
    });
    car.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || !FOLLOW.test(m.name)) return;
      m.geometry = m.geometry.clone(); // 같은 지오메트리를 쓰는 다른 차에 영향 없게
      const attr = m.geometry.getAttribute('position') as THREE.BufferAttribute;
      const base = new Float32Array(attr.array as ArrayLike<number>);
      const corner: Corner[] = [];
      const weight = new Float32Array(attr.count);
      for (let k = 0; k < attr.count; k++) {
        // 메시 꼭짓점 → 차체(Chassis) 좌표: 메시 노드는 평행 이동만 있음 (car.glb), x·z 는 그대로
        const x = attr.getX(k) + m.position.x;
        const z = attr.getZ(k) + m.position.z;
        corner.push(cornerOf(x, z));
        weight[k] = followWeight(Math.abs(z));
      }
      this.parts.push({ attr, base, corner, weight });
    });
  }

  get ready(): boolean {
    return this.wheels.size === 4;
  }

  /** 바퀴 반지름·원래 위치 (차 로컬) */
  wheel(c: Corner): { o: THREE.Object3D; baseY: number; r: number } | undefined {
    return this.wheels.get(c);
  }

  /** 바퀴 움직임 적용. travel 을 주지 않으면 0 (셋업 화면: 차고만 반영) */
  apply(travel: Partial<Record<Corner, number>> = {}): void {
    const chassisDy = this.chassis ? this.chassis.position.y - this.chassisRefY : 0;
    for (const c of CORNERS) {
      this.travel[c] = travel[c] ?? 0;
      const w = this.wheels.get(c);
      if (w) w.o.position.y = w.baseY + this.travel[c];
    }
    // 바퀴 쪽 끝은 차체에 대해 (바퀴 움직임 − 차체가 올라간 만큼) 움직여야 바퀴에 붙어 있다
    for (const p of this.parts) {
      const arr = p.attr.array as Float32Array;
      for (let k = 0; k < p.attr.count; k++) arr[k * 3 + 1] = p.base[k * 3 + 1] + p.weight[k] * (this.travel[p.corner[k]] - chassisDy);
      p.attr.needsUpdate = true;
    }
  }
}
