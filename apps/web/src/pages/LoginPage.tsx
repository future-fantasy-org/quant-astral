/** 登录页：表单校验、错误展示、成功后存 qa_token 跳工作台（支持 ?redirect= 回跳）。 */
import { FormEvent, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { login } from "../state/auth";

export function LoginPage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [account, setAccount] = useState("");
  const [password, setPassword] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const validate = () => {
    const errs: Record<string, string> = {};
    if (!account.trim()) errs.account = "请输入邮箱或用户名";
    if (password.length < 8) errs.password = "密码长度至少 8 位";
    setFieldErrors(errs);
    return Object.keys(errs).length === 0;
  };

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    if (!validate()) return;
    setBusy(true);
    try {
      await login(account.trim(), password);
      const redirect = params.get("redirect");
      navigate(redirect && redirect.startsWith("/") ? redirect : "/", { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "登录失败，请稍后重试");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-shell" data-testid="login-page">
      <form className="auth-card" onSubmit={(e) => void onSubmit(e)} noValidate>
        <div className="brand">
          <span className="brand__logo">qa</span>
          <span className="brand__name">quant astral</span>
        </div>
        <div className="auth-title">登录工作台</div>
        <div className="auth-field">
          <label htmlFor="login-account">邮箱或用户名</label>
          <input
            id="login-account"
            data-testid="login-account"
            className={fieldErrors.account ? "is-error" : ""}
            value={account}
            onChange={(e) => setAccount(e.target.value)}
            autoComplete="username"
          />
          {fieldErrors.account && (
            <span className="auth-error" data-testid="login-account-error">
              {fieldErrors.account}
            </span>
          )}
        </div>
        <div className="auth-field">
          <label htmlFor="login-password">密码</label>
          <input
            id="login-password"
            data-testid="login-password"
            type="password"
            className={fieldErrors.password ? "is-error" : ""}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
          />
          {fieldErrors.password && (
            <span className="auth-error" data-testid="login-password-error">
              {fieldErrors.password}
            </span>
          )}
        </div>
        {error && (
          <div className="auth-error" data-testid="login-error" role="alert">
            {error}
          </div>
        )}
        <div className="auth-actions">
          <button type="submit" data-testid="login-submit" disabled={busy}>
            {busy ? "登录中…" : "登录"}
          </button>
        </div>
        <div className="auth-alt">
          还没有账号？<Link to="/register">注册</Link>
        </div>
      </form>
    </div>
  );
}
