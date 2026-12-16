import React, { useEffect, useMemo, useState } from 'react';
import {
  AGENT_USAGE_BREAKDOWN,
  TOP_MODELS_USAGE,
  generateUsageHistory,
} from '../data/mockData';
import type { DailyUsage } from '../types';
import { api } from '../lib/api';
import { useI18n } from '../lib/i18n';

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

interface WeekColumn {
  weekIndex: number;
  rangeLabel: string;
  days: DailyUsage[];
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  totalTokens: number;
  costUsd: number;
}

export const UsagePanel: React.FC = () => {
  const { t } = useI18n();
  const [granularity, setGranularity] = useState<'daily' | 'weekly'>('daily');
  const [cumulative, setCumulative] = useState(false);
  const [hoveredDayIdx, setHoveredDayIdx] = useState<number | null>(null);
  const [hoveredWeekIdx, setHoveredWeekIdx] = useState<number | null>(null);
  const [liveUsage, setLiveUsage] = useState<{
    days: DailyUsage[];
    agents: { name: string; tokens: number; share: number; kind: 'agent' | 'bg' }[];
    models: { model: string; share: number; cost: number }[];
  } | null>(null);

  useEffect(() => {
    let active = true;
    api
      .getUsage()
      .then((res) => {
        if (!active) return;
        const totalModelTok = Math.max(
          res.models.reduce((acc, m) => acc + m.tokens, 0),
          1
        );
        const totalAgentTok = Math.max(
          res.agents.reduce((acc, a) => acc + a.tokens, 0),
          1
        );
        setLiveUsage({
          days: res.days,
          models: res.models.slice(0, 5).map((m) => ({
            model: m.model,
            share: Math.max(1, Math.round((m.tokens / totalModelTok) * 100)),
            cost: m.costUsd,
          })),
          agents: res.agents.slice(0, 8).map((a) => ({
            name: a.botName,
            tokens: a.tokens,
            share: Math.max(1, Math.round((a.tokens / totalAgentTok) * 100)),
            kind: 'agent',
          })),
        });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const fallbackDays = useMemo(() => generateUsageHistory(), []);
  const rawDays = liveUsage ? liveUsage.days : fallbackDays;
  const topModels = liveUsage ? liveUsage.models : TOP_MODELS_USAGE;
  const agentBreakdown = liveUsage ? liveUsage.agents : AGENT_USAGE_BREAKDOWN;

  // Cumulative daily series
  const dailySeries = useMemo(() => {
    if (!cumulative) {
      return rawDays.map((d) => ({
        ...d,
        totalTokens: d.inputTokens + d.outputTokens,
      }));
    }
    let accIn = 0;
    let accCache = 0;
    let accOut = 0;
    let accCost = 0;
    return rawDays.map((d) => {
      accIn += d.inputTokens;
      accCache += d.cachedTokens;
      accOut += d.outputTokens;
      accCost += d.costUsd;
      return {
        ...d,
        inputTokens: accIn,
        cachedTokens: accCache,
        outputTokens: accOut,
        totalTokens: accIn + accOut,
        costUsd: Number(accCost.toFixed(2)),
      };
    });
  }, [rawDays, cumulative]);

  // Group into 20 weekly columns of 7 days
  const weeks: WeekColumn[] = useMemo(() => {
    const cols: WeekColumn[] = [];
    for (let w = 0; w < Math.ceil(rawDays.length / 7); w++) {
      const slice = rawDays.slice(w * 7, w * 7 + 7);
      const inputTokens = slice.reduce((a, d) => a + d.inputTokens, 0);
      const cachedTokens = slice.reduce((a, d) => a + d.cachedTokens, 0);
      const outputTokens = slice.reduce((a, d) => a + d.outputTokens, 0);
      const costUsd = Number(slice.reduce((a, d) => a + d.costUsd, 0).toFixed(2));
      cols.push({
        weekIndex: w,
        rangeLabel: `${slice[0]?.label ?? ''} – ${slice[slice.length - 1]?.label ?? ''}`,
        days: slice,
        inputTokens,
        cachedTokens,
        outputTokens,
        totalTokens: inputTokens + outputTokens,
        costUsd,
      });
    }
    if (!cumulative) return cols;
    let accIn = 0;
    let accCache = 0;
    let accOut = 0;
    let accCost = 0;
    return cols.map((c) => {
      accIn += c.inputTokens;
      accCache += c.cachedTokens;
      accOut += c.outputTokens;
      accCost += c.costUsd;
      return {
        ...c,
        inputTokens: accIn,
        cachedTokens: accCache,
        outputTokens: accOut,
        totalTokens: accIn + accOut,
        costUsd: Number(accCost.toFixed(2)),
      };
    });
  }, [rawDays, cumulative]);

  const maxDayTotal = useMemo(
    () => Math.max(...dailySeries.map((d) => d.totalTokens), 1),
    [dailySeries]
  );

  const summary = useMemo(() => {
    const totalIn = rawDays.reduce((a, d) => a + d.inputTokens, 0);
    const totalCache = rawDays.reduce((a, d) => a + d.cachedTokens, 0);
    const totalOut = rawDays.reduce((a, d) => a + d.outputTokens, 0);
    const totalCost = rawDays.reduce((a, d) => a + d.costUsd, 0);
    const avgCacheHit = Math.round((totalCache / Math.max(totalIn, 1)) * 100);
    return {
      totalTokens: totalIn + totalOut,
      totalIn,
      totalCache,
      totalOut,
      totalCost,
      avgCacheHit,
    };
  }, [rawDays]);

  const levelColor = (val: number, max: number) => {
    const r = val / max;
    if (r < 0.15) return 'bg-zinc-100';
    if (r < 0.35) return 'bg-emerald-200';
    if (r < 0.6) return 'bg-emerald-400';
    if (r < 0.82) return 'bg-emerald-500';
    return 'bg-emerald-700';
  };

  const activeInspection = useMemo(() => {
    if (granularity === 'weekly' && hoveredWeekIdx !== null) {
      const w = weeks[hoveredWeekIdx];
      if (!w) return null;
      return {
        title: t('usage.weekTitle', {
          range: w.rangeLabel,
          suffix: cumulative ? t('usage.cumulativeSuffix') : '',
        }),
        input: w.inputTokens,
        cached: w.cachedTokens,
        output: w.outputTokens,
        cost: w.costUsd,
      };
    }
    if (granularity === 'daily' && hoveredDayIdx !== null) {
      const d = dailySeries[hoveredDayIdx];
      if (!d) return null;
      return {
        title: `${d.label}${cumulative ? t('usage.cumulativeSuffix') : ''}`,
        input: d.inputTokens,
        cached: d.cachedTokens,
        output: d.outputTokens,
        cost: d.costUsd,
      };
    }
    return null;
  }, [granularity, hoveredDayIdx, hoveredWeekIdx, weeks, dailySeries, cumulative]);

  return (
    <div className="space-y-5">
      {/* Summary KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        <div className="p-3 rounded-xl bg-[#FAFAFA] border border-zinc-200/70">
          <div className="text-[11px] text-zinc-400">{t('usage.tokens20w')}</div>
          <div className="text-base font-semibold text-zinc-900 font-mono mt-0.5">
            {formatTokens(summary.totalTokens)}
          </div>
        </div>
        <div className="p-3 rounded-xl bg-[#FAFAFA] border border-zinc-200/70">
          <div className="text-[11px] text-zinc-400">{t('usage.apiCost')}</div>
          <div className="text-base font-semibold text-zinc-900 font-mono mt-0.5">
            ${summary.totalCost.toFixed(2)}
          </div>
        </div>
        <div className="p-3 rounded-xl bg-[#FAFAFA] border border-zinc-200/70">
          <div className="text-[11px] text-zinc-400">{t('usage.avgCacheHit')}</div>
          <div className="text-base font-semibold text-emerald-700 font-mono mt-0.5">
            {summary.avgCacheHit}%
          </div>
        </div>
        <div className="p-3 rounded-xl bg-[#FAFAFA] border border-zinc-200/70">
          <div className="text-[11px] text-zinc-400">{t('usage.inOut')}</div>
          <div className="text-xs font-semibold text-zinc-900 font-mono mt-1.5">
            {formatTokens(summary.totalIn)} / {formatTokens(summary.totalOut)}
          </div>
        </div>
      </div>

      {/* Heatmap Card */}
      <div className="p-4 rounded-xl border border-zinc-200/80 bg-white space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-xs font-semibold text-zinc-900">
              {t('usage.tokenActivity')}
            </div>
            <div className="text-[11px] text-zinc-400">
              {t('usage.topLoad')}{' '}
              <span className="text-zinc-700 font-medium">
                {topModels[0] ? `${topModels[0].model} (${topModels[0].share}%)` : t('usage.noData')}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {/* Daily / Weekly */}
            <div className="inline-flex rounded-lg bg-zinc-100 p-0.5 text-[11px]">
              <button
                onClick={() => {
                  setGranularity('daily');
                  setHoveredWeekIdx(null);
                }}
                className={`px-2 py-1 rounded-md cursor-pointer transition-colors ${
                  granularity === 'daily'
                    ? 'bg-white text-zinc-900 font-medium shadow-2xs'
                    : 'text-zinc-500 hover:text-zinc-800'
                }`}
              >
                {t('usage.daily')}
              </button>
              <button
                onClick={() => {
                  setGranularity('weekly');
                  setHoveredDayIdx(null);
                }}
                className={`px-2 py-1 rounded-md cursor-pointer transition-colors ${
                  granularity === 'weekly'
                    ? 'bg-white text-zinc-900 font-medium shadow-2xs'
                    : 'text-zinc-500 hover:text-zinc-800'
                }`}
              >
                {t('usage.weekly')}
              </button>
            </div>

            {/* Non-cumulative / Cumulative */}
            <div className="inline-flex rounded-lg bg-zinc-100 p-0.5 text-[11px]">
              <button
                onClick={() => setCumulative(false)}
                className={`px-2 py-1 rounded-md cursor-pointer transition-colors ${
                  !cumulative
                    ? 'bg-white text-zinc-900 font-medium shadow-2xs'
                    : 'text-zinc-500 hover:text-zinc-800'
                }`}
              >
                {t('usage.normal')}
              </button>
              <button
                onClick={() => setCumulative(true)}
                className={`px-2 py-1 rounded-md cursor-pointer transition-colors ${
                  cumulative
                    ? 'bg-white text-zinc-900 font-medium shadow-2xs'
                    : 'text-zinc-500 hover:text-zinc-800'
                }`}
              >
                {t('usage.cumulative')}
              </button>
            </div>
          </div>
        </div>

        {/* GitHub-style Matrix (20 week columns × 7 day rows) */}
        <div
          className="overflow-x-auto pb-1"
          onMouseLeave={() => {
            setHoveredDayIdx(null);
            setHoveredWeekIdx(null);
          }}
        >
          <div className="inline-flex items-start gap-1">
            {/* Weekday labels */}
            <div className="flex flex-col gap-1 pr-1.5 text-[9.5px] font-mono text-zinc-400 pt-0.5 select-none">
              <span className="h-3 leading-3">{t('usage.mon')}</span>
              <span className="h-3 leading-3 opacity-0">{t('usage.tue')}</span>
              <span className="h-3 leading-3">{t('usage.wed')}</span>
              <span className="h-3 leading-3 opacity-0">{t('usage.thu')}</span>
              <span className="h-3 leading-3">{t('usage.fri')}</span>
              <span className="h-3 leading-3 opacity-0">{t('usage.sat')}</span>
              <span className="h-3 leading-3">{t('usage.sun')}</span>
            </div>

            {/* 20 week columns */}
            {weeks.map((week, wIdx) => {
              const isWeekHighlighted =
                granularity === 'weekly' && hoveredWeekIdx === wIdx;
              return (
                <div
                  key={wIdx}
                  onMouseEnter={() => {
                    if (granularity === 'weekly') setHoveredWeekIdx(wIdx);
                  }}
                  className={`flex flex-col gap-1 p-0.5 rounded-md transition-all ${
                    granularity === 'weekly' ? 'cursor-pointer' : ''
                  } ${
                    isWeekHighlighted
                      ? 'bg-emerald-100/80 ring-1 ring-emerald-500'
                      : ''
                  }`}
                >
                  {week.days.map((day, dOffset) => {
                    const globalIdx = wIdx * 7 + dOffset;
                    const item = dailySeries[globalIdx];
                    const isDayHighlighted =
                      granularity === 'daily' && hoveredDayIdx === globalIdx;
                    return (
                      <div
                        key={day.date}
                        onMouseEnter={() => {
                          if (granularity === 'daily') setHoveredDayIdx(globalIdx);
                        }}
                        className={`w-3 h-3 rounded-[3px] transition-transform ${levelColor(
                          item?.totalTokens ?? 0,
                          maxDayTotal
                        )} ${
                          isDayHighlighted
                            ? 'ring-2 ring-zinc-900 scale-115 z-10'
                            : ''
                        }`}
                      />
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>

        {/* Hover Inspector Strip (always stable height, zero layout jump) */}
        <div className="h-9 px-3 rounded-lg bg-[#FAFAFA] border border-zinc-200/70 flex items-center justify-between gap-2 text-[11px]">
          {activeInspection ? (
            <>
              <span className="font-medium text-zinc-900 truncate">
                {activeInspection.title}
              </span>
              <div className="flex items-center gap-3 font-mono shrink-0">
                <span className="text-zinc-600">
                  {t('usage.input')} <strong className="text-zinc-900">{formatTokens(activeInspection.input)}</strong>
                </span>
                <span className="text-emerald-700">
                  {t('usage.cache')} <strong>{formatTokens(activeInspection.cached)}</strong>
                </span>
                <span className="text-zinc-600">
                  {t('usage.output')} <strong className="text-zinc-900">{formatTokens(activeInspection.output)}</strong>
                </span>
                <span className="text-zinc-900 font-semibold">
                  ${activeInspection.cost.toFixed(2)}
                </span>
              </div>
            </>
          ) : (
            <span className="text-zinc-400">
              {granularity === 'weekly'
                ? t('usage.hoverWeekHint')
                : t('usage.hoverDayHint')}
            </span>
          )}
        </div>
      </div>

      {/* Two Columns: Top-5 Models + Agents & Background Tasks */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* Left: Top-5 Models */}
        <div className="p-4 rounded-xl border border-zinc-200/80 bg-white space-y-3">
          <div className="text-xs font-semibold text-zinc-900">{t('usage.top5Models')}</div>
          <div className="space-y-2.5">
            {topModels.length === 0 ? (
              <div className="text-[11px] text-zinc-400">{t('usage.noModelCalls')}</div>
            ) : (
              topModels.map((m) => (
                <div key={m.model} className="space-y-1">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-mono text-zinc-800 truncate pr-2">
                      {m.model}
                    </span>
                    <span className="font-mono text-zinc-500 shrink-0">
                      {m.share}% · ${m.cost.toFixed(2)}
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full bg-zinc-100 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-zinc-900"
                      style={{ width: `${m.share}%` }}
                    />
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Right: Agents & Background Tasks */}
        <div className="p-4 rounded-xl border border-zinc-200/80 bg-white space-y-3">
          <div className="text-xs font-semibold text-zinc-900">
            {t('usage.byAgentsAndBg')}
          </div>
          <div className="space-y-2.5">
            {agentBreakdown.length === 0 ? (
              <div className="text-[11px] text-zinc-400">{t('usage.noAgentData')}</div>
            ) : (
              agentBreakdown.map((a) => (
                <div key={a.name} className="space-y-1">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-zinc-800 truncate pr-2">{a.name}</span>
                    <span className="font-mono text-zinc-500 shrink-0">
                      {formatTokens(a.tokens)} · {a.share}%
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full bg-zinc-100 overflow-hidden">
                    <div
                      className={`h-full rounded-full ${
                        a.kind === 'bg' ? 'bg-amber-500' : 'bg-emerald-600'
                      }`}
                      style={{ width: `${a.share}%` }}
                    />
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
