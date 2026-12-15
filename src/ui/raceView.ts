/**
 * 4단계 레이스 3D 화면
 *  - 서킷을 고르면 트랙 3D 모델과 차를 불러와 레이싱 라인 위에 차를 놓는다.
 *  - 재생: 기본 셋업으로 계산한 플라잉 랩 결과를 한 번만 계산해 두고, 시간으로 찾아(src/race/playback.ts) 차를 옮긴다.
 *    프레임마다 물리 계산을 다시 하지 않는다.
 *  - 재생 중일 때만 requestAnimationFrame 루프를 돌리고, 일시정지·랩 끝·탭 숨김·브라우저 창 숨김이면 멈춘다.
 *  - 셋업: 셋업 화면의 현재 설정(src/app/setupState.ts)을 받아 차 자세와 랩 결과에 쓴다.
 *    셋업 화면을 열지 않았으면 기본 셋업. 랩 결과는 서킷·셋업 조합마다 저장해 다시 계산하지 않는다.
 *    재생 중 셋업이 바뀌면 같은 랩 진행률(거리 비율) 위치에서 새 랩 결과로 이어서 재생한다.
 *  - 주행선: 기본은 셋업별 근사 최소 시간 라인(다이나믹 레이싱 라인, src/physics/lineOpt.ts).
 *    계산이 수 초 걸려 웹 워커(src/race/lineWorker.ts)에서 하고, 끝날 때까지는 고정 근사 레이싱 라인으로 보여 준다.
 *    워커·결과 저장소는 셋업·분석 화면과 함께 쓴다(src/app/dynamicLaps.ts) — 세 화면 모두 이 라인이 기본 기준.
 */
import { RaceMap } from './raceMap';
import { getTrack, getWing } from '../app/data';
import { CIRCUITS, type CircuitId } from '../physics/circuits';
import type { LapResult } from '../physics/lapsim';
import type { AeroSetup } from '../physics/aero';
import { DEFAULT_MODEL, runSetup } from '../physics/model';
import { getSharedSetup, lapCacheKey, setSharedSetup, subscribeSetup } from '../app/setupState';
import { lapDuration, sampleLap, timeAtDistance } from '../race/playback';
import { advanceTime } from '../race/timing';
import { dynKey, getDynamicLaps } from '../app/dynamicLaps';
import type { CameraView, RaceViewer } from './raceViewer';
import { EngineSound } from '../race/engineSound';

/** 재생 속도 배율 선택지 (가정값: 천천히 보기 ~ 빨리 훑기) */
const SPEEDS = [0.25, 0.5, 1, 2, 4, 8];
/** 진행 슬라이더 눈금 수 (가정값) */
const SLIDER_STEPS = 1000;

export function mountRace(root: HTMLElement): void {
  root.innerHTML = `
    <section class="race">
      <div class="race-head">
        <div class="seg" role="tablist" aria-label="서킷">
          <button class="seg-btn active" data-race-circuit="monza">${CIRCUITS.monza.name}</button>
          <button class="seg-btn" data-race-circuit="monaco">${CIRCUITS.monaco.name}</button>
        </div>
        <div class="seg" role="tablist" aria-label="주행선">
          <button class="seg-btn active" data-race-line="dynamic" title="셋업마다 그립을 다 쓰는 곳의 곡률을 더 줄인 근사 최소 시간 선">셋업별 최소 시간 라인</button>
          <button class="seg-btn" data-race-line="fixed" title="한 바퀴 곡률 제곱 합을 줄인 고정 선 (비교용)">고정 근사 라인</button>
        </div>
      </div>
      <p class="muted race-linetext" id="race-line"></p>
      <div class="stage" id="race-stage">
        <div class="viewer" id="race-viewer"><div class="muted viewer-msg" id="race-msg">3D 모델 불러오는 중…</div><canvas id="race-map" class="minimap" aria-label="서킷 미니맵"></canvas>
          <div class="hud" aria-live="off"><b id="race-hud-speed">0</b><small>km/h</small><span id="race-hud-time">0.00 / 0.00 s</span></div>
        </div>
        <div class="bar" role="toolbar" aria-label="재생 조작">
          <button class="bar-btn primary" id="race-play" disabled title="재생 / 일시정지 (스페이스)">▶ 재생</button>
          <button class="bar-btn" id="race-reset" disabled title="처음으로">⏮</button>
          <input type="range" class="bar-seek" id="race-seek" min="0" max="${SLIDER_STEPS}" step="1" value="0" disabled aria-label="랩 진행" />
          <label class="bar-field" title="재생 속도">배속
            <select id="race-speed">${SPEEDS.map((x) => `<option value="${x}"${x === 1 ? ' selected' : ''}>×${x}</option>`).join('')}</select>
          </label>
          <div class="bar-group" role="group" aria-label="카메라">
            <button class="bar-btn active" data-race-view="chase" title="차 뒤에서">뒤</button>
            <button class="bar-btn" data-race-view="side" title="옆에서">옆</button>
            <button class="bar-btn" data-race-view="top" title="위에서">위</button>
          </div>
          <label class="bar-field" title="효과음 끄기"><input type="checkbox" id="race-mute" /> 소리 끄기</label>
          <input type="range" class="bar-vol" id="race-vol" min="0" max="100" step="1" value="50" aria-label="음량" title="음량" />
          <button class="bar-btn" id="race-fs" title="전체 화면 (F)">⛶ 전체 화면</button>
        </div>
      </div>
      <p id="race-stat" class="race-stat"></p>
      <details class="more">
        <summary>도움말·보조 정보</summary>
        <p class="muted">조작: 스페이스 = 재생/일시정지, F = 전체 화면 (입력 칸에 커서가 있으면 동작하지 않음). 마우스 오른쪽 버튼을 누른 채 끌면 차 둘레를 돌려 보고, 휠로 확대·축소합니다 (카메라 버튼을 누르면 자동 카메라로 돌아감). 터치: 한 손가락 회전, 두 손가락 확대·축소.</p>
        <p class="muted">소리는 재생 버튼을 누른 뒤에만 나옵니다: 속도에 따라 바뀌는 합성 엔진음 + 서킷별 실제 온보드 녹음 (사용자 제공, 랩 진행에 대략 맞춰 재생하며 시뮬레이션 속도와 정확히 일치하지 않음. 배속이 커서 녹음 재생 속도가 2.5배를 넘으면 녹음은 꺼짐).</p>
        <p class="muted">오른쪽 위 미니맵: 흰 선 = 지금 주행선, 화살표 = 차 위치·진행 방향, 차 앞 400 m 를 실시간 색으로 표시 (가이드와 같은 규칙).</p>
        <label class="muted" style="display:block"><input type="checkbox" id="race-guide" checked /> 주행 가이드 표시
          (차 앞 도로의 띠, 지금 주행선을 따라감 · 실시간 색: <span style="color:#34d17a">■</span> 지금 속도로 통과 가능
          <span style="color:#f5b524">■</span> 감속 준비·리프트 오프 <span style="color:#e5484d">■</span> 지금 제동 필요 —
          지금 속도에서 그 자리 한계 속도(랩 계산 속도)까지 줄이는 데 필요한 감속도를 이 랩의 최대 감속도와 비교, 빨리 달릴수록 빨강이 더 멀리서부터 나옴. 기준 75 % 는 가정값)</label>
        <p class="muted" id="race-info"></p>
        <div class="note"><span id="race-setup"></span>
          셋업 화면에서 값을 바꾸면 차 자세와 랩 결과가 함께 바뀝니다 (셋업 화면을 열지 않았으면 기본 셋업, 가정값).
          차 위치·속도는 물리 계산 결과를 시간으로 보간하고, 높이는 트랙 3D 모델의 도로 표면에 맞춥니다.
          바퀴는 주행선 거리 ÷ 반지름(차 모델 값)만큼 돌립니다.
          셋업별 최소 시간 라인은 그립을 다 쓰는 곳(코너·제동)의 곡률을 더 줄이도록 선을 고쳐 가며 랩타임이 짧아질 때만 받아들인 근사선입니다
          (정확한 최적해 아님, 연석 미사용, 가장자리 여유 1.25 m 가정값).
          셋업·분석·레이스 화면 모두 셋업별 최소 시간 라인 랩타임을 기본으로 씁니다 (고정 근사 라인은 비교용).</div>
      </details>
    </section>
  `;

  const $ = <T extends HTMLElement>(id: string) => root.querySelector<T>(`#${id}`)!;
  const raceMap: { map: RaceMap; lapRef: LapResult | null } = { map: new RaceMap($<HTMLCanvasElement>('race-map')), lapRef: null };
  const playBtn = $<HTMLButtonElement>('race-play');
  const resetBtn = $<HTMLButtonElement>('race-reset');
  const speedSel = $<HTMLSelectElement>('race-speed');
  const seek = $<HTMLInputElement>('race-seek');

  let circuit: CircuitId = 'monza';
  /** 효과음 (src/race/engineSound.ts) */
  const sound = new EngineSound();
  let viewer: RaceViewer | null = null;
  const laps = new Map<string, LapResult>();
  let setup: AeroSetup = getSharedSetup();
  /** 탭이 숨겨진 동안 셋업이 바뀌었는지 (다시 보일 때 적용) */
  let setupPending = false;
  let lap: LapResult | null = null;
  let time = 0;
  let playing = false;
  let raf = 0;
  let last = 0;
  /** 루프가 돈 횟수 (검증용) */
  let ticks = 0;
  type LineMode = 'dynamic' | 'fixed';
  let lineMode: LineMode = 'dynamic';
  /** 셋업별 최소 시간 라인: 세 화면이 함께 쓰는 워커·저장소 (src/app/dynamicLaps.ts) */
  const dynLaps = getDynamicLaps();
  let lineError = '';

  const lapFor = (id: CircuitId, s: AeroSetup): LapResult => {
    const key = lapCacheKey(id, s);
    let r = laps.get(key);
    if (!r) {
      r = runSetup(getTrack(id, true), s, getWing(), DEFAULT_MODEL).lap;
      laps.set(key, r);
    }
    return r;
  };

  const setupText = (): void => {
    const fixed = laps.get(lapCacheKey(circuit, setup));
    const st = dynLaps.status(circuit, setup);
    const dyn = st.kind === 'done' ? st.result : undefined;
    const lineProgress = st.kind === 'pending' ? st.progress : 0;
    $('race-setup').innerHTML =
      `현재 셋업: 프런트 ${setup.frontWingDeg}° · 리어 ${setup.rearWingDeg}° · 디퓨저 ${setup.diffuserDeg}° · 차고 ${setup.rideHeightMm} mm → 플라잉 랩 ` +
      (fixed ? `고정 근사 라인 <b>${lapDuration(fixed).toFixed(2)} s</b>` : '') +
      (dyn ? ` · 셋업별 최소 시간 라인 <b>${lapDuration(dyn.lap).toFixed(2)} s</b>` : '') +
      '.';
    const using = lap && dyn && lap === dyn.lap ? 'dynamic' : 'fixed';
    $('race-line').textContent =
      lineMode === 'fixed'
        ? '주행선: 고정 근사 라인'
        : lineError
          ? `셋업별 최소 시간 라인을 계산하지 못해 고정 근사 라인으로 보여 줍니다: ${lineError}`
          : using === 'dynamic'
            ? `주행선: 셋업별 최소 시간 라인 (고정 라인보다 ${(dyn!.startLapTime - lapDuration(dyn!.lap)).toFixed(2)} s 빠름, 선 고치기 ${dyn!.accepted}번 받아들임)`
            : `셋업별 최소 시간 라인 계산 중… ${(lineProgress * 100).toFixed(0)} % (그동안 고정 근사 라인으로 보여 줍니다)`;
  };

  /** 랩 결과를 바꾼다: 같은 랩 진행률(거리 비율) 위치에서 이어 간다 (재생 중이면 계속 재생) */
  const switchLap = (next: LapResult): void => {
    if (lap === next) return;
    const prog = lap ? sampleLap(lap, time).progress : 0;
    lap = next;
    time = timeAtDistance(next, prog * next.track.length);
    draw();
  };

  dynLaps.subscribe((key) => {
    if (key !== dynKey(circuit, setup)) return;
    const st = dynLaps.status(circuit, setup);
    if (st.kind === 'error') lineError = st.message;
    if (st.kind !== 'pending' && lap) refreshLap();
    else setupText();
  });

  /** 지금 서킷·셋업·주행선 방식에 맞는 랩 결과로 바꾼다 */
  const refreshLap = (): void => {
    const fixed = lapFor(circuit, setup);
    if (lineMode === 'fixed') switchLap(fixed);
    else {
      const st = dynLaps.status(circuit, setup);
      if (st.kind === 'done') switchLap(st.result.lap);
      else {
        switchLap(fixed);
        if (st.kind === 'error') lineError = st.message;
        else dynLaps.request(circuit, setup);
      }
    }
    setupText();
  };

  /** 셋업을 바꾼다: 차 자세, 랩 결과를 바꾼다 */
  const applySetup = (s: AeroSetup): void => {
    setup = s;
    setupPending = false;
    lineError = '';
    viewer?.setSetup(s);
    if (lap) refreshLap();
    else setupText();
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
  const draw = (followDt?: number): void => {
    if (!viewer || !lap) return;
    const sm = sampleLap(lap, time);
    time = sm.time;
    viewer.updateGuide(lap, sm.distance);
    if (raceMap.lapRef !== lap) {
      raceMap.map.setLap(lap);
      raceMap.lapRef = lap;
    }
    raceMap.map.draw(sm.distance);
    viewer.showSample(sm, followDt);
    if (playing) {
      sound.setSpeed(sm.v, lap.maxSpeed);
      sound.syncOnboard(sm.progress, Number(speedSel.value), lapDuration(lap));
    }
    const T = lapDuration(lap);
    $('race-stat').textContent =
      `${CIRCUITS[circuit].name} · 시간 ${sm.time.toFixed(2)} s / ${T.toFixed(2)} s · ` +
      `속도 ${(sm.v * 3.6).toFixed(0)} km/h · 랩 진행 ${(sm.progress * 100).toFixed(1)} %`;
    $('race-hud-speed').textContent = (sm.v * 3.6).toFixed(0);
    $('race-hud-time').textContent = `${sm.time.toFixed(2)} / ${T.toFixed(2)} s`;
    if (document.activeElement !== seek) seek.value = String(Math.round((sm.time / T) * SLIDER_STEPS));
    info();
  };

  const stopLoop = (): void => {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  };
  const setPlaying = (on: boolean): void => {
    playing = on;
    sound.setRunning(on);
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
    const wall = (now - last) / 1000;
    last = now;
    time = advanceTime(time, wall, Number(speedSel.value), lapDuration(lap));
    const end = time >= lapDuration(lap);
    draw(Math.max(wall, 0));
    if (end) setPlaying(false); // 한 바퀴 끝에서 멈춘다 (반복하지 않음)
    else raf = requestAnimationFrame(tick);
  };

  const show = async (id: CircuitId): Promise<void> => {
    circuit = id;
    sound.setOnboard(`${import.meta.env.BASE_URL}audio/onboard_${id}.mp3`); // 서킷별 온보드 녹음 (docs/audio.md)
    setPlaying(false);
    root.querySelectorAll<HTMLButtonElement>('[data-race-circuit]').forEach((b) => b.classList.toggle('active', b.dataset.raceCircuit === id));
    if (!viewer) return;
    $('race-msg').style.display = '';
    $('race-msg').textContent = '서킷 3D 모델 불러오는 중…';
    await viewer.showTrack(id);
    lap = null;
    lineError = '';
    refreshLap();
    time = 0;
    draw();
    $('race-msg').style.display = 'none';
    [playBtn, resetBtn, seek].forEach((e) => (e.disabled = false));
  };

  root.querySelectorAll<HTMLButtonElement>('[data-race-circuit]').forEach((b) =>
    b.addEventListener('click', () => void show(b.dataset.raceCircuit as CircuitId)),
  );
  root.querySelectorAll<HTMLButtonElement>('[data-race-view]').forEach((b) =>
    b.addEventListener('click', () => {
      viewer?.selectView(b.dataset.raceView as CameraView);
      root.querySelectorAll('[data-race-view]').forEach((x) => x.classList.toggle('active', x === b));
    }),
  );
  root.querySelectorAll<HTMLButtonElement>('[data-race-line]').forEach((b) =>
    b.addEventListener('click', () => {
      lineMode = b.dataset.raceLine as LineMode;
      root.querySelectorAll('[data-race-line]').forEach((x) => x.classList.toggle('active', x === b));
      lineError = '';
      if (lap) refreshLap();
    }),
  );
  $<HTMLInputElement>('race-guide').addEventListener('change', (e) => {
    viewer?.setGuide((e.target as HTMLInputElement).checked);
    draw();
  });
  playBtn.addEventListener('click', () => {
    sound.unlock(); // 첫 사용자 입력 안에서만 오디오를 만든다 (자동 재생 정책)
    sound.click(playing ? 'pause' : 'play');
    setPlaying(!playing);
  });
  // 전체 화면: Fullscreen API, 거부·미지원(예: iPhone Safari)이면 창 안에서 화면을 꽉 채우는 확대 보기로 대신한다
  const stage = $('race-stage');
  const fsBtn = $<HTMLButtonElement>('race-fs');
  const isFs = (): boolean => document.fullscreenElement === stage || stage.classList.contains('pseudo-fs');
  const syncFs = (): void => {
    const on = isFs();
    stage.classList.toggle('is-fs', on);
    fsBtn.textContent = on ? '✕ 전체 화면 끝내기' : '⛶ 전체 화면';
    document.body.classList.toggle('no-scroll', stage.classList.contains('pseudo-fs'));
  };
  const toggleFs = async (): Promise<void> => {
    if (isFs()) {
      if (document.fullscreenElement) await document.exitFullscreen().catch(() => undefined);
      stage.classList.remove('pseudo-fs');
    } else if (stage.requestFullscreen && document.fullscreenEnabled) {
      try {
        await stage.requestFullscreen();
      } catch {
        stage.classList.add('pseudo-fs');
      }
    } else stage.classList.add('pseudo-fs');
    syncFs();
  };
  fsBtn.addEventListener('click', () => void toggleFs());
  document.addEventListener('fullscreenchange', syncFs);
  // 단축키 (레이스 탭이 보일 때만): 스페이스 = 재생/일시정지, F = 전체 화면, Esc = 확대 보기 끝내기
  document.addEventListener('keydown', (e) => {
    if (root.hidden || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target as HTMLElement | null;
    if (t && /^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(t.tagName)) return; // 입력·버튼에 포커스가 있으면 브라우저 기본 동작에 맡김
    if (e.code === 'Space' && !playBtn.disabled) {
      e.preventDefault();
      playBtn.click();
    } else if (e.code === 'KeyF') {
      e.preventDefault();
      void toggleFs();
    } else if (e.code === 'Escape' && stage.classList.contains('pseudo-fs')) {
      stage.classList.remove('pseudo-fs');
      syncFs();
    }
  });
  $<HTMLInputElement>('race-mute').addEventListener('change', (e) => sound.setMuted((e.target as HTMLInputElement).checked));
  $<HTMLInputElement>('race-vol').addEventListener('input', (e) => sound.setVolume(Number((e.target as HTMLInputElement).value) / 100));
  resetBtn.addEventListener('click', () => {
    time = 0;
    draw();
  });
  seek.addEventListener('input', () => {
    if (!lap) return;
    time = (Number(seek.value) / SLIDER_STEPS) * lapDuration(lap);
    draw();
  });

  // 탭이 숨겨지거나(main.ts 가 hidden 을 붙임) 브라우저 창이 숨겨지면 재생을 멈춘다
  new MutationObserver(() => {
    if (root.hidden && playing) setPlaying(false);
    if (root.hidden && isFs()) void toggleFs(); // 다른 탭으로 가면 전체 화면을 끝낸다
    if (!root.hidden && setupPending) applySetup(getSharedSetup());
  }).observe(root, { attributes: true, attributeFilter: ['hidden'] });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && playing) setPlaying(false);
  });

  // 셋업 화면에서 값이 바뀌면: 보이는 중이면 바로, 숨겨져 있으면 다시 보일 때 적용 (숨겨진 동안 랩 계산을 하지 않음)
  subscribeSetup((s) => {
    if (root.hidden) setupPending = true;
    else applySetup(s);
  });

  // 3D 는 무거우므로 이 탭을 처음 열 때만 불러온다
  import('./raceViewer')
    .then(async ({ RaceViewer }) => {
      const v = new RaceViewer($('race-viewer'));
      setup = getSharedSetup();
      await v.loadCar(setup);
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
            draw();
            return lap ? sampleLap(lap, time) : null;
          },
          sound: () => sound.state,
          state: () => ({
            playing,
            time,
            ticks,
            frames: v.frames,
            loop: raf !== 0,
            camera: v.cameraCandidate,
            wheels: v.wheelCount,
            lapTime: lap ? lapDuration(lap) : 0,
            setup,
            cachedLaps: laps.size,
            dynComputes: dynLaps.computeCount,
            lineMode,
            usingDynamic: (() => { const st = dynLaps.status(circuit, setup); return !!lap && st.kind === 'done' && st.result.lap === lap; })(),
            lineText: $('race-line').textContent,
            distance: lap ? sampleLap(lap, time).distance : 0,
            progress: lap ? sampleLap(lap, time).progress : 0,
          }),
          pose: () => v.poseReport(),
          // 셋업 화면에서 값을 바꾼 것과 같은 효과 (레이스 탭이 보이는 채로 바꾸는 경우 검증)
          setSetup: (x: AeroSetup) => setSharedSetup(x),
          gaps: () => v.measureGaps(),
          body: () => v.bodyGap(),
          guide: () => v.guideClearance(),
          susp: () => v.suspensionTravel(),
          free: () => v.freeCamera,
          cam: () => v.cameraState(),
          lifted: () => v.liftedDecals,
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
