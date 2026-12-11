/* 孤星游戏之三又三 - 界面与交互 */
(function () {
  'use strict';

  var core = window.SanYouSan;
  var GameEngine = core.GameEngine;
  var CellState = core.CellState;
  var MoveKind = core.MoveKind;
  var POS_X = core.POS_X;
  var POS_Y = core.POS_Y;
  var NEIGHBORS = core.NEIGHBORS;
  var PL1 = core.PL1;
  var PL2 = core.PL2;
  var NO_SELECTION = core.NO_SELECTION;
  var opponentOf = core.opponentOf;
  var AiLevel = core.AiLevel;
  var chooseMoveAsync = core.chooseMoveAsync;

  var SVG_NS = 'http://www.w3.org/2000/svg';

  var engine = new GameEngine();
  var gameActive = false;
  var aiToken = null;
  var aiThinking = false;

  var el = {
    lines: document.getElementById('boardLines'),
    nodes: document.getElementById('nodes'),
    pieces: document.getElementById('pieces'),
    turnDot: document.getElementById('turnDot'),
    turnText: document.getElementById('turnText'),
    stageChip: document.getElementById('stageChip'),
    blackCount: document.getElementById('blackCount'),
    redCount: document.getElementById('redCount'),
    hintText: document.getElementById('hintText'),
    mode: document.getElementById('mode'),
    side: document.getElementById('side'),
    level: document.getElementById('level'),
    sideField: document.getElementById('sideField'),
    levelField: document.getElementById('levelField'),
    startBtn: document.getElementById('startBtn'),
    endBtn: document.getElementById('endBtn'),
    statusLine: document.getElementById('statusLine'),
    statusDetail: document.getElementById('statusDetail'),
    progressBar: document.getElementById('progressBar'),
    progressText: document.getElementById('progressText'),
    modal: document.getElementById('resultModal'),
    resultDetail: document.getElementById('resultDetail'),
    againBtn: document.getElementById('againBtn'),
    closeBtn: document.getElementById('closeBtn')
  };

  function svg(tag, attrs) {
    var node = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (key) {
        node.setAttribute(key, attrs[key]);
      });
    }
    return node;
  }

  function isAiMode() {
    return el.mode.value === 'ai';
  }

  function aiPlayer() {
    // 玩家执红 => AI 执黑；玩家执黑 => AI 执红。
    return el.side.value === 'red' ? PL1 : PL2;
  }

  function currentAiLevel() {
    if (el.level.value === 'easy') return AiLevel.Easy;
    if (el.level.value === 'hard') return AiLevel.Hard;
    return AiLevel.Normal;
  }

  function humanCanMove() {
    return gameActive && !engine.gameOver && !aiThinking &&
      (!isAiMode() || engine.currentPlayer !== aiPlayer());
  }

  function buildBoard() {
    // 与 ForMain_Paint 完全一致：3 个蓝色矩形（线宽 3/2/1）+ 8 条蓝色连线（线宽 1）。
    [
      { x: 50, y: 50, w: 400, h: 400, sw: 3 },
      { x: 100, y: 100, w: 300, h: 300, sw: 2 },
      { x: 150, y: 150, w: 200, h: 200, sw: 1 }
    ].forEach(function (r) {
      el.lines.appendChild(svg('rect', {
        'class': 'board-line',
        x: r.x, y: r.y, width: r.w, height: r.h,
        fill: 'none', 'stroke-width': r.sw
      }));
    });

    [
      [50, 50, 150, 150],
      [50, 250, 150, 250],
      [50, 450, 150, 350],
      [250, 450, 250, 350],
      [450, 450, 350, 350],
      [350, 250, 450, 250],
      [450, 50, 350, 150],
      [250, 50, 250, 150]
    ].forEach(function (line) {
      el.lines.appendChild(svg('line', {
        'class': 'board-line',
        x1: line[0], y1: line[1], x2: line[2], y2: line[3],
        'stroke-width': 1
      }));
    });

    // 用 let 保证每个落点的事件闭包捕获自己的索引。
    for (let i = 0; i < 24; i++) {
      var g = svg('g', {
        'class': 'node',
        'data-index': i,
        tabindex: '0',
        role: 'button',
        'aria-label': '第 ' + (i + 1) + ' 个落点'
      });
      g.appendChild(svg('circle', { 'class': 'node-ring', cx: POS_X[i], cy: POS_Y[i], r: 15 }));
      g.appendChild(svg('circle', { 'class': 'node-hit', cx: POS_X[i], cy: POS_Y[i], r: 24 }));
      g.appendChild(svg('circle', { 'class': 'node-dot', cx: POS_X[i], cy: POS_Y[i], r: 6 }));
      g.addEventListener('click', function () { onNodeClick(i); });
      g.addEventListener('keydown', function (event) {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onNodeClick(i);
        }
      });
      el.nodes.appendChild(g);
    }
  }

  function renderPieces() {
    while (el.pieces.firstChild) el.pieces.removeChild(el.pieces.firstChild);

    for (var i = 0; i < 24; i++) {
      var state = engine.board[i];
      if (state === CellState.Empty) continue;

      var marked = state === CellState.Marked;
      var black = state === CellState.Black || state === CellState.BlackSelected;
      var selected = state === CellState.BlackSelected || state === CellState.RedSelected;
      var cx = POS_X[i];
      var cy = POS_Y[i];

      var g = svg('g', { 'class': 'piece' + (selected ? ' selected' : '') + (marked ? ' marked' : '') });
      g.appendChild(svg('circle', {
        'class': 'piece-shadow', cx: cx, cy: cy + 2, r: 17,
        fill: '#020617', opacity: '0.42', filter: 'url(#pieceShadow)'
      }));

      var fill = selected
        ? (black ? 'url(#selectedBlack)' : 'url(#selectedRed)')
        : (black ? 'url(#blackPiece)' : 'url(#redPiece)');
      g.appendChild(svg('circle', { 'class': 'piece-body', cx: cx, cy: cy, r: 16, fill: fill }));

      if (!marked) {
        g.appendChild(svg('circle', { 'class': 'piece-sheen', cx: cx - 5, cy: cy - 6, r: 4.2 }));
      }
      if (selected) {
        g.appendChild(svg('circle', { 'class': 'piece-ring', cx: cx, cy: cy, r: 21 }));
      }
      if (marked) {
        g.appendChild(svg('line', { 'class': 'mark-x', x1: cx - 7, y1: cy - 7, x2: cx + 7, y2: cy + 7 }));
        g.appendChild(svg('line', { 'class': 'mark-x', x1: cx + 7, y1: cy - 7, x2: cx - 7, y2: cy + 7 }));
      }
      el.pieces.appendChild(g);
    }
  }

  function renderNodes() {
    var canMove = humanCanMove();
    var enemyState = engine.currentPlayer === PL1 ? CellState.Red : CellState.Black;

    Array.prototype.forEach.call(el.nodes.children, function (g) {
      var index = Number(g.getAttribute('data-index'));
      g.classList.toggle('clickable', canMove);
      g.classList.remove('legal', 'removable');

      if (!canMove) return;

      if (engine.mustRemove && engine.board[index] === enemyState) {
        g.classList.add('removable');
      } else if (!engine.isPlacing && engine.selected !== NO_SELECTION &&
                 engine.board[index] === CellState.Empty &&
                 NEIGHBORS[engine.selected].indexOf(index) !== -1) {
        g.classList.add('legal');
      }
    });
  }

  function hintFor() {
    if (!gameActive) return '选择模式后点击「开始」';
    if (engine.gameOver) return '对局结束';
    if (aiThinking) return 'AI 正在思考…';
    if (!humanCanMove()) return 'AI 回合，请稍候';
    if (engine.mustRemove) return '已成三连：点击对方一枚棋子移除';
    if (engine.isPlacing) return '点击空点放置棋子';
    if (engine.selected !== NO_SELECTION) return '点击相邻空点移动，或再次点击取消选中';
    return '点击己方棋子，再点击相邻空点';
  }

  function render() {
    renderPieces();
    renderNodes();

    var who = engine.currentPlayer === PL1 ? '黑方' : '红方';
    var phase = engine.isPlacing ? '摆棋' : '走棋';
    var extra = '';
    if (engine.mustRemove) extra = ' · 需移除对方一子';
    if (isAiMode() && gameActive) {
      if (engine.currentPlayer === aiPlayer()) {
        extra += aiThinking ? ' · AI 思考中…' : ' · AI 回合';
      } else {
        extra += ' · 你的回合';
      }
    }

    var status = gameActive ? who + ' · ' + phase + extra : '未开始';
    el.statusLine.textContent = engine.gameOver ? engine.winner === PL1 ? '黑方胜出！' : '红方胜出！' : status;
    el.statusDetail.textContent = '黑子数：' + engine.countBlack() + '颗 ：红子数：' + engine.countRed() + '颗';
    el.turnText.textContent = gameActive ? who + ' · ' + phase : '等待开始';
    el.turnDot.className = 'turn-dot ' + (engine.currentPlayer === PL1 ? 'black' : 'red');
    el.stageChip.textContent = engine.isPlacing ? '阶段 1 / 2' : '阶段 2 / 2';
    el.blackCount.textContent = engine.countBlack();
    el.redCount.textContent = engine.countRed();
    el.hintText.textContent = hintFor();

    var occupied = 0;
    for (var i = 0; i < 24; i++) {
      if (engine.board[i] !== CellState.Empty) occupied++;
    }
    el.progressText.textContent = occupied + ' / 24';
    el.progressBar.style.width = (occupied / 24 * 100) + '%';
  }

  function syncControls() {
    el.mode.disabled = gameActive;
    el.side.disabled = gameActive || !isAiMode();
    el.level.disabled = gameActive || !isAiMode();
    el.sideField.classList.toggle('disabled', el.side.disabled);
    el.levelField.classList.toggle('disabled', el.level.disabled);
    el.startBtn.disabled = gameActive;
    el.endBtn.disabled = !gameActive;
  }

  function cancelAI() {
    if (aiToken) aiToken.cancelled = true;
    aiToken = null;
    aiThinking = false;
  }

  function showResult() {
    var detail;
    if (isAiMode()) {
      detail = engine.winner === aiPlayer() ? 'AI 胜出！' : '你胜出！';
    } else {
      detail = engine.winner === PL1 ? '黑方胜出！' : '红方胜出！';
    }
    el.resultDetail.textContent = detail;
    el.statusLine.textContent = detail;
    el.modal.hidden = false;
  }

  function hideModal() {
    el.modal.hidden = true;
  }

  function scheduleAI() {
    if (!gameActive || !isAiMode() || engine.gameOver) return;
    if (engine.currentPlayer !== aiPlayer()) return;
    if (aiToken) return;

    var token = { cancelled: false };
    aiToken = token;
    aiThinking = true;
    render();

    chooseMoveAsync(engine.clone(), aiPlayer(), currentAiLevel(), token).then(function (move) {
      if (token !== aiToken || token.cancelled || !gameActive) return;

      aiToken = null;
      aiThinking = false;
      if (!move || move.kind === MoveKind.None) {
        render();
        return;
      }

      engine.applyMove(move);
      render();
      if (engine.gameOver) {
        showResult();
      } else {
        scheduleAI();
      }
    });
  }

  function onNodeClick(index) {
    if (!gameActive || aiThinking || engine.gameOver) return;
    if (!humanCanMove()) return;

    engine.handleClick(index);
    render();
    if (engine.gameOver) {
      showResult();
    } else {
      scheduleAI();
    }
  }

  function startGame() {
    cancelAI();
    hideModal();
    engine.reset();
    gameActive = true;
    syncControls();
    render();
    scheduleAI();
  }

  function endGame() {
    cancelAI();
    hideModal();
    gameActive = false;
    engine.reset();
    syncControls();
    render();
  }

  el.startBtn.addEventListener('click', startGame);
  el.endBtn.addEventListener('click', endGame);
  el.againBtn.addEventListener('click', startGame);
  el.closeBtn.addEventListener('click', endGame);

  [el.mode, el.side, el.level].forEach(function (select) {
    select.addEventListener('change', endGame);
  });

  buildBoard();
  syncControls();
  render();
})();
