/**
 * [座位] 上車時選座位：駕駛座、副駕駛座、後座。
 *
 * - 小客車、計程車、休旅車：三種都有；跑車、超跑、貨車：只有駕駛座和副駕駛座。
 * - 機車：只有駕駛（騎士）和後座；公車：駕駛座和後面的乘客座位（叫「後座」）。
 * - 眼睛的位置用車身座標（和 model.cabin.eye 一樣：x 往右、y 往上、z 往後），
 *   駕駛座在左邊（台灣是左駕），副駕駛座是鏡像到右邊，後座在駕駛座後面約 0.95 公尺。
 */

export const SEAT_NAMES = {
  driver: '駕駛座',
  front: '副駕駛座',
  rear: '後座',
};

/** 這台車有哪些座位（第一個一定是駕駛座） */
export function seatsFor(car) {
  const spec = car.spec;
  const kind = spec.kind;
  if (kind === 'scooter') return ['driver', 'rear'];
  if (kind === 'bus') return ['driver', 'rear'];
  if (kind === 'truck') return ['driver', 'front'];
  const cabinKind = car.model?.cabin?.kind;
  if (spec.custom || cabinKind === 'svj' || cabinKind === 'p1' || (spec.doors ?? 4) < 4) return ['driver', 'front'];
  if (car.model?.cabin && car.model.cabin.rearSeatZ == null) return ['driver', 'front']; // 車子太短，沒有後座
  return ['driver', 'front', 'rear'];
}

/** 座位的名字（機車的「駕駛座」叫「騎士」，公車的「後座」叫「乘客座位」） */
export function seatLabel(car, seat) {
  const kind = car.spec.kind;
  if (kind === 'scooter') return seat === 'driver' ? '騎士（自己騎）' : '後座（載你）';
  if (kind === 'bus' && seat === 'rear') return '乘客座位';
  return SEAT_NAMES[seat] ?? seat;
}

/** 坐這個座位時眼睛在哪裡（車身座標）；override：公車上自己的位子 */
export function seatEye(car, seat, out = [0, 0, 0]) {
  const cabin = car.model.cabin;
  const eye = cabin.eye;
  const kind = car.spec.kind;
  if (seat === 'front') {
    out[0] = -eye[0];
    out[1] = eye[1] - 0.02;
    out[2] = eye[2];
  } else if (seat === 'rear' && kind === 'scooter') {
    out[0] = 0;
    out[1] = eye[1] + 0.06;
    out[2] = eye[2] + 0.4;
  } else if (seat === 'rear' && kind === 'bus') {
    const floorY = cabin.interior?.floorY ?? eye[1] - 1.2;
    out[0] = 0.83;
    out[1] = floorY + 1.22;
    out[2] = (car.model.frontZ ?? eye[2] - 1) + 4.2;
  } else if (seat === 'rear') {
    // 後座中間（駕駛艙畫的後座椅墊在 cabin.rearSeatZ）：從兩個前座中間看得到前面的路
    out[0] = 0;
    out[1] = eye[1] + 0.1;
    out[2] = (cabin.rearSeatZ ?? eye[2] + 0.95) - 0.05;
  } else {
    out[0] = eye[0];
    out[1] = eye[1];
    out[2] = eye[2];
  }
  return out;
}
