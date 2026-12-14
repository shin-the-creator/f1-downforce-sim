# tools/blender — 3D 모델 (Blender 스크립트)

차와 몬차 서킷 3D 모델은 **Blender Python 스크립트로 만든다.** 손으로 만든 모델과 달리 다시 실행하면 같은 결과가 나오고,
윙 회전축·차고 같은 움직이는 부품의 기준점을 숫자로 정확히 맞출 수 있다.

| 스크립트 | 결과 |
|---|---|
| `build_car.py` | (예전 간단한 모델, 현재 `tools/blender/web/car_simple_legacy.glb` 로 보관) 실행하면 `public/models/car.glb` 를 **덮어쓰므로** 앱 모델이 예전 것으로 바뀐다 — 가상 디자인 차 (면 약 3,500개): 운전대, T 카메라, 사이드포드 루버, 배기구, 브레이크 덕트, 바닥 펜스, DRS 작동기, 미러 유리, 타이어 옆면 띠(색 구역 `tyreBand`), 가상 번호 27 |
| `build_car_hq.py` + `car_web_export.py` | 렌더 전용 고디테일 차. `STAGE=3 EXPORT=web` 로 실행하면 **웹용 경량판** `tools/blender/web/car_hq_web.glb` 를 만든다 (기존 car.glb 와 같은 이름·계층·extras·colorZone, 예산 8 MB·삼각형 25만 개는 가정값). 이 파일을 `public/models/car.glb` 로 복사해 **앱 기본 모델로 사용** (같은 파일인지 `tests/carWeb.test.ts` 가 검사). 되돌릴 때는 `car_simple_legacy.glb` 를 `public/models/car.glb` 로 복사한다 |
| `build_track.py` | `public/models/monza_track.glb` — 몬차 노면(아스팔트 질감)·고무 자국(레이싱 라인)·흰 선·연석·출발 그리드·신호등 갠트리·런오프·자갈밭·잔디<br>`public/models/monaco_track.glb` — 모나코 노면·연석·방호벽 + 철망·터널·시가지 바닥 |
| `build_venue.py` | `public/models/monza_venue.glb`, `monaco_venue.glb` — **OpenStreetMap 실제 데이터**로 만든 건물(창문 외벽 질감)·관중석(좌석 줄, 지붕·기둥·철망)·피트 레인·도로·나무(침엽수·활엽수)·물·부두·벽 |
| `textures.py` | `tools/blender/_tex/*.png` — 아스팔트·고무·잔디·자갈·콘크리트·외벽·좌석·철망 질감을 코드로 생성 (빌드 때 자동 실행, glb 안에 포함) |
| `render_venue.py` | `docs/images/venue_*.jpg` — 서킷 + 경기장 + 차 미리보기 |
| `render_preview.py` | `docs/images/car_*.jpg`, `check_*.jpg` — 차 미리보기와 윙·디퓨저 각도 확인 그림 |
| `fetch_polyhaven.py` | Poly Haven(CC0) 2K PBR 질감·HDRI·소품 모델을 `tools/blender/_polyhaven/` 에 내려받음 (약 0.7 GB, git 제외) |
| `render_realistic.py` | `docs/images/real_*.jpg` — **실사 렌더 전용 장면**: 기존 glb 를 그대로 불러와 베벨·실차 재질·Poly Haven 질감·소품·HDRI 조명을 얹고 Cycles 로 렌더 (`real_check_*.jpg` 는 겹침·뜬 곳 확인용 점토 렌더). `.blend` 는 `tools/blender/_out/` |
| `render_track.py` | `docs/images/track_*.jpg` — 서킷 전체, 첫 시케인, 메인 직선, 출발선 위의 차, 출발 그리드, 런오프 |

## 실행

Blender 4.2 의 Python 모듈 `bpy` 를 쓴다 (Python **3.11** 필요). Blender 프로그램을 설치하지 않아도 된다.

```bash
python3.11 -m venv .venv-blender
.venv-blender/bin/pip install "bpy==4.2.*" pillow
.venv-blender/bin/python tools/blender/build_car.py
.venv-blender/bin/python tools/blender/build_track.py
.venv-blender/bin/python tools/blender/render_preview.py   # 선택: 미리보기 그림
.venv-blender/bin/python tools/blender/render_track.py     # 선택 (build_car 먼저)
```

Blender 프로그램이 있으면 `blender --background --python tools/blender/build_car.py` 로도 실행된다.
만든 뒤 `npm test` 의 `tests/models.test.ts` 가 Three.js 로 glb 를 읽어 아래 규칙을 검사한다.

## 좌표와 회전 규칙

- Blender: 단위 m, **Z 가 위**. 차는 +X = 앞, +Y = 왼쪽, 원점 = 앞·뒤 차축 가운데의 지면.
- glTF / Three.js: **Y 가 위**. `Blender (x, y, z) → Three.js (x, z, −y)`.
- 서킷: 데이터(`data/tracks/monza_tum.csv`)의 `(x, y)` = Blender `(X, Y)` = Three.js `(x, 0, −y)`.
  물리 계산과 같은 좌표라서, 계산된 주행 위치에 차를 그대로 놓으면 된다.

### 움직이는 부품 (glTF extras 에 `role`, `axis`, `sign` 이 들어 있음)

| 물체 이름 | role | 쓰는 법 (Three.js) |
|---|---|---|
| `FrontWing_Flap_Pivot` | frontWing | `rotation.z = −각도(rad)` → + 각도 = 플랩 앞전 아래로(뒤끝 위로) = 다운포스 증가. 플랩 2장이 함께 돈다 |
| `RearWing_Flap_Pivot` | rearWing | 위와 같음. 액티브 에어로 Straight Mode 에서는 플랩을 눕힌다 |
| `Diffuser_Pivot` | diffuser | `rotation.z = −각도` → + = 뒤끝이 위로 (확장각) |
| `Chassis` | rideHeight | `position.y = 차고(m)`. 기준 0.030 m. 바퀴는 따라 움직이지 않음 |
| `Wheel_FL/FR/RL/RR` | wheel | `rotation.z` 로 굴러감, `radius_m` 반지름 |
| `Anchor_FrontWing/RearWing/Floor/CoG` | anchor | 힘 화살표를 붙일 위치 |

### 색 구역 (플레이어가 부위별 색 지정용)

모든 부품 메시의 extras 에 `colorZone` 이 있다. 같은 구역은 재질 하나를 공유하므로 재질 색만 바꾸면 구역 전체가 바뀐다.

| colorZone | 재질 | 부품 |
|---|---|---|
| body | Body_Teal | 모노코크·노즈·엔진 커버·사이드포드·미러·샤크핀 |
| accent | Accent_White | 엔드플레이트·줄무늬 |
| flap | Flap_Orange | 프런트·리어 윙 플랩 |
| carbon | Carbon | 메인플레인·바닥·디퓨저·헤일로·서스펜션 |
| helmet | Helmet | 헬멧 |
| rim | Rim | 휠 |
| tyre | Tyre | 타이어 |
| fixed | Inlet_Dark, Rain_Light | 흡입구·조종석·후미등 (색 고정) |

일반 규칙: `object.rotation[userData.axis] = userData.sign × 각도(rad)`.
(Blender 의 +Y 축 회전이 glTF 에서는 −Z 축 회전이 되기 때문에 sign = −1.)

## 경기장 (venue)

- 데이터: `data/osm/*.json` (© OpenStreetMap contributors, ODbL 1.0). 받는 법: `python3 tools/fetch_osm.py`
- 서킷 모델과 같은 좌표·같은 지면 높이 함수(`make_ground`)를 써서 건물·나무가 땅에 정확히 선다.
- 높이 정보가 없는 건물은 종류별 가정 높이, 관중석은 트랙 쪽이 낮은 경사 좌석(가정).
- 트랙 위를 덮는 건물은 뺐다 (3D 화면에서 차를 가리므로). `tests/venue.test.ts` 가 건물이 트랙을 막지 않는지 검사한다.
- 화면에서 성능에 따라 켜고 끌 수 있게 서킷 모델과 별도 파일로 만든다.

## 디자인과 출처

- 차는 **실제 팀·차를 본뜨지 않은 가상 디자인**이다 (청록·흰색·카본, 로고 없음).
  치수는 2026 규정 보도값(휠베이스 약 3.4 m, 폭 약 1.9 m)에 대략 맞춘 디자인용 근사값이다.
- 윙 단면은 물리 모델의 기본 윙 데이터와 같은 **역방향 NACA 4412** 다.
- 실제 F1 처럼 부품이 붙어 있다: 노즈 끝 → 프런트 윙 메인플레인, 모든 윙 → 엔드플레이트, 리어 윙 → 스완넥 기둥 → 충돌 구조물.
  `tests/models.test.ts` 가 "떠 있는 부품이 없는지" 검사한다 (플랩 최대 20° 포함).
- 셋업의 윙 각도는 실제 F1 처럼 **플랩 각도**로 보여 준다 (메인플레인은 고정).
  물리 모델은 윙을 날개 한 장(받음각)으로 계산하므로, 3D 의 플랩 각도는 그 받음각을 눈에 보이게 표현한 것이다.
- 서킷 형상은 TUM racetrack-database (LGPL-3.0, OpenStreetMap 기반) 중심선과 트랙 폭.
  연석은 곡률로 자동 배치한 연출용이고, 관중석은 가상 구조물이다. 고저차는 없다(평평하다고 가정).

## 실사 렌더 (render_realistic.py)

웹 앱용 모델(`public/models/*.glb`)은 **바꾸지 않는다.** 이 스크립트는 그 모델을 불러온 뒤 렌더 장면에서만 품질을 올린다.

| 단계 | 내용 |
|---|---|
| 1. 장면 파악 | 물체를 자동차 / 도로 / 지형 / 배경 으로 분류해 목록 출력 (`_out/scene_report.md`) |
| 2. 디테일 보정 | 방호벽·연석·갠트리·건물·관중석·차의 작은 상자 부품에 Bevel 모디파이어 + Shade Smooth. 차 재질: 도장 클리어코트, 카본, 금속 림, 고무 타이어, 틴트 바이저 유리(투과), 거울, 후미등 발광 |
| 3. PBR 질감 | Poly Haven 2K: `asphalt_track`, `grass_ground`(초록 틴트), `floor_pebbles_01`, `concrete_wall_004`, `concrete_pavement`, `clay_roof_tiles`. 실제 크기(m) 기준 박스 투영 + 큰 노이즈로 반복 무늬 완화 |
| 4. 소품 | 바위·덤불·풀·고사리·나무·타이어 벽·콘크리트 바리케이드·가로등 (Poly Haven). 위에서 광선을 쏴 **지형에 맞을 때만** 그 높이에 배치 → 뜨지 않고 도로·건물 위에 놓이지 않음. 기존 단순 나무는 지우지 않고 렌더에서만 숨긴 뒤 같은 자리·높이에 실사 나무 |
| 5. 조명 | 기본 조명 정리, HDRI `kloofendal_48d_partly_cloudy_puresky`, Cycles + 노이즈 제거, AgX |

소품 위치·타이어 벽·바리케이드는 **연출(가정)**이며 실제 서킷 배치 자료가 아니다. 에셋 출처: Poly Haven (CC0, https://polyhaven.com).
Sketchfab 모델은 내려받기에 계정 API 토큰이 필요하고 모델마다 라이선스(CC-BY·비상업 등)가 달라 넣지 않았다.

```bash
.venv-blender/bin/python tools/blender/fetch_polyhaven.py
SAMPLES=64 .venv-blender/bin/python tools/blender/render_realistic.py      # 빠른 확인: SAMPLES=8 SCALE=50
```
