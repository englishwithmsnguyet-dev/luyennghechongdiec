/**
 * Clickable Transcript Audio & Dictation Mode (DAY 01 prototype)
 * Uses original MP3 + 0.01s silence-valley-refined timestamps (zero pre-cut clips).
 */
(function (root) {
  'use strict';

  const decodedBuffers = new Map();
  const pendingDecodes = new Map();
  let audioCtx = null;
  let activeSource = null;
  let activeFallbackEl = null;
  let activeRafId = null;
  let activeUiEl = null;
  let activeKey = '';
  let currentDayFilter = 'all';

  function getAudioCtx() {
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) audioCtx = new AC();
    }
    if (audioCtx && audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  }

  function normalizeText(str) {
    return String(str || '')
      .replace(/[‘’]/g, "'")
      .replace(/[“”]/g, '"')
      .replace(/—|–/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function tokenizeForDiff(str) {
    let s = normalizeText(str).toLowerCase();
    s = s.replace(/\bthirty\s+percent\b/g, '30%').replace(/\b30\s*%/g, '30%');
    s = s.replace(/\bthree\s+hundred\b/g, '300');
    s = s.replace(/\btwo\s+o'clock\b/g, "2 o'clock");
    s = s.replace(/sw\s*-\s*20/g, 'sw20');
    s = s.replace(/[^a-z0-9'% ]+/g, ' ');
    return s.split(/\s+/).filter(Boolean);
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatMMSS(sec) {
    const s = Math.max(0, Math.floor(sec));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }

  function predecodeAudio(url) {
    if (!url || decodedBuffers.has(url) || pendingDecodes.has(url)) return;
    const ctx = getAudioCtx();
    if (!ctx) return;
    const p = fetch(url)
      .then((r) => {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.arrayBuffer();
      })
      .then((buf) => ctx.decodeAudioData(buf))
      .then((decoded) => {
        decodedBuffers.set(url, decoded);
      })
      .catch((err) => {
        console.warn('[Dictation] Pre-decode skipped:', err && err.message);
      })
      .finally(() => {
        pendingDecodes.delete(url);
      });
    pendingDecodes.set(url, p);
  }

  function findFallbackAudio(src) {
    const target = decodeURIComponent(src || '').split('/').pop();
    const els = Array.from(document.querySelectorAll('audio'));
    for (const el of els) {
      const s = el.currentSrc || el.src || (el.querySelector('source') && el.querySelector('source').getAttribute('src')) || '';
      if (decodeURIComponent(s).split('/').pop() === target) {
        return el;
      }
    }
    return els[0] || null;
  }

  function stopPlayback() {
    if (activeRafId) {
      cancelAnimationFrame(activeRafId);
      activeRafId = null;
    }
    if (activeSource) {
      try { activeSource.stop(); } catch (e) {}
      activeSource.disconnect();
      activeSource = null;
    }
    if (activeFallbackEl) {
      try { activeFallbackEl.pause(); } catch (e) {}
      activeFallbackEl = null;
    }
    if (activeUiEl) {
      activeUiEl.classList.remove('is-playing');
      const icon = activeUiEl.querySelector('.dict-play-label');
      if (icon) icon.textContent = 'Nghe câu';
      activeUiEl = null;
    }
    activeKey = '';
  }

  function playSegment(audioSrc, start, end, uiEl) {
    const key = `${audioSrc}|${start}|${end}`;
    const wasSame = activeKey === key && activeUiEl === uiEl;
    stopPlayback();
    if (wasSame) return;

    // Pause any other playing <audio> element on the page
    document.querySelectorAll('audio').forEach((el) => {
      if (!el.paused) {
        try { el.pause(); } catch (e) {}
      }
    });

    const dur = Math.max(0.1, end - start);
    activeKey = key;
    activeUiEl = uiEl || null;
    if (uiEl) {
      uiEl.classList.add('is-playing');
      const label = uiEl.querySelector('.dict-play-label');
      if (label) label.textContent = 'Dừng';
    }

    const cached = decodedBuffers.get(audioSrc);
    if (cached) {
      const ctx = getAudioCtx();
      const source = ctx.createBufferSource();
      source.buffer = cached;
      source.connect(ctx.destination);
      source.onended = () => {
        if (activeSource === source) stopPlayback();
      };
      activeSource = source;
      source.start(0, Math.max(0, start), dur);
      return;
    }

    // Start background decode while falling back synchronously (autoplay-safe)
    predecodeAudio(audioSrc);
    const fb = findFallbackAudio(audioSrc);
    if (!fb) {
      stopPlayback();
      return;
    }
    activeFallbackEl = fb;
    try { fb.currentTime = Math.max(0, start); } catch (e) {}
    const playPromise = fb.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch(() => {});
    }
    const tick = () => {
      if (activeFallbackEl !== fb) return;
      if (fb.currentTime >= end || fb.paused) {
        if (fb.currentTime >= end) stopPlayback();
        return;
      }
      activeRafId = requestAnimationFrame(tick);
    };
    activeRafId = requestAnimationFrame(tick);
  }

  // Safely wrap sentences in an HTML fragment while preserving balanced inline tags
  function wrapTranscriptHtml(rawHtml, sentences, audioSrc) {
    if (!rawHtml || !sentences || !sentences.length) return rawHtml;
    const parser = new DOMParser();
    const doc = parser.parseFromString(`<div>${rawHtml}</div>`, 'text/html');
    const rootNode = doc.body.firstChild;

    const chars = [];
    function walk(node, tags) {
      if (node.nodeType === 3) {
        const txt = node.nodeValue || '';
        for (let i = 0; i < txt.length; i++) {
          chars.push({ ch: txt[i], tags: tags.slice() });
        }
      } else if (node.nodeType === 1) {
        const name = node.tagName.toLowerCase();
        const attrs = Array.from(node.attributes).map((a) => `${a.name}="${escapeHtml(a.value)}"`).join(' ');
        const open = attrs ? `<${name} ${attrs}>` : `<${name}>`;
        const close = `</${name}>`;
        const nextTags = tags.concat([{ open, close }]);
        node.childNodes.forEach((child) => walk(child, nextTags));
      }
    }
    walk(rootNode, []);

    const plainRaw = chars.map((c) => c.ch).join('');
    const plainNorm = plainRaw.replace(/[‘’]/g, "'").replace(/[“”]/g, '"');

    let cursor = 0;
    const ranges = [];
    sentences.forEach((s) => {
      const target = s.text.replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
      const idx = plainNorm.indexOf(target, cursor);
      if (idx !== -1) {
        ranges.push({ startIdx: idx, endIdx: idx + target.length, s });
        cursor = idx + target.length;
      }
    });

    if (!ranges.length) return rawHtml;

    function emitSlice(lo, hi) {
      let out = '';
      let openTags = [];
      for (let i = lo; i < hi; i++) {
        const c = chars[i];
        let common = 0;
        while (common < openTags.length && common < c.tags.length && openTags[common].open === c.tags[common].open) {
          common++;
        }
        for (let k = openTags.length - 1; k >= common; k--) out += openTags[k].close;
        for (let k = common; k < c.tags.length; k++) out += c.tags[k].open;
        openTags = c.tags;
        out += escapeHtml(c.ch);
      }
      for (let k = openTags.length - 1; k >= 0; k--) out += openTags[k].close;
      return out;
    }

    let html = '';
    let pos = 0;
    ranges.forEach((r) => {
      if (r.startIdx > pos) html += emitSlice(pos, r.startIdx);
      const inner = emitSlice(r.startIdx, r.endIdx);
      html += `<span class="transcript-sentence" role="button" tabindex="0" data-audio="${escapeHtml(audioSrc)}" data-start="${r.s.start}" data-end="${r.s.end}" title="Nhấn để nghe câu này">${inner}</span>`;
      pos = r.endIdx;
    });
    if (pos < chars.length) html += emitSlice(pos, chars.length);
    return html;
  }

  function enhanceExplanationTranscripts(dayId, entry) {
    const byQ = new Map();
    entry.sentences.forEach((s) => {
      if (!byQ.has(s.qId)) byQ.set(s.qId, []);
      byQ.get(s.qId).push(s);
    });

    byQ.forEach((sents, qId) => {
      const box = document.querySelector(`#exp-content-${qId} .transcript-box.text-en`);
      if (!box || box.dataset.dictEnhanced === '1') return;
      box.innerHTML = wrapTranscriptHtml(box.innerHTML, sents, entry.audioSrc);
      box.dataset.dictEnhanced = '1';

      // Note if audio has extra spoken lines not in curated data.js transcript
      const extraCount = sents.filter((s) => s.extra).length;
      if (extraCount > 0) {
        const note = document.createElement('div');
        note.className = 'transcript-extra-note';
        note.textContent = `Audio gốc còn ${extraCount} câu nối tiếp — mở mục "Nghe chép chính tả" ở đầu bài để luyện đủ câu.`;
        box.insertAdjacentElement('afterend', note);
      }

      box.querySelectorAll('.transcript-sentence').forEach((el) => {
        const trigger = () => playSegment(el.dataset.audio, parseFloat(el.dataset.start), parseFloat(el.dataset.end), el);
        el.addEventListener('click', (e) => {
          e.stopPropagation();
          trigger();
        });
        el.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            trigger();
          }
        });
      });
    });
  }

  function checkText(expected, typed) {
    const expWords = tokenizeForDiff(expected);
    const gotWords = tokenizeForDiff(typed);
    const m = expWords.length;
    const n = gotWords.length;

    // Small LCS alignment for clear word-by-word feedback
    const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        dp[i][j] = expWords[i] === gotWords[j]
          ? 1 + dp[i + 1][j + 1]
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }

    const tokens = [];
    let i = 0;
    let j = 0;
    let correct = 0;
    while (i < m || j < n) {
      if (i < m && j < n && expWords[i] === gotWords[j]) {
        tokens.push({ status: 'ok', word: expWords[i] });
        correct++;
        i++;
        j++;
      } else if (i < m && (j === n || dp[i + 1][j] >= dp[i][j + 1])) {
        tokens.push({ status: 'missing', word: expWords[i] });
        i++;
      } else {
        tokens.push({ status: 'extra', word: gotWords[j] });
        j++;
      }
    }

    return {
      exact: correct === m && n === m,
      correct,
      total: m,
      accuracy: m ? Math.round((correct / m) * 100) : 100,
      tokens
    };
  }

  function getDoneKey(dayId) {
    return `vstep_dictation_done_${dayId}`;
  }

  function loadDoneSet(dayId) {
    try {
      return new Set(JSON.parse(localStorage.getItem(getDoneKey(dayId)) || '[]'));
    } catch (e) {
      return new Set();
    }
  }

  function saveDoneSet(dayId, set) {
    try {
      localStorage.setItem(getDoneKey(dayId), JSON.stringify(Array.from(set)));
    } catch (e) {}
  }

  function renderDictationPanel(dayId, entry) {
    const existing = document.getElementById('dictation-panel-root');
    if (existing) existing.remove();

    const quizContainer = document.getElementById('quiz-container');
    if (!quizContainer) return;

    const doneSet = loadDoneSet(dayId);
    const qIds = Array.from(new Set(entry.sentences.map((s) => s.qId)));

    const rootEl = document.createElement('section');
    rootEl.id = 'dictation-panel-root';
    rootEl.className = 'dictation-panel-root';
    rootEl.innerHTML = `
      <button type="button" class="btn-dictation-toggle" id="btn-dictation-toggle" aria-expanded="false">
        <i class="fa-solid fa-keyboard"></i>
        <span>Nghe chép chính tả DAY ${String(dayId).padStart(2, '0')} (${entry.sentences.length} câu đã đồng bộ)</span>
        <span class="dict-progress-pill" id="dict-progress-pill">${doneSet.size}/${entry.sentences.length}</span>
      </button>
      <div class="dictation-body hidden" id="dictation-body">
        <div class="dictation-hint-bar">
          Nghe từng câu gốc từ <strong>${escapeHtml(entry.audioSrc)}</strong> (khớp 0.01s, không cắt file). Nhấn <strong>Enter</strong> để kiểm tra nhanh.
        </div>
        <div class="dictation-tabs" id="dictation-tabs">
          <button type="button" class="dict-tab ${currentDayFilter === 'all' ? 'active' : ''}" data-q="all">Tất cả</button>
          ${qIds.map((qId) => `<button type="button" class="dict-tab ${String(currentDayFilter) === String(qId) ? 'active' : ''}" data-q="${qId}">Q${qId}</button>`).join('')}
        </div>
        <div class="dictation-list" id="dictation-list"></div>
      </div>
    `;

    quizContainer.insertBefore(rootEl, quizContainer.firstChild);

    const bodyEl = rootEl.querySelector('#dictation-body');
    const toggleBtn = rootEl.querySelector('#btn-dictation-toggle');
    const listEl = rootEl.querySelector('#dictation-list');
    const pillEl = rootEl.querySelector('#dict-progress-pill');

    function updatePill() {
      pillEl.textContent = `${doneSet.size}/${entry.sentences.length}`;
    }

    function renderList() {
      const items = entry.sentences
        .map((s, idx) => ({ s, idx }))
        .filter(({ s }) => currentDayFilter === 'all' || String(s.qId) === String(currentDayFilter));

      listEl.innerHTML = items.map(({ s, idx }) => `
        <div class="dict-card ${doneSet.has(idx) ? 'is-done' : ''}" data-idx="${idx}">
          <div class="dict-card-top">
            <span class="dict-num">Câu ${idx + 1} · Q${s.qId}</span>
            <span class="dict-time">${formatMMSS(s.start)} – ${formatMMSS(s.end)}</span>
            ${s.extra ? '<span class="dict-extra-badge" title="Câu có trong file MP3 nhưng bản rút gọn cũ chưa liệt kê">Audio+</span>' : ''}
            <button type="button" class="dict-play-btn" data-audio="${escapeHtml(entry.audioSrc)}" data-start="${s.start}" data-end="${s.end}">
              <i class="fa-solid fa-play"></i> <span class="dict-play-label">Nghe câu</span>
            </button>
          </div>
          <textarea class="dict-input" rows="2" placeholder="Gõ lại những gì bạn nghe được..." spellcheck="false"></textarea>
          <div class="dict-actions">
            <button type="button" class="dict-btn dict-btn-check">Kiểm tra</button>
            <button type="button" class="dict-btn dict-btn-hint">Gợi ý</button>
            <button type="button" class="dict-btn dict-btn-reveal">Hiện đáp án</button>
          </div>
          <div class="dict-feedback hidden"></div>
        </div>
      `).join('');

      listEl.querySelectorAll('.dict-card').forEach((card) => {
        const idx = parseInt(card.dataset.idx, 10);
        const sent = entry.sentences[idx];
        const playBtn = card.querySelector('.dict-play-btn');
        const input = card.querySelector('.dict-input');
        const feedback = card.querySelector('.dict-feedback');
        let hintStep = 0;

        playBtn.addEventListener('click', () => {
          playSegment(entry.audioSrc, sent.start, sent.end, playBtn);
        });

        const runCheck = () => {
          const val = input.value.trim();
          if (!val) {
            feedback.className = 'dict-feedback is-warn';
            feedback.textContent = 'Hãy gõ câu bạn nghe được trước khi kiểm tra nhé.';
            return;
          }
          const res = checkText(sent.text, val);
          const diffHtml = res.tokens.map((t) => {
            if (t.status === 'ok') return `<span class="dw-ok">${escapeHtml(t.word)}</span>`;
            if (t.status === 'missing') return `<span class="dw-miss" title="Thiếu / sai">${escapeHtml(t.word)}</span>`;
            return `<span class="dw-extra" title="Từ thừa">${escapeHtml(t.word)}</span>`;
          }).join(' ');
          feedback.className = `dict-feedback ${res.exact ? 'is-ok' : 'is-diff'}`;
          feedback.innerHTML = `<div class="dict-score">${res.exact ? 'Chính xác 100%!' : `Đúng ${res.correct}/${res.total} từ (${res.accuracy}%)`}</div><div class="dict-diff">${diffHtml}</div>`;
          if (res.exact) {
            doneSet.add(idx);
            saveDoneSet(dayId, doneSet);
            card.classList.add('is-done');
            updatePill();
          }
        };

        card.querySelector('.dict-btn-check').addEventListener('click', runCheck);
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            runCheck();
          }
        });

        card.querySelector('.dict-btn-hint').addEventListener('click', () => {
          const words = sent.text.split(/\s+/);
          hintStep = Math.min(words.length, hintStep + 2);
          feedback.className = 'dict-feedback is-hint';
          feedback.textContent = `Gợi ý (${hintStep}/${words.length} từ): ${words.slice(0, hintStep).join(' ')}${hintStep < words.length ? ' ...' : ''}`;
        });

        card.querySelector('.dict-btn-reveal').addEventListener('click', () => {
          feedback.className = 'dict-feedback is-answer';
          feedback.innerHTML = `<strong>Đáp án:</strong> ${escapeHtml(sent.text)}`;
        });
      });
    }

    toggleBtn.addEventListener('click', () => {
      const opening = bodyEl.classList.contains('hidden');
      bodyEl.classList.toggle('hidden', !opening);
      toggleBtn.setAttribute('aria-expanded', String(opening));
      if (opening) {
        predecodeAudio(entry.audioSrc);
        renderList();
      } else {
        stopPlayback();
      }
    });

    rootEl.querySelectorAll('.dict-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        rootEl.querySelectorAll('.dict-tab').forEach((t) => t.classList.remove('active'));
        tab.classList.add('active');
        currentDayFilter = tab.dataset.q;
        renderList();
      });
    });
  }

  function mount(dayId) {
    stopPlayback();
    const existing = document.getElementById('dictation-panel-root');
    if (existing) existing.remove();

    const data = root.DICTATION_DATA && root.DICTATION_DATA[String(dayId)];
    if (!data) return;

    currentDayFilter = 'all';
    enhanceExplanationTranscripts(String(dayId), data);
    renderDictationPanel(String(dayId), data);
  }

  root.DictationMode = {
    mount,
    playSegment,
    stop: stopPlayback,
    checkText,
    wrapTranscriptHtml,
    findFallbackAudio
  };
})(typeof window !== 'undefined' ? window : global);
