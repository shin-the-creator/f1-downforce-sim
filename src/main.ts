/** 앱 진입점: 위쪽 탭으로 분석 / 셋업 / 레이스 3D 화면 전환 (각 화면은 처음 열 때 한 번만 만든다) */
import './style.css';
import { mountAnalysis } from './ui/analysisView';
import { mountSetup } from './ui/setupView';
import { mountRace } from './ui/raceView';

const app = document.getElementById('app')!;
const views: Record<string, { el: HTMLElement; mount: (el: HTMLElement) => void; mounted: boolean }> = {
  analysis: { el: document.createElement('div'), mount: mountAnalysis, mounted: false },
  setup: { el: document.createElement('div'), mount: mountSetup, mounted: false },
  race: { el: document.createElement('div'), mount: mountRace, mounted: false },
};
for (const v of Object.values(views)) app.appendChild(v.el);

function show(tab: string): void {
  if (!views[tab]) tab = 'analysis';
  for (const [k, v] of Object.entries(views)) {
    v.el.hidden = k !== tab;
    if (k === tab && !v.mounted) {
      v.mount(v.el);
      v.mounted = true;
    }
  }
  document.querySelectorAll<HTMLButtonElement>('.tab[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  if (location.hash.slice(1) !== tab) history.replaceState(null, '', `#${tab}`);
}

document.querySelectorAll<HTMLButtonElement>('.tab[data-tab]').forEach((b) => b.addEventListener('click', () => show(b.dataset.tab!)));
show(location.hash.slice(1) || 'analysis');
