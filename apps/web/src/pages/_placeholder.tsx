// W1 占位页面：后续迭代逐步替换为完整实现
import { PageHeader } from '../components/common';

export function PlaceholderPage({ title, desc }: { title: string; desc: string }) {
  return (
    <div className="qa-page">
      <PageHeader title={title} desc={desc} />
      <div className="qa-card qa-card-pad qa-state" style={{ minHeight: 320 }}>
        <div className="qa-spinner" aria-hidden="true" />
        <span>该模块正在建设中，将按迭代计划交付。</span>
      </div>
    </div>
  );
}

export function ChatPage() {
  return <PlaceholderPage title="对话工作台" desc="与 Agent 对话生成策略、因子与回测。" />;
}

export function StrategiesPage() {
  return <PlaceholderPage title="策略库" desc="管理股票、期货与 ETF 策略资产。" />;
}

export function StrategyDetailPage() {
  return <PlaceholderPage title="策略详情" desc="编辑代码与参数、查看回测结果。" />;
}

export function FactorsPage() {
  return <PlaceholderPage title="因子库" desc="管理股票与期货因子。" />;
}

export function FactorDetailPage() {
  return <PlaceholderPage title="因子详情" desc="编辑因子并运行 IC / 分组分析。" />;
}

export function HistoryPage() {
  return <PlaceholderPage title="运行历史" desc="按策略与因子检索历史运行。" />;
}

export function TuningPage() {
  return <PlaceholderPage title="调优任务" desc="参数空间搜索与候选比较。" />;
}

export function SimulationPage() {
  return <PlaceholderPage title="仿真盘" desc="虚拟资金模拟交易账户。" />;
}

export function SimulationDetailPage() {
  return <PlaceholderPage title="账户详情" desc="持仓、委托、成交与绩效。" />;
}

export function MarketPage() {
  return <PlaceholderPage title="Qube 行情" desc="标的检索、K 线与盘口。" />;
}

export function NotificationsPage() {
  return <PlaceholderPage title="通知" desc="任务与算力消息。" />;
}

export function WalletPage() {
  return <PlaceholderPage title="算力" desc="剩余算力与扣费记录。" />;
}
