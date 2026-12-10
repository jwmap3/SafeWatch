'use strict';
// Send to TV against a stand-in smart TV: its description is read, it is told what to play, and it fetches the copy
// from this computer a piece at a time, as a real TV does. Run with: node test/tv.test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const assert = require('assert');
const TV = require('../src/main/tv');

const DESCRIPTION = `<?xml version="1.0"?><root xmlns="urn:schemas-upnp-org:device-1-0"><device>
<friendlyName>Living Room TV &amp; Sound</friendlyName><modelName>X</modelName><serviceList>
<service><serviceType>urn:schemas-upnp-org:service:RenderingControl:1</serviceType><controlURL>/rc</controlURL></service>
<service><serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType><controlURL>/avt</controlURL></service>
</serviceList></device></root>`;

(async () => {
  const d = TV.fromDescription(DESCRIPTION, 'http://192.168.1.40:9197/dmr');
  assert.deepStrictEqual(d, { name: 'Living Room TV & Sound', location: 'http://192.168.1.40:9197/dmr', host: '192.168.1.40',
    controlUrl: 'http://192.168.1.40:9197/avt', renderingUrl: 'http://192.168.1.40:9197/rc' });
  assert.strictEqual(TV.fromDescription('<root><device><friendlyName>Speaker</friendlyName></device></root>', 'http://x/'), null);
  assert.strictEqual(TV.clockMs('1:02:03.500'), 3723500);
  assert.strictEqual(TV.clockMs('NOT_IMPLEMENTED'), null);
  assert.strictEqual(TV.clockText(3723500), '1:02:03');
  assert.deepStrictEqual(TV.headers('HTTP/1.1 200 OK\r\nLocation: http://x/d.xml\r\nST: roku:ecp\r\n'), { LOCATION: 'http://x/d.xml', ST: 'roku:ecp' });

  // A stand-in TV that, when told to play, fetches the start and then a later part of the file.
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'eden-tv-')), 'copy.mp4');
  fs.writeFileSync(file, Buffer.alloc(300000, 9));
  const said = [];
  let fetched = null;
  const tv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', async () => {
      const action = (/#(\w+)"/.exec(req.headers.soapaction || '') || [])[1];
      said.push(action);
      if (action === 'SetAVTransportURI') fetched = (/<CurrentURI>([^<]*)<\/CurrentURI>/.exec(body) || [])[1];
      if (action === 'Play' && fetched) {
        const first = await fetch(fetched, { headers: { Range: 'bytes=0-999' } });
        const last = await fetch(fetched, { headers: { Range: 'bytes=-1000' } });
        const wrong = await fetch(fetched.replace(/\/[0-9a-f]+\/video/, '/0000/video'));
        said.push('got ' + first.status + ' ' + (await first.arrayBuffer()).byteLength + ' ' + first.headers.get('contentfeatures.dlna.org').slice(0, 15),
          'got ' + last.status + ' ' + last.headers.get('content-range'), 'wrong ' + wrong.status);
      }
      res.writeHead(200, { 'content-type': 'text/xml' });
      res.end(action === 'GetPositionInfo' ? '<RelTime>0:00:05</RelTime>' : '<ok/>');
    });
  });
  await new Promise((r) => tv.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + tv.address().port;
  const tvs = TV.create({ fetch: globalThis.fetch });
  const device = { name: 'Stand-in', location: base + '/d.xml', host: TV.addressFor(null) || '127.0.0.1', controlUrl: base + '/avt', renderingUrl: '' };
  await tvs.play(device, file, 'A <clean> copy');
  assert.deepStrictEqual(said.slice(0, 3), ['Stop', 'SetAVTransportURI', 'Play']);
  assert.ok(said.includes('got 206 1000 DLNA.ORG_OP=01;'), said.join(' | '));
  assert.ok(said.includes('got 206 bytes 299000-299999/300000'), said.join(' | '));
  assert.ok(said.includes('wrong 404'), said.join(' | '));
  const st = await tvs.state();
  assert.strictEqual(st.position, 5000);
  assert.ok(st.fetched && st.share > 0.99);
  assert.deepStrictEqual(await tvs.control('pause'), { ok: true });
  assert.deepStrictEqual(await tvs.control('stop'), { ok: true });
  assert.strictEqual(await tvs.state(), null);
  tv.close();
  console.log('passed tv');
})().catch((e) => { console.log('FAILED tv: ' + (e && e.stack || e)); process.exit(1); });
