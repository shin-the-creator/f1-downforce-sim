import { describe, expect, it } from 'vitest';
import { ENGINE_F_MAX, ENGINE_F_MIN, EngineSound, engineParams } from '../src/race/engineSound';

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
