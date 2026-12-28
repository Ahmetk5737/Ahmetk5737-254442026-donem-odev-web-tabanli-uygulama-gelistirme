const STUDENTS = {
  '234442001': 'Halil Arslan',
  '234442003': 'Elif Karaca',
  '234442006': 'Mert Yıldırım',
  '234442007': 'Zeynep Aydın',
  '234442011': 'Kerem Demir',
  '254442026': 'Ahmet Karaçam' // <-- BURAYI KENDİ NUMARANLA DEĞİŞTİR
};

const STORAGE_KEY = 'omr_answer_key_v1';
const STORAGE_RESULTS = 'omr_results_v1';

let answerKey = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
let results = JSON.parse(localStorage.getItem(STORAGE_RESULTS) || '[]');
let currentStream = null;
let scanInterval = null;
let torchOn = false;
let verifyBuffer = [];
let activeMode = 'key';

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(console.error);
}

function checkDevice() {
  const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) || window.innerWidth <= 820;
  document.getElementById('desktopView').classList.toggle('hidden', isMobile);
  document.getElementById('mobileView').classList.toggle('hidden', !isMobile);
}
checkDevice();
window.addEventListener('resize', checkDevice);

document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const target = btn.dataset.tab;
    if (target === 'scanTab' && !answerKey) {
      showMandatoryModal('Cevap anahtarı kaydedilmeden öğrenci formu okutulamaz!');
      return;
    }
    stopCamera();
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.tab-content').forEach((c) => c.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById(target).classList.add('active');
    activeMode = target === 'keyTab' ? 'key' : 'scan';
    if (target === 'resultsTab') renderResults();
  });
});

function showSuccessPopup(msg) {
  const el = document.getElementById('successPopup');
  el.textContent = msg;
  el.classList.remove('hidden');
  setTimeout(() => el.classList.add('hidden'), 3000);
}

function showMandatoryModal(msg) {
  document.getElementById('mandatoryModalText').textContent = msg;
  document.getElementById('mandatoryModal').classList.remove('hidden');
}

document.getElementById('btnCloseMandatory').addEventListener('click', () => {
  document.getElementById('mandatoryModal').classList.add('hidden');
});

function showRotateWarning(mode) {
  const el = document.getElementById(mode === 'key' ? 'rotateWarnKey' : 'rotateWarnScan');
  if (!el.classList.contains('hidden')) return;
  el.classList.remove('hidden');
  setTimeout(() => el.classList.add('hidden'), 2200);
}

function showStepBadge(mode, text) {
  const el = document.getElementById(mode === 'key' ? 'stepBadgeKey' : 'stepBadgeScan');
  el.textContent = text;
  el.classList.remove('hidden');
  setTimeout(() => el.classList.add('hidden'), 1000);
}

function clearOverlay(mode) {
  const overlay = document.getElementById(mode === 'key' ? 'overlayKey' : 'overlayScan');
  if (!overlay) return;
  const octx = overlay.getContext('2d');
  octx.clearRect(0, 0, overlay.width, overlay.height);
}

async function startCamera(mode) {
  stopCamera();
  verifyBuffer = [];
  clearOverlay(mode);
  const video = document.getElementById(mode === 'key' ? 'videoKey' : 'videoScan');
  try {
    currentStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false
    });
    video.srcObject = currentStream;
    await video.play();
    scanInterval = setInterval(() => analyzeFrame(video, mode), 450);
  } catch (err) {
    alert('Kamera izni alınamadı veya cihaz kamera desteklemiyor: ' + err.message);
  }
}

function stopCamera() {
  if (scanInterval) clearInterval(scanInterval);
  scanInterval = null;
  if (currentStream) {
    currentStream.getTracks().forEach((t) => t.stop());
    currentStream = null;
  }
  torchOn = false;
}

async function toggleTorch() {
  if (!currentStream) {
    alert('Önce kamerayı açın.');
    return;
  }
  const track = currentStream.getVideoTracks()[0];
  const caps = track.getCapabilities ? track.getCapabilities() : {};
  if (!caps.torch) {
    alert('Bu cihaz fener (torch) kontrolünü desteklemiyor.');
    return;
  }
  torchOn = !torchOn;
  try {
    await track.applyConstraints({ advanced: [{ torch: torchOn }] });
  } catch {
    alert('Fener kontrolü uygulanamadı.');
  }
}

document.getElementById('btnStartKeyCam').addEventListener('click', () => startCamera('key'));
document.getElementById('btnStartScanCam').addEventListener('click', () => {
  if (!answerKey) {
    showMandatoryModal('Cevap anahtarı kaydedilmeden öğrenci formu okutulamaz!');
    return;
  }
  startCamera('scan');
});
document.getElementById('btnTorchKey').addEventListener('click', toggleTorch);
document.getElementById('btnTorchScan').addEventListener('click', toggleTorch);

function analyzeFrame(video, mode) {
  if (!video.videoWidth) return;
  const work = document.getElementById('workCanvas');
  work.width = 640;
  work.height = Math.round((video.videoHeight / video.videoWidth) * 640);
  const ctx = work.getContext('2d');
  ctx.drawImage(video, 0, 0, work.width, work.height);

  const res = OMR.processFrame(work);

  const overlay = document.getElementById(mode === 'key' ? 'overlayKey' : 'overlayScan');
  if (overlay && res.corners) {
    overlay.width = work.width;
    overlay.height = work.height;
    const octx = overlay.getContext('2d');
    octx.clearRect(0, 0, overlay.width, overlay.height);
    octx.font = 'bold 16px sans-serif';
    res.corners.forEach((c, idx) => {
      octx.beginPath();
      octx.arc(c.cx, c.cy, 14, 0, Math.PI * 2);
      octx.lineWidth = 3;
      octx.strokeStyle = c.isCircle ? '#22c55e' : '#38bdf8';
      octx.stroke();
      octx.fillStyle = '#fff';
      octx.fillText(String(idx), c.cx + 16, c.cy + 5);
    });
    // Öğrenci numarası için örneklenen 9 nokta: kırmızı daireler.
    if (res.debug && res.debug.studentSamples) {
      res.debug.studentSamples.forEach((sample) => {
        octx.beginPath();
        octx.arc(sample.x, sample.y, 7, 0, Math.PI * 2);
        octx.lineWidth = 2;
        octx.strokeStyle = '#ef4444';
        octx.stroke();
      });
    }
  } else if (overlay) {
    clearOverlay(mode);
  }

  if (res.status === 'wrong_orientation') {
    showRotateWarning(mode);
    verifyBuffer = [];
    return;
  }
  if (res.status !== 'ok') return;

  const signature = res.studentNo + '|' + res.answers.join(',');
  const threeStep = document.getElementById('threeStepCheck').checked;

  if (threeStep) {
    if (verifyBuffer.length > 0 && verifyBuffer[verifyBuffer.length - 1] !== signature) {
      verifyBuffer = [];
      return;
    }
    verifyBuffer.push(signature);
    if (verifyBuffer.length === 1) {
      showStepBadge(mode, '✅ 1/3');
      return;
    }
    if (verifyBuffer.length === 2) {
      showStepBadge(mode, '✅ 2/3');
      return;
    }
  }

  verifyBuffer = [];
  if (mode === 'key') {
    handleKeyResult(res);
  } else {
    handleStudentResult(res);
  }
}

function handleKeyResult(res) {
  console.group('OMR ayrıntılı tanılama');
  console.log('Okunan numara:', res.studentNo);
  console.log('En yüksek doluluklar:', res.digitFills);
  console.log('Her satırdaki 0-9 dolulukları:', res.debug && res.debug.allDigitFills);
  console.log('Örnekleme koordinatları:', res.debug && res.debug.studentSamples);
  console.log('Kamera/eşik/köşe bilgileri:', res.debug);
  console.log('Cevaplar:', res.answers);
  console.groupEnd();

  if (res.studentNo !== '000000000') {
    const rows = res.debug && res.debug.allDigitFills
      ? res.debug.allDigitFills.map((values, i) => `${i + 1}. satır: ${values.join(' / ')}`).join('\n')
      : 'Ayrıntı üretilemedi.';
    const samples = res.debug && res.debug.studentSamples
      ? res.debug.studentSamples.map(s => `${s.row}. satır → x:${s.x.toFixed(1)}, y:${s.y.toFixed(1)} / seçilen:${s.value} / doluluk:${s.fill.toFixed(3)}`).join('\n')
      : '';
    alert(
      'Cevap anahtarı için öğrenci numarası 000000000 olmalıdır!\n' +
      'Okunan: ' + res.studentNo + '\n\n' +
      'Tanılama: görüntü ' + res.debug.width + 'x' + res.debug.height +
      ', eşik ' + res.debug.threshold + '\n' +
      'Her satır için 0-9 doluluk oranları:\n' + rows + '\n\n' +
      'Örneklenen en koyu noktalar:\n' + samples + '\n\n' +
      'Kırmızı daireler kamera görüntüsündeki örnekleme noktalarıdır.'
    );
    return;
  }
  answerKey = res.answers;
  localStorage.setItem(STORAGE_KEY, JSON.stringify(answerKey));
  stopCamera();
  clearOverlay('key');
  renderKeyUI();
  showSuccessPopup('Cevap anahtarı başarıyla kaydedildi!');
}

function renderKeyUI() {
  const status = document.getElementById('keyStatus');
  const grid = document.getElementById('keyGrid');
  const clearBtn = document.getElementById('btnClearKey');
  if (!answerKey) {
    status.classList.add('hidden');
    clearBtn.classList.add('hidden');
    grid.innerHTML = '';
    return;
  }
  status.textContent = '✅ Cevap anahtarı kayıtlı. Öğrenci formları okutulabilir.';
  status.classList.remove('hidden');
  clearBtn.classList.remove('hidden');
  grid.innerHTML = answerKey
    .map((ans, i) => `<div class="ans-cell ans-key">${i + 1}: ${ans === 'BLANK' ? '-' : ans}</div>`)
    .join('');
}
renderKeyUI();

document.getElementById('btnClearKey').addEventListener('click', () => {
  if (confirm('Cevap anahtarını silip yeniden okutmak istiyor musunuz?')) {
    answerKey = null;
    localStorage.removeItem(STORAGE_KEY);
    renderKeyUI();
  }
});

function handleStudentResult(res) {
  if (!answerKey) {
    showMandatoryModal('Cevap anahtarı kaydedilmeden öğrenci formu okutulamaz!');
    return;
  }

  let totalKeyQuestions = 0;
  let correct = 0, wrong = 0, blank = 0;
  const details = [];

  for (let i = 0; i < 25; i++) {
    const keyAns = answerKey[i];
    const stuAns = res.answers[i];
    if (keyAns === 'BLANK' || keyAns === 'MULTI') {
      details.push({ q: i + 1, status: 'SKIP', label: '-', stuAns, keyAns });
      continue;
    }
    totalKeyQuestions++;
    if (stuAns === 'BLANK') {
      blank++;
      details.push({ q: i + 1, status: 'BLANK', label: 'Boş', stuAns: '-', keyAns });
    } else if (stuAns === 'MULTI') {
      wrong++;
      details.push({ q: i + 1, status: 'MULTI', label: 'Yanlış (Mükerrer)', stuAns: 'Çoklu', keyAns });
    } else if (stuAns === keyAns) {
      correct++;
      details.push({ q: i + 1, status: 'CORRECT', label: 'Doğru', stuAns, keyAns });
    } else {
      wrong++;
      details.push({ q: i + 1, status: 'WRONG', label: 'Yanlış', stuAns, keyAns });
    }
  }

  const score = totalKeyQuestions > 0 ? Math.round((correct / totalKeyQuestions) * 100) : 0;
  const manualName = document.getElementById('manualNameInput').value.trim();
  const fullName = STUDENTS[res.studentNo] || manualName || 'Sistemde bulunamadı';

  const record = {
    studentNo: res.studentNo,
    fullName,
    score,
    correct,
    wrong,
    blank,
    details,
    date: new Date().toLocaleString('tr-TR')
  };

  results.unshift(record);
  localStorage.setItem(STORAGE_RESULTS, JSON.stringify(results));
  document.getElementById('manualNameInput').value = '';

  const box = document.getElementById('lastScanResult');
  box.innerHTML = `<strong>${fullName} (${res.studentNo})</strong> — Puan: <strong>${score}</strong> (D:${correct} Y:${wrong} B:${blank})`;
  box.classList.remove('hidden');

  showSuccessPopup(`Okuma tamamlandı! Öğrenci: ${res.studentNo} - Puan: ${score}`);
}

function renderResults() {
  const list = document.getElementById('resultsList');
  if (results.length === 0) {
    list.innerHTML = '<p class="info-text">Henüz kaydedilmiş öğrenci sonucu yok.</p>';
    return;
  }
  list.innerHTML = results
    .map((r) => {
      const cells = r.details
        .map((d) => {
          let cls = 'ans-blank';
          if (d.status === 'CORRECT') cls = 'ans-correct';
          else if (d.status === 'WRONG') cls = 'ans-wrong';
          else if (d.status === 'MULTI') cls = 'ans-multi';
          return `<div class="ans-cell ${cls}">${d.q}. ${d.stuAns}<br/><small>${d.label}</small></div>`;
        })
        .join('');

      return `
        <div class="result-card">
          <div class="result-header">
            <div>
              <strong>${r.fullName}</strong><br/>
              <small>${r.studentNo} · D:${r.correct} Y:${r.wrong} B:${r.blank}</small>
            </div>
            <div class="score-pill">${r.score}</div>
          </div>
          <div class="answer-grid">${cells}</div>
        </div>
      `;
    })
    .join('');
}

document.getElementById('btnExportCsv').addEventListener('click', () => {
  if (results.length === 0) {
    alert('Dışa aktarılacak sonuç bulunamadı.');
    return;
  }
  const header = 'Öğrenci No;Ad Soyad;Puan;Doğru;Yanlış;Boş;Tarih\n';
  const rows = results
    .map((r) => `${r.studentNo};${r.fullName};${r.score};${r.correct};${r.wrong};${r.blank};${r.date}`)
    .join('\n');
  const blob = new Blob(['\uFEFF' + header + rows], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'omr_sonuclar.csv';
  a.click();
  URL.revokeObjectURL(url);
});

document.getElementById('btnClearResults').addEventListener('click', () => {
  if (confirm('Tüm öğrenci sonuçları silinsin mi? (Cevap anahtarı korunacaktır)')) {
    results = [];
    localStorage.removeItem(STORAGE_RESULTS);
    renderResults();
  }
});
