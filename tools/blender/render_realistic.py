"""
실사 렌더 장면 (Cycles) — 기존 모델은 그대로 두고, 그 위에 품질만 올린다
=======================================================================

  python tools/blender/fetch_polyhaven.py      # 먼저 한 번: Poly Haven CC0 에셋 내려받기
  python tools/blender/render_realistic.py [monza|monaco]   (생략하면 둘 다)

하는 일 (요청 순서대로)
  1. 장면 파악: public/models/ 의 기존 glb(차·서킷·경기장)를 **고치지 않고** 불러와 물체 목록을 분류해 출력
  2. 디테일 보정: 각진 부품(방호벽·연석·갠트리·건물·관중석·차의 작은 상자 부품)에 Bevel 모디파이어 + Shade Smooth,
     차 재질을 실제 차처럼 (클리어코트 도장, 카본, 금속 림, 고무 타이어, 틴트 바이저 유리, 거울, 빨간 후미등 발광)
  3. Poly Haven 2K PBR 질감으로 교체: 노면·잔디·자갈·콘크리트·포장·기와. 월드 크기(m) 기준 박스 투영 +
     큰 노이즈로 색을 살짝 흔들어 반복 무늬가 덜 보이게
  4. 소품 배치: 바위·덤불·풀·나무·타이어 더미·콘크리트 바리케이드·가로등.
     위에서 아래로 광선을 쏴 **지형(Terrain)에 맞을 때만** 그 높이에 놓는다 → 공중에 뜨지 않고,
     도로·건물·관중석·기존 나무 위에는 놓이지 않는다. 소품끼리도 반지름만큼 떨어뜨린다.
  5. 조명: 기본 조명 없이 Poly Haven 야외 HDRI 를 월드 조명으로, Cycles + 노이즈 제거, AgX 색 변환

결과: docs/images/real_*.jpg (Cycles), docs/images/real_check_*.jpg (확인용 솔리드 화면),
      tools/blender/_out/realistic_<서킷>.blend (git 에 안 올림)

주의: 이 장면은 **보여주기용 렌더 전용**이다. 웹 앱이 쓰는 public/models/*.glb 는 바뀌지 않는다
(2K 질감·수백만 면 나무를 웹에 넣으면 너무 무겁다). 소품 위치는 실제 자료가 아니라 연출(가정)이다.
"""

import math
import os
import random
import sys
from pathlib import Path

import bpy
import mathutils

sys.path.insert(0, str(Path(__file__).resolve().parent))
from build_track import TRACKS, read_centerline  # noqa: E402
from common import finish, reset_scene  # noqa: E402
from render_preview import camera  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
PH = Path(__file__).resolve().parent / "_polyhaven"
M = ROOT / "public" / "models"
IMG = ROOT / "docs" / "images"
OUT = Path(__file__).resolve().parent / "_out"

# Poly Haven 질감: (이름, 한 장의 실제 크기 m — /info API 의 dimensions)
TEX = {
    "asphalt": ("asphalt_track", 2.0),
    "grass": ("grass_ground", 2.51),
    "gravel": ("floor_pebbles_01", 3.0),
    "concrete": ("concrete_wall_004", 2.0),
    "pavement": ("concrete_pavement", 1.8),
    "roof": ("clay_roof_tiles", 4.0),
}
# 기존 재질 이름 → (질감, 색 곱, 거칠기 곱, 범프 세기)
MAT_MAP = {
    "Asphalt": ("asphalt", (1, 1, 1), 1.0, 0.25),
    "Rubber_Line": ("asphalt", (0.45, 0.45, 0.47), 0.85, 0.15),
    "Road": ("asphalt", (1, 1, 1), 1.0, 0.25),
    "PitLane": ("asphalt", (0.9, 0.9, 0.9), 1.0, 0.25),
    "Grass": ("grass", (0.78, 1.0, 0.55), 1.0, 0.5),  # 초록 틴트 (짧게 깎은 잔디 느낌, 연출)
    "Gravel": ("gravel", (1, 1, 1), 1.0, 0.8),
    "Runoff_Asphalt": ("asphalt", (1.12, 1.12, 1.12), 1.0, 0.2),
    "Barrier": ("concrete", (1, 1, 1), 1.0, 0.3),
    "Tunnel": ("concrete", (0.9, 0.9, 0.9), 1.0, 0.3),
    "City_Ground": ("pavement", (1, 1, 1), 1.0, 0.4),
    "Grandstand_Concrete": ("concrete", (1, 1, 1), 1.0, 0.3),
    "Roof_Terracotta": ("roof", (1, 1, 1), 1.0, 0.6),
    "Pier": ("concrete", (1, 1, 1), 1.0, 0.3),
    "Wall": ("concrete", (1, 1, 1), 1.0, 0.3),
}
# 베벨: 이름 앞부분 → 폭 (m). 얇은 판(엔드플레이트 12 mm 등)보다 작게.
BEVEL = [
    (("Barrier_", "Tunnel_"), 0.05),
    (("Track_Kerbs",), 0.02),
    (("Gantry_", "Start_Lamp"), 0.03),
    (("Venue_Buildings", "Venue_Grandstand", "Venue_Walls", "Venue_Piers"), 0.12),
    (("Mirror_", "Sidepod_Louvre", "TCam", "Steering", "BrakeDuct", "Upright", "Helmet_Visor", "RearWing_Actuator", "Airbox_Inlet", "Rain_Light"), 0.004),
    (("FrontWing_Endplate", "RearWing_Endplate", "RearWing_Pylon", "FrontWing_Footplate", "Floor", "Diffuser"), 0.002),
]


# ───────────────────────── 1. 장면 불러오기·파악 ─────────────────────────
def load_scene(tid):
    reset_scene()
    for f in (f"{tid}_track.glb", f"{tid}_venue.glb", "car.glb"):
        bpy.ops.import_scene.gltf(filepath=str(M / f))
    cfg = TRACKS[tid]
    raw = read_centerline(cfg["csv"], cfg["z"])
    car = bpy.data.objects["Car"]
    (x0, y0, *_), (x1, y1, *_) = raw[3], raw[4]
    car.location = (x0, y0, raw[3][4])
    car.rotation_mode = "XYZ"
    car.rotation_euler = (0, 0, math.atan2(y1 - y0, x1 - x0))
    return raw


def classify(o):
    """물체 하나를 차 / 도로 / 지형 / 배경 으로 나눈다 (부모 사슬로 판단)"""
    p = o
    while p.parent:
        p = p.parent
    if p.name == "Car":
        return "자동차"
    if o.name.startswith(("Terrain", "Ground", "Sea")):
        return "지형"
    if o.name.startswith(("Track_", "StartLine", "Start_", "Gantry", "Runoff", "Gravel", "Barrier", "Catch_Fence", "Tunnel")):
        return "도로"
    return "배경"


def scene_report(tid):
    groups = {}
    for o in bpy.data.objects:
        if o.type == "MESH":
            groups.setdefault(classify(o), []).append(o)
    lines = [f"## {tid} 장면 물체 ({sum(len(v) for v in groups.values())}개 메시)"]
    for k, v in groups.items():
        faces = sum(len(o.data.polygons) for o in v)
        names = sorted({o.name.split(".")[0].rstrip("_0123456789LR") or o.name for o in v})
        lines.append(f"- {k}: {len(v)}개, 면 {faces:,}개 — {', '.join(names[:14])}{' …' if len(names) > 14 else ''}")
    print("\n".join(lines))
    return lines


# ───────────────────────── 2. 디테일 보정 ─────────────────────────
def bevel_and_smooth():
    n = 0
    for o in bpy.data.objects:
        if o.type != "MESH":
            continue
        for prefixes, width in BEVEL:
            if o.name.startswith(prefixes):
                m = o.modifiers.new("Bevel", "BEVEL")
                m.width = width
                m.segments = 2
                m.limit_method = "ANGLE"
                m.angle_limit = math.radians(40)
                m.use_clamp_overlap = True
                m.harden_normals = True
                for p in o.data.polygons:
                    p.use_smooth = True
                n += 1
                break
    print(f"베벨 + 스무스: {n}개 물체")


def bsdf_of(mat):
    return next((nd for nd in mat.node_tree.nodes if nd.type == "BSDF_PRINCIPLED"), None)


def set_inputs(b, **kw):
    names = {"base": "Base Color", "metal": "Metallic", "rough": "Roughness", "coat": "Coat Weight", "coat_rough": "Coat Roughness",
             "trans": "Transmission Weight", "ior": "IOR", "emis_col": "Emission Color", "emis": "Emission Strength", "spec": "Specular IOR Level"}
    for k, v in kw.items():
        inp = b.inputs[names[k]]
        if k in ("base", "emis_col"):
            for lk in list(inp.links):  # 이미지가 꽂혀 있으면 떼고 단색으로
                b.id_data.links.remove(lk)
            inp.default_value = (*v, 1.0)
        else:
            inp.default_value = v


def car_materials():
    """차 재질을 실제 차처럼: 도장 = 클리어코트, 카본 = 반광 + 코트, 림 = 금속, 타이어 = 거친 고무"""
    for mat in bpy.data.materials:
        base = mat.name.split(".")[0]
        b = bsdf_of(mat) if mat.use_nodes else None
        if not b:
            continue
        if base in ("Body_Teal", "Accent_White", "Flap_Orange", "Helmet"):
            set_inputs(b, metal=0.15, rough=0.32, coat=1.0, coat_rough=0.03)
        elif base == "Carbon":
            set_inputs(b, base=(0.018, 0.019, 0.022), metal=0.2, rough=0.38, coat=0.6, coat_rough=0.08)
        elif base == "Rim":
            set_inputs(b, base=(0.55, 0.56, 0.58), metal=1.0, rough=0.22)
        elif base == "Tyre":
            set_inputs(b, base=(0.022, 0.022, 0.024), metal=0.0, rough=0.88, spec=0.3)
        elif base == "Tyre_Band":
            set_inputs(b, rough=0.7)
        elif base == "Mirror_Glass":
            set_inputs(b, base=(0.9, 0.92, 0.95), metal=1.0, rough=0.02)
        elif base == "Exhaust_Metal":
            set_inputs(b, base=(0.35, 0.28, 0.22), metal=1.0, rough=0.35)
        elif base == "Rain_Light":
            set_inputs(b, base=(0.6, 0.02, 0.02), emis_col=(1.0, 0.05, 0.03), emis=6.0, rough=0.2)
    # 바이저는 조종석 판과 같은 검은 재질을 쓰므로 따로 틴트 유리 재질을 준다
    visor = bpy.data.materials.new("Visor_Glass")
    visor.use_nodes = True
    set_inputs(bsdf_of(visor), base=(0.05, 0.06, 0.08), trans=1.0, ior=1.5, rough=0.03, metal=0.0)
    for o in bpy.data.objects:
        if o.name.startswith("Helmet_Visor") and o.type == "MESH":
            o.data.materials.clear()
            o.data.materials.append(visor)


# ───────────────────────── 3. Poly Haven PBR 질감 ─────────────────────────
def pbr(mat, key, tint, rough_mul, bump):
    tid, size_m = TEX[key]
    folder = PH / "textures" / tid
    nt = mat.node_tree
    nt.nodes.clear()
    N, L = nt.nodes, nt.links
    out = N.new("ShaderNodeOutputMaterial")
    b = N.new("ShaderNodeBsdfPrincipled")
    L.new(b.outputs[0], out.inputs[0])
    tc = N.new("ShaderNodeTexCoord")
    mp = N.new("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = (1 / size_m,) * 3  # 월드 1 m = 질감 1/size 장 → 실제 크기 그대로
    L.new(tc.outputs["Object"], mp.inputs["Vector"])

    def img(name, non_color):
        t = N.new("ShaderNodeTexImage")
        t.image = bpy.data.images.load(str(folder / name), check_existing=True)
        if non_color:
            t.image.colorspace_settings.name = "Non-Color"
        t.projection = "BOX"  # 박스 투영: UV 없이도 비탈·벽에서 찌그러지지 않음
        t.projection_blend = 0.25
        L.new(mp.outputs[0], t.inputs["Vector"])
        return t

    diff = img("diff.jpg", False)
    rough = img("rough.jpg", True) if (folder / "rough.jpg").exists() else None
    # 반복 무늬 줄이기: 30~60 m 크기의 큰 노이즈로 밝기를 0.82~1.12 배 흔든다
    noise = N.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = 0.025
    L.new(tc.outputs["Object"], noise.inputs["Vector"])
    rng = N.new("ShaderNodeMapRange")
    rng.inputs["To Min"].default_value = 0.82
    rng.inputs["To Max"].default_value = 1.12
    L.new(noise.outputs["Fac"], rng.inputs["Value"])
    mul = N.new("ShaderNodeVectorMath")
    mul.operation = "MULTIPLY"
    L.new(diff.outputs["Color"], mul.inputs[0])
    tintn = N.new("ShaderNodeVectorMath")
    tintn.operation = "SCALE"
    L.new(rng.outputs["Result"], tintn.inputs["Scale"])
    tintn.inputs[0].default_value = tint
    L.new(tintn.outputs[0], mul.inputs[1])
    L.new(mul.outputs[0], b.inputs["Base Color"])
    if rough:
        rm = N.new("ShaderNodeMath")
        rm.operation = "MULTIPLY"
        rm.inputs[1].default_value = rough_mul
        L.new(rough.outputs["Color"], rm.inputs[0])
        L.new(rm.outputs[0], b.inputs["Roughness"])
    # 노멀 맵은 탄젠트(UV) 기준이라 박스 투영과 맞지 않으므로, 색 밝기로 범프를 준다
    bp = N.new("ShaderNodeBump")
    bp.inputs["Strength"].default_value = bump
    bp.inputs["Distance"].default_value = 0.02
    L.new(diff.outputs["Color"], bp.inputs["Height"])
    L.new(bp.outputs["Normal"], b.inputs["Normal"])


def replace_textures():
    done = []
    for mat in bpy.data.materials:
        base = mat.name.split(".")[0]
        if base in MAT_MAP and mat.use_nodes:
            pbr(mat, *MAT_MAP[base])
            done.append(base)
    print("PBR 질감 교체:", sorted(set(done)))


# ───────────────────────── 4. 소품 ─────────────────────────
def load_asset(mid):
    """Poly Haven glTF 를 불러와 변형(노드)마다 숨긴 컬렉션 하나로 만든다 → 컬렉션 인스턴스로 가볍게 복제"""
    path = next((PH / "models" / mid).glob("*.gltf"))
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=str(path))
    new = [o for o in bpy.data.objects if o not in before]
    tops = [o for o in new if o.parent is None]
    variants = []
    for k, top in enumerate(tops):
        col = bpy.data.collections.new(f"PH_{mid}_{k}")
        stack = [top]
        while stack:
            o = stack.pop()
            for c in list(o.users_collection):
                c.objects.unlink(o)
            col.objects.link(o)
            stack += list(o.children)
        top.location = (0, 0, 0)  # 변형들이 옆으로 늘어서 있으면 원점으로
        bpy.context.view_layer.update()
        pts = [o.matrix_world @ mathutils.Vector(c) for o in col.all_objects if o.type == "MESH" for c in o.bound_box]
        xs, ys, zs = [p.x for p in pts], [p.y for p in pts], [p.z for p in pts]
        variants.append({"col": col, "r": max(max(xs) - min(xs), max(ys) - min(ys)) / 2, "h": max(zs), "zmin": min(zs)})
    return variants


class Placer:
    def __init__(self, raw, seed):
        self.raw = raw
        self.rng = random.Random(seed)
        self.placed = []  # (x, y, r)
        self.dg = bpy.context.evaluated_depsgraph_get()
        cell = 30.0
        self.cell = cell
        self.grid = {}
        for p in raw:
            self.grid.setdefault((int(p[0] // cell), int(p[1] // cell)), []).append(p)
        self.count = {}

    def edge_dist(self, x, y):
        best = 1e9
        cx, cy = int(x // self.cell), int(y // self.cell)
        for dx in (-2, -1, 0, 1, 2):
            for dy in (-2, -1, 0, 1, 2):
                for p in self.grid.get((cx + dx, cy + dy), ()):
                    best = min(best, math.hypot(p[0] - x, p[1] - y) - max(p[2], p[3]))
        return best

    def ground(self, x, y, allow):
        hit, loc, nrm, _, obj, _ = bpy.context.scene.ray_cast(self.dg, (x, y, 3000.0), (0, 0, -1))
        if not hit or nrm.z < 0.85 or not obj.name.startswith(allow):
            return None
        return loc.z

    def put(self, variants, x, y, allow=("Terrain",), scale=(0.85, 1.15), min_edge=2.0, z_off=0.0, rot=None, name="prop", r_scale=1.0):
        v = self.rng.choice(variants)
        s = self.rng.uniform(*scale)
        r = v["r"] * s * r_scale
        if self.edge_dist(x, y) < min_edge + r:
            return False
        if any(math.hypot(x - px, y - py) < r + pr for px, py, pr in self.placed):
            return False
        # 소품 발자국의 가운데와 네 귀퉁이가 모두 지형 위여야 한다 (건물·도로에 걸치지 않게)
        zs = [self.ground(x + dx, y + dy, allow) for dx, dy in ((0, 0), (r * 0.7, 0), (-r * 0.7, 0), (0, r * 0.7), (0, -r * 0.7))]
        if any(z is None for z in zs):
            return False
        z = min(zs) - v["zmin"] * s + z_off  # 가장 낮은 곳에 맞춤 → 뜨지 않음 (비탈에선 살짝 묻힘)
        e = bpy.data.objects.new(name, None)
        e.instance_type = "COLLECTION"
        e.instance_collection = v["col"]
        e.location = (x, y, z)
        e.scale = (s, s, s)
        e.rotation_euler[2] = self.rng.uniform(0, 2 * math.pi) if rot is None else rot
        bpy.context.scene.collection.objects.link(e)
        self.placed.append((x, y, r))
        self.count[name] = self.count.get(name, 0) + 1
        return True

    def frame(self, i):
        n = len(self.raw)
        a, b = self.raw[(i + 1) % n], self.raw[i % n]
        h = math.atan2(a[1] - b[1], a[0] - b[0])
        return self.raw[i % n], (math.cos(h), math.sin(h)), (-math.sin(h), math.cos(h))

    def scatter(self, variants, idx_range, d_range, tries, **kw):
        """중심선 점 idx_range 구간, 트랙 가장자리에서 d_range m 떨어진 곳에 무작위로"""
        for _ in range(tries):
            i = self.rng.randrange(*idx_range)
            p, t, nrm = self.frame(i)
            side = self.rng.choice((1, -1))
            w = p[3] if side > 0 else p[2]
            d = w + self.rng.uniform(*d_range)
            along = self.rng.uniform(-3, 3)
            self.put(variants, p[0] + side * nrm[0] * d + t[0] * along, p[1] + side * nrm[1] * d + t[1] * along, **kw)


def clusters(name, cell, merge):
    """합쳐진 메시(나무 줄기·잎)의 꼭짓점을 위치별로 묶어 (x, y, z최저, z최고) 목록으로"""
    o = bpy.data.objects.get(name)
    if not o or o.type != "MESH":
        return []
    cells = {}
    for v in o.data.vertices:
        w = o.matrix_world @ v.co
        cells.setdefault((math.floor(w.x / cell), math.floor(w.y / cell)), []).append(w)
    out = []
    for pts in cells.values():
        x = sum(p.x for p in pts) / len(pts)
        y = sum(p.y for p in pts) / len(pts)
        z0, z1 = min(p.z for p in pts), max(p.z for p in pts)
        for k, (ox, oy, oz0, oz1) in enumerate(out):
            if math.hypot(ox - x, oy - y) < merge:  # 칸 경계에 걸려 둘로 나뉜 것 합치기
                out[k] = ((ox + x) / 2, (oy + y) / 2, min(oz0, z0), max(oz1, z1))
                break
        else:
            out.append((x, y, z0, z1))
    return out


def replace_lowpoly_trees(P, firs, broads):
    """
    기존 경기장 모델의 단순 나무(Venue_Trees_*)는 지우지 않고 렌더에서만 숨긴 뒤,
    같은 위치·같은 높이에 Poly Haven 나무를 세운다 (침엽수 자리는 전나무, 활엽수 자리는 활엽수).
    """
    trunks = clusters("Venue_Trees_Trunks", 1.0, 1.2)
    conifer_tops = clusters("Venue_Trees_Conifer", 4.0, 3.0)
    broad_tops = clusters("Venue_Trees_Broadleaf", 4.0, 3.0)
    n = 0
    for x, y, z0, _ in trunks:
        near_c = [c for c in conifer_tops if math.hypot(x - c[0], y - c[1]) < 1.5]
        near_b = [c for c in broad_tops if math.hypot(x - c[0], y - c[1]) < 1.5]
        is_conifer = bool(near_c)
        v = P.rng.choice(firs if is_conifer else broads)
        crown = (near_c or near_b or [None])[0]
        h = (crown[3] - z0) if crown else 8.0  # 원래 나무 꼭대기 높이를 그대로
        s = h / (v["h"] - v["zmin"])
        e = bpy.data.objects.new("Tree_Real", None)
        e.instance_type = "COLLECTION"
        e.instance_collection = v["col"]
        e.location = (x, y, z0 + 0.05 - v["zmin"] * s)
        e.scale = (s, s, s)
        e.rotation_euler[2] = P.rng.uniform(0, 2 * math.pi)
        bpy.context.scene.collection.objects.link(e)
        P.placed.append((x, y, v["r"] * s * 0.6))
        n += 1
    for name in ("Venue_Trees_Trunks", "Venue_Trees_Conifer", "Venue_Trees_Broadleaf"):
        o = bpy.data.objects.get(name)
        if o:
            o.hide_render = True  # 삭제하지 않음 (장면에 그대로 있음)
    P.count["Tree_Real(기존 나무 자리)"] = n


def add_props(tid, raw):
    A = {m: load_asset(m) for m in ("boulder_01", "rock_moss_set_01", "namaqualand_boulder_02", "shrub_01", "shrub_02", "shrub_04",
                                    "grass_medium_01", "fern_02", "fir_tree_01", "tree_small_02", "old_tyre", "concrete_road_barrier", "street_lamp_01")}
    rocks = A["boulder_01"] + A["rock_moss_set_01"] + A["namaqualand_boulder_02"]
    shrubs = A["shrub_01"] + A["shrub_02"] + A["shrub_04"]
    trees = A["fir_tree_01"] + A["tree_small_02"]
    P = Placer(raw, 7)
    replace_lowpoly_trees(P, A["fir_tree_01"], A["tree_small_02"])
    n = len(raw)
    if tid == "monza":
        # 카메라가 보는 구간: 출발선 앞뒤(점 −50~70), 파라볼리카(점 980~1110)
        zones = [(n - 50, n + 70), (980, 1110)]
        for zr in zones:
            P.scatter(A["grass_medium_01"], zr, (2.0, 14.0), 900, scale=(0.9, 1.6), min_edge=1.5, name="Grass_Clump")
            P.scatter(A["fern_02"], zr, (4.0, 20.0), 120, min_edge=3.0, name="Fern")
            P.scatter(shrubs, zr, (8.0, 40.0), 260, scale=(0.9, 1.4), min_edge=6.0, name="Shrub")
            P.scatter(rocks, zr, (10.0, 50.0), 60, scale=(0.6, 1.1), min_edge=8.0, name="Rock")
            P.scatter(trees, zr, (35.0, 140.0), 260, scale=(0.8, 1.2), min_edge=30.0, name="Tree")
        # 파라볼리카 자갈밭 바깥 끝을 따라 타이어 벽 (지름 0.6 m 타이어를 눕혀 3단, 0.6 m 마다 — 가정 배치)
        tyre = A["old_tyre"][0]
        THICK = 0.165  # 타이어 폭 (모델 경계 상자, 눕히면 높이)
        for i in range(990, 1100):
            p, t, nrm = P.frame(i)
            q = raw[(i + 1) % n]
            for side in (1, -1):
                w0 = p[3] if side > 0 else p[2]
                # 자갈밭이 이 쪽에 있는지 (가장자리에서 27 m 지점이 자갈이어야)
                gx, gy = p[0] + side * nrm[0] * (w0 + 27.0), p[1] + side * nrm[1] * (w0 + 27.0)
                h2 = bpy.context.scene.ray_cast(P.dg, (gx, gy, 3000.0), (0, 0, -1))
                if not h2[0] or not h2[4].name.startswith("Gravel"):
                    continue
                seg = math.dist(p[:2], q[:2])
                for k in range(max(1, int(seg / 0.62))):
                    f = k / max(1, int(seg / 0.62))
                    d = w0 + 28.6
                    x = p[0] + (q[0] - p[0]) * f + side * nrm[0] * d
                    y = p[1] + (q[1] - p[1]) * f + side * nrm[1] * d
                    hit, loc, _, _, obj, _ = bpy.context.scene.ray_cast(P.dg, (x, y, 3000.0), (0, 0, -1))
                    if not hit or not obj.name.startswith(("Terrain", "Gravel")):
                        continue
                    for lvl in range(3):
                        e = bpy.data.objects.new("Tyre_Wall", None)
                        e.instance_type = "COLLECTION"
                        e.instance_collection = tyre["col"]
                        e.location = (x, y, loc.z + THICK / 2 + lvl * THICK)
                        e.rotation_euler = (math.pi / 2, 0, P.rng.uniform(0, 6.28))  # 눕힘
                        bpy.context.scene.collection.objects.link(e)
                    P.placed.append((x, y, 0.32))
                    P.count["Tyre_Wall_stack"] = P.count.get("Tyre_Wall_stack", 0) + 1
        # 출발선 뒤 피트 쪽 가장자리 바깥에 콘크리트 바리케이드 줄 (가정 배치)
        for i in range(n - 30, n + 20, 1):
            p, t, nrm = P.frame(i)
            d = p[2] + 6.0
            P.put(A["concrete_road_barrier"], p[0] - nrm[0] * d, p[1] - nrm[1] * d, scale=(1, 1), min_edge=4.0, rot=math.atan2(t[1], t[0]), name="Barricade", r_scale=0.5)
    else:
        # 모나코: 출발선 앞뒤 시가지 — 방호벽 바깥 인도에 가로등, 빈 땅에 덤불·작은 나무
        zr = (n - 40, n + 60)
        for i in range(zr[0], zr[1], 6):
            p, t, nrm = P.frame(i)
            for side in (1, -1):
                d = (p[3] if side > 0 else p[2]) + 2.6
                P.put(A["street_lamp_01"], p[0] + side * nrm[0] * d, p[1] + side * nrm[1] * d, allow=("Terrain", "Venue_Roads"),
                      scale=(1, 1), min_edge=2.0, rot=math.atan2(t[1], t[0]) + (math.pi / 2 if side < 0 else -math.pi / 2), name="Street_Lamp", r_scale=0.3)
        P.scatter(shrubs, zr, (3.0, 25.0), 300, scale=(0.8, 1.2), min_edge=3.0, name="Shrub")
        P.scatter(A["tree_small_02"], zr, (5.0, 40.0), 120, min_edge=5.0, name="Tree")
        P.scatter(A["grass_medium_01"], zr, (3.0, 20.0), 300, min_edge=3.0, name="Grass_Clump")
        P.scatter(rocks, zr, (6.0, 30.0), 30, scale=(0.4, 0.8), min_edge=5.0, name="Rock")
    print("소품:", P.count)
    return P.count


# ───────────────────────── 5. 조명·렌더 ─────────────────────────
def setup_world():
    sc = bpy.context.scene
    samples = int(os.environ.get("SAMPLES", "96"))  # 빠른 확인: SAMPLES=8 SCALE=50
    for o in [o for o in bpy.data.objects if o.type == "LIGHT"]:  # 기본 점·태양 조명 정리
        bpy.data.objects.remove(o)
    w = bpy.data.worlds.new("HDRI")
    w.use_nodes = True
    nt = w.node_tree
    env = nt.nodes.new("ShaderNodeTexEnvironment")
    env.image = bpy.data.images.load(str(next((PH / "hdri").glob("*.hdr"))))
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.inputs["Rotation"].default_value = (0, 0, math.radians(120))  # 해가 카메라 옆쪽에서 비추도록
    tc = nt.nodes.new("ShaderNodeTexCoord")
    nt.links.new(tc.outputs["Generated"], mp.inputs["Vector"])
    nt.links.new(mp.outputs[0], env.inputs["Vector"])
    nt.links.new(env.outputs["Color"], nt.nodes["Background"].inputs["Color"])
    nt.nodes["Background"].inputs["Strength"].default_value = 1.0
    sc.world = w
    sc.render.engine = "CYCLES"
    sc.cycles.device = "CPU"
    sc.cycles.samples = samples
    sc.cycles.use_denoising = True
    sc.cycles.max_bounces = 6
    sc.render.resolution_x, sc.render.resolution_y = 1280, 720
    sc.render.resolution_percentage = int(os.environ.get("SCALE", "100"))
    sc.render.image_settings.file_format = "JPEG"
    sc.render.image_settings.quality = 88
    try:
        sc.view_settings.view_transform = "AgX"
        sc.view_settings.look = "AgX - Medium High Contrast"
    except TypeError:
        pass


def shoot(path, clay=False):
    """clay=True: 확인용 — 모든 재질을 흰 점토로 덮어 모양·겹침·뜬 곳만 보이게 (GPU 가 없어 Workbench 대신 Cycles)"""
    sc = bpy.context.scene
    vl = bpy.context.view_layer
    samples = sc.cycles.samples
    if clay:
        m = bpy.data.materials.get("Clay_Check") or bpy.data.materials.new("Clay_Check")
        m.use_nodes = True
        set_inputs(bsdf_of(m), base=(0.8, 0.8, 0.8), rough=0.7, metal=0.0)
        vl.material_override = m
        sc.cycles.samples = min(samples, 32)
    sc.render.filepath = str(path)
    bpy.ops.render.render(write_still=True)
    vl.material_override = None
    sc.cycles.samples = samples
    print("렌더:", path)


def at(raw, i, back, side, up, ahead, lens=30):
    x, y, *_, z = raw[i % len(raw)]
    a, b = raw[(i + 1) % len(raw)], raw[i % len(raw)]
    h = math.atan2(a[1] - b[1], a[0] - b[0])
    c, s = math.cos(h), math.sin(h)
    camera((x - back * c - side * s, y - back * s + side * c, z + up), (x + ahead * c, y + ahead * s, z), lens=lens)


def run(tid):
    raw = load_scene(tid)
    report = scene_report(tid)
    bevel_and_smooth()
    car_materials()
    replace_textures()
    setup_world()
    counts = add_props(tid, raw)
    OUT.mkdir(exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(OUT / f"realistic_{tid}.blend"))
    if tid == "monza":
        # 기존 미리보기(render_track.py, render_venue.py)와 같은 구도
        car_cam(raw)
        shoot(IMG / "real_monza_car_start.jpg")
        at(raw, 2, 60, -45, 28, 260)
        shoot(IMG / "real_monza_main_straight.jpg")
        shoot(IMG / "real_check_monza_main_straight.jpg", clay=True)
        at(raw, 1040, 120, 140, 90, 120)
        shoot(IMG / "real_monza_parabolica.jpg")
        shoot(IMG / "real_check_monza_parabolica.jpg", clay=True)
        at(raw, 1060, 25, 40, 7, 60, lens=28)
        shoot(IMG / "real_monza_parabolica_low.jpg")
    else:
        at(raw, 3, 12, 0, 4, 60)
        shoot(IMG / "real_monaco_street.jpg")
        shoot(IMG / "real_check_monaco_street.jpg", clay=True)
        car_cam(raw, front=True)
        shoot(IMG / "real_monaco_car_front.jpg")
    return report, counts


def car_cam(raw, front=False):
    (x0, y0, *_), (x1, y1, *_) = raw[3], raw[4]
    h = math.atan2(y1 - y0, x1 - x0)
    z0 = raw[3][4]
    c, s = math.cos(h), math.sin(h)
    if front:  # 앞쪽 비스듬히 낮게
        camera((x0 + 5.2 * c - 3.2 * s, y0 + 5.2 * s + 3.2 * c, z0 + 1.1), (x0, y0, z0 + 0.35), lens=40)
    else:  # 뒤쪽 비스듬히 (기존 track_car_start 와 같은 구도)
        camera((x0 - 9 * c + 4 * s, y0 - 9 * s - 4 * c, z0 + 2.6), (x0, y0, z0 + 0.4), lens=32)


if __name__ == "__main__":
    ids = [a for a in sys.argv[1:] if a in TRACKS] or list(TRACKS)
    log = []
    for tid in ids:
        rep, cnt = run(tid)
        log += rep + [f"- 소품: {cnt}", ""]
    (OUT / "scene_report.md").write_text("\n".join(log), encoding="utf-8")
    finish()
