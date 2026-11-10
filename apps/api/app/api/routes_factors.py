"""因子域路由：因子转策略（§5.3）。

POST /factor/{factor_id}/to-strategy：按因子 market 区分股票/期货配置表单，
创建专用会话（标题=策略名）、关联来源因子为会话产物（记录来源指纹）、
按参数生成策略代码模板（选股逻辑），validator 校验通过后入库并关联会话产物。
不自动回测；同 factor_id+strategy_name+参数指纹 30 秒内重复提交返回首次结果。
"""
from __future__ import annotations

import json
from typing import Any

from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse
from sqlalchemy.orm import Session

from app.core.auth import check_ownership, require_user
from app.core.envelope import ApiError, ok
from app.core.idempotency import check_idempotency, request_fingerprint, save_idempotency
from app.db import get_session
from app.models import (
    AssetModel,
    ConversationArtifactModel,
    ConversationModel,
)
from app.services.validator import code_hash, validate_strategy_code

router = APIRouter()

_IDEMPOTENCY_TTL_SECONDS = 30

_STOCK_REQUIRED = (
    "strategy_name", "stock_pool", "period_start", "period_end", "init_cash",
    "factor_direction", "adjustment_cycle", "top_n", "weight_method",
    "position_per_stock", "switch_buffer", "min_hold_days",
)
_FUTURES_REQUIRED = (
    "strategy_name", "period_start", "period_end", "init_cash",
    "factor_direction", "adjustment_cycle", "hold_count", "lots_per_symbol",
    "switch_buffer", "min_hold_days",
)


def _validate_body(market: str, body: dict[str, Any]) -> dict[str, Any]:
    required = _STOCK_REQUIRED if market == "stock" else _FUTURES_REQUIRED
    missing = [k for k in required if body.get(k) in (None, "")]
    if missing:
        raise ApiError("invalid_param", f"缺少必填字段: {', '.join(missing)}")
    if market == "stock" and body.get("weight_method") not in ("equal", "factor_weight"):
        raise ApiError("invalid_param", "weight_method 必须为 equal/factor_weight")
    return body


def _stock_strategy_code(factor: AssetModel, cfg: dict[str, Any]) -> str:
    """股票选股策略模板：因子最新值 → 方向排序 Top-N → 调仓周期/换仓缓冲/最短持有。"""
    return (
        f'"""因子转策略：来源因子 #{factor.id} {factor.name}（{factor.code_type}）。\n'
        f"选股配置：股票池={cfg['stock_pool']} 区间={cfg['period_start']}-{cfg['period_end']} "
        f"初始资金={cfg['init_cash']} 方向={cfg['factor_direction']} 调仓周期={cfg['adjustment_cycle']} "
        f"Top-N={cfg['top_n']} 加权={cfg['weight_method']} 单股仓位={cfg['position_per_stock']} "
        f"换仓缓冲={cfg['switch_buffer']} 最短持有={cfg['min_hold_days']} "
        f"止盈={cfg.get('take_profit', '未启用')} 止损={cfg.get('stop_loss', '未启用')} "
        f"ST过滤={bool(cfg.get('exclude_st', False))}\n"
        '"""\n'
        f"FACTOR_CODE = {json.dumps(factor.code or '', ensure_ascii=False)}\n"
        f"FACTOR_CODE_TYPE = {factor.code_type!r}\n"
        "SELECT_CONFIG = {\n"
        f"    'stock_pool': {cfg['stock_pool']!r},\n"
        f"    'period_start': {cfg['period_start']!r}, 'period_end': {cfg['period_end']!r},\n"
        f"    'init_cash': {cfg['init_cash']!r}, 'factor_direction': {cfg['factor_direction']!r},\n"
        f"    'adjustment_cycle': {cfg['adjustment_cycle']!r}, 'top_n': {cfg['top_n']!r},\n"
        f"    'weight_method': {cfg['weight_method']!r}, 'position_per_stock': {cfg['position_per_stock']!r},\n"
        f"    'switch_buffer': {cfg['switch_buffer']!r}, 'min_hold_days': {cfg['min_hold_days']!r},\n"
        f"    'take_profit': {cfg.get('take_profit')!r}, 'stop_loss': {cfg.get('stop_loss')!r},\n"
        f"    'exclude_st': {bool(cfg.get('exclude_st', False))!r},\n"
        "}\n\n\n"
        "def initialize(ctx):\n"
        "    ctx.state['held_days'] = {}\n"
        "    ctx.state['last_rebalance'] = None\n"
        "\n\n"
        "def handle_bar(ctx):\n"
        "    # 因子计算：复用因子引擎对单期最新截面取值\n"
        "    from app.engine.factor_analysis import build_panel, eval_formula, compute_python_factor_values\n"
        "    panel, symbols = build_panel(ctx.data, ctx.today)\n"
        "    if FACTOR_CODE_TYPE == 'formula':\n"
        "        values = eval_formula(FACTOR_CODE, panel, symbols)\n"
        "    else:\n"
        "        values = compute_python_factor_values(FACTOR_CODE, ctx.data)\n"
        "    # 按方向排序取 Top-N；ST 过滤在股票池预处理阶段生效\n"
        "    ranked = sorted(values.items(), key=lambda kv: SELECT_CONFIG['factor_direction'] * kv[1], reverse=True)\n"
        "    targets = [s for s, _ in ranked[: SELECT_CONFIG['top_n']]]\n"
        "    # 换仓缓冲：新旧持仓重叠超过缓冲带才触发切换（注释桩，待引擎接口接入）\n"
        "    # 调仓周期：距上次调仓 >= adjustment_cycle 个交易日才评估\n"
        "    # 最短持有：持仓不足 min_hold_days 不卖出\n"
        "    # 加权方式：equal 等权 / factor_weight 按因子值加权；单股仓位上限 position_per_stock\n"
        "    # 止盈止损：take_profit/stop_loss 触发时优先平仓（注释桩）\n"
        "    for sym in targets:\n"
        "        if sym not in ctx.positions:\n"
        "            ctx.buy(sym, int(SELECT_CONFIG['position_per_stock'] * ctx.cash / ctx.price(sym)))\n"
    )


def _futures_strategy_code(factor: AssetModel, cfg: dict[str, Any]) -> str:
    """期货策略模板：hold_count 合约 + lots 每合约手数。"""
    return (
        f'"""因子转策略：来源因子 #{factor.id} {factor.name}（{factor.code_type}，期货）。\n'
        f"配置：区间={cfg['period_start']}-{cfg['period_end']} 初始资金={cfg['init_cash']} "
        f"方向={cfg['factor_direction']} 调仓周期={cfg['adjustment_cycle']} 持仓数={cfg['hold_count']} "
        f"每合约手数={cfg['lots_per_symbol']} 换仓缓冲={cfg['switch_buffer']} "
        f"最短持有={cfg['min_hold_days']} 止盈={cfg.get('take_profit', '未启用')} "
        f"止损={cfg.get('stop_loss', '未启用')}\n"
        '"""\n'
        f"FACTOR_CODE = {json.dumps(factor.code or '', ensure_ascii=False)}\n"
        f"FACTOR_CODE_TYPE = {factor.code_type!r}\n"
        "SELECT_CONFIG = {\n"
        f"    'period_start': {cfg['period_start']!r}, 'period_end': {cfg['period_end']!r},\n"
        f"    'init_cash': {cfg['init_cash']!r}, 'factor_direction': {cfg['factor_direction']!r},\n"
        f"    'adjustment_cycle': {cfg['adjustment_cycle']!r}, 'hold_count': {cfg['hold_count']!r},\n"
        f"    'lots_per_symbol': {cfg['lots_per_symbol']!r},\n"
        f"    'switch_buffer': {cfg['switch_buffer']!r}, 'min_hold_days': {cfg['min_hold_days']!r},\n"
        f"    'take_profit': {cfg.get('take_profit')!r}, 'stop_loss': {cfg.get('stop_loss')!r},\n"
        "}\n\n\n"
        "def initialize(ctx):\n"
        "    ctx.state['held_days'] = {}\n"
        "    ctx.state['last_rebalance'] = None\n"
        "\n\n"
        "def handle_bar(ctx):\n"
        "    # 因子计算：复用因子引擎对单期最新截面取值（期货主力连续合约）\n"
        "    from app.engine.factor_analysis import build_panel, eval_formula, compute_python_factor_values\n"
        "    panel, symbols = build_panel(ctx.data, ctx.today)\n"
        "    if FACTOR_CODE_TYPE == 'formula':\n"
        "        values = eval_formula(FACTOR_CODE, panel, symbols)\n"
        "    else:\n"
        "        values = compute_python_factor_values(FACTOR_CODE, ctx.data)\n"
        "    # 按方向排序取前 hold_count 个合约，每个合约 lots_per_symbol 手\n"
        "    ranked = sorted(values.items(), key=lambda kv: SELECT_CONFIG['factor_direction'] * kv[1], reverse=True)\n"
        "    targets = [s for s, _ in ranked[: SELECT_CONFIG['hold_count']]]\n"
        "    # 换仓缓冲 / 最短持有 / 调仓周期 / 止盈止损：与股票版同语义（注释桩）\n"
        "    for sym in targets:\n"
        "        if sym not in ctx.positions:\n"
        "            ctx.buy(sym, SELECT_CONFIG['lots_per_symbol'])\n"
    )


@router.post("/factor/{factor_id}/to-strategy")
def factor_to_strategy(
    factor_id: int,
    body: dict[str, Any],
    session: Session = Depends(get_session),
    user_id: int = Depends(require_user),
):
    factor = session.get(AssetModel, factor_id)
    if factor is None or factor.kind != "factor":
        raise ApiError("not_found", "因子不存在")
    check_ownership(factor.user_id, user_id)
    market = factor.market if factor.market in ("stock", "futures") else "stock"
    cfg = _validate_body(market, body or {})

    # 幂等：同因子+策略名+参数指纹 30 秒内重复提交返回首次结果
    strategy_name = str(cfg["strategy_name"]).strip()
    if not strategy_name:
        raise ApiError("invalid_param", "strategy_name 必填")
    fingerprint_body = {"strategy_name": strategy_name, **{k: cfg.get(k) for k in cfg if k != "strategy_name"}}
    fp = request_fingerprint("POST", f"/factor/{factor_id}/to-strategy", fingerprint_body)
    key = f"to-strategy:{user_id}:{factor_id}:{strategy_name}"
    existing = check_idempotency(key, fp, ttl=_IDEMPOTENCY_TTL_SECONDS)
    if existing is not None:
        return JSONResponse(content=ok(existing), status_code=201)

    # 专用会话 + 来源因子产物关联（记录来源指纹）
    conversation = ConversationModel(
        user_id=user_id,
        title=strategy_name,
        context={
            "kind": "factor_to_strategy",
            "source_factor_id": factor.id,
            "source_factor_code": (factor.code or "")[:500],
            "source_factor_code_type": factor.code_type,
            "source_factor_code_hash": code_hash(factor.code or ""),
            "source_config": fingerprint_body,
        },
    )
    session.add(conversation)
    session.flush()
    session.add(
        ConversationArtifactModel(
            conversation_id=conversation.id, user_id=user_id,
            asset_id=factor.id, kind="factor",
        )
    )

    # 生成策略代码模板并校验
    if market == "stock":
        code = _stock_strategy_code(factor, cfg)
    else:
        code = _futures_strategy_code(factor, cfg)
    reference_market = factor.reference_market or factor.market
    validation = validate_strategy_code(code, market, reference_market, scope="backtest")
    if not validation.get("ok"):
        # 失败保留可定位的会话与失败状态，返回 invalid_param/errors
        session.commit()
        return JSONResponse(
            content={
                "code": "invalid_param",
                "message": "策略代码校验失败",
                "data": {"errors": validation.get("errors", []), "conversation_id": conversation.id},
                "trace_id": "",
            },
            status_code=400,
        )

    strategy = AssetModel(
        kind="strategy",
        user_id=user_id,
        name=strategy_name,
        description=f"因子转策略：来源因子 #{factor.id} {factor.name}",
        market=market,
        reference_market=reference_market,  # reference_market 同源
        code=code,
        code_type=None,
        parameters={"backtest": dict(fingerprint_body), "strategy": dict(fingerprint_body)},
        revision=1,
    )
    session.add(strategy)
    session.flush()
    session.add(
        ConversationArtifactModel(
            conversation_id=conversation.id, user_id=user_id,
            asset_id=strategy.id, kind="strategy",
        )
    )
    session.commit()

    payload = {"strategy_id": strategy.id, "conversation_id": conversation.id}
    save_idempotency(key, fp, payload)
    from app.core import audit as audit_service

    audit_service.audit(session, "factor", "to_strategy", user_id,
                        {"factor_id": factor.id, "strategy_id": strategy.id,
                         "conversation_id": conversation.id, "market": market})
    session.commit()
    # 不自动回测：由用户检查代码后另行发起回测
    return JSONResponse(content=ok(payload), status_code=201)
