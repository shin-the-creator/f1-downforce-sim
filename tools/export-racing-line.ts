/**
 * 물리 엔진의 근사 레이싱 라인을 CSV 로 내보낸다 → Blender 가 그 선을 따라 고무 자국(타이어 자국)을 그린다.
 * 물리 계산과 3D 화면이 같은 주행선을 쓰게 하려는 것.
 *   npm run export:racing-line
 * 출력: data/tracks/<서킷>_racingline.csv  (s_m, x_m, y_m) 2 m 간격
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { buildCircuit, CIRCUITS, type CircuitId } from '../src/physics/circuits';

const root = new URL('..', import.meta.url);
for (const id of Object.keys(CIRCUITS) as CircuitId[]) {
  const c = CIRCUITS[id];
  const t = buildCircuit(id, readFileSync(new URL(c.csvPath, root), 'utf-8'), { ds: 2 });
  const lines = [`# ${c.name} 근사 레이싱 라인 (src/physics/track.ts approximateRacingLine). tools/export-racing-line.ts`, 's_m,x_m,y_m'];
  t.s.forEach((s, i) => lines.push(`${s.toFixed(1)},${t.x[i].toFixed(3)},${t.y[i].toFixed(3)}`));
  writeFileSync(new URL(`data/tracks/${id}_racingline.csv`, root), lines.join('\n') + '\n');
  console.log(`${id}: ${t.s.length}점, 길이 ${t.length.toFixed(0)} m`);
}
