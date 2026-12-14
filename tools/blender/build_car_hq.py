"""
고디테일 그라운드 이펙트 F1 머신 (F1_HQ) — 렌더·감상용 하드서피스 모델
=====================================================================

웹 시뮬레이터용 public/models/car.glb 는 건드리지 않는다. 로고·스폰서·실제 팀 리버리 없음.

모델링 규칙 (모든 부품 공통)
  1. 기본 도형(cube/cylinder/sphere)을 쓰지 않는다. 모든 형상은 bmesh 단면 루프를 bridge_loops 로 잇거나
     (로프트·스윕·회전체), 베지어 커브(헤일로)를 단면 오브젝트로 압출해 만든다.
  2. 모든 메시: Subdivision Surface(levels=2, render_levels=3) + Bevel(segments=3, 각도 제한) + use_smooth.
  3. 대칭 부품은 +X 쪽 절반만 만들고 Mirror(X 축, Bisect, Merge)로 완성한다.

좌표: X = 옆(+X 가 한쪽), Y = 앞뒤 (앞 = −Y), Z = 위. 원점 = 휠베이스 가운데 바닥.

치수 (m) 와 출처 / 상태
  휠베이스 3.4, 전폭 1.9 : 2026 규정 (formula1.com "Everything you need to know about the new F1 rules for 2026")
      차체는 2022~2025 비율(휠베이스 3.6·전폭 2.0)로 만든 뒤 remap_2026() 으로 줄인다:
      옆(X)은 0.95 배, 앞뒤(Y)는 차축 안쪽 0.9 배 + 앞·뒤 끝 ±0.1 m 이동 (바퀴·브레이크·서스펜션·드라이버는 제외)
  타이어 외경 0.72, 폭 앞 0.305 / 뒤 0.405 : 사용자 지정값 (2026 실제 타이어는 이보다 조금 좁다고 보도됨)
  18인치 림 반지름 0.2286 (= 9 in) : 정의값
  브레이크 디스크 지름 앞 0.328 / 뒤 0.28, 두께 0.032 : 근사 (보도·사진 기준)
  차체 단면, 윙 위치, 터널 높이, 헬멧 크기 등 나머지 : 사진을 보고 맞춘 근사값 (공식 도면 없음)

실행:  STAGE=1..4 python tools/blender/build_car_hq.py      (bpy 4.2)
  STAGE 까지의 단계를 차례로 만들고, 단계마다 오류 없이 만들어졌는지 오브젝트 수를 출력한다.
  RENDER=check  : 단계 확인용 빠른 렌더 (scratchpad 대신 tools/blender/_out/stage<N>.jpg)
  RENDER=final  : 최종 렌더 docs/images/f1hq_*.jpg
  결과 .blend   : tools/blender/_out/f1_hq.blend
  EXPORT=web    : 웹용 경량 GLB 를 tools/blender/web/car_hq_web.glb 로 내보냄 (car_web_export.py, STAGE 는 3 으로 둔다)
"""

import math
import os
import sys
from pathlib import Path

import bpy
import bmesh
from mathutils import Vector

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import naca4  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "tools" / "blender" / "_out"
IMG = ROOT / "docs" / "images"
PH = ROOT / "tools" / "blender" / "_polyhaven"
STAGE = int(os.environ.get("STAGE", "4"))

# ── 치수 ──────────────────────────────────────────────────
WB = 3.4  # 2026 규정
YF, YR = -WB / 2, WB / 2  # 앞·뒤 차축 Y
TYRE_R = 0.36
RIM_R = 0.2286
TW_F, TW_R = 0.305, 0.405
HT_F = 0.95 - TW_F / 2 - 0.005  # 바퀴 중심 X (전폭 1.9 안)
HT_R = 0.95 - TW_R / 2 - 0.005
RIDE = 0.035  # 플랭크 아래면 높이 (근사)

COL = {}
MATS = {}


# ═════════════════════ 공통 도구 ═════════════════════
def collection(name):
    c = bpy.data.collections.new(name)
    bpy.context.scene.collection.children.link(c)
    COL["cur"] = c
    return c


def base_mat(name, rgb, rough=0.5, metal=0.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*rgb, 1)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    MATS[name] = m
    return m


def make_base_materials():
    """1~3 단계에서는 색만 있는 기본 재질. 4 단계에서 노드 셰이더로 바꾼다."""
    # 리버리: 메탈릭 네이비 + 실버 투톤, 레드 포인트 (가상 디자인, 실제 팀 아님)
    base_mat("MAT_Body_Paint", (0.010, 0.028, 0.085), 0.3)
    base_mat("MAT_Accent", (0.75, 0.76, 0.78), 0.25, 0.9)
    base_mat("MAT_Flap", (0.72, 0.02, 0.025), 0.3)
    base_mat("MAT_Livery_Red", (0.72, 0.02, 0.025), 0.25)
    base_mat("MAT_Livery_Silver", (0.75, 0.76, 0.78), 0.22, 0.9)
    base_mat("MAT_Carbon_F1", (0.03, 0.03, 0.035), 0.35)
    base_mat("MAT_Inlet_Black", (0.004, 0.004, 0.004), 0.9)
    base_mat("MAT_Tyre_Rubber", (0.03, 0.03, 0.03), 0.75)
    base_mat("MAT_Tyre_Soft_Red", (0.75, 0.03, 0.03), 0.6)
    base_mat("MAT_Rim_Magnesium", (0.12, 0.12, 0.13), 0.35, 1.0)
    base_mat("MAT_Nut_Anodized", (0.8, 0.1, 0.05), 0.25, 1.0)
    base_mat("MAT_Brake_Carbon", (0.06, 0.055, 0.05), 0.6)
    base_mat("MAT_Caliper", (0.75, 0.6, 0.1), 0.3, 0.8)
    base_mat("MAT_Exhaust_Titanium", (0.6, 0.55, 0.5), 0.3, 1.0)
    base_mat("MAT_Mirror_Glass", (0.9, 0.9, 0.9), 0.02, 1.0)
    base_mat("MAT_Helmet_Paint", (0.92, 0.92, 0.9), 0.2)
    base_mat("MAT_Visor_Iridium", (0.05, 0.05, 0.06), 0.05, 1.0)
    base_mat("MAT_Suit", (0.05, 0.1, 0.16), 0.8)
    base_mat("MAT_Belt", (0.6, 0.05, 0.05), 0.7)
    base_mat("MAT_Seat", (0.03, 0.03, 0.035), 0.5)
    m = base_mat("MAT_OLED", (0.02, 0.02, 0.02), 0.1)
    m.node_tree.nodes["Principled BSDF"].inputs["Emission Color"].default_value = (0.1, 0.6, 1.0, 1)
    m.node_tree.nodes["Principled BSDF"].inputs["Emission Strength"].default_value = 3.0
    m = base_mat("MAT_RainLight", (1, 0.05, 0.02), 0.4)
    m.node_tree.nodes["Principled BSDF"].inputs["Emission Color"].default_value = (1, 0.05, 0.02, 1)
    m.node_tree.nodes["Principled BSDF"].inputs["Emission Strength"].default_value = 8.0


def new_obj(name, bm, mats):
    me = bpy.data.meshes.new(name)
    bm.normal_update()
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new(name, me)
    COL["cur"].objects.link(o)
    for m in mats:
        me.materials.append(MATS[m])
    for p in me.polygons:
        p.use_smooth = True
    return o


def finish(o, mirror=True, bevel=0.003, solid=None, sub=True):
    """규칙 2·3: (두께) → Mirror(X, Bisect, Merge) → Bevel(3) → Subsurf(2/3)"""
    if solid:
        s = o.modifiers.new("Solidify", "SOLIDIFY")
        s.thickness = solid
        s.offset = 0.0
    if mirror:
        m = o.modifiers.new("Mirror", "MIRROR")
        m.use_axis = (True, False, False)
        m.use_bisect_axis = (True, False, False)
        m.use_mirror_merge = True
        m.use_clip = True
        m.merge_threshold = 0.001
    if bevel:
        b = o.modifiers.new("Bevel", "BEVEL")
        b.width = bevel
        b.segments = 3
        b.limit_method = "ANGLE"
        b.angle_limit = math.radians(35)
    if sub:
        s = o.modifiers.new("Subsurf", "SUBSURF")
        s.levels = 2
        s.render_levels = 3
    return o


def loft(name, loops, mats, closed=True, cap0=False, cap1=False, face_mat=None, **fin):
    """단면 루프들을 bmesh.ops.bridge_loops 로 차례로 이어 곡면을 만든다 (규칙 1)"""
    bm = bmesh.new()
    rings = [[bm.verts.new(p) for p in L] for L in loops]
    n = len(loops[0])
    edges = []
    for r in rings:
        es = [bm.edges.new((r[k], r[k + 1])) for k in range(n - 1)]
        if closed:
            es.append(bm.edges.new((r[-1], r[0])))
        edges.append(es)
    for i in range(len(rings) - 1):
        res = bmesh.ops.bridge_loops(bm, edges=edges[i] + edges[i + 1])
        if face_mat:
            for f in res["faces"]:
                f.material_index = face_mat(i)
    if cap0:
        bm.faces.new(rings[0])
    if cap1:
        bm.faces.new(list(reversed(rings[-1])))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return finish(new_obj(name, bm, mats), **fin)


def merge_lofts(name, groups, mats, **fin):
    """여러 개의 작은 로프트(같은 재질)를 한 오브젝트로 (루버, 타공 구멍, 스포크 등)"""
    bm = bmesh.new()
    for loops, closed, caps, mi in groups:
        rings = [[bm.verts.new(p) for p in L] for L in loops]
        n = len(loops[0])
        edges = []
        for r in rings:
            es = [bm.edges.new((r[k], r[k + 1])) for k in range(n - 1)]
            if closed:
                es.append(bm.edges.new((r[-1], r[0])))
            edges.append(es)
        for i in range(len(rings) - 1):
            res = bmesh.ops.bridge_loops(bm, edges=edges[i] + edges[i + 1])
            for f in res["faces"]:
                f.material_index = mi
        if caps:
            for f in (bm.faces.new(rings[0]), bm.faces.new(list(reversed(rings[-1])))):
                f.material_index = mi
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return finish(new_obj(name, bm, mats), **fin)


def superloop(cx, cz, w, ht, hb, y, nt=2.5, nb=2.5, n=20, uc=0.0, ob=0.0, half=False):
    """
    XZ 평면의 슈퍼타원 단면 (Y = y). nt/nb 가 클수록 각진 모양.
    uc = 언더컷 (아래 바깥쪽을 안쪽으로 당김), ob = 오버바이트 (위쪽 점을 앞(−Y)으로 내밈)
    half = True 이면 위 가운데(x=cx) → 바깥(+X) → 아래 가운데 로 이어지는 반쪽 (Mirror 용)
    """
    pts = []
    ts = [math.pi / 2 - math.pi * k / n for k in range(n + 1)] if half else [2 * math.pi * k / n for k in range(n)]
    for t in ts:
        c, s = math.cos(t), math.sin(t)
        e = nt if s >= 0 else nb
        x = cx + w * math.copysign(abs(c) ** (2 / e), c)
        z = cz + (ht if s >= 0 else hb) * math.copysign(abs(s) ** (2 / e), s)
        if s < 0 and uc:
            x = cx + (x - cx) * (1 - uc * abs(s) ** 0.8)
        yy = y - ob * (z - cz) / max(ht, 1e-6)
        pts.append((x, yy, z))
    return pts


def lens(chord, thick, n=10):
    """얇은 대칭 렌즈 단면 (u: 0~chord, v: ±thick/2) — 엔드플레이트·핀·파일론용"""
    up = [(chord * (1 - math.cos(math.pi * k / n)) / 2, 0.0) for k in range(n + 1)]
    out = []
    for u, _ in up:
        out.append((u, thick / 2 * math.sin(math.pi * u / chord) ** 0.6))
    low = [(u, -v) for u, v in reversed(out[1:-1])]
    return out + low


def airfoil_pts(le, chord, cd, td, code="6412", n=12):
    """NACA 단면 점들: 앞전 le, 시위 방향 cd, 두께 방향 td (Vector)"""
    return [tuple(le + chord * (px * cd + pz * td)) for px, pz in naca4(code, n=n, inverted=True)]


def wing_loft(name, stations, mats, code="6412", n=12, **fin):
    """
    윙: 스팬 방향(X) 스테이션마다 NACA 단면 루프 → 로프트.
    station = (x, y_le, z_le, chord, aoa_deg)  aoa + = 뒤끝이 올라감 (다운포스 방향 받음각)
    """
    loops = []
    for x, y, z, c, a in stations:
        a = math.radians(a)
        cd = Vector((0, math.cos(a), math.sin(a)))
        td = Vector((0, -math.sin(a), math.cos(a)))
        loops.append(airfoil_pts(Vector((x, y, z)), c, cd, td, code, n))
    return loft(name, loops, mats, cap0=True, cap1=True, **fin)


def sweep_loops(path, section, up=(0, 0, 1)):
    """경로 점마다 단면 (u, v) 를 놓은 루프들 (스윕). u 는 옆(side), v 는 법선 방향"""
    loops = []
    P = [Vector(p) for p in path]
    for i, p in enumerate(P):
        t = (P[min(i + 1, len(P) - 1)] - P[max(i - 1, 0)]).normalized()
        upv = Vector(up)
        if abs(t.dot(upv)) > 0.95:
            upv = Vector((1, 0, 0))
        side = upv.cross(t).normalized()
        nrm = t.cross(side).normalized()
        sec = section(i / max(len(P) - 1, 1)) if callable(section) else section
        loops.append([tuple(p + u * side + v * nrm) for u, v in sec])
    return loops


def ellipse2d(a, b, n=10):
    return [(a * math.cos(2 * math.pi * k / n), b * math.sin(2 * math.pi * k / n)) for k in range(n)]


def lathe_loops(prof, center, segs=48, axis_sign=1):
    """회전체: (반지름 r, 축 방향 a) 단면을 X 축 둘레로 돌림. 반환: 각도별 루프 → 열린 단면 로프트"""
    cx, cy, cz = center
    loops = []
    for k in range(segs):
        t = 2 * math.pi * k / segs
        loops.append([(cx + axis_sign * a, cy + r * math.cos(t), cz + r * math.sin(t)) for r, a in prof])
    loops.append(loops[0])
    return loops


def lathe(name, prof, center, mats, segs=48, axis_sign=1, **fin):
    """단면 루프를 각도 방향으로 브리지 (마지막 = 처음 루프 위치에 다시 만든 뒤 병합)"""
    o = loft(name, lathe_loops(prof, center, segs, axis_sign), mats, closed=False, sub=False, bevel=0, mirror=False)
    bm = bmesh.new()
    bm.from_mesh(o.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(o.data)
    bm.free()
    for p in o.data.polygons:
        p.use_smooth = True
    o.modifiers.clear()
    return finish(o, **fin)


def remap_2026():
    """2022~2025 비율로 만든 차체를 2026 치수로 줄인다 (바퀴·브레이크·서스펜션은 이미 2026 위치로 만듦)"""
    keep = ("Tyre_", "Rim_", "Wheel_", "CenterLock", "Brake_", "Suspension_Links", "Uprights")
    driver = ("Helmet", "Visor", "HANS", "Safety", "Driver", "Bucket", "Steering")

    def g(y):
        return y - 0.1 if y >= 1.0 else (y + 0.1 if y <= -1.0 else 0.9 * y)

    for c in bpy.data.collections:
        if c.name[0] not in "123":
            continue
        for o in c.objects:
            if o.type != "MESH" or o.name.startswith(keep):
                continue
            vs = o.data.vertices
            if o.name.startswith(driver):  # 크기는 그대로, 위치만 옮김
                dy = g(-0.35) - (-0.35)  # 콕핏 가운데 기준 한 값 → 헬멧·몸·팔·스티어링이 함께 움직임
                for v in vs:
                    v.co.y += dy
                continue
            for v in vs:
                v.co.x *= 0.95
                v.co.y = g(v.co.y)
            o.data.update()


def report(stage):
    objs = [o for c in bpy.data.collections for o in c.objects]
    bad = [o.name for o in objs if o.type == "MESH" and len(o.data.polygons) == 0]
    print(f"[{stage}단계] 오브젝트 {len(objs)}개, 빈 메시 {len(bad)}개 {bad[:5]}")
    assert not bad, "빈 메시가 있음"


# ═════════════════════ 1단계: 섀시·사이드포드·플로어 ═════════════════════
# (y, 반폭 w, 위 zt, 아래 zb, 콕핏 열림 o, 콕핏 안쪽 반폭 rin)
MONO = [
    (-2.75, 0.050, 0.170, 0.100, 0, 0.02),
    (-2.55, 0.085, 0.225, 0.100, 0, 0.04),
    (-2.25, 0.125, 0.300, 0.105, 0, 0.06),
    (-1.95, 0.155, 0.360, 0.110, 0, 0.08),
    (-1.70, 0.180, 0.395, 0.115, 0, 0.10),  # S-덕트 출구: 윗면 기울기가 잠깐 완만해짐
    (-1.45, 0.205, 0.450, 0.115, 0, 0.12),
    (-1.15, 0.240, 0.540, 0.105, 0, 0.14),
    (-0.95, 0.262, 0.600, 0.100, 0, 0.16),
    (-0.85, 0.272, 0.618, 0.100, 0.55, 0.18),
    (-0.72, 0.282, 0.630, 0.100, 1, 0.215),
    (-0.35, 0.290, 0.632, 0.100, 1, 0.225),
    (-0.08, 0.292, 0.640, 0.100, 1, 0.20),
    (0.04, 0.292, 0.700, 0.100, 0.35, 0.14),
    (0.25, 0.275, 0.790, 0.100, 0, 0.12),
    (0.60, 0.235, 0.760, 0.110, 0, 0.10),
    (1.00, 0.185, 0.640, 0.125, 0, 0.08),
    (1.40, 0.135, 0.520, 0.155, 0, 0.06),
    (1.80, 0.095, 0.430, 0.185, 0, 0.05),
    (2.05, 0.070, 0.385, 0.205, 0, 0.04),
]


def mono_section(y, w, zt, zb, o, rin, nt=2.6, nb=5.0, m=12):
    """모노코크 반쪽 단면. o=1 이면 위쪽이 콕핏으로 깊게 파인 U 단면 (쉘), o=0 이면 닫힌 윗면"""
    hz = (zt - zb) / 2
    zc = zb + hz

    def ztop(x):
        return zc + hz * max(0.0, 1 - (x / w) ** nt) ** (1 / nt)

    zf = zb + 0.06  # 콕핏 바닥
    closed = [(rin * k / 3, ztop(rin * k / 3)) for k in range(4)]
    opened = [(0.0, zf), (rin * 0.8, zf), (rin * 0.97, zf + 0.12), (rin, ztop(rin) - 0.035)]
    inner = [((1 - o) * a[0] + o * b[0], (1 - o) * a[1] + o * b[1]) for a, b in zip(closed, opened)]
    th0 = math.acos(min(1.0, (rin / w) ** (nt / 2)))
    outer = []
    for k in range(1, m + 1):
        t = th0 - (th0 + math.pi / 2) * k / m
        c, s = math.cos(t), math.sin(t)
        e = nt if s >= 0 else nb
        x = w * abs(c) ** (2 / e)
        z = zc + hz * math.copysign(abs(s) ** (2 / e), s)
        outer.append((x, z))
    outer[-1] = (0.0, zb)
    return [(x, y, z) for x, z in inner + outer]


def mono_at(y):
    """y 위치의 모노코크 (w, zt) 보간 — 다른 부품을 표면에 붙일 때 사용"""
    for a, b in zip(MONO, MONO[1:]):
        if a[0] <= y <= b[0]:
            f = (y - a[0]) / (b[0] - a[0])
            return a[1] + f * (b[1] - a[1]), a[2] + f * (b[2] - a[2])
    return MONO[-1][1], MONO[-1][2]


def mono_params(y):
    for a, b in zip(MONO, MONO[1:]):
        if a[0] <= y <= b[0]:
            f = (y - a[0]) / (b[0] - a[0])
            return [a[j] + f * (b[j] - a[j]) for j in (1, 2, 3)]
    return list(MONO[-1][1:4])


def mono_zt(y):
    return mono_params(y)[1]


def mono_side(y, z):
    """y, 높이 z 에서 모노코크 바깥면의 반폭 (mono_section 의 초타원: 위 지수 2.6, 아래 5.0)"""
    w, zt, zb = mono_params(y)
    hz, zc = (zt - zb) / 2, (zt + zb) / 2
    t = min(1.0, abs(z - zc) / hz)
    e = 2.6 if z >= zc else 5.0
    return w * max(0.0, 1 - t ** e) ** (1 / e)


def stage1():
    collection("1_Chassis_Sidepods_Floor")
    # 1-1 노즈콘 + 모노코크 + 엔진 커버 (반쪽 → Mirror)
    loops = [mono_section(*s) for s in MONO]
    loft("Monocoque", loops, ["MAT_Body_Paint"], closed=False, cap0=True, cap1=True, bevel=0.004)
    # S-덕트 출구: 노즈 윗면의 오목한 덕트 (안쪽 검정)
    sd = []
    for y in (-1.98, -1.86, -1.74, -1.64):
        # 노즈 윗면 곡면(mono_section 의 ztop)을 그대로 따라 붙인다 (판 가운데가 표면 1.5 mm 위, 두께 1 mm 라 아랫면이 약 1 mm 위: 깜빡임 방지).
        # 예전에는 중앙 높이로 평평하게 만들어 가장자리가 최대 약 1 cm 떠 있었다. 노즈를 실제로
        # 파내지 않으므로 오목한 dip 도 몸체 안에 묻혀 안 보여서 뺐다 (평평한 검정 출구판으로 표현)
        k = next(i for i in range(len(MONO) - 1) if MONO[i][0] <= y <= MONO[i + 1][0])
        a, b = MONO[k], MONO[k + 1]
        f = (y - a[0]) / (b[0] - a[0])
        w, zt, zb = (a[j] + f * (b[j] - a[j]) for j in (1, 2, 3))
        hz = (zt - zb) / 2
        sd.append([(x, y, zb + hz + hz * max(0.0, 1 - (x / w) ** 2.6) ** (1 / 2.6) + 0.0015)
                   for x in (0.0, 0.025, 0.05, 0.075, 0.09)])
    loft("Nose_SDuct", sd, ["MAT_Inlet_Black"], closed=False, solid=0.001, bevel=0.0)  # 두께 1 mm: 옆에서 봐도 턱이 안 보이게
    # 콕핏 테두리 (립) — 열린 부분 둘레를 따라가는 스윕
    rim = []
    for k in range(13):
        t = k / 12
        y = -0.86 + 0.92 * t
        # 콕핏 구멍 가장자리(mono_section 의 열린 단면 끝점: x = rin, z = ztop(rin) - 0.035)를 따라간다.
        # 예전에는 고정 폭 0.20~0.225 와 차체 중앙 윗면 높이를 써서 가장자리 위로 떠 있었다
        a, b = next((a, b) for a, b in zip(MONO, MONO[1:]) if a[0] <= y <= b[0])
        f = (y - a[0]) / (b[0] - a[0])
        w, zt, zb, o, rin = (a[j] + f * (b[j] - a[j]) for j in (1, 2, 3, 4, 5))
        hz = (zt - zb) / 2
        ztop = zb + hz + hz * max(0.0, 1 - (rin / w) ** 2.6) ** (1 / 2.6)
        rim.append((rin, y, ztop - 0.035 * o + 0.006))
    # 앞 끝: 구멍이 시작되는 곳(단면 -0.95 에서 열림 0 → -0.85 에서 0.55) 사이 닫힌 윗면 위. 예전 (0, -0.83, 0.62) 는 구멍 위 허공이었다
    zf = mono_params(-0.95)[1]  # 열림 0 인 단면 (사이 단면은 선형 보간이라 열림이 조금만 있어도 가운데가 내려간다)
    zr = mono_params(0.25)[1]  # 뒤 끝도 같은 이유로 열림이 0 인 0.25 위치 윗면 (예전 (0, 0.10, 0.71) 은 8 cm 떠 있었다)
    rim = [(0.0, -0.95, zf + 0.006)] + rim + [(0.0, 0.25, zr + 0.006)]
    loft("Cockpit_Rim", sweep_loops(rim, ellipse2d(0.016, 0.01, 8)), ["MAT_Carbon_F1"], cap0=True, cap1=True, bevel=0.0)

    # 1-2 사이드포드 (왼쪽 +X 를 만들고 Mirror): 깊은 덕트 → 오버바이트 립 → 언더컷 → 코크 보틀
    # (y, cx, cz, w, ht, hb, uc, ob)
    duct = [
        (-0.12, 0.47, 0.44, 0.05, 0.03, 0.03, 0.0, 0.0),
        (-0.30, 0.48, 0.445, 0.10, 0.07, 0.07, 0.0, 0.02),
        (-0.50, 0.49, 0.45, 0.13, 0.095, 0.09, 0.0, 0.06),
    ]
    lip = [(-0.585, 0.49, 0.45, 0.155, 0.12, 0.105, 0.05, 0.09)]
    body = [
        (-0.52, 0.49, 0.45, 0.185, 0.15, 0.13, 0.15, 0.06),
        (-0.30, 0.50, 0.44, 0.205, 0.165, 0.15, 0.40, 0.0),
        (0.10, 0.50, 0.42, 0.20, 0.16, 0.17, 0.55, 0.0),
        (0.50, 0.46, 0.39, 0.17, 0.14, 0.17, 0.62, 0.0),
        (0.90, 0.39, 0.35, 0.13, 0.11, 0.15, 0.60, 0.0),
        (1.25, 0.30, 0.31, 0.08, 0.08, 0.12, 0.45, 0.0),
        (1.55, 0.22, 0.28, 0.035, 0.05, 0.09, 0.3, 0.0),
    ]
    secs = duct + lip + body
    loops = [superloop(cx, cz, w, ht, hb, y, 2.8, 2.4, 24, uc, ob) for y, cx, cz, w, ht, hb, uc, ob in secs]
    loft("Sidepod", loops, ["MAT_Body_Paint", "MAT_Inlet_Black"], cap0=True, cap1=True, face_mat=lambda i: 1 if i < 3 else 0, bevel=0.003)
    # 상단 쿨링 루버 (6개 슬롯: 솟은 립 + 검은 틈)
    groups = []
    for k in range(6):
        y = 0.42 + 0.075 * k
        f = (y - 0.10) / 0.40
        cx = 0.50 - 0.04 * f
        top = 0.42 - 0.03 * f + 0.16 - 0.02 * f
        sec = []
        for x in (cx - 0.09, cx - 0.03, cx + 0.03, cx + 0.09):
            sec.append(x)
        lp = []
        for dy, dz in ((0.0, 0.0), (0.012, 0.012), (0.03, 0.014), (0.045, 0.0)):
            lp.append([(x, y + dy, top + dz - 0.4 * (x - cx) ** 2) for x in sec])
        groups.append((lp, False, False, 0))
    merge_lofts("Sidepod_Louvres", groups, ["MAT_Inlet_Black"], solid=0.003, bevel=0.001)
    # 미러 (스토크 + 하우징 + 거울면, 거울은 뒤(+Y)를 봄)
    loft("Mirror_Stalk", sweep_loops([(0.33, -0.45, 0.60), (0.42, -0.50, 0.66), (0.50, -0.52, 0.70)], ellipse2d(0.012, 0.006, 8)), ["MAT_Body_Paint"], cap0=True, cap1=True, bevel=0.0)
    hs = [superloop(0.53, 0.72, w, h, h, y, 3, 3, 16) for y, w, h in ((-0.60, 0.01, 0.006), (-0.57, 0.075, 0.03), (-0.50, 0.08, 0.033), (-0.48, 0.07, 0.028))]
    loft("Mirror_Housing", hs, ["MAT_Body_Paint"], cap0=True, cap1=False, bevel=0.002)
    # 거울면 크기 = 그 위치 하우징 단면(-0.50 → -0.48 사이 보간) - 0.5 mm. 예전 고정 크기(0.066×0.025)는 하우징 벽에서 3~5 mm 떠 있었다
    gl = []
    for y in (-0.484, -0.482):
        f = (y + 0.50) / 0.02
        w, h = 0.08 - 0.01 * f - 0.0005, 0.033 - 0.005 * f - 0.0005
        gl.append(superloop(0.53, 0.72, w, h, h, y, 3, 3, 16))
    loft("Mirror_Glass", gl, ["MAT_Mirror_Glass"], cap0=True, cap1=True, bevel=0.0, sub=False)

    # 1-3 에어박스 (롤후프 흡입구) + 샤크핀 + T-캠
    ab = [
        (0.20, 0.0, 0.85, 0.035, 0.02, 0.02),
        (0.12, 0.0, 0.86, 0.065, 0.045, 0.045),
        (0.06, 0.0, 0.865, 0.085, 0.065, 0.06),
        (0.03, 0.0, 0.87, 0.11, 0.09, 0.08),
        (0.10, 0.0, 0.87, 0.115, 0.095, 0.11),
        (0.35, 0.0, 0.84, 0.10, 0.07, 0.12),
        (0.65, 0.0, 0.79, 0.06, 0.035, 0.08),
        (0.90, 0.0, 0.73, 0.025, 0.015, 0.04),
    ]
    loops = [superloop(cx, cz, w, ht, hb, y, 2.6, 2.6, 20, half=True) for y, cx, cz, w, ht, hb in ab]
    loft("Airbox", loops, ["MAT_Body_Paint", "MAT_Inlet_Black"], closed=False, cap0=True, cap1=True, face_mat=lambda i: 1 if i < 3 else 0, bevel=0.002)
    fin = []
    for y in (0.55, 0.8, 1.1, 1.4, 1.65):
        w, zt = mono_at(y)
        top = 0.86 - 0.2 * (y - 0.55) - (0.25 * (y - 1.4) if y > 1.4 else 0)
        fin.append([(0.0, y, zt - 0.02), (0.004, y, zt - 0.02), (0.004, y, top), (0.0, y, top + 0.004)])
    loft("Shark_Fin", fin, ["MAT_Body_Paint"], closed=False, cap0=True, cap1=True, bevel=0.0015)
    tc = [superloop(0.0, 0.985, w, h, h, y, 2.5, 2.5, 12, half=True) for y, w, h in ((0.0, 0.004, 0.004), (0.03, 0.03, 0.02), (0.09, 0.028, 0.018), (0.14, 0.004, 0.004))]
    loft("T_Camera", tc, ["MAT_Inlet_Black"], closed=False, cap0=True, cap1=True, bevel=0.0)

    # 1-4 벤추리 플로어: 단면(가로) 루프를 앞→뒤로 로프트한 3D 터널 곡면 + 두께
    def half_width(y):
        tab = [(-1.15, 0.40), (-0.9, 0.66), (-0.5, 0.86), (0.0, 0.95), (0.9, 0.95), (1.22, 0.80), (1.40, 0.56), (1.95, 0.52)]
        for a, b in zip(tab, tab[1:]):
            if a[0] <= y <= b[0]:
                return a[1] + (y - a[0]) / (b[0] - a[0]) * (b[1] - a[1])
        return tab[-1][1]

    def roof(y):  # 터널 천장 높이: 입구 높음 → 목(throat) 낮음 → 디퓨저로 크게 솟음 (근사)
        tab = [(-1.15, 0.19), (-0.8, 0.12), (-0.3, 0.08), (0.4, 0.068), (1.0, 0.09), (1.4, 0.16), (1.95, 0.34)]
        for a, b in zip(tab, tab[1:]):
            if a[0] <= y <= b[0]:
                f = (y - a[0]) / (b[0] - a[0])
                f = f * f * (3 - 2 * f)
                return a[1] + f * (b[1] - a[1])
        return tab[-1][1]

    U = [0.0, 0.09, 0.14, 0.22, 0.38, 0.54, 0.62, 0.70, 0.86, 1.0]
    loops = []
    for k in range(25):
        y = -1.15 + 3.10 * k / 24
        hw, R = half_width(y), roof(y)
        edge = min(1.0, max(0.0, (y - 1.2) / 0.5))
        zs = [RIDE, RIDE, (RIDE + R) / 2, R, R, R, (RIDE + R) / 2 + 0.5 * edge * (R - RIDE), RIDE + 0.01 + edge * (R - RIDE), RIDE + 0.012 + edge * (R - RIDE), RIDE + 0.03 + edge * (R - RIDE)]
        loops.append([(u * hw, y, z) for u, z in zip(U, zs)])
    loft("Venturi_Floor", loops, ["MAT_Carbon_F1"], closed=False, solid=0.016, bevel=0.002)
    # 플로어 엣지 윙 (가장자리 위에 말린 작은 날개, 스팬 = Y 방향)
    ew = []
    for y in (-0.55, -0.25, 0.1, 0.45, 0.8):
        hw = half_width(y)
        le = Vector((hw - 0.005, y, RIDE + 0.075))
        cd = Vector((-math.cos(0.35), 0, -math.sin(0.35)))
        td = Vector((math.sin(0.35), 0, -math.cos(0.35)))
        ew.append(airfoil_pts(le, 0.09, cd, td, "4410", 10))
    loft("Floor_Edge_Wing", ew, ["MAT_Carbon_F1"], cap0=True, cap1=True, bevel=0.001)
    # 볼텍스 제너레이터 핀 4개 (터널 입구, 한쪽 4개 + Mirror): 세로로 쌓은 휜 에어포일 단면
    groups = []
    for j, u in enumerate((0.22, 0.34, 0.46, 0.58)):
        y0 = -1.08 + 0.02 * j
        x0 = u * half_width(y0)
        yaw = math.radians(4 + 4 * j)
        lp = []
        for z in (RIDE, (RIDE + roof(y0)) / 2, roof(y0) + 0.01):
            cd = Vector((math.sin(yaw), math.cos(yaw), 0))
            td = Vector((math.cos(yaw), -math.sin(yaw), 0))
            lp.append(airfoil_pts(Vector((x0, y0, z)), 0.30, cd, td, "2408", 8))
        groups.append((lp, True, True, 0))
    merge_lofts("Floor_VG_Fins", groups, ["MAT_Carbon_F1"], bevel=0.001)
    # 레이싱 스트라이프: 노즈·엔진 커버 가운데를 따라가는 실버 띠 + 레드 핀스트라이프 (반쪽 → Mirror)
    for nm, ys, xw, lift, mat in (
        ("Nose_Silver", (-2.62, -2.3, -1.98, -1.62, -1.25, -0.97), 0.045, 0.0025, "MAT_Livery_Silver"),
        ("Nose_Red", (-2.6, -2.3, -1.98, -1.62, -1.25, -0.97), 0.018, 0.0035, "MAT_Livery_Red"),
        ("Engine_Silver", (0.95, 1.2, 1.5, 1.8, 2.0), 0.04, 0.0025, "MAT_Livery_Silver"),
    ):
        st = []
        for y in ys:
            w, zt = mono_at(y)
            st.append([(xw * t, y, zt + lift - 0.25 * (xw * t / w) ** 2 * (zt * 0.25)) for t in (0.0, 0.5, 1.0)])
        loft(f"Livery_Stripe_{nm}", st, [mat], closed=False, solid=0.0015, bevel=0.0)
    report(1)


# ═════════════════════ 2단계: 윙·헤일로·서스펜션 ═════════════════════
def stage2():
    collection("2_Aero_Halo_Suspension")
    # 2-1 프론트 윙: 메인 플레인 + 플랩 3장. 바깥쪽으로 갈수록 뒤로 휘는 스윕 + 위로 말리는 아웃워시
    xs = [0.0, 0.13, 0.30, 0.50, 0.68, 0.82, 0.92, 0.965]
    els = [  # (시위 안쪽, 시위 바깥, 받음각 안쪽, 받음각 바깥)
        (0.30, 0.22, 2, 6),
        (0.15, 0.12, 13, 18),
        (0.13, 0.10, 25, 30),
        (0.11, 0.085, 38, 40),
    ]
    prev = None
    for i, (c0, c1, a0, a1) in enumerate(els):
        st = []
        for j, x in enumerate(xs):
            if i > 0 and x < 0.13:
                continue
            f = x / 0.965
            sweep = 0.10 * f**2
            outwash = 0.05 * max(0.0, (f - 0.55) / 0.45) ** 2 * (1 + 0.15 * i)
            c = c0 + (c1 - c0) * f
            a = a0 + (a1 - a0) * f
            if i == 0:
                y, z = -2.92 + sweep, 0.075 + outwash
            else:
                py, pz, pc, pa = prev[x]
                y = py + pc * math.cos(math.radians(pa)) - 0.025
                z = pz + pc * math.sin(math.radians(pa)) + 0.012 + outwash * 0.1
            st.append((x, y, z, c, a))
        prev = {s[0]: (s[1], s[2], s[3], s[4]) for s in st}
        wing_loft(f"FW_Element_{i}" if i else "FW_Mainplane", st, ["MAT_Carbon_F1" if i < 2 else "MAT_Flap"], bevel=0.0015)
    # 엔드플레이트 (두께 4 mm): 높이별 얇은 렌즈 단면을 쌓아 위쪽이 안으로 휘게
    ep = []
    for z in (0.03, 0.10, 0.18, 0.26, 0.32):
        f = (z - 0.03) / 0.29
        x = 0.972 - 0.03 * f**2
        L = 0.62 - 0.32 * f
        y0 = -2.94 + 0.10 + 0.20 * f
        ep.append([(x + v, y0 + u, z) for u, v in lens(L, 0.004, 10)])
    loft("FW_Endplate", ep, ["MAT_Carbon_F1"], cap0=True, cap1=True, bevel=0.0008)

    def fw_ep(z):  # 높이 z 에서 엔드플레이트 바깥면 x, 앞 y, 길이
        f = (z - 0.03) / 0.29
        return 0.972 - 0.03 * f**2 + 0.0025, -2.84 + 0.20 * f, 0.62 - 0.32 * f

    # 리버리 띠: 바깥면 위쪽 레드 + 실버 (엔드플레이트 위에 1.5 mm 덧댄 얇은 패널)
    for nm, (za, zb), mat in (("Red", (0.22, 0.30), "MAT_Livery_Red"), ("Silver", (0.185, 0.215), "MAT_Livery_Silver")):
        band = []
        for z in (za, (za + zb) / 2, zb):
            x, y, L = fw_ep(z)
            band.append([(x + 0.0015 * t, y + 0.05 + (L - 0.10) * u, z) for t, u in ((0, 0), (0, 0.5), (0, 1), (1, 1), (1, 0.5), (1, 0))])
        loft(f"FW_Endplate_Livery_{nm}", band, [mat], cap0=True, cap1=True, bevel=0.0, sub=False)
    # 공기 유도 슬롯 3개 (바깥면의 검은 세로 틈 + 솟은 테두리)
    slots = []
    for k in range(3):
        lp = []
        for z in (0.05, 0.10, 0.15):
            x, y, L = fw_ep(z)
            ys = y + 0.16 + 0.11 * k + 0.25 * (z - 0.05)
            lp.append([(x, ys, z), (x + 0.003, ys + 0.004, z), (x + 0.003, ys + 0.022, z), (x, ys + 0.026, z)])
        slots.append((lp, True, True, 0))
    merge_lofts("FW_Endplate_Slots", slots, ["MAT_Inlet_Black"], bevel=0.0)
    # 엔드플레이트 바깥 다이브 플레인 2장 + 안쪽 아래 카나드
    wing_loft("FW_DivePlane_Outer", [(0.975, -2.50, 0.13, 0.13, -14), (0.995, -2.50, 0.128, 0.11, -14)], ["MAT_Carbon_F1"], code="2410", bevel=0.001)
    wing_loft("FW_DivePlane_Outer2", [(0.972, -2.42, 0.21, 0.10, -18), (0.99, -2.42, 0.208, 0.085, -18)], ["MAT_Livery_Red"], code="2410", bevel=0.001)
    wing_loft("FW_DivePlane", [(0.92, -2.66, 0.07, 0.10, -10), (0.965, -2.66, 0.075, 0.09, -10)], ["MAT_Carbon_F1"], code="2410", bevel=0.001)

    # 2-2 리어 윙: 메인 플레인 + 분리된 DRS 플랩 + 엔드플레이트 + 스완넥 파일론 2개 + DRS 액추에이터 + 빔 윙 2단
    rx = [0.0, 0.2, 0.38, 0.5]
    wing_loft("RW_Mainplane", [(x, 2.08 + 0.01 * (x / 0.5) ** 2, 0.80 - 0.01 * (x / 0.5), 0.33, 8) for x in rx], ["MAT_Carbon_F1"], bevel=0.0015)
    wing_loft("RW_DRS_Flap", [(x, 2.36, 0.86 - 0.01 * (x / 0.5), 0.22, 30) for x in rx], ["MAT_Flap"], bevel=0.0015)
    ep = []
    for z in (0.36, 0.55, 0.75, 0.92, 1.0):
        f = (z - 0.36) / 0.64
        x = 0.505 - 0.025 * max(0.0, (f - 0.6) / 0.4) ** 2
        L = 0.42 + 0.22 * math.sin(math.pi * min(1, f * 1.2))
        ep.append([(x + v, 1.98 + 0.06 * (1 - f) + u, z) for u, v in lens(L, 0.005, 10)])
    loft("RW_Endplate", ep, ["MAT_Carbon_F1"], cap0=True, cap1=True, bevel=0.001)

    def rw_ep(z):
        f = (z - 0.36) / 0.64
        return 0.505 - 0.025 * max(0.0, (f - 0.6) / 0.4) ** 2 + 0.003, 1.98 + 0.06 * (1 - f), 0.42 + 0.22 * math.sin(math.pi * min(1, f * 1.2))

    for nm, (za, zb), mat in (("Silver", (0.80, 0.90), "MAT_Livery_Silver"), ("Red", (0.62, 0.79), "MAT_Livery_Red")):
        band = []
        for z in (za, (za + zb) / 2, zb):
            x, y, L = rw_ep(z)
            band.append([(x + 0.0015 * t, y + 0.05 + (L - 0.12) * u, z) for t, u in ((0, 0), (0, 0.5), (0, 1), (1, 1), (1, 0.5), (1, 0))])
        loft(f"RW_Endplate_Livery_{nm}", band, [mat], cap0=True, cap1=True, bevel=0.0, sub=False)
    # 윗부분 가로 루버 슬롯 4개 (와류 줄이는 틈) + 아래 바깥 다이브 플레인
    slots = []
    for k in range(4):
        z = 0.925 + 0.014 * k
        x, y, L = rw_ep(min(z, 0.99))
        lp = [[(x, y + 0.04 + dy, z), (x + 0.003, y + 0.04 + dy, z + 0.002), (x + 0.003, y + 0.04 + dy, z + 0.007), (x, y + 0.04 + dy, z + 0.009)] for dy in (0.0, 0.12, 0.25)]
        slots.append((lp, True, True, 0))
    merge_lofts("RW_Endplate_Slots", slots, ["MAT_Inlet_Black"], bevel=0.0)
    wing_loft("RW_Endplate_DivePlane", [(0.508, 2.02, 0.44, 0.16, -8), (0.53, 2.03, 0.445, 0.13, -8)], ["MAT_Carbon_F1"], code="2410", bevel=0.001)
    path = [(0.07, 2.12, 0.42), (0.07, 2.06, 0.60), (0.07, 2.02, 0.80), (0.07, 2.06, 0.915), (0.07, 2.16, 0.925), (0.07, 2.24, 0.90)]
    loft("RW_SwanNeck_Pylon", sweep_loops(path, lambda t: [(v, u - 0.04) for u, v in lens(0.08 - 0.03 * t, 0.012, 8)], up=(1, 0, 0)), ["MAT_Carbon_F1"], cap0=True, cap1=True, bevel=0.0015)
    pod = [superloop(0.0, 0.905, w, h, h, y, 2.2, 2.2, 14, half=True) for y, w, h in ((2.17, 0.004, 0.004), (2.21, 0.018, 0.02), (2.30, 0.02, 0.022), (2.40, 0.012, 0.014), (2.46, 0.003, 0.003))]
    loft("RW_DRS_Actuator_Pod", pod, ["MAT_Carbon_F1"], closed=False, cap0=True, cap1=True, bevel=0.0)
    wing_loft("Beam_Wing_Lower", [(x, 2.12, 0.30, 0.14, 8) for x in (0.0, 0.2, 0.42)], ["MAT_Carbon_F1"], code="4412", bevel=0.0015)
    wing_loft("Beam_Wing_Upper", [(x, 2.24, 0.385, 0.11, 22) for x in (0.0, 0.2, 0.42)], ["MAT_Carbon_F1"], code="4412", bevel=0.0015)
    cs = [superloop(0.0, 0.30, w, h, h, y, 3, 3, 14, half=True) for y, w, h in ((2.03, 0.075, 0.09), (2.25, 0.06, 0.07), (2.42, 0.045, 0.055), (2.45, 0.04, 0.05))]
    loft("Crash_Structure", cs, ["MAT_Carbon_F1"], closed=False, cap0=False, cap1=True, bevel=0.002)
    loft("Rain_Light", [superloop(0.0, 0.30, 0.035, 0.03, 0.03, y, 4, 4, 14, half=True) for y in (2.449, 2.458)], ["MAT_RainLight"], closed=False, cap0=True, cap1=True, bevel=0.0, sub=False)
    # 배기관: 바깥·안쪽 벽이 있는 관 (회전체), 끝단 열변색은 4단계 재질에서
    ex = [(0.050, 0.0), (0.050, 0.18), (0.052, 0.26), (0.048, 0.268), (0.043, 0.26), (0.043, 0.10)]
    o = lathe("Exhaust_Pipe", ex, (0.0, 2.02, 0.445), ["MAT_Exhaust_Titanium"], segs=24, mirror=False, bevel=0.0)
    o.rotation_euler = (0, 0, math.pi / 2)  # 회전축 X → Y (뒤로 향함)
    o.location = (2.02 + 0.445 * 0, 0, 0)
    bm = bmesh.new()
    bm.from_mesh(o.data)
    for v in bm.verts:  # 메시 자체를 Y 축 방향으로 다시 놓음: (a, r cos, r sin) → (r cos, y0 + a, z0 + r sin)
        a = v.co.x
        v.co = Vector((v.co.y - 2.02, 2.02 + a, v.co.z))
    bm.to_mesh(o.data)
    bm.free()
    o.rotation_euler = (0, 0, 0)
    o.location = (0, 0, 0)

    # 2-3 헤일로: 물방울 단면을 베지어 커브로 압출 → 메시로 바꾸고 Mirror/Bevel/Subsurf
    prof_cu = bpy.data.curves.new("Halo_Teardrop", "CURVE")
    prof_cu.dimensions = "2D"
    sp = prof_cu.splines.new("POLY")
    td = [(0.023 * math.cos(t), 0.021 * math.sin(t) - (0.012 if math.sin(t) < 0 else 0) * abs(math.sin(t)) ** 2) for t in [2 * math.pi * k / 20 for k in range(20)]]
    sp.points.add(len(td) - 1)
    for p, (u, v) in zip(sp.points, td):
        p.co = (u, v, 0, 1)
    sp.use_cyclic_u = True
    prof = bpy.data.objects.new("Halo_Profile", prof_cu)
    COL["cur"].objects.link(prof)
    prof.hide_render = prof.hide_viewport = True
    cu = bpy.data.curves.new("Halo_Path", "CURVE")
    cu.dimensions = "3D"
    bz = cu.splines.new("BEZIER")
    # 하나의 곡선: 모노코크 위 가운데 기둥 → 위로 솟아 → 양옆·뒤로 퍼지는 고리 → 뒤 고정부 (반쪽, Mirror 로 완성)
    z0 = mono_at(-1.0)[1] - 0.02
    pts = [(0.0, -1.02, z0), (0.0, -0.95, 0.80), (0.03, -0.86, 0.895), (0.13, -0.78, 0.912), (0.235, -0.62, 0.91), (0.288, -0.40, 0.90), (0.298, -0.18, 0.875), (0.288, -0.02, 0.80), (0.275, 0.05, 0.70), (0.27, 0.08, 0.62)]
    rad = [1.9, 1.45, 1.1, 1.0, 1.0, 1.0, 1.0, 1.0, 1.1, 1.3]  # 기둥·고정부는 굵게
    bz.bezier_points.add(len(pts) - 1)
    for bp, p, r in zip(bz.bezier_points, pts, rad):
        bp.co = p
        bp.radius = r
        bp.handle_left_type = bp.handle_right_type = "AUTO"
    cu.resolution_u = 32
    cu.bevel_mode = "OBJECT"
    cu.bevel_object = prof
    cu.use_fill_caps = True
    tmp = bpy.data.objects.new("Halo_Curve", cu)
    COL["cur"].objects.link(tmp)
    dg = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(tmp.evaluated_get(dg))
    bpy.data.objects.remove(tmp)
    halo = bpy.data.objects.new("Halo", me)
    COL["cur"].objects.link(halo)
    me.materials.append(MATS["MAT_Carbon_F1"])
    for p in me.polygons:
        p.use_smooth = True
    bm = bmesh.new()
    bm.from_mesh(me)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    bm.to_mesh(me)
    bm.free()
    finish(halo, bevel=0.0015)

    # 2-4 더블 위시본 서스펜션: 납작한 에어포일 단면 링크 + 업라이트 (왼쪽만 → Mirror)
    foil = [(u - 0.03, v) for u, v in lens(0.06, 0.014, 6)]
    groups = []
    for yc, ht, tw, front in ((YF, HT_F, TW_F, True), (YR, HT_R, TW_R, False)):
        xo = ht - tw / 2 - 0.07
        ux = [(xo, yc, 0.20), (xo, yc, 0.49 if front else 0.46)]
        w_in, _ = mono_at(yc) if front else (0.12, 0)
        xi = w_in + 0.01 if front else 0.18

        def pick(y, z):
            # 안쪽 부착점은 차체(모노코크·뒤쪽 꼬리) 옆면 위에 둔다. 예전에는 고정 폭·고정 높이를 써서
            # 앞 위 위시본(0.48 m)·푸시로드(0.58 m)가 노즈 윗면보다 높고, 뒤 링크는 차체에서 8~15 cm 떠 있었다
            # 차체는 remap_2026 에서 x 0.95배, y 는 g() 로 옮겨지므로 그 역변환 위치의 단면을 쓴다
            yo = y - 0.1 if y <= -0.9 else (y + 0.1 if y >= 0.9 else y / 0.9)
            _, zt, zb = mono_params(yo)
            z = min(max(z, zb + 0.03), zt - 0.02)
            return (0.95 * mono_side(yo, z) - 0.02, y, z)  # 링크 끝 단면 폭(6 cm)이 곡면에 다 묻히게 2 cm 안으로

        for (ox, oy, oz), zi in zip(ux, ((0.24, 0.48) if front else (0.20, 0.44))):
            for dy in (-0.22, 0.26):
                groups.append(sweep_loops([pick(yc + dy, zi), (ox, oy, oz)], foil, up=(0, 0, 1)))
        pr = pick(yc + 0.08, 0.58 if front else 0.40)
        groups.append(sweep_loops([(xo - 0.01, yc + 0.02, 0.22), (pr[0] + (0 if front else 0.02), pr[1], pr[2])], foil))  # 푸시로드
        groups.append(sweep_loops([pick(yc + (0.12 if front else -0.14), 0.33), (xo, yc + (0.12 if front else -0.14), 0.32)], foil))  # 토/스티어링 링크
    merge_lofts("Suspension_Links", [(g, True, True, 0) for g in groups], ["MAT_Carbon_F1"], bevel=0.0)
    ups = []
    for yc, ht, tw in ((YF, HT_F, TW_F), (YR, HT_R, TW_R)):
        xo = ht - tw / 2 - 0.06
        ups.append(([superloop(xo, 0.0, 0.025, 0.06, 0.06, 0.0, 2.6, 2.6, 12) for _ in range(1)], 0))
        lp = []
        for z, w in ((0.18, 0.03), (0.36, 0.05), (0.52, 0.03)):
            lp.append([(x, yc + zz, z) for x, _, zz in superloop(xo, 0.0, 0.025, w, w, 0.0, 2.6, 2.6, 12)])
        ups[-1] = (lp, True, True, 0)
    merge_lofts("Uprights", ups, ["MAT_Carbon_F1"], bevel=0.0)
    report(2)


# ═════════════════════ 3단계: 타이어·휠·브레이크·헬멧 ═════════════════════
def tyre_profile(hw):
    """타이어 단면 (r, a): 안쪽 비드 → 볼록한 옆면 → 둥근 숄더 → 트레드 → 바깥쪽"""
    sw = TYRE_R - RIM_R
    half = [(RIM_R + 0.002, hw * 0.86)]
    for k in range(1, 6):
        t = k / 6
        half.append((RIM_R + sw * t * 0.8, hw * (0.86 + 0.14 * math.sin(math.pi * t * 0.9))))
    for k in range(5):
        t = math.pi / 2 * k / 4
        half.append((TYRE_R - 0.035 + 0.035 * math.sin(t), hw - 0.035 * (1 - math.cos(t))))
    tread = [(TYRE_R, hw * 0.5), (TYRE_R, 0.0)]
    outer = half + tread
    inner = [(r, -a) for r, a in reversed(outer[:-1])]
    return outer + inner, half


def wheel(tag, yc, ht, tw, disc_d):
    hw = tw / 2
    c = (ht, yc, TYRE_R)
    prof, side = tyre_profile(hw)
    lathe(f"Tyre_{tag}", list(reversed(prof)), c, ["MAT_Tyre_Rubber"], segs=56, bevel=0.0)
    # 사이드월 붉은 링 (Soft): 바깥 옆면 곡면을 2 mm 띄워 따라감
    def side_a(r):
        for (r0, a0), (r1, a1) in zip(side, side[1:]):
            if r0 <= r <= r1:
                return a0 + (r - r0) / (r1 - r0) * (a1 - a0)
        return side[-1][1]
    ring = [(r, side_a(r) + 0.002) for r in (0.275, 0.282, 0.29, 0.297)]
    lathe(f"Tyre_Soft_Band_{tag}", ring, c, ["MAT_Tyre_Soft_Red"], segs=56, bevel=0.0)
    # 금형 파팅 라인: 사이드월 바깥쪽 높이 1.5 mm 의 가는 솟은 선 (숄더 가까이)
    pl = [(0.329, side_a(0.329) + 0.0003), (0.331, side_a(0.331) + 0.0016), (0.333, side_a(0.333) + 0.0003)]
    lathe(f"Tyre_Mold_Line_{tag}", pl, c, ["MAT_Tyre_Rubber"], segs=56, bevel=0.0)
    # 림 배럴: 바깥 립에서 안쪽으로 18 cm 깊이, 두께가 있는 닫힌 단면
    a_out = hw * 0.86
    barrel = [(RIM_R + 0.012, a_out + 0.004), (RIM_R - 0.004, a_out + 0.006), (RIM_R - 0.012, a_out - 0.02), (RIM_R - 0.012, a_out - 0.18), (RIM_R - 0.02, -hw * 0.86), (RIM_R + 0.004, -hw * 0.86), (RIM_R + 0.004, a_out - 0.01), (RIM_R + 0.012, a_out + 0.004)]
    lathe(f"Rim_Barrel_{tag}", barrel, c, ["MAT_Rim_Magnesium"], segs=56, bevel=0.0)
    # 10 스포크: 허브에서 배럴까지 가늘어지는 타원 단면 스윕, 조금 휘게
    spokes = []
    az = a_out - 0.055
    for k in range(10):
        t0 = 2 * math.pi * k / 10
        path = []
        for j in range(5):
            f = j / 4
            r = 0.055 + (RIM_R - 0.07) * f
            t = t0 + 0.12 * f * f
            path.append((ht + az - 0.03 * f * (1 - f) * 4 - 0.01 * f, yc + r * math.cos(t), TYRE_R + r * math.sin(t)))
        spokes.append(sweep_loops(path, lambda f: ellipse2d(0.008, 0.016 - 0.006 * f, 8), up=(1, 0, 0)))
    merge_lofts(f"Wheel_Spokes_{tag}", [(g, True, True, 0) for g in spokes], ["MAT_Rim_Magnesium"], mirror=True, bevel=0.0)
    hub = [(0.0, az + 0.03), (0.04, az + 0.03), (0.065, az + 0.01), (0.07, az - 0.04), (0.05, az - 0.07), (0.0, az - 0.07)]
    lathe(f"Wheel_Hub_{tag}", hub, c, ["MAT_Rim_Magnesium"], segs=24, bevel=0.0)
    nut = [(0.0, az + 0.075), (0.022, az + 0.075), (0.036, az + 0.06), (0.04, az + 0.03), (0.042, az + 0.028)]
    lathe(f"CenterLock_Nut_{tag}", nut, c, ["MAT_Nut_Anodized"], segs=6, bevel=0.002)
    # 타공 카본 브레이크 디스크 (바깥 원통면의 환기 구멍 3줄 × 60개) + 캘리퍼 + 덕트
    rd = disc_d / 2
    ad = -0.02
    disc = [(rd - 0.045, ad + 0.016), (rd, ad + 0.016), (rd, ad - 0.016), (rd - 0.045, ad - 0.016), (rd - 0.045, ad + 0.016)]
    lathe(f"Brake_Disc_{tag}", disc, c, ["MAT_Brake_Carbon"], segs=60, bevel=0.0)
    holes = []
    for row, da in enumerate((-0.009, 0.0, 0.009)):
        for k in range(60):
            t = 2 * math.pi * (k + 0.5 * row) / 60
            n = Vector((0, math.cos(t), math.sin(t)))
            ctr = Vector(c) + Vector((ad + da, 0, 0)) + (rd + 0.0005) * n
            tv = Vector((0, -math.sin(t), math.cos(t)))
            lp = []
            for dep in (0.0, -0.004):
                lp.append([tuple(ctr + dep * n + 0.0025 * math.cos(q) * Vector((1, 0, 0)) + 0.0025 * math.sin(q) * tv) for q in [2 * math.pi * i / 6 for i in range(6)]])
            holes.append((lp, True, True, 0))
    merge_lofts(f"Brake_Disc_Holes_{tag}", holes, ["MAT_Inlet_Black"], bevel=0.0, sub=False)
    cal = []
    for k, t in enumerate((1.9, 2.15, 2.45, 2.7)):
        r0, r1 = rd - 0.05, rd + 0.022
        lp = []
        for r, a in ((r0, ad + 0.035), (r1, ad + 0.035), (r1, ad - 0.035), (r0, ad - 0.035)):
            lp.append((ht + a, yc + r * math.cos(t), TYRE_R + r * math.sin(t)))
        cal.append(lp)
    loft(f"Brake_Caliper_{tag}", cal, ["MAT_Caliper"], cap0=True, cap1=True, bevel=0.003)
    xi = ht - hw - 0.02
    bd = []
    for y, w, h in ((yc - 0.27, 0.025, 0.06), (yc - 0.18, 0.05, 0.10), (yc - 0.05, 0.055, 0.15), (yc + 0.12, 0.04, 0.12)):
        bd.append(superloop(xi - w, TYRE_R, w, h, h, y, 3, 3, 16))
    loft(f"Brake_Duct_{tag}", bd, ["MAT_Carbon_F1", "MAT_Inlet_Black"], cap0=True, cap1=True, face_mat=lambda i: 1 if i == 0 else 0, bevel=0.002)


def stage3():
    collection("3_Wheels_Brakes_Driver")
    wheel("Front", YF, HT_F, TW_F, 0.328)
    wheel("Rear", YR, HT_R, TW_R, 0.28)

    # 버킷 시트 (U 단면 쉘) + 드라이버 몸 (보이는 어깨) + HANS + 6점식 벨트
    seat = []
    for y, z0, w in ((-0.62, 0.17, 0.20), (-0.30, 0.17, 0.22), (-0.05, 0.20, 0.22), (0.02, 0.30, 0.21)):
        seat.append([(0.0, y, z0), (w * 0.6, y, z0), (w, y, z0 + 0.06), (w + 0.005, y, z0 + 0.30)])
    loft("Bucket_Seat", seat, ["MAT_Seat"], closed=False, solid=0.01, bevel=0.0)
    # 몸통: 가슴 → 명치 → 어깨 → 승모근 → 목. 단면을 촘촘히 두고 위쪽 지수를 바꿔 어깨 둥근 근육과 가슴 굴곡을 만든다 (치수 근사)
    tor = [  # (y, cz, 반폭, 위, 아래, 위 지수)
        (-0.72, 0.40, 0.11, 0.06, 0.08, 2.2),
        (-0.55, 0.43, 0.15, 0.08, 0.09, 2.3),
        (-0.40, 0.47, 0.175, 0.095, 0.10, 2.5),
        (-0.27, 0.51, 0.19, 0.10, 0.11, 2.8),
        (-0.16, 0.55, 0.205, 0.085, 0.12, 3.2),  # 어깨 (둥근 삼각근)
        (-0.08, 0.585, 0.19, 0.06, 0.11, 2.6),
        (-0.03, 0.60, 0.14, 0.045, 0.10, 2.2),  # 승모근
        (0.0, 0.615, 0.06, 0.03, 0.05, 2.0),
    ]
    loft("Driver_Torso", [superloop(0.0, cz, w, ht, hb, y, e, 2.4, 20, half=True) for y, cz, w, ht, hb, e in tor], ["MAT_Suit"], closed=False, cap0=True, cap1=True, bevel=0.0)
    # 팔: 어깨 → 위팔 → 팔꿈치 → 아래팔 → 손목 (스티어링 그립), 굵기가 변하는 원 단면 스윕 + 장갑
    arm = [(0.185, -0.15, 0.585), (0.215, -0.25, 0.565), (0.225, -0.36, 0.545), (0.205, -0.45, 0.545), (0.17, -0.52, 0.55)]
    loft("Driver_Arms", sweep_loops(arm, lambda t: ellipse2d(0.052 - 0.02 * t, 0.048 - 0.018 * t, 12)), ["MAT_Suit"], cap0=True, cap1=True, bevel=0.0)
    glove = [superloop(0.155, 0.553, w, h, h, y, 2.3, 2.3, 12) for y, w, h in ((-0.515, 0.03, 0.028), (-0.545, 0.034, 0.034), (-0.575, 0.03, 0.03), (-0.59, 0.012, 0.012))]
    loft("Driver_Gloves", glove, ["MAT_Belt"], cap0=True, cap1=True, bevel=0.0)
    # 어깨 패드 (견장): 어깨 위에 덧댄 얇은 띠, 레드
    pad = []
    for y in (-0.22, -0.16, -0.10):
        pad.append([(x, y, 0.55 + 0.085 * (1 - (x / 0.21) ** 3.2) ** (1 / 3.2) + 0.004) for x in (0.08, 0.12, 0.16, 0.19)])
    loft("Driver_Shoulder_Pads", pad, ["MAT_Belt"], closed=False, solid=0.004, bevel=0.0)
    # 헬멧: 높이별 가로 단면(앞 가운데 → 옆 → 뒤 가운데 반쪽)을 아래→위로 로프트.
    # 아래 앞쪽은 턱 보호대가 튀어나오고, 뒤통수는 길게 빠짐. 눈 높이 단면은 앞쪽을 안으로 파서 아이포트를 만든다.
    y0 = -0.125
    hm = [  # (z, 반폭 W, 앞 길이 F, 뒤 길이 Bk, 아이포트 깊이)
        (0.625, 0.085, 0.125, 0.100, 0.0),
        (0.655, 0.108, 0.152, 0.130, 0.0),
        (0.690, 0.120, 0.158, 0.150, 0.0),
        (0.725, 0.126, 0.150, 0.163, 0.0),
        (0.733, 0.128, 0.149, 0.166, 0.0),
        (0.742, 0.129, 0.148, 0.167, 0.032),
        (0.800, 0.128, 0.144, 0.166, 0.032),
        (0.810, 0.126, 0.140, 0.163, 0.0),
        (0.830, 0.118, 0.128, 0.155, 0.0),
        (0.860, 0.095, 0.100, 0.130, 0.0),
        (0.880, 0.056, 0.060, 0.085, 0.0),
        (0.890, 0.012, 0.015, 0.020, 0.0),
    ]

    def hslice(z, W, F, Bk, rec, n=18, th_max=math.pi):
        pts = []
        for k in range(n + 1):
            th = th_max * k / n
            c, s_ = math.cos(th), math.sin(th)
            x = W * abs(s_) ** (2 / 2.3)
            y = y0 - (F if c > 0 else Bk) * math.copysign(abs(c) ** (2 / 2.3), c)
            if rec and c > 0.42:
                y += rec * ((c - 0.42) / 0.58) ** 0.35
            pts.append((x, y, z))
        return pts

    loft("Helmet_Shell", [hslice(*h) for h in hm], ["MAT_Helmet_Paint"], closed=False, cap0=True, cap1=True, bevel=0.0015)
    # 바이저: 아이포트 안쪽에 두께 4 mm 곡면 (파인 면보다 1.2 cm 앞, 쉘 표면보다 안쪽)
    vz = []
    for z in (0.745, 0.771, 0.797):
        W, F = 0.1285, 0.1465
        vz.append([p for p in hslice(z, W, F, 0.166, 0.020, 8, math.radians(66))])
    loft("Visor_Iridium", vz, ["MAT_Visor_Iridium"], closed=False, solid=0.004, bevel=0.0)
    pins = []
    for z in (0.752, 0.79):
        pins.append(([superloop(0.118, z, 0.006, 0.006, 0.006, y, 2, 2, 8) for y in (-0.205, -0.19)], True, True, 0))
    merge_lofts("Visor_TearOff_Pins", pins, ["MAT_Inlet_Black"], bevel=0.0)
    wing_loft("Helmet_Spoiler", [(0.0, 0.0, 0.872, 0.075, 14), (0.065, 0.006, 0.862, 0.06, 14)], ["MAT_Helmet_Paint"], code="4412", bevel=0.0)
    hans = sweep_loops([(0.0, 0.03, 0.655), (0.08, 0.01, 0.645), (0.13, -0.04, 0.625), (0.14, -0.12, 0.60)], ellipse2d(0.03, 0.012, 10))
    loft("HANS_Device", hans, ["MAT_Carbon_F1"], cap0=False, cap1=True, bevel=0.0)
    flat = [(-0.022, -0.002), (0.022, -0.002), (0.022, 0.002), (-0.022, 0.002)]
    belts = [
        [(0.06, -0.02, 0.64), (0.09, -0.16, 0.62), (0.07, -0.34, 0.55), (0.02, -0.46, 0.50)],
        [(0.16, -0.62, 0.45), (0.09, -0.54, 0.50), (0.02, -0.48, 0.505)],
        [(0.05, -0.70, 0.40), (0.03, -0.58, 0.48), (0.015, -0.49, 0.50)],
    ]
    merge_lofts("Safety_Belts_6pt", [(sweep_loops(b, flat), True, True, 0) for b in belts], ["MAT_Belt"], bevel=0.0)
    # 스티어링 휠 (그립이 있는 테두리 스윕) + OLED 디스플레이
    sw = [(0.0, 0.625), (0.08, 0.62), (0.135, 0.60), (0.155, 0.55), (0.145, 0.50), (0.10, 0.48), (0.0, 0.485)]
    loft("Steering_Wheel", sweep_loops([(x, -0.56, z) for x, z in sw], lambda t: ellipse2d(0.016, 0.022 + 0.01 * math.sin(math.pi * t), 10), up=(0, 1, 0)), ["MAT_Carbon_F1"], cap0=True, cap1=True, bevel=0.0)
    dp = [[(x, -0.572, z) for x in (0.0, 0.025, 0.05)] for z in (0.53, 0.555, 0.58)]
    loft("Steering_OLED", dp, ["MAT_OLED"], closed=False, solid=0.004, bevel=0.0)
    report(3)


# ═════════════════════ 4단계: PBR 셰이더 + 서킷 환경 ═════════════════════
def clear_nodes(m):
    nt = m.node_tree
    for n in list(nt.nodes):
        if n.type not in ("BSDF_PRINCIPLED", "OUTPUT_MATERIAL"):
            nt.nodes.remove(n)
    return nt, nt.nodes["Principled BSDF"]


def shader_carbon():
    """2x2 트윌: Checker(직조 칸) × Wave(대각 띠) → 색·거칠기 0.25~0.45 + Bump"""
    nt, b = clear_nodes(MATS["MAT_Carbon_F1"])
    N = nt.nodes.new
    tc = N("ShaderNodeTexCoord")
    mp = N("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = (800, 800, 800)  # 칸 약 1.25 mm: 3K 트윌 토우 폭에 가깝게 (가정값)
    ck = N("ShaderNodeTexChecker")
    ck.inputs["Scale"].default_value = 1.0
    wv = N("ShaderNodeTexWave")
    wv.wave_type = "BANDS"
    wv.bands_direction = "DIAGONAL"
    wv.inputs["Scale"].default_value = 0.5
    wv.inputs["Distortion"].default_value = 0.0
    mul = N("ShaderNodeMath")
    mul.operation = "MULTIPLY"
    cr = N("ShaderNodeValToRGB")
    cr.color_ramp.elements[0].color = (0.008, 0.008, 0.01, 1)
    cr.color_ramp.elements[1].color = (0.05, 0.05, 0.055, 1)
    rr = N("ShaderNodeMapRange")
    rr.inputs["To Min"].default_value = 0.25
    rr.inputs["To Max"].default_value = 0.45
    bump = N("ShaderNodeBump")
    bump.inputs["Strength"].default_value = 0.15
    bump.inputs["Distance"].default_value = 0.0005
    L = nt.links.new
    L(tc.outputs["Object"], mp.inputs["Vector"])
    L(mp.outputs["Vector"], ck.inputs["Vector"])
    L(mp.outputs["Vector"], wv.inputs["Vector"])
    L(ck.outputs["Fac"], mul.inputs[0])
    L(wv.outputs["Fac"], mul.inputs[1])
    L(mul.outputs["Value"], cr.inputs["Fac"])
    L(cr.outputs["Color"], b.inputs["Base Color"])
    L(mul.outputs["Value"], rr.inputs["Value"])
    L(rr.outputs["Result"], b.inputs["Roughness"])
    L(mul.outputs["Value"], bump.inputs["Height"])
    L(bump.outputs["Normal"], b.inputs["Normal"])
    b.inputs["Coat Weight"].default_value = 0.8
    b.inputs["Coat Roughness"].default_value = 0.05


def shader_paint():
    nt, b = clear_nodes(MATS["MAT_Body_Paint"])
    nz = nt.nodes.new("ShaderNodeTexNoise")
    nz.inputs["Scale"].default_value = 900.0
    bump = nt.nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = 0.02
    nt.links.new(nz.outputs["Fac"], bump.inputs["Height"])
    nt.links.new(bump.outputs["Normal"], b.inputs["Normal"])
    b.inputs["Base Color"].default_value = (0.010, 0.028, 0.085, 1)
    b.inputs["Metallic"].default_value = 0.85
    b.inputs["Roughness"].default_value = 0.18
    b.inputs["Coat Weight"].default_value = 1.0
    b.inputs["Coat Roughness"].default_value = 0.03


def shader_tyre():
    nt, b = clear_nodes(MATS["MAT_Tyre_Rubber"])
    nz = nt.nodes.new("ShaderNodeTexNoise")
    nz.inputs["Scale"].default_value = 300.0
    nz.inputs["Detail"].default_value = 8.0
    cr = nt.nodes.new("ShaderNodeValToRGB")
    cr.color_ramp.elements[0].color = (0.018, 0.018, 0.018, 1)
    cr.color_ramp.elements[1].color = (0.05, 0.048, 0.045, 1)
    rr = nt.nodes.new("ShaderNodeMapRange")
    rr.inputs["To Min"].default_value = 0.68
    rr.inputs["To Max"].default_value = 0.82
    bump = nt.nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = 0.2
    L = nt.links.new
    L(nz.outputs["Fac"], cr.inputs["Fac"])
    L(cr.outputs["Color"], b.inputs["Base Color"])
    L(nz.outputs["Fac"], rr.inputs["Value"])
    L(rr.outputs["Result"], b.inputs["Roughness"])  # 평균 약 0.75
    L(nz.outputs["Fac"], bump.inputs["Height"])
    L(bump.outputs["Normal"], b.inputs["Normal"])


def shader_tyre_graining():
    """트레드 그레이닝: 옆(X)으로 촘촘하고 둘레 방향으로 길게 늘어난 노이즈 → 거칠기·범프 (가정값)"""
    nt, b = MATS["MAT_Tyre_Rubber"].node_tree, MATS["MAT_Tyre_Rubber"].node_tree.nodes["Principled BSDF"]
    N, L = nt.nodes.new, nt.links.new
    tc = N("ShaderNodeTexCoord")
    mp = N("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = (260.0, 25.0, 25.0)
    nz = N("ShaderNodeTexNoise")
    nz.inputs["Detail"].default_value = 6.0
    cr = N("ShaderNodeMapRange")
    cr.inputs["From Min"].default_value = 0.45
    cr.inputs["From Max"].default_value = 0.65
    old = b.inputs["Normal"].links[0].from_node  # 기존 범프
    L(tc.outputs["Object"], mp.inputs["Vector"])
    L(mp.outputs["Vector"], nz.inputs["Vector"])
    L(nz.outputs["Fac"], cr.inputs["Value"])
    bump2 = N("ShaderNodeBump")
    bump2.inputs["Strength"].default_value = 0.25
    bump2.inputs["Distance"].default_value = 0.0004
    L(cr.outputs["Result"], bump2.inputs["Height"])
    L(old.outputs["Normal"], bump2.inputs["Normal"])
    L(bump2.outputs["Normal"], b.inputs["Normal"])
    # 그레인 자국은 약간 더 번들거림 (거칠기 −0.12)
    mx = N("ShaderNodeMath")
    mx.operation = "MULTIPLY_ADD"
    mx.inputs[1].default_value = -0.12
    src = b.inputs["Roughness"].links[0].from_socket
    L(cr.outputs["Result"], mx.inputs[0])
    L(src, mx.inputs[2])
    L(mx.outputs["Value"], b.inputs["Roughness"])


def weathering(name, dust_rgb, amount, heat=None, scale=60.0):
    """브레이크 분진(갈색 회색 노이즈)을 기본색에 섞고 거칠기를 올림. heat = [(위치, 색)] 이면 열변색 얼룩도 섞음"""
    m = MATS[name]
    nt, b = m.node_tree, m.node_tree.nodes["Principled BSDF"]
    N, L = nt.nodes.new, nt.links.new
    base = tuple(b.inputs["Base Color"].default_value)
    tc = N("ShaderNodeTexCoord")
    nz = N("ShaderNodeTexNoise")
    nz.inputs["Scale"].default_value = scale
    nz.inputs["Detail"].default_value = 8.0
    L(tc.outputs["Object"], nz.inputs["Vector"])
    fac = N("ShaderNodeMapRange")
    fac.inputs["From Min"].default_value = 0.4
    fac.inputs["From Max"].default_value = 0.75
    fac.inputs["To Max"].default_value = amount
    L(nz.outputs["Fac"], fac.inputs["Value"])
    col_in = None
    if heat:
        vo = N("ShaderNodeTexVoronoi")
        vo.inputs["Scale"].default_value = scale * 0.25
        L(tc.outputs["Object"], vo.inputs["Vector"])
        cr = N("ShaderNodeValToRGB")
        cr.color_ramp.elements[0].color = base
        cr.color_ramp.elements[1].color = base
        for pos, col in heat:
            cr.color_ramp.elements.new(pos).color = col
        L(vo.outputs["Distance"], cr.inputs["Fac"])
        col_in = cr.outputs["Color"]
    mix = N("ShaderNodeMix")
    mix.data_type = "RGBA"
    if col_in:
        L(col_in, mix.inputs["A"])
    else:
        mix.inputs["A"].default_value = base
    mix.inputs["B"].default_value = (*dust_rgb, 1)
    L(fac.outputs["Result"], mix.inputs["Factor"])
    L(mix.outputs["Result"], b.inputs["Base Color"])
    rr = N("ShaderNodeMath")
    rr.operation = "MULTIPLY_ADD"
    rr.inputs[1].default_value = 0.5
    rr.inputs[2].default_value = b.inputs["Roughness"].default_value
    L(fac.outputs["Result"], rr.inputs[0])
    L(rr.outputs["Value"], b.inputs["Roughness"])


def shader_exhaust():
    """끝단으로 갈수록 은색 → 금색 → 보라 → 파랑 (티타늄 열변색). 관은 Y 2.02~2.29"""
    nt, b = clear_nodes(MATS["MAT_Exhaust_Titanium"])
    tc = nt.nodes.new("ShaderNodeTexCoord")
    sx = nt.nodes.new("ShaderNodeSeparateXYZ")
    mr = nt.nodes.new("ShaderNodeMapRange")
    mr.inputs["From Min"].default_value = 2.05
    mr.inputs["From Max"].default_value = 2.29
    cr = nt.nodes.new("ShaderNodeValToRGB")
    els = cr.color_ramp.elements
    els[0].color = (0.75, 0.75, 0.75, 1)
    els[1].position = 1.0
    els[1].color = (0.08, 0.2, 0.7, 1)
    for pos, col in ((0.35, (0.85, 0.62, 0.25, 1)), (0.65, (0.45, 0.15, 0.55, 1))):
        e = els.new(pos)
        e.color = col
    L = nt.links.new
    L(tc.outputs["Object"], sx.inputs["Vector"])
    L(sx.outputs["Y"], mr.inputs["Value"])
    L(mr.outputs["Result"], cr.inputs["Fac"])
    L(cr.outputs["Color"], b.inputs["Base Color"])
    b.inputs["Metallic"].default_value = 1.0
    b.inputs["Roughness"].default_value = 0.28


def helmet_number_image(text="27", w=96, h=64):
    """가상 드라이버 번호를 7-세그먼트 모양으로 그린 RGBA 이미지 (글꼴 파일 없이). 네이비 글자 + 레드 테두리"""
    seg = {"0": "abcdef", "1": "bc", "2": "abged", "3": "abgcd", "4": "fgbc", "5": "afgcd", "6": "afgedc", "7": "abc", "8": "abcdefg", "9": "abcdfg"}
    img = bpy.data.images.new("Helmet_Number", w, h, alpha=True)
    px = [0.0] * (w * h * 4)

    def rect(x0, y0, x1, y1, col):
        for yy in range(max(0, y0), min(h, y1)):
            for xx in range(max(0, x0), min(w, x1)):
                i = (yy * w + xx) * 4
                px[i:i + 4] = col

    navy, red = (0.01, 0.03, 0.09, 1.0), (0.72, 0.02, 0.025, 1.0)
    cw, t = 34, 7
    for pass_, grow, col in ((0, 2, red), (1, 0, navy)):
        for k, ch in enumerate(text):
            x0 = 10 + k * (cw + 10)
            y0, y1 = 6, h - 6
            ym = (y0 + y1) // 2
            boxes = {
                "a": (x0, y1 - t, x0 + cw, y1), "g": (x0, ym - t // 2, x0 + cw, ym + t // 2 + 1), "d": (x0, y0, x0 + cw, y0 + t),
                "f": (x0, ym, x0 + t, y1), "b": (x0 + cw - t, ym, x0 + cw, y1), "e": (x0, y0, x0 + t, ym), "c": (x0 + cw - t, y0, x0 + cw, ym),
            }
            for sg in seg[ch]:
                a, b_, c, d = boxes[sg]
                rect(a - grow, b_ - grow, c + grow, d + grow, col)
    img.pixels = px
    img.pack()
    return img


def shader_helmet():
    """
    헬멧 그래픽 (가상 디자인): 정수리 네이비 캡 + 실버 띠 + 옆면 레드 사선 스트라이프 + 옆면 번호 27.
    좌표 = 오브젝트(=월드) 좌표의 높이 z 와 앞뒤 y. 헬멧 중심 y 는 remap 후 약 −0.09.
    """
    m = MATS["MAT_Helmet_Paint"]
    nt, b = m.node_tree, m.node_tree.nodes["Principled BSDF"]
    N, L = nt.nodes.new, nt.links.new
    tc = N("ShaderNodeTexCoord")
    sx = N("ShaderNodeSeparateXYZ")
    L(tc.outputs["Object"], sx.inputs["Vector"])
    yc = -0.125 + (g26 := 0.035)

    def band(src, lo, hi, soft=0.002):
        a = N("ShaderNodeMapRange")
        a.interpolation_type = "SMOOTHSTEP"
        a.inputs["From Min"].default_value = lo - soft
        a.inputs["From Max"].default_value = lo + soft
        L(src, a.inputs["Value"])
        if hi is None:
            return a.outputs["Result"]
        c = N("ShaderNodeMapRange")
        c.interpolation_type = "SMOOTHSTEP"
        c.inputs["From Min"].default_value = hi + soft
        c.inputs["From Max"].default_value = hi - soft
        L(src, c.inputs["Value"])
        mm = N("ShaderNodeMath")
        mm.operation = "MULTIPLY"
        L(a.outputs["Result"], mm.inputs[0])
        L(c.outputs["Result"], mm.inputs[1])
        return mm.outputs["Value"]

    # 사선 스트라이프: z − 0.35·(y − yc) 가 일정한 띠 → 앞이 낮고 뒤로 갈수록 올라감
    tilt = N("ShaderNodeMath")
    tilt.operation = "MULTIPLY_ADD"
    tilt.inputs[1].default_value = -0.35
    yrel = N("ShaderNodeMath")
    yrel.operation = "SUBTRACT"
    L(sx.outputs["Y"], yrel.inputs[0])
    yrel.inputs[1].default_value = yc
    L(yrel.outputs["Value"], tilt.inputs[0])
    L(sx.outputs["Z"], tilt.inputs[2])
    layers = [
        (band(sx.outputs["Z"], 0.842, None), (0.010, 0.028, 0.085, 1)),  # 네이비 캡
        (band(sx.outputs["Z"], 0.826, 0.838), (0.75, 0.76, 0.78, 1)),  # 실버 띠
        (band(tilt.outputs["Value"], 0.806, 0.818), (0.72, 0.02, 0.025, 1)),  # 레드 사선
        (band(tilt.outputs["Value"], 0.822, 0.826), (0.75, 0.76, 0.78, 1)),  # 실버 핀스트라이프
    ]
    col = None
    prev = (0.92, 0.92, 0.9, 1)
    for fac, c in layers:
        mx = N("ShaderNodeMix")
        mx.data_type = "RGBA"
        if col is None:
            mx.inputs["A"].default_value = prev
        else:
            L(col, mx.inputs["A"])
        mx.inputs["B"].default_value = c
        L(fac, mx.inputs["Factor"])
        col = mx.outputs["Result"]
    # 번호: 옆면(|x| > 0.07)에만, u = 0.5 + sign(x)·(y − yc)/0.13, v = (z − 0.70)/0.075
    sg = N("ShaderNodeMath")
    sg.operation = "SIGN"
    L(sx.outputs["X"], sg.inputs[0])
    uu = N("ShaderNodeMath")
    uu.operation = "MULTIPLY"
    L(sg.outputs["Value"], uu.inputs[0])
    L(yrel.outputs["Value"], uu.inputs[1])
    u2 = N("ShaderNodeMath")
    u2.operation = "MULTIPLY_ADD"
    u2.inputs[1].default_value = 1 / 0.13
    u2.inputs[2].default_value = 0.5 + 0.03 / 0.13  # 조금 뒤쪽 (귀 위치)
    L(uu.outputs["Value"], u2.inputs[0])
    v2 = N("ShaderNodeMath")
    v2.operation = "MULTIPLY_ADD"
    v2.inputs[1].default_value = 1 / 0.075
    v2.inputs[2].default_value = -0.70 / 0.075
    L(sx.outputs["Z"], v2.inputs[0])
    cmb = N("ShaderNodeCombineXYZ")
    L(u2.outputs["Value"], cmb.inputs["X"])
    L(v2.outputs["Value"], cmb.inputs["Y"])
    im = N("ShaderNodeTexImage")
    im.image = helmet_number_image()
    im.extension = "CLIP"
    im.interpolation = "Closest"
    L(cmb.outputs["Vector"], im.inputs["Vector"])
    ax = N("ShaderNodeMath")
    ax.operation = "ABSOLUTE"
    L(sx.outputs["X"], ax.inputs[0])
    side = band(ax.outputs["Value"], 0.07, None, 0.01)
    fa = N("ShaderNodeMath")
    fa.operation = "MULTIPLY"
    L(im.outputs["Alpha"], fa.inputs[0])
    L(side, fa.inputs[1])
    mx = N("ShaderNodeMix")
    mx.data_type = "RGBA"
    L(col, mx.inputs["A"])
    L(im.outputs["Color"], mx.inputs["B"])
    L(fa.outputs["Value"], mx.inputs["Factor"])
    L(mx.outputs["Result"], b.inputs["Base Color"])


def shader_suit():
    """
    노멕스 레이싱 슈트: 거칠기 0.85 (가정값), 촘촘한 직물 결(Wave 두 방향) + 큰 주름(늘어난 노이즈) 범프,
    박음질 선: 앞뒤 방향 약 12 cm 마다 가는 홈 (가정값)
    """
    m = MATS["MAT_Suit"]
    nt, b = m.node_tree, m.node_tree.nodes["Principled BSDF"]
    N, L = nt.nodes.new, nt.links.new
    b.inputs["Base Color"].default_value = (0.012, 0.03, 0.085, 1)  # 차체와 같은 네이비
    b.inputs["Roughness"].default_value = 0.85
    b.inputs["Sheen Weight"].default_value = 0.4  # 직물 솜털 반사
    tc = N("ShaderNodeTexCoord")
    weave = None
    for d in ("X", "Y"):
        wv = N("ShaderNodeTexWave")
        wv.bands_direction = d
        wv.inputs["Scale"].default_value = 900.0  # 직물 결 약 1 mm (가정값)
        L(tc.outputs["Object"], wv.inputs["Vector"])
        if weave is None:
            weave = wv.outputs["Fac"]
        else:
            mm = N("ShaderNodeMath")
            mm.operation = "MULTIPLY"
            L(weave, mm.inputs[0])
            L(wv.outputs["Fac"], mm.inputs[1])
            weave = mm.outputs["Value"]
    mp = N("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = (6.0, 22.0, 6.0)  # 주름: 앞뒤(팔·몸 길이) 방향으로 접힘
    L(tc.outputs["Object"], mp.inputs["Vector"])
    wr = N("ShaderNodeTexNoise")
    wr.inputs["Detail"].default_value = 3.0
    L(mp.outputs["Vector"], wr.inputs["Vector"])
    st = N("ShaderNodeTexWave")
    st.bands_direction = "Y"
    st.wave_profile = "SAW"
    st.inputs["Scale"].default_value = 1.6  # 박음질 간격 약 12 cm (가정값)
    L(tc.outputs["Object"], st.inputs["Vector"])
    stl = N("ShaderNodeMath")
    stl.operation = "GREATER_THAN"
    stl.inputs[1].default_value = 0.985  # 선 굵기 약 2 mm
    L(st.outputs["Fac"], stl.inputs[0])
    b1 = N("ShaderNodeBump")
    b1.inputs["Strength"].default_value = 0.08
    b1.inputs["Distance"].default_value = 0.0003
    L(weave, b1.inputs["Height"])
    b2 = N("ShaderNodeBump")
    b2.inputs["Strength"].default_value = 0.35
    b2.inputs["Distance"].default_value = 0.004
    L(wr.outputs["Fac"], b2.inputs["Height"])
    L(b1.outputs["Normal"], b2.inputs["Normal"])
    b3 = N("ShaderNodeBump")
    b3.invert = True
    b3.inputs["Strength"].default_value = 0.6
    b3.inputs["Distance"].default_value = 0.001
    L(stl.outputs["Value"], b3.inputs["Height"])
    L(b2.outputs["Normal"], b3.inputs["Normal"])
    L(b3.outputs["Normal"], b.inputs["Normal"])
    # 박음질 선은 실버 실 (색도 살짝)
    mx = N("ShaderNodeMix")
    mx.data_type = "RGBA"
    mx.inputs["A"].default_value = (0.012, 0.03, 0.085, 1)
    mx.inputs["B"].default_value = (0.25, 0.25, 0.27, 1)
    L(stl.outputs["Value"], mx.inputs["Factor"])
    L(mx.outputs["Result"], b.inputs["Base Color"])


def shader_misc():
    b = MATS["MAT_Visor_Iridium"].node_tree.nodes["Principled BSDF"]
    b.inputs["Thin Film Thickness"].default_value = 420.0  # 이리듐 무지개 반사
    b.inputs["Thin Film IOR"].default_value = 1.8
    for n in ("MAT_Helmet_Paint", "MAT_Accent", "MAT_Flap", "MAT_Livery_Red", "MAT_Livery_Silver"):
        bb = MATS[n].node_tree.nodes["Principled BSDF"]
        bb.inputs["Coat Weight"].default_value = 1.0
        bb.inputs["Coat Roughness"].default_value = 0.03


def asphalt_mat():
    m = bpy.data.materials.new("MAT_Asphalt")
    m.use_nodes = True
    nt, b = m.node_tree, m.node_tree.nodes["Principled BSDF"]
    N, L = nt.nodes.new, nt.links.new
    tex = PH / "textures" / "asphalt_track"
    diff = next(iter(sorted(tex.glob("*diff*"))), None) if tex.exists() else None
    tc = N("ShaderNodeTexCoord")
    mp = N("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = (0.4, 0.4, 0.4)  # 2.5 m 타일 (Poly Haven 실측 크기 근사)
    L(tc.outputs["Object"], mp.inputs["Vector"])
    if diff:
        im = N("ShaderNodeTexImage")
        im.image = bpy.data.images.load(str(diff))
        L(mp.outputs["Vector"], im.inputs["Vector"])
        L(im.outputs["Color"], b.inputs["Base Color"])
    vo = N("ShaderNodeTexVoronoi")
    vo.inputs["Scale"].default_value = 900.0
    bump = N("ShaderNodeBump")
    bump.inputs["Strength"].default_value = 0.35
    L(tc.outputs["Object"], vo.inputs["Vector"])
    L(vo.outputs["Distance"], bump.inputs["Height"])
    L(bump.outputs["Normal"], b.inputs["Normal"])
    if not diff:
        b.inputs["Base Color"].default_value = (0.06, 0.06, 0.065, 1)
    # 골재: 아주 작은 노이즈로 밝은 돌 알갱이 (색·거칠기)
    ag = N("ShaderNodeTexNoise")
    ag.inputs["Scale"].default_value = 1500.0
    ag.inputs["Detail"].default_value = 2.0
    L(tc.outputs["Object"], ag.inputs["Vector"])
    agr = N("ShaderNodeMapRange")
    agr.inputs["From Min"].default_value = 0.6
    agr.inputs["From Max"].default_value = 0.75
    L(ag.outputs["Fac"], agr.inputs["Value"])
    # 레이싱 라인: |x| 가 작은 곳 (차가 다니는 띠, 폭 약 2.4 m) + 진행 방향으로 늘어난 고무 자국 노이즈
    sx = N("ShaderNodeSeparateXYZ")
    L(tc.outputs["Object"], sx.inputs["Vector"])
    ax = N("ShaderNodeMath")
    ax.operation = "ABSOLUTE"
    L(sx.outputs["X"], ax.inputs[0])
    band = N("ShaderNodeMapRange")
    band.interpolation_type = "SMOOTHSTEP"
    band.inputs["From Min"].default_value = 1.6
    band.inputs["From Max"].default_value = 0.4
    L(ax.outputs["Value"], band.inputs["Value"])
    smp = N("ShaderNodeMapping")
    smp.inputs["Scale"].default_value = (6.0, 0.12, 1.0)
    L(tc.outputs["Object"], smp.inputs["Vector"])
    sk = N("ShaderNodeTexNoise")
    sk.inputs["Scale"].default_value = 3.0
    sk.inputs["Detail"].default_value = 4.0
    L(smp.outputs["Vector"], sk.inputs["Vector"])
    skr = N("ShaderNodeMapRange")
    skr.inputs["From Min"].default_value = 0.35
    skr.inputs["From Max"].default_value = 0.6
    L(sk.outputs["Fac"], skr.inputs["Value"])
    rub = N("ShaderNodeMath")
    rub.operation = "MULTIPLY"
    L(band.outputs["Result"], rub.inputs[0])
    L(skr.outputs["Result"], rub.inputs[1])
    base_sock = b.inputs["Base Color"].links[0].from_socket if b.inputs["Base Color"].links else None
    m1 = N("ShaderNodeMix")
    m1.data_type = "RGBA"
    if base_sock:
        L(base_sock, m1.inputs["A"])
    else:
        m1.inputs["A"].default_value = (0.06, 0.06, 0.065, 1)
    m1.inputs["B"].default_value = (0.32, 0.31, 0.29, 1)
    L(agr.outputs["Result"], m1.inputs["Factor"])
    m2 = N("ShaderNodeMix")
    m2.data_type = "RGBA"
    L(m1.outputs["Result"], m2.inputs["A"])
    m2.inputs["B"].default_value = (0.012, 0.012, 0.012, 1)
    rub75 = N("ShaderNodeMath")
    rub75.operation = "MULTIPLY"
    rub75.inputs[1].default_value = 0.75
    L(rub.outputs["Value"], rub75.inputs[0])
    L(rub75.outputs["Value"], m2.inputs["Factor"])
    L(m2.outputs["Result"], b.inputs["Base Color"])
    ro = N("ShaderNodeMapRange")  # 거칠기: 보통 0.85, 고무 자국 0.55, 골재 0.95
    ro.inputs["To Min"].default_value = 0.85
    ro.inputs["To Max"].default_value = 0.55
    L(rub.outputs["Value"], ro.inputs["Value"])
    ro2 = N("ShaderNodeMath")
    ro2.operation = "MULTIPLY_ADD"
    ro2.inputs[1].default_value = 0.1
    L(agr.outputs["Result"], ro2.inputs[0])
    L(ro.outputs["Result"], ro2.inputs[2])
    L(ro2.outputs["Value"], b.inputs["Roughness"])
    MATS["MAT_Asphalt"] = m


def circuit_dressing():
    """방호벽(TecPro + 콘크리트 월 + 캐치 펜스), 광고 보드(가상 브랜드), 원경 관중석 — 양쪽 Mirror"""
    base_mat("MAT_TecPro_Red", (0.62, 0.03, 0.03), 0.6)
    base_mat("MAT_TecPro_Blue", (0.03, 0.08, 0.35), 0.6)
    base_mat("MAT_Concrete", (0.55, 0.55, 0.53), 0.85)
    base_mat("MAT_Steel", (0.5, 0.5, 0.52), 0.35, 1.0)
    base_mat("MAT_Board", (0.02, 0.02, 0.025), 0.5)
    base_mat("MAT_Board_Text", (0.95, 0.95, 0.95), 0.5)
    base_mat("MAT_Stand", (0.35, 0.36, 0.38), 0.8)
    # 캐치 펜스: 와이어 격자 알파 (Wave 두 장 대각선 → 얇은 선만 금속, 나머지 투명)
    fm = bpy.data.materials.new("MAT_Catch_Fence")
    fm.use_nodes = True
    nt = fm.node_tree
    N, L = nt.nodes.new, nt.links.new
    out = nt.nodes["Material Output"]
    pb = nt.nodes["Principled BSDF"]
    pb.inputs["Base Color"].default_value = (0.55, 0.56, 0.58, 1)
    pb.inputs["Metallic"].default_value = 1.0
    pb.inputs["Roughness"].default_value = 0.4
    tc = N("ShaderNodeTexCoord")
    mx = None
    for rot in (0.785, -0.785):
        mp = N("ShaderNodeMapping")
        mp.inputs["Rotation"].default_value = (rot, 0, 0)
        L(tc.outputs["Object"], mp.inputs["Vector"])
        wv = N("ShaderNodeTexWave")
        wv.bands_direction = "Z"
        wv.inputs["Scale"].default_value = 4.0  # 약 5 cm 그물눈 (가정값)
        wv.wave_profile = "SAW"
        L(mp.outputs["Vector"], wv.inputs["Vector"])
        th = N("ShaderNodeMath")
        th.operation = "GREATER_THAN"
        th.inputs[1].default_value = 0.93
        L(wv.outputs["Fac"], th.inputs[0])
        if mx is None:
            mx = th
        else:
            mx2 = N("ShaderNodeMath")
            mx2.operation = "MAXIMUM"
            L(mx.outputs["Value"], mx2.inputs[0])
            L(th.outputs["Value"], mx2.inputs[1])
            mx = mx2
    tr = N("ShaderNodeBsdfTransparent")
    ms = N("ShaderNodeMixShader")
    L(mx.outputs["Value"], ms.inputs["Fac"])
    L(tr.outputs["BSDF"], ms.inputs[1])
    L(pb.outputs["BSDF"], ms.inputs[2])
    L(ms.outputs["Shader"], out.inputs["Surface"])
    MATS["MAT_Catch_Fence"] = fm
    # 관중 (멀리서 보이는 알록달록한 점): Voronoi 무작위 색 × 어둡게
    cm = bpy.data.materials.new("MAT_Crowd")
    cm.use_nodes = True
    nt = cm.node_tree
    vo = nt.nodes.new("ShaderNodeTexVoronoi")
    vo.inputs["Scale"].default_value = 9.0
    hs = nt.nodes.new("ShaderNodeHueSaturation")
    hs.inputs["Saturation"].default_value = 0.6
    hs.inputs["Value"].default_value = 0.55
    nt.links.new(vo.outputs["Color"], hs.inputs["Color"])
    nt.links.new(hs.outputs["Color"], nt.nodes["Principled BSDF"].inputs["Base Color"])
    nt.nodes["Principled BSDF"].inputs["Roughness"].default_value = 0.9
    MATS["MAT_Crowd"] = cm

    Y0, Y1 = -88, 88
    ys = list(range(Y0, Y1 + 1, 2))
    # TecPro 배리어: 둥근 블록 단면 로프트, 2 m 마다 빨강/파랑 교대 (x = 11.0~11.8)
    tp = [[(11.0, y, 0.0), (10.95, y, 0.45), (11.05, y, 0.9), (11.4, y, 1.0), (11.75, y, 0.9), (11.8, y, 0.0)] for y in ys]
    loft("Barrier_TecPro", tp, ["MAT_TecPro_Red", "MAT_TecPro_Blue"], closed=False, face_mat=lambda i: i % 2, bevel=0.01)
    # 콘크리트 월 (x = 11.9~12.2, 높이 1.1)
    cw = [[(11.9, y, -0.03), (11.9, y, 1.05), (11.95, y, 1.1), (12.2, y, 1.1), (12.2, y, -0.03)] for y in (Y0, 0, Y1)]
    loft("Barrier_Concrete_Wall", cw, ["MAT_Concrete"], closed=False, bevel=0.01, sub=False)
    # 캐치 펜스: 기둥 (5 m 간격, 윗부분이 트랙 쪽으로 꺾임) + 그물 면
    posts = []
    for y in range(Y0, Y1 + 1, 5):
        path = [(12.05, y, 1.1), (12.05, y, 3.8), (11.7, y, 4.4)]
        posts.append((sweep_loops(path, ellipse2d(0.045, 0.045, 8), up=(0, 1, 0)), True, True, 0))
    merge_lofts("Catch_Fence_Posts", posts, ["MAT_Steel"], bevel=0.0)
    net = [[(12.04, y, 1.1), (12.04, y, 2.5), (12.04, y, 3.8), (11.72, y, 4.38)] for y in (Y0, 0, Y1)]
    loft("Catch_Fence_Mesh", net, ["MAT_Catch_Fence"], closed=False, bevel=0.0, sub=False)
    # 광고 보드: TecPro 앞 낮은 보드 (가상 브랜드 이름, 실제 회사 아님)
    boards = [[(10.9, y, 0.15), (10.9, y, 0.95), (10.94, y, 0.95), (10.94, y, 0.15)] for y in (Y0, 0, Y1)]
    loft("Ad_Boards", boards, ["MAT_Board"], closed=False, bevel=0.0, sub=False)
    names = ["ZEPHRA FUEL", "NOVAKINE", "ORBEX LUBES", "KESTRA TIME", "VOLTIQ"]
    for side in (1, -1):
        for k, y in enumerate(range(-80, 81, 16)):
            cu = bpy.data.curves.new("AdText", "FONT")
            cu.body = names[(k + (side < 0)) % len(names)]
            cu.size = 0.5
            cu.align_x = "CENTER"
            cu.align_y = "CENTER"
            cu.extrude = 0.002
            tmp = bpy.data.objects.new("AdTextTmp", cu)
            COL["cur"].objects.link(tmp)
            dg = bpy.context.evaluated_depsgraph_get()
            me = bpy.data.meshes.new_from_object(tmp.evaluated_get(dg))
            bpy.data.objects.remove(tmp)
            o = bpy.data.objects.new(f"Ad_Text_{'L' if side > 0 else 'R'}{k}", me)
            COL["cur"].objects.link(o)
            me.materials.append(MATS["MAT_Board_Text"])
            # 글자 면이 트랙(차) 쪽을 보게: 글자 x → 트랙에서 보는 사람의 오른쪽
            ang = -math.pi / 2 if side > 0 else math.pi / 2
            o.rotation_euler = (math.pi / 2, 0, ang)
            o.location = (side * 10.895, y, 0.55)
    # 원경 관중석: 계단 단면을 앞뒤로 로프트 + 지붕 (x = 28~40)
    steps = [(28.0, 0.0), (28.0, 1.5)]
    for k in range(10):
        steps += [(29.0 + k * 1.0, 1.5 + k * 0.55), (29.0 + k * 1.0 + 0.0001, 2.05 + k * 0.55)]
    steps += [(40.0, 7.0), (40.0, 0.0)]
    stand = [[(x, y, z) for x, z in steps] for y in (-70, -20, 30, 80)]
    loft("Grandstand", stand, ["MAT_Crowd"], closed=False, bevel=0.0, sub=False)
    roof = [[(27.0, y, 10.5), (34.0, y, 11.2), (41.0, y, 11.6), (41.0, y, 11.9), (27.0, y, 10.8)] for y in (-70, 80)]
    loft("Grandstand_Roof", roof, ["MAT_Stand"], closed=True, bevel=0.0, sub=False)
    cols = []
    for y in range(-70, 81, 15):
        cols.append((sweep_loops([(40.6, y, 0.0), (40.6, y, 11.6)], ellipse2d(0.25, 0.25, 8), up=(0, 1, 0)), True, True, 0))
    merge_lofts("Grandstand_Columns", cols, ["MAT_Steel"], bevel=0.0, sub=False)


def setup_cinematic():
    """
    세 번째 단계 연출:
      - 바퀴 회전축으로 원점 옮기기 (모션 블러 회전용)
      - 차 전체를 Car_Rig 에 묶고, 렌더 카메라도 같이 움직여 패닝 샷 (배경만 흐름)
      - HDRI 회전 + Nishita 와 같은 각도의 태양(림 라이트, 고도 18°)
    """
    sc = bpy.context.scene
    rig = bpy.data.objects.new("Car_Rig", None)
    sc.collection.objects.link(rig)
    spin = ("Tyre_", "Rim_Barrel", "Wheel_Spokes", "Wheel_Hub", "CenterLock", "Brake_Disc")
    for c in bpy.data.collections:
        if c.name[0] not in "123":
            continue
        for o in c.objects:
            if o.name.startswith(spin) and o.type == "MESH":
                # 1/60 초 동안 바퀴는 약 2.6 rad 돈다 → 직선 보간이면 잔상이 곧게 나오므로 회전 경로를 15 단계로 나눔
                o.cycles.motion_steps = 15
                yc = YF if o.name.endswith(("Front",)) or "_Front" in o.name else YR
                piv = Vector((0.0, yc, TYRE_R))
                for v in o.data.vertices:
                    v.co -= piv
                o.location = piv
                o.data.update()
            o.parent = rig
    sc.render.fps = 24
    sc.frame_start, sc.frame_end = 1, 3
    v = float(os.environ.get("SPEED_KMH", "200")) / 3.6  # 패닝 샷 주행 속도 (가정값)
    sc["speed_ms"] = v
    return rig


def animate_motion(rig, on):
    """on 이면 프레임 2 기준으로 앞뒤 1 프레임만큼 차·바퀴가 움직이게 키를 넣는다"""
    sc = bpy.context.scene
    v = sc["speed_ms"]
    dpf = v / sc.render.fps
    rig.animation_data_clear()
    for o in rig.children:
        o.animation_data_clear()
    if not on:
        rig.location = (0, 0, 0)
        return
    for f, k in ((1, -1), (2, 0), (3, 1)):
        rig.location = (0, -dpf * k, 0)  # 앞(−Y)으로 주행
        rig.keyframe_insert("location", frame=f)
        for o in rig.children:
            if o.location.length > 0 and o.name.startswith(("Tyre_", "Rim_Barrel", "Wheel_", "CenterLock", "Brake_Disc")):
                o.rotation_euler = (dpf * k / TYRE_R, 0, 0)
                o.keyframe_insert("rotation_euler", frame=f)
    for o in [rig] + list(rig.children):
        if o.animation_data and o.animation_data.action:
            for fc in o.animation_data.action.fcurves:
                for kp in fc.keyframe_points:
                    kp.interpolation = "LINEAR"
    sc.frame_set(2)


def stage4():
    shader_carbon()
    shader_paint()
    shader_tyre()
    shader_exhaust()
    shader_misc()
    shader_tyre_graining()
    shader_helmet()
    shader_suit()
    weathering("MAT_Brake_Carbon", (0.16, 0.13, 0.11), 0.45, heat=[(0.15, (0.55, 0.22, 0.05, 1)), (0.3, (0.06, 0.055, 0.05, 1))])
    weathering("MAT_Caliper", (0.12, 0.10, 0.08), 0.35, heat=[(0.12, (0.35, 0.2, 0.45, 1)), (0.25, (0.75, 0.6, 0.1, 1))])
    weathering("MAT_Rim_Magnesium", (0.14, 0.12, 0.10), 0.3)
    asphalt_mat()
    base_mat("MAT_Line_White", (0.85, 0.85, 0.85), 0.6)
    base_mat("MAT_Kerb_Red", (0.7, 0.04, 0.03), 0.55)
    base_mat("MAT_Kerb_White", (0.85, 0.85, 0.85), 0.55)
    base_mat("MAT_Grass", (0.10, 0.20, 0.05), 0.9)
    collection("4_Circuit")
    # 트랙: 가로 단면(가운데 약간 볼록)을 앞뒤로 로프트한 12 m 폭 노면
    road = [[(x, y, 0.02 * (1 - (x / 6) ** 2) - 0.02) for x in (0, 1.5, 3, 4.5, 6)] for y in range(-90, 91, 6)]
    loft("Track_Asphalt", road, ["MAT_Asphalt"], closed=False, bevel=0.0)
    line = [[(x, y, 0.002 - 0.02 * ((x / 6) ** 2) + 0.0) for x in (5.82, 5.94)] for y in range(-90, 91, 6)]
    loft("Track_Limit_Line", line, ["MAT_Line_White"], closed=False, bevel=0.0, sub=False)
    # 연석: 톱니 단면, 1 m 마다 빨강/흰색 교대
    kerb = [[(6.0, y / 2, -0.02), (6.25, y / 2, 0.025), (6.55, y / 2, 0.03), (6.85, y / 2, -0.01)] for y in range(-180, 181)]
    loft("Kerb_RedWhite", kerb, ["MAT_Kerb_Red", "MAT_Kerb_White"], closed=False, face_mat=lambda i: (i // 2) % 2, bevel=0.0, sub=False)
    grass = [[(x, y, -0.03) for x in (6.84, 11.0, 13.0, 60)] for y in range(-90, 91, 10)]
    loft("Grass_Verge", grass, ["MAT_Grass"], closed=False, bevel=0.0, sub=False)
    circuit_dressing()
    # 하늘: Poly Haven 야외 HDRI (없으면 Nishita, 태양 고도 18도)
    sc = bpy.context.scene
    w = bpy.data.worlds.new("World_Circuit")
    sc.world = w
    w.use_nodes = True
    bg = w.node_tree.nodes["Background"]
    sky = w.node_tree.nodes.new("ShaderNodeTexSky")
    sky.sky_type = "NISHITA"
    sky.sun_elevation = math.radians(18)
    sky.sun_rotation = math.radians(135)
    hdr = next(iter((PH / "hdri").glob("*.hdr")), None) if PH.exists() else None
    sun_az = math.radians(float(os.environ.get("SUN_AZ", "150")))  # 차 뒤쪽 비스듬히 → 림 라이트 (가정값)
    sky.sun_rotation = sun_az
    if hdr and os.environ.get("SKY") != "nishita":
        env = w.node_tree.nodes.new("ShaderNodeTexEnvironment")
        env.image = bpy.data.images.load(str(hdr))
        tcw = w.node_tree.nodes.new("ShaderNodeTexCoord")
        mpw = w.node_tree.nodes.new("ShaderNodeMapping")
        mpw.inputs["Rotation"].default_value = (0, 0, math.radians(float(os.environ.get("HDRI_ROT", "200"))))
        w.node_tree.links.new(tcw.outputs["Generated"], mpw.inputs["Vector"])
        w.node_tree.links.new(mpw.outputs["Vector"], env.inputs["Vector"])
        w.node_tree.links.new(env.outputs["Color"], bg.inputs["Color"])
    # 태양 램프: Nishita 와 같은 고도 18°·방위각 → 도장·바이저 가장자리 하이라이트
    sun = bpy.data.objects.new("Sun_Rim", bpy.data.lights.new("Sun_Rim", "SUN"))
    sun.data.energy = float(os.environ.get("SUN_POWER", "3.5"))
    sun.data.angle = math.radians(0.6)
    d = Vector((math.cos(sun_az) * math.cos(math.radians(18)), math.sin(sun_az) * math.cos(math.radians(18)), math.sin(math.radians(18))))
    sun.rotation_euler = (-d).to_track_quat("-Z", "Y").to_euler()
    bpy.context.scene.collection.objects.link(sun)
    if not (hdr and os.environ.get("SKY") != "nishita"):
        w.node_tree.links.new(sky.outputs["Color"], bg.inputs["Color"])
        bg.inputs["Strength"].default_value = 0.4
    sc.render.engine = "CYCLES"
    sc.cycles.device = "CPU"
    sc.cycles.use_denoising = True
    report(4)


# ═════════════════════ 렌더 ═════════════════════
def shot(path, loc, target, lens=50, samples=32, res=(1280, 720), scale=100, fstop=None, blur=False, rig=None, shutter_s=1 / 250):
    """fstop 을 주면 피사계 심도 (초점 = target), blur 면 1/250 초 셔터의 모션 블러 + 차와 함께 움직이는 카메라"""
    sc = bpy.context.scene
    cam = bpy.data.objects.get("Render_Camera")
    if cam is None:
        cam = bpy.data.objects.new("Render_Camera", bpy.data.cameras.new("Render_Camera"))
        sc.collection.objects.link(cam)
    cam.data.lens = lens
    cam.parent = None
    cam.location = loc
    cam.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
    cam.data.dof.use_dof = fstop is not None
    if fstop:
        cam.data.dof.aperture_fstop = fstop
        cam.data.dof.focus_distance = (Vector(target) - Vector(loc)).length
    if rig is not None:
        animate_motion(rig, blur)
        if blur:
            cam.parent = rig  # 카메라가 차와 같이 움직임 → 배경·바퀴만 흐름
    sc.render.use_motion_blur = blur
    sc.render.motion_blur_shutter = sc.render.fps * shutter_s  # 셔터 시간(초) × fps = 프레임 단위 (셔터 값은 가정값)
    sc.camera = cam
    sc.render.engine = "CYCLES"
    sc.cycles.device = "CPU"
    sc.cycles.use_denoising = True
    sc.cycles.samples = samples
    sc.render.resolution_x, sc.render.resolution_y = res
    sc.render.resolution_percentage = scale
    sc.render.image_settings.file_format = "JPEG"
    sc.render.image_settings.quality = 90
    sc.view_settings.view_transform = "AgX"
    sc.render.filepath = str(path)
    bpy.ops.render.render(write_still=True)


def check_world():
    sc = bpy.context.scene
    if sc.world is None:
        w = bpy.data.worlds.new("Check")
        w.use_nodes = True
        w.node_tree.nodes["Background"].inputs["Color"].default_value = (0.55, 0.6, 0.65, 1)
        sc.world = w
        bm = bmesh.new()
        q = [bm.verts.new(p) for p in ((-20, -20, 0), (20, -20, 0), (20, 20, 0), (-20, 20, 0))]
        bm.faces.new(q)
        COL["cur"] = sc.collection
        new_obj("Check_Ground", bm, ["MAT_Seat"])


def summary():
    lines = ["# F1_HQ 오브젝트 구조", ""]
    for c in bpy.data.collections:
        objs = sorted(o.name for o in c.objects if o.type == "MESH")
        if not objs:
            continue
        lines.append(f"## {c.name} ({len(objs)}개)")
        lines.append(", ".join(objs))
        lines.append("")
    dg = bpy.context.evaluated_depsgraph_get()
    lo, hi = Vector((1e9,) * 3), Vector((-1e9,) * 3)
    for c in bpy.data.collections:
        if c.name.startswith("4_"):
            continue
        for o in c.objects:
            if o.type == "MESH" and not o.hide_render:
                for p in o.evaluated_get(dg).bound_box:
                    w = o.matrix_world @ Vector(p)
                    lo = Vector(map(min, lo, w))
                    hi = Vector(map(max, hi, w))
    lines.append(f"크기: 전장 {hi.y - lo.y:.2f} m, 전폭 {hi.x - lo.x:.2f} m, 높이 {hi.z - lo.z:.2f} m")
    txt = "\n".join(lines)
    print(txt)
    (OUT / "f1_hq_structure.md").write_text(txt, encoding="utf-8")


if __name__ == "__main__":
    bpy.ops.wm.read_factory_settings(use_empty=True)
    OUT.mkdir(parents=True, exist_ok=True)
    make_base_materials()
    for n, fn in ((1, stage1), (2, stage2), (3, stage3)):
        if n <= STAGE:
            fn()
    remap_2026()  # 차체를 2026 치수로 (서킷을 만들기 전에)
    from attach_fix import attach_all

    attach_all(loft, sweep_loops, ellipse2d)  # 떠 있는 부품을 붙인다 (렌더용·웹용 공통)
    if os.environ.get("EXPORT") == "web":
        # 웹용 경량 GLB: 1~3 단계 결과만 내보낸다 (렌더·서킷·셰이더 없음). public/models/car.glb 는 건드리지 않음
        from car_web_export import export_web

        export_web()
        sys.stdout.flush()
        os._exit(0)
    rig = None
    if STAGE >= 4:
        stage4()
        rig = setup_cinematic()
    mode = os.environ.get("RENDER", "")
    if mode == "check":
        check_world()
        s = int(os.environ.get("SAMPLES", "16"))
        shot(OUT / f"stage{STAGE}_a.jpg", (4.6, -4.8, 1.8), (0, -0.3, 0.35), 40, s, scale=60)
        shot(OUT / f"stage{STAGE}_b.jpg", (-4.4, 4.6, 2.2), (0, 0.4, 0.35), 40, s, scale=60)
        if os.environ.get("CLOSE"):
            shot(OUT / f"stage{STAGE}_c.jpg", (1.9, -3.2, 1.0), (0.7, -1.8, 0.35), 45, s, scale=60)
            shot(OUT / f"stage{STAGE}_d.jpg", (0.9, -1.6, 1.4), (0, -0.25, 0.65), 40, s, scale=60)
    elif mode == "final":
        s = int(os.environ.get("SAMPLES", "96"))
        sc = int(os.environ.get("SCALE", "100"))
        R = (1600, 900)
        only = os.environ.get("ONLY", "")
        views = [
            ("f1hq_front34", (4.6, -5.2, 1.5), (0, -0.4, 0.4), 42, 5.6, False),
            ("f1hq_rear34", (-4.2, 5.0, 1.9), (0, 0.5, 0.45), 42, None, False),
            ("f1hq_side", (8.5, 0.0, 0.7), (0, 0, 0.45), 45, None, False),
            ("f1hq_detail_wheel", (2.0, -2.9, 0.75), (0.79, -1.7, 0.36), 55, 2.8, False),
            ("f1hq_detail_cockpit", (0.75, -1.55, 1.12), (0, -0.2, 0.74), 40, 3.2, False),
            # 주행 패닝 샷: 셔터 1/60 초 (가정값, 모터스포츠 패닝 촬영에서 흔히 쓰는 범위)
            # 200 km/h(55.56 m/s, 가정값) → 1/60 초 동안 배경 약 0.93 m 흐름, 바퀴 약 2.6 rad(150°) 회전
            ("f1hq_tracking", (5.2, -1.2, 0.55), (0, -0.2, 0.45), 35, None, True),
        ]
        for name, loc, tgt, lens, fs, bl in views:
            if not only or name in only.split(","):
                shot(IMG / f"{name}.jpg", loc, tgt, lens, s, R, sc, fstop=fs, blur=bl, rig=rig, shutter_s=1 / 60 if bl else 1 / 250)
    summary()
    bpy.ops.wm.save_as_mainfile(filepath=str(OUT / "f1_hq.blend"))
    sys.stdout.flush()
    os._exit(0)
