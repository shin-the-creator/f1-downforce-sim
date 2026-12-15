/**
 * 셋업별 근사 최소 시간 라인(다이나믹 레이싱 라인) 랩 결과를 셋업·분석·레이스 화면이 함께 쓰는 서비스.
 *  - 웹 워커 하나(src/race/lineWorker.ts)에서 차례로 계산한다 → 화면(메인 스레드)이 멈추지 않는다.
 *  - 결과는 서킷·셋업(lapCacheKey) 별로 저장해 같은 조합을 다시 계산하지 않는다 (세 화면 공유).
 *  - 계산 중인 것은 끝까지 계산해 저장하고(버리지 않음), 기다리는 요청은 가장 최근 것부터 계산한다.
 *  - 물리·라인 최적화 계산식은 바꾸지 않는다 (runSetupDynamicLine 그대로).
 *  - 다이나믹 라인은 고도 포함 트랙(getTrack(c, true)) 기준이다.
 */
import type { AeroSetup } from '../physics/aero';
import type { CircuitId } from '../physics/circuits';
import type { LapResult } from '../physics/lapsim';
import type { LineReply, LineRequest } from '../race/lineWorker';
import { lapCacheKey } from './setupState';

export interface DynamicLap {
  lap: LapResult;
  /** 같은 셋업의 고정 근사 라인 랩타임 (s) */
  startLapTime: number;
  accepted: number;
}
export type DynamicStatus =
  | { kind: 'done'; result: DynamicLap }
  | { kind: 'pending'; progress: number }
  | { kind: 'error'; message: string }
  | { kind: 'none' };

/** 워커와 같은 모양 (테스트에서 동기 계산으로 바꿔 끼운다) */
export interface WorkerLike {
  postMessage(m: LineRequest): void;
  onmessage: ((e: { data: LineReply }) => void) | null;
}

export interface DynamicLapService {
  /** 저장된 결과·진행 상태 */
  status(circuit: CircuitId, setup: AeroSetup): DynamicStatus;
  /** 계산을 요청한다 (이미 있거나 계산 중이면 아무것도 안 함) */
  request(circuit: CircuitId, setup: AeroSetup): void;
  /** 진행·완료·오류가 생길 때마다 불린다. 구독 해제 함수를 돌려준다 */
  subscribe(fn: (key: string) => void): () => void;
  /** 검증용: 워커에 보낸 계산 횟수 */
  readonly computeCount: number;
}

export const dynKey = (circuit: CircuitId, s: AeroSetup): string => `dyn|${lapCacheKey(circuit, s)}`;

export function createDynamicLapService(spawn: () => WorkerLike): DynamicLapService {
  const done = new Map<string, DynamicLap>();
  const errors = new Map<string, string>();
  const progress = new Map<string, number>();
  /** 기다리는 요청 (끝이 가장 최근) */
  const queue: LineRequest[] = [];
  const listeners = new Set<(key: string) => void>();
  let worker: WorkerLike | null = null;
  let busy: string | null = null;
  let computeCount = 0;

  const emit = (key: string): void => listeners.forEach((f) => f(key));
  const pump = (): void => {
    if (busy || !queue.length) return;
    const req = queue.pop()!; // 가장 최근 요청부터
    if (!worker) {
      worker = spawn();
      worker.onmessage = (e) => {
        const m = e.data;
        if (m.kind === 'progress') progress.set(m.key, m.f);
        else {
          busy = null;
          progress.delete(m.key);
          if (m.kind === 'done') done.set(m.key, { lap: m.lap, startLapTime: m.startLapTime, accepted: m.accepted });
          else errors.set(m.key, m.message);
        }
        emit(m.key);
        if (!busy) pump();
      };
    }
    busy = req.key;
    progress.set(req.key, 0);
    computeCount++;
    worker.postMessage(req);
  };

  return {
    status(circuit, setup) {
      const key = dynKey(circuit, setup);
      const d = done.get(key);
      if (d) return { kind: 'done', result: d };
      const err = errors.get(key);
      if (err !== undefined) return { kind: 'error', message: err };
      if (progress.has(key) || queue.some((q) => q.key === key)) return { kind: 'pending', progress: progress.get(key) ?? 0 };
      return { kind: 'none' };
    },
    request(circuit, setup) {
      const key = dynKey(circuit, setup);
      if (done.has(key) || errors.has(key) || busy === key) return;
      const i = queue.findIndex((q) => q.key === key);
      if (i >= 0) queue.splice(i, 1);
      queue.push({ key, circuit, setup: { ...setup } });
      pump();
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    get computeCount() {
      return computeCount;
    },
  };
}

let shared: DynamicLapService | null = null;
/** 앱 전체가 함께 쓰는 서비스 (워커 하나) */
export function getDynamicLaps(): DynamicLapService {
  shared ??= createDynamicLapService(
    () => new Worker(new URL('../race/lineWorker.ts', import.meta.url), { type: 'module' }) as unknown as WorkerLike,
  );
  return shared;
}
