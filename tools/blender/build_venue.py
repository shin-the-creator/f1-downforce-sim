"""
경기장 디테일 3D 모델 (Blender, bpy) — OpenStreetMap 실제 데이터
================================================================

data/osm/<서킷>.json (Overpass, © OpenStreetMap contributors, ODbL 1.0) 의 실제 위치·모양으로
건물·관중석·피트 레인·도로·나무·숲·물·부두·벽을 만든다. 서킷 모델(build_track.py)과 같은 좌표계,
같은 지면 높이 함수(make_ground)를 써서 땅 위에 정확히 선다.

  Venue_Buildings     건물: 실제 바닥 윤곽을 높이만큼 올림
  Venue_Grandstands   관중석: 트랙 쪽이 낮고 바깥으로 갈수록 높아지는 경사 좌석
  Venue_Roads         도로 (종류별 폭), Venue_PitLane 피트 레인·옛 오벌 등 다른 레이스 도로
  Venue_Trees_*       나무: OSM 나무 위치 + 숲 영역에 고르게 심은 나무 (나무 위치는 숲 안에서 가정)
  Venue_Water, Venue_Piers, Venue_Walls, Venue_Hedges

  뺀 것: 트랙 위를 덮는 건물(모나코 터널 위 호텔 등 — 3D 화면에서 차를 가림), 바다 높이의 물 다각형(바다 면과 겹침)

높이 (대부분 OSM 에 없음 → 가정값, docs/assumptions.md 에 표시)
  height 태그가 있으면 그 값, building:levels 가 있으면 층수 × 3.2 m + 1 m,
  둘 다 없으면 건물 종류별 가정 높이 (BUILDING_HEIGHT).

실행:  python tools/blender/build_venue.py [monza|monaco]   (생략하면 둘 다)
"""

import json
import math
import random
import sys
from pathlib import Path

import bpy  # bpy 를 먼저 불러와야 bmesh 를 쓸 수 있다
import bmesh  # noqa: E402

sys.path.insert(0, str(Path(__file__).resolve().parent))
from build_track import TRACKS, make_ground, read_centerline, read_terrain, sample_terrain  # noqa: E402
from common import empty, export_glb, finish, material, mesh_object, reset_scene, textured_material  # noqa: E402
from textures import make_all as make_textures  # noqa: E402
from geo import latlon_to_local  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]

# 건물 종류별 가정 높이 (m) — OSM 에 높이·층수가 없을 때만 쓴다
BUILDING_HEIGHT = {
    "house": 7, "detached": 7, "residential": 12, "apartments": 18, "hotel": 30, "commercial": 10,
    "retail": 8, "office": 14, "industrial": 9, "warehouse": 9, "service": 5, "shed": 3, "garage": 3,
    "garages": 3, "farm": 7, "barn": 7, "roof": 5, "stadium": 12, "public": 12, "church": 15,
    "chapel": 8, "school": 12, "college": 12, "hospital": 18, "grandstand": 14, "yes": 8,
}
GRANDSTAND_LOW = 3.0  # 관중석 맨 앞(트랙 쪽) 높이 (가정)
ROAD_WIDTH = {
    "motorway": 12, "trunk": 10, "primary": 9, "primary_link": 6, "secondary": 8, "secondary_link": 6,
    "tertiary": 7, "unclassified": 6, "residential": 6, "living_street": 5, "service": 4, "track": 3,
    "pedestrian": 4,
}
PIT_NAMES = ("pit", "stand", "box")  # 피트 레인 이름에 들어가는 말 (Pit Lane, Voie des stands …)
WALL = {"wall": (2.0, 0.3), "retaining_wall": (2.0, 0.4), "fence": (2.0, 0.05), "guard_rail": (0.8, 0.1), "hedge": (1.5, 0.8)}
# 서킷 풍 (사용자가 준 실제 사진을 보고 고른 연출 — 모두 가정값. 위치·높이는 OSM 그대로)
#   몬차: 서킷을 둘러싼 넓은 공원 숲(빽빽한 활엽수 숲 + 잔디밭) → 숲 나무 간격을 좁히고 활엽수 위주, 수관 색 세 가지
#   모나코: 지중해 해안 도시 → 파스텔 외벽·덧창·테라코타 지붕, 고층 건물은 유리 외벽·평지붕
MAX_TREES = {"monza": 30000, "monaco": 3000}  # 웹 용량 상한 (가정값)
# 숲 안 나무 간격 m (가정값). 몬차 9 m: 잎 지름 약 5~8 m 라 위에서 보면 잎이 거의 이어지는 울창한 숲
FOREST_SPACING = {"monza": 9.0, "monaco": 20.0}
# 나무를 심지 않는 트랙 가장자리 거리 m: 런오프 12 m + 자갈밭 16 m (build_track.py, 위치 가정) + 여유 2 m
TREE_TRACK_CLEAR = {"monza": 30.0, "monaco": 4.0}
# ── 모나코 조형물 (OSM tourism=artwork, historic=memorial/monument, amenity=fountain 점·면) ──
# OSM 에는 위치·종류만 있고 크기·모양이 없다 → 종류별 일반형 가상 디자인 (실제 작품 재현 아님). 크기는 모두 가정값
# 빼는 것: 명판(plaque)·벽화(mural)는 3D 로 보이지 않음 / 실제 레이싱 드라이버·F1 관련 조형물은 프로젝트 규칙상 넣지 않음 (OSM 노드 번호)
ART_EXCLUDE_IDS = {
    4187925032,  # 드라이버 동상
    4187925033,  # 드라이버 동상
    5918769911,  # 드라이버 흉상
    9915091713,  # 드라이버 명판
    6418400802,  # 레이스 코너 명판
    14206559306,  # 경주차 조형물
}
ART_SIZE = {  # (받침 한 변 m, 받침 높이 m, 형상 높이 m) — 가정값
    "statue": (1.4, 1.6, 2.4),
    "bust": (0.7, 1.4, 0.8),
    "sculpture": (1.8, 0.5, 2.2),
    "monument": (2.2, 2.5, 3.0),
}
FOUNTAIN_R, FOUNTAIN_H = 3.0, 0.6  # 점으로만 있는 분수: 둥근 수반 반지름·높이 m (가정값)
# 모나코 공원(leisure=park): 우산소나무형 나무(가상 디자인)와 둥근 화단을 심는다. 간격·크기 가정값
PARK_TREE_SPACING = 11.0
PARK_BED_EVERY = 450.0  # 공원 면적 이 m² 마다 화단 하나
TREE_ROAD_CLEAR = 2.0
PIER_TOP = 1.0  # 부두 윗면 높이 m (기존 가정값)
# 이 높이(m)보다 낮게 보간되는 곳 = 고도 데이터 없는 바다 칸에 걸침 (바다 −1 m 와 섞임). 해안 0 m 선 위 여유 0.5 m, 가정값
SEA_LAND_Z = 0.5
# 보행로·광장: 조형물은 실제로도 이 위에 서 있으므로 조형물 배치 검사에서는 막지 않는다
PEDESTRIAN_WAYS = {"pedestrian", "footway", "path", "steps", "living_street", "corridor"}  # 도로·피트 가장자리에서 띄우는 거리 m (가정값)
TREE_BUILDING_CLEAR = 3.0  # 건물·관중석 벽에서 띄우는 거리 m (가정값, 잎 반지름 정도)
NEAR_TRACK = 60.0  # 트랙에서 이보다 먼 숲 나무는 줄기 없이 가벼운 잎만 (웹 용량, 가정값)
FAR_TRACK = 150.0  # 이보다 멀면 잎을 위쪽 사각뿔(4면)만 (빽빽한 숲 속이라 아래면은 거의 안 보임, 웹 용량, 가정값)
CONIFER_SHARE = {"monza": 0.15, "monaco": 0.15}  # 침엽수 비율
TOWER_HEIGHT = 40.0  # 모나코에서 이보다 높은 건물은 고층 건물 외벽 (m)
STAND_ROOF_GAP = 3.5  # 관중석 맨 뒤 좌석 위 지붕 높이 m (가정)
STAND_ROOF_MIN_AREA = 150.0  # 이보다 넓은 관중석만 지붕을 씌움 (가정: 작은 관중석은 대개 지붕이 없다)
CATCH_FENCE_H = 4.0  # 관중석 앞 철망 높이 m (가정)


def _join(ways):
    """관계(relation)의 바깥·안쪽 경계는 여러 조각(way)으로 나뉘어 있을 수 있다 → 끝점이 맞는 것끼리 이어 닫힌 고리로"""
    segs = [[(p["lat"], p["lon"]) for p in g] for g in ways if len(g) >= 2]
    rings = []
    while segs:
        ring = segs.pop(0)
        changed = True
        while ring[0] != ring[-1] and changed:
            changed = False
            for k, sg in enumerate(segs):
                if sg[0] == ring[-1]:
                    ring += sg[1:]
                elif sg[-1] == ring[-1]:
                    ring += sg[-2::-1]
                elif sg[-1] == ring[0]:
                    ring = sg[:-1] + ring
                elif sg[0] == ring[0]:
                    ring = sg[:0:-1] + ring
                else:
                    continue
                segs.pop(k)
                changed = True
                break
        if len(ring) >= 4 and ring[0] == ring[-1]:
            rings.append(ring)
    return rings


def rings_of(el, to_xy, role="outer"):
    """OSM way/relation → 고리 다각형 목록 [(x, y), ...] (닫힌 것만, 마지막 중복점 제거). role: outer 또는 inner(관계만)"""
    if el["type"] == "way" and "geometry" in el:
        raw = _join([el["geometry"]]) if role == "outer" else []
    elif el["type"] == "relation":
        raw = _join([m["geometry"] for m in el.get("members", []) if m.get("role") == role and "geometry" in m])
    else:
        raw = []
    return [[to_xy(lat, lon) for lat, lon in g[:-1]] for g in raw]


def outer_rings(el, to_xy):
    return rings_of(el, to_xy, "outer")


def polyline(el, to_xy):
    return [to_xy(p["lat"], p["lon"]) for p in el.get("geometry", [])]


def area(poly):
    return 0.5 * sum(poly[i][0] * poly[(i + 1) % len(poly)][1] - poly[(i + 1) % len(poly)][0] * poly[i][1] for i in range(len(poly)))


# 도로·피트 리본 중심선 샘플 간격 m (가정값). 높이는 지형 삼각형으로 잘라 맞추므로(draped) 곡선 모양만 정한다
ROAD_STEP = 4.0


def underground(tags):
    """OSM 에서 지하(터널·layer<0)로 표시된 길인가 — 지상 도로 리본으로 그리지 않는다"""
    try:
        layer = float(tags.get("layer", "0"))
    except ValueError:
        layer = 0.0
    return tags.get("tunnel") in ("yes", "building_passage", "culvert") or layer < 0


def densify(line, step=8.0):
    """선을 step m 이하 간격으로 촘촘하게 (지형을 따라 휘게 하려고)"""
    out = []
    for a, b in zip(line, line[1:]):
        n = max(1, int(math.dist(a, b) / step))
        out += [(a[0] + (b[0] - a[0]) * t / n, a[1] + (b[1] - a[1]) * t / n) for t in range(n)]
    return out + [line[-1]] if line else out


def clip_convex(poly, tri):
    """다각형 poly 를 반시계 삼각형 tri 안쪽으로 자른다 (Sutherland–Hodgman)"""
    out = list(poly)
    for k in range(3):
        (ax, ay), (bx, by) = tri[k], tri[(k + 1) % 3]
        side = lambda p: (bx - ax) * (p[1] - ay) - (by - ay) * (p[0] - ax)  # noqa: E731
        src, out = out, []
        for j in range(len(src)):
            p, q = src[j], src[(j + 1) % len(src)]
            sp, sq = side(p), side(q)
            if sp >= 0:
                out.append(p)
            if (sp >= 0) != (sq >= 0):
                w = sp / (sp - sq)
                out.append((p[0] + (q[0] - p[0]) * w, p[1] + (q[1] - p[1]) * w))
        if not out:
            break
    return out


def face_up_to_terrain(obj, terrain):
    """
    도로 면 방향 정리: mesh_object 의 recalc_face_normals 가 열린 띠의 면 일부를 아래로 뒤집는다(모나코 도로 면적 37%).
    면마다 가운데 아래 지형 삼각형의 법선과 비교해, 반대(내적 < 0)인 면만 뒤집는다. 뒤집은 면 수를 돌려준다
    """
    me = obj.data
    bm = bmesh.new()
    bm.from_mesh(me)
    # 내보낼 때 삼각형으로 나뉘므로 먼저 삼각형으로 나눠 삼각형마다 검사한다 (꼭짓점을 합친 다각형 조각은 오목할 수 있음)
    bmesh.ops.triangulate(bm, faces=bm.faces[:])
    flip = []
    for f in bm.faces:
        c = f.calc_center_median()
        n = terrain.normal_at(c.x, c.y)
        if n is not None and f.normal.dot(n) < 0:
            flip.append(f)
    bmesh.ops.reverse_faces(bm, faces=flip)
    bm.to_mesh(me)
    bm.free()
    return len(flip)


WATER_STEP = 1.0  # 물 윗면 노출 비율 표본 간격 m (가정값)
WATER_MIN_VISIBLE = 0.5  # 물 윗면이 이 비율 이상 지면 위로 드러날 때만 만든다 (가정값)
FOUNTAIN_LIFT = 0.05  # 분수 수면을 폴리곤 안 지면 최고점보다 이만큼 위에 둔다 m (가정값: 지면과 겹쳐 깜빡이지 않을 최소 간격)


def water_samples(poly):
    """폴리곤 안 WATER_STEP m 격자 표본 (안에 표본이 없을 만큼 작으면 꼭짓점)"""
    xs_, ys_ = [x for x, _ in poly], [y for _, y in poly]
    samples = [
        (min(xs_) + (i_ + 0.5) * WATER_STEP, min(ys_) + (j_ + 0.5) * WATER_STEP)
        for i_ in range(int((max(xs_) - min(xs_)) / WATER_STEP) + 1)
        for j_ in range(int((max(ys_) - min(ys_)) / WATER_STEP) + 1)
    ]
    return [q for q in samples if point_in_poly(q[0], q[1], poly)] or list(poly)


def point_in_poly(x, y, poly):
    inside = False
    j = len(poly) - 1
    for i in range(len(poly)):
        (xi, yi), (xj, yj) = poly[i], poly[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            inside = not inside
        j = i
    return inside


def height_of(tags):
    h = tags.get("height", "").replace("m", "").strip()
    try:
        return float(h)
    except ValueError:
        pass
    try:
        return float(tags["building:levels"]) * 3.2 + 1.0
    except (KeyError, ValueError):
        return float(BUILDING_HEIGHT.get(tags.get("building", "yes"), 8))


class MeshBuilder:
    """여러 물체를 한 메시에 모아 만든다 (glTF 물체 수를 줄여 웹에서 가볍게)"""

    def __init__(self):
        self.bm = bmesh.new()

    def prism(self, poly, base, tops, side_mat=0, top_mat=1, top_uv=None, side_tile=(6.0, 3.2)):
        """
        바닥 윤곽 poly, 바닥 높이 base, 꼭짓점마다 윗면 높이 tops 인 기둥.
        옆면 UV: (둘레를 따라 잰 거리 / 6 m, 높이 / 3.2 m) → 외벽 질감의 창문이 층마다 한 줄.
        윗면 UV: top_uv(x, y) (없으면 위에서 8 m 마다 반복). 재질 번호: 옆면 side_mat, 윗면 top_mat.
        """
        if area(poly) < 0:  # 반시계 방향으로 통일
            poly, tops = poly[::-1], tops[::-1]
        uvl = self.bm.loops.layers.uv.verify()
        top_uv = top_uv or (lambda x, y: (x / 8, y / 8))
        bot = [self.bm.verts.new((x, y, base)) for x, y in poly]
        top = [self.bm.verts.new((x, y, t)) for (x, y), t in zip(poly, tops)]
        n = len(poly)
        try:
            f = self.bm.faces.new(top)
            tris = bmesh.ops.triangulate(self.bm, faces=[f])["faces"]  # 경사 윗면(관중석)은 평면이 아니므로 삼각형으로
            for tf in tris:
                tf.material_index = top_mat
                for lp in tf.loops:
                    lp[uvl].uv = top_uv(lp.vert.co.x, lp.vert.co.y)
            fb = self.bm.faces.new(list(reversed(bot)))
            fb.material_index = side_mat
        except ValueError:
            pass
        su, sv = side_tile
        perim = [0.0]
        for k in range(n):
            perim.append(perim[-1] + math.dist(poly[k], poly[(k + 1) % n]))
        for k in range(n):
            k1 = (k + 1) % n
            try:
                f = self.bm.faces.new((bot[k], bot[k1], top[k1], top[k]))
            except ValueError:
                continue
            f.material_index = side_mat
            u0, u1 = perim[k] / su, perim[k + 1] / su
            for lp, val in zip(f.loops, ((u0, 0), (u1, 0), (u1, (tops[k1] - base) / sv), (u0, (tops[k] - base) / sv))):
                lp[uvl].uv = val

    def fence(self, line, zfun, height, tile=3.0):
        """세로로 선 철망 띠 (투명 질감, tile m 마다 반복)"""
        if len(line) < 2:
            return
        uvl = self.bm.loops.layers.uv.verify()
        d = 0.0
        prev = None
        for (x0, y0), (x1, y1) in zip(line, line[1:]):
            z0, z1 = zfun(x0, y0), zfun(x1, y1)
            L = math.dist((x0, y0), (x1, y1))
            vs = [self.bm.verts.new(v) for v in ((x0, y0, z0), (x1, y1, z1), (x1, y1, z1 + height), (x0, y0, z0 + height))]
            f = self.bm.faces.new(vs)
            for lp, val in zip(f.loops, ((d / tile, 0), ((d + L) / tile, 0), ((d + L) / tile, height / tile), (d / tile, height / tile))):
                lp[uvl].uv = val
            d += L
            prev = vs  # noqa: F841

    def column(self, x, y, z0, z1, r=0.25):
        sq = [(x - r, y - r), (x + r, y - r), (x + r, y + r), (x - r, y + r)]
        self.prism(sq, z0, [z1] * 4, 0, 0)

    def ribbon(self, line, width, zfun, lift):
        """선을 따라가는 띠 (부두), 높이는 zfun(x, y) + lift"""
        if len(line) < 2:
            return
        lv, rv = [], []
        for i, (x, y) in enumerate(line):
            a = line[max(i - 1, 0)]
            b = line[min(i + 1, len(line) - 1)]
            tx, ty = b[0] - a[0], b[1] - a[1]
            L = math.hypot(tx, ty) or 1
            nx, ny = -ty / L * width / 2, tx / L * width / 2
            lv.append(self.bm.verts.new((x + nx, y + ny, zfun(x + nx, y + ny) + lift)))
            rv.append(self.bm.verts.new((x - nx, y - ny, zfun(x - nx, y - ny) + lift)))
        uvl = self.bm.loops.layers.uv.verify()
        d = [0.0]
        for a, b in zip(line, line[1:]):
            d.append(d[-1] + math.dist(a, b))
        for i in range(len(line) - 1):
            try:
                f = self.bm.faces.new((rv[i], rv[i + 1], lv[i + 1], lv[i]))
            except ValueError:
                continue
            for lp, val in zip(f.loops, ((0, d[i] / 4), (0, d[i + 1] / 4), (width / 4, d[i + 1] / 4), (width / 4, d[i] / 4))):
                lp[uvl].uv = val

    def draped(self, line, width, terrain, lift):
        """
        지형 면에 붙는 띠 (도로·피트 레인). 각 구간 사각형을 지형 메시 삼각형(terrain.tris)으로 잘라,
        조각마다 꼭짓점 높이를 그 삼각형 면 높이 + lift 로 둔다 → 조각이 지형 삼각형과 평행해 지형이 도로를 뚫지 않는다.
        (예전: 폭 방향으로 평평한 띠를 8 m 마다 가운데 지면 높이에 맞춰, 지형 격자가 꺾이는 곳에서 지형이 솟았다)
        """
        if len(line) < 2:
            return
        uvl = self.bm.loops.layers.uv.verify()
        ns = []
        for i in range(len(line)):
            a = line[max(i - 1, 0)]
            b = line[min(i + 1, len(line) - 1)]
            tx, ty = b[0] - a[0], b[1] - a[1]
            L = math.hypot(tx, ty) or 1
            ns.append((-ty / L * width / 2, tx / L * width / 2))
        dist = 0.0
        for i in range(len(line) - 1):
            (x0, y0), (x1, y1) = line[i], line[i + 1]
            (n0x, n0y), (n1x, n1y) = ns[i], ns[i + 1]
            quad = [(x0 - n0x, y0 - n0y), (x1 - n1x, y1 - n1y), (x1 + n1x, y1 + n1y), (x0 + n0x, y0 + n0y)]
            seg = math.dist(line[i], line[i + 1]) or 1e-9
            ux, uy = (x1 - x0) / seg, (y1 - y0) / seg
            for tri in terrain.tris_over(quad):
                piece = clip_convex(quad, tri)
                if len(piece) < 3 or abs(area(piece)) < 1e-4:
                    continue
                vs = [self.bm.verts.new((px, py, terrain.z_in(tri, px, py) + lift)) for px, py in piece]
                try:
                    f = self.bm.faces.new(vs)
                except ValueError:
                    continue
                for lp, (px, py) in zip(f.loops, piece):
                    along = dist + (px - x0) * ux + (py - y0) * uy
                    across = (px - x0) * -uy + (py - y0) * ux + width / 2
                    lp[uvl].uv = (across / 4, along / 4)
            dist += seg

    def wall(self, line, height, thick, zfun):
        if len(line) < 2:
            return
        rings = []
        for i, (x, y) in enumerate(line):
            a = line[max(i - 1, 0)]
            b = line[min(i + 1, len(line) - 1)]
            tx, ty = b[0] - a[0], b[1] - a[1]
            L = math.hypot(tx, ty) or 1
            nx, ny = -ty / L * thick / 2, tx / L * thick / 2
            z = zfun(x, y)
            rings.append([self.bm.verts.new(v) for v in ((x + nx, y + ny, z - 0.3), (x + nx, y + ny, z + height), (x - nx, y - ny, z + height), (x - nx, y - ny, z - 0.3))])
        for r1, r2 in zip(rings, rings[1:]):
            for k in range(3):
                self.bm.faces.new((r1[k], r1[k + 1], r2[k + 1], r2[k]))

    def trunk(self, x, y, z, h, r):
        """나무 줄기: 사각 기둥 (4면)"""
        b = [self.bm.verts.new((x + r * math.cos(a), y + r * math.sin(a), z)) for a in (0, math.pi / 2, math.pi, 3 * math.pi / 2)]
        t = [self.bm.verts.new((v.co.x, v.co.y, z + h)) for v in b]
        for k in range(4):
            self.bm.faces.new((b[k], b[(k + 1) % 4], t[(k + 1) % 4], t[k]))

    def conifer(self, x, y, z, scale):
        """침엽수 잎: 두 층으로 겹친 육각 원뿔 (14면)"""
        for z0, r, h in ((z + 1.6 * scale, 2.6 * scale, 4.5 * scale), (z + 4.2 * scale, 1.9 * scale, 4.0 * scale)):
            ring = [self.bm.verts.new((x + r * math.cos(2 * math.pi * k / 6), y + r * math.sin(2 * math.pi * k / 6), z0)) for k in range(6)]
            apex = self.bm.verts.new((x, y, z0 + h))
            for k in range(6):
                self.bm.faces.new((ring[k], ring[(k + 1) % 6], apex))
            self.bm.faces.new(list(reversed(ring)))

    def broadleaf(self, x, y, z, scale, rot):
        """활엽수 잎: 아래위가 납작한 육각 덩어리 (24면) — 둥근 수관 흉내"""
        r, zc = 3.0 * scale, z + 2.4 * scale + 2.6 * scale
        lo = [self.bm.verts.new((x + 0.75 * r * math.cos(rot + 2 * math.pi * k / 6), y + 0.75 * r * math.sin(rot + 2 * math.pi * k / 6), zc - 1.4 * scale)) for k in range(6)]
        mid = [self.bm.verts.new((x + r * math.cos(rot + math.pi / 6 + 2 * math.pi * k / 6), y + r * math.sin(rot + math.pi / 6 + 2 * math.pi * k / 6), zc + 0.4 * scale)) for k in range(6)]
        top = self.bm.verts.new((x, y, zc + 2.6 * scale))
        bot = self.bm.verts.new((x, y, zc - 2.4 * scale))
        for k in range(6):
            k1 = (k + 1) % 6
            self.bm.faces.new((bot, lo[k1], lo[k]))  # 아래
            self.bm.faces.new((lo[k], lo[k1], mid[k]))  # 옆 (아래 띠)
            self.bm.faces.new((lo[k1], mid[k1], mid[k]))  # 옆 (위 띠)
            self.bm.faces.new((mid[k], mid[k1], top))  # 위

    def disc(self, x, y, r, z0, z1, sides=12):
        """둥근 기둥 (받침·수반·화단): 반지름 r, 바닥 z0, 윗면 z1"""
        poly = [(x + r * math.cos(2 * math.pi * k / sides), y + r * math.sin(2 * math.pi * k / sides)) for k in range(sides)]
        self.prism(poly, z0, [z1] * sides, 0, 0)

    def block(self, x, y, w, z0, z1, rot=0.0):
        """네모 받침 (한 변 w)"""
        c, s_ = math.cos(rot), math.sin(rot)
        poly = [(x + (a * c - b * s_) * w / 2, y + (a * s_ + b * c) * w / 2) for a, b in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
        self.prism(poly, z0, [z1] * 4, 0, 0)

    def figure(self, x, y, z, h, r):
        """사람 형상 흉내 (가상): 아래가 넓은 팔각 몸통 + 머리 덩어리"""
        bm = self.bm
        rings = []
        for zz, rr in ((z, r), (z + 0.75 * h, 0.6 * r), (z + 0.8 * h, 0.35 * r)):
            rings.append([bm.verts.new((x + rr * math.cos(2 * math.pi * k / 8), y + rr * math.sin(2 * math.pi * k / 8), zz)) for k in range(8)])
        for a, b in zip(rings, rings[1:]):
            for k in range(8):
                k1 = (k + 1) % 8
                bm.faces.new((a[k], a[k1], b[k1], b[k]))
        self.blob(x, y, z + 0.8 * h - 5.0 * (0.06 * h) + 2.6 * 0.06 * h, 0.06 * h, 0.0, 6)

    def abstract(self, x, y, z, h, w, rot):
        """추상 조형 (가상): 비틀린 사각 기둥"""
        bm = self.bm
        rings = []
        for t in range(5):
            a = rot + t * math.pi / 10
            rr = w / 2 * (1.0 - 0.12 * t)
            rings.append([bm.verts.new((x + rr * math.cos(a + k * math.pi / 2), y + rr * math.sin(a + k * math.pi / 2), z + h * t / 4)) for k in range(4)])
        for a, b in zip(rings, rings[1:]):
            for k in range(4):
                k1 = (k + 1) % 4
                bm.faces.new((a[k], a[k1], b[k1], b[k]))
        bm.faces.new(rings[-1])

    def umbrella(self, x, y, z, scale, rot):
        """우산소나무형 잎 (가상): 높은 곳의 넓고 납작한 팔각 덩어리"""
        bm = self.bm
        r, zc = 4.2 * scale, z + 7.5 * scale
        lo = [bm.verts.new((x + 0.8 * r * math.cos(rot + 2 * math.pi * k / 8), y + 0.8 * r * math.sin(rot + 2 * math.pi * k / 8), zc - 0.8 * scale)) for k in range(8)]
        mid = [bm.verts.new((x + r * math.cos(rot + 2 * math.pi * k / 8), y + r * math.sin(rot + 2 * math.pi * k / 8), zc)) for k in range(8)]
        top = bm.verts.new((x, y, zc + 1.4 * scale))
        bot = bm.verts.new((x, y, zc - 1.0 * scale))
        for k in range(8):
            k1 = (k + 1) % 8
            bm.faces.new((bot, lo[k1], lo[k]))
            bm.faces.new((lo[k], lo[k1], mid[k1], mid[k]))
            bm.faces.new((mid[k], mid[k1], top))

    def blob(self, x, y, z, scale, rot, sides=6, bottom=True):
        """가벼운 활엽수 잎 (sides × 2 면): 위아래 뿔 — 트랙에서 먼 숲 안쪽 나무용"""
        r, zc = 3.0 * scale, z + 5.0 * scale
        mid = [self.bm.verts.new((x + r * math.cos(rot + 2 * math.pi * k / sides), y + r * math.sin(rot + 2 * math.pi * k / sides), zc)) for k in range(sides)]
        top = self.bm.verts.new((x, y, zc + 2.8 * scale))
        bot = self.bm.verts.new((x, y, zc - 2.6 * scale))
        for k in range(sides):
            k1 = (k + 1) % sides
            self.bm.faces.new((mid[k], mid[k1], top))
            if bottom:
                self.bm.faces.new((bot, mid[k1], mid[k]))

    def finish(self, name, mat, parent, smooth=False):
        if not self.bm.faces:
            self.bm.free()
            return None
        mats = mat if isinstance(mat, (list, tuple)) else [mat]
        obj = mesh_object(name, self.bm, mats[0], parent)
        for m in mats[1:]:
            obj.data.materials.append(m)
        for p in obj.data.polygons:
            p.use_smooth = smooth
        return obj


def build(track_id: str):
    cfg = TRACKS[track_id]
    reset_scene()
    raw = read_centerline(cfg["csv"], cfg["z"])
    terr = read_terrain(cfg["terrain"])
    ground, nearest = make_ground(raw, terr, smooth_other=cfg["barriers"])
    # 지형 메시는 격자(시가지 5 m, 그 밖 10 m: build_track.py) 꼭짓점 사이를 평면으로 잇는다.
    # 가파른 비탈에서는 그 면이 ground(x, y) 보다 낮을 수 있어, 소품을 칸 네 꼭짓점 중 가장 낮은 곳에 맞춰 뜨지 않게 한다
    g_step = 5.0 if cfg["barriers"] else 10.0
    gx0, gy0 = terr[2], terr[3]

    def ground_low(x, y):
        i, j = math.floor((x - gx0) / g_step), math.floor((y - gy0) / g_step)
        cs = [ground(gx0 + (i + a) * g_step, gy0 + (j + b) * g_step) for a in (0, 1) for b in (0, 1)]
        return min([ground(x, y)] + cs)
    class TerrainTris:
        """
        지형 메시(build_track.build_terrain)의 삼각형: 격자 칸 (i, j) 꼭짓점 a(i,j) b(i+1,j) c(i,j+1) d(i+1,j+1) 을
        대각선 a–d 로 나눈 abd·adc. 내보낸 track GLB 에서 잰 결과 꺾인 칸 872개 모두 a–d 대각선이었다 (몬차 520개도 같음)
        """
        cache = {}

        @classmethod
        def node(cls, i, j):
            k = (i, j)
            if k not in cls.cache:
                x, y = gx0 + i * g_step, gy0 + j * g_step
                cls.cache[k] = (x, y, ground(x, y))
            return cls.cache[k]

        @classmethod
        def tris_over(cls, poly):
            xs, ys = [p[0] for p in poly], [p[1] for p in poly]
            for j in range(math.floor((min(ys) - gy0) / g_step), math.floor((max(ys) - gy0) / g_step) + 1):
                for i in range(math.floor((min(xs) - gx0) / g_step), math.floor((max(xs) - gx0) / g_step) + 1):
                    a, b, c, d = cls.node(i, j), cls.node(i + 1, j), cls.node(i, j + 1), cls.node(i + 1, j + 1)
                    yield (a[:2], b[:2], d[:2], (a, b, d))
                    yield (a[:2], d[:2], c[:2], (a, d, c))

        @classmethod
        def normal_at(cls, x, y):
            """(x, y) 를 덮는 지형 삼각형의 위쪽 법선 (Vector)"""
            from mathutils import Vector
            for t in cls.tris_over([(x, y)]):
                if clip_convex([(x, y), (x + 1e-6, y), (x, y + 1e-6)], t[:3]):
                    a, b, c = (Vector(v) for v in t[3])
                    return (b - a).cross(c - a).normalized()
            return None

        @staticmethod
        def z_in(tri, x, y):
            (ax, ay, az), (bx, by, bz), (cx, cy, cz) = tri[3]
            det = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy)
            wa = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / det
            wb = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / det
            return wa * az + wb * bz + (1 - wa - wb) * cz

    nxg, nyg, gx0, gy0, gs, _ = terr
    xmax, ymax = gx0 + (nxg - 1) * gs, gy0 + (nyg - 1) * gs
    inside_grid = lambda x, y: gx0 + 5 < x < xmax - 5 and gy0 + 5 < y < ymax - 5  # noqa: E731
    # 나무·조형물은 지형 가장자리 두 칸 안쪽에만 (가장자리 칸은 지형 면이 꺾여 내려가 소품이 떠 보임)
    m_ = 2 * g_step
    inside_props = lambda x, y: gx0 + m_ < x < xmax - m_ and gy0 + m_ < y < ymax - m_  # noqa: E731
    to_xy = latlon_to_local(track_id)
    osm = json.loads((ROOT / "data" / "osm" / f"{track_id}.json").read_text())

    root = empty(
        f"{cfg['root']}_Venue",
        extras={
            "role": "venueRoot",
            "source": "© OpenStreetMap contributors (ODbL 1.0) — 건물·관중석·도로·나무·물 위치와 모양",
            "note": "높이 정보가 없는 건물·관중석은 종류별 가정 높이. 숲 안 나무 위치는 가정(고르게 배치)",
            "coords": "data (x,y) m = Blender (X,Y) = Three.js (x, 0, -y)",
        },
    )
    tex = make_textures()
    mats = {
        "light": textured_material("Facade_Light", tex["facade_light"], 0.8),
        "warm": textured_material("Facade_Warm", tex["facade_warm"], 0.8),
        "white": textured_material("Facade_White", tex["facade_white"], 0.75),
        "grey": textured_material("Facade_Industrial", tex["industrial"], 0.6, metallic=0.3),
        "roof": material("Roof", "#6b6e73", 0.85),
        "roof_tile": material("Roof_Terracotta", "#a5573c", 0.8),
        "seats": textured_material("Grandstand_Seats", tex["seats"], 0.6),
        "concrete": textured_material("Grandstand_Concrete", tex["concrete"], 0.85),
        "stand_roof": material("Grandstand_Canopy", "#d9dce0", 0.4, 0.5),
        "steel": material("Grandstand_Steel", "#7c828a", 0.45, 0.7),
        "fence": textured_material("Venue_Catch_Fence", tex["fence"], 0.5, alpha=True, metallic=0.6),
        "road": textured_material("Road", tex["asphalt"], 0.9),
        "pit": textured_material("PitLane", tex["asphalt"], 0.85),
        "trunk": material("Tree_Trunk", "#5a4330", 0.9),
        "crown": material("Tree_Crown_Conifer", "#28552c", 0.9),
        "crown_broad": material("Tree_Crown_Broadleaf", "#4f8a37", 0.9),
        "crown_broad2": material("Tree_Crown_Broadleaf_Dark", "#3b6f2c", 0.9),
        "crown_broad3": material("Tree_Crown_Broadleaf_Light", "#6b9a44", 0.9),
        "riv_ochre": textured_material("Facade_Riviera_Ochre", tex["riviera_ochre"], 0.8),
        "riv_salmon": textured_material("Facade_Riviera_Salmon", tex["riviera_salmon"], 0.8),
        "riv_yellow": textured_material("Facade_Riviera_Yellow", tex["riviera_yellow"], 0.8),
        "riv_cream": textured_material("Facade_Riviera_Cream", tex["riviera_cream"], 0.8),
        "tower": textured_material("Facade_Tower", tex["tower"], 0.35, metallic=0.2),
        "water": material("Water", "#2b6f9e", 0.15),
        "pier": material("Pier", "#c2bdb2", 0.8),
        "wall": material("Wall", "#cfcfcf", 0.7),
        "hedge": material("Hedge", "#3d6b2c", 0.9),
        "bronze": material("Art_Bronze", "#6e5638", 0.45, 0.8),
        "stone": material("Art_Stone", "#d8d2c4", 0.75),
        "fountain_water": material("Fountain_Water", "#5aa3c9", 0.1),
        "pine": material("Tree_Crown_Pine", "#3f6b33", 0.9),
        "flowers": material("Flower_Bed", "#c8506a", 0.85),
    }
    B = {
        k: MeshBuilder()
        for k in (
            "buildings_light", "buildings_warm", "buildings_white", "buildings_grey", "stands", "stand_roofs", "stand_steel", "fences",
            "roads", "pit", "trunks", "crowns", "crowns_broad", "crowns_broad2", "crowns_broad3", "water", "piers", "walls", "hedges",
            "riv_ochre", "riv_salmon", "riv_yellow", "riv_cream", "tower",
            "art_stone", "art_bronze", "fountain_water", "crowns_pine", "flowers",
        )
    }
    counts = {"buildings": 0, "grandstands": 0, "stand_roofs": 0, "roads": 0, "pit": 0, "trees_osm": 0, "trees_forest": 0, "walls": 0, "underground_skipped": 0}
    # 외벽 색 종류 (OSM 에 색 정보가 거의 없음 → 건물 번호로 골고루 섞는 연출, 가정)
    facade_kinds = ("buildings_light", "buildings_white") if track_id == "monza" else ("riv_ochre", "riv_salmon", "riv_yellow", "riv_cream", "buildings_white")
    rng = random.Random(42)  # 숲 나무 배치를 매번 같게
    forests = []
    trees = []
    parks = []  # 모나코 공원 다각형
    arts = []  # (x, y, 종류, 재질)
    fountain_polys = []
    # 나무가 침범하면 안 되는 곳: 건물·관중석 다각형, 도로·피트 선 (반폭). 20 m 칸 해시로 빠르게 찾는다
    OB_CELL = 20.0
    ob_polys, ob_lines = {}, {}

    def ob_add(store, key_pts, item):
        xs, ys = [p[0] for p in key_pts], [p[1] for p in key_pts]
        for i in range(int(min(xs) // OB_CELL) - 1, int(max(xs) // OB_CELL) + 2):
            for j in range(int(min(ys) // OB_CELL) - 1, int(max(ys) // OB_CELL) + 2):
                store.setdefault((i, j), []).append(item)

    def seg_dist(px, py, a, b):
        ex, ey = b[0] - a[0], b[1] - a[1]
        L2 = ex * ex + ey * ey
        w = min(1.0, max(0.0, ((px - a[0]) * ex + (py - a[1]) * ey) / L2)) if L2 > 0 else 0.0
        return math.hypot(a[0] + ex * w - px, a[1] + ey * w - py)

    def blocked(x, y, road_clear=TREE_ROAD_CLEAR, wall_clear=TREE_BUILDING_CLEAR, allow_ped=False):
        """건물 안·벽 가까이, 도로·피트 위·가까이면 True. allow_ped: 보행로·광장 위는 허용 (조형물용)"""
        key = (int(x // OB_CELL), int(y // OB_CELL))
        for poly in ob_polys.get(key, ()):
            if point_in_poly(x, y, poly):
                return True
            n_ = len(poly)
            if any(seg_dist(x, y, poly[k], poly[(k + 1) % n_]) < wall_clear for k in range(n_)):
                return True
        for a, b, half, ped in ob_lines.get(key, ()):
            if allow_ped and ped:
                continue
            if seg_dist(x, y, a, b) < half + road_clear:
                return True
        return False

    def track_dist(x, y):
        p, d = nearest(x, y)
        return d - (max(p[2], p[3]) if p else 0)  # 트랙 가장자리로부터 거리

    # 부두·방파제 면 (바다 칸 위 건물을 세울지 판단). 건물보다 먼저 모은다
    pier_polys = [pp for el in osm["elements"] if el.get("tags", {}).get("man_made") in ("pier", "breakwater") for pp in outer_rings(el, to_xy)]
    for el in osm["elements"]:
        t = el.get("tags", {})
        # ── 건물·관중석 ──
        if "building" in t:
            for poly in outer_rings(el, to_xy):
                cx = sum(p[0] for p in poly) / len(poly)
                cy = sum(p[1] for p in poly) / len(poly)
                if not inside_grid(cx, cy) or abs(area(poly)) < 4:
                    continue
                # 트랙 위를 덮는 건물(모나코 터널 위 호텔 등)은 뺀다: 속이 찬 상자라 3D 화면에서
                # 차가 건물 안으로 들어가 보이기 때문. (터널은 나중에 따로 만든다)
                if any(track_dist(x, y) < 0.5 for x, y in densify(poly + poly[:1], 3)):
                    counts["skipped_over_track"] = counts.get("skipped_over_track", 0) + 1
                    continue
                ob_add(ob_polys, poly, poly)
                # 지형 고도 데이터가 없는 칸(바다, sample_terrain 이 −1 m 와 섞음) 위 건물:
                # OSM 부두·방파제 위면 부두 윗면(PIER_TOP)에 세우고, 아니면 높이 근거가 없어 뺀다
                # 바닥 일부가 지형 격자 밖이면 그 부분 높이 데이터가 없어(ground 가 −1 m) 바다 높이로 끌려 내려가고,
                # 지형 메시 가장자리 밖 허공에 선다 → 뺀다
                if any(sample_terrain(terr, x, y) is None for x, y in poly):
                    counts["skipped_off_grid"] = counts.get("skipped_off_grid", 0) + 1
                    continue
                on_sea = (sample_terrain(terr, cx, cy) if sample_terrain(terr, cx, cy) is not None else -1.0) < SEA_LAND_Z
                if on_sea:
                    if any(point_in_poly(cx, cy, pp) for pp in pier_polys):
                        base_override = PIER_TOP - 0.2
                        counts["on_pier"] = counts.get("on_pier", 0) + 1
                    else:
                        counts["skipped_on_sea"] = counts.get("skipped_on_sea", 0) + 1
                        continue
                else:
                    base_override = None
                base = base_override if base_override is not None else min(ground(x, y) for x, y in poly) - 0.2  # 비탈에서도 땅에 묻히게 가장 낮은 곳 기준
                H = height_of(t)
                if t.get("building") == "grandstand":
                    # 경사 좌석: 트랙에 가까운 쪽이 낮고(GRANDSTAND_LOW) 먼 쪽이 높다(H)
                    ds = [track_dist(x, y) for x, y in poly]
                    lo_d, hi_d = min(ds), max(ds)
                    tops = [base + 0.2 + GRANDSTAND_LOW + (H - GRANDSTAND_LOW) * ((d - lo_d) / (hi_d - lo_d + 1e-6)) for d in ds]
                    # 좌석 질감: 트랙에서 멀어지는 방향(g)으로 0.8 m 마다 한 줄, 옆으로 4 m 에 좌석 8개
                    i_lo, i_hi = ds.index(lo_d), ds.index(hi_d)
                    gx, gy = poly[i_hi][0] - poly[i_lo][0], poly[i_hi][1] - poly[i_lo][1]
                    gl = math.hypot(gx, gy) or 1.0
                    gx, gy = gx / gl, gy / gl
                    seat_uv = lambda x, y, gx=gx, gy=gy: ((-gy * x + gx * y) / 4.0, (gx * x + gy * y) / 0.8)  # noqa: E731
                    B["stands"].prism(poly, base, tops, side_mat=1, top_mat=0, top_uv=seat_uv)
                    counts["grandstands"] += 1
                    # 큰 관중석: 맨 뒤쪽 기둥 + 평평한 지붕 (가정 구조)
                    if abs(area(poly)) > STAND_ROOF_MIN_AREA:
                        zr = max(tops) + STAND_ROOF_GAP
                        B["stand_roofs"].prism(poly, zr, [zr + 0.35] * len(poly), 0, 0)
                        back = [(x, y) for (x, y), d in zip(poly, ds) if d > hi_d - 0.25 * (hi_d - lo_d)]
                        for x, y in back[:6]:
                            B["stand_steel"].column(x, y, base, zr)
                        counts["stand_roofs"] += 1
                    # 트랙 쪽 가장자리(맨 앞줄 선)에 철망 펜스 — 맨 앞줄 높이(관중석 앞벽 윗변)에서 시작한다.
                    # 예전: 지면에서 시작해 관중석 앞 옆면과 같은 평면에 겹쳐 z-파이팅(얼룩무늬)이 보였다
                    n_ = len(poly)
                    for k in range(n_):
                        k1 = (k + 1) % n_
                        if ds[k] < lo_d + 2.0 and ds[k1] < lo_d + 2.0 and math.dist(poly[k], poly[k1]) > 2:
                            B["fences"].fence(densify([poly[k], poly[k1]], 4), lambda x, y, z=max(tops[k], tops[k1]): z, CATCH_FENCE_H)
                else:
                    if t.get("building") in ("industrial", "warehouse", "service", "shed", "garage", "garages", "roof"):
                        kind = "buildings_grey"
                    elif track_id == "monaco" and H >= TOWER_HEIGHT:
                        kind = "tower"
                    else:
                        kind = facade_kinds[el["id"] % len(facade_kinds)]
                    B[kind].prism(poly, base, [base + 0.2 + H] * len(poly))
                    counts["buildings"] += 1
            continue
        # ── 도로·피트 레인 ──
        hw = t.get("highway")
        if hw and el["type"] == "way":
            line = [p for p in polyline(el, to_xy) if inside_grid(*p)]
            if len(line) < 2:
                continue
            # 나무·조형물을 피하는 선은 예전 그대로 (8 m 간격, 지하 길 포함) — 도로 그리기만 바꾸고 소품 배치는 바꾸지 않는다
            blk = densify(line)
            for a, b in zip(blk, blk[1:]):
                ob_add(ob_lines, (a, b), (a, b, 6.0 if hw == "raceway" else ROAD_WIDTH.get(hw, 0) / 2, hw in PEDESTRIAN_WAYS))
            # 터널·지하 길은 지상에 그리지 않는다 (지형 속을 지나는 길이 지상 리본이 되어 지형과 겹쳤다)
            if underground(t):
                counts["underground_skipped"] += 1
                continue
            line = densify(line, ROAD_STEP)
            if hw == "raceway":
                name = (t.get("name") or "").lower()
                # 본 서킷과 겹치는 레이스 도로는 이미 서킷 모델에 있으므로 뺀다 (피트 레인은 항상 그림)
                on_main = sum(track_dist(x, y) < 6 for x, y in blk) / len(blk) > 0.5
                if any(k in name for k in PIT_NAMES) or not on_main:
                    B["pit"].draped(line, 12.0 if not any(k in name for k in PIT_NAMES) else 10.0, TerrainTris, 0.06)
                    counts["pit"] += 1
            elif hw in ROAD_WIDTH:
                B["roads"].draped(line, ROAD_WIDTH[hw], TerrainTris, 0.04)
                counts["roads"] += 1
            continue
        # ── 벽·울타리·생울타리 ──
        if t.get("barrier") in WALL and el["type"] == "way":
            line = [p for p in polyline(el, to_xy) if inside_grid(*p)]
            # 트랙을 가로지르는 구간은 끊는다: OSM 벽이 다리 위(layer=1, 몬차)·트랙 옆 옹벽(모나코)인데
            # 땅 높이에 세우면 트랙을 막는 벽이 된다. 트랙 가장자리 1 m(가정값) 안의 점에서 선을 나눈다
            parts, cur = [], []
            for p_ in densify(line, 6):
                if track_dist(*p_) < 1.0:
                    if len(cur) >= 2:
                        parts.append(cur)
                    cur = []
                    counts["wall_cut"] = counts.get("wall_cut", 0) + 1
                else:
                    cur.append(p_)
            if len(cur) >= 2:
                parts.append(cur)
            h, th = WALL[t["barrier"]]
            for part in parts:
                (B["hedges"] if t["barrier"] == "hedge" else B["walls"]).wall(part, h, th, ground)
            if parts:
                counts["walls"] += 1
            continue
        # ── 물·수영장 ──
        if t.get("natural") == "water" or t.get("leisure") == "swimming_pool" or "water" in t:
            for poly in outer_rings(el, to_xy):
                if inside_grid(*poly[0]):
                    zmin = min(ground(x, y) for x, y in poly)
                    if zmin < 0.5:  # 바다 높이의 물(항구 등)은 바다 면이 이미 있으므로 뺀다
                        continue
                    if t.get("amenity") == "fountain":
                        # 분수(OSM amenity=fountain): 실재 시설이라 묻힌 조각 기준으로 빼지 않는다.
                        # 경사지에서는 최저 꼭짓점 기준 윗면이 대부분 지면에 묻히므로, 폴리곤 안 지면 최고점 + FOUNTAIN_LIFT 에 수면을 둔다.
                        # OSM 에 수심·높이·형태 태그가 없어(barrier=kerb 는 테두리가 있다는 뜻만) 테두리·조형물은 만들지 않는다.
                        zs = [ground(x, y) for x, y in water_samples(poly)]
                        B["water"].prism(poly, min(zs) - 0.15, [max(zs) + FOUNTAIN_LIFT] * len(poly))
                        counts["fountains"] = counts.get("fountains", 0) + 1
                        print(f"분수 {el['id']} {t.get('name', '')}: 중심 Three ({sum(x for x, _ in poly) / len(poly):.1f}, {-sum(y for _, y in poly) / len(poly):.1f}), 수면 {max(zs) + FOUNTAIN_LIFT:.2f} m, 지면 {min(zs):.2f}~{max(zs):.2f} m")
                        continue
                    top = zmin + 0.15
                    # 물 윗면이 실제로 지면 위로 드러나는 비율 (WATER_STEP m 격자 표본). 경사지·트랙 주변 깎인 땅에서는
                    # 대부분 지면에 묻히고 일부만 가는 조각으로 삐져나와(예: 모나코 Three (393, 6, −323) 부근) 파란 쐐기처럼 보였다.
                    # 드러나는 비율이 WATER_MIN_VISIBLE 보다 작으면 물 웅덩이로 보이지 않으므로 만들지 않는다
                    samples = water_samples(poly)
                    vis = sum(1 for x, y in samples if ground(x, y) < top - 0.02) / len(samples)
                    if vis < WATER_MIN_VISIBLE:
                        counts["water_hidden"] = counts.get("water_hidden", 0) + 1
                        continue
                    B["water"].prism(poly, zmin - 0.15, [top] * len(poly))
            continue
        # ── 부두 ──
        if t.get("man_made") in ("pier", "breakwater"):
            rings = outer_rings(el, to_xy)
            if rings:
                for poly in rings:
                    if inside_grid(*poly[0]):
                        B["piers"].prism(poly, -1.0, [PIER_TOP] * len(poly))
            else:
                line = [p for p in polyline(el, to_xy) if inside_grid(*p)]
                if len(line) >= 2:
                    B["piers"].ribbon(densify(line), float(t.get("width", 4) or 4), lambda x, y: 1.0, 0.0)
            continue
        # ── 조형물·분수 (모나코만) ──
        if track_id == "monaco" and el["type"] == "node" and (t.get("tourism") == "artwork" or t.get("historic") in ("memorial", "monument", "statue") or t.get("amenity") == "fountain"):
            if el["id"] in ART_EXCLUDE_IDS or t.get("memorial") == "plaque" or t.get("artwork_type") == "mural":
                counts["art_excluded"] = counts.get("art_excluded", 0) + 1
                continue
            x, y = to_xy(el["lat"], el["lon"])
            if t.get("amenity") == "fountain":
                kind = "fountain"
            else:
                at_ = (t.get("artwork_type") or t.get("memorial") or t.get("historic") or "").split(";")[0]
                kind = at_ if at_ in ART_SIZE else ("monument" if t.get("historic") == "monument" else "sculpture")
            mat = "art_bronze" if t.get("material") in ("bronze", "metal", "steel") else "art_stone"
            arts.append((x, y, kind, mat))
            continue
        if track_id == "monaco" and t.get("amenity") == "fountain":
            fountain_polys += outer_rings(el, to_xy)
            continue
        if track_id == "monaco" and t.get("leisure") == "park" and "building" not in t:
            parks += outer_rings(el, to_xy)
            continue
        # ── 숲 영역 (나중에 나무를 심음) ──
        if t.get("landuse") == "forest" or t.get("natural") == "wood":
            holes = rings_of(el, to_xy, "inner")  # 숲 안 빈터(안쪽 경계)에는 심지 않는다
            forests += [(poly, holes) for poly in outer_rings(el, to_xy)]
            continue
        # ── 나무 (점) ──
        if el["type"] == "node" and t.get("natural") == "tree":
            x, y = to_xy(el["lat"], el["lon"])
            if inside_grid(x, y) and track_dist(x, y) > TREE_TRACK_CLEAR.get(track_id, 4.0):
                trees.append((x, y, 0.8 + 0.4 * rng.random(), True))
                counts["trees_osm"] += 1

    # 숲 안에 나무를 고르게 (격자 + 흔들림) 심는다. 트랙 근처는 비운다.
    spacing = FOREST_SPACING.get(track_id, 20.0)
    for poly, holes in forests:
        xs = [p[0] for p in poly]
        ys = [p[1] for p in poly]
        x = min(xs)
        while x < max(xs):
            y = min(ys)
            while y < max(ys):
                px, py = x + rng.uniform(-spacing / 4, spacing / 4), y + rng.uniform(-spacing / 4, spacing / 4)
                if inside_grid(px, py) and point_in_poly(px, py, poly) and not any(point_in_poly(px, py, h) for h in holes) and track_dist(px, py) > max(12.0, TREE_TRACK_CLEAR.get(track_id, 12.0)):
                    trees.append((px, py, 0.8 + 0.6 * rng.random(), False))
                    counts["trees_forest"] += 1
                y += spacing
            x += spacing
    # ── 모나코 조형물·분수 배치 (트랙·건물·도로를 침범하면 뺀다) ──
    placed_art = []
    for x, y, kind, mat in arts:
        if not inside_props(x, y) or track_dist(x, y) < 3.0 or blocked(x, y, 0.5, 1.5, allow_ped=True):
            counts["art_blocked"] = counts.get("art_blocked", 0) + 1
            continue
        z = ground_low(x, y) - 0.2
        if kind == "fountain":
            B["art_stone"].disc(x, y, FOUNTAIN_R, z, z + 0.2 + FOUNTAIN_H, 16)
            B["fountain_water"].disc(x, y, FOUNTAIN_R - 0.3, z, z + 0.2 + FOUNTAIN_H + 0.02, 16)
            B["art_stone"].disc(x, y, 0.35, z, z + 2.2, 8)
        else:
            w, ph, fh = ART_SIZE[kind]
            rot = (hash((round(x), round(y))) % 628) / 100
            B["art_stone"].block(x, y, w, z, z + 0.2 + ph, rot)
            top = z + 0.2 + ph
            if kind in ("statue", "monument"):
                B[mat].figure(x, y, top, fh, w * 0.28)
            elif kind == "bust":
                B[mat].blob(x, y, top - 5.0 * 0.13 + 2.6 * 0.13, 0.13, 0.0, 6)
            else:
                B[mat].abstract(x, y, top, fh, w * 0.5, rot)
        placed_art.append((x, y, kind))
    for poly in fountain_polys:
        cx = sum(p[0] for p in poly) / len(poly)
        cy = sum(p[1] for p in poly) / len(poly)
        if not inside_grid(cx, cy) or any(track_dist(x, y) < 2.0 for x, y in poly):
            continue
        z = min(ground(x, y) for x, y in poly) - 0.2
        B["art_stone"].prism(poly, z, [z + 0.2 + FOUNTAIN_H] * len(poly), 0, 0)
        B["fountain_water"].prism(poly, z, [z + 0.2 + FOUNTAIN_H + 0.02] * len(poly), 0, 0)
        placed_art.append((cx, cy, "fountain_area"))
    counts["art"] = len(placed_art)
    # ── 모나코 공원 녹지: 우산소나무형 나무 + 둥근 화단 ──
    pines = []
    for poly in parks:
        xs = [p[0] for p in poly]
        ys = [p[1] for p in poly]
        cand = []
        x = min(xs)
        while x < max(xs):
            y = min(ys)
            while y < max(ys):
                px, py = x + rng.uniform(-3, 3), y + rng.uniform(-3, 3)
                if inside_props(px, py) and point_in_poly(px, py, poly) and track_dist(px, py) > 6.0 and not blocked(px, py) \
                        and all(math.hypot(px - a[0], py - a[1]) > 5.0 for a in placed_art):
                    cand.append((px, py))
                y += PARK_TREE_SPACING / 2
            x += PARK_TREE_SPACING / 2
        rng.shuffle(cand)
        n_bed = int(abs(area(poly)) / PARK_BED_EVERY)
        for px, py in cand[:n_bed]:
            z = ground_low(px, py) - 0.2
            B["flowers"].disc(px, py, 1.6, z, z + 0.55, 10)
            counts["flower_beds"] = counts.get("flower_beds", 0) + 1
        for px, py in cand[n_bed:]:
            if all(math.hypot(px - a, py - b) > PARK_TREE_SPACING * 0.8 for a, b in pines):
                pines.append((px, py))
    for px, py in pines:
        z = ground_low(px, py) - 0.1
        sc = 0.8 + 0.4 * rng.random()
        B["trunks"].trunk(px, py, z, 7.0 * sc, 0.3 * sc)
        B["crowns_pine"].umbrella(px, py, z, sc, rng.uniform(0, math.pi))
    counts["park_pines"] = len(pines)

    # 건물·도로·피트를 침범하는 숲 나무는 뺀다. OSM 나무 점(실제 가로수 위치)은 건물 안에 있을 때만 뺀다
    n0 = len(trees)
    trees = [tr for tr in trees if inside_props(tr[0], tr[1]) and not (blocked(tr[0], tr[1], -1e9, 0.0) if tr[3] else blocked(tr[0], tr[1]))]
    counts["trees_blocked"] = n0 - len(trees)
    max_trees = MAX_TREES.get(track_id, 3000)
    if len(trees) > max_trees:  # 웹에서 가볍게: 고르게 솎아낸다
        rng.shuffle(trees)
        trees = trees[:max_trees]
    conifer_share = CONIFER_SHARE.get(track_id, 0.3)
    for x, y, sc, _osm in trees:
        z = ground_low(x, y) - 0.1
        if track_id == "monza" and track_dist(x, y) > NEAR_TRACK and rng.random() >= conifer_share:
            B[("crowns_broad", "crowns_broad2", "crowns_broad3")[rng.randrange(3)]].blob(x, y, z, sc, rng.uniform(0, math.pi), *((4, False) if track_dist(x, y) > FAR_TRACK else (6, True)))
            continue
        if rng.random() < conifer_share:
            B["trunks"].trunk(x, y, z, 2.0 * sc, 0.22 * sc)
            B["crowns"].conifer(x, y, z, sc)
        else:
            B["trunks"].trunk(x, y, z, 2.8 * sc, 0.28 * sc)
            crown = ("crowns_broad", "crowns_broad2", "crowns_broad3")[rng.randrange(3)] if track_id == "monza" else "crowns_broad"
            B[crown].broadleaf(x, y, z, sc, rng.uniform(0, math.pi))

    objs = []
    roof_mat = mats["roof_tile"] if track_id == "monaco" else mats["roof"]
    for key, name, mat in (
        ("trunks", "Venue_Trees_Trunks", mats["trunk"]),
        ("crowns", "Venue_Trees_Conifer", mats["crown"]),
        ("crowns_broad", "Venue_Trees_Broadleaf", mats["crown_broad"]),
        ("buildings_light", "Venue_Buildings", [mats["light"], roof_mat]),
        ("buildings_warm", "Venue_Buildings_Warm", [mats["warm"], roof_mat]),
        ("buildings_white", "Venue_Buildings_White", [mats["white"], roof_mat]),
        ("buildings_grey", "Venue_Buildings_Industrial", [mats["grey"], mats["roof"]]),
        ("crowns_broad2", "Venue_Trees_Broadleaf_Dark", mats["crown_broad2"]),
        ("crowns_broad3", "Venue_Trees_Broadleaf_Light", mats["crown_broad3"]),
        ("riv_ochre", "Venue_Buildings_Ochre", [mats["riv_ochre"], roof_mat]),
        ("riv_salmon", "Venue_Buildings_Salmon", [mats["riv_salmon"], roof_mat]),
        ("riv_yellow", "Venue_Buildings_Yellow", [mats["riv_yellow"], roof_mat]),
        ("riv_cream", "Venue_Buildings_Cream", [mats["riv_cream"], roof_mat]),
        ("tower", "Venue_Buildings_Tower", [mats["tower"], mats["roof"]]),
        ("stands", "Venue_Grandstands", [mats["seats"], mats["concrete"]]),
        ("stand_roofs", "Venue_Grandstand_Roofs", mats["stand_roof"]),
        ("stand_steel", "Venue_Grandstand_Columns", mats["steel"]),
        ("fences", "Venue_Catch_Fences", mats["fence"]),
        ("roads", "Venue_Roads", mats["road"]),
        ("pit", "Venue_PitLane", mats["pit"]),
        ("water", "Venue_Water", mats["water"]),
        ("piers", "Venue_Piers", mats["pier"]),
        ("walls", "Venue_Walls", mats["wall"]),
        ("hedges", "Venue_Hedges", mats["hedge"]),
        ("art_stone", "Venue_Art_Stone", mats["stone"]),
        ("art_bronze", "Venue_Art_Bronze", mats["bronze"]),
        ("fountain_water", "Venue_Fountain_Water", mats["fountain_water"]),
        ("crowns_pine", "Venue_Trees_Pine", mats["pine"]),
        ("flowers", "Venue_Flower_Beds", mats["flowers"]),
    ):
        # 나무 잎은 부드러운 음영: 꼭짓점을 이웃 면과 나눠 써서 용량이 크게 줄고 둥근 잎처럼 보임
        # 도로·피트는 지형 삼각형으로 잘린 조각이라, 같은 자리 꼭짓점을 합치고 부드러운 음영으로 꼭짓점을 나눠 쓴다 (용량 절약; 지형도 부드러운 음영)
        if key in ("roads", "pit"):
            bmesh.ops.remove_doubles(B[key].bm, verts=B[key].bm.verts, dist=1e-3)
        o = B[key].finish(name, mat, root, smooth=key.startswith("crowns") or key in ("roads", "pit"))
        if o and key in ("roads", "pit"):
            counts[f"{key}_flipped"] = face_up_to_terrain(o, TerrainTris)
            # 도로는 지형 위 한 장짜리 면이라 지형처럼 뒷면을 그리지 않는다:
            # 맵 밖 낮은 시점에서 시선이 지형 가장자리 아래로 들어가면 도로 밑면이 건물 위 검은 선으로 보였다
            mat.use_backface_culling = True
        if o:
            objs.append(o)
    counts["trees_total"] = len(trees)
    return counts


if __name__ == "__main__":
    ids = sys.argv[1:] or list(TRACKS)
    for tid in ids:
        c = build(tid)
        out = ROOT / "public" / "models" / f"{tid}_venue.glb"
        export_glb(str(out))
        faces = sum(len(o.data.polygons) for o in bpy.data.objects if o.type == "MESH")
        print(f"저장: {out} ({out.stat().st_size / 1024:.0f} KB, 면 {faces}개) {c}")
    finish()
