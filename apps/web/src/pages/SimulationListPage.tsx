import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { apiFetch, apiPage } from "../api/client";

interface StrategyVersion {
  id: number;
  version_number: number;
  name: string;
  created_at: string;
}

interface VersionedStrategy {
  id: number;
  name: string;
  market: string;
  reference_market: string | null;
  updated_at: string;
  versions: StrategyVersion[];
}

interface SimulationAccount {
  id: number;
  name: string;
  strategy_name: string | null;
  market: string;
  status: string;
  version_number: number | null;
  init_cash: number;
  updated_at: string;
}

const STATUS_LABEL: Record<string, string> = {
  stopped: "已停止",
  starting: "启动中",
  running: "运行中",
  stopping: "停止中",
  failed: "失败",
  unknown: "状态未知",
};

export function statusLabel(status: string): string {
  return STATUS_LABEL[status] ?? status;
}

/** 仿真盘列表 + 新建向导：versioned-page 选策略 → 选版本 → init_cash/名称。 */
export function SimulationListPage() {
  const navigate = useNavigate();
  const [accounts, setAccounts] = useState<SimulationAccount[]>([]);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [strategies, setStrategies] = useState<VersionedStrategy[]>([]);
  const [strategyId, setStrategyId] = useState<number | null>(null);
  const [versionId, setVersionId] = useState<number | null>(null);
  const [initCash, setInitCash] = useState("1000000");
  const [name, setName] = useState("");
  const [message, setMessage] = useState("");

  const load = useCallback(async () => {
    const page = await apiPage<SimulationAccount>("/simulation-accounts", { offset: 0, limit: 50 });
    setAccounts(page.items);
  }, []);

  useEffect(() => {
    void load().catch(() => setAccounts([]));
  }, [load]);

  const openWizard = async () => {
    setMessage("");
    setStrategyId(null);
    setVersionId(null);
    setWizardOpen(true);
    const page = await apiPage<VersionedStrategy>("/strategy/versioned-page", {
      offset: 0,
      limit: 100,
    });
    // 双重保险：服务端已排除 ETF 与无版本策略，前端再过滤一次
    setStrategies(page.items.filter((s) => s.reference_market !== "etf" && s.versions.length > 0));
  };

  const selected = strategies.find((s) => s.id === strategyId) ?? null;

  const submit = async () => {
    if (strategyId == null || versionId == null) return;
    try {
      const acct = await apiFetch<SimulationAccount>("/simulation-accounts", {
        method: "POST",
        body: JSON.stringify({
          strategy_id: strategyId,
          version_id: versionId,
          name: name.trim(),
          init_cash: Number(initCash),
        }),
      });
      navigate(`/simulations/${acct.id}`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "创建失败");
    }
  };

  return (
    <div data-testid="simulation-list">
      <h2>仿真盘</h2>
      <button data-testid="new-simulation" onClick={() => void openWizard()}>
        新建仿真盘
      </button>
      {message && <p data-testid="list-message">{message}</p>}
      <table data-testid="accounts-table">
        <thead>
          <tr>
            <th>账户</th>
            <th>市场</th>
            <th>绑定策略</th>
            <th>版本</th>
            <th>状态</th>
            <th>更新时间</th>
          </tr>
        </thead>
        <tbody>
          {accounts.map((a) => (
            <tr key={a.id} data-testid={`account-row-${a.id}`}>
              <td>
                <Link to={`/simulations/${a.id}`}>{a.name || `仿真盘 #${a.id}`}</Link>
              </td>
              <td>{a.market === "futures" ? "期货" : "股票"}</td>
              <td>{a.strategy_name}</td>
              <td>{a.version_number != null ? `v${a.version_number}` : "-"}</td>
              <td>
                <span className={`badge badge-${a.status}`} data-testid={`status-${a.id}`}>
                  {statusLabel(a.status)}
                </span>
              </td>
              <td>{a.updated_at}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {wizardOpen && (
        <section data-testid="wizard">
          <h3>新建仿真盘</h3>
          <label>
            选择策略
            <select
              data-testid="wizard-strategy"
              value={strategyId ?? ""}
              onChange={(e) => {
                setStrategyId(Number(e.target.value));
                setVersionId(null);
              }}
            >
              <option value="">请选择</option>
              {strategies.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}（{s.market === "futures" ? "期货" : "股票"}）
                </option>
              ))}
            </select>
          </label>
          {selected && (
            <label>
              选择版本
              <select
                data-testid="wizard-version"
                value={versionId ?? ""}
                onChange={(e) => setVersionId(Number(e.target.value))}
              >
                <option value="">请选择</option>
                {selected.versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    v{v.version_number} · {v.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            初始资金
            <input
              data-testid="wizard-init-cash"
              value={initCash}
              onChange={(e) => setInitCash(e.target.value)}
            />
          </label>
          <label>
            账户名称（可选）
            <input
              data-testid="wizard-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <button
            data-testid="wizard-submit"
            disabled={strategyId == null || versionId == null || !(Number(initCash) > 0)}
            onClick={() => void submit()}
          >
            创建
          </button>
          <button onClick={() => setWizardOpen(false)}>取消</button>
        </section>
      )}
    </div>
  );
}
