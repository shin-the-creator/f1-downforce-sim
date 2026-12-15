/**
 * 셋업 화면 (3단계): 서킷을 고르고 윙·디퓨저·차고 슬라이더를 움직이면
 *  - 물리 엔진(src/physics, runSetup)으로 랩타임·최고 속도·다운포스/항력을 바로 다시 계산하고
 *  - 3D 차(car.glb)의 윙 플랩·디퓨저 각도와 차체 높이를 같은 값으로 움직인다.
 * 기준 셋업 = DEFAULT_SETUP (가정값). 델타 = 지금 셋업 − 기준 셋업.
 */
import { CategoryScale, Chart, Filler, Legend, LinearScale, LineController, LineElement, PointElement, Tooltip } from 'chart.js';
import { speedDelta } from '../analysis/speedDelta';
import { getTrack, getWing } from '../app/data';
import { PRESETS } from '../app/presets';
import type { AeroSetup } from '../physics/aero';
import { CIRCUITS, type CircuitId } from '../physics/circuits';
import { DEFAULT_MODEL, DEFAULT_SETUP, runSetup, type SetupResult } from '../physics/model';
import { clampSetup, SETUP_SLIDERS } from '../physics/setupRanges';
import { setSharedSetup } from '../app/setupState';
import { searchFastestSetup } from '../physics/setupSearch';

Chart.register(LineController, LineElement, PointElement, LinearScale, CategoryScale, Legend, Tooltip, Filler);

const kmh = (v: number) => v * 3.6;
const fmtLap = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(3).padStart(6, '0')}`;
const sgn = (d: number, digits = 3) => `${d > 0 ? '+' : d < 0 ? '−' : '±'}${Math.abs(d).toFixed(digits)}`;
/** 랩타임 차이 색: 느려지면(+) 빨강, 빨라지면(−) 초록 */
const dcls = (d: number) => (d > 0.0005 ? 'loss' : d < -0.0005 ? 'gain' : '');

export function mountSetup(root: HTMLElement): void {
  let circuit: CircuitId = 'monza';
  let setup: AeroSetup = { ...DEFAULT_SETUP };
  const baseline = new Map<CircuitId, SetupResult>();

  const sliders = SETUP_SLIDERS.map(
    (d) => `
      <div class="slider">
        <div class="slider-head"><label for="su-${d.key}">${d.label}</label><output id="su-${d.key}-v"></output></div>
        <input type="range" id="su-${d.key}" min="${d.min}" max="${d.max}" step="${d.step}" />
        <div class="slider-range muted"><span>${d.min} ${d.unit}</span><span>${d.max} ${d.unit}</span></div>
      </div>`,
  ).join('');
  const presetBtns = PRESETS.map((p) => `<button class="chip" data-preset="${p.id}" title="${p.note}">${p.name}</button>`).join('');

  root.innerHTML = `
    <section class="grid g-setup">
      <div class="card">
        <h2>서킷</h2>
        <div class="seg" role="tablist">
          <button class="seg-btn active" data-circuit="monza">${CIRCUITS.monza.name}</button>
          <button class="seg-btn" data-circuit="monaco">${CIRCUITS.monaco.name}</button>
        </div>
        <h2 style="margin-top:16px">셋업 <span class="sub">슬라이더를 움직이면 바로 다시 계산</span></h2>
        ${sliders}
        <div class="chips"><button class="chip" data-preset="default">기준으로 되돌리기</button>${presetBtns}</div>
        <div class="chips"><button class="chip" id="su-best">가장 빠른 셋업 자동 완성</button><span class="muted" id="su-best-msg"></span></div>
        <p class="muted" style="margin:6px 0 0">지금 서킷에서 이 화면과 같은 계산(같은 물리 모델·고정 근사 레이싱 라인)으로 슬라이더 범위·칸 안의 셋업을 찾아 랩타임이 가장 짧은 값으로 채웁니다. 모든 조합을 다 재지는 않으며, 한 칸씩 바꿔도 더 빨라지지 않는 값입니다. 모델 값 대부분이 가정값이라 실제 F1 최적 셋업은 아닙니다.</p>
        <p class="muted" style="margin:10px 0 0">슬라이더 범위는 가정값입니다 (윙은 윙 데이터 범위 0~20°). 자세한 내용은 <code>docs/assumptions.md</code>.</p>
      </div>
      <div class="card">
        <h2>3D 차 <span class="sub">드래그 = 회전 · 휠 = 확대/축소 · 윙 플랩·디퓨저·차고가 슬라이더 값 그대로 움직임</span></h2>
        <div class="viewer" id="su-viewer"><div class="muted viewer-msg" id="su-viewer-msg">3D 모델 불러오는 중…</div></div>
        <p class="muted" style="margin:6px 0 0;font-size:0.85rem">차는 고른 서킷의 출발점 도로 위에 있습니다. 노면·지형: 트랙 모델 (지형 고도 EU-DEM·SRTM, Open Topo Data), 건물·관중석·나무·물: © OpenStreetMap contributors (ODbL). <span id="su-circuit-msg"></span></p>
      </div>
    </section>
    <section class="grid g-cards" id="su-stats"></section>
    <section class="card">
      <h2>기준 셋업 대비 속도 차이 <span class="sub">현재 셋업 − 기준 셋업 · 0 위(초록) = 더 빠름, 0 아래(빨강) = 더 느림</span></h2>
      <div class="chart-wrap"><canvas id="su-delta"></canvas></div>
    </section>
    <div class="note">기준 셋업 = 프런트 ${DEFAULT_SETUP.frontWingDeg}° · 리어 ${DEFAULT_SETUP.rearWingDeg}° · 디퓨저 ${DEFAULT_SETUP.diffuserDeg}° · 차고 ${DEFAULT_SETUP.rideHeightMm} mm (가정값).
      공기력·타이어 값 대부분이 가정값이라 <b>절대 랩타임은 실제 F1 과 다릅니다.</b> 의미 있는 것은 셋업을 바꿀 때의 <b>경향</b>입니다.</div>
  `;
  const $ = <T extends HTMLElement>(id: string) => root.querySelector<T>(`#${id}`)!;

  // 3D 는 무거우므로 이 화면을 처음 열 때만 불러온다 (분석 화면 로딩에는 영향 없음)
  let viewer: import('./carViewer').CarViewer | null = null;
  // 서킷 장면(트랙·지형·경기장)을 고른 서킷으로 바꾼다. 내려받는 동안 안내 글
  const showCircuit = (): void => {
    if (!viewer) return;
    const msg = $('su-circuit-msg');
    msg.textContent = `${CIRCUITS[circuit].name} 서킷 장면 불러오는 중…`;
    const c = circuit;
    viewer
      .setCircuit(c, getTrack(c, true))
      .then(() => {
        if (c === circuit) msg.textContent = '';
      })
      .catch((e) => (msg.textContent = `서킷 장면을 불러오지 못했습니다: ${(e as Error).message}`));
  };
  import('./carViewer')
    .then(async ({ CarViewer }) => {
      const v = new CarViewer($('su-viewer'));
      v.setSetup(setup);
      await v.load();
      viewer = v;
      $('su-viewer-msg').remove();
      if (new URLSearchParams(location.search).has('verify')) (window as unknown as { __setup: unknown }).__setup = v;
      showCircuit();
    })
    .catch((e) => {
      $('su-viewer-msg').textContent = `3D 모델을 불러오지 못했습니다: ${(e as Error).message}`;
    });

  // 화면은 한 번만 만들어지므로 차트도 한 번만 만들고, 이후에는 데이터만 바꾼다
  const deltaChart = new Chart<'line', { x: number; y: number }[]>($<HTMLCanvasElement>('su-delta'), {
    type: 'line',
    data: {
      datasets: [
        {
          label: '현재 셋업 − 기준 셋업 (km/h)',
          data: [],
          borderColor: '#d8dce3',
          fill: { target: 'origin', above: 'rgba(46,204,113,0.35)', below: 'rgba(231,76,60,0.35)' },
        },
      ],
    },
    options: {
      animation: false,
      maintainAspectRatio: false,
      parsing: false,
      normalized: true,
      interaction: { mode: 'index', intersect: false },
      elements: { point: { radius: 0 }, line: { borderWidth: 1.4 } },
      scales: {
        x: { type: 'linear', title: { display: true, text: '거리 (km)' } },
        y: {
          title: { display: true, text: '속도 차이 (km/h)' },
          grid: { color: (c) => (c.tick?.value === 0 ? '#9aa1ad' : '#2a2f3a'), lineWidth: (c) => (c.tick?.value === 0 ? 1.5 : 1) },
        },
      },
      plugins: {
        legend: { labels: { boxWidth: 14, boxHeight: 2 } },
        tooltip: {
          callbacks: {
            title: (it) => `${(it[0].parsed.x as number).toFixed(2)} km`,
            label: (c) => `기준 대비 ${sgn(c.parsed.y as number, 1)} km/h`,
          },
        },
      },
    },
  });

  function syncSliders(): void {
    for (const d of SETUP_SLIDERS) {
      $<HTMLInputElement>(`su-${d.key}`).value = String(setup[d.key]);
      $(`su-${d.key}-v`).textContent = `${setup[d.key]} ${d.unit}`;
    }
  }

  function getBaseline(): SetupResult {
    let b = baseline.get(circuit);
    if (!b) {
      b = runSetup(getTrack(circuit, true), DEFAULT_SETUP, getWing(), DEFAULT_MODEL);
      baseline.set(circuit, b);
    }
    return b;
  }

  function compute(): void {
    const base = getBaseline();
    const r = runSetup(getTrack(circuit, true), setup, getWing(), DEFAULT_MODEL);
    const d = r.lap.lapTime - base.lap.lapTime;
    const dv = kmh(r.lap.maxSpeed) - kmh(base.lap.maxSpeed);
    const stat = (k: string, v: string, sub: string) => `<div class="stat"><div class="k">${k}</div><div class="v">${v}</div><div class="ab">${sub}</div></div>`;
    $('su-stats').innerHTML = [
      stat('랩타임', fmtLap(r.lap.lapTime), `기준 대비 <span class="${dcls(d)}">${sgn(d)} s</span>`),
      stat('최고 속도', `${kmh(r.lap.maxSpeed).toFixed(1)} <small>km/h</small>`, `기준 대비 ${sgn(dv, 1)} km/h`),
      stat('다운포스 / 항력 (L/D)', r.aero.liftToDrag.toFixed(2), `C<sub>L</sub>·S ${r.aero.cls.toFixed(2)} · C<sub>D</sub>·S ${r.aero.cds.toFixed(2)} m²`),
      stat('공력 밸런스 (앞쪽)', `${(r.aero.balance * 100).toFixed(1)} <small>%</small>`, `유효 마찰계수 μ ${r.mu.toFixed(3)}`),
    ].join('');

    const trk = r.lap.track;
    const pts = speedDelta(trk.s, r.lap.v, base.lap.track.s, base.lap.v);
    deltaChart.data.datasets[0].data = pts.map((p) => ({ x: p.s / 1000, y: kmh(p.dv) }));
    // 차이가 거의 없을 때도 0 기준선이 가운데 보이도록 세로축을 대칭으로
    const m = Math.max(1, ...pts.map((p) => Math.abs(kmh(p.dv))));
    deltaChart.options.scales!.y!.min = -Math.ceil(m);
    deltaChart.options.scales!.y!.max = Math.ceil(m);
    deltaChart.options.scales!.x!.max = trk.length / 1000;
    deltaChart.update('none');
  }

  // 슬라이더를 빠르게 움직여도 한 프레임에 한 번만 계산
  let queued = false;
  function update(): void {
    syncSliders();
    viewer?.setSetup(setup);
    setSharedSetup(setup); // 레이스 3D 화면과 나눔
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      compute();
    });
  }

  for (const d of SETUP_SLIDERS) {
    $<HTMLInputElement>(`su-${d.key}`).addEventListener('input', (e) => {
      setup = clampSetup({ ...setup, [d.key]: Number((e.target as HTMLInputElement).value) });
      update();
    });
  }
  root.querySelectorAll<HTMLButtonElement>('[data-circuit]').forEach((b) =>
    b.addEventListener('click', () => {
      circuit = b.dataset.circuit as CircuitId;
      root.querySelectorAll('[data-circuit]').forEach((x) => x.classList.toggle('active', x === b));
      update();
      showCircuit();
    }),
  );
  root.querySelectorAll<HTMLButtonElement>('[data-preset]').forEach((b) =>
    b.addEventListener('click', () => {
      const p = PRESETS.find((x) => x.id === b.dataset.preset);
      setup = clampSetup({ ...(p ? p.setup : DEFAULT_SETUP) });
      update();
    }),
  );
  // 가장 빠른 셋업 자동 완성: 화면이 멈추지 않도록 조금씩 나눠 계산
  const bestBtn = $<HTMLButtonElement>('su-best');
  const bestMsg = $('su-best-msg');
  bestBtn.addEventListener('click', () => {
    const c = circuit;
    const tr = getTrack(c, true);
    const gen = searchFastestSetup((s) => runSetup(tr, s, getWing(), DEFAULT_MODEL).lap.lapTime, [setup, DEFAULT_SETUP, ...PRESETS.map((p) => p.setup)]);
    bestBtn.disabled = true;
    root.querySelectorAll<HTMLButtonElement>('[data-circuit]').forEach((b) => (b.disabled = true));
    const t0 = performance.now();
    const step = (): void => {
      const r = gen.next();
      if (!r.done) {
        bestMsg.textContent = `계산 중… ${Math.round(r.value * 100)}%`;
        setTimeout(step, 0);
        return;
      }
      const before = runSetup(tr, setup, getWing(), DEFAULT_MODEL).lap.lapTime;
      setup = r.value.setup;
      bestBtn.disabled = false;
      root.querySelectorAll<HTMLButtonElement>('[data-circuit]').forEach((b) => (b.disabled = false));
      bestMsg.textContent = `${CIRCUITS[c].name}: ${fmtLap(r.value.lapTime)} (이전 셋업 대비 ${sgn(r.value.lapTime - before)} s · 셋업 ${r.value.evaluations}개 계산 · ${((performance.now() - t0) / 1000).toFixed(1)} 초)`;
      update();
    };
    step();
  });
  update();
}
