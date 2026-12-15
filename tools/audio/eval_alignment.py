"""
온보드 녹음 시간 매핑의 출력 기준 오차 측정.

원본 녹음 사건 시각과 시뮬레이션 사건 시각의 단순 차이가 아니라, 매핑을 적용해 만든 '들리는 출력'에서
사건(제동 시작)을 다시 찾아 시뮬레이션 사건 시각과 비교한다.

  1) 입력: 시뮬레이션 랩·제동 시각·정렬 기준점 (src/race/onboardAlign.ts 결과를 vitest 로 덤프한 json)
  2) 출력 음원 만들기: 기준점 사이마다 녹음을 잘라 ffmpeg atempo(음높이 유지 시간 늘이기)로 그 구간 재생 속도를 적용하고 이어 붙인다.
     → 출력 길이 = 랩 시간, 출력 0 s = 시뮬레이션 0 s.
     브라우저(HTMLMediaElement preservesPitch)의 늘이기 방식과 같지 않다. 브라우저 쪽 위치 오차는 따로 잰다.
  3) 원본 녹음의 사건(제동 시작) 주변 음량 포락선을 출력 음원에서 상호상관으로 찾아 '출력에서 그 사건이 들리는 시각'을 잰다.
     (출력 음원을 처음부터 다시 분석하면 늘이기로 평탄 길이가 바뀌어 같은 사건의 검출 시각이 0.1~0.3 s 흔들려 쓰지 않는다)
     시뮬레이션 제동마다: 짝이면 그 녹음 사건, 짝이 아니면 매핑상 가장 가까운 녹음 제동 후보(신뢰도 무관)를 쓴다.
     잔여 오차 = 출력 시각 − 시뮬레이션 사건 시각. 성공 = 짝 + |잔여| ≤ TARGET_S + 원본 검출 불확실성(두 검출법 차이) ≤ TARGET_S.
  4) 음높이 유지 확인: 고회전 평탄 구간에서 출력 음높이 / 원본 음높이.

사용: python3 tools/audio/eval_alignment.py <덤프.json> <출력 폴더>
성공 판정 허용 오차 TARGET_S = ±0.5 s 는 사용자가 정한 허용 기준이다 (src/race/onboardAlign.ts ALIGN_TOL_S 와 같은 값).
이전 목표 0.1 s 판정(PREV_TARGET_S)도 같은 측정값으로 함께 기록해, 기준 변경과 실제 오차 변화를 나눠 본다.
"""
import json, os, subprocess, sys
import numpy as np

sys.path.insert(0, os.path.dirname(__file__))
import analyze_onboard as A  # noqa: E402

TARGET_S = 0.5       # 사용자 허용 기준
PREV_TARGET_S = 0.1  # 이전 목표 (비교용)
MATCH_S = 3.0    # 녹음 사건을 시뮬레이션 사건과 '같은 사건'으로 볼 최대 거리 (매핑 후, s, 가정값). 넘으면 '대응 사건 없음'
ENV_HOP = 0.005  # 상호상관용 음량 포락선 간격 (s, 가정값)
ENV_WIN = 0.02
XC_HALF = 1.0    # 사건 앞뒤 비교 창 (원본 기준, s, 가정값)
XC_LAG = 0.5     # 찾는 범위 (s, 가정값)


def env(x):
    hop, w = int(ENV_HOP * A.SR), int(ENV_WIN * A.SR)
    e = np.array([np.sqrt(np.mean(x[i:i + w] ** 2)) for i in range(0, len(x) - w, hop)])
    return 20 * np.log10(e + 1e-9)


def map_fwd(anchors, sim):
    for a, b in zip(anchors, anchors[1:]):
        if a['sim'] <= sim <= b['sim']:
            return a['rec'] + (sim - a['sim']) * (b['rec'] - a['rec']) / (b['sim'] - a['sim'])
    return None


def xcorr_time(es, eo, anchors, rec_t):
    """원본 rec_t 주변 포락선을 매핑으로 출력 시간축에 옮겨 놓고(예상 위치), 출력 포락선에서 가장 잘 맞는 지연을 찾는다"""
    pred = inv_map(anchors, rec_t)
    if pred is None:
        return None, None
    ts = np.arange(pred - XC_HALF, pred + XC_HALF, ENV_HOP)          # 출력 시간축 (예상)
    src_t = np.array([map_fwd(anchors, t) if map_fwd(anchors, t) is not None else np.nan for t in ts])
    if np.isnan(src_t).any():
        return None, None
    tmpl = np.interp(src_t / ENV_HOP, np.arange(len(es)), es)
    tmpl = tmpl - tmpl.mean()
    best, bl = -1e9, 0.0
    for lag in np.arange(-XC_LAG, XC_LAG + 1e-9, ENV_HOP):
        idx = (ts + lag) / ENV_HOP
        if idx[0] < 0 or idx[-1] >= len(eo) - 1:
            continue
        o = np.interp(idx, np.arange(len(eo)), eo)
        o = o - o.mean()
        v = float(np.dot(tmpl, o) / (np.linalg.norm(tmpl) * np.linalg.norm(o) + 1e-9))
        if v > best:
            best, bl = v, lag
    return pred + bl, best


def inv_map(anchors, rec):
    """녹음 시각 → 출력(시뮬레이션) 시각 (기준점 사이 직선). 기준점 범위 밖이면 None"""
    for a, b in zip(anchors, anchors[1:]):
        if a['rec'] <= rec <= b['rec']:
            return a['sim'] + (rec - a['rec']) * (b['sim'] - a['sim']) / (b['rec'] - a['rec'])
    return None


def render(src, anchors, out):
    parts, labels = [], []
    for k, (a, b) in enumerate(zip(anchors, anchors[1:])):
        rate = (b['rec'] - a['rec']) / (b['sim'] - a['sim'])
        parts.append(f"[0:a]atrim={a['rec']:.4f}:{b['rec']:.4f},asetpts=PTS-STARTPTS,atempo={rate:.6f}[s{k}]")
        labels.append(f'[s{k}]')
    fc = ';'.join(parts) + ';' + ''.join(labels) + f'concat=n={len(labels)}:v=0:a=1[o]'
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', src, '-filter_complex', fc, '-map', '[o]', '-ac', '1', '-ar', '44100', out], check=True)


def detect(path):
    x = A.load(path)
    t, p, _ = A.features(x)
    pl = A.plateaus(t, p)
    tr, rr = A.short_rms(x)
    return x, t, p, pl, A.brakes(t, p, pl, tr, rr)


def pct(v, q):
    return float(np.percentile(v, q)) if len(v) else None


def evaluate(c, d, outdir):
    src = f'public/audio/onboard_{c}.mp3'
    rec = json.load(open(f'public/audio/onboard_{c}.json'))
    al = d['al']
    anchors = al['anchors']
    sim = d['sim']
    T = d['T']
    paired = {p['sim']: p['rec'] for p in al['pairs']}
    out_wav = os.path.join(outdir, f'_tmp_{c}_mapped.wav')
    render(src, anchors, out_wav)
    _, to, po, plo, bo = detect(out_wav)  # 그래프용 (출력 음높이·참고 검출)
    out_len = len(A.load(out_wav)) / A.SR

    es = env(A.load(src))
    eo = env(A.load(out_wav))
    recb = rec['brakes']
    rows = []
    for s in sim:
        if s in paired:
            r0 = paired[s]
        else:
            # 매핑상 가장 가까운 녹음 제동 후보 (신뢰도 무관)
            cands = [(abs(inv_map(anchors, b['t']) - s), b['t']) for b in recb if inv_map(anchors, b['t']) is not None]
            r0 = min(cands)[1] if cands and min(cands)[0] <= MATCH_S else None
        src_e = next((b for b in recb if abs(b['t'] - r0) < 1e-6), None) if r0 is not None else None
        out_t, corr = xcorr_time(es, eo, anchors, r0) if r0 is not None else (None, None)
        res = None if out_t is None else out_t - s
        unc = src_e.get('unc') if src_e else None
        judge = lambda tol: s in paired and res is not None and abs(res) <= tol and unc is not None and unc <= tol
        ok = judge(TARGET_S)
        ok_prev = judge(PREV_TARGET_S)
        why = ''
        if r0 is None:
            why = f'대응 녹음 사건 없음 (매핑 후 ±{MATCH_S} s 안에 제동 후보 없음)'
        elif s not in paired:
            why = '짝 아님: 이 녹음 사건을 기준점으로 쓰면 구간 재생 속도가 한계(전체 비율의 0.75~1.33배) 밖이거나 신뢰도 < 0.6'
        elif res is None:
            why = '출력에서 사건을 찾지 못함'
        elif abs(res) > TARGET_S:
            why = f'출력 잔여 오차 {res:+.3f} s > {TARGET_S} s'
        elif unc is None or unc > TARGET_S:
            why = f'원본 사건 시각 불확실성 {unc} s > {TARGET_S} s (음높이·음량 두 검출법 차이)'
        rows.append({'sim_s': s, 'rec_src_s': r0, 'src_conf': src_e['conf'] if src_e else None, 'src_unc_s': unc, 'anchor': s in paired,
                     'out_s': None if out_t is None else round(out_t, 3), 'residual_s': None if res is None else round(res, 3),
                     'xcorr': None if corr is None else round(corr, 3), 'ok': ok, 'ok_prev_0_1': ok_prev, 'why': why})

    # 음높이 유지: 원본 고회전 평탄 구간 → 출력 위치에서 음높이 비 (매핑 범위 안 평탄만)
    ts, ps, *_ = A.features(A.load(src))
    pitch_ratio = []
    for a0, b0 in rec['plateaus']:
        for rr in np.arange(a0 + 0.2, b0 - 0.2, 0.2):
            so = inv_map(anchors, rr)
            if so is None:
                continue
            i = int(np.searchsorted(ts, rr))
            j = int(np.searchsorted(to, so))
            if i < len(ps) and j < len(po) and ps[i] > 0:
                pitch_ratio.append(po[j] / ps[i])
    rates = [(b['rec'] - a['rec']) / (b['sim'] - a['sim']) for a, b in zip(anchors, anchors[1:])]
    absr = [abs(r['residual_s']) for r in rows if r['residual_s'] is not None]
    absr_anchor = [abs(r['residual_s']) for r in rows if r['residual_s'] is not None and r['anchor']]
    summ = {
        'mode': al['mode'], 'reason': al['reason'], 'lap_s': T, 'out_len_s': round(out_len, 3),
        'anchors': anchors, 'segment_rates': [round(r, 4) for r in rates],
        'transitions_sim_s': [a['sim'] for a in anchors[1:-1]],
        'rows': rows,
        'abs_residual_all': {'n': len(absr), 'median': pct(absr, 50), 'p95': pct(absr, 95), 'max': max(absr) if absr else None},
        'abs_residual_anchor': {'n': len(absr_anchor), 'median': pct(absr_anchor, 50), 'p95': pct(absr_anchor, 95), 'max': max(absr_anchor) if absr_anchor else None},
        'sim_events': len(sim), 'ok_events': sum(r['ok'] for r in rows), 'ok_events_prev_0_1': sum(r['ok_prev_0_1'] for r in rows),
        'pitch_ratio_out_over_src': {'n': len(pitch_ratio), 'median': pct(pitch_ratio, 50), 'p5': pct(pitch_ratio, 5), 'p95': pct(pitch_ratio, 95)},
        'out_detected': [b['t'] for b in bo],
    }
    plot(c, d, rec, summ, to, po, bo, outdir)
    os.remove(out_wav)
    return summ


def plot(c, d, rec, summ, to, po, bo, outdir):
    from PIL import Image, ImageDraw, ImageFont
    import glob
    fs = glob.glob('/usr/share/fonts/**/*CJK*', recursive=True) + glob.glob('/usr/share/fonts/**/*Nanum*', recursive=True)
    F = ImageFont.truetype(fs[0], 15) if fs else ImageFont.load_default()
    W, H = 1600, 760
    im = Image.new('RGB', (W, H), 'white')
    g = ImageDraw.Draw(im)
    X0, X1 = 60, W - 20
    T = d['T']
    X = lambda t: X0 + (X1 - X0) * t / T
    # 1) 시뮬레이션 세로 가속도
    y0, y1 = 40, 220
    amin, amax = -60, 20
    Y = lambda a: y1 - (y1 - y0) * (min(max(a, amin), amax) - amin) / (amax - amin)
    g.line([(X(t), Y(a)) for t, a in zip(d['t'], d['a'])], fill=(40, 90, 200), width=1)
    g.line([(X0, Y(0)), (X1, Y(0))], fill=(200, 200, 200))
    g.text((X0, 12), f'{c} 시뮬레이션 세로 가속도 (파랑, −60~+20 m/s²) · 세로선 = 시뮬레이션 제동 시작', fill='black', font=F)
    # 2) 매핑 후 출력 음높이 (시뮬레이션 시간축)
    y2, y3 = 290, 500
    pm = max(po) if len(po) else 1
    g.line([(X(t), y3 - (y3 - y2) * v / pm) for t, v in zip(to[::2], po[::2])], fill=(30, 30, 30), width=1)
    for b in bo:
        g.line([(X(b['t']), y2), (X(b['t']), y3)], fill=(150, 150, 150), width=1)
    g.text((X0, 262), '매핑을 적용한 출력 음원의 음높이 (검정) · 회색 세로선 = 출력에서 다시 찾은 제동', fill='black', font=F)
    # 기준점 전환
    for a in summ['anchors'][1:-1]:
        g.line([(X(a['sim']), y0), (X(a['sim']), y3)], fill=(120, 200, 120), width=1)
    for r in summ['rows']:
        col = (0, 150, 0) if r['ok'] else (220, 40, 40)
        g.line([(X(r['sim_s']), y0), (X(r['sim_s']), y1)], fill=col, width=2)
        if r['out_s'] is not None:
            g.line([(X(r['sim_s']), y1), (X(r['out_s']), y2)], fill=col, width=2)
    # 3) 잔여 오차 막대
    y4, y5 = 560, 720
    mid = (y4 + y5) / 2
    sc = (y5 - y4) / 2 / 1.0  # ±1.0 s
    g.line([(X0, mid), (X1, mid)], fill=(160, 160, 160))
    for v in (TARGET_S, -TARGET_S):
        g.line([(X0, mid - v * sc), (X1, mid - v * sc)], fill=(120, 200, 120))
    for r in summ['rows']:
        if r['residual_s'] is None:
            g.text((X(r['sim_s']) - 4, mid - 8), '×', fill=(220, 40, 40), font=F)
            continue
        v = max(-1.0, min(1.0, r['residual_s']))
        g.rectangle([X(r['sim_s']) - 4, min(mid, mid - v * sc), X(r['sim_s']) + 4, max(mid, mid - v * sc)], fill=(0, 150, 0) if r['ok'] else (220, 40, 40))
    s = summ['abs_residual_all']
    g.text((X0, 530), f"잔여 오차 = 출력 제동 − 시뮬레이션 제동 (±1.0 s 축, 초록 선 ±{TARGET_S} s, × = 대응 사건 없음) · "
                      f"정렬 {summ['mode']} · 성공 {summ['ok_events']}/{summ['sim_events']} · |오차| 중앙값 {fmt(s['median'])} p95 {fmt(s['p95'])} 최대 {fmt(s['max'])} s",
           fill='black', font=F)
    im.save(os.path.join(outdir, f'104_onboard_output_residual_{c}.png'))


def fmt(v):
    return '-' if v is None else f'{v:.3f}'


def main():
    d = json.load(open(sys.argv[1]))
    outdir = sys.argv[2]
    res = {c: evaluate(c, d[c], outdir) for c in d}
    json.dump({'target_s': TARGET_S, 'prev_target_s': PREV_TARGET_S, 'match_s': MATCH_S, 'note': '출력 음원은 ffmpeg atempo 로 만든 것. 브라우저 늘이기와 다름', **res},
              open(os.path.join(outdir, '104_onboard_output_residual.json'), 'w'), ensure_ascii=False, indent=1)
    for c, s in res.items():
        print(c, s['mode'], '성공(±0.5)', s['ok_events'], '이전(±0.1)', s['ok_events_prev_0_1'], '/', s['sim_events'], '전체', s['abs_residual_all'], '기준점', s['abs_residual_anchor'], '음높이비', s['pitch_ratio_out_over_src'])
        for r in s['rows']:
            print('  ', r)


if __name__ == '__main__':
    main()
