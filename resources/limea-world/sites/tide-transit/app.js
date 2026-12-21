/* ==========================================================================
   潮汐交通 TIDE TRANSIT · 交互脚本
   纯原生 JS，无依赖、无网络请求；所有数据内联。
   ========================================================================== */
(function () {
  'use strict';

  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ------------------------------------------------------------------------
     1. 数据：车站、线路、设施
     ------------------------------------------------------------------------ */
  var STATIONS = {
    '青柠港': {
      x: 85, y: 300, labelX: 85, labelY: 332, anchor: 'middle',
      facilities: ['无障碍电梯', '母婴室', '充电插座', '寄存柜']
    },
    '海风广场': {
      x: 300, y: 300, labelX: 300, labelY: 350, anchor: 'middle',
      facilities: ['无障碍电梯', '母婴室', '充电插座', '饮水点', '失物招领']
    },
    '潮汐大道': {
      x: 400, y: 200, labelX: 400, labelY: 170, anchor: 'middle',
      facilities: ['无障碍电梯', '充电插座', '自动售货']
    },
    '白堤路': {
      x: 500, y: 200, labelX: 500, labelY: 236, anchor: 'middle',
      facilities: ['无障碍电梯', '母婴室', '充电插座']
    },
    '澄湾图书馆': {
      x: 600, y: 100, labelX: 600, labelY: 72, anchor: 'middle',
      facilities: ['无障碍电梯', '充电插座', '饮水点', '寄存柜']
    },
    '栖鹭湾': {
      x: 700, y: 100, labelX: 700, labelY: 72, anchor: 'middle',
      facilities: ['无障碍电梯', '母婴室', '自动售货', '观景平台']
    },
    '学府路': {
      x: 650, y: 150, labelX: 650, labelY: 188, anchor: 'middle',
      facilities: ['无障碍电梯', '充电插座', '自行车停放']
    },
    '灯塔区': {
      x: 800, y: 200, labelX: 800, labelY: 168, anchor: 'middle',
      facilities: ['无障碍电梯', '母婴室', '充电插座', '观景平台', '失物招领']
    },
    '云顶观景台': {
      x: 900, y: 100, labelX: 900, labelY: 72, anchor: 'middle',
      facilities: ['无障碍电梯', '观景平台', '饮水点', '充电插座']
    },
    '旧码头': {
      x: 100, y: 380, labelX: 100, labelY: 414, anchor: 'middle',
      facilities: ['无障碍电梯', '充电插座', '寄存柜']
    },
    '鱼市街': {
      x: 220, y: 380, labelX: 220, labelY: 414, anchor: 'middle',
      facilities: ['无障碍电梯', '自动售货', '饮水点']
    },
    '澄湾大剧院': {
      x: 500, y: 400, labelX: 500, labelY: 440, anchor: 'middle',
      facilities: ['无障碍电梯', '母婴室', '充电插座']
    },
    '白鲸汽水厂': {
      x: 890, y: 290, labelX: 916, labelY: 296, anchor: 'start',
      facilities: ['无障碍电梯', '自动售货', '饮水点', '自行车停放']
    },
    '珊瑚湾': {
      x: 960, y: 360, labelX: 960, labelY: 398, anchor: 'middle',
      facilities: ['无障碍电梯', '母婴室', '观景平台', '充电插座']
    }
  };

  var LINE_ORDER = ['line1', 'line2', 'line3', 'scenic'];

  var LINES = {
    line1: {
      id: 'line1', no: '1', name: '潮汐线', en: 'TIDE LINE', subtitle: '1 号线 · TIDE LINE',
      color: '#0B6B68', selectLabel: '1 号线 潮汐线', kind: 'metro',
      first: '05:30', last: '23:30', interval: '4–6 分钟',
      stations: ['青柠港', '海风广场', '潮汐大道', '白堤路', '澄湾图书馆', '栖鹭湾', '灯塔区', '云顶观景台'],
      route: [[85, 300], [300, 300], [400, 200], [500, 200], [600, 100], [700, 100], [800, 200], [900, 100]],
      offset: [-4, 0],
      desc: '从青柠港的晨光出发，沿高架一路向东，穿过海风广场与灯塔区，抵达云顶观景台。8 座车站，串起澄湾最日常的风景。'
    },
    line2: {
      id: 'line2', no: '2', name: '灯塔线', en: 'LIGHTHOUSE LINE', subtitle: '2 号线 · LIGHTHOUSE LINE',
      color: '#FF7A59', selectLabel: '2 号线 灯塔线', kind: 'metro',
      first: '05:40', last: '23:10', interval: '5–8 分钟',
      stations: ['旧码头', '鱼市街', '海风广场', '澄湾大剧院', '灯塔区', '白鲸汽水厂', '珊瑚湾'],
      route: [[100, 380], [220, 380], [300, 300], [400, 400], [500, 400], [700, 200], [800, 200], [890, 290], [960, 360]],
      offset: [-2.5, -2.5],
      desc: '连接旧码头与珊瑚湾的灯塔线，途经海风广场、澄湾大剧院与白鲸汽水厂，是下班后看海最顺路的一条线。'
    },
    line3: {
      id: 'line3', no: '3', name: '珊瑚线', en: 'CORAL LINE', subtitle: '3 号线 · CORAL LINE',
      color: '#3E8FB0', selectLabel: '3 号线 珊瑚线', kind: 'metro',
      first: '05:50', last: '22:50', interval: '6–9 分钟',
      stations: ['栖鹭湾', '学府路', '澄湾图书馆', '海风广场', '鱼市街', '旧码头'],
      route: [[700, 100], [650, 150], [600, 100], [550, 100], [350, 300], [300, 300], [220, 380], [100, 380]],
      offset: [2.5, 2.5],
      desc: '从栖鹭湾出发，经过学府路、澄湾图书馆与海风广场，再沿旧码头方向前行。学生、读者与早起的人，都熟悉这条线。'
    },
    scenic: {
      id: 'scenic', no: '观', name: '滨海观光线', en: 'COASTAL HERITAGE TRAM', subtitle: '滨海观光线 · HERITAGE TRAM',
      color: '#C79A4B', selectLabel: '滨海观光线', kind: 'scenic',
      first: '06:00', last: '22:00', interval: '15 分钟',
      stations: ['青柠港', '白堤路', '灯塔区', '白鲸汽水厂', '珊瑚湾'],
      route: [[85, 300], [240, 300], [312, 372], [328, 372], [500, 200], [800, 200], [890, 290], [960, 360]],
      offset: [0, 6],
      desc: '复古电车沿滨海高架慢慢开，从青柠港到珊瑚湾，只停靠五座最靠近海的站。首班 06:00，末班 22:00，全程约 24 分钟。'
    }
  };

  var TICKET_LABELS = { single: '单程票', day: '一日票', month: '月票' };

  /* ------------------------------------------------------------------------
     2. 工具函数
     ------------------------------------------------------------------------ */
  function $(id) { return document.getElementById(id); }

  function pad2(num) { return String(num).padStart(2, '0'); }

  function stationLines(name) {
    return LINE_ORDER.map(function (id) { return LINES[id]; }).filter(function (line) {
      return line.stations.indexOf(name) !== -1;
    });
  }

  function badgeClass(line) {
    return line.id === 'scenic' ? 'bs' : 'b' + line.no;
  }

  function stationBadges(name) {
    return stationLines(name).map(function (line) {
      return '<span class="mini-badge ' + badgeClass(line) + '" title="' + line.selectLabel + '">' + line.no + '</span>';
    }).join('');
  }

  function stationMeta(name) {
    var lines = stationLines(name);
    var firsts = lines.map(function (line) { return line.first; }).sort();
    var lasts = lines.map(function (line) { return line.last; }).sort();
    return {
      lines: lines,
      first: firsts[0],
      last: lasts[lasts.length - 1]
    };
  }

  /* ------------------------------------------------------------------------
     3. 线路图：SVG 渲染与交互
     ------------------------------------------------------------------------ */
  var svg = $('transit-map');
  var linePanel = $('line-panel');
  var stationPanel = $('station-panel');
  var mapSide = document.querySelector('.map-side');
  var lineButtons = Array.prototype.slice.call(document.querySelectorAll('[data-line-filter]'));

  var mapState = { activeLine: null, selectedStation: null };

  function renderMapSvg() {
    if (!svg) return;

    var parts = [];
    parts.push('<title id="map-title">潮汐交通线路示意图</title>');
    parts.push('<desc id="map-desc">四条线路连接青柠港、海风广场、灯塔区、珊瑚湾等十四座车站，换乘站以圆环标记，可点击站点查看详情。</desc>');
    parts.push('<text x="40" y="42" class="map-caption">CHENGWAN · TIDE TRANSIT SCHEMATIC</text>');
    parts.push('<text x="1000" y="458" text-anchor="end" class="map-caption">示意图 · 非实际比例</text>');
    parts.push('<path class="map-watermark" d="M40 452c8-7 16 7 24 0s16-7 24 0 16 7 24 0"/>');
    parts.push(
      '<g transform="translate(988 48)" aria-hidden="true">' +
        '<circle r="8" fill="#FFD27A"/>' +
        '<g stroke="#FFD27A" stroke-width="2" stroke-linecap="round">' +
          '<path d="M0-14v-4M0 14v4M-14 0h-4M14 0h4M-10-10l-3-3M10 10l3 3M-10 10l-3 3M10-10l3-3"/>' +
        '</g>' +
      '</g>'
    );

    ['line2', 'line3', 'scenic', 'line1'].forEach(function (id) {
      var line = LINES[id];
      var pts = line.route.map(function (pt) { return pt[0] + ',' + pt[1]; }).join(' ');
      parts.push(
        '<g class="map-line' + (line.kind === 'scenic' ? ' is-scenic' : '') + '" data-line="' + line.id + '" style="--line-color:' + line.color + '" transform="translate(' + line.offset[0] + ' ' + line.offset[1] + ')">' +
          '<polyline class="line-under" points="' + pts + '"/>' +
          '<polyline class="line-stroke" points="' + pts + '"/>' +
        '</g>'
      );
    });

    Object.keys(STATIONS).forEach(function (name) {
      var st = STATIONS[name];
      var served = stationLines(name);
      var interchange = served.length > 1;
      var color = interchange ? '#123033' : served[0].color;
      var label = name + '站，' + served.map(function (l) { return l.selectLabel; }).join('、') + (interchange ? '，换乘站' : '');
      parts.push(
        '<g class="station' + (interchange ? ' is-interchange' : '') + '" data-station="' + name + '" tabindex="0" role="button" aria-label="' + label + '" style="--station-color:' + color + '">' +
          '<circle class="station-halo" cx="' + st.x + '" cy="' + st.y + '" r="10"/>' +
          '<circle class="station-focus" cx="' + st.x + '" cy="' + st.y + '" r="15"/>' +
          '<circle class="station-hit" cx="' + st.x + '" cy="' + st.y + '" r="20"/>' +
          '<circle class="station-dot" cx="' + st.x + '" cy="' + st.y + '" r="' + (interchange ? 8.5 : 6.8) + '"/>' +
          '<circle class="station-inner" cx="' + st.x + '" cy="' + st.y + '" r="2.6"/>' +
          '<text class="station-label" x="' + st.labelX + '" y="' + st.labelY + '" text-anchor="' + st.anchor + '">' + name + '</text>' +
        '</g>'
      );
    });

    svg.innerHTML = parts.join('');
  }

  function renderLinePanel() {
    if (!linePanel) return;

    if (!mapState.activeLine) {
      var overview = LINE_ORDER.map(function (id) {
        var line = LINES[id];
        return (
          '<button class="overview-line" type="button" data-line-open="' + line.id + '" style="--line-color:' + line.color + '">' +
            '<span class="bar" aria-hidden="true"></span>' +
            '<span><strong>' + line.selectLabel + '</strong><small>' + line.stations[0] + ' → ' + line.stations[line.stations.length - 1] + '</small></span>' +
            '<span class="count">' + line.stations.length + ' 站</span>' +
          '</button>'
        );
      }).join('');

      linePanel.innerHTML =
        '<p class="panel-kicker">NETWORK OVERVIEW</p>' +
        '<div class="panel-title-row">' +
          '<span class="panel-line-no" style="--line-color:var(--teal)">4</span>' +
          '<div><h3>4 条线路 · 14 座车站</h3><p class="panel-subtitle">4 LINES · 14 STATIONS</p></div>' +
        '</div>' +
        '<p class="panel-desc">四条线路在澄湾交织成网，其中 10 座换乘站可以站内步行换乘。选择一条线路，查看首末班、发车间隔与沿途站点。</p>' +
        '<div class="panel-stats">' +
          '<div class="panel-stat"><span>运营时间</span><strong>05:30–23:30</strong></div>' +
          '<div class="panel-stat"><span>全线准点率</span><strong>100%</strong></div>' +
          '<div class="panel-stat"><span>换乘车站</span><strong>10 座</strong></div>' +
          '<div class="panel-stat"><span>连续晴天</span><strong>328 天</strong></div>' +
        '</div>' +
        '<div class="panel-section-title">线路一览 <span>点击查看</span></div>' +
        '<div class="overview-lines">' + overview + '</div>' +
        '<p class="panel-tip">小提示：点击线路图上的任意站点，可查看站内设施、经过线路与首末班时间。</p>';
      return;
    }

    var line = LINES[mapState.activeLine];
    var stops = line.stations.map(function (name, index) {
      return (
        '<button class="stop-btn' + (mapState.selectedStation === name ? ' is-selected' : '') + '" type="button" data-stop="' + name + '">' +
          '<span class="stop-index">' + pad2(index + 1) + '</span>' +
          '<span class="stop-name">' + name + '</span>' +
          '<span class="stop-badges">' + stationBadges(name) + '</span>' +
        '</button>'
      );
    }).join('');

    linePanel.innerHTML =
      '<p class="panel-kicker">LINE INFO · 线路信息</p>' +
      '<div class="panel-title-row">' +
        '<span class="panel-line-no' + (line.kind === 'scenic' ? ' is-scenic' : '') + '" style="--line-color:' + line.color + '">' + line.no + '</span>' +
        '<div><h3>' + line.name + '</h3><p class="panel-subtitle">' + line.subtitle + '</p></div>' +
      '</div>' +
      '<p class="panel-desc">' + line.desc + '</p>' +
      '<div class="panel-stats">' +
        '<div class="panel-stat"><span>首班车</span><strong>' + line.first + '</strong></div>' +
        '<div class="panel-stat"><span>末班车</span><strong>' + line.last + '</strong></div>' +
        '<div class="panel-stat"><span>发车间隔</span><strong>' + line.interval + '</strong></div>' +
        '<div class="panel-stat"><span>沿途车站</span><strong>' + line.stations.length + ' 站</strong></div>' +
      '</div>' +
      '<div class="panel-section-title">沿途站点 <span>' + line.stations[0] + ' → ' + line.stations[line.stations.length - 1] + '</span></div>' +
      '<div class="stop-list">' + stops + '</div>' +
      '<p class="panel-tip">点击站点查看详情；点击上方“全部线路”可恢复全线视图。</p>';
  }

  function renderStationPanel() {
    if (!stationPanel) return;

    if (!mapState.selectedStation) {
      stationPanel.innerHTML =
        '<p class="panel-kicker">STATION DETAIL · 站点详情</p>' +
        '<div class="station-empty">' +
          '<span class="station-empty-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 21s7-6.2 7-11a7 7 0 1 0-14 0c0 4.8 7 11 7 11Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><circle cx="12" cy="10" r="2.4" fill="none" stroke="currentColor" stroke-width="1.8"/></svg></span>' +
          '<h3>点击站点，查看详情</h3>' +
          '<p>站名、经过线路、无障碍电梯、母婴室、充电插座等设施标签，以及各线路首末班时间都会显示在这里。</p>' +
          '<div class="quick-stations">' +
            '<button class="quick-station" type="button" data-quick-station="海风广场">海风广场</button>' +
            '<button class="quick-station" type="button" data-quick-station="灯塔区">灯塔区</button>' +
            '<button class="quick-station" type="button" data-quick-station="珊瑚湾">珊瑚湾</button>' +
          '</div>' +
        '</div>';
      return;
    }

    var name = mapState.selectedStation;
    var st = STATIONS[name];
    var meta = stationMeta(name);
    var linePills = meta.lines.map(function (line) {
      return '<span class="station-line-pill"><span class="mini-badge ' + badgeClass(line) + '">' + line.no + '</span>' + line.name + '</span>';
    }).join('');
    var facilities = st.facilities.map(function (item) {
      return '<span class="facility-tag">' + item + '</span>';
    }).join('');
    var timeRows = meta.lines.map(function (line) {
      return (
        '<div class="station-time-row">' +
          '<span class="mini-badge ' + badgeClass(line) + '">' + line.no + '</span>' +
          '<strong>' + line.name + '</strong>' +
          '<span>首班 ' + line.first + ' · 末班 ' + line.last + '</span>' +
        '</div>'
      );
    }).join('');

    stationPanel.innerHTML =
      '<p class="panel-kicker">STATION DETAIL · 站点详情</p>' +
      '<div class="station-head">' +
        '<div><h3>' + name + '</h3><div class="station-lines">' + linePills + '</div></div>' +
        '<button class="station-close" type="button" data-close-station aria-label="关闭站点详情">×</button>' +
      '</div>' +
      '<div class="station-meta">' +
        '<div><span>首班车</span><strong>' + meta.first + '</strong></div>' +
        '<div><span>末班车</span><strong>' + meta.last + '</strong></div>' +
      '</div>' +
      '<p class="facility-title">站内设施</p>' +
      '<div class="facility-tags">' + facilities + '</div>' +
      '<div class="station-times">' + timeRows + '</div>' +
      '<button class="station-fare-link" type="button" data-fare-station="' + name + '">用此站计算票价 <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 10h11M11 5l5 5-5 5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></button>';
  }

  function syncMapClasses() {
    if (!svg) return;
    var active = mapState.activeLine;
    svg.classList.toggle('has-active', Boolean(active));

    Array.prototype.forEach.call(svg.querySelectorAll('.map-line'), function (el) {
      el.classList.toggle('is-active', el.getAttribute('data-line') === active);
    });

    Array.prototype.forEach.call(svg.querySelectorAll('.station'), function (el) {
      var name = el.getAttribute('data-station');
      var onLine = active ? LINES[active].stations.indexOf(name) !== -1 : false;
      el.classList.toggle('is-on-line', Boolean(onLine));
      el.classList.toggle('is-selected', name === mapState.selectedStation);
    });
  }

  function setActiveLine(lineId) {
    mapState.activeLine = lineId && LINES[lineId] ? lineId : null;
    lineButtons.forEach(function (btn) {
      var active = btn.getAttribute('data-line-filter') === (mapState.activeLine || 'all');
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    syncMapClasses();
    renderLinePanel();
  }

  function selectStation(name, options) {
    if (!STATIONS[name]) return;
    var opts = options || {};
    mapState.selectedStation = name;
    syncMapClasses();
    renderLinePanel();
    renderStationPanel();

    if (opts.scrollToPanel && window.matchMedia && window.matchMedia('(max-width: 1024px)').matches) {
      stationPanel.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'nearest' });
    }
  }

  function clearStation() {
    mapState.selectedStation = null;
    syncMapClasses();
    renderLinePanel();
    renderStationPanel();
  }

  if (svg) {
    renderMapSvg();
    syncMapClasses();
    renderLinePanel();
    renderStationPanel();

    svg.addEventListener('click', function (event) {
      var target = event.target.closest ? event.target.closest('.station') : null;
      if (target) selectStation(target.getAttribute('data-station'), { scrollToPanel: true });
    });

    svg.addEventListener('keydown', function (event) {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      var target = event.target.closest ? event.target.closest('.station') : null;
      if (!target) return;
      event.preventDefault();
      selectStation(target.getAttribute('data-station'), { scrollToPanel: true });
    });
  }

  lineButtons.forEach(function (btn) {
    btn.addEventListener('click', function () {
      var value = btn.getAttribute('data-line-filter');
      setActiveLine(value === 'all' ? null : value);
    });
  });

  if (mapSide) {
    mapSide.addEventListener('click', function (event) {
      var t = event.target;
      if (!t.closest) return;

      var lineOpen = t.closest('[data-line-open]');
      if (lineOpen) {
        setActiveLine(lineOpen.getAttribute('data-line-open'));
        return;
      }

      var stop = t.closest('[data-stop]');
      if (stop) {
        selectStation(stop.getAttribute('data-stop'), { scrollToPanel: true });
        return;
      }

      var quick = t.closest('[data-quick-station]');
      if (quick) {
        selectStation(quick.getAttribute('data-quick-station'), { scrollToPanel: true });
        return;
      }

      var closeBtn = t.closest('[data-close-station]');
      if (closeBtn) {
        clearStation();
        return;
      }

      var fareBtn = t.closest('[data-fare-station]');
      if (fareBtn) {
        goFareFromStation(fareBtn.getAttribute('data-fare-station'));
      }
    });
  }

  /* ------------------------------------------------------------------------
     4. 票价计算器
     ------------------------------------------------------------------------ */
  var fareForm = $('fare-form');
  var fareLine = $('fare-line');
  var fareFrom = $('fare-from');
  var fareTo = $('fare-to');
  var fareResult = $('fare-result');
  var fareState = { lineId: 'line1', from: '青柠港', to: '云顶观景台', ticket: 'single' };
  var lastPrice = null;
  var fareAnimId = null;
  var fareFlashTimer = null;

  function initFareSelects() {
    if (!fareLine) return;

    fareLine.innerHTML = LINE_ORDER.map(function (id) {
      var line = LINES[id];
      return '<option value="' + id + '">' + line.selectLabel + '</option>';
    }).join('');

    populateFareStations(fareState.lineId, fareState.from, fareState.to);
  }

  function populateFareStations(lineId, from, to) {
    var line = LINES[lineId];
    var options = line.stations.map(function (name) {
      return '<option value="' + name + '">' + name + '</option>';
    }).join('');

    fareFrom.innerHTML = options;
    fareTo.innerHTML = options;
    fareFrom.value = from;
    fareTo.value = to;
    fareState.from = fareFrom.value;
    fareState.to = fareTo.value;
  }

  function calcFare(line, stops, ticket) {
    var singleFare = line.kind === 'scenic' ? 5 : (stops <= 4 ? 2 : 2 + Math.ceil((stops - 4) / 4));
    var price = ticket === 'single' ? singleFare : (ticket === 'day' ? 12 : 88);
    var perStopKm = line.kind === 'scenic' ? 1.15 : 0.9;
    var distance = (stops * perStopKm).toFixed(1);

    var note = '';
    var extra = '';

    if (ticket === 'single') {
      if (line.kind === 'scenic') {
        note = '滨海观光线单程统一 5 元，不按站数累进；一日票与月票同样适用。';
        extra = '本次乘坐 ' + stops + ' 站，约 ' + distance + ' km。复古电车全程约 24 分钟，海景侧靠窗更舒服。';
      } else {
        note = '单程票：4 站及以内 2 元，每增加 4 站加 1 元。本次乘坐 ' + stops + ' 站。';
        if (stops <= 4) {
          extra = '4 站及以内统一 2 元，短途出行刚刚好。';
        } else {
          extra = '4 站以上每满 4 站加 1 元，本行程按 ' + (Math.ceil(stops / 4) * 4) + ' 站以内档位计价。';
        }
      }
    } else if (ticket === 'day') {
      note = '一日票 ¥12，当日不限次数、不限里程，1 / 2 / 3 号线与滨海观光线全线通用。';
      extra = '按当前单程票价 ¥' + singleFare + ' 计算，当天乘坐 ' + Math.ceil(12 / singleFare) + ' 次及以上，一日票更划算。';
    } else {
      note = '月票 ¥88，自然月内不限次数、不限里程，1 / 2 / 3 号线与滨海观光线全线通用。';
      extra = '按当前单程票价 ¥' + singleFare + ' 计算，每月乘坐 ' + Math.ceil(88 / singleFare) + ' 次及以上，月票更划算。';
    }

    return {
      singleFare: singleFare,
      price: price,
      distance: distance,
      note: note,
      extra: extra
    };
  }

  function animatePrice(from, to, duration) {
    var priceEl = $('result-price');
    if (!priceEl) return;
    if (fareAnimId) cancelAnimationFrame(fareAnimId);
    if (reduceMotion || from === to) {
      priceEl.textContent = String(to);
      return;
    }
    var start = null;
    function step(ts) {
      if (start === null) start = ts;
      var progress = Math.min((ts - start) / duration, 1);
      var eased = 1 - Math.pow(1 - progress, 3);
      priceEl.textContent = String(Math.round(from + (to - from) * eased));
      if (progress < 1) {
        fareAnimId = requestAnimationFrame(step);
      } else {
        priceEl.textContent = String(to);
        fareAnimId = null;
      }
    }
    fareAnimId = requestAnimationFrame(step);
  }

  function triggerResultAnimation() {
    if (!fareResult) return;
    fareResult.classList.remove('is-updating');
    void fareResult.offsetWidth;
    fareResult.classList.add('is-updating');
    clearTimeout(fareFlashTimer);
    fareFlashTimer = setTimeout(function () {
      fareResult.classList.remove('is-updating');
    }, 460);
  }

  function updateFare(animate) {
    if (!fareLine || !fareFrom || !fareTo) return;

    fareState.lineId = fareLine.value;
    fareState.from = fareFrom.value;
    fareState.to = fareTo.value;
    var checked = fareForm.querySelector('input[name="ticket"]:checked');
    fareState.ticket = checked ? checked.value : 'single';

    var line = LINES[fareState.lineId];
    var i = line.stations.indexOf(fareState.from);
    var j = line.stations.indexOf(fareState.to);
    var stops = Math.abs(i - j);
    var valid = stops > 0;

    $('result-line-badge').textContent = line.selectLabel;
    $('result-from').textContent = fareState.from;
    $('result-to').textContent = fareState.to;
    $('result-ticket-type').textContent = TICKET_LABELS[fareState.ticket];

    if (!valid) {
      $('result-stops').textContent = '0 站';
      $('result-distance').textContent = '0.0 km';
      $('result-price').textContent = '—';
      $('result-note').textContent = '起点与终点相同，请重新选择不同的车站。';
      $('result-extra').textContent = '同一车站进出不产生行程；换一个终点，看看这趟要多少钱。';
      fareResult.classList.add('is-invalid');
      lastPrice = null;
      if (animate !== false) triggerResultAnimation();
      return;
    }

    var result = calcFare(line, stops, fareState.ticket);
    fareResult.classList.remove('is-invalid');

    $('result-stops').textContent = stops + ' 站';
    $('result-distance').textContent = result.distance + ' km';
    $('result-note').textContent = result.note;
    $('result-extra').textContent = result.extra;

    var prev = lastPrice === null ? 0 : lastPrice;
    if (animate === false) {
      if (fareAnimId) cancelAnimationFrame(fareAnimId);
      $('result-price').textContent = String(result.price);
    } else {
      animatePrice(prev, result.price, 320);
    }
    lastPrice = result.price;

    if (animate !== false) triggerResultAnimation();
  }

  function goFareFromStation(name) {
    if (!fareLine) return;
    var lineId = null;
    for (var k = 0; k < LINE_ORDER.length; k++) {
      if (LINES[LINE_ORDER[k]].stations.indexOf(name) !== -1) {
        lineId = LINE_ORDER[k];
        break;
      }
    }
    if (!lineId) return;

    var line = LINES[lineId];
    var dest = line.stations[line.stations.length - 1] === name ? line.stations[0] : line.stations[line.stations.length - 1];
    fareLine.value = lineId;
    populateFareStations(lineId, name, dest);
    updateFare(true);
    showToast('已把起点设为「' + name + '」，选好终点就能看到票价。');

    var calc = $('fare-calculator');
    if (calc) {
      calc.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
    }
  }

  if (fareForm) {
    initFareSelects();
    updateFare(false);

    fareLine.addEventListener('change', function () {
      var line = LINES[fareLine.value];
      populateFareStations(line.id, line.stations[0], line.stations[line.stations.length - 1]);
      updateFare(true);
    });

    fareFrom.addEventListener('change', function () { updateFare(true); });
    fareTo.addEventListener('change', function () { updateFare(true); });

    fareForm.addEventListener('change', function (event) {
      if (event.target && event.target.name === 'ticket') updateFare(true);
    });

    var swapBtn = $('swap-stations');
    if (swapBtn) {
      swapBtn.addEventListener('click', function () {
        var from = fareFrom.value;
        fareFrom.value = fareTo.value;
        fareTo.value = from;
        updateFare(true);
      });
    }
  }

  /* ------------------------------------------------------------------------
     5. 服务公告展开 / 收起
     ------------------------------------------------------------------------ */
  Array.prototype.forEach.call(document.querySelectorAll('.notice-toggle'), function (btn) {
    btn.addEventListener('click', function () {
      var item = btn.closest('.notice-item');
      var body = $(btn.getAttribute('aria-controls'));
      if (!item || !body) return;
      var isOpen = btn.getAttribute('aria-expanded') === 'true';

      if (isOpen) {
        btn.setAttribute('aria-expanded', 'false');
        item.classList.remove('is-open');
        var hidden = false;
        var hideBody = function () {
          if (hidden) return;
          hidden = true;
          body.hidden = true;
        };
        if (reduceMotion) {
          hideBody();
        } else {
          body.addEventListener('transitionend', function onEnd(event) {
            if (event.propertyName === 'grid-template-rows') {
              body.removeEventListener('transitionend', onEnd);
              hideBody();
            }
          });
          setTimeout(hideBody, 460);
        }
      } else {
        body.hidden = false;
        btn.setAttribute('aria-expanded', 'true');
        requestAnimationFrame(function () {
          item.classList.add('is-open');
        });
      }
    });
  });

  /* ------------------------------------------------------------------------
     6. 页头、移动导航、滚动高亮
     ------------------------------------------------------------------------ */
  var header = $('site-header');
  var navToggle = $('nav-toggle');
  var primaryNav = $('primary-nav');

  function closeNav() {
    if (!navToggle || !primaryNav) return;
    primaryNav.classList.remove('is-open');
    navToggle.setAttribute('aria-expanded', 'false');
    navToggle.setAttribute('aria-label', '打开导航菜单');
  }

  if (navToggle && primaryNav) {
    navToggle.addEventListener('click', function () {
      var open = navToggle.getAttribute('aria-expanded') === 'true';
      if (open) {
        closeNav();
      } else {
        primaryNav.classList.add('is-open');
        navToggle.setAttribute('aria-expanded', 'true');
        navToggle.setAttribute('aria-label', '关闭导航菜单');
      }
    });

    primaryNav.addEventListener('click', function (event) {
      if (event.target.closest && event.target.closest('a')) closeNav();
    });

    document.addEventListener('click', function (event) {
      if (navToggle.getAttribute('aria-expanded') !== 'true') return;
      if (navToggle.contains(event.target) || primaryNav.contains(event.target)) return;
      closeNav();
    });

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') closeNav();
    });
  }

  function onScroll() {
    if (header) header.classList.toggle('is-scrolled', window.scrollY > 8);
  }
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  var navLinks = Array.prototype.slice.call(document.querySelectorAll('[data-nav]'));
  var sections = ['home', 'map', 'fares', 'notices', 'about'].map(function (id) { return $(id); }).filter(Boolean);

  if ('IntersectionObserver' in window && sections.length) {
    var spy = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        var id = entry.target.id;
        navLinks.forEach(function (link) {
          link.classList.toggle('is-active', link.getAttribute('data-nav') === id);
        });
      });
    }, { rootMargin: '-38% 0px -55% 0px', threshold: 0 });

    sections.forEach(function (section) { spy.observe(section); });
  }

  /* ------------------------------------------------------------------------
     7. 数字滚动、澄湾时钟、轻提示、跨站外链、小汐
     ------------------------------------------------------------------------ */
  var counters = Array.prototype.slice.call(document.querySelectorAll('[data-count]'));

  function animateCounter(el) {
    var target = parseInt(el.getAttribute('data-count'), 10);
    if (isNaN(target)) return;
    if (reduceMotion) {
      el.textContent = String(target);
      return;
    }
    var duration = 1100;
    var start = null;
    function step(ts) {
      if (start === null) start = ts;
      var progress = Math.min((ts - start) / duration, 1);
      var eased = 1 - Math.pow(1 - progress, 3);
      el.textContent = String(Math.round(eased * target));
      if (progress < 1) requestAnimationFrame(step);
      else el.textContent = String(target);
    }
    requestAnimationFrame(step);
  }

  if (!reduceMotion && 'IntersectionObserver' in window && counters.length) {
    var counterObserver = new IntersectionObserver(function (entries, observer) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        animateCounter(entry.target);
        observer.unobserve(entry.target);
      });
    }, { threshold: 0.35 });
    counters.forEach(function (el) { counterObserver.observe(el); });
  }

  var clockEl = $('world-clock');
  function updateClock() {
    if (!clockEl) return;
    var text;
    try {
      text = new Intl.DateTimeFormat('zh-CN', {
        timeZone: 'Asia/Shanghai',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23'
      }).format(new Date());
    } catch (err) {
      var now = new Date();
      text = pad2(now.getHours()) + ':' + pad2(now.getMinutes());
    }
    clockEl.textContent = text;
  }
  updateClock();
  setInterval(updateClock, 30000);

  var toastEl = $('toast');
  var toastTimer = null;
  function showToast(message) {
    if (!toastEl) return;
    toastEl.textContent = message;
    toastEl.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastEl.classList.remove('is-visible');
    }, 2800);
  }

  /* 跨站外链：拦截点击，交给宿主处理 */
  document.addEventListener('click', function (event) {
    var link = event.target.closest ? event.target.closest('[data-host]') : null;
    if (!link) return;
    event.preventDefault();
    var host = link.getAttribute('data-host');

    document.dispatchEvent(new CustomEvent('limea:navigate', {
      detail: { host: host },
      bubbles: true
    }));

    if (window.parent && window.parent !== window) {
      try {
        window.parent.postMessage({ type: 'limea-world:navigate', host: host }, '*');
      } catch (err) {
        /* 宿主未接管时保持当前页，不发起任何外部请求 */
      }
    }

    showToast('正在前往 ' + host + ' …');
  });

  var callXiaoxi = $('call-xiaoxi');
  var mascotCard = $('mascot-card');
  if (callXiaoxi) {
    callXiaoxi.addEventListener('click', function () {
      showToast('小汐收到啦，正在从海风广场站 2 号站台赶来。');
      if (mascotCard) {
        mascotCard.classList.remove('is-called');
        void mascotCard.offsetWidth;
        mascotCard.classList.add('is-called');
        setTimeout(function () { mascotCard.classList.remove('is-called'); }, 800);
      }
    });
  }
})();
