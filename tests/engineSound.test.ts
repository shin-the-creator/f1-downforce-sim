import { describe, expect, it } from 'vitest';
import { ENGINE_F_MAX, ENGINE_F_MIN, EngineSound, engineParams, onboardDecision } from '../src/race/engineSound';

/** 노드 생성 횟수를 세는 가짜 AudioContext */
function fakeCtx() {
  const count = { created: 0, resume: 0, suspend: 0 };
  const param = () => ({ value: 0, setTargetAtTime(v: number) { this.value = v; }, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} });
  const node = () => { count.created++; const n: Record<string, unknown> = { gain: param(), frequency: param(), type: '', connect: (x: unknown) => x, disconnect() {}, start() {}, stop() {} }; return n; };
  const ctx = { currentTime: 0, state: 'running', destination: {}, createGain: node, createOscillator: node, createBiquadFilter: node,
    resume: async () => { count.resume++; }, suspend: async () => { count.suspend++; } };
  return { ctx: ctx as unknown as AudioContext, count };
}

describe('엔진음', () => {
  it('속도에 따라 주파수·음량이 단조 증가하고 범위를 넘지 않는다', () => {
    let prev = -1;
    for (let v = -5; v <= 110; v += 5) {
      const p = engineParams(v, 100);
      expect(p.freq).toBeGreaterThanOrEqual(prev);
      expect(p.freq).toBeGreaterThanOrEqual(ENGINE_F_MIN);
      expect(p.freq).toBeLessThanOrEqual(ENGINE_F_MAX);
      prev = p.freq;
    }
  });
  it('사용자 입력(unlock) 전에는 오디오를 만들지 않고, 매 프레임 갱신은 새 노드를 만들지 않는다', () => {
    const f = fakeCtx();
    let made = 0;
    const s = new EngineSound(() => (made++, f.ctx));
    s.setRunning(true);
    s.setSpeed(50, 100);
    expect(made).toBe(0);
    expect(s.state.created).toBe(false);
    s.unlock();
    s.unlock();
    expect(made).toBe(1);
    const n = f.count.created;
    s.setRunning(true);
    for (let i = 0; i < 600; i++) s.setSpeed(i % 100, 100);
    expect(f.count.created).toBe(n);
    expect(s.state.freq).toBeCloseTo(engineParams(99, 100).freq, 9);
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
    s.syncOnboard(0.5, 1, 80);
    expect(s.state.created).toBe(false);
    expect(s.state.onboard).toBeNull();
  });
});

describe('온보드 녹음 동기화 판단', () => {
  const base = { speedMul: 1, lapTime: 81.35, duration: 95, current: 0, seeking: false, seekableEnd: 95, running: true };
  it('목표 위치 = 진행률 × 녹음 길이 (0 %, 6 %, 50 %, 100 %)', () => {
    for (const [p, w] of [[0, 0], [0.06, 5.7], [0.5, 47.5], [1, 95]] as const) expect(onboardDecision({ ...base, progress: p }).want).toBeCloseTo(w, 9);
  });
  it('재생 속도 = 배속 × 녹음 길이 / 랩타임, ×1·×2 는 재생, ×4 는 범위 밖이라 끔', () => {
    expect(onboardDecision({ ...base, progress: 0.1, current: 9.5 }).rate).toBeCloseTo(95 / 81.35, 9);
    const x2 = onboardDecision({ ...base, progress: 0.1, current: 9.5, speedMul: 2 });
    expect(x2.rate).toBeCloseTo((2 * 95) / 81.35, 9);
    expect(x2.play).toBe(true);
    expect(onboardDecision({ ...base, progress: 0.1, current: 9.5, speedMul: 4 }).play).toBe(false);
  });
  it('1.5 s 넘게 어긋나면 탐색, 그 안이면 탐색 안 함, 탐색 중이면 다시 탐색 안 함', () => {
    expect(onboardDecision({ ...base, progress: 0.5, current: 47 }).seek).toBe(false);
    expect(onboardDecision({ ...base, progress: 0.5, current: 10 }).seek).toBe(true);
    const s = onboardDecision({ ...base, progress: 0.5, current: 0, seeking: true });
    expect([s.play, s.seek]).toEqual([true, false]);
  });
  it('탐색할 수 없는 서버(seekable 끝 0 s)에서 어긋나면 0 s 부터 다시 틀지 않고 녹음을 끈다', () => {
    const d = onboardDecision({ ...base, progress: 0.06, current: 0.5, seekableEnd: 0 });
    expect([d.play, d.seek]).toEqual([false, false]);
    // 처음(0 %) 은 탐색이 필요 없어 그대로 재생
    expect(onboardDecision({ ...base, progress: 0, current: 0, seekableEnd: 0 }).play).toBe(true);
  });
  it('멈춤·랩 끝이면 재생 안 함', () => {
    expect(onboardDecision({ ...base, progress: 0.5, current: 47.5, running: false }).play).toBe(false);
    expect(onboardDecision({ ...base, progress: 1, current: 95 }).play).toBe(false);
  });
});
