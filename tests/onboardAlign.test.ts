import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { getTrack, getWing } from '../src/app/data';
import { runSetup, DEFAULT_MODEL, DEFAULT_SETUP } from '../src/physics/model';
import { ALIGN_TOL_S, alignOnboard, judgeEvent, mapTime, MIN_CONF, RATE_REL_MAX, RATE_REL_MIN, simBrakeTimes, type Alignment } from '../src/race/onboardAlign';

const monotone = (al: Alignment, T: number): void => {
  let prev = -Infinity;
  for (let t = 0; t <= T; t += 0.05) {
    const m = mapTime(al, t);
    expect(m.rec).toBeGreaterThanOrEqual(prev - 1e-9);
    expect(m.rate).toBeGreaterThan(0);
    prev = m.rec;
  }
};

describe('온보드 녹음 시간 정렬', () => {
  const T = 80;
  const D = 95;
  const r = D / T;
  it('기준점을 지나고 단조 증가하며, 구간 재생 속도가 허용 범위 안', () => {
    const sim = [10, 30, 50, 70];
    const rec = sim.map((s, i) => ({ t: s * r + [3, 1, -1, -2][i], conf: 1 }));
    const al = alignOnboard(sim, rec, T, D);
    expect(al.mode).toBe('segment');
    expect(al.pairs.length).toBe(4);
    for (const p of al.pairs) expect(mapTime(al, p.sim).rec).toBeCloseTo(p.rec, 9);
    expect(al.rateMin / r).toBeGreaterThanOrEqual(RATE_REL_MIN - 1e-9);
    expect(al.rateMax / r).toBeLessThanOrEqual(RATE_REL_MAX + 1e-9);
    monotone(al, T);
  });
  it('경계: 0 s 이전·랩타임 이후는 끝 기준점으로 자르고, 녹음 범위 [0, 길이] 를 넘지 않는다', () => {
    const al = alignOnboard([10, 30, 50, 70], [10, 30, 50, 70].map((s) => ({ t: s * r + 5, conf: 1 })), T, D);
    expect(mapTime(al, -5).rec).toBe(mapTime(al, 0).rec);
    expect(mapTime(al, T + 10).rec).toBeCloseTo(mapTime(al, T).rec, 9);
    expect(mapTime(al, 0).rec).toBeGreaterThanOrEqual(0);
    expect(mapTime(al, T).rec).toBeLessThanOrEqual(D);
  });
  it('신뢰도가 낮은 녹음 기준점은 쓰지 않고, 짝이 모자라면 전체 비율 매핑으로 돌아간다 (이유 기록)', () => {
    const sim = [10, 30, 50, 70];
    const al = alignOnboard(sim, sim.map((s) => ({ t: s * r, conf: MIN_CONF - 0.1 })), T, D);
    expect(al.mode).toBe('linear');
    expect(al.reason).toMatch(/짝지은 제동 0개/);
    expect(mapTime(al, 40).rec).toBeCloseTo(40 * r, 9);
    monotone(al, T);
  });
  it('순서를 뒤집는 짝·재생 속도가 너무 크게 바뀌는 짝은 쓰지 않는다', () => {
    const sim = [10, 20, 30, 40, 60];
    // 녹음 20 s 대응점이 크게 어긋남 (재생 속도 범위 밖) → 빼고 나머지로 정렬
    const rec = [10 * r, 20 * r + 6, 30 * r, 40 * r, 60 * r].map((t) => ({ t, conf: 1 }));
    const al = alignOnboard(sim, rec, T, D);
    expect(al.mode).toBe('segment');
    expect(al.pairs.map((p) => p.sim)).not.toContain(20);
    monotone(al, T);
  });
  it('위치 허용폭(±몇 초)이 없다: 녹음 앞에 긴 구간이 있어도 순서·구간 속도만 맞으면 짝짓고, 한 칸 밀린 짝보다 바른 짝을 고른다', () => {
    const sim = [10, 25, 45, 60, 75];
    const lead = 12; // 녹음 앞 12 s 는 출발선 전
    const D2 = T * 1.0 + lead + 3;
    const rec = sim.map((s) => ({ t: s + lead, conf: 1 }));
    const al = alignOnboard(sim, rec, T, D2);
    expect(al.mode).toBe('segment');
    expect(al.pairs.map((p) => [p.sim, p.rec])).toEqual(sim.map((s) => [s, s + lead]));
  });
  it('셋업·서킷이 바뀌면 그 랩의 제동 시각으로 정렬이 달라진다 (실제 랩 결과)', () => {
    const tr = getTrack('monza', true);
    const lapA = runSetup(tr, DEFAULT_SETUP, getWing(), DEFAULT_MODEL).lap;
    const lapB = runSetup(tr, { ...DEFAULT_SETUP, rearWingDeg: 16, frontWingDeg: 14 }, getWing(), DEFAULT_MODEL).lap;
    const lapM = runSetup(getTrack('monaco', true), DEFAULT_SETUP, getWing(), DEFAULT_MODEL).lap;
    const a = simBrakeTimes(lapA);
    const b = simBrakeTimes(lapB);
    expect(a.length).toBeGreaterThan(3);
    expect(a).not.toEqual(b);
    expect(simBrakeTimes(lapM)).not.toEqual(a);
    const rec = JSON.parse(fs.readFileSync('public/audio/onboard_monza.json', 'utf8'));
    const TA = lapA.t[lapA.t.length - 1];
    const al = alignOnboard(a, rec.brakes, TA, rec.duration);
    monotone(al, TA);
  });
  it('성공 판정: 허용 ±0.5 s (경계 포함), 짝이 아니거나 불확실성이 크면 실패', () => {
    expect(ALIGN_TOL_S).toBe(0.5);
    expect(judgeEvent({ anchor: true, residual: 0.5, unc: 0.1 })).toBe(true);
    expect(judgeEvent({ anchor: true, residual: -0.5, unc: 0.5 })).toBe(true);
    expect(judgeEvent({ anchor: true, residual: 0.51, unc: 0.1 })).toBe(false);
    expect(judgeEvent({ anchor: true, residual: 0.0, unc: 0.6 })).toBe(false);
    expect(judgeEvent({ anchor: false, residual: 0.03, unc: 0.08 })).toBe(false);
    expect(judgeEvent({ anchor: true, residual: null, unc: 0.1 })).toBe(false);
    // 이전 0.1 s 기준과 비교
    expect(judgeEvent({ anchor: true, residual: 0.01, unc: 0.122 }, 0.1)).toBe(false);
    expect(judgeEvent({ anchor: true, residual: 0.01, unc: 0.122 })).toBe(true);
  });
  it('저장된 출력 측정 결과의 판정이 같은 규칙을 따른다 (eval_alignment.py 결과)', () => {
    const r = JSON.parse(fs.readFileSync('tools/blender/_out/verify/104_onboard_output_residual.json', 'utf8'));
    expect(r.target_s).toBe(ALIGN_TOL_S);
    for (const c of ['monza', 'monaco']) {
      for (const e of r[c].rows) {
        const x = { anchor: e.anchor, residual: e.residual_s, unc: e.src_unc_s };
        expect(e.ok).toBe(judgeEvent(x));
        expect(e.ok_prev_0_1).toBe(judgeEvent(x, 0.1));
      }
    }
  });
});
