/* 孤星游戏之三又三 - AI
 * 依据 SanYouSan/GameAI.vb 移植：同样的极大极小、Alpha-Beta 剪枝、评估权重与走法排序。
 * 搜索过程分片执行，避免困难难度阻塞界面；支持取消令牌。
 */
(function (global) {
  'use strict';

  var core;
  if (typeof module !== 'undefined' && module.exports) {
    core = require('./engine.js');
  } else {
    core = global.SanYouSan;
  }

  var CellState = core.CellState;
  var MoveKind = core.MoveKind;
  var PL1 = core.PL1;
  var PL2 = core.PL2;
  var WIN_SCORE = 1000000;
  var SLICE_MS = 10;

  var AiLevel = Object.freeze({ Easy: 1, Normal: 2, Hard: 3 });

  function nullMove() {
    return { kind: MoveKind.None, fromIndex: -1, toIndex: -1 };
  }

  function terminalScore(state, aiPlayer, depth) {
    if (state.winner === aiPlayer) return WIN_SCORE + depth;
    if (state.winner !== 0) return -WIN_SCORE - depth;
    return 0;
  }

  function evaluate(state, aiPlayer) {
    var opponent = aiPlayer === PL1 ? PL2 : PL1;
    var score = (state.countPieces(aiPlayer) - state.countPieces(opponent)) * 1200;
    score += (state.countMills(aiPlayer) - state.countMills(opponent)) * 300;
    score += state.countNearMills(aiPlayer) * 70;
    score -= state.countNearMills(opponent) * 85;
    score += (state.countAvailableMoves(aiPlayer) - state.countAvailableMoves(opponent)) * 10;
    if (state.mustRemove) {
      score += state.currentPlayer === aiPlayer ? 100 : -100;
    }
    return score;
  }

  function movePriority(move) {
    switch (move.kind) {
      case MoveKind.Capture:
      case MoveKind.Mark:
        return 1000;
      case MoveKind.Place:
        return core.NEIGHBORS[move.toIndex].length * 10;
      case MoveKind.Move:
        return core.NEIGHBORS[move.toIndex].length * 10 + core.NEIGHBORS[move.fromIndex].length;
      default:
        return 0;
    }
  }

  function orderMoves(moves) {
    moves.sort(function (a, b) {
      return movePriority(b) - movePriority(a);
    });
  }

  function depthFor(level) {
    if (level === AiLevel.Normal) return 3;
    if (level === AiLevel.Hard) return 5;
    return 1;
  }

  // 生成器版极大极小：每 128 个节点让出一次，保证主线程仍可刷新界面。
  function* minimax(state, depth, alpha, beta, aiPlayer, ctx) {
    ctx.nodes++;
    if ((ctx.nodes & 127) === 0) yield;

    if (state.gameOver) return terminalScore(state, aiPlayer, depth);
    if (depth <= 0) return evaluate(state, aiPlayer);

    var moves = state.getLegalMoves();
    if (moves.length === 0) {
      return state.currentPlayer === aiPlayer ? -WIN_SCORE - depth : WIN_SCORE + depth;
    }

    orderMoves(moves);
    var best;
    var i;
    var score;

    if (state.currentPlayer === aiPlayer) {
      best = Number.NEGATIVE_INFINITY;
      for (i = 0; i < moves.length; i++) {
        var childMax = state.clone();
        childMax.applyMove(moves[i]);
        score = yield* minimax(childMax, depth - 1, alpha, beta, aiPlayer, ctx);
        if (score > best) best = score;
        if (best > alpha) alpha = best;
        if (beta <= alpha) break;
      }
      return best;
    }

    best = Number.POSITIVE_INFINITY;
    for (i = 0; i < moves.length; i++) {
      var childMin = state.clone();
      childMin.applyMove(moves[i]);
      score = yield* minimax(childMin, depth - 1, alpha, beta, aiPlayer, ctx);
      if (score < best) best = score;
      if (best < beta) beta = best;
      if (beta <= alpha) break;
    }
    return best;
  }

  function drain(gen, token) {
    var result = gen.next();
    while (!result.done) {
      if (token.cancelled) return { cancelled: true };
      result = gen.next();
    }
    return { cancelled: false, value: result.value };
  }

  function chooseMoveAsync(state, aiPlayer, level, token) {
    token = token || { cancelled: false };
    return new Promise(function (resolve) {
      var moves = state.getLegalMoves();
      if (moves.length === 0) {
        resolve(nullMove());
        return;
      }

      var depth = depthFor(level);
      orderMoves(moves);
      var bestMove = moves[0];
      var bestScore = Number.NEGATIVE_INFINITY;
      var alpha = Number.NEGATIVE_INFINITY + 1;
      var beta = Number.POSITIVE_INFINITY - 1;
      var ctx = { nodes: 0 };
      var index = 0;

      function step() {
        if (token.cancelled) {
          resolve(nullMove());
          return;
        }

        var started = Date.now();
        while (index < moves.length) {
          var child = state.clone();
          child.applyMove(moves[index]);
          var outcome = drain(minimax(child, depth - 1, alpha, beta, aiPlayer, ctx), token);
          if (outcome.cancelled) {
            resolve(nullMove());
            return;
          }

          var score = outcome.value;
          if (score > bestScore) {
            bestScore = score;
            bestMove = moves[index];
          }
          if (score > alpha) alpha = score;
          index++;

          if (Date.now() - started >= SLICE_MS) break;
        }

        if (index < moves.length) {
          setTimeout(step, 0);
        } else {
          resolve(bestMove);
        }
      }

      setTimeout(step, 0);
    });
  }

  var api = {
    AiLevel: AiLevel,
    chooseMoveAsync: chooseMoveAsync,
    evaluate: evaluate
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    global.SanYouSan = Object.assign(global.SanYouSan || {}, api);
  }
})(typeof window !== 'undefined' ? window : globalThis);
