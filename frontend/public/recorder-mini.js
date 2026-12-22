// Minuet's small recording timer. Rust shows it with window.minuetMini.start() and hides it with stop(). The time
// comes from get_recording_state once a second, the sound meter from recording_levels a few times a second, whether
// someone is sharing from screens_status; the buttons call recorder_mini_action.
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var timer = null;
  var levelTimer = null;
  var paused = false;
  /** No sound on either side for this long while recording: show the warning. */
  var SILENT_WARN_SECS = 120;

  function invoke(cmd, args) {
    try {
      return window.__TAURI_INTERNALS__.invoke(cmd, args || {});
    } catch (e) {
      return Promise.reject(e);
    }
  }

  function format(seconds) {
    var s = Math.max(0, Math.floor(seconds || 0));
    var h = Math.floor(s / 3600);
    var m = Math.floor((s % 3600) / 60);
    var sec = s % 60;
    var mm = h > 0 ? String(m).padStart(2, '0') : String(m);
    return (h > 0 ? h + ':' : '') + mm + ':' + String(sec).padStart(2, '0');
  }

  function render(state) {
    if (!state || !state.is_recording) return;
    paused = !!state.is_paused;
    $('pill').classList.toggle('paused', paused);
    $('clock').textContent = format(state.active_duration != null ? state.active_duration : state.recording_duration);
    $('pauseIcon').style.display = paused ? 'none' : '';
    $('playIcon').style.display = paused ? '' : 'none';
    $('pause').title = paused ? 'Resume' : 'Pause';
    $('pause').setAttribute('aria-label', paused ? 'Resume' : 'Pause');
  }

  function renderScreens(status) {
    var sharing = !!(status && status.sharing);
    $('pill').classList.toggle('sharing', sharing);
    if (!sharing) return;
    var n = status.caught || 0;
    $('chip').textContent = n > 0 ? (n === 1 ? '1 screen' : n + ' screens') : status.catching ? 'Catching screens' : 'Sharing';
    $('chip').title = (status.who === 'You' ? "You're sharing" : (status.who || 'Someone') + ' is sharing') + (n ? ' · ' + n + ' caught' : '');
  }

  function renderLevels(levels) {
    if (!levels) return;
    var silent = !paused && levels.silent_secs >= SILENT_WARN_SECS;
    $('pill').classList.toggle('silent', silent);
    var level = Math.max(levels.mic || 0, levels.system || 0);
    var bars = $('meter').children;
    var shape = [0.55, 0.85, 1, 0.75, 0.5];
    for (var i = 0; i < bars.length; i++) {
      bars[i].style.height = Math.max(3, Math.round(16 * level * shape[i])) + 'px';
    }
  }

  function tick() {
    invoke('get_recording_state').then(render).catch(function () {});
    invoke('screens_status').then(renderScreens).catch(function () {});
  }

  function levelsTick() {
    if (paused) return;
    invoke('recording_levels').then(renderLevels).catch(function () {});
  }

  // Drag anywhere on the pill except Pause and Stop. A press that moves more than a few pixels drags; one that
  // doesn't is a normal click, so the time still opens Minuet. Minuet moves the window itself (it follows the
  // cursor), and pointer capture keeps the moves coming even if the cursor gets ahead of the window.
  var press = null;
  var dragged = false;
  var frame = 0;
  $('pill').addEventListener('pointerdown', function (e) {
    if (e.button !== 0 || e.target.closest('#pause, #stop, #note, #snap, #checkMic, #noteBox')) return;
    press = { x: e.screenX, y: e.screenY, id: e.pointerId };
    dragged = false;
    invoke('recorder_mini_drag_start').catch(function () {});
  });
  $('pill').addEventListener('pointermove', function (e) {
    if (!press || e.pointerId !== press.id) return;
    if ((e.buttons & 1) === 0) return endDrag();
    if (!dragged && Math.abs(e.screenX - press.x) + Math.abs(e.screenY - press.y) < 4) return;
    if (!dragged) {
      dragged = true;
      $('pill').classList.add('dragging');
      // Captured only once it's a drag, so a plain click still reaches the time button.
      try { $('pill').setPointerCapture(e.pointerId); } catch (err) {}
    }
    if (frame) return;
    frame = requestAnimationFrame(function () {
      frame = 0;
      invoke('recorder_mini_drag_move').catch(function () {});
    });
  });
  function endDrag() {
    if (!press) return;
    press = null;
    $('pill').classList.remove('dragging');
    var last = dragged ? invoke('recorder_mini_drag_move').catch(function () {}) : Promise.resolve();
    last.then(function () { return invoke('recorder_mini_drag_end'); }).catch(function () {});
  }
  $('pill').addEventListener('pointerup', endDrag);
  $('pill').addEventListener('pointercancel', endDrag);
  $('pill').addEventListener('lostpointercapture', endDrag);
  // Right-click used to snap it back to the top, which was easy to hit by accident; now only a double-click on
  // the dots does that.
  $('pill').addEventListener('contextmenu', function (e) { e.preventDefault(); });
  document.querySelector('.grip').addEventListener('dblclick', function () {
    invoke('recorder_mini_reset_position').catch(function () {});
  });

  $('open').addEventListener('click', function () {
    if (dragged) {
      dragged = false;
      return;
    }
    invoke('recorder_mini_action', { action: 'open' });
  });
  $('pause').addEventListener('click', function () {
    invoke('recorder_mini_action', { action: paused ? 'resume' : 'pause' }).then(function () { setTimeout(tick, 300); });
  });
  $('stop').addEventListener('click', function () { invoke('recorder_mini_action', { action: 'stop' }); });
  $('checkMic').addEventListener('click', function () { invoke('recorder_mini_action', { action: 'check_mic' }); });
  $('snap').addEventListener('click', function () {
    $('snap').disabled = true;
    invoke('recorder_mini_action', { action: 'snapshot' })
      .catch(function () {})
      .then(function () { $('snap').disabled = false; });
  });

  // Quick note: the box opens under the pill and takes the keyboard until Enter or Esc.
  function closeNote() {
    $('noteBox').classList.remove('open');
    $('noteText').value = '';
    invoke('recorder_mini_action', { action: 'note_close' }).catch(function () {});
  }
  $('note').addEventListener('click', function () {
    if ($('noteBox').classList.contains('open')) return closeNote();
    $('noteBox').classList.add('open');
    invoke('recorder_mini_action', { action: 'note_open' })
      .catch(function () {})
      .then(function () { setTimeout(function () { $('noteText').focus(); }, 60); });
  });
  $('noteBox').addEventListener('submit', function (e) {
    e.preventDefault();
    var text = $('noteText').value.trim();
    $('noteBox').classList.remove('open');
    $('noteText').value = '';
    invoke('recorder_mini_note', { text: text }).catch(function () {});
  });
  $('noteText').addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeNote();
    }
  });

  window.minuetMini = {
    start: function () {
      tick();
      if (!timer) timer = setInterval(tick, 1000);
      if (!levelTimer) levelTimer = setInterval(levelsTick, 150);
      $('pill').classList.add('on');
    },
    stop: function () {
      if (timer) clearInterval(timer);
      if (levelTimer) clearInterval(levelTimer);
      timer = null;
      levelTimer = null;
      $('pill').classList.remove('on');
      $('noteBox').classList.remove('open');
    },
  };

  // The window opens fresh for each recording, so a start() sent before the page loaded is caught up here.
  invoke('get_recording_state').then(function (state) {
    if (state && state.is_recording && !timer) window.minuetMini.start();
  }).catch(function () {});
})();
