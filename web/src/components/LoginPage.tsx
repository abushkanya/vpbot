import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight, Eye, EyeOff, Lock, ShieldCheck, User } from 'lucide-react';
import type { AvatarShape } from '../types';
import { BotAvatar } from './BotAvatar';
import { api } from '../lib/api';
import { SUPPORTED_LOCALES, useI18n } from '../lib/i18n';

interface LoginPageProps {
  onSuccess: () => void;
}

const SQUAD: { shape: AvatarShape; color: string; size: number; delay: string; offsetY: string }[] = [
  { shape: 'cat', color: '#FBBF24', size: 38, delay: '0s', offsetY: 'translate-y-2' },
  { shape: 'brain', color: '#F472B6', size: 44, delay: '0.35s', offsetY: 'translate-y-0.5' },
  { shape: 'ghost', color: '#60A5FA', size: 58, delay: '0.15s', offsetY: '-translate-y-1.5' },
  { shape: 'rocket', color: '#34D399', size: 44, delay: '0.5s', offsetY: 'translate-y-0.5' },
  { shape: 'witch-hat', color: '#A78BFA', size: 38, delay: '0.25s', offsetY: 'translate-y-2' },
];

export const LoginPage: React.FC<LoginPageProps> = ({ onSuccess }) => {
  const { locale, setLocale, t } = useI18n();
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [passwordFocused, setPasswordFocused] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shake, setShake] = useState(false);
  const [unlocked, setUnlocked] = useState(false);
  const [spotlight, setSpotlight] = useState({ x: 50, y: 35 });

  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Subtle interactive particle constellation background
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let width = (canvas.width = window.innerWidth);
    let height = (canvas.height = window.innerHeight);
    const pointer = { x: width / 2, y: height / 3, active: false };

    const count = Math.min(48, Math.max(22, Math.floor((width * height) / 28000)));
    const nodes = Array.from({ length: count }, () => ({
      x: Math.random() * width,
      y: Math.random() * height,
      vx: (Math.random() - 0.5) * 0.35,
      vy: (Math.random() - 0.5) * 0.35,
      r: 1.2 + Math.random() * 1.4,
    }));

    const onResize = () => {
      width = canvas.width = window.innerWidth;
      height = canvas.height = window.innerHeight;
    };
    const onMove = (e: MouseEvent) => {
      pointer.x = e.clientX;
      pointer.y = e.clientY;
      pointer.active = true;
      setSpotlight({
        x: Math.round((e.clientX / Math.max(1, width)) * 100),
        y: Math.round((e.clientY / Math.max(1, height)) * 100),
      });
    };
    window.addEventListener('resize', onResize);
    window.addEventListener('mousemove', onMove, { passive: true });

    const draw = () => {
      ctx.clearRect(0, 0, width, height);
      const isDark = document.documentElement.classList.contains('dark');
      const dotColor = isDark ? 'rgba(148, 163, 184, 0.35)' : 'rgba(113, 113, 122, 0.25)';
      const lineBase = isDark ? [96, 165, 250] : [63, 63, 70];

      for (const n of nodes) {
        n.x += n.vx;
        n.y += n.vy;
        if (n.x < 0 || n.x > width) n.vx *= -1;
        if (n.y < 0 || n.y > height) n.vy *= -1;
      }

      for (let i = 0; i < nodes.length; i++) {
        const a = nodes[i];
        for (let j = i + 1; j < nodes.length; j++) {
          const b = nodes[j];
          const dx = a.x - b.x;
          const dy = a.y - b.y;
          const dist = Math.hypot(dx, dy);
          if (dist < 140) {
            const alpha = (1 - dist / 140) * (isDark ? 0.14 : 0.09);
            ctx.strokeStyle = `rgba(${lineBase[0]}, ${lineBase[1]}, ${lineBase[2]}, ${alpha.toFixed(3)})`;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();
          }
        }
        if (pointer.active) {
          const dx = a.x - pointer.x;
          const dy = a.y - pointer.y;
          const dist = Math.hypot(dx, dy);
          if (dist < 170) {
            const alpha = (1 - dist / 170) * (isDark ? 0.28 : 0.18);
            ctx.strokeStyle = `rgba(96, 165, 250, ${alpha.toFixed(3)})`;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(pointer.x, pointer.y);
            ctx.stroke();
          }
        }
        ctx.fillStyle = dotColor;
        ctx.beginPath();
        ctx.arc(a.x, a.y, a.r, 0, Math.PI * 2);
        ctx.fill();
      }
      rafId = requestAnimationFrame(draw);
    };
    rafId = requestAnimationFrame(draw);

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('mousemove', onMove);
    };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await api.login(username.trim(), password);
      setUnlocked(true);
      setTimeout(() => onSuccess(), 420);
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('login.errorGeneric');
      if (msg.includes('429')) {
        setError(t('login.errorRateLimit'));
      } else {
        setError(t('login.errorInvalid'));
      }
      setShake(true);
      setTimeout(() => setShake(false), 450);
    } finally {
      setSubmitting(false);
    }
  };

  // When typing a hidden password, mascots politely look away (privacy mode)
  const privacyMode = passwordFocused && !showPassword;

  return (
    <div className="relative h-full w-full overflow-y-auto overscroll-contain bg-[#FBFBFB] flex items-center justify-center p-4 select-none">
      {/* Interactive constellation canvas */}
      <canvas
        ref={canvasRef}
        className="pointer-events-none fixed inset-0 w-full h-full"
      />

      {/* Pointer-following soft ambient glow */}
      <div
        className="pointer-events-none fixed inset-0 transition-opacity duration-500"
        style={{
          background: `radial-gradient(520px circle at ${spotlight.x}% ${spotlight.y}%, rgba(96, 165, 250, 0.11), transparent 65%)`,
        }}
      />

      {/* Language switcher */}
      <div className="fixed top-4 right-4 z-20 flex items-center gap-1 rounded-lg border border-zinc-200/80 bg-white/80 backdrop-blur-xs p-0.5 text-[11px]">
        {SUPPORTED_LOCALES.map((loc) => (
          <button
            key={loc.id}
            type="button"
            onClick={() => setLocale(loc.id)}
            className={`px-2 py-0.5 rounded-md font-medium transition-colors cursor-pointer ${
              locale === loc.id
                ? 'bg-zinc-900 text-white'
                : 'text-zinc-500 hover:text-zinc-900'
            }`}
          >
            {loc.id.toUpperCase()}
          </button>
        ))}
      </div>

      <div
        className={`relative z-10 w-full max-w-[380px] transition-all duration-400 ${
          unlocked ? 'scale-95 opacity-0' : 'scale-100 opacity-100'
        } ${shake ? 'vp-login-shake' : ''}`}
      >
        {/* Interactive Mascot Squad */}
        <div className="flex flex-col items-center mb-5">
          <div className="relative flex items-end justify-center gap-2.5 h-18">
            {SQUAD.map((m, idx) => (
              <div
                key={idx}
                className={`transition-all duration-300 ${m.offsetY} ${
                  privacyMode ? 'scale-90 opacity-75 -translate-y-0.5' : ''
                } ${unlocked ? '-translate-y-4 scale-110' : ''}`}
                style={{
                  animation: `vp-float 3.2s ease-in-out ${m.delay} infinite`,
                }}
              >
                <BotAvatar
                  shape={m.shape}
                  color={m.color}
                  size={m.size}
                  followPointer={!privacyMode}
                  still={privacyMode}
                />
              </div>
            ))}
          </div>

          <div className="mt-2 inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border border-zinc-200/80 bg-white/80 backdrop-blur-xs text-[10.5px] font-mono text-zinc-500">
            <span
              className={`w-1.5 h-1.5 rounded-full transition-colors ${
                unlocked
                  ? 'bg-emerald-500'
                  : privacyMode
                  ? 'bg-amber-400'
                  : 'bg-blue-500 animate-pulse'
              }`}
            />
            {unlocked
              ? t('login.statusUnlocked')
              : privacyMode
              ? t('login.statusPrivacy')
              : 'vpbot · agent os'}
          </div>
        </div>

        {/* Auth Card */}
        <div className="rounded-xl border border-zinc-200/90 bg-white/90 backdrop-blur-md shadow-xl p-6 space-y-5">
          <div className="space-y-1 text-center">
            <h1 className="text-lg font-semibold tracking-tight text-zinc-900">
              {t('login.title')}
            </h1>
            <p className="text-xs text-zinc-500">
              {t('login.subtitle')}
            </p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-3.5">
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-zinc-500 block">
                {t('login.username')}
              </label>
              <div className="relative">
                <User className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  autoComplete="username"
                  autoFocus
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="admin"
                  className="w-full pl-9 pr-3 py-2 rounded-lg border border-zinc-200 bg-white text-sm text-zinc-900 placeholder:text-zinc-400 focus:outline-none focus:border-zinc-400 transition-colors"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-[11px] font-medium text-zinc-500 block">
                {t('login.password')}
              </label>
              <div className="relative">
                <Lock className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  value={password}
                  onFocus={() => setPasswordFocused(true)}
                  onBlur={() => setPasswordFocused(false)}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••••••"
                  className="w-full pl-9 pr-9 py-2 rounded-lg border border-zinc-200 bg-white text-sm text-zinc-900 placeholder:text-zinc-400 focus:outline-none focus:border-zinc-400 transition-colors"
                />
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={() => setShowPassword((v) => !v)}
                  title={showPassword ? t('login.hidePassword') : t('login.showPassword')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-zinc-400 hover:text-zinc-700 cursor-pointer"
                >
                  {showPassword ? (
                    <EyeOff className="w-3.5 h-3.5" />
                  ) : (
                    <Eye className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>
            </div>

            {error && (
              <div className="px-3 py-2 rounded-lg border border-red-200 bg-red-50 text-xs text-red-600 font-medium">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting || !username.trim() || !password}
              className="w-full py-2.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 disabled:opacity-40 text-white text-xs font-semibold flex items-center justify-center gap-2 transition-all cursor-pointer"
            >
              {unlocked ? (
                <>
                  <ShieldCheck className="w-4 h-4 text-emerald-400" />
                  {t('login.unlocked')}
                </>
              ) : submitting ? (
                t('login.submitting')
              ) : (
                <>
                  {t('login.submit')}
                  <ArrowRight className="w-3.5 h-3.5" />
                </>
              )}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
};
