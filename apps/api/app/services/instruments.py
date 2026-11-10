"""内置标的表：股票 / ETF（market=stock, asset_type=etf）/ 期货主连。

合成数据源可替换；此处仅提供目录与静态合约信息。
"""
from __future__ import annotations

from typing import Any

_STOCKS = [
    {"symbol": "000001.SH", "name": "上证指数", "trading_code": "000001.SH", "exchange": "SSE"},
    {"symbol": "600000.SH", "name": "浦发银行", "trading_code": "600000", "exchange": "SSE"},
    {"symbol": "600036.SH", "name": "招商银行", "trading_code": "600036", "exchange": "SSE"},
    {"symbol": "600519.SH", "name": "贵州茅台", "trading_code": "600519", "exchange": "SSE"},
    {"symbol": "601318.SH", "name": "中国平安", "trading_code": "601318", "exchange": "SSE"},
    {"symbol": "000001.SZ", "name": "平安银行", "trading_code": "000001", "exchange": "SZSE"},
    {"symbol": "000002.SZ", "name": "万科A", "trading_code": "000002", "exchange": "SZSE"},
]

_ETFS = [
    {"symbol": "510300.SH", "name": "沪深300ETF", "trading_code": "510300", "exchange": "SSE"},
    {"symbol": "510500.SH", "name": "中证500ETF", "trading_code": "510500", "exchange": "SSE"},
    {"symbol": "159915.SZ", "name": "创业板ETF", "trading_code": "159915", "exchange": "SZSE"},
    {"symbol": "518880.SH", "name": "黄金ETF", "trading_code": "518880", "exchange": "SSE"},
]

_FUTURES = [
    {
        "symbol": "IF主连", "name": "沪深300主连", "trading_code": "IFM", "exchange": "CFFEX",
        "dominant_id": "IF2412", "underlying_symbol": "IF", "contract_multiplier": 300,
        "trading_hours": "09:30-11:30,13:00-15:00",
    },
    {
        "symbol": "IH主连", "name": "上证50主连", "trading_code": "IHM", "exchange": "CFFEX",
        "dominant_id": "IH2412", "underlying_symbol": "IH", "contract_multiplier": 300,
        "trading_hours": "09:30-11:30,13:00-15:00",
    },
    {
        "symbol": "RB主连", "name": "螺纹钢主连", "trading_code": "RBM", "exchange": "SHFE",
        "dominant_id": "RB2605", "underlying_symbol": "RB", "contract_multiplier": 10,
        "trading_hours": "09:00-11:30,13:30-15:00",
    },
    {
        "symbol": "CU主连", "name": "铜主连", "trading_code": "CUM", "exchange": "SHFE",
        "dominant_id": "CU2606", "underlying_symbol": "CU", "contract_multiplier": 5,
        "trading_hours": "09:00-11:30,13:30-15:00",
    },
]


def _entry(base: dict[str, Any], asset_type: str, market: str) -> dict[str, Any]:
    e = dict(base)
    e["asset_type"] = asset_type
    e["market"] = market
    return e


def all_instruments() -> list[dict[str, Any]]:
    items = [_entry(x, "stock", "stock") for x in _STOCKS]
    items += [_entry(x, "etf", "stock") for x in _ETFS]
    items += [_entry(x, "futures", "futures") for x in _FUTURES]
    return items


def find_instrument(market: str, symbol: str, asset_type: str | None = None) -> dict[str, Any] | None:
    for e in all_instruments():
        if e["market"] != market or e["symbol"] != symbol:
            continue
        if asset_type and e["asset_type"] != asset_type:
            continue
        return e
    return None
