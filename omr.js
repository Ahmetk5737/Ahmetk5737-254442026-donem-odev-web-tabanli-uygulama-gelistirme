const OMR = (() => {
  function toGrayscale(imageData) {
    const { data, width, height } = imageData;
    const gray = new Uint8Array(width * height);
    for (let i = 0; i < width * height; i++) {
      const idx = i * 4;
      gray[i] = (data[idx] * 0.299 + data[idx + 1] * 0.587 + data[idx + 2] * 0.114) | 0;
    }
    return gray;
  }

  function threshold(gray, width, height) {
    let sum = 0;
    for (let i = 0; i < gray.length; i++) sum += gray[i];
    const mean = sum / gray.length;
    const thresh = Math.max(55, Math.min(180, mean * 0.72));
    const bin = new Uint8Array(width * height);
    for (let i = 0; i < gray.length; i++) {
      bin[i] = gray[i] < thresh ? 1 : 0;
    }
    return bin;
  }

  function findCornerMarkers(bin, width, height) {
    const visited = new Uint8Array(width * height);
    const candidates = [];
    const stack = [];
    const minArea = (width * height) * 0.0005;
    const maxArea = (width * height) * 0.03;

    for (let y = 2; y < height - 2; y += 2) {
      for (let x = 2; x < width - 2; x += 2) {
        const start = y * width + x;
        if (bin[start] !== 1 || visited[start]) continue;

        let minX = x, maxX = x, minY = y, maxY = y;
        let area = 0;
        let sumX = 0, sumY = 0;
        stack.push(start);
        visited[start] = 1;

        while (stack.length > 0) {
          const p = stack.pop();
          const py = (p / width) | 0;
          const px = p - py * width;
          area++;
          sumX += px;
          sumY += py;
          if (px < minX) minX = px;
          if (px > maxX) maxX = px;
          if (py < minY) minY = py;
          if (py > maxY) maxY = py;

          const neighbors = [p - 1, p + 1, p - width, p + width];
          for (const n of neighbors) {
            if (n >= 0 && n < bin.length && bin[n] === 1 && !visited[n]) {
              visited[n] = 1;
              stack.push(n);
            }
          }
        }

        const bw = maxX - minX + 1;
        const bh = maxY - minY + 1;
        const ratio = bw / (bh || 1);
        const bboxArea = bw * bh;
        const fill = area / (bboxArea || 1);

        if (area >= minArea && area <= maxArea && ratio > 0.65 && ratio < 1.45 && fill > 0.25 && fill < 0.78) {
          const cx = sumX / area;
          const cy = sumY / area;

          const cCheck = [
            bin[(minY + 2) * width + (minX + 2)],
            bin[(minY + 2) * width + (maxX - 2)],
            bin[(maxY - 2) * width + (minX + 2)],
            bin[(maxY - 2) * width + (maxX - 2)]
          ];
          const cornerHits = cCheck.reduce((a, b) => a + b, 0);
          const isCircle = cornerHits <= 1;

          candidates.push({ cx, cy, area, bw, bh, isCircle });
        }
      }
    }

    if (candidates.length < 4) return null;

    const targets = [
      { x: 0, y: 0 },
      { x: width, y: 0 },
      { x: width, y: height },
      { x: 0, y: height }
    ];

    const chosen = [];
    const used = new Set();
    for (const t of targets) {
      let bestIdx = -1;
      let bestDist = Infinity;
      for (let i = 0; i < candidates.length; i++) {
        if (used.has(i)) continue;
        const d = Math.hypot(candidates[i].cx - t.x, candidates[i].cy - t.y);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = i;
        }
      }
      if (bestIdx >= 0) {
        used.add(bestIdx);
        chosen.push(candidates[bestIdx]);
      }
    }
    return chosen.length === 4 ? chosen : null;
  }

  function computeHomography(src, dst) {
    const A = [];
    const b = [];
    for (let i = 0; i < 4; i++) {
      const { x: sx, y: sy } = src[i];
      const { x: dx, y: dy } = dst[i];
      A.push([sx, sy, 1, 0, 0, 0, -dx * sx, -dx * sy]);
      b.push(dx);
      A.push([0, 0, 0, sx, sy, 1, -dy * sx, -dy * sy]);
      b.push(dy);
    }
    const h = solveLinear8(A, b);
    h.push(1);
    return h;
  }

  function solveLinear8(A, b) {
    const n = 8;
    const M = A.map((row, i) => [...row, b[i]]);
    for (let i = 0; i < n; i++) {
      let maxRow = i;
      for (let k = i + 1; k < n; k++) {
        if (Math.abs(M[k][i]) > Math.abs(M[maxRow][i])) maxRow = k;
      }
      [M[i], M[maxRow]] = [M[maxRow], M[i]];
      for (let k = i + 1; k < n; k++) {
        const c = -M[k][i] / (M[i][i] || 1e-9);
        for (let j = i; j <= n; j++) M[k][j] += c * M[i][j];
      }
    }
    const x = new Array(n).fill(0);
    for (let i = n - 1; i >= 0; i--) {
      let s = M[i][n];
      for (let j = i + 1; j < n; j++) s -= M[i][j] * x[j];
      x[i] = s / (M[i][i] || 1e-9);
    }
    return x;
  }

  function sampleFill(bin, width, height, Hinv, nx, ny, radius = 6) {
    let black = 0, total = 0;
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        if (dx * dx + dy * dy > radius * radius) continue;
        const wx = nx + dx;
        const wy = ny + dy;
        const denom = Hinv[6] * wx + Hinv[7] * wy + Hinv[8];
        const sx = Math.round((Hinv[0] * wx + Hinv[1] * wy + Hinv[2]) / denom);
        const sy = Math.round((Hinv[3] * wx + Hinv[4] * wy + Hinv[5]) / denom);
        if (sx >= 0 && sx < width && sy >= 0 && sy < height) {
          black += bin[sy * width + sx];
          total++;
        }
      }
    }
    return total ? black / total : 0;
  }

  function processFrame(canvas) {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const w = canvas.width;
    const h = canvas.height;
    const imgData = ctx.getImageData(0, 0, w, h);
    const gray = toGrayscale(imgData);
    const bin = threshold(gray, w, h);
    const corners = findCornerMarkers(bin, w, h);

    if (!corners) return { status: 'no_markers' };

    const circleIdx = corners.findIndex((c) => c.isCircle);
    if (circleIdx === -1) return { status: 'no_circle' };

    if (circleIdx !== 1) {
      return { status: 'wrong_orientation', corners };
    }

    const W = 700, H = 1000;
    const dstPts = [
      { x: 0, y: 0 },
      { x: W, y: 0 },
      { x: W, y: H },
      { x: 0, y: H }
    ];
    const srcOrdered = [
      { x: corners[3].cx, y: corners[3].cy },
      { x: corners[0].cx, y: corners[0].cy },
      { x: corners[1].cx, y: corners[1].cy },
      { x: corners[2].cx, y: corners[2].cy }
    ];

    const Hinv = computeHomography(dstPts, srcOrdered);

    let studentNo = '';
    const numStartX = 165, numStartY = 175, numStepX = 28, numStepY = 26;
    for (let col = 0; col < 9; col++) {
      let bestDigit = '0';
      let bestFill = 0;
      for (let digit = 0; digit < 10; digit++) {
        const f = sampleFill(bin, w, h, Hinv, numStartX + col * numStepX, numStartY + digit * numStepY, 5);
        if (f > bestFill) {
          bestFill = f;
          bestDigit = String(digit);
        }
      }
      studentNo += bestFill > 0.35 ? bestDigit : '?';
    }

    const options = ['A', 'B', 'C', 'D', 'E'];
    const answers = [];
    const colStarts = [
      { x: 95, y: 505, count: 10 },
      { x: 300, y: 505, count: 10 },
      { x: 505, y: 505, count: 5 }
    ];

    for (const col of colStarts) {
      for (let r = 0; r < col.count; r++) {
        const picked = [];
        for (let o = 0; o < 5; o++) {
          const f = sampleFill(bin, w, h, Hinv, col.x + o * 30, col.y + r * 41, 6);
          if (f > 0.38) picked.push(options[o]);
        }
        if (picked.length === 0) answers.push('BLANK');
        else if (picked.length === 1) answers.push(picked[0]);
        else answers.push('MULTI');
      }
    }

    return { status: 'ok', studentNo, answers, corners };
  }

  return { processFrame };
})();