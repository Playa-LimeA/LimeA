import { useEffect, useState } from 'react';
import { accountOrigin, webOrigin } from './site';
import { cast, portraitUrl } from './Cast';

export type Profile = { userId: string; nickname: string };
export type Session = Profile & { email: string; expiresAt: number; hasPassword: boolean };
export type Purpose = 'register' | 'reset';
export type Captcha = { captchaId: string; image: string };
export type Challenge = { challengeId: string; resendAt: number };

export class AccountError extends Error {}

async function request<T>(
  path: string,
  {
    signal,
    body,
    method = body ? 'POST' : 'GET',
  }: {
    signal?: AbortSignal;
    body?: object;
    method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  },
): Promise<T> {
  const timeout = AbortSignal.timeout(16_000);
  const response = await fetch(accountOrigin + '/v1/' + path, {
    method,
    credentials: 'include',
    redirect: 'error',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (response.status === 204) return undefined as T;
  const data = await response.json();
  if (!response.ok) throw new AccountError(data.error);
  return data;
}

async function currentSession(signal: AbortSignal) {
  const session = await request<Session>('me', { signal });
  if (!session.email || !session.expiresAt || !session.userId || !session.nickname)
    throw new AccountError('unavailable');
  return session;
}

export const account = {
  captcha: (signal: AbortSignal) => request<Captcha>('captchas', { signal, body: {} }),
  send: (
    purpose: Purpose,
    email: string,
    captchaId: string,
    captchaAnswer: string,
    signal: AbortSignal,
  ) => request<Challenge>('codes', { signal, body: { purpose, email, captchaId, captchaAnswer } }),
  complete: (
    purpose: Purpose,
    data: { challengeId: string; code: string; password: string; nickname?: string },
    signal: AbortSignal,
  ) =>
    request<Profile>(purpose === 'register' ? 'registrations' : 'password-resets', {
      signal,
      body: data,
    }),
  async login(identifier: string, password: string, signal: AbortSignal) {
    await request<Session>('sessions', { signal, body: { identifier, password } });
    // Confirm that the browser accepted the session cookie before changing the UI.
    return currentSession(signal);
  },
};

const preview =
  import.meta.env.DEV && new URLSearchParams(location.search).get('preview') === 'account';
export const canSignIn = location.origin === webOrigin && !preview;

export function useAccount() {
  const [session, setSession] = useState<Session | null>(null);
  const [checking, setChecking] = useState(canSignIn);
  const [leaving, setLeaving] = useState(false);
  const [logoutError, setLogoutError] = useState(false);

  useEffect(() => {
    if (!canSignIn) return;
    const controller = new AbortController();
    const { signal } = controller;
    currentSession(signal)
      .then((result) => {
        if (!signal.aborted) setSession(result);
      })
      .catch(() => {
        /* Visitors can browse even if the account service is offline. */
      })
      .finally(() => {
        if (!signal.aborted) setChecking(false);
      });
    return () => controller.abort();
  }, []);

  async function logout() {
    if (leaving || !session) return;
    setLeaving(true);
    setLogoutError(false);
    try {
      await request<void>('sessions/current', { method: 'DELETE' });
      setSession(null);
    } catch {
      setLogoutError(true);
    } finally {
      setLeaving(false);
    }
  }

  async function rename(nickname: string) {
    if (!session) return;
    try {
      const updated = await request<{ nickname: string }>('me', {
        method: 'PATCH',
        body: { nickname },
      });
      setSession((current) =>
        current?.userId === session.userId ? { ...current, nickname: updated.nickname } : current,
      );
    } catch (error) {
      if (error instanceof AccountError && error.message === 'unauthorized')
        setSession((current) => (current === session ? null : current));
      throw error;
    }
  }

  const user = preview
    ? { name: '小青柠', avatarUrl: portraitUrl(cast[7]) }
    : session
      ? { name: session.nickname, avatarUrl: portraitUrl(cast[0]) }
      : null;

  return { user, session, checking, setSession, rename, logout, leaving, logoutError };
}

export type AccountState = ReturnType<typeof useAccount>;
