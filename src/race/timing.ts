/**
 * 레이스 3D 재생의 시간 진행과 카메라 따라가기 계산 (화면 없이 테스트 가능한 순수 함수)
 */

/**
 * 한 프레임에 넘길 최대 실제 시간 (s). 가정값 0.5 s.
 * 검토: 이 제한은 원래 창을 오래 숨겼다 돌아왔을 때 크게 건너뛰는 것을 막으려던 것이다.
 *  그런데 탭·창이 숨겨지면 재생을 멈추고, 다시 재생할 때 기준 시각을 새로 잡으므로 그 경우는 이미 막혀 있다.
 *  남는 것은 한 프레임이 잠깐 멈추는 경우(가비지 수집 등)뿐이다. 이전 값 0.1 s 는 10 fps 아래에서
 *  1배속이 실제보다 느려지게 했다 (헤드리스 4~6 fps 에서 실제 2 s 동안 1.01 s 진행).
 *  0.5 s 로 올리면 2 fps 이상에서는 1배속이 실제 시간과 같고, 더 긴 멈춤은 0.5 s 로 잘린다.
 */
export const MAX_FRAME_DT = 0.5;

/**
 * 다음 재생 시간. wallDt = 지난 프레임 뒤 흐른 실제 시간 (s), speed = 재생 배율.
 * 실제 시간은 [0, maxDt] 로 자르고 (시계가 거꾸로 가거나 NaN 이면 0), 결과는 [0, lapTime] 로 자른다.
 */
export function advanceTime(time: number, wallDt: number, speed: number, lapTime: number, maxDt = MAX_FRAME_DT): number {
  const dt = Number.isFinite(wallDt) ? Math.min(Math.max(wallDt, 0), maxDt) : 0;
  const sp = Number.isFinite(speed) && speed > 0 ? speed : 0;
  return Math.min(Math.max(time + dt * sp, 0), lapTime);
}

/**
 * 카메라를 목표 쪽으로 끌어당기는 비율 (0~1). 시간 상수 tau (s) 의 지수 감쇠: 1 − e^(−dt/τ).
 * 프레임 수와 상관없이 같은 실제 시간 동안 같은 만큼 따라간다
 * (이전의 "프레임당 0.15" 는 fps 가 낮으면 초당 따라가는 양이 줄어 몬차 코너에서 크게 처졌다).
 */
export function followAlpha(dt: number, tau: number): number {
  if (!(tau > 0)) return 1;
  if (!(dt > 0)) return 0;
  return 1 - Math.exp(-dt / tau);
}
