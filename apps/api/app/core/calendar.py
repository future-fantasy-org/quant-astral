# 交易日历：2018-01-01 至今天；周末 + 简化固定假日表（1/1~1/3、5/1~5/3、10/1~10/7）
import datetime as _dt

START_DATE = _dt.date(2018, 1, 1)
HOLIDAYS_MD = {(1, 1), (1, 2), (1, 3), (5, 1), (5, 2), (5, 3), (10, 1), (10, 2), (10, 3), (10, 4), (10, 5), (10, 6), (10, 7)}


def is_trading_day(d: _dt.date) -> bool:
    if d.weekday() >= 5:  # 周六日
        return False
    return (d.month, d.day) not in HOLIDAYS_MD


def today() -> _dt.date:
    return _dt.date.today()


def trading_days(start: _dt.date | str, end: _dt.date | str) -> list[_dt.date]:
    if isinstance(start, str):
        start = _parse(start)
    if isinstance(end, str):
        end = _parse(end)
    days, d = [], start
    while d <= end:
        if is_trading_day(d):
            days.append(d)
        d += _dt.timedelta(days=1)
    return days


def all_trading_days() -> list[_dt.date]:
    return trading_days(START_DATE, today())


def next_trading_day(d: _dt.date, n: int = 1) -> _dt.date:
    while n > 0:
        d += _dt.timedelta(days=1)
        if is_trading_day(d):
            n -= 1
    return d


def prev_trading_day(d: _dt.date, n: int = 1) -> _dt.date:
    while n > 0:
        d -= _dt.timedelta(days=1)
        if is_trading_day(d):
            n -= 1
    return d


def _parse(s: str) -> _dt.date:
    s = s.replace("-", "").replace("/", "")
    if len(s) == 8:
        return _dt.date(int(s[:4]), int(s[4:6]), int(s[6:8]))
    return _dt.date.fromisoformat(s)
