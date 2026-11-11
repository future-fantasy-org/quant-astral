// 全局契约类型：与 docs/version2-api-contract.md §0 对齐

/** 统一响应信封 */
export interface Envelope<T> {
  code: number;
  message: string;
  data: T;
  request_id: string;
  timestamp: number;
}

/** 统一分页响应 */
export interface Page<T> {
  items: T[];
  total: number;
  has_more: boolean;
  next_offset: number | null;
}

export type RunStatus =
  | 'queued'
  | 'running'
  | 'waiting_approval'
  | 'cancelling'
  | 'succeeded'
  | 'failed'
  | 'cancelled';

export type Market = 'stock' | 'futures';
export type ReferenceMarket = 'stock' | 'etf' | 'futures';

/** 市场枚举的中文显示 */
export const MARKET_LABEL: Record<Market, string> = {
  stock: '股票',
  futures: '期货',
};

export const REFERENCE_MARKET_LABEL: Record<ReferenceMarket, string> = {
  stock: '股票',
  etf: 'ETF',
  futures: '期货',
};

/** 运行状态中文显示（颜色之外的文字通道） */
export const RUN_STATUS_LABEL: Record<RunStatus, string> = {
  queued: '排队中',
  running: '运行中',
  waiting_approval: '待审批',
  cancelling: '取消中',
  succeeded: '已完成',
  failed: '失败',
  cancelled: '已取消',
};

/** 契约错误码 → 用户可读提示 */
export const ERROR_CODE_MESSAGE: Record<number, string> = {
  40001: '参数错误，请检查输入',
  40101: '未登录或登录已过期',
  40301: '没有执行该操作的权限',
  40401: '对象不存在或已被删除',
  40901: '内容冲突（版本已更新或幂等冲突），请刷新后重试',
  40902: '当前状态不允许该操作',
  41001: '算力额度不足',
  42001: '数据不足，请调整区间或参数',
  43001: '代码校验未通过',
  50001: '服务内部错误，请稍后重试',
  50301: '模型服务暂不可用',
  50302: '校验服务暂不可用',
};
