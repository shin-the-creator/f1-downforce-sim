/**
 * 레이스 3D 효과음 (Web Audio API 로 합성, 오디오 파일 없음).
 *  - 외부 음원 파일을 쓰지 않으므로 라이선스·재배포 문제와 내려받기 요청이 없다.
 *  - 실제 F1 차량·팀 고유 소리를 흉내 내지 않은 일반적인 가상 엔진음이다.
 *  - 엔진음: 톱니파 + 사각파 → 저역 통과 필터 → 음량. 노드는 처음 한 번만 만들고,
 *    매 프레임에는 setTargetAtTime 으로 주파수·음량 값만 바꾼다 (새 노드·버퍼 없음).
 *  - 브라우저 자동 재생 정책: AudioContext 는 사용자의 첫 클릭(재생 버튼) 안에서만 만든다.
 *    재생이 멈추거나 탭이 숨겨지면 context.suspend() 로 오디오 처리를 멈춘다.
 * 숫자는 모두 듣기 좋게 맞춘 가정값이며 실제 엔진 측정값이 아니다.
 */

/** 엔진 기본음 주파수 범위 (Hz, 가정값: 최저 속도 ~ 최고 속도) */
export const ENGINE_F_MIN = 70;
export const ENGINE_F_MAX = 320;
/** 엔진 음량 범위 (0~1, 가정값: 느릴 때 조금 작게) */
export const ENGINE_G_MIN = 0.35;
export const ENGINE_G_MAX = 0.6;
/** 값이 따라가는 시간 상수 (s, 가정값: 프레임마다 튀지 않게) */
const SMOOTH_S = 0.05;

/** 속도 → 엔진음 주파수·음량 (v, vMax: m/s). 속도에 따라 단조 증가 */
export function engineParams(v: number, vMax: number): { freq: number; gain: number } {
  const x = vMax > 0 ? Math.min(Math.max(v / vMax, 0), 1) : 0;
  return { freq: ENGINE_F_MIN + (ENGINE_F_MAX - ENGINE_F_MIN) * x, gain: ENGINE_G_MIN + (ENGINE_G_MAX - ENGINE_G_MIN) * x };
}

type Ctor = typeof AudioContext;

export class EngineSound {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private engGain: GainNode | null = null;
  private osc: OscillatorNode[] = [];
  private filter: BiquadFilterNode | null = null;
  private volume = 0.5;
  private muted = false;
  private running = false;

  constructor(private makeCtx: () => AudioContext | null = () => {
    const C = (window.AudioContext ?? (window as unknown as { webkitAudioContext?: Ctor }).webkitAudioContext) as Ctor | undefined;
    return C ? new C() : null;
  }) {}

  /** 사용자 입력 처리 안에서만 부른다. 처음 한 번 노드를 만든다 */
  unlock(): void {
    if (this.ctx) {
      if (this.running) void this.ctx.resume();
      return;
    }
    const ctx = this.makeCtx();
    if (!ctx) return; // Web Audio 없는 브라우저: 소리 없이 계속
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : this.volume;
    this.master.connect(ctx.destination);
    this.engGain = ctx.createGain();
    this.engGain.gain.value = 0;
    this.filter = ctx.createBiquadFilter();
    this.filter.type = 'lowpass';
    this.filter.frequency.value = 1400; // 가정값: 거친 고음을 줄임
    this.filter.connect(this.engGain);
    this.engGain.connect(this.master);
    for (const [type, mul, g] of [['sawtooth', 1, 0.5], ['square', 0.5, 0.25]] as const) {
      const o = ctx.createOscillator();
      o.type = type;
      o.frequency.value = ENGINE_F_MIN * mul;
      const og = ctx.createGain();
      og.gain.value = g; // 가정값: 두 파형 섞는 비율
      o.connect(og).connect(this.filter);
      o.start();
      this.osc.push(o);
    }
    void ctx.suspend(); // 재생을 시작할 때까지 처리 멈춤
  }

  /** 재생 시작·멈춤 (멈추면 오디오 처리도 멈춘다) */
  setRunning(on: boolean): void {
    this.running = on;
    if (!this.ctx || !this.engGain) return;
    if (on) {
      void this.ctx.resume();
      this.engGain.gain.setTargetAtTime(1, this.ctx.currentTime, SMOOTH_S);
    } else {
      this.engGain.gain.setTargetAtTime(0, this.ctx.currentTime, SMOOTH_S);
      const c = this.ctx;
      setTimeout(() => {
        if (!this.running) void c.suspend();
      }, 200);
    }
  }

  /** 지금 속도로 엔진음을 맞춘다 (값만 바꿈) */
  setSpeed(v: number, vMax: number): void {
    if (!this.ctx || !this.running) return;
    const p = engineParams(v, vMax);
    const t = this.ctx.currentTime;
    this.osc[0].frequency.setTargetAtTime(p.freq, t, SMOOTH_S);
    this.osc[1].frequency.setTargetAtTime(p.freq * 0.5, t, SMOOTH_S);
    this.filter!.frequency.setTargetAtTime(800 + p.freq * 4, t, SMOOTH_S);
    this.master!.gain.setTargetAtTime(this.muted ? 0 : this.volume * p.gain, t, SMOOTH_S);
  }

  /** 버튼 효과음 (짧은 삑 소리, 재생 = 높은 음, 멈춤 = 낮은 음). 사용자 클릭 안에서만 부른다 */
  click(kind: 'play' | 'pause'): void {
    if (!this.ctx || this.muted) return;
    const c = this.ctx;
    void c.resume();
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = 'sine';
    o.frequency.value = kind === 'play' ? 880 : 520; // 가정값
    const t = c.currentTime;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.25 * this.volume, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
    o.connect(g).connect(c.destination);
    o.start(t);
    o.stop(t + 0.13);
    o.onended = () => {
      o.disconnect();
      g.disconnect();
      if (!this.running) void c.suspend();
    };
  }

  setVolume(x: number): void {
    this.volume = Math.min(Math.max(x, 0), 1);
    if (this.ctx && this.master && !this.muted) this.master.gain.setTargetAtTime(this.volume, this.ctx.currentTime, SMOOTH_S);
  }

  setMuted(m: boolean): void {
    this.muted = m;
    if (this.ctx && this.master) this.master.gain.setTargetAtTime(m ? 0 : this.volume, this.ctx.currentTime, SMOOTH_S);
  }

  /** 검증용 */
  get state(): { created: boolean; ctxState: string; running: boolean; muted: boolean; volume: number; freq: number; nodes: number } {
    return {
      created: !!this.ctx,
      ctxState: this.ctx?.state ?? 'none',
      running: this.running,
      muted: this.muted,
      volume: this.volume,
      freq: this.osc[0]?.frequency.value ?? 0,
      nodes: this.osc.length,
    };
  }
}
