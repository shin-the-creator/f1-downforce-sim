/**
 * docs/assumptions.md 내용 만들기 — params.ts 의 값·출처·가정 표시에서 자동 생성한다.
 * (문서와 코드가 어긋나지 않도록 tests/docs.test.ts 가 파일 내용이 최신인지 확인)
 */
import { SETUP_SLIDERS } from './setupRanges';
import { AERO_META, CAR_META, DEFAULT_AERO, DEFAULT_CAR, DEFAULT_ENV, ENV_META, type ParamMeta } from './params';

function table(title: string, values: Record<string, number>, meta: Record<string, ParamMeta>): string {
  const rows = Object.keys(meta).map((k) => {
    const m = meta[k];
    const v = values[k];
    const shown = k === 'power' ? `${v / 1000} kW` : `${v}${m.unit ? ` ${m.unit}` : ''}`;
    const status = m.assumed ? '**가정값**' : '출처 있음';
    const src = [m.source, m.note].filter(Boolean).join(' — ');
    return `| ${m.label} | ${shown} | ${status} | ${src || '—'} |`;
  });
  return [`## ${title}`, '', '| 항목 | 기본값 | 상태 | 출처·설명 |', '|---|---|---|---|', ...rows, ''].join('\n');
}

export function assumptionsMarkdown(): string {
  return [
    '# 기본값과 가정 목록',
    '',
    '> 이 파일은 `src/physics/params.ts` 에서 자동으로 만든다 (`npm run docs:assumptions`). 직접 고치지 말 것.',
    '',
    '"가정값"은 공개 출처가 없어 직접 정한 값이다. 실제 F1 차와 같다는 뜻이 아니며,',
    '셋업을 바꿀 때 랩타임이 **어느 방향으로 얼마나** 변하는지(경향)를 보기 위한 값이다.',
    '',
    table('환경', DEFAULT_ENV as unknown as Record<string, number>, ENV_META),
    table('차량', DEFAULT_CAR as unknown as Record<string, number>, CAR_META),
    table('공기력 부품 (모두 가정 모델의 매개변수)', DEFAULT_AERO as unknown as Record<string, number>, AERO_META),
    '## 셋업 화면 슬라이더 (`src/physics/setupRanges.ts`)',
    '',
    '| 항목 | 범위 | 간격 | 상태 | 이유 |',
    '|---|---|---|---|---|',
    ...SETUP_SLIDERS.map((d) => `| ${d.label} | ${d.min} ~ ${d.max} ${d.unit} | ${d.step} ${d.unit} | ${d.assumed ? '**가정값**' : '출처 있음'} | ${d.note} |`),
    '| 3D 부품 움직임 | 윙 플랩·디퓨저 회전각 = 슬라이더 각도 그대로(1:1), 차체 높이 = 차고(m) 그대로 | — | 연출 규칙 | 과장·축소 없음. 회전축·방향은 car.glb 의 extras(axis, sign) |',
    '',
    '## 데이터',
    '',
    '| 데이터 | 출처 | 비고 |',
    '|---|---|---|',
    '| 몬차 중심선·트랙 폭 (`data/tracks/monza_tum.csv`) | TUM racetrack-database (LGPL-3.0), 원본 OpenStreetMap | 평활화된 근사 형상. 자세한 내용은 `data/tracks/README.md` |',
    '| 모나코 중심선 (`data/tracks/monaco.csv`) | bacinger/f1-circuits (MIT) GeoJSON 을 변환 | **트랙 폭은 가정값 9 m**. `data/tracks/README.md` |',
    '| 고도 (`data/tracks/*_z.csv`) | Open Topo Data API: EU-DEM 25 m (빈 칸은 SRTM 30 m), 150 m 이동 평균 | **모나코 터널 구간은 입구·출구를 직선으로 이은 가정값**. 지형 표면 고도라 나무·건물이 섞일 수 있음 |',
    '| 기본 윙 데이터 (`data/wing_data.csv`) | NeuralFoil 0.3.3 계산값, 역방향 NACA 4412, Re 1.5×10⁶ | **실측 아님** (XFoil 결과로 학습한 신경망의 계산값). 생성: `tools/generate_wing_data.py` |',
    '',
    '## 3D 경기장 (화면 연출용, 물리 계산에는 쓰지 않음)',
    '',
    '| 내용 | 출처 / 가정 |',
    '|---|---|',
    '| 건물·관중석·도로·피트 레인·나무·숲·물·부두·벽의 위치와 모양 | © OpenStreetMap contributors (ODbL 1.0), `data/osm/` |',
    '| 건물 높이 | OSM `height` 또는 `building:levels` × 3.2 m + 1 m. **둘 다 없으면 종류별 가정 높이** (주택 7 m, 아파트 18 m, 관중석 14 m 등, `build_venue.py` 의 BUILDING_HEIGHT) |',
    '| 관중석 모양 | **가정:** 트랙 쪽 3 m 에서 바깥쪽 최고 높이까지 경사진 좌석 (실제 단면은 반영 안 함). 넓이 150 m² 넘는 관중석에는 뒤쪽 기둥 + 평평한 지붕(맨 뒤 좌석 위 3.5 m), 트랙 쪽 가장자리에 철망 4 m — **모두 가정 구조** |',
    '| 외벽·지붕 색 | **연출:** OSM 에 색 정보가 거의 없어 건물 번호로 3가지 외벽 질감을 섞음. 창문 무늬는 한 층 3.2 m × 6 m 마다 반복 (실제 창 배치 아님) |',
    '| 나무 종류 | **가정:** 침엽수 비율 몬차 40 %, 모나코 15 % (나머지 활엽수). 실제 수종 자료 없음 |',
    '| 노면·잔디·자갈 질감 | 절차적으로 만든 이미지 (`tools/blender/textures.py`) — 사진 아님 |',
    '| 고무 자국 | 물리 엔진의 근사 레이싱 라인(`data/tracks/*_racingline.csv`, `npm run export:racing-line`)을 따라 폭 2 m 어두운 띠 |',
    '| 출발 그리드·신호등 | **가정:** 20칸, 앞뒤 8 m 간격, 좌우 ±2.5 m 엇갈림. 신호등 갠트리는 가상 디자인 |',
    '| 몬차 런오프·자갈밭 | **가정:** 반지름 250 m 보다 급한 코너 바깥쪽 (앞뒤 60 m 포함)에 포장 런오프 12 m + 자갈 16 m. 실제 배치 자료 아님 |',
    '| 모나코 방호벽 위 철망 | **가정:** 방호벽(1 m) 위 3 m, 터널 안에는 없음 |',
    '| 숲 속 나무 | **가정:** OSM 숲 영역 안에 20 m 간격으로 고르게 배치 (OSM 에 점으로 있는 나무는 실제 위치) |',
    '| 지형 | EU-DEM 25 m (Open Topo Data). 표면 고도라 건물·나무 높이가 섞여 있음. 해발 0.3 m 이하는 바다 |',
    '| 모나코 터널 | 위치: OSM `tunnel=yes` (Boulevard Louis II 주 터널, 포르티에 아래 짧은 구간). **터널 높이 6.5 m 와 단면 모양은 가정값** |',
    '| 뺀 것 | 트랙 위를 덮는 건물(모나코 터널 위 호텔 등 7채 — 대신 터널 모델로 표현), 바다 높이의 물 다각형. 모나코 관중석(임시 구조물이라 OSM 에 없음) |',
    '',
    '## 가정 모델과 단순화',
    '',
    '| 내용 | 가정 |',
    '|---|---|',
    '| 차량 | 한 점(점질량). 무게 이동·서스펜션·타이어 미끄럼각 없음 |',
    '| 타이어 | 마찰계수 일정 (하중·온도·마모 무관), 가로·세로 같은 μ, 마찰원 |',
    '| 엔진 | 항상 최대 출력 P. 배터리 에너지 한도·기어·변속 시간 없음 |',
    '| 윙 3차원 효과 | 프란틀 양력선 이론: C_L × AR/(AR+2), 유도항력 C_L²/(π e AR) |',
    '| 디퓨저·차고 | 정성적 경향을 표현한 가정 함수 (`docs/physics.md`). 차고는 속도와 무관(정적 차고) |',
    '| 포퍼싱 | 평균 다운포스 감소만 표현, 진동은 계산하지 않음 |',
    '| 공력 밸런스 | 최적에서 벗어나면 μ 감소 (2차 함수, 선택 기능) |',
    '| 레이싱 라인 | 트랙 폭 안에서 곡률 제곱 합을 줄인 근사선. 최소 랩타임 선이 아님. 연석 미사용 |',
    '| 섹터 | 한 바퀴를 거리로 3등분. 공식 섹터 경계 아님 |',
    '| 출발선 | 데이터 첫 점. 정확한 실제 출발선 위치는 확인하지 못함 |',
    '| 고저차 | 경사의 중력 성분 m g sinθ, 노면을 누르는 힘 m g cosθ, 위아래 곡률(언덕 꼭대기·골짜기) 반영. 거리는 수평 거리로 계산 (경사면 길이와 0.5 % 이내 차이) |',
    '| 노면 옆 기울기(뱅크) | 없음 |',
    '| 연료·타이어 마모·바람·노면 경사 | 무시 |',
    '',
  ].join('\n');
}
