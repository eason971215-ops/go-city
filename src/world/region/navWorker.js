// [北台灣導航] 背景執行緒：下載導航的路網檔，解成一整排一整排的數字交給主執行緒（RegionRouter.js）。
// 解一次要零點幾秒，放在背景才不會讓畫面停住。做完就結束。
import { decodeNav } from './navFormat.js';
import { fetchBytes } from './tileFormat.js';

self.onmessage = async (event) => {
  try {
    const net = decodeNav(await fetchBytes(event.data.url));
    self.postMessage({ net }, Object.values(net).filter((v) => v?.buffer).map((v) => v.buffer));
  } catch (error) {
    self.postMessage({ error: String(error?.message ?? error) });
  }
};
