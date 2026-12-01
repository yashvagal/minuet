// Minuet "meeting coming up" card. Rust calls window.minuetPopup.show(meeting) through
// WebviewWindow::eval; the buttons call the meeting_popup_action command.
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var card = $('card');
  var meeting = null;
  var shownAt = 0;
  var timer = null;
  // The card goes away on its own 10 minutes after the meeting starts.
  var EXPIRE_AFTER_START_MS = 10 * 60 * 1000;

  function send(action) {
    if (!meeting) return;
    var key = meeting.key;
    meeting = null;
    card.classList.remove('on');
    try {
      window.__TAURI_INTERNALS__.invoke('meeting_popup_action', { action: action, key: key });
    } catch (e) {
      console.warn('Minuet popup action failed', e);
    }
  }

  function clock(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }

  function update() {
    if (!meeting) return;
    var start = new Date(meeting.start).getTime();
    var now = Date.now();
    var mins = Math.round((start - now) / 60000);
    var text;
    if (now >= start + EXPIRE_AFTER_START_MS) {
      send('expire');
      return;
    }
    if (mins >= 1) text = 'In ' + mins + ' min';
    else if (mins > -1) text = 'Starting now';
    else text = 'Started ' + -mins + ' min ago';
    $('whenText').textContent = text;
    card.classList.toggle('now', mins < 1);
    var span = Math.max(start - shownAt, 1);
    var done = Math.min(1, Math.max(0, (now - shownAt) / span));
    $('progress').style.width = (done * 100).toFixed(1) + '%';
  }

  window.minuetPopup = {
    show: function (m) {
      meeting = m;
      shownAt = Date.now();
      $('title').textContent = m.title || 'Meeting';
      var bits = [clock(m.start) + ' - ' + clock(m.end)];
      if (m.people) bits.push(m.people);
      else if (m.sourceLabel) bits.push(m.sourceLabel);
      $('meta').textContent = bits.join(' · ');
      $('openText').textContent = m.openLine || '';
      $('openText').title = m.openLine || '';
      $('open').classList.toggle('hidden', !m.openLine);
      var hasLink = !!m.meetingUrl;
      $('join').classList.toggle('hidden', !hasLink);
      $('startOnly').classList.toggle('hidden', !hasLink);
      $('start').classList.toggle('hidden', hasLink);
      card.classList.remove('on');
      update();
      if (timer) clearInterval(timer);
      timer = setInterval(update, 15000);
      requestAnimationFrame(function () { card.classList.add('on'); });
    },
    clear: function () {
      meeting = null;
      card.classList.remove('on');
      if (timer) clearInterval(timer);
      timer = null;
    },
  };

  $('close').addEventListener('click', function () { send('dismiss'); });
  $('join').addEventListener('click', function () { send('join'); });
  $('start').addEventListener('click', function () { send('start'); });
  $('startOnly').addEventListener('click', function () { send('start'); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') send('dismiss'); });
})();
