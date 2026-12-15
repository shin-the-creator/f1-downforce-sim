"""
온보드 녹음 사전 분석: 20 ms 간격으로 음높이·음량을 뽑아 제동·직선(고회전 평탄)·가속 후보를 찾아
public/audio/onboard_<서킷>.json 에 쓴다. 앱은 재생 중 이 결과만 조회한다 (프레임마다 분석하지 않음).

사용: python3 tools/audio/analyze_onboard.py   (ffmpeg, numpy 필요)
모든 임계값은 이 녹음들을 보고 정한 가정값이다 (측정 근거 아님).
"""
import json, subprocess, sys
import numpy as np

SR = 8000          # 분석용 표본화 (Hz): 엔진 기본음·저차 배음(80~1200 Hz)에 충분 (가정값)
HOP = 0.02         # 분석 간격 (s, 가정값: 요청 범위 20~50 ms 의 하한)
WIN = 2048         # FFT 창 (약 0.26 s, 가정값: 80 Hz 까지 분해)
BAND = (80, 1200)  # 엔진음을 찾는 주파수 범위 (Hz, 가정값)
SMOOTH = 0.2       # 음높이 중앙값 평활 창 (s, 가정값: 변속 순간 튐 제거)
PLATEAU_MIN = 1.5  # 직선 고회전 평탄 최소 길이 (s, 가정값)
PLATEAU_REL = 0.06 # 평탄 판정: 창 안 음높이 상대 표준편차 상한 (가정값)
DROP = 0.30        # 제동 판정: 1.0 s 안 음높이 하강 비율 하한 (가정값)
DROP_WIN = 1.0
GAP = 3.0          # 제동 후보 사이 최소 간격 (s, 가정값)
RMS_WIN = 0.04     # 시각 보정용 짧은 음량 창 (s, 가정값)
RMS_DIFF = 0.1     # 음량 하강을 재는 간격 (s, 가정값)
REFINE = 0.3       # 음높이 기준 제동 시각과 음량 하강 시각이 이보다 멀면 시각을 믿지 않는다 (s, 가정값)


def load(path):
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', path, '-ac', '1', '-ar', str(SR), '-f', 's16le', '-'], capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.int16).astype(float) / 32768


def features(x):
    hop = int(HOP * SR)
    w = np.hanning(WIN)
    fr = np.fft.rfftfreq(WIN, 1 / SR)
    band = (fr > BAND[0]) & (fr < BAND[1])
    pitch, rms = [], []
    for i in range(0, len(x) - WIN, hop):
        seg = x[i:i + WIN]
        s = np.abs(np.fft.rfft(seg * w))[band]
        pitch.append(fr[band][int(np.argmax(s))])
        rms.append(20 * np.log10(np.sqrt(np.mean(seg ** 2)) + 1e-9))
    pitch = np.array(pitch)
    k = max(1, int(SMOOTH / HOP))
    ps = np.array([np.median(pitch[max(0, i - k):i + k + 1]) for i in range(len(pitch))])
    t = np.arange(len(ps)) * HOP + WIN / SR / 2
    return t, ps, np.array(rms)


def short_rms(x):
    """HOP 간격, RMS_WIN 창 음량 (dB). 중앙값 평활이 없어 시각이 음높이보다 덜 번진다"""
    hop, w = int(HOP * SR), int(RMS_WIN * SR)
    r = np.array([20 * np.log10(np.sqrt(np.mean(x[i:i + w] ** 2)) + 1e-9) for i in range(0, len(x) - w, hop)])
    return np.arange(len(r)) * HOP + RMS_WIN / 2, r


def refine(tr, r, tb):
    """음높이 기준 제동 시각 tb 주변 ±REFINE 에서 RMS_DIFF 동안 음량이 가장 크게 떨어지는 시각 (스로틀을 놓는 순간 후보)"""
    k = int(RMS_DIFF / HOP)
    m = np.where((tr > tb - REFINE - RMS_DIFF) & (tr < tb + REFINE))[0]
    d = r[m + k] - r[m]
    i = int(np.argmin(d))
    return float(tr[m[i]] + RMS_DIFF / 2), float(d[i])


def plateaus(t, p):
    n = int(PLATEAU_MIN / HOP)
    hi = np.percentile(p, 55)
    ok = np.zeros(len(p), bool)
    for i in range(len(p) - n):
        w = p[i:i + n]
        if w.mean() >= hi and w.std() / w.mean() < PLATEAU_REL:
            ok[i:i + n] = True
    out, i = [], 0
    while i < len(ok):
        if ok[i]:
            j = i
            while j < len(ok) and ok[j]:
                j += 1
            out.append((float(t[i]), float(t[j - 1])))
            i = j
        else:
            i += 1
    return out


def brakes(t, p, plats, tr=None, r=None):
    """
    제동 후보 = 직선 고회전 평탄(PLATEAU_MIN 이상)이 끝나고 DROP_WIN 안에 음높이가 DROP 이상 떨어지는 시각.
    평탄 없이 떨어지는 것은 가속 중 변속(업시프트)과 구분하기 어려워 쓰지 않는다.
    신뢰도 = 평탄 길이 / 4 s (최대 1, 가정값: 긴 직선 끝일수록 제동이 확실).
    """
    m = int(DROP_WIN / HOP)
    out = []
    for a, b in plats:
        if b - a < PLATEAU_MIN:
            continue
        i = int(np.searchsorted(t, b))
        if i + m >= len(p):
            continue
        base = float(np.mean(p[(t >= a) & (t <= b)]))
        drop = 1 - float(p[i:i + m].min()) / max(base, 1)
        if drop < DROP:
            continue
        conf = min(1.0, (b - a) / 4.0)
        tp = float(t[i])
        e = {'t': round(tp, 3), 't_pitch': round(tp, 3), 'drop': round(drop, 3), 'plateau_s': round(b - a, 2)}
        if tr is not None:
            # 시각 보정: 음량 하강 시각. 두 방법 차이 = 시각 불확실성. REFINE 경계에 걸리면(못 찾음) 신뢰도 절반 (가정값)
            tq, dq = refine(tr, r, tp)
            e.update({'t': round(tq, 3), 't_rms': round(tq, 3), 'rms_drop_db': round(dq, 1), 'unc': round(abs(tq - tp), 3)})
            if abs(tq - tp) >= REFINE - HOP:
                conf *= 0.5
        e['conf'] = round(conf, 2)
        out.append(e)
    return out


def accels(t, p, br):
    """제동 뒤 음높이 최저점에서 다시 오르기 시작하는 시각 = 코너 탈출·가속 후보 (낮은 신뢰도)"""
    out = []
    for k, b in enumerate(br):
        end = br[k + 1]['t'] if k + 1 < len(br) else t[-1]
        sel = (t > b['t']) & (t < min(end, b['t'] + 8))
        if sel.sum() < 5:
            continue
        i = np.where(sel)[0][int(np.argmin(p[sel]))]
        out.append({'t': round(float(t[i]), 3), 'conf': 0.3})
    return out


def main():
    res = {}
    for c, path in [('monza', 'public/audio/onboard_monza.mp3'), ('monaco', 'public/audio/onboard_monaco.mp3')]:
        x = load(path)
        t, p, r = features(x)
        pl = plateaus(t, p)
        tr, rr = short_rms(x)
        br = brakes(t, p, pl, tr, rr)
        ac = accels(t, p, br)
        step = int(0.1 / HOP)  # 그래프용 0.1 s 간격 축소본
        out = {
            'file': path.split('/')[-1], 'duration': round(len(x) / SR, 3), 'hop_s': HOP,
            'params': {'band_hz': BAND, 'plateau_min_s': PLATEAU_MIN, 'plateau_rel_std': PLATEAU_REL, 'drop': DROP, 'drop_win_s': DROP_WIN, 'gap_s': GAP, 'rms_win_s': RMS_WIN, 'rms_diff_s': RMS_DIFF, 'refine_s': REFINE, 'note': '모두 가정값'},
            'plateaus': [[round(a, 2), round(b, 2)] for a, b in pl], 'brakes': br, 'accels': ac,
            'pitch_01s': [round(float(v)) for v in p[::step]], 'rms_01s': [round(float(v), 1) for v in r[::step]],
        }
        json.dump(out, open(f'public/audio/onboard_{c}.json', 'w'), ensure_ascii=False)
        res[c] = (len(pl), [(b['t'], b['conf'], b.get('unc')) for b in br])
    for c, v in res.items():
        print(c, '평탄', v[0], '제동 후보', v[1])


if __name__ == '__main__':
    main()
