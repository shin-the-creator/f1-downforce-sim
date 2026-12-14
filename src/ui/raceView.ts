/**
 * 4단계 레이스 3D 화면 — 첫 단계
 *  - 서킷을 고르면 트랙 3D 모델과 차를 불러와, 레이싱 라인의 출발점에 정지한 차를 보여 준다.
 *  - 차 자세(윙·디퓨저·차고)는 기본 셋업(DEFAULT_SETUP). 셋업 화면과의 연동과 주행 재생은 다음 단계.
 */
import { getTrack } from '../app/data';
import { CIRCUITS, type CircuitId } from '../physics/circuits';
import { DEFAULT_SETUP } from '../physics/model';
import type { CameraView, RaceViewer } from './raceViewer';

export function mountRace(root: HTMLElement): void {
  const s = DEFAULT_SETUP;
  root.innerHTML = `
    <section class="card">
      <h2>레이스 3D <span class="sub">4단계 · 첫 단계: 출발점에 정지한 차 (주행 재생은 다음 단계)</span></h2>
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
      <p class="muted" id="race-info" style="margin:10px 0 0"></p>
      <div class="note">차 자세: <b>기본 셋업</b> (프런트 ${s.frontWingDeg}° · 리어 ${s.rearWingDeg}° · 디퓨저 ${s.diffuserDeg}° · 차고 ${s.rideHeightMm} mm, 가정값).
        셋업 화면에서 바꾼 값은 아직 여기에 반영되지 않습니다.
        차 위치는 물리 계산의 레이싱 라인, 높이는 트랙 3D 모델의 도로 표면에 맞춥니다.</div>
    </section>
  `;
  const $ = <T extends HTMLElement>(id: string) => root.querySelector<T>(`#${id}`)!;
  let circuit: CircuitId = 'monza';
  let viewer: RaceViewer | null = null;

  const info = (): void => {
    const p = viewer?.placement;
    if (!p) return;
    const deg = (((p.yaw * 180) / Math.PI) % 360 + 360) % 360;
    $('race-info').textContent =
      `${CIRCUITS[circuit].name} 출발점 · 진행 방향 ${deg.toFixed(1)}° (동쪽 0°, 반시계 +) · ` +
      `도로 높이 ${((p.groundFront + p.groundRear) / 2).toFixed(2)} m · 앞뒤 기울기 ${((p.pitch * 180) / Math.PI).toFixed(2)}°` +
      (p.fromRoad ? '' : ' · 도로 표면을 못 찾아 물리 고도 값을 씀');
  };

  const show = async (id: CircuitId): Promise<void> => {
    circuit = id;
    root.querySelectorAll<HTMLButtonElement>('[data-race-circuit]').forEach((b) => b.classList.toggle('active', b.dataset.raceCircuit === id));
    if (!viewer) return;
    $('race-msg').style.display = '';
    $('race-msg').textContent = '서킷 3D 모델 불러오는 중…';
    await viewer.showTrack(id);
    viewer.placeAt(getTrack(id, true), 0);
    $('race-msg').style.display = 'none';
    info();
  };

  root.querySelectorAll<HTMLButtonElement>('[data-race-circuit]').forEach((b) =>
    b.addEventListener('click', () => void show(b.dataset.raceCircuit as CircuitId)),
  );
  root.querySelectorAll<HTMLButtonElement>('[data-race-view]').forEach((b) =>
    b.addEventListener('click', () => viewer?.setView(b.dataset.raceView as CameraView)),
  );

  // 3D 는 무거우므로 이 탭을 처음 열 때만 불러온다
  import('./raceViewer')
    .then(async ({ RaceViewer }) => {
      const v = new RaceViewer($('race-viewer'));
      await v.loadCar(DEFAULT_SETUP);
      viewer = v;
      // 화면 검증용 (주소에 ?verify 가 있을 때만): 다른 점에 차 놓기·도로 간격 재기
      if (new URLSearchParams(location.search).has('verify')) {
        (window as unknown as Record<string, unknown>).__race = {
          placeAt: (i: number) => {
            const p = v.placeAt(getTrack(circuit, true), i);
            info();
            return p;
          },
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
