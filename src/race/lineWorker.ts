/**
 * 셋업별 근사 최소 시간 주행선(다이나믹 레이싱 라인)을 화면을 멈추지 않게 따로 계산하는 웹 워커.
 * 몬차는 한 셋업에 수 초 걸린다 (src/physics/lineOpt.ts, 헤드리스 측정 약 3~5 s).
 */
import { getTrack, getWing } from '../app/data';
import type { AeroSetup } from '../physics/aero';
import type { CircuitId } from '../physics/circuits';
import { runSetupDynamicLine } from '../physics/lineOpt';
import { DEFAULT_MODEL } from '../physics/model';

export interface LineRequest {
  key: string;
  circuit: CircuitId;
  setup: AeroSetup;
}
export type LineReply =
  | { key: string; kind: 'progress'; f: number }
  | { key: string; kind: 'done'; lap: import('../physics/lapsim').LapResult; startLapTime: number; accepted: number; offset: number[] }
  | { key: string; kind: 'error'; message: string };

self.onmessage = (e: MessageEvent<LineRequest>) => {
  const { key, circuit, setup } = e.data;
  const post = (m: LineReply) => (self as unknown as Worker).postMessage(m);
  try {
    const base = getTrack(circuit, true);
    if (!base.centerline) throw new Error('중심선 데이터가 없습니다');
    const r = runSetupDynamicLine(base.name, base.source, base.centerline, setup, getWing(), DEFAULT_MODEL, {
      onProgress: (f) => post({ key, kind: 'progress', f }),
    });
    post({ key, kind: 'done', lap: r.lap, startLapTime: r.startLapTime, accepted: r.accepted, offset: r.offset });
  } catch (err) {
    post({ key, kind: 'error', message: (err as Error).message });
  }
};
