// 输入器：Enter 发送 / Shift+Enter 换行；模型、思考等级、操作权限选择；
// “/” 技能选择器（标签附加）；运行中变“停止生成”；策略转写独立入口
import { useEffect, useMemo, useRef, useState } from 'react';
import { chatApi, type ModelInfo, type QuantSkill } from '../../lib/chatApi';
import { uiActions } from '../../stores/ui';
import { Modal } from '../../components/common';

export interface ComposerValue {
  input: string;
  model: string;
  reasoningEffort: string;
  approvalMode: 'ask' | 'auto';
  skillIds: string[];
}

const EFFORT_LABEL: Record<string, string> = { low: '低', medium: '中', high: '高' };

export function Composer({
  running,
  stopping,
  disabled,
  onSend,
  onStop,
  onTranslate,
  prefill,
}: {
  running: boolean;
  stopping: boolean;
  disabled?: boolean;
  onSend: (v: ComposerValue) => void;
  onStop: () => void;
  onTranslate: (platform: string, code: string) => void;
  prefill?: string;
}) {
  const [input, setInput] = useState('');
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [efforts, setEfforts] = useState<string[]>(['low', 'medium', 'high']);
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState('medium');
  const [approvalMode, setApprovalMode] = useState<'ask' | 'auto'>('ask');
  const [skills, setSkills] = useState<QuantSkill[]>([]);
  const [selectedSkills, setSelectedSkills] = useState<QuantSkill[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState('');
  const [translateOpen, setTranslateOpen] = useState(false);
  const [translateCode, setTranslateCode] = useState('');
  const [translatePlatform, setTranslatePlatform] = useState('auto');
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // 模型与思考等级（后端不可用时使用兜底选项）
  useEffect(() => {
    chatApi
      .models()
      .then((r) => {
        if (r.models?.length) {
          setModels(r.models);
          setModel((m) => m || r.models[0].id);
        }
        if (r.reasoning_efforts?.length) setEfforts(r.reasoning_efforts);
      })
      .catch(() => { /* 离线兜底：保持默认 */ });
  }, []);

  // 技能目录（用于 “/” 检索）
  useEffect(() => {
    chatApi
      .skills()
      .then(setSkills)
      .catch(() => setSkills([]));
  }, []);

  useEffect(() => {
    if (prefill) {
      setInput(prefill);
      textareaRef.current?.focus();
    }
  }, [prefill]);

  const filteredSkills = useMemo(
    () =>
      skills.filter(
        (s) =>
          !pickerQuery ||
          s.name.includes(pickerQuery) ||
          s.id.includes(pickerQuery.toLowerCase()) ||
          s.description.includes(pickerQuery),
      ),
    [skills, pickerQuery],
  );

  /** 输入变化：处理 “/” 打开技能选择器 */
  const onInputChange = (v: string) => {
    setInput(v);
    if (v.endsWith('/') || /^\/[^\s]*$/.test(v.split('\n').pop() ?? '')) {
      setPickerOpen(true);
      setPickerQuery(v.split('\n').pop()?.replace(/^\//, '') ?? '');
    }
  };

  const pickSkill = (s: QuantSkill) => {
    setSelectedSkills((list) => (list.some((x) => x.id === s.id) ? list : [...list, s]));
    // 去掉触发选择的 “/...” 片段
    setInput((v) => v.split('\n').slice(0, -1).join('\n'));
    setPickerOpen(false);
  };

  const send = () => {
    const text = input.trim();
    if (!text || running || disabled) return;
    onSend({
      input: text,
      model: model || 'default',
      reasoningEffort: effort,
      approvalMode,
      skillIds: selectedSkills.map((s) => s.id),
    });
    setInput('');
    setSelectedSkills([]);
  };

  return (
    <div className="qa-composer" aria-label="消息输入器">
      {/* 已选技能标签 */}
      {selectedSkills.length > 0 && (
        <div className="qa-row" style={{ flexWrap: 'wrap', marginBottom: 6 }}>
          {selectedSkills.map((s) => (
            <span key={s.id} className="qa-badge qa-badge--accent">
              /{s.name}
              <button
                aria-label={`移除技能 ${s.name}`}
                onClick={() => setSelectedSkills((l) => l.filter((x) => x.id !== s.id))}
                style={{ border: 'none', background: 'none', color: 'inherit', padding: 0 }}
              >
                ✕
              </button>
            </span>
          ))}
        </div>
      )}

      {/* “/” 技能选择器 */}
      {pickerOpen && (
        <div className="qa-skill-picker" role="listbox" aria-label="技能选择">
          <div className="qa-row" style={{ justifyContent: 'space-between' }}>
            <strong style={{ fontSize: 'var(--qa-fs-caption)' }}>QuantSkill（输入 / 检索）</strong>
            <button className="qa-btn qa-btn--ghost qa-btn--sm" onClick={() => setPickerOpen(false)}>
              关闭
            </button>
          </div>
          {filteredSkills.length === 0 ? (
            <p className="qa-muted" style={{ fontSize: 'var(--qa-fs-caption)' }}>
              没有匹配的技能
            </p>
          ) : (
            <ul>
              {filteredSkills.map((s) => (
                <li key={s.id} role="option" aria-selected="false" tabIndex={0}
                    onClick={() => pickSkill(s)}
                    onKeyDown={(e) => e.key === 'Enter' && pickSkill(s)}>
                  <span className="qa-row qa-row--between">
                    <strong>/{s.name}</strong>
                    <span className="qa-badge">{s.category}</span>
                  </span>
                  <span className="qa-muted" style={{ fontSize: 'var(--qa-fs-caption)' }}>{s.description}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <textarea
        ref={textareaRef}
        className="qa-textarea qa-composer-input"
        rows={3}
        placeholder={running ? '生成中…可点击右侧停止' : '描述你的研究想法…（Enter 发送，Shift+Enter 换行，输入 / 插入技能）'}
        value={input}
        disabled={disabled || running}
        aria-label="消息输入框"
        onChange={(e) => onInputChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !pickerOpen) {
            e.preventDefault();
            send();
          }
          if (e.key === 'Escape' && pickerOpen) setPickerOpen(false);
        }}
      />

      <div className="qa-row qa-row--between" style={{ marginTop: 8, flexWrap: 'wrap' }}>
        <div className="qa-row" style={{ flexWrap: 'wrap' }}>
          <select className="qa-select qa-composer-select" aria-label="模型" value={model} onChange={(e) => setModel(e.target.value)}>
            {models.length === 0 && <option value="default">默认模型</option>}
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name ?? m.id}
              </option>
            ))}
          </select>
          <select className="qa-select qa-composer-select" aria-label="思考等级" value={effort} onChange={(e) => setEffort(e.target.value)}>
            {efforts.map((v) => (
              <option key={v} value={v}>
                思考：{EFFORT_LABEL[v] ?? v}
              </option>
            ))}
          </select>
          <select
            className="qa-select qa-composer-select"
            aria-label="操作权限"
            value={approvalMode}
            onChange={(e) => setApprovalMode(e.target.value as 'ask' | 'auto')}
          >
            <option value="ask">审批：每步确认</option>
            <option value="auto">审批：自动执行</option>
          </select>
          <button className="qa-btn qa-btn--ghost qa-btn--sm" onClick={() => setTranslateOpen(true)} disabled={running}>
            ⇄ 策略转写
          </button>
        </div>
        {running ? (
          <button className="qa-btn qa-btn--danger" onClick={onStop} disabled={stopping}>
            {stopping ? '正在停止…' : '⏹ 停止生成'}
          </button>
        ) : (
          <button className="qa-btn qa-btn--accent" onClick={send} disabled={!input.trim() || disabled}>
            发送
          </button>
        )}
      </div>

      {/* 外部策略转写弹窗 */}
      {translateOpen && (
        <Modal
          title="外部策略转写"
          onClose={() => setTranslateOpen(false)}
          footer={
            <>
              <button className="qa-btn" onClick={() => setTranslateOpen(false)}>取消</button>
              <button
                className="qa-btn qa-btn--primary"
                disabled={!translateCode.trim()}
                onClick={() => {
                  onTranslate(translatePlatform, translateCode);
                  setTranslateOpen(false);
                }}
              >
                提交转写
              </button>
            </>
          }
        >
          <div className="qa-field">
            <label htmlFor="tr-platform">来源平台</label>
            <select id="tr-platform" className="qa-select" value={translatePlatform} onChange={(e) => setTranslatePlatform(e.target.value)}>
              <option value="auto">自动判断</option>
              <option value="tbqy">通达信/同花顺类（tbqy）</option>
              <option value="vnpy">vn.py</option>
              <option value="mt5">MetaTrader 5</option>
            </select>
          </div>
          <div className="qa-field">
            <label htmlFor="tr-code">策略源码</label>
            <textarea
              id="tr-code"
              className="qa-textarea qa-mono"
              rows={10}
              placeholder="粘贴外部平台策略代码…"
              value={translateCode}
              onChange={(e) => setTranslateCode(e.target.value)}
            />
          </div>
          <p className="qa-muted" style={{ fontSize: 'var(--qa-fs-caption)' }}>
            提交后将在新会话中分析源码并提炼策略意图；信息不足时 Agent 会在对话中追问。
          </p>
        </Modal>
      )}
    </div>
  );
}

/** 供外层触发 toast（转写提交后） */
export function notifyTranslateSubmitted(): void {
  uiActions.success('转写已提交，正在新会话中分析源码');
}
