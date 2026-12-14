"""
고품질 F1 차 모델 (Car_HQ) — 렌더·감상용
=========================================

기존 public/models/car.glb (웹 시뮬레이터용, 움직이는 부품·색 구역 포함)는 그대로 두고,
더 사실적인 곡면 차를 따로 만든다. 로고·스폰서 글자는 넣지 않는다.

치수 출처 / 상태
  휠베이스 3.6 m        : FIA 2022~2025 기술 규정의 휠베이스 상한 3600 mm 에 맞춤 (상한값을 그대로 씀)
  전체 폭 약 2.0 m       : 같은 규정의 전폭 상한 2000 mm
  타이어 지름 0.72 m     : Pirelli 18인치 F1 타이어 보도값 (약 720 mm) — 근사
  타이어 폭 앞 0.305 / 뒤 0.405 m : Pirelli 보도값 — 근사
  그 밖의 차체 단면·윙 위치·높이 : 공개 사진을 보고 맞춘 근사값 (공식 도면 없음)

좌표: Blender x = 앞, y = 왼쪽, z = 위. 원점 = 휠베이스 가운데 바닥.
실행:  python tools/blender/build_car_hq.py      (bpy 4.2)
  출력  public/models/car_hq.glb, tools/blender/_out/car_hq.blend
  렌더  RENDER=1 이면 docs/images/carhq_*.jpg (Cycles, Poly Haven HDRI 있으면 사용)
"""

import math
import os
import sys
from pathlib import Path

import bpy
import bmesh
import mathutils

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import empty, export_glb, finish, loft2, mesh_object, naca4, reset_scene, side_plate, tube  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
OUT_GLB = ROOT / "public" / "models" / "car_hq.glb"
OUT_BLEND = ROOT / "tools" / "blender" / "_out" / "car_hq.blend"
IMG = ROOT / "docs" / "images"
PH = ROOT / "tools" / "blender" / "_polyhaven"

# ── 치수 (m) ───────────────────────────────────────────────
WHEELBASE = 3.6  # FIA 2022~2025 상한
XF, XR = WHEELBASE / 2, -WHEELBASE / 2
TYRE_R = 0.36  # 근사 (지름 약 720 mm)
RIM_R = 0.229  # 18인치 = 457 mm
TW_F, TW_R = 0.305, 0.405  # 근사
HALF_TRACK_F = 1.0 - TW_F / 2 - 0.01  # 전폭 2.0 m 안
HALF_TRACK_R = 1.0 - TW_R / 2 - 0.01
RIDE = 0.03  # 바닥 높이 (근사)


# ── 재질 ──────────────────────────────────────────────────
def pbsdf(name, rgb, rough, metal=0.0, coat=0.0, trans=0.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*rgb, 1)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    b.inputs["Coat Weight"].default_value = coat
    b.inputs["Transmission Weight"].default_value = trans
    return m


def carbon_mat():
    """카본 직물 무늬: 체커 텍스처를 4 mm 칸으로, 칸마다 거칠기를 조금 다르게 (가정값)"""
    m = pbsdf("HQ_Carbon", (0.025, 0.025, 0.028), 0.35, coat=0.6)
    nt = m.node_tree
    tc = nt.nodes.new("ShaderNodeTexCoord")
    ck = nt.nodes.new("ShaderNodeTexChecker")
    ck.inputs["Scale"].default_value = 250.0
    ck.inputs["Color1"].default_value = (0.03, 0.03, 0.034, 1)
    ck.inputs["Color2"].default_value = (0.012, 0.012, 0.014, 1)
    nt.links.new(tc.outputs["Object"], ck.inputs["Vector"])
    b = nt.nodes["Principled BSDF"]
    nt.links.new(ck.outputs["Color"], b.inputs["Base Color"])
    return m


MAT = {}


def make_materials():
    MAT["paint"] = pbsdf("HQ_Paint", (0.02, 0.22, 0.25), 0.25, coat=1.0)  # 주색 (가정값, 나중에 플레이어가 고름)
    MAT["accent"] = pbsdf("HQ_Accent", (0.85, 0.85, 0.82), 0.3, coat=1.0)
    MAT["flap"] = pbsdf("HQ_Flap", (0.9, 0.35, 0.05), 0.3, coat=1.0)
    MAT["carbon"] = carbon_mat()
    MAT["tyre"] = pbsdf("HQ_Tyre", (0.025, 0.025, 0.025), 0.85)
    MAT["band"] = pbsdf("HQ_TyreBand", (0.9, 0.78, 0.08), 0.6)
    MAT["rim"] = pbsdf("HQ_Rim", (0.08, 0.08, 0.09), 0.3, metal=1.0)
    MAT["dark"] = pbsdf("HQ_Inlet", (0.005, 0.005, 0.005), 0.9)
    MAT["metal"] = pbsdf("HQ_Titanium", (0.55, 0.5, 0.45), 0.25, metal=1.0)
    MAT["glass"] = pbsdf("HQ_Mirror", (0.9, 0.9, 0.9), 0.02, metal=1.0)
    MAT["helmet"] = pbsdf("HQ_Helmet", (0.95, 0.95, 0.95), 0.2, coat=1.0)
    MAT["visor"] = pbsdf("HQ_Visor", (0.02, 0.02, 0.03), 0.05, coat=1.0)
    lt = pbsdf("HQ_RainLight", (1, 0.05, 0.02), 0.4)
    lt.node_tree.nodes["Principled BSDF"].inputs["Emission Color"].default_value = (1, 0.05, 0.02, 1)
    lt.node_tree.nodes["Principled BSDF"].inputs["Emission Strength"].default_value = 6.0
    MAT["light"] = lt


# ── 도우미 ────────────────────────────────────────────────
def subsurf(obj, levels=2):
    mod = obj.modifiers.new("Subsurf", "SUBSURF")
    mod.levels = levels
    mod.render_levels = levels
    for p in obj.data.polygons:
        p.use_smooth = True
    return obj


def bevel(obj, width=0.004):
    mod = obj.modifiers.new("Bevel", "BEVEL")
    mod.width = width
    mod.segments = 2
    mod.limit_method = "ANGLE"
    for p in obj.data.polygons:
        p.use_smooth = True
    obj.modifiers.new("WN", "WEIGHTED_NORMAL").keep_sharp = True
    return obj


def mirror_y(obj):
    obj.modifiers.new("Mirror", "MIRROR").use_axis = (False, True, False)
    return obj


def lathe(name, prof, center, segs, mat, parent, side=1):
    """(반지름, y) 단면을 y 축 둘레로 돌린 회전체. side=-1 이면 y 를 뒤집는다 (오른쪽 바퀴)"""
    bm = bmesh.new()
    rings = []
    for k in range(segs):
        t = 2 * math.pi * k / segs
        rings.append([bm.verts.new((center[0] + r * math.cos(t), center[1] + side * y, center[2] + r * math.sin(t))) for r, y in prof])
    m = len(prof)
    for k in range(segs):
        a, b = rings[k], rings[(k + 1) % segs]
        for j in range(m - 1):
            f = (a[j], a[j + 1], b[j + 1], b[j])
            bm.faces.new(f if side > 0 else tuple(reversed(f)))
    o = mesh_object(name, bm, mat, parent)
    for p in o.data.polygons:
        p.use_smooth = True
    return o


def wing_el(name, chord, y0, y1, x_le, z, aoa_deg, mat, parent, code="6412", sweep=0.0):
    """윙 한 장: 앞전 x_le, 높이 z, 받음각 aoa (앞전 아래로 +), y0~y1 폭. sweep = 바깥쪽에서 앞전이 뒤로 가는 양"""
    prof = naca4(code, n=20)
    a = math.radians(aoa_deg)
    bm = bmesh.new()
    rings = []
    for y in (y0, y1):
        dx = -sweep * abs(y) / max(abs(y0), abs(y1), 1e-6)
        ring = []
        for px, pz in prof:
            lx, lz = -px * chord, pz * chord
            rx = lx * math.cos(a) - lz * math.sin(a)
            rz = lx * math.sin(a) + lz * math.cos(a)
            ring.append(bm.verts.new((x_le + dx + rx, y, z + rz)))
        rings.append(ring)
    n = len(prof)
    A, B = rings
    for k in range(n):
        bm.faces.new((A[k], A[(k + 1) % n], B[(k + 1) % n], B[k]))
    bm.faces.new(A)
    bm.faces.new(list(reversed(B)))
    o = mesh_object(name, bm, mat, parent)
    for p in o.data.polygons:
        p.use_smooth = True
    return o


def disc_y(name, r, y, z, x, mat, parent, segs=32):
    bm = bmesh.new()
    vs = [bm.verts.new((x + r * math.cos(2 * math.pi * k / segs), y, z + r * math.sin(2 * math.pi * k / segs))) for k in range(segs)]
    bm.faces.new(vs)
    return mesh_object(name, bm, mat, parent)


# ── 부품 ──────────────────────────────────────────────────
def build_body(root):
    # 모노코크 + 노즈 + 엔진 커버를 한 덩어리 단면으로 (x, 반폭, 위z, 아래z, 위지수, 아래지수)
    secs = [
        (2.62, 0.045, 0.250, 0.175, 2.2, 3.0),
        (2.50, 0.075, 0.300, 0.165, 2.3, 3.5),
        (2.25, 0.115, 0.375, 0.160, 2.4, 4.0),
        (1.95, 0.150, 0.450, 0.165, 2.5, 4.0),
        (1.60, 0.185, 0.530, 0.170, 2.6, 4.0),
        (1.20, 0.225, 0.600, 0.150, 2.7, 4.5),
        (0.80, 0.265, 0.640, 0.110, 2.8, 5.0),
        (0.45, 0.290, 0.650, 0.090, 2.8, 5.0),
        (0.10, 0.300, 0.640, 0.090, 2.8, 5.0),
        (-0.30, 0.290, 0.640, 0.090, 2.8, 5.0),
        (-0.70, 0.250, 0.700, 0.090, 2.6, 5.0),
        (-1.10, 0.200, 0.640, 0.100, 2.5, 5.0),
        (-1.50, 0.150, 0.520, 0.120, 2.4, 4.5),
        (-1.85, 0.110, 0.420, 0.140, 2.3, 4.0),
        (-2.10, 0.080, 0.360, 0.160, 2.2, 3.5),
    ]
    body = subsurf(loft2("HQ_Body", secs, MAT["paint"], root, n_around=28))

    # 사이드포드: 앞은 넓은 흡입구, 뒤로 가며 '언더컷'이 파이고 낮아짐 (근사)
    sp = [
        (0.42, 0.12, 0.54, 0.30, 3.0, 3.0, 0.48),
        (0.30, 0.16, 0.57, 0.24, 3.2, 2.4, 0.50),
        (0.00, 0.20, 0.56, 0.22, 3.0, 2.2, 0.50),
        (-0.40, 0.19, 0.52, 0.22, 2.8, 2.2, 0.47),
        (-0.80, 0.15, 0.44, 0.22, 2.6, 2.4, 0.40),
        (-1.20, 0.10, 0.34, 0.20, 2.4, 2.6, 0.30),
        (-1.55, 0.06, 0.26, 0.17, 2.2, 2.6, 0.20),
    ]
    for side, nm in ((1, "L"), (-1, "R")):
        s = [(x, hw, t, b, pt, pb, yc * side) for x, hw, t, b, pt, pb, yc in sp]
        subsurf(loft2(f"HQ_Sidepod_{nm}", s, MAT["paint"], root, n_around=24))
        # 흡입구 (어두운 구멍)
        loft2(f"HQ_SidepodInlet_{nm}", [(0.425, 0.10, 0.525, 0.33, 3.0, 3.0, 0.48 * side), (0.40, 0.10, 0.525, 0.33, 3.0, 3.0, 0.48 * side)], MAT["dark"], root, n_around=24)
        # 미러 (팔 + 하우징 + 거울면)
        tube(f"HQ_MirrorArm_{nm}", [(0.40, 0.33 * side, 0.60), (0.48, 0.52 * side, 0.70)], 0.008, MAT["carbon"], root)
        subsurf(loft2(f"HQ_Mirror_{nm}", [(0.52, 0.002, 0.725, 0.715, 2, 2, 0.55 * side), (0.50, 0.075, 0.74, 0.68, 3, 3, 0.55 * side), (0.44, 0.06, 0.73, 0.69, 3, 3, 0.55 * side)], MAT["paint"], root, n_around=16), 1)
        loft2(f"HQ_MirrorGlass_{nm}", [(0.437, 0.055, 0.725, 0.695, 3, 3, 0.55 * side), (0.436, 0.055, 0.725, 0.695, 3, 3, 0.55 * side)], MAT["glass"], root, n_around=16)

    # 에어박스 흡입구 (운전자 머리 위 롤후프)
    subsurf(loft2("HQ_Airbox", [(-0.12, 0.10, 0.93, 0.66, 2.4, 3, 0), (-0.30, 0.11, 0.95, 0.64, 2.4, 3, 0), (-0.60, 0.08, 0.84, 0.64, 2.4, 3, 0), (-0.95, 0.03, 0.72, 0.64, 2.2, 3, 0)], MAT["paint"], root, n_around=20))
    loft2("HQ_AirboxInlet", [(-0.115, 0.07, 0.91, 0.74, 2.4, 3, 0), (-0.13, 0.07, 0.91, 0.74, 2.4, 3, 0)], MAT["dark"], root, n_around=20)
    # 샤크핀 (얇은 판)
    bevel(side_plate("HQ_SharkFin", [(-0.60, 0.84), (-0.95, 0.80), (-1.55, 0.62), (-1.60, 0.52), (-1.20, 0.60), (-0.70, 0.70)], -0.004, 0.004, MAT["paint"], root), 0.002)

    # 콕핏 개구부: 어두운 안쪽 + 카본 테두리
    cp = [(0.42 + 0.33 * math.cos(t), 0.20 * math.sin(t)) for t in [2 * math.pi * k / 32 for k in range(32)]]
    cpx = [(x - 0.30, y) for x, y in cp]
    bm = bmesh.new()
    vs = [bm.verts.new((x, y, 0.655)) for x, y in cpx]
    bm.faces.new(vs)
    mesh_object("HQ_CockpitHole", bm, MAT["dark"], root)
    tube("HQ_CockpitRim", [(x, y, 0.66) for x, y in cpx + cpx[:1]], 0.014, MAT["carbon"], root, sides=8)
    # 운전자 헬멧 + 바이저 (가상 무늬 없음)
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=24, v_segments=16, radius=0.135)
    bmesh.ops.translate(bm, verts=bm.verts, vec=(0.02, 0, 0.74))
    h = mesh_object("HQ_Helmet", bm, MAT["helmet"], root)
    for p in h.data.polygons:
        p.use_smooth = True
    loft2("HQ_Visor", [(0.135, 0.09, 0.79, 0.735, 2.5, 2.5, 0), (0.15, 0.08, 0.785, 0.74, 2.5, 2.5, 0)], MAT["visor"], root, n_around=16)
    # 운전대
    tube("HQ_Steering", [(0.37, -0.13, 0.64), (0.40, 0, 0.61), (0.37, 0.13, 0.64)], 0.02, MAT["carbon"], root)

    # 헤일로: 앞 기둥 + 머리 위 고리 + 뒤 고정부 (관 지름 근사)
    ring = []
    for k in range(0, 25):
        t = math.pi * k / 24  # 0 → π : 오른쪽 뒤 → 앞 → 왼쪽 뒤
        x = 0.18 + 0.36 * math.sin(t)
        y = -0.29 * math.cos(t)
        z = 0.86 + 0.06 * math.sin(t)
        ring.append((x, y, z))
    pts = [(-0.30, -0.27, 0.64), (-0.18, -0.29, 0.80)] + ring[1:-1] + [(-0.18, 0.29, 0.80), (-0.30, 0.27, 0.64)]
    tube("HQ_Halo", [(x - 0.06, y, z) for x, y, z in pts], 0.022, MAT["carbon"], root, sides=12)
    tube("HQ_HaloPillar", [(0.48, 0, 0.92), (0.58, 0, 0.75), (0.62, 0, 0.64)], 0.024, MAT["carbon"], root, sides=12)

    # T-카메라 + 비 오는 날 후미등
    loft2("HQ_TCam", [(-0.13, 0.01, 0.99, 0.95, 2, 2, 0), (-0.16, 0.05, 1.0, 0.95, 3, 3, 0), (-0.22, 0.01, 0.97, 0.95, 2, 2, 0)], MAT["dark"], root, n_around=12)
    loft2("HQ_RainLight", [(-2.11, 0.04, 0.34, 0.30, 4, 4, 0), (-2.13, 0.04, 0.34, 0.30, 4, 4, 0)], MAT["light"], root, n_around=12)
    return body


def build_floor(root):
    # 바닥판: 위에서 본 윤곽 (근사) — 앞쪽 좁고 가운데 넓고, 바퀴 앞에서 다시 좁아짐
    half = [(1.15, 0.18), (1.00, 0.45), (0.70, 0.66), (0.30, 0.78), (-0.60, 0.80), (-1.25, 0.72), (-1.50, 0.55), (-1.70, 0.52)]
    out = half + [(x, -y) for x, y in reversed(half)]
    bm = bmesh.new()
    z0, z1 = RIDE, RIDE + 0.025
    b = [bm.verts.new((x, y, z0)) for x, y in out]
    t = [bm.verts.new((x, y, z1)) for x, y in out]
    n = len(out)
    bm.faces.new(list(reversed(b)))
    bm.faces.new(t)
    for k in range(n):
        bm.faces.new((b[k], b[(k + 1) % n], t[(k + 1) % n], t[k]))
    bevel(mesh_object("HQ_Floor", bm, MAT["carbon"], root), 0.006)
    # 바닥 가장자리 날개 (floor edge wing)
    for side, nm in ((1, "L"), (-1, "R")):
        wing_el(f"HQ_FloorEdge_{nm}", 0.12, 0.66 * side, 0.80 * side, -0.10, RIDE + 0.12, -8, MAT["carbon"], root, "4410")
        # 바닥 펜스 4장 (벤투리 터널 입구)
        for i, yy in enumerate((0.20, 0.30, 0.40, 0.50)):
            bevel(side_plate(f"HQ_FloorFence_{nm}{i}", [(1.10, RIDE), (0.75 - 0.05 * i, RIDE), (0.80, 0.20 - 0.02 * i), (1.10, 0.14)], yy * side - 0.003, yy * side + 0.003, MAT["carbon"], root), 0.002)
    # 디퓨저: 뒤로 갈수록 올라가는 경사면 + 세로 칸막이
    bm = bmesh.new()
    rows = [(-1.25, RIDE + 0.02), (-1.55, 0.12), (-1.85, 0.26), (-2.05, 0.34)]
    grid = [[bm.verts.new((x, y, z)) for y in (-0.52, -0.25, 0, 0.25, 0.52)] for x, z in rows]
    for a, c in zip(grid, grid[1:]):
        for j in range(4):
            bm.faces.new((a[j], a[j + 1], c[j + 1], c[j]))
    d = mesh_object("HQ_Diffuser", bm, MAT["carbon"], root)
    d.modifiers.new("Solid", "SOLIDIFY").thickness = 0.01
    for yy in (-0.52, -0.25, 0.25, 0.52):
        side_plate(f"HQ_DiffStrake_{yy:+.2f}", [(-1.25, RIDE), (-2.05, RIDE), (-2.05, 0.34), (-1.25, RIDE + 0.02)], yy - 0.004, yy + 0.004, MAT["carbon"], root)


def build_front_wing(root):
    # 2022~ 규정: 앞날개 최대 4장. 바깥쪽이 위로 올라가는 모양 (근사)
    els = [  # (시위, 앞전 x, z, 받음각)
        (0.30, 2.98, 0.075, 2),
        (0.16, 2.70, 0.135, 14),
        (0.13, 2.57, 0.185, 26),
        (0.11, 2.47, 0.235, 38),
    ]
    mats = [MAT["carbon"], MAT["carbon"], MAT["flap"], MAT["flap"]]
    for i, ((c, x, z, a), m) in enumerate(zip(els, mats)):
        for side, nm in ((1, "L"), (-1, "R")):
            wing_el(f"HQ_FW{i}_{nm}", c, 0.06 * side, 0.98 * side, x, z, a, m, root, "6412", sweep=0.05 * i)
    # 가운데 (노즈 아래) 중립 구간
    wing_el("HQ_FW_Center", 0.30, -0.06, 0.06, 2.98, 0.075, 2, MAT["carbon"], root, "0012")
    # 엔드플레이트 (안쪽으로 말린 판, 근사)
    for side, nm in ((1, "L"), (-1, "R")):
        bevel(side_plate(f"HQ_FW_Endplate_{nm}", [(3.00, 0.05), (2.40, 0.05), (2.30, 0.20), (2.42, 0.30), (2.80, 0.26), (3.00, 0.14)], 0.975 * side - 0.005, 0.975 * side + 0.005, MAT["accent"], root), 0.003)
    # 노즈 밑 지지대 (메인플레인과 노즈를 잇는 기둥)
    for yy in (-0.05, 0.05):
        side_plate(f"HQ_NosePylon_{yy:+.2f}", [(2.95, 0.09), (2.62, 0.09), (2.55, 0.19), (2.85, 0.20)], yy - 0.004, yy + 0.004, MAT["carbon"], root)


def build_rear_wing(root):
    xw, zw = XR - 0.48, 0.80
    wing_el("HQ_RW_Main", 0.30, -0.50, 0.50, xw + 0.15, zw, 8, MAT["carbon"], root, "6412")
    wing_el("HQ_RW_Flap", 0.20, -0.50, 0.50, xw - 0.13, zw + 0.10, 30, MAT["flap"], root, "6412")
    # 빔 윙 (디퓨저 위 낮은 날개)
    wing_el("HQ_BeamWing_Low", 0.12, -0.42, 0.42, -2.14, 0.33, 6, MAT["carbon"], root, "4412")
    wing_el("HQ_BeamWing_Up", 0.10, -0.42, 0.42, -2.22, 0.40, 18, MAT["carbon"], root, "4412")
    for side, nm in ((1, "L"), (-1, "R")):
        # 윙 끝판: 위쪽이 둥글게 안으로 이어지는 모양 대신 판 + 둥근 윗변 (근사)
        bevel(side_plate(f"HQ_RW_Endplate_{nm}", [(xw + 0.22, 0.95), (xw - 0.40, 0.98), (xw - 0.42, 0.40), (xw - 0.10, 0.30), (xw + 0.22, 0.62)], 0.505 * side - 0.005, 0.505 * side + 0.005, MAT["accent"], root), 0.004)
    # 스완넥 기둥 2개 (윙 윗면에서 내려옴)
    for yy in (-0.06, 0.06):
        bevel(side_plate(f"HQ_RW_Pylon_{yy:+.2f}", [(xw + 0.10, zw + 0.06), (xw - 0.05, zw + 0.08), (-1.95, 0.44), (-1.85, 0.40)], yy - 0.006, yy + 0.006, MAT["carbon"], root), 0.002)
    # 충돌 구조물 + 배기관
    subsurf(loft2("HQ_Crash", [(-2.05, 0.08, 0.36, 0.18, 3, 3, 0), (-2.35, 0.05, 0.33, 0.22, 3, 3, 0)], MAT["carbon"], root, n_around=16), 1)
    tube("HQ_Exhaust", [(-1.95, 0, 0.44), (-2.18, 0, 0.45)], 0.045, MAT["metal"], root, sides=16)
    loft2("HQ_ExhaustHole", [(-2.181, 0.035, 0.485, 0.415, 2, 2, 0), (-2.182, 0.035, 0.485, 0.415, 2, 2, 0)], MAT["dark"], root, n_around=16)


def build_wheel(root, name, x, side, tw, front):
    y = (HALF_TRACK_F if front else HALF_TRACK_R) * side
    c = (x, y, TYRE_R)
    hw, sw = tw / 2, TYRE_R - RIM_R
    # 타이어 단면: 림 → 볼록한 옆면 → 둥근 어깨 → 트레드 (근사)
    prof = [(RIM_R + 0.004, -hw * 0.86)]
    for k in range(1, 7):
        t = k / 7
        prof.append((RIM_R + sw * t, -hw * (0.86 + 0.14 * math.sin(math.pi * t * 0.85))))
    for k in range(5):
        t = math.pi / 2 * k / 4
        prof.append((TYRE_R - 0.03 + 0.03 * math.sin(t), -hw + 0.03 * (1 - math.cos(t))))
    tread = [(TYRE_R, -hw + 0.03 + (2 * hw - 0.06) * k / 6) for k in range(1, 6)]
    prof += tread
    prof += [(r, -yy) for r, yy in reversed(prof[: 7 + 5])]
    lathe(f"HQ_Tyre_{name}", prof, c, 64, MAT["tyre"], root, 1)
    # 옆면 컴파운드 띠 (바깥쪽)
    yo = side * (hw * 0.995)
    lathe(f"HQ_TyreBand_{name}", [(RIM_R + sw * 0.52, hw * 0.992), (RIM_R + sw * 0.62, hw * 0.985)], c, 64, MAT["band"], root, side)
    # 림 + 휠 커버 (2022~ 규정의 덮개, 근사)
    lathe(f"HQ_Rim_{name}", [(RIM_R + 0.006, -hw * 0.86), (RIM_R, -hw * 0.80), (RIM_R - 0.01, hw * 0.80), (RIM_R + 0.006, hw * 0.86)], c, 48, MAT["rim"], root, 1)
    lathe(f"HQ_WheelCover_{name}", [(RIM_R - 0.005, hw * 0.84), (0.16, hw * 0.80), (0.06, hw * 0.76), (0.0, hw * 0.75)], c, 48, MAT["carbon"], root, side)
    lathe(f"HQ_WheelNut_{name}", [(0.045, hw * 0.75), (0.045, hw * 0.80), (0.03, hw * 0.83), (0.0, hw * 0.83)], c, 6, MAT["metal"], root, side)
    # 브레이크 덕트 (바퀴 안쪽)
    yi = y - side * (hw + 0.06)
    subsurf(loft2(f"HQ_BrakeDuct_{name}", [(x + 0.18, 0.05, TYRE_R + 0.12, TYRE_R - 0.12, 3, 3, yi), (x - 0.12, 0.07, TYRE_R + 0.16, TYRE_R - 0.15, 3, 3, yi)], MAT["carbon"], root, n_around=16), 1)
    # 서스펜션 (위·아래 위시본 + 푸시/풀로드 + 스티어링/토 링크), 가로 단면 근사로 납작한 관
    yb = 0.22 * side if front else 0.20 * side
    ya = y - side * (hw + 0.08)
    zl, zu = 0.20, 0.50 if front else 0.46
    for zz, nm2 in ((zl, "Lower"), (zu, "Upper")):
        tube(f"HQ_{nm2}A_{name}_F", [(x + 0.22, yb, zz + (0.12 if front else 0.0)), (x + 0.02, ya, zz)], 0.016, MAT["carbon"], root, 8)
        tube(f"HQ_{nm2}A_{name}_R", [(x - 0.25, yb, zz + (0.12 if front else 0.0)), (x - 0.02, ya, zz)], 0.016, MAT["carbon"], root, 8)
    tube(f"HQ_Pushrod_{name}", [(x, ya + side * 0.02, zl + 0.02), (x - 0.12, yb, 0.58 if front else 0.42)], 0.014, MAT["carbon"], root, 8)
    tube(f"HQ_TrackRod_{name}", [(x + (0.10 if front else -0.12), yb, 0.36), (x + (0.08 if front else -0.10), ya, 0.33)], 0.012, MAT["carbon"], root, 8)


def build():
    reset_scene()
    make_materials()
    root = empty("Car_HQ")
    build_body(root)
    build_floor(root)
    build_front_wing(root)
    build_rear_wing(root)
    for name, x, side, tw, front in (("FL", XF, 1, TW_F, True), ("FR", XF, -1, TW_F, True), ("RL", XR, 1, TW_R, False), ("RR", XR, -1, TW_R, False)):
        build_wheel(root, name, x, side, tw, front)
    # 크기 확인
    bpy.context.view_layer.update()
    lo = mathutils.Vector((1e9,) * 3)
    hi = -lo
    dg = bpy.context.evaluated_depsgraph_get()
    for o in bpy.data.objects:
        if o.type == "MESH":
            for c in o.evaluated_get(dg).bound_box:
                w = o.matrix_world @ mathutils.Vector(c)
                lo = mathutils.Vector(map(min, lo, w))
                hi = mathutils.Vector(map(max, hi, w))
    print(f"크기: 길이 {hi.x - lo.x:.2f} m, 폭 {hi.y - lo.y:.2f} m, 높이 {hi.z - lo.z:.2f} m")
    return root


def render(path, cam_loc, target, lens=50, samples=64):
    sc = bpy.context.scene
    cam = bpy.data.objects.get("HQ_Cam")
    if cam is None:
        cam = bpy.data.objects.new("HQ_Cam", bpy.data.cameras.new("HQ_Cam"))
        sc.collection.objects.link(cam)
    cam.data.lens = lens
    cam.location = cam_loc
    d = mathutils.Vector(target) - mathutils.Vector(cam_loc)
    cam.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()
    sc.camera = cam
    sc.cycles.samples = samples
    sc.render.filepath = str(path)
    bpy.ops.render.render(write_still=True)


def setup_render():
    sc = bpy.context.scene
    sc.render.engine = "CYCLES"
    sc.cycles.device = "CPU"
    sc.cycles.use_denoising = True
    sc.render.resolution_x, sc.render.resolution_y = 1280, 720
    sc.render.resolution_percentage = int(os.environ.get("SCALE", "100"))
    sc.render.image_settings.file_format = "JPEG"
    sc.render.image_settings.quality = 88
    sc.view_settings.view_transform = "AgX"
    w = bpy.data.worlds.new("HQ_World")
    sc.world = w
    w.use_nodes = True
    hdr = next(iter((PH / "hdri").glob("*.hdr")), None) if PH.exists() else None
    bg = w.node_tree.nodes["Background"]
    if hdr:
        env = w.node_tree.nodes.new("ShaderNodeTexEnvironment")
        env.image = bpy.data.images.load(str(hdr))
        w.node_tree.links.new(env.outputs["Color"], bg.inputs["Color"])
    else:
        bg.inputs["Color"].default_value = (0.6, 0.7, 0.8, 1)
    # 바닥: 무광 회색 아스팔트 느낌 (가정값)
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=1, y_segments=1, size=30)
    mesh_object("HQ_Ground", bm, pbsdf("HQ_GroundMat", (0.08, 0.08, 0.085), 0.8))


if __name__ == "__main__":
    build()
    OUT_GLB.parent.mkdir(parents=True, exist_ok=True)
    export_glb(str(OUT_GLB))
    print("저장:", OUT_GLB, f"{OUT_GLB.stat().st_size / 1e6:.1f} MB")
    if os.environ.get("RENDER"):
        setup_render()
        s = int(os.environ.get("SAMPLES", "64"))
        render(IMG / "carhq_front34.jpg", (5.2, 3.6, 1.5), (0.2, 0, 0.35), 45, s)
        render(IMG / "carhq_rear34.jpg", (-5.4, -3.4, 1.7), (-0.4, 0, 0.4), 45, s)
        render(IMG / "carhq_side.jpg", (0, -8.5, 0.6), (0, 0, 0.45), 50, s)
        render(IMG / "carhq_top.jpg", (0.01, 0, 9.5), (0, 0, 0), 45, s)
    OUT_BLEND.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(OUT_BLEND))
    finish()
