const OMR = (() => {
  const FORM_W = 210;
  const FORM_H = 297;

  // form.html köşe merkezleri (mm)
  const DST_TL = { x: 17.5, y: 17.5 };
  const DST_TR = { x: 192.5, y: 17.5 };
  const DST_BR = { x: 192.5, y: 279.5 }; // daire
  const DST_BL = { x: 17.5, y: 279.5 };

  function toGrayscale(imageData) {
    const { data, width, height } = imageData;
    const gray = new Uint8Array(width * height);
    for (let i = 0; i < width * height; i++) {
      const idx = i * 4;
      gray[i] = (data[idx] * 0.299 + data[idx + 1] * 0.587 + data[idx + 2] * 0.114) | 0;
    }
    return gray;
  }

  function threshold(gray) {
    let sum = 0;
    for (let i = 0; i < gray.length; i++) sum += gray[i];
    const mean = sum / gray.length;
    const thresh = Math.max(45, Math.min(200, mean * 0.78));
    const bin = new Uint8Array(gray.length);
    for (let i = 0; i < gray.length; i++) {
      bin[i] = gray[i] < thresh ? 1 : 0;
    }
    return bin;
  }

  function findCornerMarkers(bin, width, height) {
    const visited = new Uint8Array(width * height);
    const candidates = [];
    const stack = [];
    const minArea = (width * height) * 0.00025;
    const maxArea = (width * height) * 0.08;

    for (let y = 2; y < height - 2; y += 2) {
      for (let x = 2; x < width - 2; x += 2) {
        const start = y * width + x;
        if (bin[start] !== 1 || visited[start]) continue;

        let minX = x, maxX = x, minY = y, maxY = y;
        let area = 0, sumX = 0, sumY = 0;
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

          const n1 = p - 1, n2 = p + 1, n3 = p - width, n4 = p + width;
          if (n1 >= 0 && bin[n1] === 1 && !visited[n1]) { visited[n1] = 1; stack.push(n1); }
          if (n2 < bin.length && bin[n2] === 1 && !visited[n2]) { visited[n2] = 1; stack.push(n2); }
          if (n3 >= 0 && bin[n3] === 1 && !visited[n3]) { visited[n3] = 1; stack.push(n3); }
          if (n4 < bin.length && bin[n4] === 1 && !visited[n4]) { visited[n4] = 1; stack.push(n4); }
        }

        const bw = maxX - minX + 1;
        const bh = maxY - minY + 1;
        const ratio = bw / (bh || 1);
        const fill = area / ((bw * bh) || 1);

        if (area >= minArea && area <= maxArea && ratio > 0.55 && ratio < 1.65 && fill > 0.15 && fill < 0.9) {
          const cx = sumX / area;
          const cy = sumY / area;

          const padX = Math.max(2, Math.round(bw * 0.22));
          const padY = Math.max(2, Math.round(bh * 0.22));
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

    const frameTargets = [
      { x: 0, y: 0 },
      { x: width, y: 0 },
      { x: width, y: height },
      { x: 0, y: height }
    ];
    const picked = [];
    const used = new Set();
    for (const t of frameTargets) {
      let bestIdx = -1, bestDist = Infinity;
      for (let i = 0; i < candidates.length; i++) {
        if (used.has(i)) continue;
        const d = Math.hypot(candidates[i].cx - t.x, candidates[i].cy - t.y);
        if (d < bestDist) { bestDist = d; bestIdx = i; }
      }
      if (bestIdx >= 0) { used.add(bestIdx); picked.push(candidates[bestIdx]); }
    }
    if (picked.length !== 4) return null;

    const tl = picked.reduce((a, b) => (a.cx + a.cy < b.cx + b.cy ? a : b));
    const br = picked.reduce((a, b) => (a.cx + a.cy > b.cx + b.cy ? a : b));
    const rem = picked.filter((p) => p !== tl && p !== br);
    if (rem.length !== 2) return null;
    const tr = rem[0].cx - rem[0].cy > rem[1].cx - rem[1].cy ? rem[0] : rem[1];
    const bl = tr === rem[0] ? rem[1] : rem[0];

    return [tl, tr, br, bl];
  }

  function computeHomography(src, dst) {
    const A = [], b = [];
    for (let i = 0; i < 4; i++) {
      const { x: sx, y: sy } = src[i];
      const { x: dx, y: dy } = dst[i];
      A.push([sx, sy, 1, 0, 0, 0, -dx * sx, -dx * sy]); b.push(dx);
      A.push([0, 0, 0, sx, sy, 1, -dy * sx, -dy * sy]); b.push(dy);
    }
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
    const h = new Array(n).fill(0);
    for (let i = n - 1; i >= 0; i--) {
      let s = M[i][n];
      for (let j = i + 1; j < n; j++) s -= M[i][j] * h[j];
      h[i] = s / (M[i][i] || 1e-9);
    }
    h.push(1);
    return h;
  }

  function sampleFillMm(bin, width, height, H, mmX, mmY, radiusPx = 5) {
    const denom = H[6] * mmX + H[7] * mmY + H[8];
    if (!denom) return 0;
    const px = Math.round((H[0] * mmX + H[1] * mmY + H[2]) / denom);
    const py = Math.round((H[3] * mmX + H[4] * mmY + H[5]) / denom);

    let black = 0, total = 0;
    for (let dy = -radiusPx; dy <= radiusPx; dy++) {
      for (let dx = -radiusPx; dx <= radiusPx; dx++) {
        if (dx * dx + dy * dy > radiusPx * radiusPx) continue;
        const sx = px + dx, sy = py + dy;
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
    const gray = toGrayscale(ctx.getImageData(0, 0, w, h));
    const bin = threshold(gray);

    const corners = findCornerMarkers(bin, w, h);
    if (!corners) return { status: 'no_markers' };

    // findCornerMarkers sırasıyla kamera görüntüsünün TL, TR, BR, BL
    // köşelerini döndürür. Formdaki daire, formun sağ alt köşesidir.
    // Dairenin görüntüde bulunduğu köşeye göre formun yönünü otomatik düzelt.
    const circleIdx = corners.findIndex((c) => c.isCircle);
    if (circleIdx === -1) return { status: 'no_circle', corners };

    const sourceOrderByCircle = {
      0: [2, 3, 0, 1], // Formun sağ altı görüntünün sol üstünde
      1: [3, 0, 1, 2], // Formun sağ altı görüntünün sağ üstünde
      2: [0, 1, 2, 3], // Normal dikey yön
      3: [1, 2, 3, 0]  // Formun sağ altı görüntünün sol altında
    };

    const sourceOrder = sourceOrderByCircle[circleIdx];
    if (!sourceOrder) {
      return { status: 'wrong_orientation', corners, circleIdx };
    }

    // Formdaki TL, TR, BR, BL noktalarının kamera görüntüsündeki karşılıkları.
    const srcPts = sourceOrder.map((index) => corners[index]);
    const dstPts = [DST_TL, DST_TR, DST_BR, DST_BL];
    const H = computeHomography(dstPts, srcPts);

    // ÖĞRENCİ NUMARASI: her satırda en koyu baloncuğu bul.
    let studentNo = '';
    const digitFills = [];
    const digitAllFills = [];

    for (let row = 0; row < 9; row++) {
      let bestVal = 0;
      let bestFill = -1;
      const rowFills = [];

      for (let val = 0; val < 10; val++) {
        const fill = sampleFillMm(
          bin, w, h, H,
          60 + val * 10,
          62 + row * 8,
          4
        );
        rowFills.push(Number(fill.toFixed(3)));

        if (fill > bestFill) {
          bestFill = fill;
          bestVal = val;
        }
      }

      digitAllFills.push(rowFills);
      digitFills.push(Number(bestFill.toFixed(3)));

      // Düşük eşik yalnızca ilk deneme içindir; doluluk değerlerini
      // konsolda inceleyerek gerekirse kalibre etmek gerekir.
      studentNo += bestFill > 0.12 ? String(bestVal) : '?';
    }

    // CEVAPLARI OKUMA
    const options = ['A', 'B', 'C', 'D', 'E'];
    const colStarts = [25, 82.5, 140];
    const answers = [];
    const answerFills = [];

    for (let q = 0; q < 25; q++) {
      const col = Math.floor(q / 10);
      const row = q % 10;
      const startX = colStarts[col];
      const startY = 145 + row * 13;
      const picked = [];
      const rowFills = [];

      for (let option = 0; option < 5; option++) {
        const fill = sampleFillMm(
          bin, w, h, H,
          startX + 6 + option * 9,
          startY,
          5
        );
        rowFills.push(Number(fill.toFixed(3)));
        if (fill > 0.22) picked.push(options[option]);
      }

      answerFills.push(rowFills);
      if (picked.length === 0) answers.push('BLANK');
      else if (picked.length === 1) answers.push(picked[0]);
      else answers.push('MULTI');
    }

    return {
      status: 'ok',
      studentNo,
      digitFills,
      digitAllFills,
      answers,
      answerFills,
      corners,
      circleIdx
    };
  }

  return { processFrame, FORM_W, FORM_H };
})();
