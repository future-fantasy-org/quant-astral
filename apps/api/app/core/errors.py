# 统一错误码表与业务异常
# 错误码契约见 docs/version2-api-contract.md §0

# code -> (http_status, 默认消息)
ERROR_CODES = {
    40001: (400, "参数错误"),
    40101: (401, "未认证"),
    40301: (403, "无权限"),
    40401: (404, "资源不存在"),
    40901: (409, "冲突（幂等键或修订号不匹配）"),
    40902: (409, "状态冲突"),
    41001: (402, "算力额度不足"),
    42001: (400, "数据不足"),
    43001: (422, "校验失败"),
    50001: (500, "服务内部错误"),
    50301: (503, "LLM 服务不可用"),
    50302: (503, "校验服务不可用"),
}


class ApiError(Exception):
    """业务异常：携带契约错误码与附加数据（如结构化校验错误）。"""

    def __init__(self, code: int, message: str | None = None, data=None):
        self.code = code
        http, default = ERROR_CODES.get(code, (500, "服务内部错误"))
        self.http_status = http
        self.message = message or default
        self.data = data
        super().__init__(self.message)


def param_error(message: str, data=None):
    return ApiError(40001, message, data)


def not_found(message: str = "资源不存在"):
    return ApiError(40401, message)


def forbidden(message: str = "无权限访问该资源"):
    return ApiError(40301, message)


def conflict(message: str, data=None):
    return ApiError(40901, message, data)


def state_conflict(message: str, data=None):
    return ApiError(40902, message, data)
