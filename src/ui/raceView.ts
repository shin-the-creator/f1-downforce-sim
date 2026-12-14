/**
 * 4단계 레이스 3D 화면
 *  - 서킷을 고르면 트랙 3D 모델과 차를 불러와 레이싱 라인 위에 차를 놓는다.
 *  - 재생: 기본 셋업으로 계산한 플라잉 랩 결과를 한 번만 계산해 두고, 시간으로 찾아(src/race/playback.ts) 차를 옮긴다.
 *    프레임마다 물리 계산을 다시 하지 않는다.
 *  - 재생 중일 때만 requestAnimationFrame 루프를 돌리고, 일시정지·랩 끝·탭 숨김·브라우저 창 숨김이면 멈춘다.
 *  - 차 자세(윙·디퓨저·차고)는 기본 셋업(DEFAULT_SETUP). 셋업 화면과의 연동은 다음 단계.
 */
import { getTrack, getWing } from '../app/data';
import { CIRCUITS, type CircuitId } from '../physics/circuits';
import type { LapResult } from '../physics/lapsim';
import { DEFAULT_MODEL, DEFAULT_SETUP, runSetup } from '../physics/model';
import { lapDuration, sampleLap } from '../race/playback';
import type { CameraView, RaceViewer } from './raceViewer';

/** 재생 속도 배율 선택지 (가정값: 천천히 보기 ~ 빨리 훑기) */
const SPEEDS = [0.25, 0.5, 1, 2, 4, 8];
/** 진행 슬라이더 눈금 수 (가정값) */
const SLIDER_STEPS = 1000;
/** 한 프레임에 넘길 최대 실제 시간 (s, 가정값: 창을 오래 숨겼다 돌아왔을 때 크게 건너뛰지 않게) */
const MAX_FRAME_DT = 0.1;

export function mountRace(root: HTMLElement): void {
  const s = DEFAULT_SETUP;
  root.innerHTML = `
    <section class="card">
      <h2>레이스 3D <span class="sub">4단계 · 기본 셋업 플라잉 랩 재생</span></h2>
      <div class="seg" role="tablist">
        <button class="seg-btn active" data-race-circuit="monza">${CIRCUITS.monza.name}</button>
        <button class="seg-btn" data-race-circuit="monaco">${CIRCUITS.monaco.name}</button>
      </div>
      <div class="chips" style="margin-top:10px">
        <button class="chip" data-race-view="chase">차 뒤에서</button>
        <button class="chip" data-race-view="side">옆에서</button>
        <button class="chip" data-race-view="top">위에서</button>
      </div>
      <div class="viewer" id="race-viewer" style="margin-top:10px"><div class="muted viewer-msg" id="race-msg">3D 모델 불러오는 중…</div></div>
      <div class="chips" style="margin-top:10px;align-items:center">
        <button class="chip" id="race-play" disabled>▶ 재생</button>
        <button class="chip" id="race-reset" disabled>⏮ 처음으로</button>
        <label class="muted">재생 속도
          <select id="race-speed">${SPEEDS.map((x) => `<option value="${x}"${x === 1 ? ' selected' : ''}>×${x}</option>`).join('')}</select>
        </label>
      </div>
      <input type="range" id="race-seek" min="0" max="${SLIDER_STEPS}" step="1" value="0" disabled style="width:100%;margin-top:8px" aria-label="랩 진행" />
      <p id="race-stat" style="margin:6px 0 0;font-variant-numeric:tabular-nums"></p>
      <p class="muted" id="race-info" style="margin:6px 0 0"></p>
      <div class="note">차 자세와 랩 결과: <b>기본 셋업</b> (프런트 ${s.frontWingDeg}° · 리어 ${s.rearWingDeg}° · 디퓨저 ${s.diffuserDeg}° · 차고 ${s.rideHeightMm} mm, 가정값)의 플라잉 랩.
        셋업 화면에서 바꾼 값은 아직 여기에 반영되지 않습니다.
        차 위치·속도는 물리 계산 결과를 시간으로 보간하고, 높이는 트랙 3D 모델의 도로 표면에 맞춥니다.
        바퀴는 레이싱 라인 거리 ÷ 반지름(차 모델 값)만큼 돌립니다.</div>
    </section>
  `;
  const $ = <T extends HTMLElement>(id: string) => root.querySelector<T>(`#${id}`)!;
  const playBtn = $<HTMLButtonElement>('race-play');
  const resetBtn = $<HTMLButtonElement>('race-reset');
  const speedSel = $<HTMLSelectElement>('race-speed');
  const seek = $<HTMLInputElement>('race-seek');

  let circuit: CircuitId = 'monza';
  let viewer: RaceViewer | null = null;
  const laps = new Map<CircuitId, LapResult>();
  let lap: LapResult | null = null;
  let time = 0;
  let playing = false;
  let raf = 0;
  let last = 0;
  /** 루프가 돈 횟수 (검증용) */
  let ticks = 0;

  const lapFor = (id: CircuitId): LapResult => {
    let r = laps.get(id);
    if (!r) {
      r = runSetup(getTrack(id, true), DEFAULT_SETUP, getWing(), DEFAULT_MODEL).lap;
      laps.set(id, r);
    }
    return r;
  };

  const info = (): void => {
    const p = viewer?.placement;
    if (!p) return;
    const deg = (((p.yaw * 180) / Math.PI) % 360 + 360) % 360;
    $('race-info').textContent =
      `진행 방향 ${deg.toFixed(1)}° (동쪽 0°, 반시계 +) · ` +
      `도로 높이 ${((p.groundFront + p.groundRear) / 2).toFixed(2)} m · 앞뒤 기울기 ${((p.pitch * 180) / Math.PI).toFixed(2)}°` +
      (p.fromRoad ? '' : ' · 도로 표면을 못 찾아 물리 고도 값을 씀');
  };

  /** 지금 시간으로 차·글자·슬라이더를 맞춘다 */
  const draw = (follow: boolean): void => {
    if (!viewer || !lap) return;
    const sm = sampleLap(lap, time);
    time = sm.time;
    viewer.showSample(sm, follow);
    const T = lapDuration(lap);
    $('race-stat').textContent =
      `${CIRCUITS[circuit].name} · 시간 ${sm.time.toFixed(2)} s / ${T.toFixed(2)} s · ` +
      `속도 ${(sm.v * 3.6).toFixed(0)} km/h · 랩 진행 ${(sm.progress * 100).toFixed(1)} %`;
    if (document.activeElement !== seek) seek.value = String(Math.round((sm.time / T) * SLIDER_STEPS));
    info();
  };

  const stopLoop = (): void => {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  };
  const setPlaying = (on: boolean): void => {
    playing = on;
    playBtn.textContent = on ? '⏸ 일시정지' : '▶ 재생';
    if (!on) return stopLoop();
    if (lap && time >= lapDuration(lap)) time = 0; // 끝에서 다시 누르면 처음부터
    last = performance.now();
    if (!raf) raf = requestAnimationFrame(tick);
  };
  const tick = (now: number): void => {
    raf = 0;
    if (!playing || !lap) return;
    ticks++;
    const dt = Math.max(0, Math.min((now - last) / 1000, MAX_FRAME_DT));
    last = now;
    time += dt * Number(speedSel.value);
    const end = time >= lapDuration(lap);
    draw(true);
    if (end) setPlaying(false); // 한 바퀴 끝에서 멈춘다 (반복하지 않음)
    else raf = requestAnimationFrame(tick);
  };

  const show = async (id: CircuitId): Promise<void> => {
    circuit = id;
    setPlaying(false);
    root.querySelectorAll<HTMLButtonElement>('[data-race-circuit]').forEach((b) => b.classList.toggle('active', b.dataset.raceCircuit === id));
    if (!viewer) return;
    $('race-msg').style.display = '';
    $('race-msg').textContent = '서킷 3D 모델 불러오는 중…';
    await viewer.showTrack(id);
    lap = lapFor(id);
    time = 0;
    draw(false);
    $('race-msg').style.display = 'none';
    [playBtn, resetBtn, seek].forEach((e) => (e.disabled = false));
  };

  root.querySelectorAll<HTMLButtonElement>('[data-race-circuit]').forEach((b) =>
    b.addEventListener('click', () => void show(b.dataset.raceCircuit as CircuitId)),
  );
  root.querySelectorAll<HTMLButtonElement>('[data-race-view]').forEach((b) =>
    b.addEventListener('click', () => viewer?.setView(b.dataset.raceView as CameraView)),
  );
  playBtn.addEventListener('click', () => setPlaying(!playing));
  resetBtn.addEventListener('click', () => {
    time = 0;
    draw(false);
  });
  seek.addEventListener('input', () => {
    if (!lap) return;
    time = (Number(seek.value) / SLIDER_STEPS) * lapDuration(lap);
    draw(false);
  });

  // 탭이 숨겨지거나(main.ts 가 hidden 을 붙임) 브라우저 창이 숨겨지면 재생을 멈춘다
  new MutationObserver(() => {
    if (root.hidden && playing) setPlaying(false);
  }).observe(root, { attributes: true, attributeFilter: ['hidden'] });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && playing) setPlaying(false);
  });

  // 3D 는 무거우므로 이 탭을 처음 열 때만 불러온다
  import('./raceViewer')
    .then(async ({ RaceViewer }) => {
      const v = new RaceViewer($('race-viewer'));
      await v.loadCar(DEFAULT_SETUP);
      viewer = v;
      // 화면 검증용 (주소에 ?verify 가 있을 때만)
      if (new URLSearchParams(location.search).has('verify')) {
        (window as unknown as Record<string, unknown>).__race = {
          placeAt: (i: number) => {
            const p = v.placeAt(getTrack(circuit, true), i);
            info();
            return p;
          },
          seekTime: (t: number) => {
            time = t;
            draw(false);
            return lap ? sampleLap(lap, time) : null;
          },
          state: () => ({
            playing,
            time,
            ticks,
            frames: v.frames,
            loop: raf !== 0,
            camera: v.cameraCandidate,
            wheels: v.wheelCount,
            lapTime: lap ? lapDuration(lap) : 0,
          }),
          gaps: () => v.measureGaps(),
          view: (x: CameraView) => v.setView(x),
          track: () => getTrack(circuit, true),
        };
      }
      await show(circuit);
    })
    .catch((e) => {
      $('race-msg').style.display = '';
      $('race-msg').textContent = `3D 모델을 불러오지 못했습니다: ${(e as Error).message}`;
    });
}
