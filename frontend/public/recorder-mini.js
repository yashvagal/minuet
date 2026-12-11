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

  // Drag anywhere on the pill except Pause and Stop. A press that moves more than a few pixels drags the window
  // (the system takes over from there); a press that doesn't is a normal click, so the time still opens Minuet.
  var press = null;
  var dragged = false;
  $('pill').addEventListener('mousedown', function (e) {
    if (e.button !== 0 || e.target.closest('#pause, #stop')) return;
    press = { x: e.screenX, y: e.screenY };
    dragged = false;
  });
  window.addEventListener('mousemove', function (e) {
    if ((e.buttons & 1) === 0) {
      // the system's drag loop can swallow the mouseup
      press = null;
      $('pill').classList.remove('dragging');
      return;
    }
    if (!press || dragged) return;
    if (Math.abs(e.screenX - press.x) + Math.abs(e.screenY - press.y) < 4) return;
    dragged = true;
    $('pill').classList.add('dragging');
    invoke('recorder_mini_drag').catch(function () {});
  });
  window.addEventListener('mouseup', function () {
    press = null;
    $('pill').classList.remove('dragging');
  });
  $('pill').addEventListener('contextmenu', function (e) {
    e.preventDefault();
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
