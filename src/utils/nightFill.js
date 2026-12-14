import { Color } from 'three';

/**
 * 晚上人物的補光：真實的夜晚很暗，人物常常只剩黑色剪影。
 * 遊戲常用的小技巧：只替人物（玩家、行人）多加一點環境光，讓衣服顏色看得清楚。
 * 日夜系統每格畫面會更新這個顏色（白天是黑色＝沒有補光）。
 */
export const nightFill = { value: new Color(0, 0, 0) };

/** 讓材質在晚上多一點補光（亮度依物體本身的顏色，所以不會變成一片平平的顏色） */
export function addNightFill(material) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.nightFill = nightFill;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 nightFill;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n\ttotalEmissiveRadiance += diffuseColor.rgb * nightFill;');
  };
  material.customProgramCacheKey = () => 'nightFill';
  return material;
}
