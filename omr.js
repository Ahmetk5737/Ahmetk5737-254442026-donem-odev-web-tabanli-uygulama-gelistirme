const OMR = (() => {
  // form.html (A4: 210mm x 297mm) köşe merkezleri
  const FORM_W = 210;
  const FORM_H = 297;
  const DST_MARKERS = [
    { x: 17.5, y: 17.5 },   // TL (kare)
    { x: 192.5, y: 17.5 },  // TR (kare)
    { x: 192.5, y: 279.5 }, // BR (daire)
    { x: 17.5, y: 279.5 }   // BL (kare)
  ];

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
    const thresh = Math.max(55, Math.min(185, mean * 0.74));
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
    const minArea = (width * height) * 0.0004;
    const maxArea = (width * height) * 0.04;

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
        const fill = area / ((bw * bh) || 1);

        if (area >= minArea && area <= maxArea && ratio > 0.65 && ratio < 1.45 && fill > 0.22 && fill < 0.80) {
          const cx = sumX / area;
          const cy = sumY / area;

          const padX = Math.max(2, Math.round(bw * 0.18));
          const padY = Math.max(2, Math.round(bh * 0.18));
          const cCheck = [
            bin[Math.min(height - 1, minY + padY) * width + Math.min(width - 1, minX + padX)],
            bin[Math.min(height - 1, minY + padY) * width + Math.max(0, maxX - padX)],
            bin[Math.max(0, maxY - padY) * width + Math.min(width - 1, minX + padX)],
            bin[Math.max(0, maxY - padY) * width + Math.max(0, maxX - padX)]
          ];
          const isCircle = cCheck.reduce((a, b) => a + b, 0) <= 1;

          candidates.push({ cx, cy, area, isCircle });
        }
      }
    }

    if (candidates.length < 4) return null;

    // Kamera görüntüsündeki 4 köşeye en yakın adayları seç
    const frameCorners = [
      { x: 0, y: 0 },          // Cam TL
      { x: width, y: 0 },      // Cam TR
      { x: width, y: height }, // Cam BR
      { x: 0, y: height }      // Cam BL
    ];

    const picked = [];
    const used = new Set();
    for (const fc of frameCorners) {
      let bestIdx = -1;
      let bestDist = Infinity;
      for (let i = 0; i < candidates.length; i++) {
        if (used.has(i)) continue;
        const d = Math.hypot(candidates[i].cx - fc.x, candidates[i].cy - fc.y);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = i;
        }
      }
      if (bestIdx >= 0) {
        used.add(bestIdx);
        picked.push(candidates[bestIdx]);
      }
    }
    return picked.length === 4 ? picked : null;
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

  function sampleFillMm(bin, width, height, H, mmX, mmY, radiusPx = 5) {
    const denom = H[6] * mmX + H[7] * mmY + H[8];
    const px = Math.round((H[0] * mmX + H[1] * mmY + H[2]) / denom);
    const py = Math.round((H[3] * mmX + H[4] * mmY + H[5]) / denom);

    let black = 0, total = 0;
    for (let dy = -radiusPx; dy <= radiusPx; dy++) {
      for (let dx = -radiusPx; dx <= radiusPx; dx++) {
        if (dx * dx + dy * dy > radiusPx * radiusPx) continue;
        const sx = px + dx;
        const sy = py + dy;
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

    // [Cam TL, Cam TR, Cam BR, Cam BL]
    const cam = findCornerMarkers(bin, w, h);
    if (!cam) return { status: 'no_markers' };

    const circleIdx = cam.findIndex((c) => c.isCircle);
    if (circleIdx === -1) return { status: 'no_circle' };

    // Üst kenar kameranın SOLUNA bakıyorsa formun daire köşesi (BR) Cam TR'de (index 1) olmalı
    if (circleIdx !== 1) {
      return { status: 'wrong_orientation', corners: cam };
    }

    // Form köşelerini kamera köşelerine eşle:
    // Form TL -> Cam BL (3), Form TR -> Cam TL (0), Form BR -> Cam TR (1), Form BL -> Cam BR (2)
    const srcCamPts = [
      { x: cam[3].cx, y: cam[3].cy },
      { x: cam[0].cx, y: cam[0].cy },
      { x: cam[1].cx, y: cam[1].cy },
      { x: cam[2].cx, y: cam[2].cy }
    ];

    // mm -> piksel homografisi
    const H = computeHomography(DST_MARKERS, srcCamPts);

    // 9 haneli öğrenci numarası: row = hane (0..8), val = rakam (0..9)
    let studentNo = '';
    for (let row = 0; row < 9; row++) {
      let bestVal = -1;
      let bestFill = 0;
      for (let val = 0; val < 10; val++) {
        const mmX = 60 + val * 10;
        const mmY = 62 + row * 8;
        const f = sampleFillMm(bin, w, h, H, mmX, mmY, 5);
        if (f > bestFill) {
          bestFill = f;
          bestVal = val;
        }
      }
      studentNo += bestFill > 0.36 && bestVal >= 0 ? String(bestVal) : '?';
    }

    // 25 soru x 5 seçenek (A-E)
    const options = ['A', 'B', 'C', 'D', 'E'];
    const colStarts = [25, 82.5, 140];
    const answers = [];

    for (let q = 0; q < 25; q++) {
      const col = Math.floor(q / 10);
      const row = q % 10;
      const startX = colStarts[col];
      const startY = 145 + row * 13;

      const picked = [];
      for (let o = 0; o < 5; o++) {
        const mmX = startX + 6 + o * 9;
        const f = sampleFillMm(bin, w, h, H, mmX, startY, 5);
        if (f > 0.38) picked.push(options[o]);
      }

      if (picked.length === 0) answers.push('BLANK');
      else if (picked.length === 1) answers.push(picked[0]);
      else answers.push('MULTI');
    }

    return { status: 'ok', studentNo, answers, corners: cam };
  }

  return { processFrame, FORM_W, FORM_H };
})();
