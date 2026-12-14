"""
고디테일 차(build_car_hq.py) → 웹용 경량 GLB 내보내기
=====================================================

build_car_hq.py 에서 EXPORT=web 로 실행하면 1~3 단계(차체·공력·바퀴·헬멧)만 만든 뒤 이 모듈이
  1. 렌더 전용 디테일을 빼고 (브레이크 디스크 구멍 180개, 타이어 금형 선, 티어오프 핀, 드라이버 몸·벨트·시트 등)
  2. Subsurf 를 낮추고(기본 0단계) Bevel 을 1단계로 줄여 모디파이어를 적용하고
  3. 좌표를 웹 모델(build_car.py) 기준으로 돌리고
       HQ : X = 옆(+X = 왼쪽), 앞 = −Y      →     웹 Blender : 앞 = +X, +Y = 왼쪽
       (x, y, z) → (−y, x, z)   (Z 축 +90° 회전, 오른손 좌표 유지)
     glTF 내보내기에서 다시 Blender (x, y, z) → Three.js (x, z, −y) 가 적용된다 (기존 규칙 그대로)
  4. 기존 public/models/car.glb 와 같은 이름·계층·extras(role, axis, sign, colorZone …)로 다시 묶어
  5. tools/blender/web/car_hq_web.glb 로 저장한다.  public/models/car.glb 는 건드리지 않는다.

extras·색 구역·기준 차고·바퀴 반지름·힘 부착점 위치는 build_car.py 의 값을 그대로 가져다 쓴다 (한 곳에서 관리).

예산 (프로젝트용 가정값, 외부 표준 아님): GLB 8 MB 이하, 삼각형 250,000 개 이하.
"""

import math
import os
from pathlib import Path

import bmesh
import bpy
from mathutils import Matrix, Vector

from build_car import COLOR_ZONES as WEB_COLOR_ZONES  # noqa: F401  (문서용: 같은 구역 이름을 쓴다)
from build_car import REF_RIDE_HEIGHT, ROT, TYRE_R
from common import empty, export_glb, material

ROOT = Path(__file__).resolve().parents[2]
OUT_WEB = ROOT / "tools" / "blender" / "web" / "car_hq_web.glb"

# 예산 (가정값)
BUDGET_MB = 8.0
BUDGET_TRIS = 250_000
WEB_SUBSURF = int(os.environ.get("WEB_SUBSURF", "0"))  # 웹용 Subsurf 단계 (가정값: 0 = 끔)

# 웹에서 뺄 부품 (이름 앞부분) — 렌더에서만 보이는 작은 디테일
EXCLUDE = (
    "Brake_Disc_Holes_",  # 구멍 플러그 180개 × 4
    "Tyre_Mold_Line_",  # 1.5 mm 금형 선
    "Visor_TearOff_Pins",
    "Steering_OLED",
    "Safety_Belts_6pt",
    "Driver_",  # 몸통·팔·장갑·어깨 패드 (헬멧만 남김)
    "HANS_Device",
    "Bucket_Seat",
)

# HQ 재질 → (웹 재질 이름, 색 구역, 색, 거칠기, 금속성). 같은 구역 = 같은 재질 하나 (색 바꾸기 UI 규칙)
# 색은 HQ 기본 재질(make_base_materials)의 선형 값을 sRGB 로 근사해 적은 값
WEB_MATS = {
    "body": ("Body_Paint", "#1b2f52", 0.3, 0.6),  # 메탈릭 네이비 (가상 리버리)
    "accent": ("Accent_Silver", "#e2e3e6", 0.25, 0.9),
    "flap": ("Flap_Red", "#dc1b2c", 0.3, 0.0),
    "carbon": ("Carbon", "#202024", 0.4, 0.1),
    "helmet": ("Helmet", "#f6f6f4", 0.2, 0.0),
    "rim": ("Rim", "#5e5f63", 0.35, 0.9),
    "tyre": ("Tyre", "#303030", 0.8, 0.0),
    "tyreBand": ("Tyre_Band", "#e01f1f", 0.6, 0.0),
}
FIXED_MATS = {  # 색 고정 부품: 여러 재질 허용
    "Inlet_Dark": ("#0b0b0b", 0.9, 0.0),
    "Exhaust_Metal": ("#cbc3b9", 0.3, 1.0),
    "Mirror_Glass": ("#f2f2f2", 0.05, 1.0),
    "Rain_Light": ("#ff3f28", 0.4, 0.0),
    "Brake": ("#45413c", 0.6, 0.0),
    "Caliper": ("#e0cb5a", 0.3, 0.8),
    "Nut": ("#e75a3e", 0.25, 1.0),
    "Visor": ("#3e3e44", 0.05, 1.0),
}
HQ_MAT = {
    "MAT_Body_Paint": "body",
    "MAT_Accent": "accent",
    "MAT_Livery_Silver": "accent",
    "MAT_Flap": "flap",
    "MAT_Livery_Red": "flap",  # HQ 에서 플랩과 같은 빨강 → 같은 구역으로 묶음
    "MAT_Carbon_F1": "carbon",
    "MAT_Seat": "carbon",
    "MAT_Helmet_Paint": "helmet",
    "MAT_Suit": "fixed:Inlet_Dark",
    "MAT_Rim_Magnesium": "rim",
    "MAT_Tyre_Rubber": "tyre",
    "MAT_Tyre_Soft_Red": "tyreBand",
    "MAT_Inlet_Black": "fixed:Inlet_Dark",
    "MAT_Exhaust_Titanium": "fixed:Exhaust_Metal",
    "MAT_Mirror_Glass": "fixed:Mirror_Glass",
    "MAT_RainLight": "fixed:Rain_Light",
    "MAT_OLED": "fixed:Inlet_Dark",
    "MAT_Brake_Carbon": "fixed:Brake",
    "MAT_Caliper": "fixed:Caliper",
    "MAT_Nut_Anodized": "fixed:Nut",
    "MAT_Visor_Iridium": "fixed:Visor",
    "MAT_Belt": "fixed:Inlet_Dark",
}

# 바퀴와 함께 도는 부품 (축별 한 오브젝트에 좌우가 함께 있음 → 좌우로 나눔)
SPIN = ("Tyre_", "Tyre_Soft_Band_", "Rim_Barrel_", "Wheel_Spokes_", "Wheel_Hub_", "CenterLock_Nut_", "Brake_Disc_")

# 좌우 한 오브젝트(Mirror)인 부품 중 웹 모델에서 _L/_R 로 나뉘어 있던 것: HQ 이름 → 웹 이름
SPLIT_LR = {
    "FW_Endplate": "FrontWing_Endplate",
    "RW_Endplate": "RearWing_Endplate",
    "RW_SwanNeck_Pylon": "RearWing_Pylon",
    "Sidepod": "Sidepod",
    "Mirror_Housing": "Mirror",
    "Mirror_Stalk": "Mirror_Stalk",
    "Mirror_Glass": "Mirror_Glass",
}
# 이름만 바꾸는 부품: HQ 이름 → 웹 이름 (기존 car.glb 이름과 맞춤)
RENAME = {
    "FW_Mainplane": "FrontWing_Main",
    "FW_Element_1": "FrontWing_Flap1",
    "RW_Mainplane": "RearWing_Main",
    "RW_DRS_Flap": "RearWing_Flap",
    "RW_DRS_Actuator_Pod": "RearWing_Actuator",
    "Halo": "Halo_Ring",
    "Airbox": "Engine_Cover",
    "Helmet_Shell": "Helmet",
    "Rain_Light": "Rain_Light",
    "Exhaust_Pipe": "Exhaust",
}
# 디퓨저: Venturi_Floor 에서 이 X(웹 좌표, m) 보다 뒤쪽 면을 Diffuser_Ramp 로 떼어 회전시킨다.
# 값은 바닥 아랫면이 올라가기 시작하는 지점을 형상에서 찾아 정한다 (find_diffuser_start)


# ───────────────────────── 메시 도구 ─────────────────────────
def to_web(v):
    return Vector((-v.y, v.x, v.z))


def bake(o):
    """모디파이어(낮춘 Subsurf·Bevel)를 적용한 새 메시를 만들고, 좌표를 웹 기준으로 돌린다"""
    for m in o.modifiers:
        if m.type == "SUBSURF":
            m.levels = WEB_SUBSURF
            m.render_levels = WEB_SUBSURF
        elif m.type == "BEVEL":
            m.segments = 1
    dg = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(o.evaluated_get(dg))
    rot = Matrix.Rotation(math.pi / 2, 4, "Z")
    me.transform(rot @ o.matrix_world)
    o.modifiers.clear()
    old = o.data
    o.data = me
    o.matrix_world = Matrix.Identity(4)
    if old.users == 0:
        bpy.data.meshes.remove(old)
    return o


def piece(src, name, keep_face):
    """src 메시에서 keep_face(face) 가 참인 면만 남긴 새 오브젝트 (없으면 None)"""
    bm = bmesh.new()
    bm.from_mesh(src.data)
    kill = [f for f in bm.faces if not keep_face(f)]
    if len(kill) == len(bm.faces):
        bm.free()
        return None
    bmesh.ops.delete(bm, geom=kill, context="FACES")
    loose = [v for v in bm.verts if not v.link_faces]
    bmesh.ops.delete(bm, geom=loose, context="VERTS")
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for m in src.data.materials:
        me.materials.append(m)
    o = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(o)
    return o


def split_by_material(o):
    """여러 재질이 있는 메시를 재질별 오브젝트로 나눈다 (구역마다 재질 하나 규칙). 첫 조각이 원래 이름"""
    mats = o.data.materials
    used = sorted({p.material_index for p in o.data.polygons})
    if len(used) <= 1:
        return [o]
    out = []
    base = o.name
    for k, mi in enumerate(used):
        nm = base if k == 0 else f"{base}_{mats[mi].name.replace('MAT_', '')}"
        p = piece(o, nm + ("_tmp" if k == 0 else ""), lambda f, mi=mi: f.material_index == mi)
        if p:
            out.append(p)
    bpy.data.objects.remove(o)
    out[0].name = base
    out[0].data.name = base
    return out


def side_pieces(o, base):
    """좌우가 함께 있는 메시를 면 중심의 Y(웹, +Y = 왼쪽) 부호로 나눈다"""
    left = piece(o, f"{base}_L", lambda f: f.calc_center_median().y >= 0)
    right = piece(o, f"{base}_R", lambda f: f.calc_center_median().y < 0)
    bpy.data.objects.remove(o)
    return [p for p in (left, right) if p]


def set_zone_material(o, cache):
    """오브젝트의 (하나뿐인) HQ 재질을 웹 재질로 바꾸고 colorZone 을 적는다"""
    used = {p.material_index for p in o.data.polygons}
    hq = o.data.materials[used.pop() if used else 0].name
    key = HQ_MAT.get(hq, "fixed:Inlet_Dark")
    if key.startswith("fixed:"):
        nm = key.split(":")[1]
        zone = "fixed"
        if nm not in cache:
            c, r, m = FIXED_MATS[nm]
            cache[nm] = material(nm, c, r, m)
        mat = cache[nm]
    else:
        zone = key
        nm, c, r, m = WEB_MATS[zone]
        if nm not in cache:
            cache[nm] = material(nm, c, r, m)
        mat = cache[nm]
    o.data.materials.clear()
    o.data.materials.append(mat)
    for p in o.data.polygons:
        p.material_index = 0
        p.use_smooth = True
    o["colorZone"] = zone


def parent_keep(o, parent):
    w = o.matrix_world.copy()
    o.parent = parent
    o.matrix_parent_inverse = Matrix.Identity(4)
    o.matrix_world = w


def recentre(o, origin):
    """메시 꼭짓점을 origin 기준 좌표로 옮기고 오브젝트를 origin 에 둔다 (세계 위치는 그대로)"""
    o.data.transform(Matrix.Translation(-origin))
    o.matrix_world = Matrix.Translation(origin)


def find_diffuser_start(floor, rise=0.06):
    """디퓨저 시작 X: 터널 천장(X 단면별 최고 Z)이 가장 낮은 천장보다 rise(가정값 6 cm) 이상 높은 구간이
    뒤끝부터 끊기지 않고 이어지는 앞쪽 경계. HQ 바닥의 아랫면 플랭크는 평평하므로 천장 높이로 찾는다."""
    pts = [v.co for v in floor.data.vertices]
    xs = sorted(p.x for p in pts)
    x0, x1 = xs[0], xs[-1]
    bins = 30
    dx = (x1 - x0) / bins
    top = []
    for i in range(bins):
        a = x0 + dx * i
        zs = [p.z for p in pts if a <= p.x < a + dx]
        top.append((a, max(zs) if zs else None))
    roof = min(z for _, z in top if z is not None)
    start = x0
    for a, z in top:  # 뒤(작은 X)에서 앞으로
        if z is None or z > roof + rise:
            start = a + dx
        else:
            break
    return start


# 플랩 자세·엔드플레이트 (가정값)
#   HQ_FLAP_DEG : HQ 렌더 모델의 플랩 모양 = 기준 셋업(DEFAULT_SETUP, 프런트·리어 8°) 자세로 본다.
#                 웹 모델의 회전 0° 는 그보다 8° 내린 자세 → 슬라이더 값은 기존처럼 1:1 (rotation = sign × 각도).
#   MAX_DEG     : 셋업 슬라이더 최대 각도 (setupRanges.ts 의 윙 범위 0~20°)
#   EP_MARGIN   : 플랩이 지나는 영역과 엔드플레이트 윗변·가장자리 사이 여유 5 mm
HQ_FLAP_DEG = 8.0
MAX_DEG = 20.0
EP_MARGIN = 0.005


def rot_about_pivot(deg, pivot):
    """셋업 각도 deg 만큼 플랩을 돌리는 변환 (Blender 좌표). glTF 에서 Three.js rotation.z = −각도 와 같은 방향:
    Three.js Z = Blender −Y 이므로 Blender +Y 축으로 +각도 회전 (앞전 아래·뒤끝 위)"""
    return Matrix.Translation(pivot) @ Matrix.Rotation(math.radians(deg), 4, "Y") @ Matrix.Translation(-pivot)


def sweep_pts(pts, pivot):
    """0~MAX_DEG (1° 간격) 회전한 점들"""
    out = []
    for k in range(0, int(MAX_DEG) + 1):
        m = rot_about_pivot(float(k), pivot)
        out += [m @ p for p in pts]
    return out


def fit_flaps(flaps, pivot, endplates):
    """웹 모델에서 셋업 0~20° 동안 플랩이 엔드플레이트 밖으로 보이지 않게 맞춘다 (HQ 렌더 모델은 그대로).
    1) 플랩 형상을 −HQ_FLAP_DEG 돌려 0° 자세로 만든다 (→ 8° = HQ 렌더 모양).
    2) 윗변 올리기: 플랩 전체가 0~MAX_DEG 동안 닿는 가장 높은 Z + EP_MARGIN 까지
       엔드플레이트 위쪽 2 cm 안의 꼭짓점을 올린다 (모자랄 때만).
    3) 뒤·앞 가장자리 늘리기: 플랩 끝(옆 10 mm 안)이 지나는 X 범위가 엔드플레이트 윗부분보다 넓으면
       그 높이 띠의 가장자리 꼭짓점을 X 방향으로 늘린다 (리어: 엔드플레이트 뒤 위쪽 홈 위로 플랩이 약 10 cm 나와 있음).
    4) 플랩 끝 다듬기: HQ 엔드플레이트는 약 4 mm 두께의 휜 판이라 플랩 끝이 판을 1~6 mm 뚫고 나온다.
       각 끝 꼭짓점을 0~MAX_DEG 동안 지나는 위치에서 판 안쪽 면까지의 거리(광선)로 재서, 안쪽 면 − 1 mm 로 줄인다."""
    from mathutils.bvhtree import BVHTree

    m0 = rot_about_pivot(-HQ_FLAP_DEG, pivot)
    for o in flaps:
        o.data.transform(m0)
        o.data.update()
    allp = sweep_pts([v.co.copy() for o in flaps for v in o.data.vertices], pivot)
    z_top = max(p.z for p in allp) + EP_MARGIN
    for e in endplates:
        side = 1 if sum(v.co.y for v in e.data.vertices) > 0 else -1
        vs = e.data.vertices
        y_in = min(abs(v.co.y) for v in vs)
        zt0 = max(v.co.z for v in vs)
        # 2) 윗변
        if z_top > zt0:
            for v in vs:
                if v.co.z > zt0 - 0.02:
                    v.co.z += z_top - zt0
        zt = max(v.co.z for v in vs)
        # 3) 가장자리: 플랩 끝이 지나는 영역의 X 범위
        tips = sweep_pts([v.co.copy() for o in flaps for v in o.data.vertices if side * v.co.y > y_in - 0.01], pivot)
        tz0 = min(p.z for p in tips)
        tx0, tx1 = min(p.x for p in tips) - EP_MARGIN, max(p.x for p in tips) + EP_MARGIN
        band = [v for v in vs if v.co.z >= tz0 - 0.01]
        bx0, bx1 = min(v.co.x for v in band), max(v.co.x for v in band)
        moved = 0
        for v in band:
            if tx0 < bx0 and v.co.x < bx0 + 0.03:
                v.co.x -= bx0 - tx0
                moved += 1
            if tx1 > bx1 and v.co.x > bx1 - 0.03:
                v.co.x += tx1 - bx1
                moved += 1
        e.data.update()
        print(f"[웹용] {e.name}: 윗변 {zt0:.3f} → {zt:.3f} m, 윗부분 X {bx0:.3f}~{bx1:.3f} → {min(bx0, tx0):.3f}~{max(bx1, tx1):.3f} m (꼭짓점 {moved}개 이동)")
        # 4) 플랩 끝 다듬기
        bvh = BVHTree.FromObject(e, bpy.context.evaluated_depsgraph_get())
        trimmed, worst = 0, 0.0
        for o in flaps:
            for v in o.data.vertices:
                if side * v.co.y <= y_in - 0.01:
                    continue
                limit = None
                for p in sweep_pts([v.co.copy()], pivot):
                    hit = bvh.ray_cast(Vector((p.x, 0.0, p.z)), Vector((0, side, 0)))
                    if hit[0] is not None:
                        d = abs(hit[0].y)
                        limit = d if limit is None else min(limit, d)
                if limit is None:
                    limit = y_in
                limit -= 0.001
                if side * v.co.y > limit:
                    worst = max(worst, side * v.co.y - limit)
                    v.co.y = side * limit
                    trimmed += 1
            o.data.update()
        print(f"[웹용]   플랩 끝 {trimmed}개 꼭짓점을 안쪽 면 − 1 mm 로 줄임 (최대 {worst * 1000:.1f} mm)")


# ───────────────────────── 내보내기 ─────────────────────────
def export_web():
    scene_objs = [o for o in bpy.data.objects if o.type == "MESH"]
    # 1) 렌더 전용 디테일 제거
    for o in scene_objs:
        if o.name.startswith(EXCLUDE):
            bpy.data.objects.remove(o)
    meshes = [o for o in bpy.data.objects if o.type == "MESH"]
    # 2) 모디파이어 적용 + 웹 좌표
    for o in meshes:
        bake(o)
        for c in list(o.users_collection):
            c.objects.unlink(o)
        bpy.context.scene.collection.objects.link(o)

    byname = {o.name: o for o in meshes}
    pieces = []  # (오브젝트, 부모 종류)

    # 3) 바퀴: 축별 오브젝트를 좌우로 나눠 Wheel_* 아래에 둔다
    wheels = {}
    for axle, tag in (("Front", "F"), ("Rear", "R")):
        tyre = byname[f"Tyre_{axle}"]
        vs = [v.co for v in tyre.data.vertices]
        xc = sum(v.x for v in vs) / len(vs)
        yc = max(abs(v.y) for v in vs)  # 바깥 옆면
        half_w = (max(v.y for v in vs if v.y > 0) - min(v.y for v in vs if v.y > 0)) / 2
        ycent = yc - half_w
        for side, s in (("L", 1), ("R", -1)):
            wheels[tag + side] = (Vector((xc, s * ycent, TYRE_R)), [])
        for pre in SPIN:
            o = byname.pop(pre + axle, None)
            if o is None:
                continue
            wname = {
                "Tyre_": "Tyre", "Tyre_Soft_Band_": "TyreBand", "Rim_Barrel_": "Rim", "Wheel_Spokes_": "Rim_Spokes",
                "Wheel_Hub_": "Rim_Hub", "CenterLock_Nut_": "Wheel_Nut", "Brake_Disc_": "Brake_Disc",
            }[pre]
            for p in side_pieces(o, f"{wname}_{tag}"):
                side = p.name[-1]
                p.name = f"{wname}_{tag}{side}"
                wheels[tag + side][1].append(p)
        # 돌지 않는 부품(캘리퍼·덕트)은 Chassis 에 붙인다 (기존 모델과 같음)
        for pre, wn in (("Brake_Caliper_", "Brake_Caliper"), ("Brake_Duct_", "BrakeDuct")):
            o = byname.pop(pre + axle, None)
            if o:
                for p in side_pieces(o, f"{wn}_{tag}"):
                    p.name = f"{wn}_{tag}{p.name[-1]}"
                    pieces.append(p)

    # 3b) 리어 윙 스완넥 기둥: HQ 형상은 기둥 아래끝(0.419 m)이 충돌 구조물 윗면(0.390 m)에서 약 3 cm 떠 있다.
    #     기둥 아래쪽 1 cm 안의 꼭짓점을 충돌 구조물 윗면 − 2 mm 까지 내려 붙인다 (2 mm 겹침은 가정값)
    pyl, crash = byname.get("RW_SwanNeck_Pylon"), byname.get("Crash_Structure")
    if pyl and crash:
        px = [v.co.x for v in pyl.data.vertices]
        zc = max(v.co.z for v in crash.data.vertices if min(px) - 0.02 <= v.co.x <= max(px) + 0.02)
        zb = min(v.co.z for v in pyl.data.vertices)
        if zb > zc - 0.002:
            for v in pyl.data.vertices:
                if v.co.z < zb + 0.01:
                    v.co.z = zc - 0.002
            pyl.data.update()
        print(f"[웹용] 스완넥 기둥 아래끝 {zb:.3f} → {min(zb, zc - 0.002):.3f} m (충돌 구조물 윗면 {zc:.3f} m)")

    # 4) 디퓨저: 바닥 뒤쪽을 떼어 회전 부품으로
    floor = byname.pop("Venturi_Floor")
    x_diff = find_diffuser_start(floor)
    ramp = piece(floor, "Diffuser_Ramp", lambda f: f.calc_center_median().x < x_diff)
    rest = piece(floor, "Floor", lambda f: f.calc_center_median().x >= x_diff)
    bpy.data.objects.remove(floor)
    zr = min(v.co.z for v in ramp.data.vertices)

    # 5) 프런트 윙 플랩: 1번 요소 = Flap1, 2·3번 요소를 합쳐 Flap2 (기존 모델처럼 같은 회전축에 묶음)
    e2, e3 = byname.pop("FW_Element_2"), byname.pop("FW_Element_3")
    bm = bmesh.new()
    bm.from_mesh(e2.data)
    bm.from_mesh(e3.data)
    me = bpy.data.meshes.new("FrontWing_Flap2")
    bm.to_mesh(me)
    bm.free()
    for m in e2.data.materials:
        me.materials.append(m)
    f2 = bpy.data.objects.new("FrontWing_Flap2", me)
    bpy.context.scene.collection.objects.link(f2)
    bpy.data.objects.remove(e2)
    bpy.data.objects.remove(e3)

    # 6) 이름 바꾸기·좌우 나누기·나머지
    for name, o in list(byname.items()):
        if name in SPLIT_LR:
            pieces += side_pieces(o, SPLIT_LR[name])
        else:
            o.name = RENAME.get(name, name)
            o.data.name = o.name
            pieces.append(o)
    pieces += [rest, f2]

    # 7) 재질별로 나누고 웹 재질·colorZone 적용
    cache = {}
    final = []
    for o in pieces + [ramp] + [p for _, ps in wheels.values() for p in ps]:
        for p in split_by_material(o):
            set_zone_material(p, cache)
            final.append(p)

    # 8) 계층: Car → Chassis(차고) → 회전축·부품·부착점, Car → Wheel_*
    car = empty("Car", extras={"role": "carRoot", "note": "가상 디자인 (고디테일 차의 웹용 경량판). 원점 = 앞·뒤 차축 가운데의 지면"})
    ch = empty("Chassis", (0, 0, REF_RIDE_HEIGHT), car, {"role": "rideHeight", "axis": "y", "refRideHeight_m": REF_RIDE_HEIGHT})
    bpy.context.view_layer.update()

    def leading_edge(o):
        v = max(o.data.vertices, key=lambda v: v.co.x)
        return v.co.copy()

    fl1 = bpy.data.objects["FrontWing_Flap1"]
    le_f = leading_edge(fl1)
    fw = empty("FrontWing_Flap_Pivot", (le_f.x, 0, le_f.z - REF_RIDE_HEIGHT), ch, {"role": "frontWing", **ROT, "note": "플랩 앞전이 회전축"})
    rf = bpy.data.objects["RearWing_Flap"]
    le_r = leading_edge(rf)
    rw = empty("RearWing_Flap_Pivot", (le_r.x, 0, le_r.z - REF_RIDE_HEIGHT), ch, {"role": "rearWing", **ROT, "note": "플랩 앞전이 회전축"})
    # 플랩 0° 자세와 엔드플레이트 높이 (최대 셋업 각도에서 플랩이 엔드플레이트 위로 튀어나오지 않게)
    flaps_f = [o for o in final if o.name.startswith(("FrontWing_Flap1", "FrontWing_Flap2"))]
    flaps_r = [o for o in final if o.name.startswith("RearWing_Flap")]
    fit_flaps(flaps_f, le_f, [o for o in final if o.name.startswith("FrontWing_Endplate_")])
    fit_flaps(flaps_r, le_r, [o for o in final if o.name.startswith("RearWing_Endplate_")])
    df = empty("Diffuser_Pivot", (x_diff, 0, zr - REF_RIDE_HEIGHT), ch, {"role": "diffuser", **ROT, "note": "+ = 뒤끝이 위로 (확장각)"})
    # 힘 부착점: 기존 car.glb 와 같은 위치·값 (build_car.py 와 동일)
    empty("Anchor_Floor", (-0.6, 0, 0.0), ch, {"role": "anchor", "part": "floor"})
    empty("Anchor_FrontWing", (2.80, 0, 0.12), ch, {"role": "anchor", "part": "frontWing"})
    empty("Anchor_RearWing", (-2.25, 0, 0.88), ch, {"role": "anchor", "part": "rearWing"})
    empty("Anchor_CoG", (0.0, 0, 0.30), ch, {"role": "anchor", "part": "centerOfGravity"})
    bpy.context.view_layer.update()

    import re

    spin_re = re.compile(r"^(Tyre|TyreBand|Rim|Rim_Spokes|Rim_Hub|Wheel_Nut|Brake_Disc)_(FL|FR|RL|RR)(_.*)?$")
    wheel_obj = {}
    for key, (ctr, _) in wheels.items():
        wheel_obj[key] = empty(f"Wheel_{key}", ctr, car, {"role": "wheel", "axis": "z", "radius_m": TYRE_R})
    bpy.context.view_layer.update()
    for p in final:
        m = spin_re.match(p.name)
        if m:
            recentre(p, wheels[m.group(2)][0])
            parent_keep(p, wheel_obj[m.group(2)])
    for p in final:
        if p.parent is not None:
            continue
        if p.name.startswith(("FrontWing_Flap1", "FrontWing_Flap2")):
            parent_keep(p, fw)
        elif p.name.startswith("RearWing_Flap"):
            parent_keep(p, rw)
        elif p.name.startswith("Diffuser_Ramp"):
            parent_keep(p, df)
        else:
            parent_keep(p, ch)

    # 9) 정리: 차 계층 밖의 물체(컬렉션·남은 빈 물체)는 지운다
    keep = set()

    def walk(o):
        keep.add(o.name)
        for c in o.children:
            walk(c)

    walk(car)
    for o in list(bpy.data.objects):
        if o.name not in keep:
            bpy.data.objects.remove(o)
    for c in list(bpy.data.collections):
        bpy.data.collections.remove(c)

    tris = 0
    for o in bpy.data.objects:
        if o.type == "MESH":
            o.data.calc_loop_triangles()
            tris += len(o.data.loop_triangles)
    OUT_WEB.parent.mkdir(parents=True, exist_ok=True)
    export_glb(str(OUT_WEB))
    mb = OUT_WEB.stat().st_size / 1024 / 1024
    n_mesh = sum(1 for o in bpy.data.objects if o.type == "MESH")
    print(f"[웹용] 저장: {OUT_WEB}")
    print(f"[웹용] 크기 {mb:.2f} MB (예산 {BUDGET_MB} MB, 가정값) · 삼각형 {tris:,} 개 (예산 {BUDGET_TRIS:,}, 가정값) · 메시 {n_mesh} 개")
    print(f"[웹용] 디퓨저 회전축 X = {x_diff:.3f} m, Subsurf {WEB_SUBSURF} 단계")
    return tris, mb
