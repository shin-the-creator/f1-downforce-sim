/**
 * 레이스 3D 효과음 (Web Audio API 로 합성, 오디오 파일 없음).
 *  - 합성 엔진음은 파일이 없다. 그 위에 서킷별 온보드 녹음 층(사용자 제공 파일, 권리 미확인 — docs/audio.md)을 더한다.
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

/** 녹음 위치를 다시 맞추는 어긋남 기준 (s, 가정값) */
export const ONBOARD_RESYNC_S = 1.5;
/** 녹음 재생 속도 허용 범위 (가정값: 음높이 유지 늘이기가 어색해지는 범위 밖이면 녹음은 끄고 합성음만) */
export const ONBOARD_RATE_MIN = 0.5;
export const ONBOARD_RATE_MAX = 2.5;

/**
 * 온보드 녹음 동기화 판단 (순수 함수).
 *  - 목표 위치 = 랩 진행률 × 녹음 길이, 재생 속도 = 배속 × 녹음 길이 / 랩타임.
 *  - 목표 위치가 탐색 가능 범위(seekable) 밖이면 녹음은 끈다:
 *    HTTP Range 를 지원하지 않는 서버에서는 탐색이 0 s 로 되돌아가, 매 프레임 0 s 부터 다시 재생되던 문제를 막는다.
 *  - 이미 탐색 중(seeking)이면 다시 탐색하지 않는다.
 */
export function onboardDecision(x: {
  progress: number; speedMul: number; lapTime: number; duration: number;
  current: number; seeking: boolean; seekableEnd: number; running: boolean;
}): { play: boolean; seek: boolean; want: number; rate: number } {
  const want = Math.min(Math.max(x.progress, 0), 1) * x.duration;
  const rate = (x.speedMul * x.duration) / Math.max(x.lapTime, 1);
  const inRate = rate >= ONBOARD_RATE_MIN && rate <= ONBOARD_RATE_MAX;
  const off = Math.abs(x.current - want) > ONBOARD_RESYNC_S;
  const canSeek = want <= x.seekableEnd;
  const play = x.running && inRate && x.progress < 1 && (!off || canSeek || x.seeking);
  return { play, seek: play && off && canSeek && !x.seeking, want, rate };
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
  /** 온보드 녹음 층 (사용자 제공 파일, docs/audio.md). 첫 클릭 뒤에만 만들고 불러온다 */
  private onboard: HTMLAudioElement | null = null;
  private onboardUrl: string | null = null;
  private onboardGain: GainNode | null = null;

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
    this.onboardGain = ctx.createGain();
    this.onboardGain.gain.value = 0;
    this.onboardGain.connect(this.master);
    this.loadOnboard();
    void ctx.suspend(); // 재생을 시작할 때까지 처리 멈춤
  }

  /** 서킷별 온보드 녹음 주소 (null = 없음). 오디오를 만든 뒤에만 실제로 불러온다 */
  setOnboard(url: string | null): void {
    if (url === this.onboardUrl) return;
    this.onboardUrl = url;
    this.loadOnboard();
  }

  private loadOnboard(): void {
    if (!this.ctx || !this.onboardGain || typeof Audio === 'undefined') return;
    if (!this.onboard) {
      this.onboard = new Audio();
      this.onboard.preload = 'auto';
      this.onboard.preservesPitch = true; // 재생 속도를 바꿔도 음높이 유지
      this.ctx.createMediaElementSource(this.onboard).connect(this.onboardGain);
    }
    this.onboard.pause();
    if (this.onboardUrl) this.onboard.src = this.onboardUrl;
    else this.onboard.removeAttribute('src');
  }

  /**
   * 녹음을 랩 진행률에 맞춘다: 녹음 한 바퀴를 랩 한 바퀴에 대응 (위치 = 진행률 × 녹음 길이).
   * 재생 속도 = 배속 × 녹음 길이 / 랩타임. 1.5 s 넘게 어긋나면 위치를 다시 맞춘다 (가정값).
   */
  syncOnboard(progress: number, speedMul: number, lapTime: number): void {
    const a = this.onboard;
    if (!a || !this.ctx || !this.onboardGain || !this.onboardUrl || !isFinite(a.duration) || a.duration <= 0) return;
    const seekEnd = a.seekable.length ? a.seekable.end(a.seekable.length - 1) : 0;
    const d = onboardDecision({ progress, speedMul, lapTime, duration: a.duration, current: a.currentTime, seeking: a.seeking, seekableEnd: seekEnd, running: this.running });
    this.onboardGain.gain.setTargetAtTime(d.play ? 1 : 0, this.ctx.currentTime, SMOOTH_S);
    if (!d.play) {
      if (!a.paused) a.pause();
      return;
    }
    if (d.seek) a.currentTime = d.want;
    if (Math.abs(a.playbackRate - d.rate) > 0.01) a.playbackRate = d.rate;
    if (a.paused) void a.play().catch(() => undefined);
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
      this.onboard?.pause();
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
  get state(): { created: boolean; ctxState: string; running: boolean; muted: boolean; volume: number; freq: number; nodes: number; onboard: { src: string | null; paused: boolean; t: number; rate: number } | null } {
    return {
      created: !!this.ctx,
      ctxState: this.ctx?.state ?? 'none',
      running: this.running,
      muted: this.muted,
      volume: this.volume,
      freq: this.osc[0]?.frequency.value ?? 0,
      onboard: this.onboard ? { src: this.onboardUrl, paused: this.onboard.paused, t: this.onboard.currentTime, rate: this.onboard.playbackRate } : null,
      nodes: this.osc.length,
    };
  }
}
