/**
 * [雲端帳號] 測試用的假雲端：在自己的電腦上模仿 Firebase Realtime Database 的 REST 和 database.rules.json 的規則。
 * 用法：node tools/cloud/fake-cloud.mjs，再打開 http://localhost:5174/?save=test-a&cloud=http://127.0.0.1:5299
 */
import { createServer } from 'node:http';

const db = new Map();
let down = false;
createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const send = (status, body) => {
    res.writeHead(status, { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,PUT,POST', 'access-control-allow-headers': '*' });
    res.end(body === undefined ? '' : JSON.stringify(body));
  };
  if (req.method === 'OPTIONS') return send(200);
  if (url.pathname === '/_down') return send(200, (down = url.searchParams.get('on') === '1'));
  if (url.pathname === '/_all') return send(200, Object.fromEntries(db));
  if (down) return send(503, { error: 'down' });
  const id = url.pathname.match(/^\/accounts\/([^/]+)\.json$/)?.[1];
  if (!id || id.length !== 64) return send(401, { error: 'Permission denied' });
  if (req.method === 'GET') return send(200, db.get(id) ?? null);
  let text = '';
  req.on('data', (d) => (text += d));
  req.on('end', () => {
    const v = JSON.parse(text);
    const old = db.get(id);
    const ok = v && Object.keys(v).sort().join() === 'at,dev,rev,save' && typeof v.save === 'string' && v.save.length > 1 && v.save.length < 200000 && v.rev === (old ? old.rev + 1 : 1) && typeof v.dev === 'string' && v.dev.length <= 24 && v.at?.['.sv'] === 'timestamp';
    if (!ok) return send(401, { error: 'Permission denied' });
    db.set(id, { ...v, at: Date.now() });
    return url.searchParams.get('print') === 'silent' ? send(204) : send(200, db.get(id));
  });
  return undefined;
}).listen(5299, '127.0.0.1', () => console.log('fake cloud http://localhost:5299'));
