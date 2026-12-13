import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

/**
 * 테스트용 glb 읽기 (경로는 tests/ 폴더 기준).
 * Node 에는 이미지 디코더(Image, createImageBitmap)가 없으므로, 질감 이미지는 읽지 않고
 * 빈 Texture 로 바꾼다. 재질의 map 존재 여부·UV 는 그대로 검사할 수 있다.
 */
export function loadGlb(path: string): Promise<THREE.Group> {
  const buf = readFileSync(new URL(path, import.meta.url));
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const loader = new GLTFLoader();
  loader.register(() => ({ name: 'stub_textures', loadTexture: () => Promise.resolve(new THREE.Texture()) }) as never);
  return new Promise((res, rej) => loader.parse(ab, '', (g) => res(g.scene), rej));
}
