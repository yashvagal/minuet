// Minuet's small recording timer. Rust shows it with window.minuetMini.start() and hides it with stop();
// the time comes from get_recording_state once a second, and the buttons call recorder_mini_action.
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var timer = null;
  var paused = false;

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
    $('label').textContent = paused ? 'Paused' : 'Recording';
    $('pauseIcon').style.display = paused ? 'none' : '';
    $('playIcon').style.display = paused ? '' : 'none';
    $('pause').title = paused ? 'Resume' : 'Pause';
    $('pause').setAttribute('aria-label', paused ? 'Resume' : 'Pause');
  }

  function tick() {
    invoke('get_recording_state').then(render).catch(function () {});
  }

  // Drag anywhere on the pill except Pause and Stop. A press that moves more than a few pixels drags; one that
  // doesn't is a normal click, so the time still opens Minuet. Minuet moves the window itself (it follows the
  // cursor), and pointer capture keeps the moves coming even if the cursor gets ahead of the window.
  var press = null;
  var dragged = false;
  var frame = 0;
  $('pill').addEventListener('pointerdown', function (e) {
    if (e.button !== 0 || e.target.closest('#pause, #stop')) return;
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

  window.minuetMini = {
    start: function () {
      tick();
      if (!timer) timer = setInterval(tick, 1000);
      $('pill').classList.add('on');
    },
    stop: function () {
      if (timer) clearInterval(timer);
      timer = null;
      $('pill').classList.remove('on');
    },
  };
})();
