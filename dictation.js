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
  let currentMode = 'quiz'; // 'quiz' | 'dictation' | 'cloze'

  const STOP_WORDS = new Set([
    'a', 'an', 'the', 'to', 'of', 'in', 'on', 'at', 'is', 'am', 'are', 'be',
    'it', 'or', 'and', 'but', 'for', 'if', 'so', 'as', 'by', 'we', 'us', 'our',
    'you', 'your', 'me', 'my', 'he', 'his', 'she', 'her', 'its', 'that', 'this',
    'was', 'were', 'had', 'has', 'have', 'do', 'does', 'did', 'will', 'can', 'not'
  ]);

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
        if (name === 'br') {
          chars.push({ ch: '\n', tags: [], isBr: true });
          return;
        }
        const attrs = Array.from(node.attributes).map((a) => `${a.name}="${escapeHtml(a.value)}"`).join(' ');
        const open = attrs ? `<${name} ${attrs}>` : `<${name}>`;
        const close = `</${name}>`;
        const nextTags = tags.concat([{ open, close }]);
        node.childNodes.forEach((child) => walk(child, nextTags));
      }
    }
    rootNode.childNodes.forEach((child) => walk(child, []));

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
        if (c.isBr) {
          for (let k = openTags.length - 1; k >= 0; k--) out += openTags[k].close;
          openTags = [];
          out += '<br>';
          continue;
        }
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
      const src = r.s.audioSrc || audioSrc;
      html += `<span class="transcript-sentence" role="button" tabindex="0" data-audio="${escapeHtml(src)}" data-start="${r.s.start}" data-end="${r.s.end}" title="Nhấn để nghe câu này">${inner}</span>`;
      pos = r.endIdx;
    });
    if (pos < chars.length) html += emitSlice(pos, chars.length);
    return html;
  }

  function bindSentenceClicks(container) {
    if (!container) return;
    container.querySelectorAll('.transcript-sentence').forEach((el) => {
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
  }

  function enhanceExplanationTranscripts(dayId, entry) {
    const byQ = new Map();
    const byP = new Map();
    entry.sentences.forEach((s) => {
      if (s.qId != null) {
        if (!byQ.has(s.qId)) byQ.set(s.qId, []);
        byQ.get(s.qId).push(s);
      }
      if (s.pIdx != null) {
        if (!byP.has(s.pIdx)) byP.set(s.pIdx, []);
        byP.get(s.pIdx).push(s);
      }
    });

    // Enhance per-question explanations (DAY 01-03, 10-12, 19-21, and sliced segments)
    byQ.forEach((sents, qId) => {
      const box = document.querySelector(`#exp-content-${qId} .transcript-box.text-en`);
      if (!box || box.dataset.dictEnhanced === '1') return;
      box.innerHTML = wrapTranscriptHtml(box.innerHTML, sents, entry.audioSrc);
      box.dataset.dictEnhanced = '1';
      bindSentenceClicks(box);
    });

    // Enhance FULL TRANSCRIPT boxes for Part 2/3 conversations/talks (DAY 04-09, 13-18)
    byP.forEach((sents, pIdx) => {
      const box = document.querySelector(`#full-trans-practice-${pIdx} .transcript-en`);
      if (!box || box.dataset.dictEnhanced === '1') return;
      box.innerHTML = wrapTranscriptHtml(box.innerHTML, sents, entry.audioSrc);
      box.dataset.dictEnhanced = '1';
      bindSentenceClicks(box);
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

  function getDoneKey(dayId, mode = 'full') {
    return mode === 'cloze' ? `vstep_cloze_done_${dayId}` : `vstep_dictation_done_${dayId}`;
  }

  function loadDoneSet(dayId, mode = 'full') {
    try {
      return new Set(JSON.parse(localStorage.getItem(getDoneKey(dayId, mode)) || '[]'));
    } catch (e) {
      return new Set();
    }
  }

  function saveDoneSet(dayId, set, mode = 'full') {
    try {
      localStorage.setItem(getDoneKey(dayId, mode), JSON.stringify(Array.from(set)));
    } catch (e) {}
  }

  function normalizeBlank(str) {
    let s = normalizeText(str).toLowerCase().replace(/[^a-z0-9%]+/g, '');
    const map = { '30': 'thirty', '30%': 'thirty', '300': 'threehundred', '2': 'two' };
    return map[s] || s;
  }

  const COMMON_CAP_WORDS = new Set([
    'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
    'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august',
    'september', 'october', 'november', 'december',
    'english', 'spanish', 'french', 'german', 'chinese', 'japanese', 'korean',
    'mandarin', 'vietnamese', 'american', 'british', 'french', 'european', 'asian'
  ]);

  function isLikelyProperNoun(core, wordIdx, prevWord, isSpelled) {
    if (isSpelled) return false;
    const clean = core.replace(/[‘’]/g, "'");
    const base = clean.replace(/'s$/i, '');
    const lower = base.toLowerCase();
    if (COMMON_CAP_WORDS.has(lower)) return false;
    // Skip title-followed names (Mr. Dario, Ms. Lee, etc.)
    if (prevWord && /^(mr|ms|mrs|dr|prof|st)\.?$/i.test(prevWord)) return true;
    // Skip codes/acronyms like SW20, VIP unless spelled out
    if (/[A-Z]{2,}|[A-Za-z]\d|\d[A-Za-z]/.test(base)) return true;
    // Skip mid-sentence capitalized proper names (Leroy's, Bailey's, Laxton, Saleisha...)
    if (wordIdx > 0 && /^[A-Z]/.test(base)) return true;
    // Skip possessive proper nouns even at sentence start
    if (/'s$/i.test(clean) && /^[A-Z]/.test(base)) return true;
    return false;
  }

  // Build deterministic inline blank parts for a sentence (~35-40% content words, max 6, no proper nouns unless spelled)
  function buildClozeParts(text) {
    const rawTokens = text.split(/(\s+)/);
    const hasSpelledLetters = /\b[A-Za-z](?:\s*-\s*[A-Za-z]){2,}\b/.test(text) || /\bspelled?\b/i.test(text);
    const candidates = [];
    let wordIdx = 0;
    let prevWord = '';
    rawTokens.forEach((tok, ti) => {
      if (!tok.trim()) return;
      const m = tok.match(/^([^A-Za-z0-9]*)([A-Za-z0-9'’%-]+)([^A-Za-z0-9]*)$/);
      const thisIdx = wordIdx++;
      const prev = prevWord;
      prevWord = tok.trim();
      if (!m) return;
      const core = m[2];
      const lower = core.replace(/[‘’]/g, "'").toLowerCase();
      if (core.length < 3 || STOP_WORDS.has(lower)) return;
      if (isLikelyProperNoun(core, thisIdx, prev, hasSpelledLetters)) return;
      candidates.push({ ti, pre: m[1], core, post: m[3] });
    });
    if (!candidates.length) {
      wordIdx = 0;
      prevWord = '';
      rawTokens.forEach((tok, ti) => {
        if (!tok.trim()) return;
        const m = tok.match(/^([^A-Za-z0-9]*)([A-Za-z0-9'’%-]+)([^A-Za-z0-9]*)$/);
        const thisIdx = wordIdx++;
        const prev = prevWord;
        prevWord = tok.trim();
        if (!m) return;
        if (isLikelyProperNoun(m[2], thisIdx, prev, hasSpelledLetters)) return;
        candidates.push({ ti, pre: m[1], core: m[2], post: m[3] });
      });
    }
    const targetCount = candidates.length
      ? Math.min(6, Math.max(1, Math.round(candidates.length * 0.38)))
      : 0;
    const blankSet = new Set();
    if (targetCount >= candidates.length) {
      candidates.forEach((c) => blankSet.add(c.ti));
    } else {
      for (let k = 0; k < targetCount; k++) {
        const pick = Math.floor(((k + 0.5) * candidates.length) / targetCount);
        blankSet.add(candidates[pick].ti);
      }
    }

    const byTi = new Map(candidates.map((c) => [c.ti, c]));
    let blankIdx = 0;
    return rawTokens.map((tok, ti) => {
      if (blankSet.has(ti)) {
        const c = byTi.get(ti);
        return { isBlank: true, idx: blankIdx++, pre: c.pre, answer: c.core, post: c.post };
      }
      return { isBlank: false, text: tok };
    });
  }

  function renderDictationPanel(dayId, entry) {
    const existing = document.getElementById('dictation-panel-root');
    if (existing) existing.remove();

    const quizContainer = document.getElementById('quiz-container');
    if (!quizContainer) return;

    const getGroup = (s) => s.group || (s.qId != null ? `Q${s.qId}` : `P${(s.pIdx || 0) + 1}`);
    const groups = Array.from(new Set(entry.sentences.map(getGroup)));
    const getDoneSet = (mode = currentMode === 'cloze' ? 'cloze' : 'full') => loadDoneSet(dayId, mode);
    const getAudioSrc = (s) => s.audioSrc || entry.audioSrc;
    const uniqueAudios = Array.from(new Set(entry.sentences.map(getAudioSrc).filter(Boolean)));
    const predecodeAll = () => uniqueAudios.forEach((u) => predecodeAudio(u));

    quizContainer.dataset.studyMode = currentMode;

    const rootEl = document.createElement('section');
    rootEl.id = 'dictation-panel-root';
    rootEl.className = 'dictation-panel-root';
    rootEl.innerHTML = `
      <div class="study-mode-tabs" role="tablist" aria-label="Chọn chế độ luyện nghe">
        <button type="button" class="study-mode-tab ${currentMode === 'quiz' ? 'active' : ''}" data-study-tab="quiz" role="tab">
          <i class="fa-solid fa-list-check"></i>
          <span>Làm bài nghe</span>
        </button>
        <button type="button" class="study-mode-tab ${currentMode === 'cloze' ? 'active' : ''}" data-study-tab="cloze" role="tab">
          <i class="fa-solid fa-highlighter"></i>
          <span>Điền chỗ trống</span>
          <span class="study-tab-badge" id="tab-badge-cloze">${getDoneSet('cloze').size}/${entry.sentences.length}</span>
        </button>
        <button type="button" class="study-mode-tab ${currentMode === 'dictation' ? 'active' : ''}" data-study-tab="dictation" role="tab">
          <i class="fa-solid fa-keyboard"></i>
          <span>Chép chính tả</span>
          <span class="study-tab-badge" id="tab-badge-dict">${getDoneSet('full').size}/${entry.sentences.length}</span>
        </button>
      </div>
      <div class="dictation-body" id="dictation-body">
        <div class="dictation-tabs" id="dictation-tabs">
          <button type="button" class="dict-tab ${currentDayFilter === 'all' ? 'active' : ''}" data-q="all">Tất cả</button>
          ${groups.map((g) => `<button type="button" class="dict-tab ${String(currentDayFilter) === String(g) ? 'active' : ''}" data-q="${escapeHtml(g)}">${escapeHtml(g)}</button>`).join('')}
        </div>
        <div class="dictation-list" id="dictation-list"></div>
      </div>
    `;

    quizContainer.insertBefore(rootEl, quizContainer.firstChild);

    const listEl = rootEl.querySelector('#dictation-list');
    const dictBadge = rootEl.querySelector('#tab-badge-dict');
    const clozeBadge = rootEl.querySelector('#tab-badge-cloze');

    function updatePill() {
      if (dictBadge) dictBadge.textContent = `${getDoneSet('full').size}/${entry.sentences.length}`;
      if (clozeBadge) clozeBadge.textContent = `${getDoneSet('cloze').size}/${entry.sentences.length}`;
    }

    function renderList() {
      const doneSet = getDoneSet();
      updatePill();
      const items = entry.sentences
        .map((s, idx) => ({ s, idx }))
        .filter(({ s }) => currentDayFilter === 'all' || String(getGroup(s)) === String(currentDayFilter));

      listEl.innerHTML = items.map(({ s, idx }) => {
        const src = getAudioSrc(s);
        let inputBlock = '<textarea class="dict-input" rows="2" placeholder="Gõ lại những gì bạn nghe được..." spellcheck="false"></textarea>';
        if (currentMode === 'cloze') {
          const parts = buildClozeParts(s.text);
          const inner = parts.map((p) => {
            if (!p.isBlank) return escapeHtml(p.text);
            const size = Math.min(18, Math.max(4, p.answer.length + 1));
            return `${escapeHtml(p.pre)}<input type="text" class="cloze-input" data-bidx="${p.idx}" data-ans="${escapeHtml(p.answer)}" size="${size}" autocomplete="off" spellcheck="false">${escapeHtml(p.post)}`;
          }).join('');
          inputBlock = `<div class="cloze-line">${inner}</div>`;
        }
        return `
          <div class="dict-card ${doneSet.has(idx) ? 'is-done' : ''}" data-idx="${idx}">
            <div class="dict-card-top">
              <span class="dict-num">Câu ${idx + 1} · ${escapeHtml(getGroup(s))}</span>
              <span class="dict-time">${formatMMSS(s.start)} – ${formatMMSS(s.end)}</span>
              ${s.extra ? '<span class="dict-extra-badge" title="Câu có trong file MP3 nhưng bản rút gọn cũ chưa liệt kê">Audio+</span>' : ''}
              <button type="button" class="dict-play-btn" data-audio="${escapeHtml(src)}" data-start="${s.start}" data-end="${s.end}">
                <i class="fa-solid fa-play"></i> <span class="dict-play-label">Nghe câu</span>
              </button>
            </div>
            ${inputBlock}
            <div class="dict-actions">
              <button type="button" class="dict-btn dict-btn-check">Kiểm tra</button>
              <button type="button" class="dict-btn dict-btn-hint">Gợi ý</button>
              <button type="button" class="dict-btn dict-btn-reveal">Hiện đáp án</button>
            </div>
            <div class="dict-feedback hidden"></div>
          </div>
        `;
      }).join('');

      listEl.querySelectorAll('.dict-card').forEach((card) => {
        const idx = parseInt(card.dataset.idx, 10);
        const sent = entry.sentences[idx];
        const playBtn = card.querySelector('.dict-play-btn');
        const feedback = card.querySelector('.dict-feedback');
        let hintStep = 0;

        playBtn.addEventListener('click', () => {
          playSegment(getAudioSrc(sent), sent.start, sent.end, playBtn);
        });

        if (currentMode === 'cloze') {
          const blanks = Array.from(card.querySelectorAll('.cloze-input'));
          const checkCloze = () => {
            let correct = 0;
            blanks.forEach((inp) => {
              const ok = normalizeBlank(inp.value) === normalizeBlank(inp.dataset.ans);
              inp.classList.toggle('is-ok', ok);
              inp.classList.toggle('is-wrong', !ok);
              if (ok) correct++;
            });
            const allOk = correct === blanks.length;
            feedback.className = `dict-feedback ${allOk ? 'is-ok' : 'is-diff'}`;
            feedback.innerHTML = `<div class="dict-score">${allOk ? `Chính xác ${correct}/${blanks.length} ô!` : `Đúng ${correct}/${blanks.length} ô — sửa các ô viền đỏ rồi kiểm tra lại nhé.`}</div>`;
            if (allOk) {
              const set = getDoneSet();
              set.add(idx);
              saveDoneSet(dayId, set, 'cloze');
              card.classList.add('is-done');
              updatePill();
            }
          };

          card.querySelector('.dict-btn-check').addEventListener('click', checkCloze);
          blanks.forEach((inp, bi) => {
            inp.addEventListener('keydown', (e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                if (bi < blanks.length - 1 && !inp.value.trim()) blanks[bi + 1].focus();
                else checkCloze();
              }
            });
          });

          card.querySelector('.dict-btn-hint').addEventListener('click', () => {
            const target = blanks.find((inp) => normalizeBlank(inp.value) !== normalizeBlank(inp.dataset.ans));
            if (!target) return;
            const ans = target.dataset.ans;
            const showLen = Math.min(ans.length, Math.max(2, Math.ceil(ans.length / 2)));
            target.placeholder = ans.slice(0, showLen) + (showLen < ans.length ? '...' : '');
            target.focus();
            feedback.className = 'dict-feedback is-hint';
            feedback.textContent = `Gợi ý ô tiếp theo: bắt đầu bằng "${ans.slice(0, showLen)}" (${ans.length} ký tự).`;
          });

          card.querySelector('.dict-btn-reveal').addEventListener('click', () => {
            blanks.forEach((inp) => {
              inp.value = inp.dataset.ans;
              inp.classList.remove('is-wrong');
              inp.classList.add('is-ok');
            });
            feedback.className = 'dict-feedback is-answer';
            feedback.innerHTML = `<strong>Đáp án:</strong> ${escapeHtml(sent.text)}`;
          });
          return;
        }

        const input = card.querySelector('.dict-input');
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
            const set = getDoneSet();
            set.add(idx);
            saveDoneSet(dayId, set, 'full');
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

    rootEl.querySelectorAll('.study-mode-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextMode = btn.dataset.studyTab;
        if (currentMode === nextMode) return;
        stopPlayback();
        currentMode = nextMode;
        quizContainer.dataset.studyMode = nextMode;
        rootEl.querySelectorAll('.study-mode-tab').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        if (nextMode !== 'quiz') {
          predecodeAll();
          renderList();
        }
      });
    });

    if (currentMode !== 'quiz') {
      predecodeAll();
      renderList();
    }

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

    const quizContainer = document.getElementById('quiz-container');
    if (quizContainer) delete quizContainer.dataset.studyMode;

    const data = root.DICTATION_DATA && root.DICTATION_DATA[String(dayId)];
    if (!data) return;

    currentDayFilter = 'all';
    currentMode = 'quiz';
    enhanceExplanationTranscripts(String(dayId), data);
    renderDictationPanel(String(dayId), data);
  }

  root.DictationMode = {
    mount,
    playSegment,
    stop: stopPlayback,
    checkText,
    buildClozeParts,
    normalizeBlank,
    wrapTranscriptHtml,
    findFallbackAudio
  };
})(typeof window !== 'undefined' ? window : global);
