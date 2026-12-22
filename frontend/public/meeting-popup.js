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

  // "Meeting detected": another app started using the mic with no calendar meeting card showing.
  // Goes away after 2 minutes if nobody answers.
  var DETECTED_EXPIRE_MS = 2 * 60 * 1000;
  function updateDetected() {
    var left = DETECTED_EXPIRE_MS - (Date.now() - shownAt);
    if (left <= 0) { send('expire'); return; }
    $('progress').style.width = ((1 - left / DETECTED_EXPIRE_MS) * 100).toFixed(1) + '%';
  }

  // "Looks like your meeting ended": counts down, then stops the recording unless you keep it going.
  var endsAt = 0;
  var countdownFrom = 30;
  function updateEnding() {
    var left = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
    $('whenText').textContent = 'Stopping in ' + left + ' s';
    $('progress').style.width = ((1 - left / countdownFrom) * 100).toFixed(1) + '%';
    if (left <= 0) send('stop');
  }

  // "Add this word?": a fix typed after a dictation. Goes away after 20 seconds.
  var WORD_EXPIRE_MS = 20 * 1000;
  function updateWord() {
    var left = WORD_EXPIRE_MS - (Date.now() - shownAt);
    if (left <= 0) { send('expire'); return; }
    $('progress').style.width = ((1 - left / WORD_EXPIRE_MS) * 100).toFixed(1) + '%';
  }

  function update() {
    if (!meeting) return;
    if (meeting.kind === 'word') return updateWord();
    if (meeting.kind === 'ending') return updateEnding();
    if (meeting.kind === 'detected') return updateDetected();
    var start = new Date(meeting.start).getTime();
    var now = Date.now();
    var mins = Math.round((start - now) / 60000);
    var text;
    if (now >= start + EXPIRE_AFTER_START_MS) {
      send('expire');
      return;
    }
    if (mins >= 1) text = 'Starts in ' + mins + ' min';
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
      $('waiting').textContent = m.waiting ? 'Next: ' + m.waiting : '';
      $('waiting').classList.toggle('hidden', !m.waiting);
      var ending = m.kind === 'ending';
      var detected = m.kind === 'detected';
      var word = m.kind === 'word';
      $('addWord').classList.toggle('hidden', !word);
      $('notNow').classList.toggle('hidden', !word);
      if (word) {
        card.classList.remove('ending');
        card.classList.add('now');
        $('title').textContent = m.title || 'Add this word to your dictionary?';
        $('title').title = m.title || '';
        $('meta').textContent = m.people || '';
        $('meta').title = m.people || '';
        $('whenText').textContent = 'Dictation';
        ['open', 'join', 'start', 'startOnly', 'stopNow', 'keep', 'mute'].forEach(function (id) { $(id).classList.add('hidden'); });
        card.classList.remove('on');
        update();
        if (timer) clearInterval(timer);
        timer = setInterval(update, 500);
        requestAnimationFrame(function () { card.classList.add('on'); });
        return;
      }
      card.classList.toggle('ending', ending);
      card.classList.toggle('now', detected);
      $('mute').classList.toggle('hidden', !detected || !m.sourceLabel);
      if (detected) {
        $('title').textContent = m.title || 'Meeting detected';
        $('meta').textContent = m.people || 'Another app is using your microphone.';
        $('whenText').textContent = 'Now';
        $('open').classList.add('hidden');
        $('join').classList.add('hidden');
        $('startOnly').classList.add('hidden');
        $('stopNow').classList.add('hidden');
        $('keep').classList.add('hidden');
        $('start').classList.remove('hidden');
        $('mute').textContent = 'Not for ' + m.sourceLabel;
        card.classList.remove('on');
        update();
        if (timer) clearInterval(timer);
        timer = setInterval(update, 1000);
        requestAnimationFrame(function () { card.classList.add('on'); });
        return;
      }
      if (ending) {
        countdownFrom = Math.max(5, m.countdownSecs || 30);
        endsAt = shownAt + countdownFrom * 1000;
        $('title').textContent = m.title || 'Looks like your meeting ended';
        $('meta').textContent = m.people || 'Minuet will stop and save your notes.';
        $('open').classList.add('hidden');
        $('join').classList.add('hidden');
        $('start').classList.add('hidden');
        $('startOnly').classList.add('hidden');
        $('stopNow').classList.remove('hidden');
        $('keep').classList.remove('hidden');
        card.classList.remove('on');
        update();
        if (timer) clearInterval(timer);
        timer = setInterval(update, 1000);
        requestAnimationFrame(function () { card.classList.add('on'); });
        return;
      }
      $('stopNow').classList.add('hidden');
      $('keep').classList.add('hidden');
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
    // Another card joined the queue while this one shows: only the waiting line changes.
    waiting: function (title) {
      $('waiting').textContent = title ? 'Next: ' + title : '';
      $('waiting').classList.toggle('hidden', !title);
    },
    clear: function () {
      meeting = null;
      card.classList.remove('on');
      if (timer) clearInterval(timer);
      timer = null;
    },
  };

  // On the ending card, closing it means "keep recording": nothing stops without the countdown or Stop now.
  $('close').addEventListener('click', function () { send(meeting && meeting.kind === 'ending' ? 'keep' : 'dismiss'); });
  $('stopNow').addEventListener('click', function () { send('stop'); });
  $('keep').addEventListener('click', function () { send('keep'); });
  $('mute').addEventListener('click', function () { send('mute'); });
  $('addWord').addEventListener('click', function () { send('add'); });
  $('notNow').addEventListener('click', function () { send('dismiss'); });
  $('join').addEventListener('click', function () { send('join'); });
  $('start').addEventListener('click', function () { send('start'); });
  $('startOnly').addEventListener('click', function () { send('start'); });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') send(meeting && meeting.kind === 'ending' ? 'keep' : 'dismiss');
  });

  // The window opens only when there's a card, so a new one asks for it.
  try {
    window.__TAURI_INTERNALS__.invoke('meeting_popup_current').then(function (m) {
      if (m) window.minuetPopup.show(m);
    }).catch(function () {});
  } catch (e) {}
})();
