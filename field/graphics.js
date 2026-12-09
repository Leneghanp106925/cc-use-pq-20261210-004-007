const colors = {
  unseen: '#a3a59c', stale: '#94692e', review: '#894970', replacement: '#734d43',
  normal: '#316c51', urgent: '#993f32', dry: '#a66d23',
};

function line(ctx, x1, y1, x2, y2) {
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

export function paintMap(canvas, layout, overview, focus, names) {
  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.fillStyle = '#e7ebdc';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const nodes = new Map([...layout.plots, ...layout.stations].map(row => [row.id, row]));
  const risk = new Map(overview.plots.map(row => [row.id, row.risk.code]));
  const scale = Math.min(canvas.width / 420, canvas.height / 190);
  ctx.save();
  ctx.scale(scale, scale);
  for (const [a, b, , grade] of layout.segments) {
    const left = nodes.get(a);
    const right = nodes.get(b);
    ctx.lineWidth = 2;
    ctx.strokeStyle = grade > 38 ? '#916941' : '#829481';
    ctx.setLineDash(grade > 38 ? [4, 4] : []);
    line(ctx, left.x, left.y, right.x, right.y);
  }
  ctx.setLineDash([]);
  ctx.font = '12px sans-serif';
  for (const [id, row] of nodes) {
    const mark = risk.get(id);
    ctx.fillStyle = mark ? colors[mark] : '#2c5873';
    ctx.beginPath();
    ctx.arc(row.x, row.y, id === focus ? 8 : 5, 0, Math.PI * 2);
    ctx.fill();
    if (id === focus) {
      ctx.strokeStyle = '#11251f';
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    ctx.fillStyle = '#1c302a';
    ctx.fillText(names ? row.name : row.id, row.x - 8, row.y + 19);
  }
  ctx.restore();
}

function axes(ctx, w, h) {
  ctx.fillStyle = '#fbfcf6';
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = '#d1d9cd';
  ctx.font = '11px system-ui';
  for (const value of [0, 25, 50, 75, 100]) {
    const y = 14 + (100 - value) / 100 * (h - 42);
    ctx.fillStyle = '#3d554e';
    ctx.fillText(String(value), 6, y + 4);
    line(ctx, 35, y, w - 16, y);
  }
}

export function chartPoints(records, w, h) {
  const times = records.map(row => Date.parse(row.at));
  const start = times[0] ?? 0;
  const length = Math.max(1, (times.at(-1) ?? start) - start);
  return records.map((row, index) => ({
    x: 37 + (times[index] - start) / length * (w - 56),
    moisture: 14 + (100 - row.moisture) / 100 * (h - 42),
    survival: 14 + (100 - row.survival) / 100 * (h - 42),
    gap: index > 0 && times[index] - times[index - 1] > 3 * 24 * 3600000,
  }));
}

export function paintTrend(canvas, records) {
  const ctx = canvas.getContext('2d', { alpha: false });
  const { width, height } = canvas;
  axes(ctx, width, height);
  const points = chartPoints(records, width, height);
  for (const [key, color] of [['moisture', '#276687'], ['survival', '#408048']]) {
    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    for (const [index, point] of points.entries()) {
      const previous = points[index - 1];
      if (previous && !point.gap) line(ctx, previous.x, previous[key], point.x, point[key]);
      ctx.beginPath();
      ctx.arc(point.x, point[key], 3, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}
