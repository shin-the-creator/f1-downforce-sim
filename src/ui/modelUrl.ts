/**
 * 3D 모델(GLB) 주소. 빌드마다 바뀌는 버전 값을 붙여, 새로 배포한 뒤에도 브라우저가 예전 GLB 를 캐시에서 다시 쓰지 않게 한다.
 * (GitHub Pages 는 max-age=600 을 보내고, 페이지 로드 뒤 자바스크립트가 따로 불러오는 GLB 는 강력 새로고침으로도 캐시를 건너뛰지 않을 수 있다)
 */
declare const __MODEL_VER__: string;

export function modelUrl(file: string): string {
  const v = typeof __MODEL_VER__ === 'string' ? __MODEL_VER__ : 'dev';
  return `${import.meta.env.BASE_URL}models/${file}?v=${v}`;
}
