/* 孤星游戏之三又三 - 核心规则引擎
 * 依据 SanYouSan/GameEngine.vb 逐条移植，规则保持一致。
 */
(function (global) {
  'use strict';

  var CellState = Object.freeze({
    Empty: 0,
    Black: 1,
    Red: 2,
    BlackSelected: 3,
    RedSelected: 4,
    Marked: 5
  });

  var MoveKind = Object.freeze({
    None: 0,
    Place: 1,
    Move: 2,
    Mark: 3,
    Capture: 4
  });

  var PL1 = 1;
  var PL2 = 2;
  var BOARD_SIZE = 24;
  var NO_SELECTION = 25;
  var WIN_THRESHOLD = 6;

  // 20 条三连线：外框 4、中框 4、内框 4、辐射线 8。每条按“端点-中点-端点”排列。
  var MILL_LINES = [
    [0, 1, 2], [2, 14, 23], [21, 22, 23], [0, 9, 21],
    [3, 4, 5], [5, 13, 20], [18, 19, 20], [3, 10, 18],
    [6, 7, 8], [8, 12, 17], [15, 16, 17], [6, 11, 15],
    [0, 3, 6], [1, 4, 7], [2, 5, 8], [9, 10, 11],
    [12, 13, 14], [15, 18, 21], [16, 19, 22], [17, 20, 23]
  ];

  // 与 VB 版 Formain_Load / GameEngine 共用的落点坐标，SVG viewBox 直接采用 0..500。
  var POS_X = [
    50, 250, 450, 100, 250, 400, 150, 250, 350,
    50, 100, 150, 350, 400, 450, 150, 250, 350,
    100, 250, 400, 50, 250, 450
  ];
  var POS_Y = [
    50, 50, 50, 100, 100, 100, 150, 150, 150,
    250, 250, 250, 250, 250, 250, 350, 350, 350,
    400, 400, 400, 450, 450, 450
  ];

  var NEIGHBORS = buildNeighbors();

  function buildNeighbors() {
    var list = [];
    var i;
    for (i = 0; i < BOARD_SIZE; i++) list.push([]);
    for (i = 0; i < MILL_LINES.length; i++) {
      var a = MILL_LINES[i][0];
      var b = MILL_LINES[i][1];
      var c = MILL_LINES[i][2];
      addNeighbor(list[a], b);
      addNeighbor(list[b], a);
      addNeighbor(list[b], c);
      addNeighbor(list[c], b);
    }
    return list;
  }

  function addNeighbor(list, value) {
    if (list.indexOf(value) === -1) list.push(value);
  }

  function owns(state, player) {
    if (player === PL1) {
      return state === CellState.Black || state === CellState.BlackSelected;
    }
    return state === CellState.Red || state === CellState.RedSelected;
  }

  function playerState(player) {
    return player === PL1 ? CellState.Black : CellState.Red;
  }

  function opponentState(player) {
    return player === PL1 ? CellState.Red : CellState.Black;
  }

  function selectedState(player) {
    return player === PL1 ? CellState.BlackSelected : CellState.RedSelected;
  }

  function opponentOf(player) {
    return player === PL1 ? PL2 : PL1;
  }

  function isAdjacent(fromIndex, toIndex) {
    return NEIGHBORS[fromIndex].indexOf(toIndex) !== -1;
  }

  class GameEngine {
    constructor() {
      this.board = new Array(BOARD_SIZE);
      this.selected = NO_SELECTION;
      this.placing = true;
      this._mustRemove = false;
      this.currentPlayer = PL1;
      this.winner = 0;
      this.reset();
    }

    clone() {
      var copy = new GameEngine();
      copy.board = this.board.slice();
      copy.selected = this.selected;
      copy.placing = this.placing;
      copy._mustRemove = this._mustRemove;
      copy.currentPlayer = this.currentPlayer;
      copy.winner = this.winner;
      return copy;
    }

    get gameOver() {
      return this.winner !== 0;
    }

    get isPlacing() {
      return this.placing;
    }

    get mustRemove() {
      return this._mustRemove;
    }

    reset() {
      for (var i = 0; i < BOARD_SIZE; i++) this.board[i] = CellState.Empty;
      this.selected = NO_SELECTION;
      this.placing = true;
      this._mustRemove = false;
      this.currentPlayer = PL1;
      this.winner = 0;
    }

    getCellState(index) {
      return this.board[index];
    }

    countBlack() {
      return this.countPieces(PL1);
    }

    countRed() {
      return this.countPieces(PL2);
    }

    countPieces(player) {
      var result = 0;
      for (var i = 0; i < BOARD_SIZE; i++) {
        if (owns(this.board[i], player)) result++;
      }
      return result;
    }

    countMills(player) {
      var result = 0;
      for (var i = 0; i < MILL_LINES.length; i++) {
        var a = MILL_LINES[i][0];
        var b = MILL_LINES[i][1];
        var c = MILL_LINES[i][2];
        if (owns(this.board[a], player) && owns(this.board[b], player) && owns(this.board[c], player)) {
          result++;
        }
      }
      return result;
    }

    countNearMills(player) {
      var result = 0;
      for (var i = 0; i < MILL_LINES.length; i++) {
        var line = MILL_LINES[i];
        var own = 0;
        var empty = 0;
        for (var j = 0; j < 3; j++) {
          var state = this.board[line[j]];
          if (owns(state, player)) own++;
          else if (state === CellState.Empty) empty++;
        }
        if (own === 2 && empty === 1) result++;
      }
      return result;
    }

    countAvailableMoves(player) {
      if (this.gameOver) return 0;

      if (this.placing) {
        if (this._mustRemove) return 0;
        var emptyCount = 0;
        for (var i = 0; i < BOARD_SIZE; i++) {
          if (this.board[i] === CellState.Empty) emptyCount++;
        }
        return emptyCount;
      }

      if (this._mustRemove) {
        var enemyCount = 0;
        for (var k = 0; k < BOARD_SIZE; k++) {
          if (this.board[k] === opponentState(player)) enemyCount++;
        }
        return enemyCount;
      }

      var total = 0;
      for (var p = 0; p < BOARD_SIZE; p++) {
        if (owns(this.board[p], player)) {
          var neighbors = NEIGHBORS[p];
          for (var n = 0; n < neighbors.length; n++) {
            if (this.board[neighbors[n]] === CellState.Empty) total++;
          }
        }
      }
      return total;
    }

    handleClick(index) {
      if (this.gameOver) return;
      if (index < 0 || index >= BOARD_SIZE) return;

      if (this.placing) {
        if (this._mustRemove) this.tryMark(index);
        else this.tryPlace(index);
      } else {
        if (this._mustRemove) this.tryCapture(index);
        else this.trySelectOrMove(index);
      }

      this.evaluateOutcome();
    }

    getLegalMoves() {
      var result = [];
      if (this.gameOver) return result;

      if (this.placing) {
        if (this._mustRemove) {
          for (var i = 0; i < BOARD_SIZE; i++) {
            if (this.board[i] === opponentState(this.currentPlayer)) {
              result.push({ kind: MoveKind.Mark, fromIndex: -1, toIndex: i });
            }
          }
        } else {
          for (var j = 0; j < BOARD_SIZE; j++) {
            if (this.board[j] === CellState.Empty) {
              result.push({ kind: MoveKind.Place, fromIndex: -1, toIndex: j });
            }
          }
        }
        return result;
      }

      if (this._mustRemove) {
        for (var k = 0; k < BOARD_SIZE; k++) {
          if (this.board[k] === opponentState(this.currentPlayer)) {
            result.push({ kind: MoveKind.Capture, fromIndex: -1, toIndex: k });
          }
        }
        return result;
      }

      for (var p = 0; p < BOARD_SIZE; p++) {
        if (owns(this.board[p], this.currentPlayer)) {
          var neighbors = NEIGHBORS[p];
          for (var n = 0; n < neighbors.length; n++) {
            if (this.board[neighbors[n]] === CellState.Empty) {
              result.push({ kind: MoveKind.Move, fromIndex: p, toIndex: neighbors[n] });
            }
          }
        }
      }
      return result;
    }

    applyMove(move) {
      if (this.gameOver) return;
      switch (move.kind) {
        case MoveKind.Place:
          this.tryPlace(move.toIndex);
          break;
        case MoveKind.Move:
          this.tryApplyMove(move.fromIndex, move.toIndex);
          break;
        case MoveKind.Mark:
          this.tryMark(move.toIndex);
          break;
        case MoveKind.Capture:
          this.tryCapture(move.toIndex);
          break;
        default:
          return;
      }
      this.evaluateOutcome();
    }

    tryApplyMove(fromIndex, toIndex) {
      if (toIndex < 0 || toIndex >= BOARD_SIZE) return;
      if (fromIndex < 0 || fromIndex >= BOARD_SIZE) return;
      if (this.board[toIndex] !== CellState.Empty) return;
      if (!owns(this.board[fromIndex], this.currentPlayer)) return;
      if (!isAdjacent(fromIndex, toIndex)) return;

      this.board[toIndex] = playerState(this.currentPlayer);
      this.board[fromIndex] = CellState.Empty;
      this.selected = NO_SELECTION;
      if (this.isMill(toIndex, this.currentPlayer)) {
        this._mustRemove = true;
      } else {
        this.switchPlayerIfIdle();
      }
    }

    tryPlace(index) {
      if (this.board[index] !== CellState.Empty) return;
      this.board[index] = playerState(this.currentPlayer);
      if (this.isMill(index, this.currentPlayer)) {
        this._mustRemove = true;
      } else {
        this.switchPlayerIfIdle();
        this.checkBoardFull();
      }
    }

    tryMark(index) {
      if (this.board[index] !== opponentState(this.currentPlayer)) return;
      this.board[index] = CellState.Marked;
      this._mustRemove = false;
      this.switchPlayerIfIdle();
      this.checkBoardFull();
    }

    tryCapture(index) {
      if (this.board[index] !== opponentState(this.currentPlayer)) return;
      this.board[index] = CellState.Empty;
      this._mustRemove = false;
      this.switchPlayerIfIdle();
    }

    trySelectOrMove(index) {
      if (this.selected !== NO_SELECTION && this.board[index] === CellState.Empty) {
        if (isAdjacent(this.selected, index)) {
          this.board[index] = playerState(this.currentPlayer);
          this.board[this.selected] = CellState.Empty;
          this.selected = NO_SELECTION;
          if (this.isMill(index, this.currentPlayer)) {
            this._mustRemove = true;
          } else {
            this.switchPlayerIfIdle();
          }
        }
        return;
      }

      if (this.selected === index) {
        this.board[index] = playerState(this.currentPlayer);
        this.selected = NO_SELECTION;
        return;
      }

      if (this.board[index] === playerState(this.currentPlayer)) {
        if (this.selected !== NO_SELECTION) {
          this.board[this.selected] = playerState(this.currentPlayer);
        }
        this.board[index] = selectedState(this.currentPlayer);
        this.selected = index;
      }
    }

    checkBoardFull() {
      for (var i = 0; i < BOARD_SIZE; i++) {
        if (this.board[i] === CellState.Empty) return;
      }
      for (var j = 0; j < BOARD_SIZE; j++) {
        if (this.board[j] === CellState.Marked) this.board[j] = CellState.Empty;
      }
      this.placing = false;
    }

    switchPlayerIfIdle() {
      if (this._mustRemove) return;
      if (this.selected !== NO_SELECTION) {
        this.board[this.selected] = playerState(this.currentPlayer);
        this.selected = NO_SELECTION;
      }
      this.currentPlayer = opponentOf(this.currentPlayer);
    }

    evaluateOutcome() {
      if (this.placing) return;

      var black = this.countPieces(PL1);
      var red = this.countPieces(PL2);
      if (black < WIN_THRESHOLD) {
        this.winner = PL2;
        return;
      }
      if (red < WIN_THRESHOLD) {
        this.winner = PL1;
        return;
      }

      // 等成三吃子完成后再判断无棋可走。
      if (this._mustRemove) return;
      if (!this.hasAnyLegalMove(this.currentPlayer)) {
        this.winner = opponentOf(this.currentPlayer);
      }
    }

    hasAnyLegalMove(player) {
      for (var i = 0; i < BOARD_SIZE; i++) {
        if (owns(this.board[i], player)) {
          var neighbors = NEIGHBORS[i];
          for (var j = 0; j < neighbors.length; j++) {
            if (this.board[neighbors[j]] === CellState.Empty) return true;
          }
        }
      }
      return false;
    }

    isMill(index, player) {
      for (var i = 0; i < MILL_LINES.length; i++) {
        var line = MILL_LINES[i];
        if (line[0] === index || line[1] === index || line[2] === index) {
          if (owns(this.board[line[0]], player) && owns(this.board[line[1]], player) && owns(this.board[line[2]], player)) {
            return true;
          }
        }
      }
      return false;
    }
  }

  var api = {
    CellState: CellState,
    MoveKind: MoveKind,
    GameEngine: GameEngine,
    MILL_LINES: MILL_LINES,
    POS_X: POS_X,
    POS_Y: POS_Y,
    NEIGHBORS: NEIGHBORS,
    PL1: PL1,
    PL2: PL2,
    BOARD_SIZE: BOARD_SIZE,
    NO_SELECTION: NO_SELECTION,
    owns: owns,
    opponentOf: opponentOf
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    global.SanYouSan = Object.assign(global.SanYouSan || {}, api);
  }
})(typeof window !== 'undefined' ? window : globalThis);
