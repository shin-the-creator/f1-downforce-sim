/**
 * 세 화면(셋업·분석·레이스)이 함께 쓰는 다이나믹 라인 랩 서비스 검증.
 * 워커 대신 같은 메시지 규약의 가짜 워커를 끼운다 (실제 계산 1건 + 빠른 가짜 계산).
 */
import { describe, expect, it } from 'vitest';
import { createDynamicLapService, dynKey, type WorkerLike } from '../src/app/dynamicLaps';
import { getTrack, getWing } from '../src/app/data';
import { runSetupDynamicLine } from '../src/physics/lineOpt';
import { DEFAULT_MODEL, DEFAULT_SETUP } from '../src/physics/model';
import type { LineReply, LineRequest } from '../src/race/lineWorker';
import type { LapResult } from '../src/physics/lapsim';

/** 비동기 가짜 워커: postMessage 는 바로 돌아오고, 결과는 다음 매크로태스크에 온다 */
function fakeWorker(compute: (r: LineRequest) => LineReply, log: string[]): WorkerLike {
  const w: WorkerLike = {
    onmessage: null,
    postMessage(m) {
      log.push(m.key);
      setTimeout(() => {
        w.onmessage?.({ data: { key: m.key, kind: 'progress', f: 0.5 } });
        w.onmessage?.({ data: compute(m) });
      }, 0);
    },
  };
  return w;
}
const fakeLap = (t: number) => ({ lapTime: t }) as unknown as LapResult;
const quick = (r: LineRequest): LineReply => ({ key: r.key, kind: 'done', lap: fakeLap(r.setup.rearWingDeg), startLapTime: 99, accepted: 1, offset: [] });
const flush = () => new Promise((r) => setTimeout(r, 5));

describe('다이나믹 라인 공유 서비스', () => {
  it('같은 서킷·셋업은 실제 계산 결과가 runSetupDynamicLine 직접 호출과 같고, 화면 셋이 같은 결과 객체를 본다', async () => {
    const log: string[] = [];
    const svc = createDynamicLapService(() =>
      fakeWorker((r) => {
        const b = getTrack(r.circuit, true);
        const x = runSetupDynamicLine(b.name, b.source, b.centerline!, r.setup, getWing(), DEFAULT_MODEL);
        return { key: r.key, kind: 'done', lap: x.lap, startLapTime: x.startLapTime, accepted: x.accepted, offset: x.offset };
      }, log),
    );
    // 셋업·분석·레이스 화면이 같은 조합을 각각 요청
    svc.request('monaco', DEFAULT_SETUP);
    svc.request('monaco', { ...DEFAULT_SETUP });
    svc.request('monaco', DEFAULT_SETUP);
    while (svc.status('monaco', DEFAULT_SETUP).kind === 'pending') await flush();
    const st = svc.status('monaco', DEFAULT_SETUP);
    expect(st.kind).toBe('done');
    expect(svc.computeCount).toBe(1);
    const b = getTrack('monaco', true);
    const direct = runSetupDynamicLine(b.name, b.source, b.centerline!, DEFAULT_SETUP, getWing(), DEFAULT_MODEL);
    if (st.kind === 'done') {
      expect(st.result.lap.lapTime).toBeCloseTo(direct.lap.lapTime, 9);
      expect(st.result.startLapTime).toBeCloseTo(direct.startLapTime, 9);
      const again = svc.status('monaco', { ...DEFAULT_SETUP });
      expect(again.kind === 'done' && again.result).toBe(st.result);
    }
  }, 60_000);

  it('저장된 결과는 다시 계산하지 않는다 (캐시 재사용)', async () => {
    const log: string[] = [];
    const svc = createDynamicLapService(() => fakeWorker(quick, log));
    svc.request('monza', DEFAULT_SETUP);
    await flush();
    svc.request('monza', DEFAULT_SETUP);
    svc.request('monza', { ...DEFAULT_SETUP });
    await flush();
    expect(log).toEqual([dynKey('monza', DEFAULT_SETUP)]);
  });

  it('서킷·셋업이 바뀌면 다른 키로 따로 계산·저장한다', async () => {
    const log: string[] = [];
    const svc = createDynamicLapService(() => fakeWorker(quick, log));
    const s2 = { ...DEFAULT_SETUP, rearWingDeg: 5 };
    svc.request('monza', DEFAULT_SETUP);
    svc.request('monaco', DEFAULT_SETUP);
    svc.request('monza', s2);
    for (let i = 0; i < 5; i++) await flush();
    expect(new Set(log).size).toBe(3);
    const a = svc.status('monza', s2);
    const b = svc.status('monza', DEFAULT_SETUP);
    expect(a.kind === 'done' && a.result.lap.lapTime).toBe(5);
    expect(b.kind === 'done' && b.result.lap.lapTime).toBe(DEFAULT_SETUP.rearWingDeg);
    expect(svc.status('monaco', DEFAULT_SETUP).kind).toBe('done');
  });

  it('요청은 즉시 돌아오고(화면 안 멈춤) 워커는 하나, 기다리는 요청은 가장 최근 것부터', async () => {
    const log: string[] = [];
    let spawns = 0;
    const svc = createDynamicLapService(() => (spawns++, fakeWorker(quick, log)));
    const t0 = performance.now();
    for (let w = 1; w <= 4; w++) svc.request('monza', { ...DEFAULT_SETUP, rearWingDeg: w });
    expect(performance.now() - t0).toBeLessThan(50);
    expect(svc.status('monza', { ...DEFAULT_SETUP, rearWingDeg: 3 }).kind).toBe('pending');
    for (let i = 0; i < 8; i++) await flush();
    expect(spawns).toBe(1);
    expect(log.map((k) => k.split('|')[3])).toEqual(['1', '4', '3', '2']);
  });

  it('오류는 저장하고 같은 조합을 다시 보내지 않는다', async () => {
    const log: string[] = [];
    const svc = createDynamicLapService(() => fakeWorker((r) => ({ key: r.key, kind: 'error', message: 'x' }), log));
    svc.request('monza', DEFAULT_SETUP);
    await flush();
    svc.request('monza', DEFAULT_SETUP);
    expect(svc.status('monza', DEFAULT_SETUP)).toEqual({ kind: 'error', message: 'x' });
    expect(log.length).toBe(1);
  });
});
