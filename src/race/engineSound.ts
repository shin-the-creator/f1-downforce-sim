/**
 * 레이스 3D 소리: 서킷별 온보드 녹음만 재생한다 (사용자 제공 파일, 권리 미확인 — docs/audio.md).
 *  - 합성 엔진음·버튼음은 사용자 요청으로 지웠다 (기계음).
 *  - 브라우저 자동 재생 정책: AudioContext 는 사용자의 첫 클릭(재생 버튼) 안에서만 만들고, 녹음도 그 뒤에만 불러온다.
 *    재생이 멈추거나 탭이 숨겨지면 녹음을 멈추고 context.suspend() 로 오디오 처리를 멈춘다.
 *  - 녹음을 쓸 수 없을 때(배속 범위 밖, 탐색 불가, 로딩 전)는 무음.
 */

import type { LapResult } from '../physics/lapsim';
import { alignOnboard, mapTime, simBrakeTimes, type Alignment, type RecBrake } from './onboardAlign';

/** 값이 따라가는 시간 상수 (s, 가정값: 프레임마다 튀지 않게) */
const SMOOTH_S = 0.05;

/** 이보다 크게 어긋나면 위치를 옮긴다 (s, 가정값: 목표 0.1 s 의 3배. 슬라이더 이동·재개·서킷 전환·긴 프레임 멈춤) */
export const ONBOARD_RESYNC_S = 0.3;
/**
 * 그보다 작은 어긋남은 재생 속도를 조금 바꿔 따라잡는다: 보정 = −어긋남(s) × 이득(/s), 최대 ±10 %.
 * 이득 1 이면 어긋남이 약 1 s 시간 상수로 줄어든다 (가정값, 음높이 유지라 속도 10 % 는 음높이가 바뀌지 않음 — 듣기 확인 안 함).
 */
export const DRIFT_GAIN = 1.0;
export const DRIFT_MAX = 0.1;
/** 녹음 재생 속도 허용 범위 (가정값: 음높이 유지 늘이기가 어색해지는 범위 밖이면 녹음은 끔) */
export const ONBOARD_RATE_MIN = 0.5;
export const ONBOARD_RATE_MAX = 2.5;
/** 위치를 다시 맞출 때 음량을 내렸다 올리는 시간 (s, 가정값: 탐색 클릭 줄이기) */
export const SEEK_FADE_S = 0.03;

/**
 * 온보드 녹음 동기화 판단 (순수 함수). want·rate 는 시간 정렬(src/race/onboardAlign.ts mapTime)이 정한 목표 위치·재생 속도.
 *  - 목표 위치가 탐색 가능 범위(seekable) 밖이면 녹음은 끈다:
 *    HTTP Range 를 지원하지 않는 서버에서는 탐색이 0 s 로 되돌아가, 매 프레임 0 s 부터 다시 재생되던 문제를 막는다.
 *  - 이미 탐색 중(seeking)이면 다시 탐색하지 않는다. 랩 끝·녹음 끝이면 멈춘다.
 */
export function onboardDecision(x: {
  want: number; rate: number; ended: boolean; duration: number;
  current: number; seeking: boolean; seekableEnd: number; running: boolean;
}): { play: boolean; seek: boolean; want: number; rate: number } {
  const want = Math.min(Math.max(x.want, 0), x.duration);
  const inRate = x.rate >= ONBOARD_RATE_MIN && x.rate <= ONBOARD_RATE_MAX;
  const off = Math.abs(x.current - want) > ONBOARD_RESYNC_S;
  const canSeek = want <= x.seekableEnd;
  const play = x.running && inRate && !x.ended && want < x.duration && (!off || canSeek || x.seeking);
  const seek = play && off && canSeek && !x.seeking;
  const nudge = seek || off ? 0 : Math.max(-DRIFT_MAX, Math.min(DRIFT_MAX, -(x.current - want) * DRIFT_GAIN));
  return { play, seek, want, rate: x.rate * (1 + nudge) };
}

type Ctor = typeof AudioContext;

/** 레이스 소리 (이름은 이전 호환으로 유지) */
export class EngineSound {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private volume = 0.5;
  private muted = false;
  private running = false;
  /** 온보드 녹음 층 (사용자 제공 파일, docs/audio.md). 첫 클릭 뒤에만 만들고 불러온다 */
  private onboard: HTMLAudioElement | null = null;
  private onboardUrl: string | null = null;
  private onboardGain: GainNode | null = null;
  /** 녹음 특징 (tools/audio/analyze_onboard.py 결과), 랩, 정렬 */
  private feat: { duration: number; brakes: RecBrake[] } | null = null;
  private lap: LapResult | null = null;
  private align: Alignment | null = null;
  private lastWant = 0;
  private seeks = 0;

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
    this.feat = null;
    this.align = null;
    if (this.onboardUrl) {
      this.onboard.src = this.onboardUrl;
      const url = this.onboardUrl;
      // 녹음 특징 파일 (같은 이름 .json, 약 12 kB). 녹음과 같이 첫 클릭 뒤에만 불러온다
      void fetch(url.replace(/\.mp3(\?.*)?$/, '.json'))
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          if (j && url === this.onboardUrl) {
            this.feat = { duration: j.duration, brakes: j.brakes };
            this.align = null;
          }
        })
        .catch(() => undefined);
    }
    else this.onboard.removeAttribute('src');
  }

  /** 이 랩 결과로 정렬을 다시 만든다 (셋업·서킷이 바뀌면 새 랩) */
  setLap(lap: LapResult): void {
    if (lap === this.lap) return;
    this.lap = lap;
    this.align = null;
  }

  /** 지금 녹음·랩의 시간 정렬 (특징 파일이 없거나 아직 안 왔으면 전체 비율 매핑) */
  get alignment(): Alignment | null {
    const a = this.onboard;
    if (!this.lap || !a || !isFinite(a.duration) || a.duration <= 0) return null;
    if (!this.align) {
      const T = this.lap.t[this.lap.t.length - 1];
      this.align = this.feat
        ? alignOnboard(simBrakeTimes(this.lap), this.feat.brakes, T, a.duration)
        : alignOnboard([], [], T, a.duration);
      if (!this.feat) this.align.reason = '녹음 특징 파일을 불러오지 못함';
    }
    return this.align;
  }

  /**
   * 시뮬레이션 시각에 녹음을 맞춘다: 위치·재생 속도는 시간 정렬 대응표 조회 (계산은 랩·녹음이 바뀔 때 한 번).
   * 0.3 s 넘게 어긋나면(슬라이더 이동·재개·서킷 전환) 음량을 잠깐 내리고 위치를 옮기고, 작은 어긋남은 재생 속도를 ±10 % 안에서 바꿔 따라잡는다.
   */
  syncOnboard(simTime: number): void {
    const a = this.onboard;
    const al = this.alignment;
    if (!a || !al || !this.ctx || !this.onboardGain || !this.onboardUrl) return;
    const T = this.lap!.t[this.lap!.t.length - 1];
    const m = mapTime(al, simTime);
    const seekEnd = a.seekable.length ? a.seekable.end(a.seekable.length - 1) : 0;
    const d = onboardDecision({ want: m.rec, rate: m.rate, ended: simTime >= T, duration: a.duration, current: a.currentTime, seeking: a.seeking, seekableEnd: seekEnd, running: this.running });
    this.lastWant = d.want;
    const g = this.onboardGain.gain;
    const now = this.ctx.currentTime;
    if (!d.play) {
      g.setTargetAtTime(0, now, SMOOTH_S);
      if (!a.paused) a.pause();
      return;
    }
    if (d.seek) {
      this.seeks++;
      g.cancelScheduledValues(now);
      g.setValueAtTime(g.value, now);
      g.linearRampToValueAtTime(0, now + SEEK_FADE_S);
      a.currentTime = d.want;
      g.linearRampToValueAtTime(1, now + 2 * SEEK_FADE_S + 0.02);
    } else g.setTargetAtTime(1, now, SMOOTH_S);
    if (Math.abs(a.playbackRate - d.rate) > 0.005) a.playbackRate = d.rate;
    if (a.paused) void a.play().catch(() => undefined);
  }

  /** 검증용: 시뮬레이션 시각 simT 의 목표 녹음 위치와 지금 녹음 위치 */
  probe(simT: number): { want: number; cur: number; rate: number; seeking: boolean } | null {
    const a = this.onboard;
    const al = this.alignment;
    if (!a || !al) return null;
    return { want: mapTime(al, simT).rec, cur: a.currentTime, rate: a.playbackRate, seeking: a.seeking };
  }

  /** 재생 시작·멈춤 (멈추면 오디오 처리도 멈춘다) */
  setRunning(on: boolean): void {
    this.running = on;
    if (!this.ctx) return;
    if (on) void this.ctx.resume();
    else {
      this.onboard?.pause();
      const c = this.ctx;
      setTimeout(() => {
        if (!this.running) void c.suspend();
      }, 200);
    }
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
  get state(): { created: boolean; ctxState: string; running: boolean; muted: boolean; volume: number; onboard: { src: string | null; paused: boolean; t: number; rate: number; want: number; seeks: number; mode: string; pairs: number } | null } {
    return {
      created: !!this.ctx,
      ctxState: this.ctx?.state ?? 'none',
      running: this.running,
      muted: this.muted,
      volume: this.volume,
      onboard: this.onboard ? { src: this.onboardUrl, paused: this.onboard.paused, t: this.onboard.currentTime, rate: this.onboard.playbackRate, want: this.lastWant, seeks: this.seeks, mode: this.align?.mode ?? 'none', pairs: this.align?.pairs.length ?? 0 } : null,
    };
  }
}
