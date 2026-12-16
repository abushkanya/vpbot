import React, { useState, useRef, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Lock,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  PanelRight,
  Pause,
  Play,
  Plus,
  Square,
  Target,
  Trash2,
  X,
} from 'lucide-react';
import type {
  ApprovalRequest,
  BotEntity,
  BotGoal,
  ChatMessage,
  DocumentAnnotation,
  FormulaCopyMode,
  OpenedDocument,
  PlanStep,
  ReasoningLevel,
  SecretRequest,
  ToolCall,
} from '../types';
import { BotAvatar, GroupAvatarCluster } from './BotAvatar';
import { MarkdownMessage } from './MarkdownMessage';
import { InteractiveBlocks } from './InteractiveBlocks';
import { api } from '../lib/api';
import { translate, useI18n } from '../lib/i18n';

interface ChatPaneProps {
  bot: BotEntity;
  userName?: string;
  onMobileBack?: () => void;
  availableModels: string[];
  reasoningLevels: ReasoningLevel[];
  reasoningEffort?: ReasoningLevel;
  onChangeReasoningEffort?: (level: ReasoningLevel) => void;
  inspectorOpen: boolean;
  formulaCopyMode: FormulaCopyMode;
  annotations: DocumentAnnotation[];
  onClearAnnotations: () => void;
  onRemoveAnnotation: (id: string) => void;
  onToggleInspector: () => void;
  onChangeModel: (botId: string, model: string) => void;
  onSendMessage: (
    botId: string,
    text: string,
    isVoice?: boolean,
    reasoningEffort?: string
  ) => void;
  onStopGeneration: (botId: string) => void;
  onApproveAction: (botId: string, messageId: string, editedCommand?: string) => void;
  onRejectAction: (botId: string, messageId: string) => void;
  onSubmitSecret: (
    botId: string,
    messageId: string,
    saveToVault: boolean,
    values?: Record<string, string>
  ) => void;
  onCancelSecret: (botId: string, messageId: string) => void;
  onUpdateGoal: (botId: string, goal: BotGoal | undefined) => void;
  onLoadMoreMessages?: (botId: string) => Promise<void>;
  onOpenDocument: (doc: OpenedDocument) => void;
  onOpenBrowserInspector: () => void;
}

const QuietToolRow: React.FC<{ tc: ToolCall; onOpenBrowser?: () => void }> = ({
  tc,
  onOpenBrowser,
}) => {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);

  return (
    <div className="text-xs">
      <div className="flex items-center gap-1.5 text-zinc-500 hover:text-zinc-800 transition-colors">
        <button
          onClick={() => setOpen((v) => !v)}
          className="flex items-center gap-1 cursor-pointer min-w-0"
        >
          {open ? (
            <ChevronDown className="w-3.5 h-3.5 shrink-0 text-zinc-400" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 shrink-0 text-zinc-400" />
          )}
          <span className="font-mono text-[11.5px] truncate">{tc.tool}</span>
          <span className="text-[11px] text-zinc-400 tabular-nums">
            · {(tc.durationMs / 1000).toFixed(1)}s
          </span>
        </button>
        {tc.category === 'browser' && onOpenBrowser && (
          <button
            onClick={onOpenBrowser}
            className="text-[11px] text-zinc-400 hover:text-zinc-900 underline underline-offset-2 ml-1 cursor-pointer"
          >
            {t('chat.screen')}
          </button>
        )}
      </div>

      {open && (
        <div className="mt-1.5 ml-4 pl-3 border-l border-zinc-200 space-y-1 font-mono text-[11px] text-zinc-600">
          <div className="break-all text-zinc-500">{tc.input}</div>
          <div className="break-all text-zinc-800">{tc.output}</div>
        </div>
      )}
    </div>
  );
};

const InlineApproval: React.FC<{
  approval: ApprovalRequest;
  onApprove: (editedCmd?: string) => void;
  onReject: () => void;
}> = ({ approval, onApprove, onReject }) => {
  const { t } = useI18n();
  const [editing, setEditing] = useState(false);
  const [cmd, setCmd] = useState(approval.command);

  return (
    <div className="mt-3 rounded-xl border border-zinc-200 bg-[#FAFAFA] p-3 text-xs space-y-2.5">
      <div className="flex items-center justify-between gap-2 select-none">
        <span className="font-medium text-zinc-900">{approval.title}</span>
        <span className="font-mono text-[11px] text-zinc-400">
          {approval.costEstimate ?? approval.target}
        </span>
      </div>

      {editing ? (
        <textarea
          value={cmd}
          onChange={(e) => setCmd(e.target.value)}
          rows={2}
          className="w-full font-mono text-[11.5px] p-2 rounded-lg border border-zinc-300 bg-white text-zinc-900 focus:outline-none"
        />
      ) : (
        <pre className="font-mono text-[11.5px] text-zinc-800 bg-white border border-zinc-200/80 rounded-lg px-2.5 py-2 overflow-x-auto whitespace-pre-wrap break-all select-text">
          {cmd}
        </pre>
      )}

      <div className="text-[11px] text-zinc-500 select-none">
        <span className="text-zinc-700 font-medium">{approval.verifierModel}:</span>{' '}
        {approval.verifierNote}
      </div>

      {approval.status === 'pending' ? (
        <div className="flex items-center gap-2 pt-0.5">
          <button
            onClick={() => onApprove(cmd)}
            className="px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white text-xs font-medium transition-colors cursor-pointer"
          >
            {t('chat.approve')}
          </button>
          <button
            onClick={() => setEditing((v) => !v)}
            className="px-2.5 py-1.5 rounded-lg text-zinc-600 hover:bg-zinc-200/60 text-xs transition-colors cursor-pointer"
          >
            {editing ? t('common.done') : t('chat.editCommand')}
          </button>
          <button
            onClick={onReject}
            className="px-2.5 py-1.5 rounded-lg text-zinc-500 hover:text-red-600 hover:bg-red-50 text-xs transition-colors cursor-pointer ml-auto"
          >
            {t('chat.reject')}
          </button>
        </div>
      ) : (
        <div className="text-[11px] text-zinc-500">
          {approval.status === 'approved' ? t('chat.approvedDone') : t('chat.rejectedDone')}
        </div>
      )}
    </div>
  );
};

const InlineSecretPrompt: React.FC<{
  req: SecretRequest;
  onSubmit: (saveToVault: boolean, values: Record<string, string>) => void;
  onCancel: () => void;
}> = ({ req, onSubmit, onCancel }) => {
  const { t } = useI18n();
  const [values, setValues] = useState<Record<string, string>>({});
  const [saveToVault, setSaveToVault] = useState(true);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const hasAll = req.fields.every((f) => (values[f.key] ?? '').trim().length > 0);
    if (!hasAll) return;
    const submitted = { ...values };
    setValues({});
    onSubmit(saveToVault, submitted);
  };

  return (
    <div className="mt-3 rounded-xl border border-zinc-200 bg-[#FAFAFA] p-3 text-xs space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium text-zinc-900 flex items-center gap-1.5">
          <Lock className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
          {req.title}
        </span>
        <span className="font-mono text-[11px] text-zinc-400">{req.targetDomain}</span>
      </div>

      {req.status === 'pending' ? (
        <form onSubmit={handleSubmit} className="space-y-2.5">
          <div className="space-y-2">
            {req.fields.map((f) => (
              <input
                key={f.key}
                type={f.isPassword ? 'password' : 'text'}
                autoComplete="off"
                value={values[f.key] ?? ''}
                onChange={(e) =>
                  setValues((prev) => ({ ...prev, [f.key]: e.target.value }))
                }
                placeholder={f.label}
                className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-200 bg-white font-mono text-xs focus:outline-none focus:border-zinc-400"
              />
            ))}
          </div>

          <label className="flex items-center gap-1.5 text-[11px] text-zinc-500 cursor-pointer">
            <input
              type="checkbox"
              checked={saveToVault}
              onChange={(e) => setSaveToVault(e.target.checked)}
              className="accent-zinc-900 w-3.5 h-3.5 cursor-pointer"
            />
            <span>{t('chat.saveToVault')}</span>
          </label>

          <div className="flex items-center gap-2 pt-0.5">
            <button
              type="submit"
              className="px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white text-xs font-medium transition-colors cursor-pointer"
            >
              {t('chat.sendDirectly')}
            </button>
            <button
              type="button"
              onClick={onCancel}
              className="px-2.5 py-1.5 rounded-lg text-zinc-500 hover:bg-zinc-200/60 text-xs transition-colors cursor-pointer"
            >
              {t('common.cancel')}
            </button>
          </div>
        </form>
      ) : (
        <div className="text-[11px] text-zinc-500">
          {req.status === 'submitted'
            ? t('chat.secretSubmitted')
            : t('chat.secretCancelled')}
        </div>
      )}
    </div>
  );
};

const CompletedPlanCard: React.FC<{ steps: PlanStep[] }> = ({ steps }) => {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);

  return (
    <div className="mt-2.5 rounded-xl border border-zinc-200/80 bg-[#FAFAFA] overflow-hidden text-xs">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full px-3 py-2 flex items-center justify-between gap-2 hover:bg-zinc-100/70 transition-colors cursor-pointer"
      >
        <span className="flex items-center gap-1.5 text-zinc-700 font-medium">
          {open ? (
            <ChevronDown className="w-3.5 h-3.5 text-zinc-400" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 text-zinc-400" />
          )}
          <span>{t('chat.planCompleted')}</span>
          <span className="font-mono text-[11px] text-zinc-400 font-normal">
            {steps.length}/{steps.length}
          </span>
        </span>
        <span className="text-[11px] text-emerald-700 flex items-center gap-1">
          <Check className="w-3 h-3" /> {t('chat.planDoneBadge')}
        </span>
      </button>

      {open && (
        <div className="px-3.5 pb-3 pt-1 space-y-1.5 border-t border-zinc-200/60 bg-white">
          {steps.map((s) => (
            <div key={s.id} className="flex items-start gap-2 text-zinc-500">
              <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
              <span>{s.title}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

const ActivePlanStrip: React.FC<{
  plan: PlanStep[];
  containerClass: string;
}> = ({ plan, containerClass }) => {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);

  const hasIncomplete = plan.some((p) => p.status !== 'done');
  if (plan.length === 0 || !hasIncomplete) return null;

  const activeIdx = plan.findIndex((p) => p.status === 'in_progress');
  const currentIdx = activeIdx !== -1 ? activeIdx : plan.findIndex((p) => p.status === 'pending');
  const currentStep = plan[currentIdx] ?? plan[0];
  const prevStep = currentIdx > 0 ? plan[currentIdx - 1] : null;
  const nextStep = currentIdx < plan.length - 1 ? plan[currentIdx + 1] : null;
  const doneCount = plan.filter((p) => p.status === 'done').length;

  return (
    <div className="px-4 pt-1 shrink-0">
      <div
        className={`${containerClass} relative`}
        onMouseEnter={() => setExpanded(true)}
        onMouseLeave={() => setExpanded(false)}
      >
        {/* Expanded full plan popover upward */}
        {expanded && (
          <div className="absolute bottom-full left-0 right-0 mb-1.5 rounded-xl bg-white border border-zinc-200 shadow-lg p-3 z-20 text-xs space-y-2">
            <div className="flex items-center justify-between text-[11px] text-zinc-400">
              <span className="font-medium text-zinc-700">{t('chat.executionPlan')}</span>
              <span className="font-mono tabular-nums">
                {doneCount} / {plan.length}
              </span>
            </div>
            <div className="space-y-1.5">
              {plan.map((s) => (
                <div key={s.id} className="flex items-start gap-2">
                  <span
                    className={`mt-1.5 w-1.5 h-1.5 rounded-full shrink-0 ${
                      s.status === 'done'
                        ? 'bg-emerald-500'
                        : s.status === 'in_progress'
                        ? 'bg-zinc-900'
                        : 'bg-zinc-300'
                    }`}
                  />
                  <span
                    className={
                      s.status === 'done'
                        ? 'text-zinc-400 line-through'
                        : s.status === 'in_progress'
                        ? 'text-zinc-900 font-medium'
                        : 'text-zinc-600'
                    }
                  >
                    {s.title}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Compact 1-line strip with shimmering current goal & 3 connected dots */}
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="w-full px-3 py-1.5 rounded-xl bg-[#FAFAFA] hover:bg-zinc-100/80 border border-zinc-200/70 flex items-center justify-between gap-3 transition-colors cursor-pointer"
        >
          <div className="min-w-0 flex items-center gap-2">
            <span className="text-xs font-medium vp-shimmer-text truncate">
              {currentStep.title}
            </span>
          </div>

          {/* 3 connected dots (prev — current — next) */}
          <div className="flex items-center gap-2 shrink-0">
            <div className="flex items-center">
              <span
                className={`w-2 h-2 rounded-full ${
                  prevStep ? 'bg-zinc-400' : 'bg-zinc-200'
                }`}
              />
              <span className="w-3 h-[1.5px] bg-zinc-300" />
              <span className="w-2 h-2 rounded-full bg-zinc-900" />
              <span className="w-3 h-[1.5px] bg-zinc-300" />
              <span
                className={`w-2 h-2 rounded-full ${
                  nextStep ? 'bg-zinc-300' : 'bg-zinc-200/50'
                }`}
              />
            </div>
            <span className="font-mono text-[10.5px] text-zinc-400 tabular-nums">
              {currentIdx + 1}/{plan.length}
            </span>
          </div>
        </button>
      </div>
    </div>
  );
};

const ActiveSubagentsStrip: React.FC<{
  subagents: BotEntity['subagents'];
  containerClass: string;
}> = ({ subagents, containerClass }) => {
  if (!subagents || subagents.length === 0) return null;
  const active = subagents.filter((s) => s.status !== 'done');
  const shown = active.length > 0 ? active : subagents.slice(-2);
  return (
    <div className="px-3 lg:px-4 pt-1 shrink-0">
      <div className={`${containerClass} flex items-center gap-1.5 flex-wrap text-[11px]`}>
        {shown.map((s) => (
          <span
            key={s.id}
            title={s.task}
            className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border ${
              s.status === 'running'
                ? 'border-zinc-300 bg-zinc-50 text-zinc-800'
                : 'border-zinc-200/80 bg-white text-zinc-500'
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                s.status === 'running' ? 'bg-amber-500 animate-pulse' : 'bg-emerald-500'
              }`}
            />
            <span className="font-medium">{s.name}</span>
            <span className="text-zinc-400 truncate max-w-[180px]">{s.task}</span>
          </span>
        ))}
      </div>
    </div>
  );
};

const ActiveGoalStrip: React.FC<{
  goal?: BotGoal;
  containerClass: string;
  onUpdateGoal: (goal: BotGoal | undefined) => void;
}> = ({ goal, containerClass, onUpdateGoal }) => {
  const { t } = useI18n();
  const [modalOpen, setModalOpen] = useState(false);
  const [draftTitle, setDraftTitle] = useState('');
  const [draftDesc, setDraftDesc] = useState('');
  const [draftCriteria, setDraftCriteria] = useState<
    { id: string; text: string; done: boolean }[]
  >([]);
  const [newCrit, setNewCrit] = useState('');

  if (!goal || goal.status === 'achieved') return null;

  const doneCount = goal.criteria.filter((c) => c.done).length;

  const openModal = () => {
    setDraftTitle(goal.title);
    setDraftDesc(goal.description);
    setDraftCriteria(goal.criteria.map((c) => ({ ...c })));
    setNewCrit('');
    setModalOpen(true);
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!draftTitle.trim()) return;
    onUpdateGoal({
      ...goal,
      title: draftTitle.trim(),
      description: draftDesc.trim(),
      criteria: draftCriteria.filter((c) => c.text.trim().length > 0),
    });
    setModalOpen(false);
  };

  const addCriterion = () => {
    if (!newCrit.trim()) return;
    setDraftCriteria((prev) => [
      ...prev,
      { id: `c-${Date.now()}`, text: newCrit.trim(), done: false },
    ]);
    setNewCrit('');
  };

  return (
    <div className="px-4 pt-1 shrink-0">
      <div className={containerClass}>
        <button
          type="button"
          onClick={openModal}
          className="w-full px-3 py-1.5 rounded-xl bg-[#FAFAFA] hover:bg-zinc-100/80 border border-zinc-200/70 flex items-center justify-between gap-3 transition-colors cursor-pointer text-left"
        >
          <div className="min-w-0 flex items-center gap-2">
            <Target className="w-3.5 h-3.5 text-zinc-700 shrink-0" />
            <span className="text-xs font-semibold text-zinc-900 shrink-0">{t('chat.goalPrefix')}</span>
            <span
              className={`text-xs font-medium truncate ${
                goal.status === 'active' ? 'vp-shimmer-text' : 'text-zinc-400'
              }`}
            >
              {goal.title}
            </span>
          </div>
          <span className="font-mono text-[10.5px] text-zinc-400 shrink-0 tabular-nums">
            {goal.status === 'paused' ? t('chat.pausedPrefix') : ''}
            {doneCount}/{goal.criteria.length}
          </span>
        </button>
      </div>

      {modalOpen &&
        createPortal(
          <div
            className="fixed inset-0 z-50 bg-zinc-900/25 backdrop-blur-[1px] flex items-center justify-center p-4"
            onClick={() => setModalOpen(false)}
          >
            <form
              onSubmit={handleSave}
              className="w-full max-w-lg rounded-2xl bg-white border border-zinc-200 shadow-2xl overflow-hidden text-xs"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="px-5 py-3.5 border-b border-zinc-200/70 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 min-w-0">
                  <Target className="w-4 h-4 text-zinc-900 shrink-0" />
                  <h2 className="text-sm font-semibold text-zinc-900 truncate">
                    {t('chat.agentGoal')}
                  </h2>
                  <span className="text-[11px] text-zinc-400 font-mono">
                    {doneCount}/{draftCriteria.length}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="w-7 h-7 rounded-md hover:bg-zinc-100 text-zinc-400 hover:text-zinc-700 flex items-center justify-center cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-5 space-y-4 max-h-[70vh] overflow-y-auto">
                <div className="space-y-1">
                  <label className="text-[11px] text-zinc-400 block">{t('chat.goalTitle')}</label>
                  <input
                    value={draftTitle}
                    onChange={(e) => setDraftTitle(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-zinc-200 bg-white font-medium text-zinc-900 focus:outline-none focus:border-zinc-400"
                  />
                  <div className="text-[10.5px] text-zinc-400">{goal.startedAt}</div>
                </div>

                <div className="space-y-1">
                  <label className="text-[11px] text-zinc-400 block">{t('chat.goalDescription')}</label>
                  <textarea
                    value={draftDesc}
                    onChange={(e) => setDraftDesc(e.target.value)}
                    rows={3}
                    className="w-full px-3 py-2 rounded-lg border border-zinc-200 bg-[#FAFAFA] focus:bg-white text-zinc-700 leading-relaxed focus:outline-none focus:border-zinc-400 resize-y"
                  />
                </div>

                <div className="space-y-2 pt-2 border-t border-zinc-100">
                  <div className="text-[11px] font-medium text-zinc-400">
                    {t('chat.goalCriteria')}
                  </div>
                  <div className="space-y-1.5">
                    {draftCriteria.map((c) => (
                      <div key={c.id} className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={c.done}
                          onChange={() =>
                            setDraftCriteria((prev) =>
                              prev.map((item) =>
                                item.id === c.id ? { ...item, done: !item.done } : item
                              )
                            )
                          }
                          className="accent-zinc-900 w-3.5 h-3.5 cursor-pointer shrink-0"
                        />
                        <input
                          value={c.text}
                          onChange={(e) =>
                            setDraftCriteria((prev) =>
                              prev.map((item) =>
                                item.id === c.id
                                  ? { ...item, text: e.target.value }
                                  : item
                              )
                            )
                          }
                          className={`flex-1 px-2 py-1 rounded-md border border-transparent hover:border-zinc-200 focus:border-zinc-300 focus:bg-white focus:outline-none ${
                            c.done ? 'text-zinc-400 line-through' : 'text-zinc-800'
                          }`}
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setDraftCriteria((prev) => prev.filter((x) => x.id !== c.id))
                          }
                          className="p-1 text-zinc-300 hover:text-red-600 cursor-pointer shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>

                  <div className="flex gap-2 pt-1">
                    <input
                      value={newCrit}
                      onChange={(e) => setNewCrit(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          addCriterion();
                        }
                      }}
                      placeholder={t('chat.addCriterionPlaceholder')}
                      className="flex-1 px-2.5 py-1.5 rounded-lg border border-zinc-200 bg-white focus:outline-none focus:border-zinc-400"
                    />
                    <button
                      type="button"
                      onClick={addCriterion}
                      className="px-2.5 py-1.5 rounded-lg border border-zinc-200 hover:bg-zinc-50 text-zinc-700 cursor-pointer"
                    >
                      {t('common.add')}
                    </button>
                  </div>
                </div>
              </div>

              <div className="px-5 py-3 bg-[#FAFAFA] border-t border-zinc-200/70 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateGoal({
                        ...goal,
                        status: goal.status === 'active' ? 'paused' : 'active',
                      })
                    }
                    className="px-2.5 py-1.5 rounded-lg border border-zinc-200 bg-white hover:bg-zinc-50 text-zinc-700 flex items-center gap-1 cursor-pointer"
                  >
                    {goal.status === 'active' ? (
                      <>
                        <Pause className="w-3 h-3" /> {t('chat.pause')}
                      </>
                    ) : (
                      <>
                        <Play className="w-3 h-3" /> {t('chat.resume')}
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onUpdateGoal(undefined);
                      setModalOpen(false);
                    }}
                    className="px-2.5 py-1.5 rounded-lg text-zinc-400 hover:text-red-600 hover:bg-red-50 cursor-pointer"
                  >
                    {t('chat.clearGoal')}
                  </button>
                </div>

                <button
                  type="submit"
                  className="px-3.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white font-medium cursor-pointer"
                >
                  {t('common.save')}
                </button>
              </div>
            </form>
          </div>,
          document.body
        )}
    </div>
  );
};

interface MessageRowProps {
  msg: ChatMessage;
  bot: BotEntity;
  userName?: string;
  isAnswered?: boolean;
  formulaCopyMode: FormulaCopyMode;
  onApproveAction: (botId: string, messageId: string, editedCommand?: string) => void;
  onRejectAction: (botId: string, messageId: string) => void;
  onSubmitSecret: (
    botId: string,
    messageId: string,
    saveToVault: boolean,
    values?: Record<string, string>
  ) => void;
  onCancelSecret: (botId: string, messageId: string) => void;
  onOpenDocument: (doc: OpenedDocument) => void;
  onOpenBrowserInspector: () => void;
  onSendMessage: (botId: string, text: string, isVoice?: boolean) => void;
}

type ActivitySegment =
  | { type: 'reasoning'; text: string }
  | { type: 'tool'; toolCall: ToolCall };

const CollapsedActivityGroup: React.FC<{
  items: ActivitySegment[];
  onOpenBrowserInspector: () => void;
}> = ({ items, onOpenBrowserInspector }) => {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const tools = items.filter((it): it is { type: 'tool'; toolCall: ToolCall } => it.type === 'tool');
  const reasoningCount = items.length - tools.length;
  const totalSec = (
    tools.reduce((acc, it) => acc + (it.toolCall.durationMs || 0), 0) / 1000
  ).toFixed(1);

  const pluralActions = (n: number) => {
    const mod10 = n % 10;
    const mod100 = n % 100;
    if (mod10 === 1 && mod100 !== 11) return t('chat.actionOne');
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return t('chat.actionFew');
    return t('chat.actionMany');
  };

  const label =
    tools.length > 0
      ? t('chat.completedActions', {
          count: tools.length,
          unit: pluralActions(tools.length),
          reasoning: reasoningCount > 0 ? t('chat.reasoningShortSuffix', { count: reasoningCount }) : '',
          sec: totalSec,
        })
      : t('chat.reasoningCount', { count: reasoningCount });

  return (
    <div className="text-xs">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1.5 text-[11.5px] text-zinc-400 hover:text-zinc-700 transition-colors cursor-pointer select-none py-0.5"
      >
        <ChevronRight
          className={`w-3 h-3 transition-transform ${open ? 'rotate-90' : ''}`}
        />
        <span>{label}</span>
      </button>
      {open && (
        <div className="mt-1.5 pl-3 border-l border-zinc-200/80 space-y-1.5 max-h-96 overflow-y-auto">
          {items.map((it, i) =>
            it.type === 'reasoning' ? (
              <details key={`act-r-${i}`} className="group">
                <summary className="list-none cursor-pointer inline-flex items-center gap-1.5 text-[11px] text-zinc-400 hover:text-zinc-700 select-none">
                  <ChevronRight className="w-3 h-3 transition-transform group-open:rotate-90" />
                  <span>{t('chat.reasoning')}</span>
                </summary>
                <div className="mt-1 pl-3 border-l-2 border-zinc-200 text-xs text-zinc-500 whitespace-pre-wrap leading-relaxed max-h-56 overflow-y-auto">
                  {it.text}
                </div>
              </details>
            ) : (
              <QuietToolRow
                key={it.toolCall.id || `act-t-${i}`}
                tc={it.toolCall}
                onOpenBrowser={
                  it.toolCall.category === 'browser' ? onOpenBrowserInspector : undefined
                }
              />
            )
          )}
        </div>
      )}
    </div>
  );
};

const isCompactionBoundaryMsg = (m: ChatMessage): boolean =>
  m.senderRole === 'system' &&
  (m.meta?.kind === 'compaction' || m.content.startsWith('[COMPACTION_CHECKPOINT]'));

const isClearBoundaryMsg = (m: ChatMessage): boolean =>
  m.senderRole === 'system' &&
  (m.meta?.kind === 'clear' || m.content.startsWith('[CLEAR_CONTEXT]'));

function deriveDialogueTitle(msg: ChatMessage, folded: ChatMessage[]): string {
  const fromMeta = msg.meta?.title?.trim();
  if (fromMeta) return fromMeta;
  const firstUser = folded.find((m) => m.senderRole === 'user' && m.content.trim());
  if (firstUser) {
    const clean = firstUser.content
      .replace(/^\[(?:От|Передано от|Ответ от|From|Forwarded from|Reply from)[^\]]*\]\s*/, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (clean) return clean.length > 56 ? `${clean.slice(0, 55).trimEnd()}…` : clean;
  }
  return translate('chat.prevDialogue');
}

function foldChatBoundaries(messages: ChatMessage[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  let segment: ChatMessage[] = [];
  for (const m of messages) {
    if (isCompactionBoundaryMsg(m) || isClearBoundaryMsg(m)) {
      const keepFromId = m.meta?.keepFromId;
      let folded = segment;
      let keptTail: ChatMessage[] = [];
      if (keepFromId) {
        const idx = segment.findIndex((x) => x.id === keepFromId);
        if (idx >= 0) {
          folded = segment.slice(0, idx);
          keptTail = segment.slice(idx);
        }
      }
      out.push({ ...m, collapsedMessages: folded });
      segment = keptTail;
    } else {
      segment.push(m);
    }
  }
  if (segment.length > 0) out.push(...segment);
  return out;
}

const CollapsedDialogueSection: React.FC<MessageRowProps> = (props) => {
  const { t, intlLocale } = useI18n();
  const { msg, formulaCopyMode } = props;
  const [open, setOpen] = useState(false);
  const isClear = isClearBoundaryMsg(msg);
  const folded = msg.collapsedMessages ?? [];
  const convoCount = folded.filter((m) => m.senderRole === 'user' || m.senderRole === 'bot').length;
  const title = deriveDialogueTitle(msg, folded);
  const cleanMd = isClear
    ? ''
    : msg.content.replace(/^\[COMPACTION_CHECKPOINT\]\s*/, '').trim();
  const instructions = msg.meta?.instructions?.trim();

  return (
    <div className="my-1">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full cursor-pointer flex items-center gap-3 select-none text-[11.5px] text-zinc-500 hover:text-zinc-800 transition-colors group"
      >
        <span className="h-px flex-1 bg-zinc-200/80 group-hover:bg-zinc-300 transition-colors" />
        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full border border-zinc-200/90 bg-[#FAFAFA] group-hover:bg-zinc-100/80 max-w-[85%] transition-colors">
          <ChevronRight
            className={`w-3 h-3 shrink-0 text-zinc-400 transition-transform ${open ? 'rotate-90' : ''}`}
          />
          <span className="truncate font-medium text-zinc-700">
            {t('chat.dialogueAbout', { title })}
          </span>
          {convoCount > 0 && (
            <span className="text-[10.5px] text-zinc-400 shrink-0 tabular-nums">
              · {convoCount}
            </span>
          )}
          <span className="text-[10.5px] text-zinc-400 shrink-0">
            ({open ? t('chat.collapse') : t('chat.expand')})
          </span>
          {msg.timestamp && (
            <span className="font-mono text-[10px] text-zinc-400 shrink-0 hidden sm:inline">
              {msg.timestamp}
            </span>
          )}
        </span>
        <span className="h-px flex-1 bg-zinc-200/80 group-hover:bg-zinc-300 transition-colors" />
      </button>

      {open && (
        <div className="mt-2.5 rounded-2xl border border-zinc-200/80 bg-[#FAFAFA]/70 px-3.5 py-3.5 space-y-5">
          {folded.length > 0 ? (
            folded.map((inner, idx) => (
              <MessageRow
                key={inner.id || `folded-${idx}`}
                {...props}
                msg={inner}
                isAnswered={true}
              />
            ))
          ) : (
            <div className="text-center text-[11px] text-zinc-400 py-1">
              {isClear ? t('chat.contextCleared') : t('chat.noMessagesInSegment')}
            </div>
          )}

          {instructions && (
            <div className="rounded-lg border border-zinc-200/80 bg-white px-3 py-2 text-[11px] text-zinc-600">
              <span className="font-medium text-zinc-500">{t('chat.compactionInstruction')}</span>
              {instructions}
            </div>
          )}

          {cleanMd && (
            <details className="group/cp pt-1 border-t border-zinc-200/70">
              <summary className="list-none cursor-pointer inline-flex items-center gap-1.5 text-[11px] text-zinc-400 hover:text-zinc-700 select-none">
                <ChevronRight className="w-3 h-3 transition-transform group-open/cp:rotate-90" />
                <span>{t('chat.compactionCheckpoint')}</span>
                {msg.meta?.beforeTokens && msg.meta?.afterTokens ? (
                  <span className="font-mono text-[10px] text-zinc-400">
                    ~{msg.meta.beforeTokens.toLocaleString(intlLocale)} → ~
                    {msg.meta.afterTokens.toLocaleString(intlLocale)} tok
                  </span>
                ) : null}
              </summary>
              <div className="mt-2 rounded-xl border border-zinc-200/80 bg-white px-3.5 py-2.5 text-xs text-zinc-600">
                <MarkdownMessage content={cleanMd} formulaCopyMode={formulaCopyMode} />
              </div>
            </details>
          )}
        </div>
      )}
    </div>
  );
};

const MessageRow: React.FC<MessageRowProps> = React.memo(
  (rowProps) => {
    const { t } = useI18n();
    const {
      msg,
      bot,
      userName,
      isAnswered,
      formulaCopyMode,
      onApproveAction,
      onRejectAction,
      onSubmitSecret,
      onCancelSecret,
      onOpenDocument,
      onOpenBrowserInspector,
      onSendMessage,
    } = rowProps;

    if (msg.senderRole === 'system') {
      if (isCompactionBoundaryMsg(msg) || isClearBoundaryMsg(msg)) {
        return <CollapsedDialogueSection {...rowProps} />;
      }
      return (
        <div className="text-center text-[11px] text-zinc-400 py-1">
          {msg.content}
          {msg.timestamp ? ` · ${msg.timestamp}` : ''}
        </div>
      );
    }

    const roomMentions = [
      ...(bot.kind === 'group'
        ? (bot.members ?? []).map((m) => ({ name: m.name, color: m.avatarColor }))
        : []),
      ...(userName?.trim() ? [{ name: userName.trim(), color: '#FBBF24' }] : []),
    ];

    if (msg.senderRole === 'user') {
      if (msg.meta?.kind === 'delegation_reply') {
        const fromName = msg.meta.fromBotName || msg.senderName || t('inspector.tabBot');
        const cleanReply = msg.content.replace(/^\[(?:Ответ от|Reply from) [^\]]+\]\s*/, '');
        return (
          <div className="flex justify-start">
            <div className="max-w-[88%] rounded-2xl border border-zinc-200/90 bg-[#FAFAFA] px-4 py-2.5">
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-500 mb-1">
                <span>{t('chat.replyFrom', { name: fromName })}</span>
                {msg.timestamp && (
                  <span className="font-mono text-[10px] text-zinc-400 tabular-nums">
                    · {msg.timestamp}
                  </span>
                )}
              </div>
              <MarkdownMessage
                content={cleanReply}
                formulaCopyMode={formulaCopyMode}
                mentions={roomMentions}
              />
            </div>
          </div>
        );
      }
      return (
        <div className="flex justify-end">
          <div className="max-w-[82%] rounded-2xl rounded-br-md bg-[#F2F3F5] px-4 py-2.5">
            <div className="flex items-start gap-1.5">
              {msg.isVoice && (
                <Mic className="w-3.5 h-3.5 shrink-0 text-zinc-400 mt-1" />
              )}
              <MarkdownMessage
                content={msg.content}
                formulaCopyMode={formulaCopyMode}
                isUser={true}
                mentions={roomMentions}
              />
            </div>
            <div className="text-[10px] text-zinc-400 text-right mt-1 tabular-nums">
              {msg.timestamp}
            </div>
          </div>
        </div>
      );
    }

    const matchedMember = bot.members?.find((m) => m.name === msg.senderName);

    return (
      <div className="flex items-start gap-2.5 md:gap-3">
        <div className="hidden md:block mt-0.5 shrink-0">
          <BotAvatar
            shape={matchedMember?.avatarShape ?? bot.avatarShape ?? 'ghost'}
            color={matchedMember?.avatarColor ?? bot.avatarColor ?? '#60A5FA'}
            size={34}
            still={true}
          />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 mb-1 select-none">
            {bot.kind === 'group' && (
              <span
                className="md:hidden w-2 h-2 rounded-full shrink-0"
                style={{ backgroundColor: matchedMember?.avatarColor ?? bot.avatarColor ?? '#60A5FA' }}
              />
            )}
            <span className="text-[13px] font-semibold text-zinc-900">
              {msg.senderName}
            </span>
            <span className="text-[11px] text-zinc-400 tabular-nums">
              {msg.timestamp}
            </span>
            {msg.tokensPerSec ? (
              <span
                title={
                  msg.durationMs
                    ? t('chat.responseTime', { sec: (msg.durationMs / 1000).toFixed(1) })
                    : undefined
                }
                className="text-[10.5px] font-mono text-zinc-400/80 tabular-nums"
              >
                · {msg.tokensPerSec} tok/s
              </span>
            ) : null}
          </div>

          {msg.reasoning &&
            !(msg.segments && msg.segments.some((s) => s.type === 'reasoning')) && (
              <details className="mb-2 group">
                <summary className="list-none cursor-pointer inline-flex items-center gap-1.5 text-[11.5px] text-zinc-400 hover:text-zinc-700 select-none">
                  <ChevronRight className="w-3 h-3 transition-transform group-open:rotate-90" />
                  <span className={msg.isStreaming && !msg.content ? 'vp-shimmer-text font-medium' : ''}>
                    {msg.isStreaming && !msg.content ? t('chat.thinking') : t('chat.reasoning')}
                  </span>
                </summary>
                <div className="mt-1.5 pl-3 border-l-2 border-zinc-200 text-xs text-zinc-500 whitespace-pre-wrap leading-relaxed max-h-64 overflow-y-auto">
                  {msg.reasoning}
                </div>
              </details>
            )}

          {msg.isError ? (
            <div className="rounded-xl border border-red-200 bg-red-50/80 px-3 py-2 text-xs text-red-700 font-mono break-words">
              {msg.content}
            </div>
          ) : msg.segments && msg.segments.length > 0 ? (
            <div className="space-y-2">
              {(() => {
                // Group ALL contiguous non-text segments (reasoning + tool calls) between text blocks
                // so finished turns collapse cleanly into ONE single expandable block even for 300-500 steps
                const grouped: Array<
                  | { kind: 'activity'; items: ActivitySegment[] }
                  | { kind: 'text'; text: string }
                > = [];
                for (const seg of msg.segments) {
                  if (seg.type === 'tool') {
                    const prev = grouped[grouped.length - 1];
                    if (prev && prev.kind === 'activity') {
                      prev.items.push({ type: 'tool', toolCall: seg.toolCall });
                    } else {
                      grouped.push({
                        kind: 'activity',
                        items: [{ type: 'tool', toolCall: seg.toolCall }],
                      });
                    }
                  } else if (seg.type === 'reasoning' && seg.text.trim()) {
                    const prev = grouped[grouped.length - 1];
                    if (prev && prev.kind === 'activity') {
                      prev.items.push({ type: 'reasoning', text: seg.text });
                    } else {
                      grouped.push({
                        kind: 'activity',
                        items: [{ type: 'reasoning', text: seg.text }],
                      });
                    }
                  } else if (seg.type === 'text' && seg.text.trim()) {
                    grouped.push({ kind: 'text', text: seg.text });
                  }
                }
                return grouped.map((item, idx) => {
                  if (item.kind === 'activity') {
                    if (!msg.isStreaming && item.items.length >= 2) {
                      return (
                        <CollapsedActivityGroup
                          key={`act-${idx}`}
                          items={item.items}
                          onOpenBrowserInspector={onOpenBrowserInspector}
                        />
                      );
                    }
                    return (
                      <div key={`alist-${idx}`} className="space-y-1.5">
                        {item.items.map((sub, j) =>
                          sub.type === 'reasoning' ? (
                            <details key={`rsn-${idx}-${j}`} className="group">
                              <summary className="list-none cursor-pointer inline-flex items-center gap-1.5 text-[11.5px] text-zinc-400 hover:text-zinc-700 select-none">
                                <ChevronRight className="w-3 h-3 transition-transform group-open:rotate-90" />
                                <span>{t('chat.reasoning')}</span>
                              </summary>
                              <div className="mt-1 pl-3 border-l-2 border-zinc-200 text-xs text-zinc-500 whitespace-pre-wrap leading-relaxed max-h-64 overflow-y-auto">
                                {sub.text}
                              </div>
                            </details>
                          ) : (
                            <QuietToolRow
                              key={sub.toolCall.id || `tc-${idx}-${j}`}
                              tc={sub.toolCall}
                              onOpenBrowser={
                                sub.toolCall.category === 'browser'
                                  ? onOpenBrowserInspector
                                  : undefined
                              }
                            />
                          )
                        )}
                      </div>
                    );
                  }
                  return (
                    <MarkdownMessage
                      key={`txt-${idx}`}
                      content={item.text}
                      formulaCopyMode={formulaCopyMode}
                      mentions={roomMentions}
                    />
                  );
                });
              })()}
              {msg.isStreaming && (
                <div className="inline-flex items-center gap-2 py-0.5 text-xs text-zinc-500">
                  <span className="w-1.5 h-1.5 rounded-full bg-zinc-400 animate-pulse" />
                  <span className="vp-shimmer-text font-medium">{t('chat.working')}</span>
                </div>
              )}
            </div>
          ) : (
            <>
              {msg.toolCalls && msg.toolCalls.length > 0 && (
                <div className="mb-2">
                  {!msg.isStreaming && msg.toolCalls.length >= 2 ? (
                    <CollapsedActivityGroup
                      items={msg.toolCalls.map((tc) => ({ type: 'tool', toolCall: tc }))}
                      onOpenBrowserInspector={onOpenBrowserInspector}
                    />
                  ) : (
                    <div className="space-y-1">
                      {msg.toolCalls.map((tc) => (
                        <QuietToolRow
                          key={tc.id}
                          tc={tc}
                          onOpenBrowser={
                            tc.category === 'browser'
                              ? onOpenBrowserInspector
                              : undefined
                          }
                        />
                      ))}
                    </div>
                  )}
                </div>
              )}

              {msg.isStreaming && !msg.content ? (
                <div className="inline-flex items-center gap-2 py-1 text-xs text-zinc-500">
                  <span className="w-1.5 h-1.5 rounded-full bg-zinc-400 animate-pulse" />
                  <span className="vp-shimmer-text font-medium">
                    {msg.toolCalls && msg.toolCalls.length > 0 ? t('chat.working') : t('chat.thinking')}
                  </span>
                </div>
              ) : (
                <MarkdownMessage
                  content={msg.content}
                  formulaCopyMode={formulaCopyMode}
                  mentions={roomMentions}
                />
              )}
            </>
          )}

          {msg.blocks && msg.blocks.length > 0 && (
            <InteractiveBlocks
              blocks={msg.blocks}
              isAnswered={isAnswered}
              onOpenBrowser={onOpenBrowserInspector}
              onOpenDocument={onOpenDocument}
              onSendReply={(text) => onSendMessage(bot.id, text, false)}
            />
          )}

          {!msg.isStreaming && (msg.tokensPerSec || msg.durationMs) ? (
            <div className="mt-1.5 text-[10.5px] font-mono text-zinc-400/80 tabular-nums select-none">
              {msg.tokensPerSec ? `${msg.tokensPerSec} tok/s` : ''}
              {msg.tokensPerSec && msg.durationMs ? ' · ' : ''}
              {msg.durationMs ? `${(msg.durationMs / 1000).toFixed(1)}s` : ''}
            </div>
          ) : null}

          {msg.completedPlan && msg.completedPlan.length > 0 && (
            <CompletedPlanCard steps={msg.completedPlan} />
          )}

          {msg.approval && (
            <InlineApproval
              approval={msg.approval}
              onApprove={(edited) => onApproveAction(bot.id, msg.id, edited)}
              onReject={() => onRejectAction(bot.id, msg.id)}
            />
          )}

          {msg.secretRequest && (
            <InlineSecretPrompt
              req={msg.secretRequest}
              onSubmit={(save, vals) => onSubmitSecret(bot.id, msg.id, save, vals)}
              onCancel={() => onCancelSecret(bot.id, msg.id)}
            />
          )}
        </div>
      </div>
    );
  }
);

const WINDOW_SIZE = 2000;

export const ChatPane: React.FC<ChatPaneProps> = ({
  bot,
  userName,
  onMobileBack,
  availableModels,
  reasoningLevels,
  reasoningEffort: controlledReasoningEffort,
  onChangeReasoningEffort,
  inspectorOpen,
  formulaCopyMode,
  annotations,
  onClearAnnotations,
  onRemoveAnnotation,
  onToggleInspector,
  onChangeModel,
  onSendMessage,
  onStopGeneration,
  onApproveAction,
  onRejectAction,
  onSubmitSecret,
  onCancelSecret,
  onUpdateGoal,
  onLoadMoreMessages,
  onOpenDocument,
  onOpenBrowserInspector,
}) => {
  const { t, intlLocale } = useI18n();
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [input, setInput] = useState('');
  const [slashIdx, setSlashIdx] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const SLASH_COMMANDS = useMemo(
    () => [
      {
        cmd: '/goal',
        hint: t('chat.slashGoalHint'),
        desc: t('chat.slashGoalDesc'),
        immediate: false,
      },
      {
        cmd: '/compact',
        hint: t('chat.slashCompactHint'),
        desc: t('chat.slashCompactDesc'),
        immediate: false,
      },
      {
        cmd: '/clear',
        hint: '/clear',
        desc: t('chat.slashClearDesc'),
        immediate: true,
      },
    ],
    [t]
  );

  const slashQuery =
    !slashDismissed && input.startsWith('/') && !input.includes('\n') && !input.includes(' ')
      ? input.toLowerCase()
      : null;

  const matchedSlashCommands = useMemo(() => {
    if (slashQuery === null) return [];
    return SLASH_COMMANDS.filter((c) => c.cmd.startsWith(slashQuery));
  }, [SLASH_COMMANDS, slashQuery]);

  useEffect(() => {
    setSlashIdx(0);
    if (!input.startsWith('/')) setSlashDismissed(false);
  }, [input]);

  const applySlashCommand = (item: (typeof SLASH_COMMANDS)[number]) => {
    if (item.immediate) {
      setInput('');
      setSlashDismissed(false);
      onSendMessage(bot.id, item.cmd, false, reasoningEffort);
    } else {
      setInput(`${item.cmd} `);
      setSlashDismissed(false);
      requestAnimationFrame(() => textareaRef.current?.focus());
    }
  };

  // @mention autocomplete popover for group rooms
  const [mentionIdx, setMentionIdx] = useState(0);
  const [mentionDismissed, setMentionDismissed] = useState(false);

  const mentionMatch = useMemo(() => {
    if (bot.kind !== 'group' || mentionDismissed || matchedSlashCommands.length > 0) return null;
    const m = input.match(/(?:^|\s)@([^\s@]*)$/);
    if (!m) return null;
    const query = m[1].toLowerCase();
    const start = input.length - m[1].length - 1;
    return { query, start };
  }, [bot.kind, input, mentionDismissed, matchedSlashCommands.length]);

  const matchedMentions = useMemo(() => {
    if (!mentionMatch) return [];
    const q = mentionMatch.query;
    const items: {
      key: string;
      insert: string;
      label: string;
      sub: string;
      avatarShape?: BotEntity['avatarShape'];
      avatarColor?: string;
    }[] = [
      ...(bot.members ?? []).map((m) => ({
        key: m.id ?? m.name,
        insert: `@${m.name} `,
        label: `@${m.name}`,
        sub: m.model,
        avatarShape: m.avatarShape,
        avatarColor: m.avatarColor,
      })),
      {
        key: 'everyone',
        insert: '@everyone ',
        label: '@everyone',
        sub: t('chat.everyoneSub'),
      },
    ];
    return items.filter((it) => it.label.slice(1).toLowerCase().includes(q));
  }, [mentionMatch, bot.members, t]);

  useEffect(() => {
    setMentionIdx(0);
    if (!/(?:^|\s)@[^\s@]*$/.test(input)) setMentionDismissed(false);
  }, [input]);

  const applyMention = (item: (typeof matchedMentions)[number]) => {
    if (!mentionMatch) return;
    const next = input.slice(0, mentionMatch.start) + item.insert;
    setInput(next);
    setMentionDismissed(false);
    requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const roomResponderHint = useMemo(() => {
    if (bot.kind !== 'group') return null;
    const dr = bot.defaultResponder;
    if (dr?.kind === 'everyone') return t('chat.roomEveryoneHint');
    if (dr?.kind === 'mentions') return t('chat.roomMentionsHint');
    const lead =
      (dr?.kind === 'member'
        ? bot.members?.find((m) => m.id === dr.botId)
        : bot.members?.[0]) ?? bot.members?.[0];
    return lead ? t('chat.roomLeadHint', { name: lead.name }) : t('chat.roomAddMembersHint');
  }, [bot.kind, bot.defaultResponder, bot.members, t]);
  const [isRecording, setIsRecording] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const voiceBaseInputRef = useRef('');
  const voiceInFlightRef = useRef(false);
  const voiceStoppingRef = useRef(false);
  const [fullWidth, setFullWidth] = useState(false);
  const [localReasoningEffort, setLocalReasoningEffort] = useState<ReasoningLevel>('high');
  const reasoningEffort = controlledReasoningEffort ?? localReasoningEffort;
  const setReasoningEffort = (lvl: ReasoningLevel) => {
    setLocalReasoningEffort(lvl);
    onChangeReasoningEffort?.(lvl);
  };

  useEffect(() => {
    if (
      !controlledReasoningEffort &&
      reasoningLevels.length > 0 &&
      !reasoningLevels.includes(localReasoningEffort)
    ) {
      const preferred: ReasoningLevel[] = ['high', 'medium', 'low', 'none'];
      const fallback = preferred.find((p) => reasoningLevels.includes(p)) ?? reasoningLevels[0];
      setLocalReasoningEffort(fallback);
    }
  }, [controlledReasoningEffort, reasoningLevels, localReasoningEffort]);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [pendingFiles, setPendingFiles] = useState<
    { id: string; file: File; previewUrl: string; isImage: boolean }[]
  >([]);
  const [isUploading, setIsUploading] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const modelPickerRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!modelPickerOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (modelPickerRef.current && !modelPickerRef.current.contains(e.target as Node)) {
        setModelPickerOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setModelPickerOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onKey);
    };
  }, [modelPickerOpen]);

  const reasoningLabel: Record<ReasoningLevel, string> = {
    none: 'Off',
    minimal: 'Min',
    low: 'Low',
    medium: 'Medium',
    high: 'High',
    xhigh: 'XHigh',
    max: 'Max',
  };

  const reasoningShort: Record<ReasoningLevel, string> = {
    none: 'Off',
    minimal: 'Min',
    low: 'Low',
    medium: 'Med',
    high: 'High',
    xhigh: 'XH',
    max: 'Max',
  };

  const allMessages = useMemo(() => foldChatBoundaries(bot.messages), [bot.messages]);

  // Sliding window avoids Chrome's 16.7M px max CSS element height while keeping 60fps
  const [windowStart, setWindowStart] = useState(() =>
    Math.max(0, allMessages.length - WINDOW_SIZE)
  );

  useEffect(() => {
    setWindowStart(Math.max(0, allMessages.length - WINDOW_SIZE));
    setShowScrollBottom(false);
  }, [bot.id, allMessages.length]);

  const visibleMessages = useMemo(
    () => allMessages.slice(windowStart, windowStart + WINDOW_SIZE),
    [allMessages, windowStart]
  );

  const rowVirtualizer = useVirtualizer({
    count: visibleMessages.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 135,
    overscan: 8,
  });

  const wasAtBottomRef = useRef(true);
  const prevClientHeightRef = useRef(0);

  // Auto-scroll to latest message on bot switch or new message
  useEffect(() => {
    wasAtBottomRef.current = true;
    if (visibleMessages.length > 0 && windowStart + WINDOW_SIZE >= allMessages.length) {
      rowVirtualizer.scrollToIndex(visibleMessages.length - 1, {
        align: 'end',
        behavior: 'auto',
      });
    }
  }, [bot.id, allMessages.length]);

  // Pin scroll to bottom whenever the chat container shrinks/grows (e.g. mobile keyboard
  // opens/closes, multiline textarea expands, or window resizes) if the user was at the bottom.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    prevClientHeightRef.current = el.clientHeight;

    const keepBottomPinned = () => {
      const nextH = el.clientHeight;
      const prevH = prevClientHeightRef.current;
      if (nextH === prevH) return;
      prevClientHeightRef.current = nextH;

      if (wasAtBottomRef.current) {
        el.scrollTop = el.scrollHeight;
        requestAnimationFrame(() => {
          if (wasAtBottomRef.current) {
            el.scrollTop = el.scrollHeight;
          }
        });
      }
    };

    const ro = new ResizeObserver(keepBottomPinned);
    ro.observe(el);
    window.visualViewport?.addEventListener('resize', keepBottomPinned);
    return () => {
      ro.disconnect();
      window.visualViewport?.removeEventListener('resize', keepBottomPinned);
    };
  }, []);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    // Ignore scroll events triggered by a container height change (keyboard open/close)
    // before ResizeObserver has re-pinned scrollTop to the bottom.
    if (el.clientHeight !== prevClientHeightRef.current) {
      prevClientHeightRef.current = el.clientHeight;
      if (wasAtBottomRef.current) {
        el.scrollTop = el.scrollHeight;
        return;
      }
    }
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const notAtLatestWindow = windowStart + WINDOW_SIZE < allMessages.length;
    const atBottom = distanceFromBottom < 80 && !notAtLatestWindow;
    wasAtBottomRef.current = atBottom;
    setShowScrollBottom(distanceFromBottom > 120 || notAtLatestWindow);
  };

  const scrollToBottom = () => {
    wasAtBottomRef.current = true;
    const latestStart = Math.max(0, allMessages.length - WINDOW_SIZE);
    if (windowStart !== latestStart) {
      setWindowStart(latestStart);
    }
    requestAnimationFrame(() => {
      const count = Math.min(WINDOW_SIZE, allMessages.length - latestStart);
      if (count > 0) {
        rowVirtualizer.scrollToIndex(count - 1, { align: 'end', behavior: 'smooth' });
      }
      setShowScrollBottom(false);
    });
  };

  const jumpToMessageIndex = (globalIdx: number) => {
    const targetStart = Math.max(
      0,
      Math.min(allMessages.length - WINDOW_SIZE, globalIdx - Math.floor(WINDOW_SIZE / 2))
    );
    setWindowStart(targetStart);
    const localIdx = Math.max(0, Math.min(WINDOW_SIZE - 1, globalIdx - targetStart));
    requestAnimationFrame(() => {
      rowVirtualizer.scrollToIndex(localIdx, { align: 'start', behavior: 'auto' });
    });
  };

  const addFiles = (files: FileList | File[]) => {
    const list = Array.from(files);
    if (list.length === 0) return;
    const next = list.map((file, idx) => {
      const isImage = file.type.startsWith('image/');
      return {
        id: `att-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
        file,
        previewUrl: isImage ? URL.createObjectURL(file) : '',
        isImage,
      };
    });
    setPendingFiles((prev) => [...prev, ...next]);
  };

  const removePendingFile = (id: string) => {
    setPendingFiles((prev) => {
      const target = prev.find((f) => f.id === id);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((f) => f.id !== id);
    });
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(e.clipboardData?.items ?? []);
    const imageFiles: File[] = [];
    for (const item of items) {
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f) imageFiles.push(f);
      }
    }
    if (imageFiles.length > 0) {
      e.preventDefault();
      addFiles(imageFiles);
    }
  };

  const handleSend = async () => {
    if (bot.status === 'working') return;
    const trimmed = input.trim();
    if ((!trimmed && annotations.length === 0 && pendingFiles.length === 0) || isUploading) {
      return;
    }

    const attachmentLines: string[] = [];
    if (pendingFiles.length > 0) {
      setIsUploading(true);
      try {
        for (const pf of pendingFiles) {
          try {
            const uploaded = await api.uploadBotFile(bot.id, pf.file);
            attachmentLines.push(
              uploaded.isImage
                ? `![${uploaded.filename}](${uploaded.url})`
                : `[📎 ${uploaded.filename}](${uploaded.url})`
            );
          } catch {
            // Fallback to inline data URL if upload fails
            const dataUrl = await new Promise<string>((resolve) => {
              const r = new FileReader();
              r.onload = () => resolve(String(r.result || ''));
              r.readAsDataURL(pf.file);
            });
            if (pf.isImage && dataUrl) {
              attachmentLines.push(`![${pf.file.name || 'image.png'}](${dataUrl})`);
            }
          }
          if (pf.previewUrl) URL.revokeObjectURL(pf.previewUrl);
        }
      } finally {
        setIsUploading(false);
        setPendingFiles([]);
      }
    }

    const parts: string[] = [];
    if (attachmentLines.length > 0) parts.push(attachmentLines.join('\n'));
    if (annotations.length > 0) {
      const annBlock = annotations
        .map(
          (a) =>
            `> **${a.docTitle} (${a.location})** — «${a.quote}»\n> ${t('chat.commentPrefix')}: ${a.comment}`
        )
        .join('\n\n');
      parts.push(annBlock);
      onClearAnnotations();
    }
    if (trimmed) parts.push(trimmed);

    const payload = parts.join('\n\n');
    if (!payload) return;

    onSendMessage(bot.id, payload, false, reasoningEffort);
    setInput('');
  };

  const transcribeChunks = async (mime: string, isFinal: boolean) => {
    if (!isFinal && voiceInFlightRef.current) return;
    if (audioChunksRef.current.length === 0) return;
    const blob = new Blob(audioChunksRef.current, { type: mime || 'audio/webm' });
    if (blob.size < 400) return;

    voiceInFlightRef.current = true;
    if (isFinal) setIsTranscribing(true);
    try {
      const ext = blob.type.includes('mp4') ? 'm4a' : blob.type.includes('ogg') ? 'ogg' : 'webm';
      const res = await api.transcribeAudio(blob, `voice.${ext}`);
      if (res.text) {
        const base = voiceBaseInputRef.current.trim();
        setInput(base ? `${base} ${res.text}` : res.text);
      }
    } catch (err) {
      setVoiceError(err instanceof Error ? err.message : t('chat.asrError'));
    } finally {
      voiceInFlightRef.current = false;
      if (isFinal) setIsTranscribing(false);
    }
  };

  const handleVoiceToggle = async () => {
    setVoiceError(null);
    if (!isRecording) {
      if (!navigator.mediaDevices?.getUserMedia) {
        setVoiceError(t('chat.micUnavailable'));
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        mediaStreamRef.current = stream;
        const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
          ? 'audio/webm;codecs=opus'
          : MediaRecorder.isTypeSupported('audio/webm')
          ? 'audio/webm'
          : '';
        voiceBaseInputRef.current = input;
        voiceStoppingRef.current = false;
        audioChunksRef.current = [];

        const startSegment = () => {
          const recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
          const segMime = recorder.mimeType || 'audio/webm';
          let chunkTicks = 0;

          recorder.ondataavailable = (ev) => {
            if (ev.data && ev.data.size > 0) {
              audioChunksRef.current.push(ev.data);
              chunkTicks += 1;
              if (!voiceStoppingRef.current) {
                // Stream partial transcription every ~2.5s while speaking
                void transcribeChunks(segMime, false);
                // Roll over every ~25s (10 ticks) so long dictations stay fast & light
                if (chunkTicks >= 10 && recorder.state === 'recording') {
                  recorder.stop();
                }
              }
            }
          };

          recorder.onstop = async () => {
            await transcribeChunks(segMime, true);
            audioChunksRef.current = [];
            if (!voiceStoppingRef.current && mediaStreamRef.current) {
              // Commit transcribed segment into base and immediately start next slice
              setInput((cur) => {
                voiceBaseInputRef.current = cur;
                return cur;
              });
              startSegment();
            } else {
              mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
              mediaStreamRef.current = null;
              mediaRecorderRef.current = null;
            }
          };

          mediaRecorderRef.current = recorder;
          recorder.start(2500);
        };

        startSegment();
        setIsRecording(true);
      } catch {
        setVoiceError(t('chat.micDenied'));
      }
    } else {
      voiceStoppingRef.current = true;
      setIsRecording(false);
      try {
        if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
          mediaRecorderRef.current.stop();
        } else {
          mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
          mediaStreamRef.current = null;
        }
      } catch {
        // ignore
      }
    }
  };

  const containerClass = fullWidth ? 'w-full max-w-none' : 'max-w-2xl mx-auto';

  return (
    <section className="flex flex-col h-full bg-white min-w-0">
      {/* Minimal Unified Header (Mobile + Desktop) */}
      <header className="h-13 px-3 lg:px-5 border-b border-zinc-200/70 flex items-center justify-between gap-2 lg:gap-3 shrink-0">
        <div className="flex items-center gap-2 lg:gap-2.5 min-w-0">
          {onMobileBack && (
            <button
              type="button"
              onClick={onMobileBack}
              title={t('chat.backToList')}
              className="lg:hidden w-8 h-8 -ml-1 rounded-lg text-zinc-600 hover:text-zinc-900 hover:bg-zinc-100 flex items-center justify-center shrink-0 cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
          )}
          {bot.kind === 'group' ? (
            <GroupAvatarCluster members={bot.members} />
          ) : (
            <BotAvatar
              shape={bot.avatarShape}
              color={bot.avatarColor}
              status={bot.status}
              size={28}
            />
          )}
          <div className="min-w-0 flex items-baseline gap-2">
            <h1 className="text-sm font-semibold text-zinc-900 truncate">
              {bot.name}
            </h1>
            <span className="text-xs text-zinc-400 truncate hidden sm:inline">
              {bot.status === 'working'
                ? t('chat.typing')
                : (bot.pendingDelegations ?? 0) > 0
                ? t('chat.waitingReply', { count: bot.pendingDelegations ?? 0 })
                : bot.kind === 'group'
                ? t('chat.membersCount', { count: bot.members?.length ?? 0 })
                : bot.model}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            onClick={() => setFullWidth((v) => !v)}
            title={fullWidth ? t('chat.compactWidth') : t('chat.fullWidth')}
            className={`hidden lg:flex w-8 h-8 rounded-lg items-center justify-center transition-colors cursor-pointer ${
              fullWidth
                ? 'bg-zinc-100 text-zinc-900'
                : 'text-zinc-400 hover:text-zinc-900 hover:bg-zinc-100'
            }`}
          >
            {fullWidth ? (
              <Minimize2 className="w-3.5 h-3.5" />
            ) : (
              <Maximize2 className="w-3.5 h-3.5" />
            )}
          </button>
          <button
            onClick={onToggleInspector}
            title={bot.kind === 'group' ? t('chat.roomPanel') : t('chat.botPanel')}
            className={`w-8 h-8 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
              inspectorOpen
                ? 'bg-zinc-100 text-zinc-900'
                : 'text-zinc-400 hover:text-zinc-900 hover:bg-zinc-100'
            }`}
          >
            <PanelRight className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Windowed Pagination Bar for huge histories (300k+) */}
      {allMessages.length > WINDOW_SIZE && (
        <div className="px-5 py-1.5 bg-[#FAFAFA] border-b border-zinc-200/70 flex items-center justify-between gap-2 text-[11px] text-zinc-500 shrink-0">
          <span className="font-mono tabular-nums">
            {t('chat.windowOf', {
              from: (windowStart + 1).toLocaleString(intlLocale),
              to: Math.min(windowStart + WINDOW_SIZE, allMessages.length).toLocaleString(intlLocale),
            })}
            <strong className="text-zinc-900">
              {allMessages.length.toLocaleString(intlLocale)}
            </strong>
          </span>
          <div className="flex items-center gap-1.5">
            <button
              onClick={() => jumpToMessageIndex(0)}
              className="px-2 py-0.5 rounded bg-white border border-zinc-200 hover:bg-zinc-100 text-zinc-700 cursor-pointer"
            >
              #1
            </button>
            <button
              onClick={() => jumpToMessageIndex(Math.floor(allMessages.length / 2))}
              className="px-2 py-0.5 rounded bg-white border border-zinc-200 hover:bg-zinc-100 text-zinc-700 cursor-pointer"
            >
              #150k
            </button>
            <button
              onClick={() => jumpToMessageIndex(allMessages.length - 1)}
              className="px-2 py-0.5 rounded bg-white border border-zinc-200 hover:bg-zinc-100 text-zinc-700 cursor-pointer"
            >
              {t('chat.jumpEnd')}
            </button>
          </div>
        </div>
      )}

      {/* Virtualized Message Stream — padding-based flow (zero transform/absolute bugs in Firefox selection) */}
      <div className="relative flex-1 min-h-0 flex flex-col">
        <div
          ref={scrollRef}
          onScroll={handleScroll}
          className="flex-1 overflow-y-auto overscroll-contain [touch-action:pan-y] px-3 lg:px-5 py-4 lg:py-6"
        >
          {bot.hasMoreMessages && onLoadMoreMessages && (
            <div className={`${containerClass} pb-4 flex justify-center`}>
              <button
                type="button"
                disabled={loadingOlder}
                onClick={async () => {
                  setLoadingOlder(true);
                  try {
                    await onLoadMoreMessages(bot.id);
                  } finally {
                    setLoadingOlder(false);
                  }
                }}
                className="px-3 py-1 rounded-full border border-zinc-200 bg-white hover:bg-zinc-50 disabled:opacity-50 text-[11px] text-zinc-600 cursor-pointer transition-colors"
              >
                {loadingOlder ? t('chat.loadingOlder') : t('chat.loadOlder')}
              </button>
            </div>
          )}
          {(() => {
            const virtualItems = rowVirtualizer.getVirtualItems();
            const paddingTop =
              virtualItems.length > 0 ? Math.round(virtualItems[0].start) : 0;
            const paddingBottom =
              virtualItems.length > 0
                ? Math.max(
                    0,
                    Math.round(
                      rowVirtualizer.getTotalSize() -
                        virtualItems[virtualItems.length - 1].end
                    )
                  )
                : 0;

            return (
              <div
                className={containerClass}
                style={{ paddingTop, paddingBottom, overflowAnchor: 'none' }}
              >
                {virtualItems.map((virtualRow) => {
                  const msg = visibleMessages[virtualRow.index];
                  if (!msg) return null;
                  const hasLaterUser = visibleMessages
                    .slice(virtualRow.index + 1)
                    .some((m) => m.senderRole === 'user');
                  return (
                    <div
                      key={msg.id}
                      data-index={virtualRow.index}
                      ref={rowVirtualizer.measureElement}
                      className="pb-6"
                    >
                      <MessageRow
                        msg={msg}
                        bot={bot}
                        userName={userName}
                        isAnswered={hasLaterUser}
                        formulaCopyMode={formulaCopyMode}
                        onApproveAction={onApproveAction}
                        onRejectAction={onRejectAction}
                        onSubmitSecret={onSubmitSecret}
                        onCancelSecret={onCancelSecret}
                        onOpenDocument={onOpenDocument}
                        onOpenBrowserInspector={onOpenBrowserInspector}
                        onSendMessage={onSendMessage}
                      />
                    </div>
                  );
                })}
                {/* Bottom scroll-anchor sentinel: keeps the viewport glued to the latest message on resize */}
                <div className="h-px w-full" style={{ overflowAnchor: 'auto' }} />
              </div>
            );
          })()}
        </div>

        {/* Floating Scroll-to-Bottom Button */}
        {showScrollBottom && (
          <button
            onClick={scrollToBottom}
            title={t('chat.scrollBottom')}
            className="absolute bottom-3 left-1/2 -translate-x-1/2 z-20 w-8 h-8 rounded-full bg-white border border-zinc-200 shadow-md hover:bg-zinc-50 text-zinc-700 hover:text-zinc-900 flex items-center justify-center transition-all cursor-pointer"
          >
            <ArrowDown className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Pending Document Annotations Batch above composer */}
      {annotations.length > 0 && (
        <div className="px-4 pt-1 shrink-0">
          <div
            className={`${containerClass} rounded-xl bg-[#FAFAFA] border border-zinc-200/80 px-3 py-2 text-xs space-y-1.5`}
          >
            <div className="flex items-center justify-between text-[11px] text-zinc-500">
              <span className="font-medium text-zinc-800">
                {t('chat.docComments', { count: annotations.length })}
              </span>
              <button
                type="button"
                onClick={onClearAnnotations}
                className="text-zinc-400 hover:text-zinc-700 cursor-pointer"
              >
                {t('chat.clear')}
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {annotations.map((a) => (
                <span
                  key={a.id}
                  className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-white border border-zinc-200 text-[11px] text-zinc-700 max-w-full"
                >
                  <span className="font-mono text-zinc-400 shrink-0">{a.location}:</span>
                  <span className="truncate max-w-[180px]">{a.comment}</span>
                  <button
                    type="button"
                    onClick={() => onRemoveAnnotation(a.id)}
                    className="text-zinc-400 hover:text-red-600 cursor-pointer shrink-0"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Active Goal, Subagents, or Plan Strip above composer */}
      <ActiveGoalStrip
        goal={bot.goal}
        containerClass={containerClass}
        onUpdateGoal={(g) => onUpdateGoal(bot.id, g)}
      />
      <ActiveSubagentsStrip subagents={bot.subagents} containerClass={containerClass} />
      <ActivePlanStrip plan={bot.plan} containerClass={containerClass} />

      {/* Compact Stacked Composer (Textarea top, Controls bottom) */}
      <div className="px-3 lg:px-4 pb-safe-composer pt-1.5 shrink-0">
        <div
          onDragOver={(e) => {
            e.preventDefault();
            if (!isDragging) setIsDragging(true);
          }}
          onDragLeave={(e) => {
            if (e.currentTarget === e.target) setIsDragging(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragging(false);
            if (e.dataTransfer?.files?.length) {
              addFiles(e.dataTransfer.files);
            }
          }}
          className={`${containerClass} relative rounded-2xl border transition-all ${
            isDragging
              ? 'border-zinc-900 bg-zinc-50 ring-2 ring-zinc-900/10'
              : 'border-zinc-200/90 bg-[#FAFAFA] focus-within:bg-white focus-within:border-zinc-300'
          }`}
        >
          {matchedSlashCommands.length > 0 && (
            <div className="absolute bottom-full left-0 right-0 mb-1.5 rounded-xl bg-white border border-zinc-200 shadow-xl z-30 overflow-hidden py-1">
              <div className="px-3 py-1 text-[10.5px] font-medium text-zinc-400">
                {t('chat.commands')}
              </div>
              {matchedSlashCommands.map((item, i) => {
                const active = i === slashIdx;
                return (
                  <button
                    key={item.cmd}
                    type="button"
                    onMouseEnter={() => setSlashIdx(i)}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      applySlashCommand(item);
                    }}
                    className={`w-full px-3 py-2 text-left flex items-center justify-between gap-3 transition-colors cursor-pointer ${
                      active ? 'bg-zinc-100 text-zinc-900' : 'text-zinc-700 hover:bg-zinc-50'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="font-mono text-xs font-semibold text-zinc-900">
                        {item.cmd}
                      </div>
                      <div className="text-[11px] text-zinc-500 truncate">{item.desc}</div>
                    </div>
                    <span className="font-mono text-[10.5px] text-zinc-400 shrink-0">
                      {item.hint}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
          {matchedMentions.length > 0 && (
            <div className="absolute bottom-full left-0 right-0 mb-1.5 rounded-xl bg-white border border-zinc-200 shadow-xl z-30 overflow-hidden py-1 max-h-56 overflow-y-auto">
              <div className="px-3 py-1 text-[10.5px] font-medium text-zinc-400">
                {t('chat.mentionMember')}
              </div>
              {matchedMentions.map((item, i) => {
                const active = i === mentionIdx;
                return (
                  <button
                    key={item.key}
                    type="button"
                    onMouseEnter={() => setMentionIdx(i)}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      applyMention(item);
                    }}
                    className={`w-full px-3 py-1.5 text-left flex items-center justify-between gap-3 transition-colors cursor-pointer ${
                      active ? 'bg-zinc-100 text-zinc-900' : 'text-zinc-700 hover:bg-zinc-50'
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {item.avatarShape ? (
                        <BotAvatar
                          shape={item.avatarShape}
                          color={item.avatarColor}
                          size={20}
                          still={true}
                        />
                      ) : (
                        <span className="w-5 h-5 rounded-full bg-zinc-200 text-zinc-700 text-[10px] font-bold flex items-center justify-center shrink-0">
                          @
                        </span>
                      )}
                      <span className="font-mono text-xs font-semibold text-zinc-900 truncate">
                        {item.label}
                      </span>
                    </div>
                    <span className="font-mono text-[10.5px] text-zinc-400 truncate max-w-[180px]">
                      {item.sub}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
          {voiceError && (
            <div className="px-3.5 pt-2 text-[11px] text-red-600 flex items-center justify-between gap-2">
              <span className="truncate">{voiceError}</span>
              <button
                type="button"
                onClick={() => setVoiceError(null)}
                className="text-red-400 hover:text-red-700 cursor-pointer shrink-0"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          )}

          {pendingFiles.length > 0 && (
            <div className="px-3 pt-2.5 flex flex-wrap gap-2">
              {pendingFiles.map((pf) => (
                <div
                  key={pf.id}
                  className="relative group rounded-xl border border-zinc-200 bg-white p-1 flex items-center gap-1.5"
                >
                  {pf.isImage && pf.previewUrl ? (
                    <img
                      src={pf.previewUrl}
                      alt={pf.file.name}
                      className="w-14 h-14 object-cover rounded-lg"
                    />
                  ) : (
                    <span className="px-2 py-1 text-[11px] font-mono text-zinc-600 max-w-[140px] truncate">
                      {pf.file.name}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => removePendingFile(pf.id)}
                    title={t('chat.remove')}
                    className="absolute -top-1.5 -right-1.5 w-4 h-4 rounded-full bg-zinc-900 text-white flex items-center justify-center shadow hover:bg-red-600 cursor-pointer"
                  >
                    <X className="w-2.5 h-2.5" />
                  </button>
                </div>
              ))}
            </div>
          )}

          <input
            ref={fileInputRef}
            type="file"
            accept="image/*,.pdf,.txt,.md,.csv,.json"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.length) {
                addFiles(e.target.files);
              }
              e.target.value = '';
            }}
          />

          <textarea
            ref={textareaRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onFocus={() => {
              if (!wasAtBottomRef.current) return;
              const snap = () => {
                const el = scrollRef.current;
                if (el && wasAtBottomRef.current) {
                  el.scrollTop = el.scrollHeight;
                }
              };
              requestAnimationFrame(snap);
              setTimeout(snap, 120);
              setTimeout(snap, 280);
              setTimeout(snap, 450);
            }}
            onPaste={handlePaste}
            onKeyDown={(e) => {
              if (matchedSlashCommands.length > 0) {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setSlashIdx((i) => (i + 1) % matchedSlashCommands.length);
                  return;
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setSlashIdx(
                    (i) => (i - 1 + matchedSlashCommands.length) % matchedSlashCommands.length
                  );
                  return;
                }
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setSlashDismissed(true);
                  return;
                }
                if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
                  e.preventDefault();
                  const chosen = matchedSlashCommands[slashIdx] ?? matchedSlashCommands[0];
                  if (chosen) applySlashCommand(chosen);
                  return;
                }
              }
              if (matchedMentions.length > 0) {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setMentionIdx((i) => (i + 1) % matchedMentions.length);
                  return;
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setMentionIdx(
                    (i) => (i - 1 + matchedMentions.length) % matchedMentions.length
                  );
                  return;
                }
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setMentionDismissed(true);
                  return;
                }
                if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
                  e.preventDefault();
                  const chosen = matchedMentions[mentionIdx] ?? matchedMentions[0];
                  if (chosen) applyMention(chosen);
                  return;
                }
              }
              if (e.key === 'Enter' && !e.shiftKey) {
                if (bot.status === 'working') return;
                e.preventDefault();
                handleSend();
              }
            }}
            rows={2}
            placeholder={
              isRecording
                ? t('chat.recordingVoice')
                : isTranscribing
                ? t('chat.transcribingVoice')
                : t('chat.messagePlaceholder', { name: bot.name })
            }
            className="w-full bg-transparent text-[16px] lg:text-[13.5px] leading-snug text-zinc-900 placeholder:text-zinc-400 resize-none focus:outline-none px-3.5 pt-2.5 pb-1 max-h-36 block"
          />

          <div className="px-2 pb-1.5 flex items-center justify-between gap-2">
            {/* Left: + | Custom Model & Reasoning Popover */}
            <div className="flex items-center gap-1 min-w-0">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                title={t('chat.attachHint')}
                className="w-7 h-7 rounded-lg text-zinc-500 hover:text-zinc-900 hover:bg-zinc-200/60 flex items-center justify-center transition-colors cursor-pointer shrink-0"
              >
                <Plus className="w-4 h-4" />
              </button>

              {bot.kind === 'group' && roomResponderHint && (
                <span className="text-[11px] text-zinc-400 truncate px-1.5 select-none">
                  {roomResponderHint}
                </span>
              )}

              {bot.kind === 'single' && (
                <div ref={modelPickerRef} className="relative min-w-0">
                  <button
                    type="button"
                    onClick={() => setModelPickerOpen((v) => !v)}
                    className={`h-7 px-2 rounded-lg flex items-center gap-1.5 text-xs transition-colors cursor-pointer max-w-full ${
                      modelPickerOpen
                        ? 'bg-zinc-200/70'
                        : 'hover:bg-zinc-200/50'
                    }`}
                  >
                    <span className="font-semibold text-zinc-800 truncate">
                      {bot.model}
                    </span>
                    {reasoningLevels.length > 0 && (
                      <span className="text-zinc-400 font-normal shrink-0">
                        {reasoningLabel[reasoningEffort]}
                      </span>
                    )}
                    <ChevronDown className="w-3 h-3 text-zinc-400 shrink-0" />
                  </button>

                  {modelPickerOpen && (
                    <div className="absolute bottom-full left-0 mb-2 w-72 rounded-xl bg-white border border-zinc-200 shadow-xl z-30 overflow-hidden">
                      {/* Models list */}
                      <div className="p-1.5 max-h-52 overflow-y-auto">
                        <div className="px-2 py-1 text-[10.5px] font-medium text-zinc-400">
                          {t('newBot.model')}
                        </div>
                        {availableModels.map((m) => {
                          const active = m === bot.model;
                          return (
                            <button
                              key={m}
                              type="button"
                              onClick={() => onChangeModel(bot.id, m)}
                              className={`w-full px-2 py-1.5 rounded-lg text-left text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                                active
                                  ? 'bg-zinc-100 text-zinc-900 font-medium'
                                  : 'text-zinc-600 hover:bg-zinc-50 hover:text-zinc-900'
                              }`}
                            >
                              <span className="font-mono text-[11.5px] truncate">{m}</span>
                              {active && (
                                <Check className="w-3.5 h-3.5 text-zinc-900 shrink-0" />
                              )}
                            </button>
                          );
                        })}
                      </div>

                      {/* Reasoning effort segmented control (driven by provider mapper) */}
                      {reasoningLevels.length > 0 && (
                        <div className="p-2 border-t border-zinc-100 bg-[#FAFAFA] space-y-1.5">
                          <div className="px-0.5 text-[10.5px] font-medium text-zinc-400">
                            {t('chat.reasoning')}
                          </div>
                          <div className="flex flex-wrap gap-0.5 bg-zinc-200/60 p-0.5 rounded-lg text-[11px]">
                            {reasoningLevels.map((lvl) => (
                              <button
                                key={lvl}
                                type="button"
                                onClick={() => setReasoningEffort(lvl)}
                                className={`flex-1 min-w-[36px] py-1 px-1 rounded-md transition-colors cursor-pointer ${
                                  reasoningEffort === lvl
                                    ? 'bg-white text-zinc-900 font-medium shadow-2xs'
                                    : 'text-zinc-500 hover:text-zinc-800'
                                }`}
                              >
                                {reasoningShort[lvl]}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Right: Mic | Send */}
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={handleVoiceToggle}
                title={t('chat.voiceWhisper')}
                className={`w-7 h-7 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                  isRecording
                    ? 'bg-red-500 text-white animate-pulse'
                    : 'text-zinc-500 hover:text-zinc-900 hover:bg-zinc-200/60'
                }`}
              >
                {isRecording ? (
                  <MicOff className="w-3.5 h-3.5" />
                ) : (
                  <Mic className="w-3.5 h-3.5" />
                )}
              </button>

              {bot.status === 'working' ? (
                <button
                  type="button"
                  onClick={() => onStopGeneration(bot.id)}
                  title={t('chat.stopGeneration')}
                  className="w-7 h-7 rounded-lg bg-red-600 hover:bg-red-700 text-white flex items-center justify-center transition-colors cursor-pointer"
                >
                  <Square className="w-3 h-3 fill-current" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleSend}
                  disabled={
                    isUploading ||
                    (!input.trim() && annotations.length === 0 && pendingFiles.length === 0)
                  }
                  className="w-7 h-7 rounded-lg bg-zinc-900 hover:bg-zinc-800 disabled:bg-zinc-200 disabled:text-zinc-400 text-white flex items-center justify-center transition-colors cursor-pointer"
                >
                  <ArrowUp className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
