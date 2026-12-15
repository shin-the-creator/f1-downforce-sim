import { describe, expect, it } from 'vitest';
import { EngineSound, onboardDecision } from '../src/race/engineSound';

/** 노드 생성 횟수를 세는 가짜 AudioContext */
function fakeCtx() {
  const count = { created: 0, resume: 0, suspend: 0 };
  const param = () => ({ value: 0, setTargetAtTime(v: number) { this.value = v; }, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} });
  const node = () => { count.created++; const n: Record<string, unknown> = { gain: param(), frequency: param(), type: '', connect: (x: unknown) => x, disconnect() {}, start() {}, stop() {} }; return n; };
  const ctx = { currentTime: 0, state: 'running', destination: {}, createGain: node, createOscillator: node, createBiquadFilter: node,
    resume: async () => { count.resume++; }, suspend: async () => { count.suspend++; } };
  return { ctx: ctx as unknown as AudioContext, count };
}

describe('레이스 소리', () => {
  it('사용자 입력(unlock) 전에는 오디오를 만들지 않고, unlock 을 여러 번 불러도 한 번만 만든다', () => {
    const f = fakeCtx();
    let made = 0;
    const s = new EngineSound(() => (made++, f.ctx));
    s.setRunning(true);
    expect(made).toBe(0);
    expect(s.state.created).toBe(false);
    s.unlock();
    s.unlock();
    expect(made).toBe(1);
  });
  it('음소거·음량 값이 반영된다', () => {
    const f = fakeCtx();
    const s = new EngineSound(() => f.ctx);
    s.unlock();
    s.setVolume(2);
    expect(s.state.volume).toBe(1);
    s.setMuted(true);
    expect(s.state.muted).toBe(true);
  });
});

describe('온보드 녹음 층', () => {
  it('사용자 입력 전에는 녹음을 만들거나 불러오지 않는다', () => {
    const s = new EngineSound(() => fakeCtx().ctx);
    s.setOnboard('/audio/onboard_monza.mp3');
    s.syncOnboard(40);
    expect(s.state.created).toBe(false);
    expect(s.state.onboard).toBeNull();
  });
});

describe('온보드 녹음 동기화 판단 (목표 위치·재생 속도는 시간 정렬이 줌)', () => {
  const base = { want: 30, rate: 1.1, ended: false, duration: 95, current: 30, seeking: false, seekableEnd: 95, running: true };
  it('0.3 s 안이면 탐색 없이 재생 속도로 따라잡고(±10 %), 넘으면 탐색 (진행 슬라이더 이동·재개)', () => {
    const ahead = onboardDecision({ ...base, current: 30.25 });
    expect(ahead).toMatchObject({ play: true, seek: false });
    expect(ahead.rate).toBeLessThan(base.rate);
    expect(ahead.rate).toBeGreaterThanOrEqual(base.rate * 0.9 - 1e-9);
    expect(onboardDecision({ ...base, current: 29.95 }).rate).toBeCloseTo(base.rate * 1.05, 9);
    expect(onboardDecision({ ...base, current: 30.5 })).toMatchObject({ play: true, seek: true, want: 30 });
    expect(onboardDecision({ ...base, current: 10 })).toMatchObject({ play: true, seek: true, want: 30 });
  });
  it('일시정지(running=false) 면 재생하지 않고, 재개하면 어긋난 만큼 다시 맞춘다', () => {
    expect(onboardDecision({ ...base, running: false }).play).toBe(false);
    expect(onboardDecision({ ...base, running: true, current: 25 }).seek).toBe(true);
    expect(onboardDecision({ ...base, current: 30 }).rate).toBeCloseTo(base.rate, 9);
  });
  it('탐색 중이면 다시 탐색하지 않음', () => {
    expect(onboardDecision({ ...base, current: 0, seeking: true })).toMatchObject({ play: true, seek: false });
  });
  it('탐색할 수 없는 서버(seekable 끝 0 s)에서 어긋나면 녹음을 끈다', () => {
    expect(onboardDecision({ ...base, current: 0.5, seekableEnd: 0 })).toMatchObject({ play: false, seek: false });
    expect(onboardDecision({ ...base, want: 0.1, current: 0, seekableEnd: 0 }).play).toBe(true);
  });
  it('경계: 랩 끝·녹음 끝·목표가 범위 밖이면 멈추고, 목표는 [0, 길이] 로 자른다', () => {
    expect(onboardDecision({ ...base, ended: true }).play).toBe(false);
    expect(onboardDecision({ ...base, want: 95, current: 95 }).play).toBe(false);
    expect(onboardDecision({ ...base, want: -3, current: 0 }).want).toBe(0);
  });
  it('재생 속도가 허용 범위 밖이면 끔', () => {
    expect(onboardDecision({ ...base, rate: 3 }).play).toBe(false);
  });
});
