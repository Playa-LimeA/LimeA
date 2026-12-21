(function () {
  'use strict';

  /* ---------- 轻提示 ---------- */
  var toastEl = document.getElementById('toast');
  var toastTimer = null;

  function showToast(message) {
    if (!toastEl) return;
    toastEl.textContent = message;
    toastEl.classList.add('is-show');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () {
      toastEl.classList.remove('is-show');
    }, 2600);
  }

  /* ---------- 跨站传送门拦截 ---------- */
  document.addEventListener('click', function (event) {
    var link = event.target.closest ? event.target.closest('[data-host]') : null;
    if (!link) return;
    event.preventDefault();
    var host = link.dataset.host;
    var label = link.textContent.trim();
    document.dispatchEvent(new CustomEvent('limea:navigate', { detail: { host: host, label: label } }));
    if (window.parent !== window) {
      window.parent.postMessage({ type: 'limea-world:navigate', host: host }, '*');
    }
    showToast('已拦截前往 ' + host + ' 的传送门');
  });

  /* ---------- 模拟收音机 ---------- */
  var radioBody = document.getElementById('radioBody');
  var player = document.getElementById('player');
  var playBtn = document.getElementById('playBtn');
  var playLabel = document.getElementById('playLabel');
  var playerStatus = document.getElementById('playerStatus');
  var stationName = document.getElementById('stationName');
  var stationFreq = document.getElementById('stationFreq');
  var stationHost = document.getElementById('stationHost');
  var stationDesc = document.getElementById('stationDesc');
  var dialNeedle = document.getElementById('dialNeedle');
  var dialFreq = document.getElementById('dialFreq');
  var waveBars = document.getElementById('waveBars');
  var channelBtns = document.querySelectorAll('.channel');

  var CHANNELS = [
    {
      freq: '104.8',
      name: '潮汐早班',
      host: '主播 小汐',
      desc: '早间新闻、路况和一杯温豆浆。小汐会替你数一遍今天的晴天，顺便提醒你带伞——虽然从来用不上。',
      needle: '24%',
      dur: '0.9s'
    },
    {
      freq: '98.6',
      name: '海风慢调',
      host: '无人值守 · 自动播放',
      desc: '没有主播，只有歌单和一整片海。适合晾衣服、发呆，把下午过得很慢很慢。',
      needle: '50%',
      dur: '1.35s'
    },
    {
      freq: '107.9',
      name: '夜航灯塔',
      host: '主播 小汐（晚间档）',
      desc: '点歌、来信和睡不着的耳朵。灯塔每晚八点整会多亮一下，节目也差不多。',
      needle: '77%',
      dur: '1.1s'
    }
  ];

  /* 生成波形条：高度与节奏随机，但每次打开都长一个样 */
  if (waveBars) {
    for (var i = 0; i < 26; i += 1) {
      var bar = document.createElement('span');
      bar.className = 'wave__bar';
      var wave = Math.sin(i * 1.15) * 0.24 + 0.5;
      var height = Math.max(0.22, Math.min(0.95, wave + (i % 3) * 0.07));
      bar.style.setProperty('--h', height.toFixed(2));
      bar.style.setProperty('--d', ((i * 7) % 10 / 10).toFixed(2) + 's');
      waveBars.appendChild(bar);
    }
  }

  function setChannel(index) {
    var channel = CHANNELS[index];
    if (!channel) return;
    if (radioBody) radioBody.dataset.channel = String(index);
    if (dialNeedle) dialNeedle.style.left = channel.needle;
    if (dialFreq) dialFreq.textContent = channel.freq;
    if (stationName) stationName.textContent = channel.name;
    if (stationFreq) stationFreq.textContent = 'FM ' + channel.freq;
    if (stationHost) stationHost.textContent = channel.host;
    if (stationDesc) stationDesc.textContent = channel.desc;
    if (waveBars) waveBars.style.setProperty('--dur', channel.dur);
    for (var j = 0; j < channelBtns.length; j += 1) {
      var active = j === index;
      channelBtns[j].classList.toggle('is-active', active);
      channelBtns[j].setAttribute('aria-pressed', active ? 'true' : 'false');
    }
  }

  var playing = false;

  function setPlaying(next) {
    playing = next;
    if (player) player.classList.toggle('is-playing', playing);
    if (radioBody) radioBody.classList.toggle('is-on', playing);
    if (playBtn) playBtn.setAttribute('aria-pressed', playing ? 'true' : 'false');
    if (playLabel) playLabel.textContent = playing ? '暂停' : '播放';
    if (playerStatus) playerStatus.textContent = playing ? '正在播出' : '已暂停';
  }

  if (playBtn) {
    playBtn.addEventListener('click', function () {
      setPlaying(!playing);
    });
  }

  for (var c = 0; c < channelBtns.length; c += 1) {
    channelBtns[c].addEventListener('click', function () {
      var index = Number(this.dataset.channel);
      setChannel(isNaN(index) ? 0 : index);
    });
  }

  setChannel(0);
  setPlaying(false);

  /* ---------- 点歌留言 ---------- */
  var form = document.getElementById('requestForm');
  var nickInput = document.getElementById('nickInput');
  var songInput = document.getElementById('songInput');
  var msgInput = document.getElementById('msgInput');
  var formHint = document.getElementById('formHint');
  var songList = document.getElementById('songList');
  var requestCount = document.getElementById('requestCount');
  var requestTotal = songList ? songList.children.length : 0;

  function makeLine(className, text) {
    var p = document.createElement('p');
    p.className = className;
    p.textContent = text;
    return p;
  }

  if (form && nickInput && songInput && msgInput && songList) {
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      var nick = nickInput.value.trim();
      var song = songInput.value.trim();
      var msg = msgInput.value.trim();

      if (!nick || !song || !msg) {
        if (formHint) formHint.textContent = '昵称、歌名和一句话都要填，主播才看得到。';
        if (!nick) nickInput.focus();
        else if (!song) songInput.focus();
        else msgInput.focus();
        return;
      }

      if (formHint) formHint.textContent = '';
      var cleanSong = song.replace(/^《+/, '').replace(/》+$/, '');

      var card = document.createElement('li');
      card.className = 'song-card is-new';

      var head = document.createElement('p');
      head.className = 'song-card__head';
      var nameEl = document.createElement('strong');
      nameEl.textContent = nick;
      var timeEl = document.createElement('span');
      timeEl.textContent = '刚刚';
      head.appendChild(nameEl);
      head.appendChild(timeEl);

      card.appendChild(head);
      card.appendChild(makeLine('song-card__song', '点播《' + cleanSong + '》'));
      card.appendChild(makeLine('song-card__msg', msg));
      songList.insertBefore(card, songList.firstChild);

      requestTotal += 1;
      if (requestCount) requestCount.textContent = String(requestTotal);

      form.reset();
      showToast('点歌单已投递，' + nick + '，等主播念到你的名字');
    });
  }
})();
