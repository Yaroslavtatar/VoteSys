import { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { AlertCircle, Check, Copy, ExternalLink, RefreshCw, Send, ShieldCheck } from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { BotAuthStartDTO, PublicConfigDTO, TelegramUser } from '../types';

interface TelegramAuthGateProps {
  config: PublicConfigDTO;
  onAuthenticated: (user: TelegramUser) => void;
}

export function TelegramAuthGate({ config, onAuthenticated }: TelegramAuthGateProps) {
  const [authSession, setAuthSession] = useState<BotAuthStartDTO | null>(null);
  const [starting, setStarting] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const startBotAuth = async () => {
    setError(null);
    setStarting(true);
    try {
      const data = await apiFetch<BotAuthStartDTO>('/api/auth/bot/start', {
        method: 'POST',
      });
      setAuthSession(data);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Не удалось создать запрос входа');
    } finally {
      setStarting(false);
    }
  };

  useEffect(() => {
    if (!authSession) return;

    let cancelled = false;
    const intervalId = window.setInterval(async () => {
      try {
        const res = await apiFetch<{ status: 'pending' | 'confirmed'; user?: TelegramUser }>(
          '/api/auth/bot/poll',
          {
            method: 'POST',
            body: JSON.stringify({
              token: authSession.token,
              clientSecret: authSession.clientSecret,
            }),
          }
        );

        if (!cancelled && res.status === 'confirmed' && res.user) {
          window.clearInterval(intervalId);
          onAuthenticated(res.user);
        }
      } catch (err: unknown) {
        if (!cancelled) {
          window.clearInterval(intervalId);
          setAuthSession(null);
          setError(err instanceof Error ? err.message : 'Время ожидания входа истекло');
        }
      }
    }, 1500);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [authSession, onAuthenticated]);

  const handleCopyCode = async () => {
    if (!authSession) return;
    try {
      await navigator.clipboard.writeText(authSession.code);
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 2000);
    } catch {
      // ignore clipboard error
    }
  };

  return (
    <section className="mx-auto flex min-h-[68vh] max-w-2xl flex-col items-center justify-center px-4 py-8 sm:py-12">
      <motion.div
        initial={{ opacity: 0, y: 18 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
        className="w-full rounded-2xl border border-white/[0.08] bg-[#111520]/90 p-6 sm:p-10 shadow-2xl"
      >
        <div className="mb-5 flex items-center gap-2.5 text-xs font-medium text-sky-300">
          <ShieldCheck className="h-4 w-4 shrink-0" />
          <span>Авторизация через Telegram бота</span>
        </div>

        <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-50 sm:text-4xl [text-wrap:balance]">
          Войдите через Telegram, чтобы перейти к голосованиям
        </h1>

        <p className="mt-3 text-sm leading-relaxed text-slate-400 sm:mt-4 sm:text-base">
          Один аккаунт Telegram — один подтверждённый голос в каждом опросе или фото-галерее. Результаты и проценты открываются сразу после выбора.
        </p>

        <div className="mt-6 border-t border-white/[0.08] pt-6 sm:mt-8 sm:pt-8">
          {!config.telegramBotConfigured ? (
            <div className="rounded-xl border border-amber-400/20 bg-amber-500/10 p-4 text-sm text-amber-200">
              <div className="flex items-start gap-3">
                <Send className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
                <div className="space-y-1.5">
                  <p className="font-medium text-amber-100">Требуется токен Telegram-бота</p>
                  <p className="text-xs leading-relaxed text-amber-200/80">
                    Добавьте <code className="font-mono text-amber-100">TELEGRAM_BOT_TOKEN</code> в настройки секретов проекта — бот автоматически определится и вход заработает.
                  </p>
                </div>
              </div>
            </div>
          ) : !authSession ? (
            <div className="flex flex-col items-stretch gap-3 sm:items-start sm:gap-4">
              <motion.button
                whileTap={{ scale: 0.98 }}
                type="button"
                disabled={starting}
                onClick={() => void startBotAuth()}
                className="inline-flex min-h-[48px] w-full items-center justify-center gap-2.5 rounded-xl bg-sky-500 px-5 py-3 text-sm font-semibold text-slate-950 transition-colors hover:bg-sky-400 disabled:opacity-50 sm:w-auto"
              >
                <Send className="h-4 w-4" />
                <span>{starting ? 'Подготовка входа...' : 'Войти через Telegram бота'}</span>
              </motion.button>
              <p className="text-center text-xs text-slate-500 sm:text-left">
                Бот @{config.telegramBotUsername} · Без виджетов и привязки домена
              </p>
            </div>
          ) : (
            <motion.div
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.25 }}
              className="space-y-4 sm:space-y-5"
            >
              <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:gap-3">
                <motion.a
                  whileTap={{ scale: 0.98 }}
                  href={authSession.deepLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-[48px] w-full items-center justify-center gap-2.5 rounded-xl bg-sky-500 px-5 py-3 text-sm font-semibold text-slate-950 transition-colors hover:bg-sky-400 sm:w-auto"
                >
                  <Send className="h-4 w-4" />
                  <span>Открыть @{authSession.botUsername}</span>
                  <ExternalLink className="h-3.5 w-3.5" />
                </motion.a>

                <button
                  type="button"
                  onClick={() => void startBotAuth()}
                  className="inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-xl border border-white/10 px-3.5 py-2.5 text-xs font-medium text-slate-300 transition-colors hover:bg-white/[0.05] sm:w-auto"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>Обновить код</span>
                </button>
              </div>

              <div className="rounded-xl border border-white/[0.08] bg-[#0A0D14] p-4">
                <p className="text-xs leading-relaxed text-slate-400">
                  Нажмите <span className="font-medium text-slate-200">Start</span> в боте или отправьте ему этот одноразовый код:
                </p>
                <div className="mt-3 flex items-center justify-between gap-3">
                  <span className="font-mono-tabular text-xl font-semibold tracking-widest text-sky-300 sm:text-2xl">
                    {authSession.code}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopyCode()}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs text-slate-200 hover:bg-white/[0.08]"
                  >
                    {copiedCode ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-emerald-400" />
                        <span>Скопировано</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        <span>Копировать</span>
                      </>
                    )}
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-2.5 text-xs text-slate-400">
                <span className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-sky-400 border-t-transparent" />
                <span>Ожидаем подтверждения от @{authSession.botUsername}...</span>
              </div>
            </motion.div>
          )}

          {error && (
            <div className="mt-4 flex items-center gap-2.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
              <AlertCircle className="h-4 w-4 shrink-0 text-rose-300" />
              <span>{error}</span>
            </div>
          )}
        </div>
      </motion.div>
    </section>
  );
}
