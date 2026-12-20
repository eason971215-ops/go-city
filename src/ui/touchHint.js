/**
 * [手機觸控] 手機、平板上沒有鍵盤：把提示裡的「按 I 發動」這類按鍵說明，換成要點哪個按鈕。
 * 沒有在用觸控（電腦）時原樣不變。
 */
const HINTS = [
  [/按 I 發動/g, '點「發動」'],
  [/再按 N 打開/g, '再點「聲音」打開'],
  [/按 Y /g, '點「同步」'], // [即時天氣]
  [/按 J/g, '點「打工」'], // [打工]
];

/** 現在是不是觸控模式（手機、平板，或觸控筆電碰過螢幕之後） */
export function isTouchUI() {
  return document.getElementById('app')?.classList.contains('is-touch') ?? false;
}

/** 觸控模式時把按鍵說明換成按鈕說明 */
export function touchHint(text) {
  if (!isTouchUI() || typeof text !== 'string') return text;
  return HINTS.reduce((out, [pattern, replacement]) => out.replace(pattern, replacement), text);
}
