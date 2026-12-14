import { ACESFilmicToneMapping, PCFShadowMap, WebGLRenderer } from 'three';

/**
 * 建立 WebGL 繪圖器。如果電腦或瀏覽器不支援 WebGL，會丟出 code = 'WEBGL_UNAVAILABLE' 的錯誤。
 */
export function createRenderer(container, { exposure }) {
  let renderer;
  try {
    renderer = new WebGLRenderer({ antialias: true, powerPreference: 'high-performance', stencil: false });
  } catch (cause) {
    const error = new Error('WebGL 無法使用', { cause });
    error.code = 'WEBGL_UNAVAILABLE';
    throw error;
  }

  renderer.toneMapping = ACESFilmicToneMapping; // 電影感的色調對應，亮部不會過曝
  renderer.toneMappingExposure = exposure;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  renderer.domElement.classList.add('game-canvas');
  container.appendChild(renderer.domElement);
  return renderer;
}
