"""
질감(텍스처) 이미지 만들기 — 반복되는 작은 그림을 코드로 그린다 (사진 없음, 저작권 문제 없음)

모두 이음새 없이 반복(타일)되도록 그리고, 같은 시드로 매번 같은 그림이 나온다.
결과는 glb 안에 포함된다. 생성 위치: tools/blender/_tex/ (빌드 때마다 다시 만듦, 저장소에는 넣지 않음)
"""

import random
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

OUT = Path(__file__).resolve().parent / "_tex"


def _noise(size, seed, base, spread, blur=0.6):
    """기본색 주변으로 작은 알갱이(노이즈)를 뿌린 반복 질감"""
    rnd = random.Random(seed)
    img = Image.new("RGB", (size, size), base)
    px = img.load()
    for y in range(size):
        for x in range(size):
            d = rnd.gauss(0, spread)
            px[x, y] = tuple(max(0, min(255, int(c + d))) for c in base)
    if blur:
        # 가장자리를 이어 붙여 흐리게 → 반복 이음새가 보이지 않음
        big = Image.new("RGB", (size * 3, size * 3))
        for i in range(3):
            for j in range(3):
                big.paste(img, (i * size, j * size))
        big = big.filter(ImageFilter.GaussianBlur(blur))
        img = big.crop((size, size, 2 * size, 2 * size))
    return img


def asphalt():
    """아스팔트: 짙은 회색 + 밝고 어두운 자갈 알갱이"""
    img = _noise(512, 1, (74, 77, 82), 9, 0.5)
    rnd = random.Random(2)
    d = ImageDraw.Draw(img)
    for _ in range(2600):
        x, y = rnd.randrange(512), rnd.randrange(512)
        c = rnd.choice([(100, 102, 106), (52, 54, 58), (88, 90, 95)])
        d.point((x, y), fill=c)
    return img


def rubber():
    """고무 자국 (레이싱 라인): 아스팔트보다 어둡고 매끈함"""
    return _noise(256, 3, (44, 45, 48), 5, 1.2)


def grass():
    """잔디: 초록 + 잔디 깎은 줄무늬 (10 m 마다 밝기 차이)"""
    img = _noise(256, 4, (78, 120, 52), 10, 0.8)
    px = img.load()
    for y in range(256):
        f = 1.06 if (y // 128) % 2 == 0 else 0.95
        for x in range(256):
            r, g, b = px[x, y]
            px[x, y] = (int(min(255, r * f)), int(min(255, g * f)), int(min(255, b * f)))
    return img


def gravel():
    """자갈밭: 베이지 바탕 + 굵은 알갱이"""
    img = _noise(256, 5, (196, 182, 150), 14, 0.4)
    rnd = random.Random(6)
    d = ImageDraw.Draw(img)
    for _ in range(900):
        x, y, r = rnd.randrange(256), rnd.randrange(256), rnd.choice([1, 1, 2])
        c = rnd.choice([(160, 148, 120), (220, 210, 185), (140, 130, 110)])
        d.ellipse((x - r, y - r, x + r, y + r), fill=c)
    return img


def concrete():
    return _noise(256, 7, (176, 174, 168), 6, 1.0)


def city_ground():
    """시가지 바닥 (보도·광장): 밝은 베이지 회색 + 포장 블록 줄"""
    img = _noise(256, 8, (168, 162, 150), 6, 0.8)
    d = ImageDraw.Draw(img)
    for k in range(0, 256, 64):
        d.line((k, 0, k, 256), fill=(150, 145, 134), width=1)
        d.line((0, k, 256, k), fill=(150, 145, 134), width=1)
    return img


def facade(wall, frame, glass, seed, windows=2):
    """
    건물 외벽: 한 장 = 가로 6 m × 세로 3.2 m (한 층). 창문 windows 개.
    UV 를 (둘레 거리 / 6 m, 높이 / 3.2 m) 로 주면 층마다 창문이 한 줄씩 생긴다.
    """
    W, H = 256, 136  # 6 m : 3.2 m 비율
    img = _noise(W, seed, wall, 5, 0.8).resize((W, H))
    d = ImageDraw.Draw(img)
    ww = W / windows
    for i in range(windows):
        x0 = int(i * ww + ww * 0.2)
        x1 = int((i + 1) * ww - ww * 0.2)
        d.rectangle((x0 - 3, 30, x1 + 3, H - 22), fill=frame)
        d.rectangle((x0, 33, x1, H - 25), fill=glass)
        d.line((x0, (33 + H - 25) // 2, x1, (33 + H - 25) // 2), fill=frame, width=2)  # 창틀 가로대
    d.rectangle((0, H - 6, W, H), fill=tuple(int(c * 0.85) for c in wall))  # 층 사이 띠
    return img


def facade_riviera(wall, shutter, glass, seed, windows=3):
    """
    지중해 해안 도시풍 외벽 (모나코, 사용자가 준 사진을 보고 고른 연출 — 가정값):
    밝은 파스텔 벽 + 창문 양옆 덧창(셔터) + 층마다 얇은 발코니 띠. 한 장 = 가로 6 m × 세로 3.2 m.
    """
    W, H = 256, 136
    img = _noise(W, seed, wall, 6, 0.8).resize((W, H))
    d = ImageDraw.Draw(img)
    ww = W / windows
    for i in range(windows):
        x0 = int(i * ww + ww * 0.3)
        x1 = int((i + 1) * ww - ww * 0.3)
        d.rectangle((x0, 28, x1, H - 24), fill=glass)
        sw = max(4, (x1 - x0) // 2)
        d.rectangle((x0 - sw - 2, 28, x0 - 2, H - 24), fill=shutter)  # 왼쪽 덧창
        d.rectangle((x1 + 2, 28, x1 + sw + 2, H - 24), fill=shutter)  # 오른쪽 덧창
    d.rectangle((0, H - 22, W, H - 18), fill=tuple(min(255, int(c * 1.08)) for c in wall))  # 발코니 띠
    d.rectangle((0, H - 5, W, H), fill=tuple(int(c * 0.82) for c in wall))  # 층 사이 그림자
    return img


def facade_tower(seed):
    """고층 건물 외벽: 유리 띠 + 흰 수평 띠 (모나코 고층 아파트 연출, 가정값)"""
    W, H = 256, 136
    img = _noise(W, seed, (70, 86, 102), 4, 0.6).resize((W, H))
    d = ImageDraw.Draw(img)
    d.rectangle((0, H - 30, W, H), fill=(226, 224, 218))
    for x in range(0, W, 32):
        d.line((x, 0, x, H - 30), fill=(205, 205, 200), width=2)
    return img


def industrial():
    """공장·창고 외벽: 세로 골판 패널"""
    img = _noise(256, 9, (160, 164, 170), 4, 0.6).resize((256, 136))
    d = ImageDraw.Draw(img)
    for x in range(0, 256, 16):
        d.line((x, 0, x, 136), fill=(135, 139, 146), width=2)
    return img


def seats():
    """관중석 좌석 줄: 한 장 = 줄 하나(앞뒤 0.8 m). 파란 좌석 + 어두운 통로 턱"""
    img = Image.new("RGB", (64, 64), (40, 78, 140))
    d = ImageDraw.Draw(img)
    d.rectangle((0, 44, 64, 64), fill=(96, 98, 104))  # 콘크리트 단
    for x in range(0, 64, 8):
        d.rectangle((x + 1, 6, x + 6, 40), fill=(52, 98, 170))  # 좌석 하나하나
    return img


def fence():
    """철망 펜스 (알파 채널: 철사 외에는 투명)"""
    img = Image.new("RGBA", (128, 128), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    for k in range(-128, 256, 16):
        d.line((k, 0, k + 128, 128), fill=(190, 194, 200, 255), width=2)
        d.line((k + 128, 0, k, 128), fill=(190, 194, 200, 255), width=2)
    d.rectangle((0, 0, 128, 3), fill=(120, 124, 130, 255))  # 위 가로대
    return img


# ── 옹벽 석재 (모나코 전용) — 모든 수치는 프로젝트용 가정 연출 (실제 재질 자료 아님) ──
STONE_TILE_M = 24.0  # 질감 한 장 = 벽 24 m × 24 m (가정 연출)
STONE_PX = 2048  # 해상도 (약 85 px/m)
STONE_ROWS = 32  # 32단 → 한 단 0.75 m (가정 연출)
STONE_MORTAR = (96, 88, 78)  # 줄눈 색 (가정 연출). 옹벽 윗면(캡) 단색에도 같은 색을 쓴다


def stone_wall():
    """
    옹벽 석재 (시안4, 가정 연출): 차분한 회갈색 돌을 단마다 엇갈려 쌓고, 큰 얼룩·작은 점으로 반복을 흐린다.
    가로·세로 모두 이음새 없이 반복되도록 가장자리를 넘는 돌·얼룩은 반대편에도 그린다.
    """
    import numpy as np

    S, rows = STONE_PX, STONE_ROWS
    rh = S / rows
    rnd = random.Random(11)
    img = Image.new("RGB", (S, S), STONE_MORTAR)
    d = ImageDraw.Draw(img)
    for r in range(rows):
        hj = rh * (0.92 + rnd.random() * 0.16)  # 단 높이 ±8% (가정 연출)
        x0 = rnd.random() * rh * 1.5
        x = x0
        while x < x0 + S:
            w = rh * (1.0 + rnd.random() * 1.1)  # 돌 너비 0.75~1.6 m (가정 연출)
            w = min(w, x0 + S - x)  # 한 바퀴를 정확히 채움 → 가로 이음새 없음
            j = 2 + rnd.random() * 3  # 줄눈 폭 2~5 px (가정 연출)
            base = 128 + rnd.random() * 34  # 돌 밝기 128~162 (가정 연출)
            warm = 6 + rnd.random() * 8  # 따뜻한 쪽 이동 6~14 (가정 연출)
            col = (int(base + warm), int(base), int(base - warm * 1.6))
            y0, y1 = r * rh + j, r * rh + min(hj, rh) - j
            for sx in (x - S, x):
                if w - 2 * j > 1:
                    d.rectangle((round(sx + j), round(y0), round(sx + w - j) - 1, round(y1) - 1), fill=col)
            x += w
    a = np.asarray(img, dtype=np.float32)
    # 큰 얼룩 60개 (지름 수 m, 반복 주기를 흐림): 어두운 흙빛 8% / 밝은 6% (가정 연출)
    yy, xx = np.mgrid[0:S, 0:S].astype(np.float32)
    for _ in range(60):
        cx, cy, rad = rnd.random() * S, rnd.random() * S, 150 + rnd.random() * 350
        dark = rnd.random() < 0.5
        col, op = ((40, 32, 24), 0.08) if dark else ((255, 245, 225), 0.06)
        dx = np.abs(xx - cx); dx = np.minimum(dx, S - dx)  # 감싸기 거리 → 이음새 없음
        dy = np.abs(yy - cy); dy = np.minimum(dy, S - dy)
        t = np.clip(1 - np.sqrt(dx * dx + dy * dy) / rad, 0, 1) * op
        a = a * (1 - t[..., None]) + np.array(col, np.float32) * t[..., None]
    # 작은 점 40,000개 (2 px, 18%)
    for _ in range(40000):
        c = 90 + rnd.random() * 90
        x, y = int(rnd.random() * S) % (S - 1), int(rnd.random() * S) % (S - 1)
        a[y:y + 2, x:x + 2] = a[y:y + 2, x:x + 2] * 0.82 + np.array((c, c - 6, c - 16), np.float32) * 0.18
    return Image.fromarray(np.clip(a, 0, 255).astype(np.uint8))


def make_all():
    OUT.mkdir(exist_ok=True)
    gens = {
        "asphalt": asphalt,
        "rubber": rubber,
        "grass": grass,
        "gravel": gravel,
        "concrete": concrete,
        "city_ground": city_ground,
        "facade_light": lambda: facade((228, 222, 210), (120, 112, 100), (64, 82, 100), 10),
        "facade_warm": lambda: facade((222, 196, 160), (245, 240, 230), (70, 88, 104), 11, 3),
        "facade_white": lambda: facade((236, 236, 232), (150, 150, 150), (58, 76, 96), 12, 2),
        "industrial": industrial,
        # 모나코 풍 외벽 (사진을 보고 고른 색 — 가정값): 황토·살구·연노랑·크림, 녹색·갈색 덧창
        "riviera_ochre": lambda: facade_riviera((226, 184, 128), (92, 112, 74), (60, 70, 80), 21),
        "riviera_salmon": lambda: facade_riviera((228, 166, 136), (240, 232, 216), (60, 70, 80), 22),
        "riviera_yellow": lambda: facade_riviera((236, 212, 150), (110, 84, 60), (60, 70, 80), 23),
        "riviera_cream": lambda: facade_riviera((240, 228, 206), (92, 112, 74), (60, 70, 80), 24),
        "tower": lambda: facade_tower(25),
        "seats": seats,
        "fence": fence,
        "stone_wall": stone_wall,  # 모나코 옹벽 전용 (JPEG, 아래 참고)
    }
    paths = {}
    for name, fn in gens.items():
        if name == "stone_wall":
            # 2048² 석재는 PNG 면 수 MB → JPEG 품질 90 (가정값) 으로 GLB 크기를 줄인다
            p = OUT / f"{name}.jpg"
            fn().save(p, quality=90)
        else:
            p = OUT / f"{name}.png"
            fn().save(p, optimize=True)
        paths[name] = p
    return paths


if __name__ == "__main__":
    for k, v in make_all().items():
        print(k, v, f"{v.stat().st_size / 1024:.0f} KB")
