# 统一分页：请求 offset/limit（默认 20，最大 100）；响应 items/total/has_more/next_offset
from .errors import ApiError


def parse_page(offset: int = 0, limit: int = 20) -> tuple[int, int]:
    if offset < 0:
        raise ApiError(40001, "offset 不能为负数")
    if limit < 1:
        raise ApiError(40001, "limit 必须为正数")
    return offset, min(limit, 100)


def page_payload(items: list, offset: int, limit: int, total: int | None = None) -> dict:
    if total is None:
        total = len(items)
    end = offset + len(items)
    has_more = end < total
    return {
        "items": items,
        "total": total,
        "has_more": has_more,
        "next_offset": end if has_more else None,
    }


def paginate(all_items: list, offset: int, limit: int) -> dict:
    return page_payload(all_items[offset:offset + limit], offset, limit, len(all_items))
