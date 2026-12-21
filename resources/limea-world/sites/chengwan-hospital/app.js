(function () {
  'use strict';

  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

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
    }, 2800);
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

  /* ---------- 科室数据 ---------- */
  var departments = {
    internal: {
      index: '01 / 06', name: '内科', tag: '内科 · INTERNAL MEDICINE',
      desc: '感冒发热、血压血糖、胃肠不适、体检报告解读都归这里。先把症状说清楚，再一起把日子过舒服。',
      hours: '周一至周日 08:00–17:00（午间 12:00–13:30 值班门诊）', place: '门诊楼 2F · A 区',
      note: '空腹抽血请赶在 10:00 前；少熬夜，胃和人都比较老实。', tags: ['感冒发热', '慢病随访', '体检解读']
    },
    surgery: {
      index: '02 / 06', name: '外科', tag: '外科 · SURGERY',
      desc: '换药拆线、扭伤擦伤、体表小肿物、术前术后复查。小伤口也别硬扛，处理干净好得快。',
      hours: '周一至周六 08:00–17:00；周日上午 08:00–12:00', place: '门诊楼 3F · B 区',
      note: '摔伤后先别揉，冰敷 15 分钟再来；海风再舒服也别急着下水。', tags: ['换药拆线', '扭伤处理', '术后复查']
    },
    pediatrics: {
      index: '03 / 06', name: '儿科', tag: '儿科 · PEDIATRICS',
      desc: '发热咳嗽、生长发育、疫苗咨询、常见小毛病。诊区有绘本和矮矮的洗手台，孩子不用一直仰头。',
      hours: '周一至周日 08:00–20:00', place: '门诊楼 1F · 儿童专区',
      note: '带好孩子的就诊卡和既往用药记录；家长先别慌，孩子会看大人的表情。', tags: ['发热咳嗽', '生长发育', '疫苗咨询']
    },
    eye: {
      index: '04 / 06', name: '眼科', tag: '眼科 · OPHTHALMOLOGY',
      desc: '视力下降、干眼酸胀、结膜不适、青少年近视随访。看海看久了，也记得让眼睛看看远处。',
      hours: '周一至周五 08:00–17:00；周六 08:00–12:00', place: '门诊楼 4F · C 区',
      note: '验光前建议停戴隐形眼镜 1 天；连续看屏幕 40 分钟，抬头望望海。', tags: ['干眼门诊', '视力检查', '近视随访']
    },
    dental: {
      index: '05 / 06', name: '口腔科', tag: '口腔科 · DENTAL CLINIC',
      desc: '龋齿补牙、洁牙、牙周护理、儿童涂氟与正畸咨询。看牙不一定疼，但拖久了大概率会。',
      hours: '周一至周日 08:30–17:30', place: '门诊楼 2F · D 区',
      note: '洁牙后 1 小时内避免深色食物；看牙前记得先吃饱，别空腹硬撑。', tags: ['洁牙护理', '补牙拔牙', '正畸咨询']
    },
    psychology: {
      index: '06 / 06', name: '心理科', tag: '心理科 · MENTAL HEALTH',
      desc: '睡眠困扰、情绪低落、压力与焦虑、青少年心理支持。你可以慢慢说，我们有的是时间，不评判，也不催你从从容容。',
      hours: '周一至周五 09:00–18:00；周六 09:00–13:00（预约制）', place: '门诊楼 5F · 安静诊区',
      note: '首次就诊约 40 分钟；如果不想说话，也可以先坐一会儿。', tags: ['睡眠门诊', '情绪支持', '青少年咨询']
    }
  };

  var deptButtons = Array.prototype.slice.call(document.querySelectorAll('.dept-btn'));
  var deptPanel = document.getElementById('deptPanel');
  var deptFields = {
    index: document.getElementById('deptIndex'), name: document.getElementById('deptName'), tag: document.getElementById('deptTag'),
    desc: document.getElementById('deptDesc'), hours: document.getElementById('deptHours'), place: document.getElementById('deptPlace'), note: document.getElementById('deptNote')
  };
  var deptTags = document.getElementById('deptTags');
  var bookingDept = document.getElementById('bookingDept');
  var currentDeptKey = 'internal';

  function pulsePanel() {
    if (!deptPanel || reduceMotion) return;
    deptPanel.classList.remove('is-anim');
    void deptPanel.offsetWidth;
    deptPanel.classList.add('is-anim');
  }

  function selectDepartment(key, focusButton) {
    var dept = departments[key];
    if (!dept) return;
    currentDeptKey = key;
    Object.keys(deptFields).forEach(function (field) {
      if (deptFields[field]) deptFields[field].textContent = dept[field];
    });
    if (deptTags) {
      deptTags.innerHTML = '';
      dept.tags.forEach(function (tag) {
        var li = document.createElement('li');
        li.textContent = tag;
        deptTags.appendChild(li);
      });
    }
    deptButtons.forEach(function (button) {
      var active = button.dataset.dept === key;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
      if (active && focusButton) button.focus();
    });
    if (bookingDept) bookingDept.value = key;
    pulsePanel();
  }

  deptButtons.forEach(function (button) {
    button.addEventListener('click', function () {
      selectDepartment(button.dataset.dept);
    });
  });

  var deptBookBtn = document.getElementById('deptBookBtn');
  if (deptBookBtn) {
    deptBookBtn.addEventListener('click', function () {
      if (bookingDept) bookingDept.value = currentDeptKey;
      var bookingSection = document.getElementById('booking');
      if (bookingSection) bookingSection.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
      showToast('已为你选好「' + departments[currentDeptKey].name + '」，再挑一个时段就可以预约了');
    });
  }

  /* ---------- 预约时段 ---------- */
  var slotButtons = Array.prototype.slice.call(document.querySelectorAll('.slot-btn'));
  var selectedSlot = { label: '上午 08:00–11:30', code: 'AM' };

  slotButtons.forEach(function (button) {
    button.addEventListener('click', function () {
      selectedSlot = { label: button.dataset.slot, code: button.dataset.slotCode };
      slotButtons.forEach(function (item) {
        var active = item === button;
        item.classList.toggle('is-active', active);
        item.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
    });
  });

  /* ---------- 确认预约 ---------- */
  var bookingForm = document.getElementById('bookingForm');
  var ticketEmpty = document.getElementById('ticketEmpty');
  var ticketFilled = document.getElementById('ticketFilled');
  var bookingCode = document.getElementById('bookingCode');
  var bookingDeptOut = document.getElementById('bookingDeptOut');
  var bookingSlotOut = document.getElementById('bookingSlotOut');
  var bookingDateOut = document.getElementById('bookingDateOut');
  var bookingPlaceOut = document.getElementById('bookingPlaceOut');
  var bookingFoot = document.getElementById('bookingFoot');

  function pad(num) {
    return num < 10 ? '0' + num : String(num);
  }

  if (bookingForm) {
    bookingForm.addEventListener('submit', function (event) {
      event.preventDefault();
      var deptKey = bookingDept ? bookingDept.value : currentDeptKey;
      var dept = departments[deptKey] || departments.internal;
      var now = new Date();
      var weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
      var dateText = now.getFullYear() + ' 年 ' + (now.getMonth() + 1) + ' 月 ' + now.getDate() + ' 日（' + weekdays[now.getDay()] + '）';
      var code = 'CW-' + pad(now.getMonth() + 1) + pad(now.getDate()) + '-' + String(Math.floor(1000 + Math.random() * 9000));

      if (bookingCode) bookingCode.textContent = code;
      if (bookingDeptOut) bookingDeptOut.textContent = dept.name;
      if (bookingSlotOut) bookingSlotOut.textContent = selectedSlot.label;
      if (bookingDateOut) bookingDateOut.textContent = dateText;
      if (bookingPlaceOut) bookingPlaceOut.textContent = dept.place;
      if (bookingFoot) bookingFoot.textContent = '请提前 15 分钟到' + dept.place + '分诊台签到，向工作人员出示预约码。';
      if (ticketEmpty) ticketEmpty.hidden = true;
      if (ticketFilled) ticketFilled.hidden = false;
      pulsePanel();
      showToast('预约成功：' + dept.name + ' · ' + selectedSlot.label + '，预约码 ' + code);
    });
  }
})();
