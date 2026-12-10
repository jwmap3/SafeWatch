'use strict';
// Puts small pictures from a video together into one sheet for Claude to look at, each with its time printed in its
// top-left corner, as the phone app does (SupercleanRun.sheetOf). Runs hidden, out of the way of the window.
(function () {
  const CELL_W = 320;
  const CELL_H = 180;

  async function sheet(jpegs, labels, across, down) {
    const canvas = new OffscreenCanvas(CELL_W * across, CELL_H * down);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.font = 'bold 18px monospace';
    ctx.textBaseline = 'alphabetic';
    for (let i = 0; i < jpegs.length; i++) {
      const left = (i % across) * CELL_W;
      const top = Math.floor(i / across) * CELL_H;
      try {
        const bitmap = await createImageBitmap(new Blob([jpegs[i]], { type: 'image/jpeg' }));
        // Fitted inside its cell, keeping its shape.
        const scale = Math.min(CELL_W / bitmap.width, CELL_H / bitmap.height);
        const w = Math.round(bitmap.width * scale), h = Math.round(bitmap.height * scale);
        ctx.drawImage(bitmap, left + (CELL_W - w) / 2, top + (CELL_H - h) / 2, w, h);
        bitmap.close();
      } catch (e) { /* a picture that could not be read stays black */ }
      const label = labels[i] || '';
      ctx.fillStyle = 'rgba(0,0,0,0.8)';
      ctx.fillRect(left, top, ctx.measureText(label).width + 10, 24);
      ctx.fillStyle = '#fff';
      ctx.fillText(label, left + 5, top + 19);
      ctx.fillStyle = 'rgb(60,60,60)';
      ctx.fillRect(left, top, 1, CELL_H);
      ctx.fillRect(left, top, CELL_W, 1);
    }
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.72 });
    return new Uint8Array(await blob.arrayBuffer());
  }

  workerLink.onSheet((id, jpegs, labels, across, down) => {
    sheet(jpegs, labels, across, down).then((jpeg) => workerLink.done(id, jpeg), () => workerLink.done(id, null));
  });
  workerLink.ready();
})();
