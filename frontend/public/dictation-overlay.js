// Minuet dictation pill. Rust calls window.minuetDictation.set(state, message)
// through WebviewWindow::eval, so this page needs no Tauri permissions.
(function () {
  var pill = document.getElementById('pill');
  var label = document.getElementById('label');
  var LABELS = { listening: 'Listening', transcribing: 'Writing it down' };

  window.minuetDictation = {
    set: function (state, message) {
      pill.className = 'pill';
      if (state === 'hidden') {
        return;
      }
      pill.classList.add(state);
      label.textContent = message || LABELS[state] || '';
      // Next frame, so the entrance transition runs.
      requestAnimationFrame(function () {
        pill.classList.add('on');
      });
    },
  };
})();
