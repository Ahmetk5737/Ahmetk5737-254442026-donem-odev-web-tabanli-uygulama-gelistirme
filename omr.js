const OMR = (() => {
  const FORM_W = 210;
  const FORM_H = 297;

  // form.html dosyasındaki dört işaretin merkezleri (mm).
  const DST_TL = { x: 17.5, y: 17.5 };
  const DST_TR = { x: 192.5, y: 17.5 };
  const DST_BR = { x: 192.5, y: 279.5 }; // sağ alt: daire
  const DST_BL = { x: 17.5, y: 279.5 };

  function toGrayscale(imageData) {
    const { data, width, height } = imageData;
    const gray = new Uint8Array(width * height);
    for (let i = 0; i < gray.length; i++) {
      const k = i * 4;
      gray[i] = (data[k] * 0.299 + data[k + 1] * 0.587 + data[k + 2] * 0.114) | 0;
    }
    return gray;
  }

  function threshold(gray) {
    // Aydınlık/koyu kamera görüntülerinde eşik değerini otomatik belirle.
    let sum = 0;
    for (let i = 0; i < gray.length; i++) sum += gray[i];
    const mean = sum / gray.length;
    const value = Math.max(55, Math.min(190, mean * 0.78));
    const bin = new Uint8Array(gray.length);
    for (let i = 0; i < gray.length; i++) bin[i] = gray[i] < value ? 1 : 0;
    return { bin, value, mean };
  }

  function findCornerMarkers(bin, width, height) {
    const visited = new Uint8Array(width * height);
    const candidates = [];
    const stack = [];
    const minArea = width * height * 0.0002;
    const maxArea = width * height * 0.09;

    for (let y = 2; y < height - 2; y += 2) {
      for (let x = 2; x < width - 2; x += 2) {
        const start = y * width + x;
        if (!bin[start] || visited[start]) continue;
        let minX = x, maxX = x, minY = y, maxY = y;
        let area = 0, sumX = 0, sumY = 0;
        stack.push(start);
        visited[start] = 1;

        while (stack.length) {
          const p = stack.pop();
          const py = (p / width) | 0;
          const px = p - py * width;
          area++; sumX += px; sumY += py;
          if (px < minX) minX = px;
          if (px > maxX) maxX = px;
          if (py < minY) minY = py;
          if (py > maxY) maxY = py;
          const ns = [p - 1, p + 1, p - width, p + width];
          for (const n of ns) {
            if (n < 0 || n >= bin.length || visited[n] || !bin[n]) continue;
            // Satırın başından sonuna taşan yatay komşuları engelle.
            if ((n === p - 1 && px === 0) || (n === p + 1 && px === width - 1)) continue;
            visited[n] = 1;
            stack.push(n);
          }
        }

        const bw = maxX - minX + 1;
        const bh = maxY - minY + 1;
        const ratio = bw / Math.max(1, bh);
        const fill = area / Math.max(1, bw * bh);
        if (area < minArea || area > maxArea || ratio < 0.55 || ratio > 1.65 || fill < 0.12 || fill > 0.9) continue;

        // Şekil ayrımı: karenin dört iç köşesi siyah çerçeveye denk gelir;
        // dairede aynı dört nokta dairenin dışında, beyaz bölgede kalır.
        const padX = Math.max(1, Math.round(bw * 0.10));
        const padY = Math.max(1, Math.round(bh * 0.10));
        const cornerPixels = [
          bin[(minY + padY) * width + (minX + padX)],
          bin[(minY + padY) * width + (maxX - padX)],
          bin[(maxY - padY) * width + (minX + padX)],
          bin[(maxY - padY) * width + (maxX - padX)]
        ];
        const cornerScore = cornerPixels.reduce((sum, value) => sum + value, 0);
        candidates.push({
          cx: sumX / area,
          cy: sumY / area,
          area,
          bbox: { minX, minY, maxX, maxY, width: bw, height: bh },
          fill,
          cornerScore,
          isCircle: cornerScore <= 1
        });
      }
    }

    if (candidates.length < 4) return null;

    // Görüntünün dört köşesine en yakın dört büyük işareti seç.
    const targets = [
      { x: 0, y: 0 }, { x: width, y: 0 },
      { x: width, y: height }, { x: 0, y: height }
    ];
    const picked = [];
    const used = new Set();
    for (const target of targets) {
      let best = -1, bestScore = Infinity;
      for (let i = 0; i < candidates.length; i++) {
        if (used.has(i)) continue;
        const c = candidates[i];
        const d = Math.hypot(c.cx - target.x, c.cy - target.y);
        if (d < bestScore) { bestScore = d; best = i; }
      }
      if (best >= 0) { used.add(best); picked.push(candidates[best]); }
    }
    if (picked.length !== 4) return null;

    // Sıralama daima [sol-üst, sağ-üst, sağ-alt, sol-alt].
    const sorted = [...picked].sort((a, b) => a.cy - b.cy);
    const top = sorted.slice(0, 2).sort((a, b) => a.cx - b.cx);
    const bottom = sorted.slice(2, 4).sort((a, b) => b.cx - a.cx);
    return [top[0], top[1], bottom[0], bottom[1]];
  }

  function computeHomography(src, dst) {
    const A = [], b = [];
    for (let i = 0; i < 4; i++) {
      const { x: sx, y: sy } = src[i];
      const { x: dx, y: dy } = dst[i];
      A.push([sx, sy, 1, 0, 0, 0, -dx * sx, -dx * sy]); b.push(dx);
      A.push([0, 0, 0, sx, sy, 1, -dy * sx, -dy * sy]); b.push(dy);
    }
    const M = A.map((row, i) => [...row, b[i]]);
    for (let i = 0; i < 8; i++) {
      let pivot = i;
      for (let r = i + 1; r < 8; r++) if (Math.abs(M[r][i]) > Math.abs(M[pivot][i])) pivot = r;
      [M[i], M[pivot]] = [M[pivot], M[i]];
      if (Math.abs(M[i][i]) < 1e-10) throw new Error('Köşe dönüşümü çözülemedi.');
      for (let r = i + 1; r < 8; r++) {
        const factor = M[r][i] / M[i][i];
        for (let c = i; c <= 8; c++) M[r][c] -= factor * M[i][c];
      }
    }
    const h = Array(8).fill(0);
    for (let i = 7; i >= 0; i--) {
      let s = M[i][8];
      for (let j = i + 1; j < 8; j++) s -= M[i][j] * h[j];
      h[i] = s / M[i][i];
    }
    return [...h, 1];
  }

  function mapMmToPixel(H, mmX, mmY) {
    const den = H[6] * mmX + H[7] * mmY + H[8];
    if (!Number.isFinite(den) || Math.abs(den) < 1e-9) return { x: null, y: null };
    const x = (H[0] * mmX + H[1] * mmY + H[2]) / den;
    const y = (H[3] * mmX + H[4] * mmY + H[5]) / den;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return { x: null, y: null };
    return { x, y };
  }

  function sampleFillMm(bin, width, height, H, mmX, mmY, radiusPx = 5) {
    const p = mapMmToPixel(H, mmX, mmY);
    if (p.x === null || p.y === null) {
      return { fill: 0, point: p, inFrame: false };
    }
    const px = Math.round(p.x), py = Math.round(p.y);
    let black = 0, total = 0;
    for (let dy = -radiusPx; dy <= radiusPx; dy++) {
      for (let dx = -radiusPx; dx <= radiusPx; dx++) {
        if (dx * dx + dy * dy > radiusPx * radiusPx) continue;
        const x = px + dx, y = py + dy;
        if (x >= 0 && x < width && y >= 0 && y < height) {
          black += bin[y * width + x]; total++;
        }
      }
    }
    return { fill: total ? black / total : 0, point: p, inFrame: p.x >= 0 && p.x < width && p.y >= 0 && p.y < height };
  }

  function processFrame(canvas) {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const width = canvas.width, height = canvas.height;
    const gray = toGrayscale(ctx.getImageData(0, 0, width, height));
    const thresholdInfo = threshold(gray);
    const bin = thresholdInfo.bin;
    const corners = findCornerMarkers(bin, width, height);
    if (!corners) return { status: 'no_markers', debug: { width, height, threshold: thresholdInfo.value } };

    // Bu formda yön dairesi sağ alt köşededir: sıralı köşelerde indeks 2.
    const circleIdx = corners.findIndex(c => c.isCircle);
    if (circleIdx !== 2) {
      return { status: 'wrong_orientation', corners, circleIdx, debug: { markerFills: corners.map(c => c.fill) } };
    }

    let H;
    try {
      // Homografi: form üzerindeki mm koordinatlarını kamera pikseline dönüştürür.
      // findCornerMarkers köşeleri { cx, cy } olarak döndürür;
      // computeHomography ise { x, y } bekler. Önce doğru alan adlarına çevir.
      const cornerPoints = corners.map((corner) => ({
        x: Number(corner.cx),
        y: Number(corner.cy)
      }));

      if (cornerPoints.some((point) => !Number.isFinite(point.x) || !Number.isFinite(point.y))) {
        return { status: 'invalid_corners', corners, error: 'Köşe koordinatları sayısal değil.' };
      }

      H = computeHomography(
        [DST_TL, DST_TR, DST_BR, DST_BL],
        cornerPoints
      );

      if (!H.every(Number.isFinite)) {
        return { status: 'homography_error', corners, error: 'Perspektif dönüşümü geçersiz sayı üretti.' };
      }
    } catch (error) {
      return { status: 'homography_error', corners, error: error.message };
    }

    let studentNo = '';
    const digitFills = [];
    const studentSamples = [];
    const allDigitFills = [];
    for (let row = 0; row < 9; row++) {
      const rowFills = [];
      let bestVal = 0, bestFill = -1, bestPoint = null;
      for (let val = 0; val < 10; val++) {
        const sample = sampleFillMm(bin, width, height, H, 60 + val * 10, 62 + row * 8, 5);
        rowFills.push(Number(sample.fill.toFixed(3)));
        if (sample.fill > bestFill) { bestFill = sample.fill; bestVal = val; bestPoint = sample.point; }
      }
      allDigitFills.push(rowFills);
      digitFills.push(Number(bestFill.toFixed(3)));
      studentSamples.push({ row: row + 1, value: bestVal, x: bestPoint.x, y: bestPoint.y, fill: bestFill });
      studentNo += bestFill > 0.16 ? String(bestVal) : '?';
    }

    const options = ['A', 'B', 'C', 'D', 'E'];
    const colStarts = [25, 82.5, 140];
    const answers = [];
    for (let q = 0; q < 25; q++) {
      const col = Math.floor(q / 10), row = q % 10;
      const startX = colStarts[col], startY = 145 + row * 13;
      const picked = [];
      for (let o = 0; o < 5; o++) {
        const sample = sampleFillMm(bin, width, height, H, startX + 6 + o * 9, startY, 5);
        if (sample.fill > 0.22) picked.push(options[o]);
      }
      answers.push(picked.length === 0 ? 'BLANK' : picked.length === 1 ? picked[0] : 'MULTI');
    }

    return {
      status: 'ok', studentNo, digitFills, answers, corners,
      debug: {
        width, height, threshold: Number(thresholdInfo.value.toFixed(1)),
        meanBrightness: Number(thresholdInfo.mean.toFixed(1)),
        markerFills: corners.map(c => ({ fill: Number(c.fill.toFixed(3)), cornerScore: c.cornerScore, isCircle: c.isCircle })),
        circleIdx, studentSamples, allDigitFills
      }
    };
  }

  return { processFrame, FORM_W, FORM_H };
})();
