import { formatMoney } from '../game/Shops.js';
import './busTap.css';

/**
 * [公車刷卡] 上公車時拿出 GO Phone 感應讀卡機的畫面（GO Phone 的外型，畫面下方滑上來）。
 *
 * show()：手機滑上來，「請把手機靠近讀卡機」＋感應的波紋
 * success(amount, life)：嗶！扣款成功，顯示從現金、存款各扣多少和剩下多少
 * fail(amount, life)：錢不夠，不能上車
 * hide()：收起來
 */
export class BusTap {
  constructor() {
    const root = document.createElement('div');
    root.className = 'bustap';
    root.hidden = true;
    root.innerHTML = `
      <div class="bustap-reader"><span class="bustap-reader-light"></span><b class="bustap-reader-name">GO 公車</b><small>感應區</small></div>
      <div class="bustap-phone">
        <div class="bustap-screen">
          <div class="bustap-island"></div>
          <div class="bustap-app">GO Pay・交通卡</div>
          <div class="bustap-icon"><i></i><i></i><i></i></div>
          <div class="bustap-title"></div>
          <div class="bustap-detail"></div>
        </div>
      </div>`;
    (document.getElementById('app') ?? document.body).append(root);
    this.root = root;
    this.title = root.querySelector('.bustap-title');
    this.detail = root.querySelector('.bustap-detail');
    this.reader = root.querySelector('.bustap-reader-name');
  }

  get visible() {
    return !this.root.hidden;
  }

  /** reader：讀卡機上的字（[捷運刷卡] 捷運是「GO 捷運」） */
  show(fare, reader = 'GO 公車') {
    this.reader.textContent = reader;
    this.root.hidden = false;
    this.root.classList.remove('is-ok', 'is-fail');
    this.root.classList.add('is-reading');
    this.title.textContent = '請把手機靠近讀卡機';
    this.detail.textContent = `車資 ${formatMoney(fare)}｜先扣現金，不夠扣存款`;
  }

  success(amount, fromCash, life) {
    this.root.classList.remove('is-reading');
    this.root.classList.add('is-ok');
    this.title.textContent = `嗶！扣款成功 ${formatMoney(amount)}`;
    const fromBank = amount - fromCash;
    const how = fromBank > 0 ? (fromCash > 0 ? `現金 ${formatMoney(fromCash)}＋存款 ${formatMoney(fromBank)}` : `從存款扣 ${formatMoney(fromBank)}`) : '從現金扣';
    this.detail.textContent = `${how}｜剩下現金 ${formatMoney(life.cash)}、存款 ${formatMoney(life.bank)}`;
  }

  fail(amount, life) {
    this.root.classList.remove('is-reading');
    this.root.classList.add('is-fail');
    this.title.textContent = '餘額不足，不能上車';
    this.detail.textContent = `車資 ${formatMoney(amount)}，你的現金＋存款只有 ${formatMoney(life.spendable)}`;
  }

  hide() {
    this.root.hidden = true;
    this.root.classList.remove('is-reading', 'is-ok', 'is-fail');
  }
}
