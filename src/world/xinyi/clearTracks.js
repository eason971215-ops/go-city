import { removeProps } from '../props/removeProps.js';

/**
 * [車流] 信義區的路燈、樹在車道算好以前就種好了：站在車子穿過路口的路線上的拿掉（見 TurnTracks）。
 * 公車站牌留著，只是不會擋車。回傳拿掉幾個
 */
export function clearTracks(world, network) {
  const { tracks } = network;
  const { layout, collision } = world;
  const gone = [];
  const stays = (item, r) => {
    if (item.wall || !tracks.hit(item.x, item.z, r)) return true;
    gone.push(item);
    return false;
  };
  layout.trees = layout.trees.filter((t) => stays(t, 0.3 * t.scale));
  layout.streetLights = layout.streetLights.filter((l) => stays(l, 0.18));
  removeProps(gone, collision);
  const stops = collision.boxes.filter((b) => {
    if (b.tag !== 'busStop') return false;
    const { position, fx, fz, halfLength } = b.obb;
    return [-1, 0, 1].some((k) => tracks.hit(position.x + fx * halfLength * k, position.z + fz * halfLength * k, 0.1));
  });
  collision.removeBoxes(stops);
  return { props: gone.length, stops: stops.length };
}
