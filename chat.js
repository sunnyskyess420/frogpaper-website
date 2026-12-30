/* =============================================================
   FrogPaper — chat.js
   Floating community chat backed by Firebase Firestore.
   Anonymous auth + per-visitor display name. No accounts.
   Features: unread badge, message ping, edit/delete own
   messages, admin pinned message, online presence counter.
   Requires the Firebase compat scripts loaded in index.html.
   ============================================================= */
(function () {
  'use strict';

  if (typeof firebase === 'undefined') return;

  var firebaseConfig = {
    apiKey: 'AIzaSyAahBEudW9dVOJH3QzbjmUggkpDEl20GuM',
    authDomain: 'frogpaper-chat.firebaseapp.com',
    projectId: 'frogpaper-chat',
    storageBucket: 'frogpaper-chat.firebasestorage.app',
    messagingSenderId: '15850467960',
    appId: '1:15850467960:web:39a0b7026d14690bff338d'
  };

  // Admin passcode for pinning a message. Must match the value in
  // the Firestore rules for the frogpaperChatConfig collection.
  var ADMIN_CODE = 'frogpond2026';

  firebase.initializeApp(firebaseConfig);
  var db = firebase.firestore();
  var auth = firebase.auth();

  var launcher = document.getElementById('chatLauncher');
  var badge = document.getElementById('chatBadge');
  var panel = document.getElementById('chatPanel');
  var closeBtn = document.getElementById('chatClose');
  var pinBtn = document.getElementById('chatPin');
  var soundBtn = document.getElementById('chatSound');
  var subtitleEl = document.getElementById('chatSubtitle');
  var pinnedBar = document.getElementById('chatPinned');
  var pinnedText = document.getElementById('chatPinnedText');
  var messagesEl = document.getElementById('chatMessages');
  var inputEl = document.getElementById('chatInput');
  var sendBtn = document.getElementById('chatSend');
  var statusEl = document.getElementById('chatStatus');

  if (!panel || !messagesEl || !inputEl || !sendBtn) return;

  // Standalone mode (chat.html): no launcher button — the panel is
  // always open and fills the page.
  var standalone = !launcher;
  if (standalone) panel.classList.add('is-open');

  var userId = null;
  var userColor = null;
  var isAtBottom = true;
  var seenIds = {};
  var initialLoad = true;
  var openedAt = 0;
  var lastSendAt = 0;
  var hasSentOnce = false;
  var unread = 0;
  var SEND_COOLDOWN = 3000;
  var OPEN_TRAP_MS = 2000;
  var PRESENCE_INTERVAL = 20000;

  if (standalone) openedAt = Date.now();

  var soundOn = true;
  try { soundOn = localStorage.getItem('frogChatSound') !== '0'; } catch (e) { /* ignore */ }

  // English-only guard. The chat is English only, so messages in
  // other scripts (Chinese, Japanese, Korean, Cyrillic, Arabic,
  // Thai, Hindi, Greek, Hebrew, etc.) are blocked from being sent
  // or edited, and are hidden if they are already in the chat.
  // Accented Latin letters, numbers, punctuation and emoji are fine.
  var NON_LATIN_RANGES = [
    [0x0370, 0x052F], // Greek, Cyrillic
    [0x0530, 0x058F], // Armenian
    [0x0590, 0x08FF], // Hebrew, Arabic, Syriac, Thaana, NKo
    [0x0900, 0x0DFF], // Indic scripts
    [0x0E00, 0x0EFF], // Thai, Lao
    [0x0F00, 0x0FFF], // Tibetan
    [0x1000, 0x109F], // Myanmar
    [0x10A0, 0x10FF], // Georgian
    [0x1100, 0x11FF], // Hangul Jamo
    [0x1200, 0x13FF], // Ethiopic, Cherokee
    [0x1400, 0x167F], // Canadian Aboriginal
    [0x16A0, 0x16FF], // Runic
    [0x1780, 0x18AF], // Khmer, Mongolian
    [0x1B00, 0x1B7F], // Balinese, Sundanese, etc.
    [0x2C00, 0x2DFF], // Glagolitic, Coptic, Georgian Supplement
    [0x2E80, 0x2FDF], // CJK radicals
    [0x3000, 0x33FF], // CJK punctuation, Hiragana, Katakana, Bopomofo, Hangul Compat, CJK Compat
    [0x3400, 0x4DBF], // CJK Extension A
    [0x4E00, 0x9FFF], // CJK Unified Ideographs
    [0xA000, 0xA4CF], // Yi
    [0xA960, 0xA97F], // Hangul Jamo Extended-A
    [0xAC00, 0xD7FF], // Hangul Syllables
    [0xF900, 0xFAFF], // CJK Compatibility Ideographs
    [0xFB00, 0xFB4F], // Hebrew/Arabic presentation forms
    [0xFB50, 0xFDFF],
    [0xFE70, 0xFEFF],
    [0xFF00, 0xFFEF]  // Fullwidth / halfwidth forms
  ];

  function isNonLatinCode(code) {
    for (var i = 0; i < NON_LATIN_RANGES.length; i++) {
      if (code >= NON_LATIN_RANGES[i][0] && code <= NON_LATIN_RANGES[i][1]) return true;
    }
    return false;
  }

  function isEnglishOnly(text) {
    if (!text) return true;
    for (var i = 0; i < text.length; i++) {
      var code = text.charCodeAt(i);
      if (code >= 0xD800 && code <= 0xDBFF && i + 1 < text.length) {
        var low = text.charCodeAt(i + 1);
        if (low >= 0xDC00 && low <= 0xDFFF) {
          var cp = (code - 0xD800) * 0x400 + (low - 0xDC00) + 0x10000;
          i++;
          // CJK Extension B+ and other rare scripts sit below the
          // emoji range; emoji and other symbols from U+1F000 up are ok.
          if (cp < 0x1F000) return false;
          continue;
        }
      }
      if (isNonLatinCode(code)) return false;
    }
    return true;
  }

  function showEnglishOnlyNotice() {
    statusEl.textContent = 'English only, please. 🐸';
    setTimeout(function () {
      if (statusEl.textContent === 'English only, please. 🐸') statusEl.textContent = '';
    }, 3000);
  }

  function isAdmin() {
    try { return localStorage.getItem('frogChatAdmin') === '1'; } catch (e) { return false; }
  }

  function stringToColor(str) {
    var hash = 0;
    for (var i = 0; i < str.length; i++) {
      hash = str.charCodeAt(i) + ((hash << 5) - hash);
    }
    return 'hsl(' + (Math.abs(hash) % 360) + ', 75%, 72%)';
  }

  function formatTime(ts) {
    if (!ts || !ts.toDate) return '';
    var d = ts.toDate();
    var now = new Date();
    var diff = Math.floor((now - d) / 60000);
    if (diff < 1) return 'just now';
    if (diff < 60) return diff + 'm ago';
    var hr = Math.floor(diff / 60);
    if (hr < 24) return hr + 'h ago';
    if (now - d < 7 * 86400000) {
      return d.toLocaleDateString('en-US', { weekday: 'short' }) + ' ' +
        d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    }
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }

  function dayLabel(ts) {
    if (!ts || !ts.toDate) return '';
    var d = ts.toDate();
    var now = new Date();
    var startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    var startOfMsg = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    var days = Math.floor((startOfToday - startOfMsg) / 86400000);
    if (days <= 0) return 'Today';
    if (days === 1) return 'Yesterday';
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  function scrollToBottom() {
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  /* -----------------------------------------------------------
     Sound — tiny WebAudio blip, no asset needed.
     AudioContext is created lazily on first user gesture.
     ----------------------------------------------------------- */
  var audioCtx = null;

  function ping() {
    if (!soundOn) return;
    try {
      if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      var osc = audioCtx.createOscillator();
      var gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, audioCtx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(660, audioCtx.currentTime + 0.12);
      gain.gain.setValueAtTime(0.08, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.18);
      osc.connect(gain).connect(audioCtx.destination);
      osc.start();
      osc.stop(audioCtx.currentTime + 0.2);
    } catch (e) { /* audio unavailable */ }
  }

  /* -----------------------------------------------------------
     Unread badge
     ----------------------------------------------------------- */
  function updateBadge() {
    if (!badge) return;
    if (unread > 0) {
      badge.textContent = unread > 9 ? '9+' : String(unread);
      badge.classList.add('is-visible');
    } else {
      badge.classList.remove('is-visible');
    }
  }

  /* -----------------------------------------------------------
     Presence — heartbeat doc per visitor, count recent ones.
     ----------------------------------------------------------- */
  function initPresence() {
    if (!userId) return;
    var presenceRef = db.collection('frogpaperPresence').doc(userId);
    function beat() {
      presenceRef.set({ lastSeen: firebase.firestore.FieldValue.serverTimestamp() }, { merge: true })
        .catch(function () { /* ignore */ });
    }
    beat();
    setInterval(beat, PRESENCE_INTERVAL);
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) beat();
    });
    window.addEventListener('pagehide', function () {
      presenceRef.delete().catch(function () { /* ignore */ });
    });

    var cutoff = new Date(Date.now() - 60000);
    db.collection('frogpaperPresence')
      .where('lastSeen', '>', cutoff)
      .onSnapshot(function (snapshot) {
        if (subtitleEl) {
          var n = snapshot.size;
          subtitleEl.textContent = 'Community chat · ' + n + (n === 1 ? ' frog online' : ' frogs online');
        }
        document.querySelectorAll('.online-pill').forEach(function (pill) {
          pill.hidden = false;
          var countEl = pill.querySelector('.online-count');
          if (countEl) countEl.textContent = snapshot.size;
        });
      }, function () {
        if (subtitleEl) subtitleEl.textContent = 'Community chat';
      });
  }

  /* -----------------------------------------------------------
     Pinned message (admin only)
     ----------------------------------------------------------- */
  function initPinned() {
    function layoutPinned() {
      if (!pinnedBar) return;
      var headerEl = pinnedBar.previousElementSibling;
      if (headerEl) pinnedBar.style.top = headerEl.offsetHeight + 'px';

      if (standalone && messagesEl) {
        if (pinnedBar.classList.contains('is-visible')) {
          var pinnedHeight = Math.ceil(pinnedBar.getBoundingClientRect().height);
          messagesEl.style.paddingTop = (pinnedHeight + 9) + 'px';
        } else {
          messagesEl.style.paddingTop = '';
        }
      }
    }

    db.collection('frogpaperChatConfig').doc('pinned')
      .onSnapshot(function (doc) {
        var raw = doc.exists ? (doc.data().text || '') : '';
        var text = isEnglishOnly(raw) ? raw : '';
        if (pinnedBar && pinnedText) {
          pinnedBar.classList.toggle('is-visible', !!text);
          pinnedText.textContent = text;
          layoutPinned();
        }
      }, function () { /* ignore */ });

    layoutPinned();
    window.addEventListener('resize', layoutPinned);

    if (pinBtn) {
      pinBtn.addEventListener('click', function () {
        if (!isAdmin()) {
          var code = window.prompt('Admin code:');
          if (code === ADMIN_CODE) {
            try { localStorage.setItem('frogChatAdmin', '1'); } catch (e) { /* ignore */ }
          } else {
            if (code !== null) statusEl.textContent = 'Wrong code.';
            return;
          }
        }
        var current = pinnedText ? pinnedText.textContent : '';
        var next = window.prompt('Pinned message (empty to unpin):', current);
        if (next === null) return;
        var ref = db.collection('frogpaperChatConfig').doc('pinned');
        if (next.trim()) {
          ref.set({ text: next.trim().slice(0, 200), adminKey: ADMIN_CODE }, { merge: true })
            .catch(function () { statusEl.textContent = 'Could not pin.'; });
        } else {
          ref.delete().catch(function () { statusEl.textContent = 'Could not unpin.'; });
        }
      });
    }
  }

  /* -----------------------------------------------------------
     Messages
     ----------------------------------------------------------- */
  messagesEl.addEventListener('scroll', function () {
    isAtBottom = messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 60;
  });

  function createMessageEl(data, docId) {
    var wrap = document.createElement('div');
    wrap.className = 'chat-msg' + (data.uid === userId ? ' own' : '');
    if (docId) wrap.setAttribute('data-id', docId);

    var meta = document.createElement('div');
    meta.className = 'chat-msg-meta';
    var name = document.createElement('span');
    name.className = 'chat-msg-name';
    name.style.color = data.color || 'var(--muted)';
    name.textContent = (data.displayName && isEnglishOnly(data.displayName)) ? data.displayName : 'Anonymous';
    var time = document.createElement('span');
    time.textContent = formatTime(data.timestamp);
    meta.appendChild(name);
    meta.appendChild(time);
    if (data.edited) {
      var edited = document.createElement('span');
      edited.className = 'chat-edited';
      edited.textContent = '· edited';
      meta.appendChild(edited);
    }

    var bubble = document.createElement('div');
    bubble.className = 'chat-bubble';
    bubble.textContent = data.text || '';

    wrap.appendChild(meta);
    wrap.appendChild(bubble);

    if (docId && data.uid === userId) {
      var edit = document.createElement('button');
      edit.className = 'chat-edit';
      edit.type = 'button';
      edit.title = 'Edit message';
      edit.setAttribute('aria-label', 'Edit message');
      edit.textContent = '✏️';
      edit.addEventListener('click', function () {
        var next = window.prompt('Edit message:', data.text || '');
        if (next === null) return;
        next = next.trim().slice(0, 500);
        if (!next || next === data.text) return;
        if (!isEnglishOnly(next)) { showEnglishOnlyNotice(); return; }
        db.collection('frogpaperChat').doc(docId)
          .update({ text: next, edited: true })
          .catch(function (err) {
            console.error(err);
            statusEl.textContent = 'Could not edit. Try again.';
            setTimeout(function () { statusEl.textContent = ''; }, 3000);
          });
      });

      var del = document.createElement('button');
      del.className = 'chat-delete';
      del.type = 'button';
      del.title = 'Delete message';
      del.setAttribute('aria-label', 'Delete message');
      del.textContent = '🗑';
      del.addEventListener('click', function () {
        del.disabled = true;
        db.collection('frogpaperChat').doc(docId).delete().catch(function (err) {
          console.error(err);
          del.disabled = false;
          statusEl.textContent = 'Could not delete. Try again.';
          setTimeout(function () { statusEl.textContent = ''; }, 3000);
        });
      });

      var actions = document.createElement('div');
      actions.className = 'chat-msg-actions';
      actions.appendChild(edit);
      actions.appendChild(del);
      wrap.appendChild(actions);
    }

    return wrap;
  }

  function maybeDayDivider(data) {
    var label = dayLabel(data.timestamp);
    if (!label) return;
    var last = messagesEl.lastElementChild;
    if (last && last.classList.contains('chat-day-divider') && last.textContent === label) return;
    var divider = document.createElement('div');
    divider.className = 'chat-day-divider';
    divider.textContent = label;
    messagesEl.appendChild(divider);
  }

  function onNewMessage(data) {
    if (data.uid !== userId) {
      if (!panel.classList.contains('is-open')) {
        unread++;
        updateBadge();
        ping();
      } else if (!isAtBottom) {
        ping();
      }
    }
  }

  function listenForMessages() {
    db.collection('frogpaperChat')
      .orderBy('timestamp', 'desc')
      .limit(50)
      .onSnapshot(function (snapshot) {
        if (initialLoad) {
          messagesEl.innerHTML = '';
          seenIds = {};
          var docs = snapshot.docs.slice().reverse();
          var shown = 0;
          docs.forEach(function (doc) {
            var data = doc.data();
            seenIds[doc.id] = true;
            if (!isEnglishOnly(data.text || '')) return;
            maybeDayDivider(data);
            messagesEl.appendChild(createMessageEl(data, doc.id));
            shown++;
          });
          if (!shown) {
            var empty = document.createElement('div');
            empty.className = 'chat-empty';
            empty.innerHTML = 'No messages yet.<br>Be the first to say hi! 🐸';
            messagesEl.appendChild(empty);
          }
          initialLoad = false;
          scrollToBottom();
          return;
        }

        snapshot.docChanges().forEach(function (change) {
          if (change.type === 'removed') {
            var gone = messagesEl.querySelector('[data-id="' + change.doc.id + '"]');
            if (gone) gone.remove();
            delete seenIds[change.doc.id];
            return;
          }
          if (change.type === 'modified') {
            var mod = messagesEl.querySelector('[data-id="' + change.doc.id + '"]');
            var fresh = change.doc.data();
            if (!isEnglishOnly(fresh.text || '')) {
              if (mod) mod.remove();
              return;
            }
            if (mod) {
              var bubble = mod.querySelector('.chat-bubble');
              if (bubble) bubble.textContent = fresh.text || '';
              var metaEdited = mod.querySelector('.chat-msg-meta');
              if (fresh.edited && metaEdited && !metaEdited.querySelector('.chat-edited')) {
                var ed = document.createElement('span');
                ed.className = 'chat-edited';
                ed.textContent = '· edited';
                metaEdited.appendChild(ed);
              }
            } else {
              maybeDayDivider(fresh);
              messagesEl.appendChild(createMessageEl(fresh, change.doc.id));
              if (isAtBottom) scrollToBottom();
            }
            return;
          }
          if (change.type !== 'added' || seenIds[change.doc.id]) return;
          seenIds[change.doc.id] = true;
          var empty = messagesEl.querySelector('.chat-empty');
          if (empty) empty.remove();
          var data = change.doc.data();
          // Swap the optimistic temp bubble for the confirmed message.
          var pending = messagesEl.querySelector('[data-temp]');
          if (pending && data.uid === userId &&
              pending.querySelector('.chat-bubble').textContent === data.text) {
            pending.remove();
          }
          if (!isEnglishOnly(data.text || '')) return;
          onNewMessage(data);
          maybeDayDivider(data);
          messagesEl.appendChild(createMessageEl(data, change.doc.id));
          if (isAtBottom || data.uid === userId) scrollToBottom();
        });
      }, function (err) {
        console.error('Chat listener error', err);
        statusEl.textContent = 'Chat unavailable right now.';
      });
  }

  function getChatName() {
    var name = null;
    try {
      name = localStorage.getItem('frogChatName');
    } catch (e) { /* private mode */ }
    if (name && isEnglishOnly(name)) return name;

    name = window.prompt('What should we call you in the chat? (English letters only)', '');
    if (name && name.trim()) {
      name = name.trim().slice(0, 30);
      if (!isEnglishOnly(name)) {
        showEnglishOnlyNotice();
        name = '';
      }
    }
    if (!name) {
      var adj = ['Chill', 'Cosmic', 'Groovy', 'Zen', 'Epic', 'Mellow', 'Frosty', 'Nimble'];
      var noun = ['Frog', 'Toad', 'Newt', 'Tadpole', 'Bullfrog', 'Treefrog'];
      name = adj[Math.floor(Math.random() * adj.length)] +
        noun[Math.floor(Math.random() * noun.length)] +
        Math.floor(Math.random() * 99);
    }
    try {
      localStorage.setItem('frogChatName', name);
    } catch (e) { /* private mode */ }
    return name;
  }

  function sendMessage() {
    var text = inputEl.value.trim();
    if (!text || !userId) return;
    if (!isEnglishOnly(text)) { showEnglishOnlyNotice(); return; }

    var now = Date.now();
    if (!hasSentOnce && openedAt && now - openedAt < OPEN_TRAP_MS) {
      statusEl.textContent = 'One sec…';
      return;
    }
    if (now - lastSendAt < SEND_COOLDOWN) {
      statusEl.textContent = 'Easy there — one message every few seconds.';
      setTimeout(function () { statusEl.textContent = ''; }, 2000);
      return;
    }
    lastSendAt = now;
    hasSentOnce = true;

    inputEl.value = '';
    inputEl.focus();

    var chatName = getChatName();
    var tempEl = createMessageEl({
      text: text,
      uid: userId,
      color: userColor,
      displayName: chatName,
      timestamp: { toDate: function () { return new Date(); } }
    });
    tempEl.setAttribute('data-temp', '1');
    var empty = messagesEl.querySelector('.chat-empty');
    if (empty) empty.remove();
    messagesEl.appendChild(tempEl);
    scrollToBottom();

    db.collection('frogpaperChat').add({
      text: text.slice(0, 500),
      uid: userId,
      color: userColor,
      displayName: chatName,
      timestamp: firebase.firestore.FieldValue.serverTimestamp()
    }).catch(function (err) {
      console.error(err);
      tempEl.remove();
      statusEl.textContent = 'Failed to send. Try again.';
      setTimeout(function () { statusEl.textContent = ''; }, 3000);
    });
  }

  /* -----------------------------------------------------------
     Panel open/close, sound toggle, resize
     ----------------------------------------------------------- */
  function setOpen(open) {
    panel.classList.toggle('is-open', open);
    if (launcher) launcher.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) {
      openedAt = Date.now();
      unread = 0;
      updateBadge();
      inputEl.focus();
      scrollToBottom();
    }
  }

  if (launcher) {
    launcher.addEventListener('click', function () {
      setOpen(!panel.classList.contains('is-open'));
      ping(); // unlock audio on first gesture
    });
  }

  if (closeBtn) {
    closeBtn.addEventListener('click', function () { setOpen(false); });
  }

  document.querySelectorAll('.online-pill').forEach(function (pill) {
    pill.addEventListener('click', function () {
      setOpen(true);
      ping();
    });
  });

  if (soundBtn) {
    function renderSoundBtn() {
      soundBtn.textContent = soundOn ? '🔊' : '🔇';
      soundBtn.title = soundOn ? 'Mute new-message sounds' : 'Unmute new-message sounds';
    }
    renderSoundBtn();
    soundBtn.addEventListener('click', function () {
      soundOn = !soundOn;
      try { localStorage.setItem('frogChatSound', soundOn ? '1' : '0'); } catch (e) { /* ignore */ }
      renderSoundBtn();
    });
  }

  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && panel.classList.contains('is-open')) {
      setOpen(false);
      launcher.focus();
    }
  });

  sendBtn.addEventListener('click', sendMessage);
  inputEl.addEventListener('keydown', function (event) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      sendMessage();
    }
  });

  // Deep link: ?chat=open opens the panel automatically (used by the apps).
  if (/[?&]chat=open/.test(window.location.search)) {
    setOpen(true);
  }

  /* -----------------------------------------------------------
     Resizable panel — drag the bottom-left grip.
     Size persists in localStorage across visits.
     ----------------------------------------------------------- */
  var resizeHandle = document.getElementById('chatResize');
  var SIZE_KEY = 'frogChatSize';
  var MIN_W = 320;
  var MIN_H = 380;

  function clampSize(w, h) {
    return {
      w: Math.min(Math.max(w, MIN_W), window.innerWidth - 32),
      h: Math.min(Math.max(h, MIN_H), window.innerHeight - 100)
    };
  }

  function applySize(w, h) {
    var size = clampSize(w, h);
    panel.style.width = size.w + 'px';
    panel.style.height = size.h + 'px';
    panel.style.maxWidth = 'none';
    panel.style.maxHeight = 'none';
  }

  if (resizeHandle) {
    try {
      var saved = JSON.parse(localStorage.getItem(SIZE_KEY) || 'null');
      if (saved && saved.w && saved.h) applySize(saved.w, saved.h);
    } catch (e) { /* ignore corrupt value */ }
  }

  window.addEventListener('resize', function () {
    if (window.innerWidth <= 480) {
      panel.style.width = '';
      panel.style.height = '';
      panel.style.maxWidth = '';
      panel.style.maxHeight = '';
      return;
    }
    if (panel.style.width) {
      var rect = panel.getBoundingClientRect();
      applySize(rect.width, rect.height);
    }
  });

  if (resizeHandle) {
    resizeHandle.addEventListener('pointerdown', function (event) {
      if (window.innerWidth <= 480) return;
      event.preventDefault();
      var startX = event.clientX;
      var startY = event.clientY;
      var startW = panel.getBoundingClientRect().width;
      var startH = panel.getBoundingClientRect().height;

      function onMove(moveEvent) {
        // Panel is anchored to the right edge, so its left edge is the
        // moving one: dragging left widens, dragging right narrows.
        applySize(startW - (moveEvent.clientX - startX), startH + (startY - moveEvent.clientY));
      }

      function onUp() {
        document.removeEventListener('pointermove', onMove);
        document.removeEventListener('pointerup', onUp);
        var rect = panel.getBoundingClientRect();
        try {
          localStorage.setItem(SIZE_KEY, JSON.stringify({ w: rect.width, h: rect.height }));
        } catch (e) { /* private mode */ }
      }

      document.addEventListener('pointermove', onMove);
      document.addEventListener('pointerup', onUp);
    });
  }

  /* -----------------------------------------------------------
     Connect
     ----------------------------------------------------------- */
  statusEl.textContent = 'Connecting…';
  auth.signInAnonymously().then(function (cred) {
    userId = cred.user.uid;
    userColor = stringToColor(userId);
    statusEl.textContent = '';
    listenForMessages();
    initPresence();
    initPinned();
  }).catch(function (err) {
    console.error(err);
    statusEl.textContent = 'Could not connect. Refresh to retry.';
  });
})();
