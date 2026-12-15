/**
 * 레이스 화면 2D 서킷 지도 (Canvas)
 * - 회색 띠: 서킷 (주행선을 따라 굵게 그린 근사 도로 모양, 실제 폭 아님)
 * - 흰 선: 지금 재생 중인 주행선 (셋업별 최소 시간 라인 또는 고정 근사 라인)
 * - 차 앞 AHEAD_M 구간: 3D 주행 가이드와 같은 실시간 색 (src/race/guide.ts 의 brakeKind)
 *     초록 = 지금 속도로 통과 가능, 노랑 = 감속 준비, 빨강 = 지금 제동 필요 (빠를수록 더 멀리서부터 빨강)
 * - 화살표: 차 위치와 진행 방향
 * 레이스 3D 화면 오른쪽 위에 겹쳐 놓는 미니맵으로 쓴다 (좌표 변환은 minimapTransform.ts)
 */
import { brakeKind, maxDecel, pointAtDistance, speedAt } from '../race/guide';
import { boundsOf, canvasAngle, fitTransform, poseAt, toCanvas } from './minimapTransform';
import type { LapResult } from '../physics/lapsim';

/** 색을 칠할 차 앞 거리 (m), 칸 간격 (m). 가정값 */
const AHEAD_M = 400;
const STEP_M = 4;
const COLORS = { brake: '#e5484d', corner: '#f5b524', accel: '#34d17a' } as const;

export class RaceMap {
  private ctx: CanvasRenderingContext2D;
  private lap: LapResult | null = null;
  private aMax = 1;
  private base: HTMLCanvasElement | null = null;
  private tf = { s: 1, ox: 0, oy: 0 };

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
  }

  setLap(lap: LapResult): void {
    this.lap = lap;
    this.aMax = maxDecel(lap);
    this.base = null;
  }

  private px(x: number, y: number): [number, number] {
    return toCanvas(this.tf, x, y);
  }

  private drawBase(w: number, h: number, dpr: number): void {
    const tr = this.lap!.track;
    // 여백 10 px (가정값): 굵은 띠·화살표가 가장자리에서 잘리지 않게
    this.tf = fitTransform(boundsOf(tr.x, tr.y), w, h, 10 * dpr);
    const s = this.tf.s;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d')!;
    const path = () => {
      g.beginPath();
      tr.x.forEach((x, i) => {
        const [a, b] = this.px(x, tr.y[i]);
        if (i === 0) g.moveTo(a, b);
        else g.lineTo(a, b);
      });
      g.closePath();
    };
    g.lineJoin = 'round';
    g.lineCap = 'round';
    path();
    g.strokeStyle = '#3a404c';
    g.lineWidth = Math.max(4 * dpr, 12 * s);
    g.stroke();
    path();
    g.strokeStyle = 'rgba(255,255,255,0.55)';
    g.lineWidth = 1.2 * dpr;
    g.stroke();
    this.base = c;
  }

  /** 차가 거리 carS 에 있을 때 그리기 */
  draw(carS: number): void {
    if (!this.lap) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(this.canvas.clientWidth * dpr));
    const h = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      this.base = null;
    }
    if (!this.base) this.drawBase(w, h, dpr);
    const g = this.ctx;
    g.clearRect(0, 0, w, h);
    g.drawImage(this.base!, 0, 0);
    const lap = this.lap;
    const vCar = speedAt(lap, carS);
    g.lineCap = 'butt';
    g.lineWidth = 3 * dpr;
    for (let d = 0; d < AHEAD_M; d += STEP_M) {
      const a = pointAtDistance(lap, carS + d);
      const b = pointAtDistance(lap, carS + d + STEP_M);
      g.strokeStyle = COLORS[brakeKind(vCar, speedAt(lap, carS + d + STEP_M), d + STEP_M, this.aMax)];
      g.beginPath();
      g.moveTo(...this.px(a.x, a.y));
      g.lineTo(...this.px(b.x, b.y));
      g.stroke();
    }
    const tr = lap.track;
    const c = poseAt(tr.x, tr.y, tr.ds, tr.length, carS);
    const [cx, cy] = this.px(c.x, c.y);
    // 진행 방향 화살표 (크기 7 px, 가정값)
    const r = 7 * dpr;
    g.save();
    g.translate(cx, cy);
    g.rotate(canvasAngle(c.heading));
    g.beginPath();
    g.moveTo(r, 0);
    g.lineTo(-r * 0.7, r * 0.65);
    g.lineTo(-r * 0.35, 0);
    g.lineTo(-r * 0.7, -r * 0.65);
    g.closePath();
    g.fillStyle = '#ffffff';
    g.strokeStyle = '#0b0d12';
    g.lineWidth = 2 * dpr;
    g.stroke();
    g.fill();
    g.restore();
  }
}
