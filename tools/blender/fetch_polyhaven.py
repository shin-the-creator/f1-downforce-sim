"""
Poly Haven (https://polyhaven.com) 실사 에셋 내려받기 — 모두 CC0 (출처 표시 의무 없음, 그래도 README 에 적어 둠)

  python tools/blender/fetch_polyhaven.py

tools/blender/_polyhaven/ 에 저장한다 (git 에는 올리지 않음: 용량이 크고, 다시 받을 수 있으므로).
  textures/<id>/  : 2K PBR 질감 (색 Diffuse, 노멀 nor_gl, 거칠기 Rough)
  hdri/<id>.hdr   : 2K 야외 HDRI (하늘 조명)
  models/<id>/    : 2K glTF 모델 (+ 질감 파일)
"""

import json
import sys
import urllib.request
from pathlib import Path

OUT = Path(__file__).resolve().parent / "_polyhaven"
API = "https://api.polyhaven.com"
UA = {"User-Agent": "f1-downforce-sim asset fetch"}

# 용도 → Poly Haven 질감 이름
TEXTURES = [
    "asphalt_track",  # 레이스 트랙 아스팔트
    "grass_ground",  # 잔디 (Poly Haven 에 짧게 깎은 잔디가 없어 가장 가까운 것 + 렌더에서 초록 틴트)
    "floor_pebbles_01",  # 자갈밭 (밝은 베이지 자갈 — 서킷 그래블 트랩과 비슷)
    "concrete_wall_004",  # 방호벽·터널 콘크리트
    "concrete_pavement",  # 런오프·시가지 바닥
    "clay_roof_tiles",  # 모나코 지붕
]
HDRIS = ["kloofendal_48d_partly_cloudy_puresky"]  # 맑고 구름 조금 낀 낮 하늘
MODELS = [
    "boulder_01", "rock_moss_set_01", "namaqualand_boulder_02",  # 바위
    "shrub_01", "shrub_02", "shrub_04", "grass_medium_01", "fern_02",  # 풀·덤불
    "fir_tree_01", "tree_small_02",  # 나무 (pine_tree_01 은 1 GB 라 뺌)
    "street_lamp_01", "concrete_road_barrier", "old_tyre", "modular_chainlink_fence",  # 소품
]


def get(url: str) -> bytes:
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=120) as r:
        return r.read()


def save(url: str, path: Path) -> None:
    if path.exists() and path.stat().st_size > 0:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(get(url))
    print(f"  {path.relative_to(OUT)} ({path.stat().st_size / 1e6:.1f} MB)")


def files(asset_id: str) -> dict:
    return json.loads(get(f"{API}/files/{asset_id}"))


def fetch_texture(tid: str) -> None:
    f = files(tid)
    for key, name in (("Diffuse", "diff"), ("nor_gl", "nor"), ("Rough", "rough")):
        if key in f:
            save(f[key]["2k"]["jpg"]["url"], OUT / "textures" / tid / f"{name}.jpg")


def fetch_hdri(hid: str) -> None:
    save(files(hid)["hdri"]["2k"]["hdr"]["url"], OUT / "hdri" / f"{hid}.hdr")


def fetch_model(mid: str) -> None:
    g = files(mid)["gltf"]["2k"]["gltf"]
    base = OUT / "models" / mid
    save(g["url"], base / Path(g["url"]).name)
    for rel, info in g.get("include", {}).items():
        save(info["url"], base / rel)


if __name__ == "__main__":
    for t in TEXTURES:
        print("질감", t)
        fetch_texture(t)
    for h in HDRIS:
        print("HDRI", h)
        fetch_hdri(h)
    for m in MODELS:
        print("모델", m)
        try:
            fetch_model(m)
        except Exception as e:  # 한 모델이 실패해도 나머지는 계속
            print("  실패:", e, file=sys.stderr)
