"""떠 있는 부품을 붙어야 할 면에 붙인다 (build_car_hq.py 에서 remap_2026() 바로 뒤에 실행).

부품 위치를 고정값으로 정한 뒤 차체를 remap_2026() 으로 줄이거나 옮기면서 생긴 틈을 메운다.
렌더용·웹용 모두 이 단계를 거치므로 둘 다 고쳐진다.
좌표: x = 옆(+x 왼쪽, Mirror 로 오른쪽 생성), y = 앞뒤(앞 = -y), z = 위.

- snap: 덩어리(이어진 정점 묶음)마다 대상 표면까지 가장 가까운 방향으로 옮겨 EMBED 만큼 묻는다
- 빔 윙: 가운데 충돌 구조물 쪽으로 위아래·앞뒤로만 옮긴다 (좌우 대칭 유지)
- 스티어링 휠: 가로대와 대시까지 이어지는 스티어링 축을 새로 만든다
- 정점 몇 개짜리 찌꺼기 조각을 지운다
"""
import bmesh
import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree

EMBED = 0.002  # 붙일 때 대상 표면 안으로 묻는 깊이 (가정값, 2 mm)
TINY = 4  # 이 정점 수 이하의 떨어진 조각은 찌꺼기로 보고 지움 (가정값)


def _obj(name):
    return bpy.data.objects.get(name)


def _bvh(names):
    """대상 오브젝트들(모디파이어 적용 후, 월드 좌표)을 하나의 BVH 로"""
    dg = bpy.context.evaluated_depsgraph_get()
    verts, polys = [], []
    for n in names:
        o = _obj(n)
        if not o:
            continue
        me = o.evaluated_get(dg).to_mesh()
        base = len(verts)
        verts += [o.matrix_world @ v.co for v in me.vertices]
        polys += [[base + i for i in p.vertices] for p in me.polygons]
        o.evaluated_get(dg).to_mesh_clear()
    return BVHTree.FromPolygons(verts, polys) if polys else None


def inside(tree, p):
    """광선 교차 횟수가 홀수면 안쪽 (면 방향에 의존하지 않음)"""
    d, n, q = Vector((0.5774, 0.5774, 0.5774)), 0, p.copy()
    for _ in range(64):
        hit = tree.ray_cast(q, d)
        if hit[0] is None:
            break
        n += 1
        q = hit[0] + d * 1e-5
    return n % 2 == 1


def gap(tree, pts, edges):
    """덩어리와 대상 사이 거리. 모서리가 대상을 관통하거나 정점이 대상 안에 있으면 0"""
    for a, b in edges:
        v = pts[b] - pts[a]
        if v.length > 1e-7 and tree.ray_cast(pts[a], v, v.length)[0] is not None:
            return 0.0, Vector()
    best = None
    for p in pts.values():
        hit = tree.find_nearest(p)
        if hit[0] is not None and (best is None or hit[3] < best[0]):
            best = (hit[3], hit[0] - p)
    if best and any(inside(tree, p) for p in list(pts.values())[:: max(1, len(pts) // 8)]):
        return 0.0, Vector()
    return best or (0.0, Vector())


def _components(me):
    bm = bmesh.new()
    bm.from_mesh(me)
    bm.verts.ensure_lookup_table()
    seen, comps = set(), []
    for v0 in bm.verts:
        if v0.index in seen:
            continue
        stack, comp = [v0], []
        seen.add(v0.index)
        while stack:
            v = stack.pop()
            comp.append(v.index)
            for e in v.link_edges:
                w = e.other_vert(v)
                if w.index not in seen:
                    seen.add(w.index)
                    stack.append(w)
        comps.append(comp)
    bm.free()
    return comps


def snap(name, targets, log, keep_x=False):
    """keep_x: 가운데(x=0)에서 Mirror 되는 부품은 옆으로 옮기면 가운데가 벌어지므로 y·z 로만 옮긴다"""
    o = _obj(name)
    tree = _bvh(targets)
    if not o or not tree:
        return
    mw, mi = o.matrix_world, o.matrix_world.inverted()
    vs = o.data.vertices
    for comp in _components(o.data):
        cs = set(comp)
        pts = {i: mw @ vs[i].co for i in comp}
        edges = [tuple(e.vertices) for e in o.data.edges if e.vertices[0] in cs]
        d, vec = gap(tree, pts, edges)
        if d <= EMBED:
            continue
        if keep_x:
            vec.x = 0.0
        move = vec.normalized() * (vec.length + EMBED)
        for i in comp:
            vs[i].co = mi @ (pts[i] + move)
        log.append(f"{name}: {d * 1000:.1f} mm 떨어져 있던 덩어리를 {move.length * 1000:.1f} mm 옮김")
    o.data.update()


def steering_column(log, loft, sweep_loops, ellipse2d):
    """휠 테두리 좌우를 잇는 가로대 + 가로대 가운데에서 대시까지 스티어링 축 (휠 가운데는 비어 있다)"""
    o, tree = _obj("Steering_Wheel"), _bvh(["Monocoque"])
    if not o or not tree:
        return
    vs = [o.matrix_world @ v.co for v in o.data.vertices]
    c = sum(vs, Vector()) / len(vs)
    xl, xr = min(v.x for v in vs), max(v.x for v in vs)
    loft("Steering_Crossbar", sweep_loops([(xl + 0.012, c.y, c.z), (xr - 0.012, c.y, c.z)], ellipse2d(0.012, 0.018, 10)),
         ["MAT_Carbon_F1"], cap0=True, cap1=True, bevel=0.0, mirror=False)
    hit = tree.ray_cast(c, Vector((0, -1, -0.35)).normalized())  # 앞쪽 아래 대시 방향
    if hit[0] is None:
        log.append("Steering_Wheel: 대시를 못 찾음")
        return
    end = hit[0] + (hit[0] - c).normalized() * 0.02
    loft("Steering_Column", sweep_loops([tuple(c), tuple(end)], ellipse2d(0.012, 0.012, 10)),
         ["MAT_Carbon_F1"], cap0=True, cap1=True, bevel=0.0, mirror=False)
    log.append(f"Steering_Column: 휠 가로대 가운데 → 대시 {(end - c).length * 1000:.0f} mm 축 추가")


def remove_tiny(log):
    for o in [o for o in bpy.data.objects if o.type == "MESH"]:
        comps = _components(o.data)
        tiny = [i for c in comps if len(c) <= TINY for i in c]
        if not tiny or len(tiny) == len(o.data.vertices):
            continue
        bm = bmesh.new()
        bm.from_mesh(o.data)
        bm.verts.ensure_lookup_table()
        bmesh.ops.delete(bm, geom=[bm.verts[i] for i in tiny], context="VERTS")
        bm.to_mesh(o.data)
        bm.free()
        log.append(f"{o.name}: 찌꺼기 정점 {len(tiny)}개 삭제")


def attach_all(loft, sweep_loops, ellipse2d):
    log = []
    remove_tiny(log)
    links = "Suspension_Links"
    snap(links, ["Monocoque", "Crash_Structure", "Gearbox"], log)
    snap("Uprights", [links], log)
    for t in ("FL", "FR", "RL", "RR"):
        snap(f"Brake_Caliper_{t}", ["Uprights"], log)
    for n in ("FW_DivePlane", "FW_DivePlane_Outer", "FW_DivePlane_Outer2"):
        snap(n, ["FW_Endplate"], log)
    snap("Floor_Edge_Wing", ["Venturi_Floor"], log)
    snap("Floor_VG_Fins", ["Venturi_Floor"], log)
    snap("Sidepod_Louvres", ["Sidepod"], log)
    snap("Cockpit_Rim", ["Monocoque"], log)  # 경로를 구멍 가장자리에 맞췄으므로 보통은 움직이지 않음
    # 빔 윙: 끝이 엔드플레이트까지 닿지 않는 높이라, 가운데 충돌 구조물·기둥 쪽으로 붙인다
    snap("Beam_Wing_Lower", ["Crash_Structure", "RW_SwanNeck_Pylon", "RW_Endplate"], log, keep_x=True)
    steering_column(log, loft, sweep_loops, ellipse2d)
    for line in log:
        print("[붙이기]", line)
