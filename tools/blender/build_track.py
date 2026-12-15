"""
서킷 3D 모델 만들기 (Blender, bpy) — 몬차, 모나코
=================================================

데이터: data/tracks/monza_tum.csv (TUM racetrack-database, LGPL-3.0, 원본 OpenStreetMap)
        data/tracks/monaco.csv    (bacinger/f1-circuits, MIT 를 변환. 트랙 폭 가정값)
        → 물리 계산(src/physics/track.ts)과 같은 파일·같은 좌표를 쓴다.
좌표: 데이터 (x, y) [m] = Blender (X, Y), 지면 Z = 0.  glTF/Three.js 에서는 (x, 0, −y).

만드는 것
  Track_Asphalt   노면 (중심선 ± 좌우 트랙 폭)
  Track_Lines     가장자리 흰 선
  Track_Kerbs     코너 안쪽 연석 (빨강·흰색 번갈아) — 곡률로 자동 배치한 연출용, 실제 연석 위치 아님
  StartLine       데이터 첫 점의 출발선 (실제 출발선 위치는 확인하지 못함)
  Ground          잔디
  Grandstand_*    메인 직선 옆 단순한 관중석 상자 (연출용 가상 구조물)

고저차는 없다 (평평한 서킷으로 가정).

실행:  python tools/blender/build_track.py [monza|monaco]   (생략하면 둘 다)
"""

import math
import sys
from pathlib import Path

import bpy  # bpy 를 먼저 불러와야 bmesh 를 쓸 수 있다
import bmesh  # noqa: E402

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import apply_uv, box, empty, export_glb, finish, material, mesh_object, planar_uv, reset_scene, textured_material  # noqa: E402
from textures import STONE_MORTAR, STONE_TILE_M, make_all as make_textures  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]

# 서킷별 설정. 몬차 = 공원 속 상설 서킷(잔디·관중석), 모나코 = 시가지 서킷(콘크리트 바닥·방호벽)
TRACKS = {
    "monza": {
        "root": "Monza",
        "csv": ROOT / "data" / "tracks" / "monza_tum.csv",
        "z": ROOT / "data" / "tracks" / "monza_z.csv",
        "terrain": ROOT / "data" / "tracks" / "monza_terrain.csv",
        "out": ROOT / "public" / "models" / "monza_track.glb",
        "source": "TUM racetrack-database (LGPL-3.0), OpenStreetMap 기반 중심선·트랙 폭. 고도·지형: EU-DEM (Open Topo Data)",
        "ground": ("Grass", "#4d7c32"),
        "barriers": False,
        "runoff": True,  # 코너 바깥 런오프·자갈밭 (위치는 가정)
        "ground_tex": ("grass", 20.0),
    },
    "monaco": {
        "root": "Monaco",
        "csv": ROOT / "data" / "tracks" / "monaco.csv",
        "z": ROOT / "data" / "tracks" / "monaco_z.csv",
        "terrain": ROOT / "data" / "tracks" / "monaco_terrain.csv",
        "out": ROOT / "public" / "models" / "monaco_track.glb",
        "source": "bacinger/f1-circuits (MIT) 중심선을 변환. 트랙 폭 가정값(9 m). 고도·지형: EU-DEM·SRTM (Open Topo Data), 터널 구간 고도는 직선 가정",
        "ground": ("City_Ground", "#a39e93"),
        "barriers": True,  # 시가지 서킷 방호벽 + 위쪽 철망
        "runoff": False,
        "ground_tex": ("city_ground", 8.0),
    },
}


def read_centerline(csv: Path, zcsv: Path | None = None):
    """중심선 (x, y, 오른쪽 폭, 왼쪽 폭, 고도 z). 고도 파일이 없으면 z = 0."""
    pts = []
    for line in csv.read_text(encoding="utf-8").splitlines():
        if not line.strip() or line.startswith("#"):
            continue
        x, y, wr, wl = map(float, line.split(","))
        pts.append([x, y, wr, wl, 0.0])
    if zcsv and zcsv.exists():
        zs = [float(l.split(",")[1]) for l in zcsv.read_text().splitlines() if l and not l.startswith(("#", "index"))]
        assert len(zs) == len(pts), "고도 점 개수가 중심선과 다름"
        for p, z in zip(pts, zs):
            p[4] = z
    return [tuple(p) for p in pts]


def read_terrain(path: Path):
    """지형 격자 → (nx, ny, x0, y0, step, z[j][i]) — z 가 None 이면 바다"""
    lines = path.read_text().splitlines()
    meta = next(l for l in lines if l.startswith("# nx="))
    kv = dict(item.split("=") for item in meta[2:].split(","))
    nx, ny, x0, y0, step = int(kv["nx"]), int(kv["ny"]), float(kv["x0"]), float(kv["y0"]), float(kv["step"])
    vals = [l.split(",")[2] for l in lines if l and not l.startswith(("#", "x_m"))]
    # 해발 0.3 m 이하는 바다로 본다: EU-DEM 은 항구 안 바다를 빈칸이 아니라 0 m 로 주는 곳이 있어,
    # 그대로 두면 지형이 바다 면과 같은 높이에서 겹쳐 렌더링이 깨진다.
    def val(v):
        return float(v) if v and float(v) > 0.3 else None

    z = [[val(vals[j * nx + i]) for i in range(nx)] for j in range(ny)]
    return nx, ny, x0, y0, step, z


def sample_terrain(t, x, y):
    """
    지형 격자를 이중선형 보간. 바다(값 없음)는 해발 −1 m 로 보고 섞는다
    → 해안선이 격자 모양 계단이 아니라 부드러운 곡선(고도 0 m 선)이 된다. 격자 밖이면 None.
    """
    nx, ny, x0, y0, step, z = t
    fx, fy = (x - x0) / step, (y - y0) / step
    # 격자 맨 끝 줄·칸(fx == nx−1)도 격자 안이다: 예전에는 이 점을 격자 밖(None → 해발 −1 m)으로 봐서
    # 지형 메시 마지막 줄·칸이 −1 m 로 꺾여 내려가 가장자리에 검은 쐐기 면이 생겼다. 부동소수 오차 1e-6 칸까지 허용
    if -1e-6 <= fx <= nx - 1 + 1e-6:
        fx = min(max(fx, 0.0), nx - 1.0)
    if -1e-6 <= fy <= ny - 1 + 1e-6:
        fy = min(max(fy, 0.0), ny - 1.0)
    i, j = int(math.floor(fx)), int(math.floor(fy))
    i, j = (nx - 2 if i == nx - 1 else i), (ny - 2 if j == ny - 1 else j)
    if i < 0 or j < 0 or fx > nx - 1 or fy > ny - 1:
        return None
    sea = -1.0
    a, b, c, d = (v if v is not None else sea for v in (z[j][i], z[j][i + 1], z[j + 1][i], z[j + 1][i + 1]))
    u, v = fx - i, fy - j
    return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v


# 서로 다른 구간으로 볼 트랙 거리 (m, 가정값): 같은 구간의 앞뒤 점(경사로)은 빼고, 다시 돌아오는 구간만 본다
OTHER_SECTION_M = 80.0
# 깎은 지면을 노면보다 낮추는 깊이 (m, 가정값). 0.3 이면 매끄럽게 보간한 노면 가장자리에서 지형이 수 cm 비어져 나와 0.4
GROUND_DROP = 0.4


def make_ground(raw_pts, t, carve_in=8.0, blend=32.0, smooth_other=False):
    """
    지면 높이 함수 ground(x, y) 를 만든다 (지형 메시·건물·나무가 모두 이 함수를 쓴다).
      트랙 가장자리 + carve_in 안쪽: 노면보다 0.3 m 아래 (노면이 지형에 묻히지 않게)
      그 바깥 blend m 동안: 노면 높이 → 원래 지형으로 부드럽게 (smoothstep)
    가까운 두 구간의 높이가 다를 때 (모나코 미라보~헤어핀: 중심선 10~13 m, 높이 3~6 m 차이):
      가장 가까운 점만 따르면 두 구간 사이에서 지면 높이가 갑자기 바뀌어, 10 m 격자 삼각형이 낮은 도로 위로 기울어 덮었다.
      → 다른 구간(트랙 거리 OTHER_SECTION_M 넘게 떨어진 점)의 깎는 범위 안이면 그 구간 노면 −0.3 m 와 비교해 낮은 쪽을 쓴다.
        높은 도로 가장자리 아래 빈 곳은 옹벽(retaining_wall)으로 막는다.
    반환: (ground 함수, nearest 함수)
    """
    cell = 50.0
    n = len(raw_pts)
    seg = [math.dist(raw_pts[i][:2], raw_pts[(i + 1) % n][:2]) for i in range(n)]
    spacing = sum(seg) / n
    gap_idx = int(OTHER_SECTION_M / spacing)
    hsh = {}
    for i, p in enumerate(raw_pts):
        hsh.setdefault((int(p[0] // cell), int(p[1] // cell)), []).append((i, p))

    def nearest_i(x, y):
        best, bi, bd = None, -1, 1e18
        cx, cy = int(x // cell), int(y // cell)
        for r in range(0, 6):
            for dx in range(-r, r + 1):
                for dy in range(-r, r + 1):
                    if max(abs(dx), abs(dy)) != r:
                        continue
                    for i, p in hsh.get((cx + dx, cy + dy), ()):
                        d = (p[0] - x) ** 2 + (p[1] - y) ** 2
                        if d < bd:
                            best, bi, bd = p, i, d
            if best is not None and math.sqrt(bd) < r * cell:
                break
        return best, bi, (math.sqrt(bd) if best else 1e9)

    def nearest(x, y):
        """가장 가까운 중심선 점과 거리 (공간 해시로 빠르게)"""
        p, _, d = nearest_i(x, y)
        return p, d

    def other_low(x, y, i0, z_raw):
        """
        i0 와 다른 구간(트랙 거리 OTHER_SECTION_M 넘게 떨어진 점)이 (x, y) 에 요구하는 가장 낮은 지면 높이 (없으면 None).
          그 구간 깎는 범위 안: 그 구간 노면 −GROUND_DROP
          그 바깥 blend m 동안: 그 높이 → z_raw(원래 지형)로 부드럽게 (smoothstep). 가장 가까운 구간과 같은 폭·같은 식이라,
          가장 가까운 구간이 바뀌는 자리에서도 min(두 구간 값) 이 양쪽에서 같아 지면이 이어진다.
        smooth_other=False 면 예전 방식(깎는 범위 안에서만 낮춤): 몬차 자산을 바꾸지 않으려고 시가지 서킷(옹벽 있는 곳)만 켠다
        예전에는 깎는 범위 경계에서 바로 z_here 로 바뀌어, 높이가 다른 두 구간 사이 지면에 수십 m 단차가 생겼고
        그 사이 OSM 도로가 벽처럼 꺾였다 (모나코 5 m 구간 경사 100% 이상 76곳)
        """
        low = None
        cx, cy = int(x // cell), int(y // cell)
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for i, p in hsh.get((cx + dx, cy + dy), ()):
                    k = abs(i - i0)
                    if min(k, n - k) <= gap_idx:
                        continue
                    inner = max(p[2], p[3]) + 1.2 + carve_in
                    dd = math.hypot(p[0] - x, p[1] - y)
                    if dd >= inner + (blend if smooth_other else 0.0):
                        continue
                    zo = p[4] - GROUND_DROP
                    if dd < inner:
                        z = zo
                    else:
                        w = (dd - inner) / blend
                        w = w * w * (3 - 2 * w)  # smoothstep
                        z = zo * (1 - w) + z_raw * w
                    low = z if low is None else min(low, z)
        return low

    def seg_z(x, y, i0):
        """가장 가까운 점 양옆 구간에 (x, y) 를 투영해 보간한 노면 높이 (가파른 오르막에서 점 사이 높이차만큼 지형이 솟지 않게)"""
        best, bd = raw_pts[i0][4], 1e18
        for a, b in ((i0 - 1) % n, i0), (i0, (i0 + 1) % n):
            ax, ay, az = raw_pts[a][0], raw_pts[a][1], raw_pts[a][4]
            ex, ey = raw_pts[b][0] - ax, raw_pts[b][1] - ay
            L2 = ex * ex + ey * ey
            w = min(1.0, max(0.0, ((x - ax) * ex + (y - ay) * ey) / L2)) if L2 > 0 else 0.0
            d = (ax + ex * w - x) ** 2 + (ay + ey * w - y) ** 2
            if d < bd:
                best, bd = az + (raw_pts[b][4] - az) * w, d
        return best

    def ground(x, y):
        zt = sample_terrain(t, x, y)
        z = zt if zt is not None else -1.0
        z_raw = z
        p, i0, d = nearest_i(x, y)
        if p is not None:
            half = max(p[2], p[3]) + 1.2
            if d < half + carve_in + blend:
                ztrack = seg_z(x, y, i0) - GROUND_DROP
                if d < half + carve_in:
                    z = ztrack
                else:
                    w = (d - half - carve_in) / blend
                    w = w * w * (3 - 2 * w)  # smoothstep
                    z = ztrack * (1 - w) + z * w
            low = other_low(x, y, i0, z_raw)
            if low is not None and low < z:
                z = low
        return z

    return ground, nearest


def arc_length_u(cols_xy, tile):
    """
    닫힌 고리 측점들의 수평 누적 거리(호 길이)를 질감 가로 좌표 u 로 바꾼다 (옹벽 석재 시안4).
    고리 한 바퀴 길이를 tile 의 정수배로 살짝 늘이거나 줄여(보정), 끝점 u 와 시작점 u 차이가 정수가 되게 한다
    → 고리 연결부에서도 무늬가 끊기지 않는다. 반환: (측점별 u 목록, 한 바퀴 끝의 u (정수))
    """
    n = len(cols_xy)
    s = [0.0]
    for i in range(1, n + 1):
        (x0, y0), (x1, y1) = cols_xy[i - 1], cols_xy[i % n]
        s.append(s[-1] + math.hypot(x1 - x0, y1 - y0))
    total = s[-1]
    turns = max(1, round(total / tile))
    return [v / total * turns for v in s], turns


def retaining_wall(name, pts, normals, offset, ground, mat, thick=0.3, min_drop=0.3, cap_mat=None, tile=None):
    """
    옹벽 (가정 구조): 트랙 가장자리 offset 위치에서 노면 −0.3 m 부터 그 아래 지면 −0.3 m 까지 세운 벽.
    지면이 노면보다 min_drop m (가정값) 넘게 낮은 곳에만 만든다 → 높은 도로 가장자리 아래가 비어 뜬 것처럼 보이지 않게.
    tile 을 주면 옆면에 석재 UV (u = 벽 진행 방향 호 길이, v = 높이, 둘 다 tile m 마다 반복) 를,
    cap_mat 을 주면 윗면(캡)에 그 재질(단색)을 쓴다. 둘 다 없으면 예전과 같다.
    """
    bm = bmesh.new()
    n = len(pts)
    cols = []
    for i in range(n):
        x, y, zc = pts[i][0], pts[i][1], pts[i][4]
        nx, ny = normals[i]
        a = offset(i)
        b = a + (1 if a > 0 else -1) * thick
        xa, ya, xb, yb = x + a * nx, y + a * ny, x + b * nx, y + b * ny
        zg = min(ground(xa, ya), ground(xb, yb)) - 0.3
        top = zc - 0.3
        cols.append((top - zg > min_drop, xa, ya, xb, yb, top, zg))
    if tile:
        # 측점 = 벽 두께 가운데. 벽이 없는 구간도 포함해 고리 전체로 누적 → 벽 조각이 어디서 다시 시작해도 무늬가 이어짐
        us, turns = arc_length_u([((c[1] + c[3]) / 2, (c[2] + c[4]) / 2) for c in cols], tile)
        uv_layer = bm.loops.layers.uv.verify()
    count = 0
    for i in range(n):
        c1, c2 = cols[i], cols[(i + 1) % n]
        if not (c1[0] or c2[0]):
            continue
        q = []
        for c in (c1, c2):
            _, xa, ya, xb, yb, top, zg = c
            zg = min(zg, top - 0.01)
            q.append([bm.verts.new(v) for v in ((xa, ya, zg), (xa, ya, top), (xb, yb, top), (xb, yb, zg))])
        r1, r2 = q
        for k in range(3):
            f = bm.faces.new((r1[k], r1[k + 1], r2[k + 1], r2[k]))
            if cap_mat is not None and k == 1:
                f.material_index = 1  # 윗면(캡): 단색 재질
            if tile:
                # 고리 끝(i = n−1 → 0) 에서는 다음 측점 u 를 한 바퀴 끝 값(정수)으로 써서 되감기지 않게 한다
                u1, u2 = us[i], (us[i + 1] if i + 1 < n else turns)
                for loop in f.loops:
                    u = u1 if loop.vert in r1 else u2
                    loop[uv_layer].uv = (u, loop.vert.co.z / tile) if k != 1 else (u, 0.0)
        count += 1
    if not count:
        bm.free()
        return None
    obj = mesh_object(name, bm, mat)
    if cap_mat is not None:
        obj.data.materials.append(cap_mat)
    return obj


def build_terrain(name, raw_pts, t, mat, step=10.0, tile=20.0, smooth_other=False):
    """지형 메시: 지형 격자를 step 간격으로 보간 + 트랙 주변 깎기 (make_ground). 질감은 위에서 투영(tile m 마다 반복)"""
    nx, ny, x0, y0, gstep, _ = t
    ground, _ = make_ground(raw_pts, t, smooth_other=smooth_other)
    mx, my = int((nx - 1) * gstep / step) + 1, int((ny - 1) * gstep / step) + 1
    bm = bmesh.new()
    verts = [[bm.verts.new((x0 + i * step, y0 + j * step, ground(x0 + i * step, y0 + j * step))) for i in range(mx)] for j in range(my)]
    for j in range(my - 1):
        for i in range(mx - 1):
            bm.faces.new((verts[j][i], verts[j][i + 1], verts[j + 1][i + 1], verts[j + 1][i]))
    apply_uv(bm, planar_uv(tile))
    obj = mesh_object(name, bm, mat)
    for f in obj.data.polygons:
        f.use_smooth = True
        if f.normal.z < 0:
            f.flip()
    # 지형은 높이 면(위에서만 보는 판)이라 뒷면을 그리지 않는다(GLB doubleSided=false).
    # 양면이면 지형 가장자리 밖·아래에서 볼 때 아랫면이 검은 쐐기처럼 보였다
    mat.use_backface_culling = True
    return obj


def catmull_rom_closed(pts, sub=2):
    """닫힌 Catmull–Rom 곡선으로 점을 sub 배로 늘린다 (노면 가장자리를 매끄럽게)"""
    n = len(pts)
    out = []
    for i in range(n):
        p0, p1, p2, p3 = (pts[(i + k) % n] for k in (-1, 0, 1, 2))
        for s in range(sub):
            t = s / sub
            t2, t3 = t * t, t * t * t
            out.append(
                tuple(
                    0.5 * (2 * p1[j] + (-p0[j] + p2[j]) * t + (2 * p0[j] - 5 * p1[j] + 4 * p2[j] - p3[j]) * t2 + (-p0[j] + 3 * p1[j] - 3 * p2[j] + p3[j]) * t3)
                    for j in range(len(p1))
                )
            )
    return out


def frames(pts):
    """각 점의 왼쪽 법선 (진행 방향을 반시계 90° 돌린 단위벡터) 과 곡률"""
    n = len(pts)
    normals, curv = [], []
    for i in range(n):
        a, b = pts[(i - 1) % n], pts[(i + 1) % n]
        tx, ty = b[0] - a[0], b[1] - a[1]
        L = math.hypot(tx, ty)
        normals.append((-ty / L, tx / L))
    for i in range(n):
        a, b = pts[(i - 2) % n], pts[(i + 2) % n]
        h1 = math.atan2(pts[i][1] - a[1], pts[i][0] - a[0])
        h2 = math.atan2(b[1] - pts[i][1], b[0] - pts[i][0])
        d = (h2 - h1 + math.pi) % (2 * math.pi) - math.pi
        curv.append(d / (math.hypot(b[0] - a[0], b[1] - a[1]) / 2))
    return normals, curv


KERB_GAP_FILL = 12.0  # 연석 사이 이보다 짧은 빈틈(m)은 이어 붙인다 (가정값)
KERB_MIN_RUN = 8.0  # 이보다 짧은 연석 조각(m)은 없앤다 (가정값)


def smooth_mask(pts, flags):
    """
    연석 위치(점별 참/거짓)를 다듬는다: 곡률이 문턱값 근처에서 흔들려 연석이 띄엄띄엄 끊기던 것을 막는다.
    닫힌 고리에서 KERB_GAP_FILL m 보다 짧은 빈틈은 메우고, 그 뒤 KERB_MIN_RUN m 보다 짧은 조각은 지운다.
    """
    n = len(pts)
    seg = [math.dist(pts[i][:2], pts[(i + 1) % n][:2]) for i in range(n)]

    def runs(f, val):
        if all(x == val for x in f):
            return []
        start = next(i for i in range(n) if f[i] != val)  # val 이 아닌 곳에서 시작해 고리를 돈다
        out, i, k = [], start, 0
        while k < n:
            if f[i] == val:
                r = []
                while f[i] == val and k < n:
                    r.append(i)
                    i = (i + 1) % n
                    k += 1
                out.append(r)
            else:
                i = (i + 1) % n
                k += 1
        return out

    f = list(flags)
    for r in runs(f, False):
        if sum(seg[i] for i in r) < KERB_GAP_FILL:
            for i in r:
                f[i] = True
    for r in runs(f, True):
        if sum(seg[i] for i in r) < KERB_MIN_RUN:
            for i in r:
                f[i] = False
    return f


FOLD_LIMIT = 0.95  # 띠 바깥 거리 × 곡률 상한 (가정값: 1 이면 곡률 중심에서 접힘. 0.8·0.6 은 띠가 너무 줄어 잔디가 비쳐 보였다)


def strip(name, pts, normals, inner, outer, z, mat, mask=None, mat_alt=None, alt_len=1, uv=None, zfun=None, lat_step=None, curv=None):
    """
    가장자리를 따라가는 띠. inner/outer: 각 점에서 왼쪽 법선 방향 거리 (함수 i → m).
    mask(i) 가 False 인 구간은 만들지 않는다. mat_alt 가 있으면 alt_len 칸마다 재질을 번갈아 쓴다.
    uv = (가로 타일 m, 세로 타일 m) 이면 질감이 길을 따라 반복되게 UV 를 준다.
    zfun(x, y) 를 주면 노면 높이 대신 그 높이(+z)에 놓는다 (지형을 따라가는 런오프·자갈밭).
    lat_step (m) 를 주면 폭 방향을 그 간격 이하의 칸으로 나눈다.
      이유: 칸 하나가 트랙 폭 전체(모나코 약 9 m)면, 급한 코너에서 안쪽 변이 바깥쪽 변보다 훨씬 짧은 사각형이 되고
      앞뒤 단면 높이(zc)가 다른 사각형이 비틀린 채 삼각형 두 개로 나뉘어, 안쪽을 지나는 선에서 경사가 톱니처럼 바뀐다
      (모나코 미라보 내리막 s≈518 m: 1 m 마다 −15 % → −32 % → −22 %, 차체가 도로를 최대 13.5 cm 뚫음).
      폭을 잘게 나누면 칸마다 비틀림이 작아진다. 단면이 가로로 평평하다는 기존 가정(높이 = 그 단면의 zc)은 그대로.
    curv (곡률 목록) 를 주면 넓은 띠(런오프·자갈밭)가 다음 코너 안쪽으로 넘어갈 때 접히지 않게 한다:
      왼쪽 법선 방향 거리 off 가 off × 곡률 > FOLD_LIMIT 이면 그 값으로 줄이고, 그래도 뒤집힌 사각형(평면 넓이 부호가 반대)은 만들지 않는다.
      예전: 몬차 시케인에서 12~28 m 띠가 반대편 코너 안쪽에서 접혀 검은 쐐기·방사형 선이 보였다.
    """
    if curv is not None:
        _in, _out = inner, outer

        def _clamp(o, i):
            c = curv[i]
            return min(o, FOLD_LIMIT / c) if c * o > FOLD_LIMIT and c > 0 else (max(o, FOLD_LIMIT / c) if c * o > FOLD_LIMIT and c < 0 else o)

        inner = lambda i: _clamp(_in(i), i)  # noqa: E731
        outer = lambda i: _clamp(_out(i), i)  # noqa: E731
    bm = bmesh.new()
    n = len(pts)
    K = 1
    if lat_step:
        K = max(1, math.ceil(max(abs(outer(i) - inner(i)) for i in range(n)) / lat_step))
    cols = [[] for _ in range(K + 1)]  # cols[0] = 안쪽 가장자리, cols[K] = 바깥쪽
    for i in range(n):
        x, y, zc = pts[i][0], pts[i][1], pts[i][4]
        nx, ny = normals[i]
        for k in range(K + 1):
            off = inner(i) + (outer(i) - inner(i)) * k / K
            px, py = x + off * nx, y + off * ny
            pz = (zfun(px, py, i) if zfun else zc) + z
            cols[k].append(bm.verts.new((px, py, pz)))
    # 길이 방향 누적 거리 (질감 세로 좌표)
    sd = [0.0]
    for i in range(1, n + 1):
        sd.append(sd[-1] + math.dist(pts[i - 1][:2], pts[i % n][:2]))
    def _area2(q):
        return sum(q[m].co.x * q[(m + 1) % 4].co.y - q[(m + 1) % 4].co.x * q[m].co.y for m in range(4))

    quads = []
    for i in range(n):
        j = (i + 1) % n
        if mask and not (mask(i) and mask(j)):
            continue
        for k in range(K):
            quads.append(((cols[k][i], cols[k + 1][i], cols[k + 1][j], cols[k][j]), i, k))
    tris = None
    if curv is not None and quads:
        # 대부분의 사각형과 넓이 부호가 반대이거나 거의 0 인 것(접힌 곳)은 만들지 않는다 (임계 0.05 m² 는 가정값).
        # 오목한 사각형은 대각선을 잘못 고르면 삼각형 하나가 뒤집히므로, 두 삼각형이 모두 바른 쪽 대각선을 직접 고른다
        sgn = 1 if sum(1 if _area2(q) > 0 else -1 for q, _, _ in quads) > 0 else -1
        tris = []
        for q, i, k in quads:
            if _area2(q) * sgn <= 0.1:
                continue
            for c in (((0, 1, 2), (0, 2, 3)), ((0, 1, 3), (1, 2, 3))):
                if all(_area2([q[m] for m in t] + [q[t[0]]]) * sgn > 0.02 for t in c):
                    tris += [(q, i, k, t) for t in c]
                    break
    faces = []
    if tris is not None:
        for q, i, k, t in tris:
            f = bm.faces.new([q[m] for m in t])
            faces.append((f, i, k, t))
            if mat_alt is not None:
                f.material_index = (i // alt_len) % 2
    else:
        for q, i, k in quads:
            f = bm.faces.new(q)
            faces.append((f, i, k, (0, 1, 2, 3)))
            if mat_alt is not None:
                f.material_index = (i // alt_len) % 2
    if uv:
        tu, tv = uv
        layer = bm.loops.layers.uv.verify()
        def lat(i, k):
            return (inner(i) + (outer(i) - inner(i)) * k / K) / tu

        for f, i, k, t in faces:
            j = (i + 1) % n
            vals = [(lat(i, k), sd[i] / tv), (lat(i, k + 1), sd[i] / tv), (lat(j, k + 1), sd[i + 1] / tv), (lat(j, k), sd[i + 1] / tv)]
            for loop, val in zip(f.loops, [vals[m] for m in t]):
                loop[layer].uv = val
    bm.normal_update()
    obj = mesh_object(name, bm, mat)
    if mat_alt is not None:
        obj.data.materials.append(mat_alt)
    # 윗면이 +Z 를 보도록 (recalc 가 뒤집었을 수 있음)
    for p in obj.data.polygons:
        if p.normal.z < 0:
            p.flip()
    return obj


def fence_strip(name, pts, normals, offset, z0, height, mat, mask=None):
    """철망 펜스: 트랙을 따라가는 세로 띠 (투명 질감, 3 m 마다 반복)"""
    bm = bmesh.new()
    n = len(pts)
    bot, top, sd = [], [], [0.0]
    for i in range(n):
        x, y, zc = pts[i][0], pts[i][1], pts[i][4]
        nx, ny = normals[i]
        px, py = x + offset(i) * nx, y + offset(i) * ny
        bot.append(bm.verts.new((px, py, zc + z0)))
        top.append(bm.verts.new((px, py, zc + z0 + height)))
        if i:
            sd.append(sd[-1] + math.dist(pts[i - 1][:2], pts[i][:2]))
    sd.append(sd[-1] + math.dist(pts[-1][:2], pts[0][:2]))
    layer = bm.loops.layers.uv.verify()
    for i in range(n):
        j = (i + 1) % n
        if mask and not (mask(i) and mask(j)):
            continue
        f = bm.faces.new((bot[i], bot[j], top[j], top[i]))
        for loop, val in zip(f.loops, ((sd[i] / 3, 0), (sd[i + 1] / 3, 0), (sd[i + 1] / 3, height / 3), (sd[i] / 3, height / 3))):
            loop[layer].uv = val
    return mesh_object(name, bm, mat)


def read_racing_line(track_id: str):
    p = ROOT / "data" / "tracks" / f"{track_id}_racingline.csv"
    if not p.exists():
        return []
    return [tuple(map(float, l.split(",")[1:3])) for l in p.read_text().splitlines() if l and not l.startswith(("#", "s_m"))]


def oriented_box(name, center, size, heading, mat):
    """진행 방향(heading, 라디안)으로 돌린 상자. 원점에서 만든 뒤 위치·회전을 준다."""
    o = box(name, (0, 0, 0), size, mat)
    o.location = center
    o.rotation_euler[2] = heading
    return o


GRID_SLOTS = 20  # 출발 그리드 칸 수 (가정)
GRID_SPACING = 8.0  # 칸 사이 앞뒤 간격 m (가정)
GRID_OFFSET = 2.5  # 좌우로 엇갈리는 거리 m (가정)


# 모나코 수영장 쪽 직선 오른쪽: 방호벽 바깥과 부두 지형 사이로 바다가 들어와 도로가 다리처럼 보이던 곳.
# Blender (x, y) 범위 = Three.js x −260~−215, z 255~300 (조사 레이캐스트에서 바다가 맞은 x −230~−248, z 267~287 + 여유 10 m, 가정값)
APRON_BOX_MONACO = (-260.0, -215.0, -300.0, -255.0)
APRON_MAX_W = 20.0  # 에이프런 최대 폭 m (가정값: 조사 화면에서 만 폭 약 0~15 m 로 추정 + 여유)
APRON_STEP = 0.25  # 지형 경계를 찾는 바깥 방향 탐색 간격 m (가정값)
APRON_LAND = 0.1  # 지면이 해발 이 값 이상이면 바다 위로 드러난 지형으로 본다 m (가정값: 바다 면 윗면 0 m + 여유)
APRON_SKIRT = 0.1  # 에이프런 바깥 가장자리 세로 면을 지면보다 이만큼 더 내려 지형 속에 묻는다 m (가정값)
APRON_MIN_W = 0.3  # 이보다 좁은 단면은 만들지 않는다 m (가정값)


def edge_apron(name, pts, normals, inner, ground, box, mat, tile=None):
    """
    방호벽 바깥 ~ 지형 경계를 채우는 비주행용 콘크리트 띠 (가정 구조, 실제 부두 모양 자료 없음).
    원인: make_ground 가 트랙 주변 지면을 노면 − 0.3 m 이하로 깎는데, 이 구간은 노면이 해발 0.3~0.4 m 라 깎인 지면이 해발 약 −0.07~0.2 m,
      즉 바다 면(해발 0 m)과 거의 같은 높이가 되어 바다가 드러나고 지형과 바다 면이 겹쳐 깜빡였다.
    단면마다 안쪽 가장자리는 방호벽 바깥면(inner(i))과 같은 자리, 바깥으로 APRON_STEP 씩 가며 지면이 해발 APRON_LAND 이상이 되는 곳까지.
    바깥 가장자리에는 노면 높이에서 지면 − APRON_SKIRT 까지 내려가는 세로 면(name_Edge)을 붙여, 옆에서 띠 아래가 비어 보이지 않게 한다.
    높이는 그 단면의 노면 높이 zc (strip 과 같은 방식) → 길이 방향 경사를 따른다. 폭 방향 1 m 칸 (노면과 같은 가정값).
    이름이 Track_Asphalt·표시(DECALS)와 달라 주행 표면·물리 계산에는 들어가지 않는다.
    """
    x0, x1, y0, y1 = box
    n = len(pts)
    width = [0.0] * n
    for i in range(n):
        x, y, zc = pts[i][0], pts[i][1], pts[i][4]
        nx, ny = normals[i]
        sgn = 1 if inner(i) > 0 else -1
        a = inner(i)
        if not (x0 <= x + a * nx <= x1 and y0 <= y + a * ny <= y1):
            continue
        d = 0.0
        while d < APRON_MAX_W:
            o = a + sgn * d
            if ground(x + o * nx, y + o * ny) >= APRON_LAND:
                break
            d += APRON_STEP
        o = a + sgn * d
        if d >= APRON_MIN_W and x0 <= x + o * nx <= x1 and y0 <= y + o * ny <= y1:
            width[i] = d
    sgn_of = lambda i: 1 if inner(i) > 0 else -1  # noqa: E731
    obj = strip(name, pts, normals, inner, lambda i: inner(i) + sgn_of(i) * width[i], 0.0, mat, mask=lambda i: width[i] > 0, uv=(4.0, 4.0), lat_step=1.0)
    obj["note"] = "비주행 에이프런 — 가정 구조 (방호벽 바깥 ~ 지형 경계, 폭은 지면 높이로 단면마다 결정)"
    # 바깥 가장자리 세로 면 (연속 구간만)
    bm = bmesh.new()
    ring = {}
    for i in range(n):
        if width[i] > 0:
            x, y, zc = pts[i][0], pts[i][1], pts[i][4]
            nx, ny = normals[i]
            o = inner(i) + sgn_of(i) * width[i]
            px, py = x + o * nx, y + o * ny
            ring[i] = (bm.verts.new((px, py, zc)), bm.verts.new((px, py, ground(px, py) - APRON_SKIRT)))
    for i in ring:
        j = (i + 1) % n
        if j in ring:
            bm.faces.new((ring[i][0], ring[j][0], ring[j][1], ring[i][1]))
    edge = mesh_object(name + "_Edge", bm, mat)
    if tile:
        # 지형(Terrain)과 같은 재질을 쓸 때: 지형과 똑같이 위에서 투영한 UV (x / tile, y / tile) 로 덮어써
        # 질감 무늬가 경계에서 지형과 이어지게 한다 (build_terrain 의 planar_uv(tile) 과 같은 규칙)
        for o in (obj, edge):
            me = o.data
            uvl = me.uv_layers[0] if me.uv_layers else me.uv_layers.new()
            for loop in me.loops:
                co = me.vertices[loop.vertex_index].co
                uvl.data[loop.index].uv = (co.x / tile, co.y / tile)
    print(f"{name}: 단면 {sum(1 for w in width if w > 0)}개, 폭 {min((w for w in width if w > 0), default=0):.2f}~{max(width):.2f} m")
    return obj, edge


def wall(name, pts, normals, offset, height, thick, mat):
    """트랙을 따라가는 방호벽 (offset: 각 점에서 왼쪽 법선 방향 거리 함수, 벽 안쪽 면 위치)"""
    bm = bmesh.new()
    n = len(pts)
    sgn = lambda i: 1 if offset(i) > 0 else -1  # noqa: E731  바깥쪽 방향
    rings = []
    for i in range(n):
        x, y, zc = pts[i][0], pts[i][1], pts[i][4]
        nx, ny = normals[i]
        a = offset(i)
        b = a + sgn(i) * thick
        rings.append([bm.verts.new((x + d * nx, y + d * ny, zc + z)) for d, z in ((a, -0.3), (a, height), (b, height), (b, -0.3))])
    for i in range(n):
        r1, r2 = rings[i], rings[(i + 1) % n]
        for k in range(3):
            bm.faces.new((r1[k], r1[k + 1], r2[k + 1], r2[k]))
    return mesh_object(name, bm, mat)


TUNNEL_HEIGHT = 6.5  # 터널 안 높이 (m) — 가정값 (출처 없음)


def find_tunnels(track_id: str, raw):
    """
    OSM 데이터에서 서킷이 지나는 터널 구간(중심선 점 번호 범위)을 찾는다.
    조건: tunnel=yes 인 레이스 도로·일반 도로 중, 점 3개 이상이 서킷 중심선 12 m 안에 있는 것
    (서킷 아래를 가로지르는 지하도는 중심선 근처 점이 1~2개뿐이라 걸러진다)
    """
    osm_path = ROOT / "data" / "osm" / f"{track_id}.json"
    if not osm_path.exists():
        return []
    import json

    from geo import latlon_to_local

    to_xy = latlon_to_local(track_id)
    n = len(raw)
    ranges = []
    for el in json.loads(osm_path.read_text())["elements"]:
        t = el.get("tags", {})
        if t.get("tunnel") != "yes" or t.get("highway") not in ("raceway", "primary", "secondary", "tertiary", "unclassified"):
            continue
        idx = []
        for p in el.get("geometry", []):
            x, y = to_xy(p["lat"], p["lon"])
            j = min(range(n), key=lambda k: (raw[k][0] - x) ** 2 + (raw[k][1] - y) ** 2)
            if math.dist(raw[j][:2], (x, y)) < 12:
                idx.append(j)
        if len(idx) >= 3:
            ranges.append([min(idx), max(idx), t.get("name", "")])
    # 겹치거나 맞닿은 구간 합치기
    ranges.sort()
    merged = []
    for a, b, name in ranges:
        if merged and a <= merged[-1][1] + 2:
            merged[-1][1] = max(merged[-1][1], b)
            merged[-1][2] = merged[-1][2] or name
        else:
            merged.append([a, b, name])
    return merged


def tunnel_mesh(name, pts, normals, i0, i1, inner_l, inner_r, mat, light_mat):
    """
    터널: 점 i0 ~ i1 구간에 양쪽 벽 + 천장 + 위 덮개 (두께 1 m), 입구·출구 테두리.
    안쪽 면이 보이도록 재질은 양면 (Three.js 에서 차를 따라 터널 안에 들어가도 벽이 보임).
    """
    bm = bmesh.new()
    H, T = TUNNEL_HEIGHT, 1.0
    rings = []
    for i in range(i0, i1 + 1):
        x, y, zc = pts[i][0], pts[i][1], pts[i][4]
        nx, ny = normals[i]
        L, R = inner_l(i), inner_r(i)  # 왼쪽(+)·오른쪽(−) 안쪽 벽 위치
        prof = [(R - T, -0.5), (R - T, H + T), (L + T, H + T), (L + T, -0.5), (L, -0.5), (L, H), (R, H), (R, -0.5)]
        rings.append([bm.verts.new((x + d * nx, y + d * ny, zc + z)) for d, z in prof])
    m = len(rings[0])
    for r1, r2 in zip(rings, rings[1:]):
        for k in range(m):
            bm.faces.new((r1[k], r1[(k + 1) % m], r2[(k + 1) % m], r2[k]))
    bm.faces.new(rings[0])  # 입구·출구 테두리(단면 링을 면으로 막지 않고 테두리만 남기기 위해 아래에서 안쪽 면 제거)
    bm.faces.new(list(reversed(rings[-1])))
    obj = mesh_object(name, bm, mat)
    # 끝 단면 면은 통로까지 막으므로 지우고, 테두리 띠만 남긴다
    bm2 = bmesh.new()
    bm2.from_mesh(obj.data)
    bm2.faces.ensure_lookup_table()
    end_faces = [f for f in bm2.faces if len(f.verts) == m]
    bmesh.ops.delete(bm2, geom=end_faces, context="FACES_ONLY")
    for ring in (0, len(rings) - 1):
        base = ring * m
        bm2.verts.ensure_lookup_table()
        v = bm2.verts
        # 바깥 링(0..3)과 안쪽 링(4..7) 사이를 잇는 테두리: 왼쪽 벽, 천장, 오른쪽 벽
        quads = [(0, 1, 6, 7), (1, 2, 5, 6), (2, 3, 4, 5)]
        for q in quads:
            f = [v[base + k] for k in q]
            try:
                bm2.faces.new(f if ring == 0 else list(reversed(f)))
            except ValueError:
                pass
    bm2.to_mesh(obj.data)
    bm2.free()
    mat.use_backface_culling = False
    # 천장 조명 (10 m 간격, 빛나는 재질)
    lb = bmesh.new()
    step = max(1, int(10 / max(1e-6, math.dist(pts[i0][:2], pts[i0 + 1][:2]))))
    for i in range(i0 + 1, i1, step):
        x, y, zc = pts[i][0], pts[i][1], pts[i][4]
        nx, ny = normals[i]
        c = (inner_l(i) + inner_r(i)) / 2
        cx, cy = x + c * nx, y + c * ny
        tx, ty = ny, -nx
        q = [lb.verts.new((cx + a * tx + b * nx, cy + a * ty + b * ny, zc + H - 0.05)) for a, b in ((-1.2, -0.15), (1.2, -0.15), (1.2, 0.15), (-1.2, 0.15))]
        lb.faces.new(q)
    lights = mesh_object(f"{name}_Lights", lb, light_mat)
    for p in lights.data.polygons:
        if p.normal.z > 0:
            p.flip()  # 아래(도로 쪽)를 향하게
    return obj, lights


def build(track_id: str = "monza"):
    cfg = TRACKS[track_id]
    reset_scene()
    tex = make_textures()
    asphalt = textured_material("Asphalt", tex["asphalt"], 0.88)
    rubber = textured_material("Rubber_Line", tex["rubber"], 0.7)
    white = material("Line_White", "#f3f4f6", 0.6)
    red = material("Kerb_Red", "#c81e1e", 0.6)
    gtex, gtile = cfg["ground_tex"]
    grass = textured_material(cfg["ground"][0], tex[gtex], 0.95)
    barrier = textured_material("Barrier", tex["concrete"], 0.7)
    fence_mat = textured_material("Catch_Fence", tex["fence"], 0.5, alpha=True, metallic=0.6)
    gravel_mat = textured_material("Gravel", tex["gravel"], 0.98)
    runoff_mat = textured_material("Runoff_Asphalt", tex["concrete"], 0.85)
    # 옹벽 석재 (모나코만, 시안4) — 색·줄눈·돌 크기·타일은 프로젝트용 가정 연출 (textures.stone_wall)
    stone_mat = textured_material("Retaining_Wall_Stone", tex["stone_wall"], 0.85)
    stone_cap = material("Retaining_Wall_Cap", "#%02x%02x%02x" % STONE_MORTAR, 0.9)  # 윗면: 줄눈색 단색 (가정 연출)
    gantry_mat = material("Gantry", "#3b3f46", 0.5, 0.4)
    lamp_mat = material("Start_Lamp", "#3a0808", 0.3)

    root = empty(
        cfg["root"],
        extras={
            "role": "trackRoot",
            "source": cfg["source"],
            "coords": "data (x,y) m = Blender (X,Y) = Three.js (x, 0, -y)",
        },
    )
    raw = read_centerline(cfg["csv"], cfg["z"])
    pts = catmull_rom_closed(raw, 2)
    normals, curv = frames(pts)
    # 왼쪽 폭 wl = +, 오른쪽 폭 wr = −
    wl = lambda i: pts[i][3]  # noqa: E731
    wr = lambda i: -pts[i][2]  # noqa: E731

    objs = []
    # 폭 방향 1 m 칸 (가정값: 급한 코너 안쪽 비틀림을 줄일 만큼 잘게, 삼각형 수는 약 10배)
    # 노면 폭 방향 1 m 분할(가정값)은 모나코 비틀림 수정용(9eb5ef2: 시가지 서킷 GLB 만 다시 만들고 몬차는 그대로 둠).
    # 몬차는 넓고 완만한 코너라 비틀림 문제가 없어, 그때 의도대로 나누지 않는다 (몬차 GLB 를 다시 만들 때 노면 삼각형 15배 증가 방지)
    objs.append(strip("Track_Asphalt", pts, normals, wr, wl, 0.0, asphalt, uv=(4.0, 4.0), lat_step=1.0 if cfg["barriers"] else None))
    line_w = 0.25
    objs.append(strip("Track_Line_L", pts, normals, lambda i: wl(i) - line_w - 0.1, lambda i: wl(i) - 0.1, 0.006, white))
    objs.append(strip("Track_Line_R", pts, normals, lambda i: wr(i) + 0.1, lambda i: wr(i) + line_w + 0.1, 0.006, white))

    # 연석: 반지름 150 m 보다 급한 코너의 안쪽 (왼쪽으로 돌면 왼쪽 가장자리)
    tight = lambda i: abs(curv[i]) > 1 / 150  # noqa: E731
    kerb_w = 1.2
    kerb_l = smooth_mask(pts, [tight(i) and curv[i] > 0 for i in range(len(pts))])
    kerb_r = smooth_mask(pts, [tight(i) and curv[i] < 0 for i in range(len(pts))])
    objs.append(
        strip("Track_Kerbs_L", pts, normals, lambda i: wl(i), lambda i: wl(i) + kerb_w, 0.02, red, lambda i: kerb_l[i], white, 1)
    )
    objs.append(
        strip("Track_Kerbs_R", pts, normals, lambda i: wr(i) - kerb_w, lambda i: wr(i), 0.02, red, lambda i: kerb_r[i], white, 1)
    )

    # 출발선 (데이터 첫 점)
    x0, y0 = raw[0][0], raw[0][1]
    nx, ny = normals[0]
    tx, ty = ny, -nx  # 진행 방향
    bm = bmesh.new()
    corners = []
    for a, b in ((-raw[0][2], -0.5), (raw[0][3], -0.5), (raw[0][3], 0.5), (-raw[0][2], 0.5)):
        corners.append(bm.verts.new((x0 + a * nx + b * tx, y0 + a * ny + b * ty, raw[0][4] + 0.008)))
    bm.faces.new(corners)
    objs.append(mesh_object("StartLine", bm, white))

    # ── 고무 자국: 물리 엔진의 레이싱 라인(…_racingline.csv)을 따라 어두운 띠 (폭 2 m) ──
    rl = read_racing_line(track_id)
    if rl:
        cell = 20.0
        hsh = {}
        for k, p in enumerate(pts):
            hsh.setdefault((int(p[0] // cell), int(p[1] // cell)), []).append(k)

        def ztrack(x, y):
            best, bd = 0, 1e18
            for dx in (-1, 0, 1):
                for dy in (-1, 0, 1):
                    for k in hsh.get((int(x // cell) + dx, int(y // cell) + dy), ()):
                        d = (pts[k][0] - x) ** 2 + (pts[k][1] - y) ** 2
                        if d < bd:
                            best, bd = k, d
            # 가장 가까운 점 앞뒤 선분에 수직으로 내려 높이를 선형 보간 (계단 모양 방지)
            n = len(pts)
            bz, bdist = pts[best][4], 1e18
            for a, b in ((best - 1) % n, best), (best, (best + 1) % n):
                ax, ay, az = pts[a][0], pts[a][1], pts[a][4]
                ex, ey = pts[b][0] - ax, pts[b][1] - ay
                L2 = ex * ex + ey * ey or 1e-9
                w = min(1.0, max(0.0, ((x - ax) * ex + (y - ay) * ey) / L2))
                d = (ax + ex * w - x) ** 2 + (ay + ey * w - y) ** 2
                if d < bdist:
                    bz, bdist = az + (pts[b][4] - az) * w, d
            return bz

        rpts = [(x, y, 0, 0, ztrack(x, y)) for x, y in rl]
        rnorm, _ = frames(rpts)
        objs.append(strip("Track_Rubber", rpts, rnorm, lambda i: -1.0, lambda i: 1.0, 0.02, rubber, uv=(2.0, 6.0)))

    # ── 출발 그리드 박스 (출발선 뒤, 좌우로 엇갈림) — 칸 수·간격은 가정값 ──
    def frame_back(d):
        """출발선에서 뒤쪽으로 d m 떨어진 곳의 (x, y, z, 진행 방향 단위벡터, 왼쪽 법선)"""
        acc, i = 0.0, 0
        n = len(pts)
        while True:
            a, b = pts[(-i) % n], pts[(-i - 1) % n]
            seg = math.dist(a[:2], b[:2])
            if acc + seg >= d:
                w = (d - acc) / seg
                x, y, z = a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w, a[4] + (b[4] - a[4]) * w
                tx, ty = (a[0] - b[0]) / seg, (a[1] - b[1]) / seg  # 진행 방향 (앞쪽)
                return x, y, z, (tx, ty), (-ty, tx)
            acc += seg
            i += 1

    gb = bmesh.new()

    def quad(cx, cy, z, t, nrm, along0, along1, lat0, lat1):
        vs = [gb.verts.new((cx + t[0] * a + nrm[0] * l, cy + t[1] * a + nrm[1] * l, z + 0.009)) for a, l in ((along0, lat0), (along1, lat0), (along1, lat1), (along0, lat1))]
        gb.faces.new(vs)

    for k in range(GRID_SLOTS):
        d = 6.0 + GRID_SPACING * k
        x, y, z, t, nrm = frame_back(d)
        lat = GRID_OFFSET if k % 2 == 0 else -GRID_OFFSET
        quad(x, y, z, t, nrm, -0.12, 0.0, lat - 1.1, lat + 1.1)  # 앞 가로선
        quad(x, y, z, t, nrm, -1.3, -0.12, lat - 1.1, lat - 0.98)  # 왼쪽 세로선
        quad(x, y, z, t, nrm, -1.3, -0.12, lat + 0.98, lat + 1.1)  # 오른쪽 세로선
    grid_obj = mesh_object("Start_Grid", gb, white)
    for p_ in grid_obj.data.polygons:
        if p_.normal.z < 0:
            p_.flip()
    objs.append(grid_obj)

    # ── 출발 신호등 갠트리 (출발선 위, 기둥 2개 + 가로대 + 신호등 5쌍) — 가상 디자인 ──
    heading = math.atan2(ty, tx)
    zl = raw[0][4]
    left_off = raw[0][3] + 4.0
    right_off = -raw[0][2] - 4.0
    for nm, off in (("L", left_off), ("R", right_off)):
        objs.append(oriented_box(f"Gantry_Post_{nm}", (x0 + off * nx, y0 + off * ny, zl + 3.6), (0.6, 0.6, 7.2), heading, gantry_mat))
    mid = (left_off + right_off) / 2
    span = left_off - right_off
    beam = oriented_box("Gantry_Beam", (x0 + mid * nx, y0 + mid * ny, zl + 7.0), (0.5, span, 0.6), heading, gantry_mat)
    objs.append(beam)
    objs.append(oriented_box("Gantry_LightPanel", (x0 + mid * nx, y0 + mid * ny, zl + 6.1), (0.4, 3.0, 1.0), heading, gantry_mat))
    for k in range(5):
        lo = mid + (k - 2) * 0.55
        for zz in (5.85, 6.35):
            objs.append(oriented_box(f"Start_Lamp_{k}_{zz}", (x0 + lo * nx - 0.21 * tx, y0 + lo * ny - 0.21 * ty, zl + zz), (0.05, 0.36, 0.36), heading, lamp_mat))

    # 지형: 고도 격자로 만든 땅 (트랙 주변은 노면 높이에 맞춰 깎음). 지형 파일이 없으면 평평한 판.
    xs = [p[0] for p in raw]
    ys = [p[1] for p in raw]
    if cfg["terrain"].exists():
        terr = read_terrain(cfg["terrain"])
        # 시가지 서킷: 방호벽 바로 바깥이 가파른 언덕이라 10 m 격자 삼각형이 노면 옆 보도로 솟아 나옴 → 5 m 격자 (가정값)
        objs.append(build_terrain("Terrain", raw, terr, grass, step=5.0 if cfg["barriers"] else 10.0, tile=gtile, smooth_other=cfg["barriers"]))
        if any(v is None for row in terr[5] for v in row):
            sea = material("Sea", "#1f5f8b", 0.15)
            nxg, nyg, gx0, gy0, gs, _ = terr
            # 바다 면: 해발 0 m (지형은 바다 쪽에서 −1 m 로 내려가 해안선에서 만난다)
            objs.append(box("Sea", (gx0 + (nxg - 1) * gs / 2, gy0 + (nyg - 1) * gs / 2, -0.05), ((nxg - 1) * gs, (nyg - 1) * gs, 0.1), sea))
    else:
        cx, cy = (min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2
        objs.append(box("Ground", (cx, cy, -0.06), (max(xs) - min(xs) + 600, max(ys) - min(ys) + 600, 0.1), grass))

    # 터널 (OSM tunnel=yes 구간): 벽은 방호벽 바깥에
    tunnels = find_tunnels(track_id, raw)
    if tunnels:
        tmat = material("Tunnel_Concrete", "#8b8680", 0.85)
        lmat = material("Tunnel_Light", "#fff2cc", 0.5)
        bsdf = lmat.node_tree.nodes["Principled BSDF"]
        bsdf.inputs["Emission Color"].default_value = (1.0, 0.92, 0.75, 1.0)
        bsdf.inputs["Emission Strength"].default_value = 6.0
        for k, (a, b, tname) in enumerate(tunnels):
            i0, i1 = 2 * a, min(2 * b, len(pts) - 2)  # 중심선 점 → Catmull-Rom 2배 점
            t_obj, l_obj = tunnel_mesh(f"Tunnel_{k}", pts, normals, i0, i1, lambda i: wl(i) + kerb_w + 0.7, lambda i: wr(i) - kerb_w - 0.7, tmat, lmat)
            t_obj["role"] = "tunnel"
            t_obj["source"] = f"OpenStreetMap tunnel=yes ({tname}) — 높이 {TUNNEL_HEIGHT} m 는 가정값"
            t_obj["centerlineRange"] = [a, b]
            objs += [t_obj, l_obj]

    # 시가지 서킷: 트랙 양옆 방호벽 (연석 바깥 0.3 m, 높이 1 m) + 그 위 철망 3 m — 연출용
    if cfg["barriers"]:
        # 노면 가장자리 ~ 방호벽 안쪽 면 사이(연석 폭 + 0.3 m)를 노면 높이의 아스팔트로 채운다.
        # 예전: 연석이 없는 구간은 이 띠가 비어, 근처 다른 구간 때문에 낮게 깎인 지형이 도랑(구멍)처럼 내려다보였다.
        # 이름이 Track_Asphalt·표시(DECALS)와 달라 차 높이·주행 표면 계산에는 들어가지 않는다
        objs.append(strip("Track_Verge_L", pts, normals, lambda i: wl(i), lambda i: wl(i) + kerb_w + 0.3, 0.0, asphalt, uv=(4.0, 4.0)))
        objs.append(strip("Track_Verge_R", pts, normals, lambda i: wr(i) - kerb_w - 0.3, lambda i: wr(i), 0.0, asphalt, uv=(4.0, 4.0)))
        objs.append(wall("Barrier_L", pts, normals, lambda i: wl(i) + kerb_w + 0.3, 1.0, 0.3, barrier))
        objs.append(wall("Barrier_R", pts, normals, lambda i: wr(i) - kerb_w - 0.3, 1.0, 0.3, barrier))
        in_tunnel = set()
        for a_, b_, _ in tunnels:
            in_tunnel.update(range(2 * a_ - 2, 2 * b_ + 3))
        open_air = lambda i: i not in in_tunnel  # noqa: E731  터널 안에는 철망 없음
        objs.append(fence_strip("Catch_Fence_L", pts, normals, lambda i: wl(i) + kerb_w + 0.45, 1.0, 3.0, fence_mat, open_air))
        # 옹벽: 가까운 다른 구간 때문에 지면을 낮춘 곳에서 높은 도로 가장자리 아래를 막는다 (방호벽 바깥면 위치)
        if cfg["terrain"].exists():
            g_fn, _ = make_ground(raw, read_terrain(cfg["terrain"]), smooth_other=cfg["barriers"])
            for nm, off in (("L", lambda i: wl(i) + kerb_w + 0.6), ("R", lambda i: wr(i) - kerb_w - 0.6)):
                rw = retaining_wall(f"Retaining_Wall_{nm}", pts, normals, off, g_fn, stone_mat, cap_mat=stone_cap, tile=STONE_TILE_M)
                if rw:
                    rw["note"] = "옹벽 — 가정 구조 (가까운 두 구간 높이 차를 막음)"
                    objs.append(rw)
            if track_id == "monaco":
                objs.extend(edge_apron("Track_Apron_R", pts, normals, lambda i: wr(i) - kerb_w - 0.6, g_fn, APRON_BOX_MONACO, grass, tile=gtile))
        objs.append(fence_strip("Catch_Fence_R", pts, normals, lambda i: wr(i) - kerb_w - 0.45, 1.0, 3.0, fence_mat, open_air))

    # 상설 서킷: 코너 바깥쪽 런오프(포장) + 자갈밭 — 위치·폭은 가정 (실제 배치 데이터 없음)
    if cfg["runoff"] and cfg["terrain"].exists():
        ground, _ = make_ground(raw, terr, smooth_other=cfg["barriers"])
        n = len(pts)
        # 반지름 250 m 보다 급한 코너의 바깥쪽, 앞뒤 60 m (점 24개) 까지 넓혀 제동 구간도 포함
        outside_r = [False] * n
        outside_l = [False] * n
        for i in range(n):
            if abs(curv[i]) > 1 / 250:
                for k in range(-24, 25):
                    (outside_r if curv[i] > 0 else outside_l)[(i + k) % n] = True
        zr = lambda xx, yy, i: max(ground(xx, yy) + 0.04, pts[i][4] - 0.03)  # noqa: E731
        objs.append(strip("Runoff_R", pts, normals, lambda i: wr(i) - 0.3, lambda i: wr(i) - 12.0, 0.0, runoff_mat, lambda i: outside_r[i], uv=(4.0, 4.0), zfun=zr, curv=curv))
        objs.append(strip("Runoff_L", pts, normals, lambda i: wl(i) + 0.3, lambda i: wl(i) + 12.0, 0.0, runoff_mat, lambda i: outside_l[i], uv=(4.0, 4.0), zfun=zr, curv=curv))
        objs.append(strip("Gravel_R", pts, normals, lambda i: wr(i) - 12.0, lambda i: wr(i) - 28.0, 0.0, gravel_mat, lambda i: outside_r[i], uv=(5.0, 5.0), zfun=zr, curv=curv))
        objs.append(strip("Gravel_L", pts, normals, lambda i: wl(i) + 12.0, lambda i: wl(i) + 28.0, 0.0, gravel_mat, lambda i: outside_l[i], uv=(5.0, 5.0), zfun=zr, curv=curv))

    for o in objs:
        o.parent = root
    return raw


if __name__ == "__main__":
    # python build_track.py [monza|monaco]  (생략하면 둘 다)
    ids = sys.argv[1:] or list(TRACKS)
    for tid in ids:
        raw = build(tid)
        out = TRACKS[tid]["out"]
        out.parent.mkdir(parents=True, exist_ok=True)
        export_glb(str(out))
        faces = sum(len(o.data.polygons) for o in bpy.data.objects if o.type == "MESH")
        print(f"저장: {out} ({out.stat().st_size / 1024:.0f} KB, 면 {faces}개, 중심선 점 {len(raw)}개)")
    finish()
