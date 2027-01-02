import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import {
  account,
  AccountError,
  canSignIn,
  type Captcha,
  type Challenge,
  type Session,
  type Profile,
  type AccountState,
  type Purpose,
} from './account';
import { cast, portraitUrl } from './Cast';
import { loginReturn, loginUrl, type AuthPage } from './site';
import town from './assets/home/town.webp';
import letter from './assets/features/love-letter.svg';
import star from './assets/shooting-star.svg';
import spark from './assets/home/twinkles.svg';
import './login-page.css';

const minPasswordLength = 8;
const maxPasswordLength = 128;
const passwordLengthHint = `${minPasswordLength} 至 ${maxPasswordLength} 个字符`;

const messages: Record<string, string> = {
  captcha_invalid: '图形验证码有误或已过期，请输入新图中的字符。',
  code_invalid: '邮箱验证码有误或已失效，请核对最新的验证码。',
  invalid_request: '请检查账号格式和填写的内容。',
  invalid_credentials: '账号或密码不正确。还没设置密码？请点「忘记密码」通过邮箱设置。',
  already_registered: '这个邮箱已经注册过了，请直接登录或找回密码。',
  not_registered: '这个邮箱还没有注册，请先注册账号。',
  unauthorized: '无法确认登录状态，请允许本站使用 Cookie 后重试。',
  invalid_origin: '请从 LimeA 官网登录。',
  rate_limited: '操作太频繁，请稍后再试。',
  mail_failed: '邮件发送失败，请稍后再试。',
  unavailable: '账号服务暂时不可用，请稍后再试。',
};

function explain(error: unknown) {
  const message = error instanceof AccountError ? messages[error.message] : undefined;
  return message ?? '暂时连不上账号服务，请检查网络后重试。';
}

function useCountdown(until: number) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    setNow(Date.now());
    if (until <= Date.now()) return;
    const timer = window.setInterval(() => {
      setNow(Date.now());
      if (Date.now() >= until) window.clearInterval(timer);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [until]);
  return Math.max(0, Math.ceil((until - now) / 1000));
}

function PasswordField({
  create,
  value,
  change,
  busy,
}: {
  create?: boolean;
  value: string;
  change: (password: string) => void;
  busy: boolean;
}) {
  const [shown, setShown] = useState(false);
  return (
    <div className="password-field">
      <input
        id="login-password"
        type={shown ? 'text' : 'password'}
        required
        autoComplete={create ? 'new-password' : 'current-password'}
        maxLength={256}
        placeholder={create ? passwordLengthHint : '请输入密码'}
        readOnly={busy}
        value={value}
        onChange={(event) => change(event.target.value)}
      />
      <button
        type="button"
        aria-label={shown ? '隐藏密码' : '显示密码'}
        onClick={() => setShown(!shown)}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M2 12C7 3 17 3 22 12C17 21 7 21 2 12Z" />
          <circle cx="12" cy="12" r="3" />
          {shown && <path d="M3 3L21 21" />}
        </svg>
      </button>
    </div>
  );
}

function authLink(page: AuthPage) {
  return loginUrl(loginReturn().slice(1), page);
}

function LoginForm({
  identifier,
  setIdentifier,
  onLogin,
}: {
  identifier: string;
  setIdentifier: (id: string) => void;
  onLogin: (session: Session) => void;
}) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [retryAt, setRetryAt] = useState(0);
  const retry = useCountdown(retryAt);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || retry) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError('');
    try {
      const session = await account.login(identifier.trim(), password, controller.signal);
      if (!controller.signal.aborted) onLogin(session);
    } catch (cause) {
      if (controller.signal.aborted) return;
      setError(explain(cause));
      if (cause instanceof AccountError && cause.message === 'rate_limited')
        setRetryAt(Date.now() + 60000);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="login-form"
      onSubmit={submit}
      onInput={() => {
        if (error && !retry) setError('');
      }}
    >
      <h1>
        登录 <span className="wordmark">LimeA</span>
        <img src={spark} alt="" />
      </h1>
      <label htmlFor="login-identifier">ID 或邮箱</label>
      <input
        id="login-identifier"
        autoComplete="username"
        autoCapitalize="none"
        spellCheck={false}
        maxLength={254}
        required
        placeholder="8 位数字 ID 或注册邮箱"
        readOnly={busy}
        value={identifier}
        onChange={(event) => setIdentifier(event.target.value)}
      />
      <div className="password-label">
        <label htmlFor="login-password">密码</label>
        <a href={authLink('reset')}>忘记密码？</a>
      </div>
      <PasswordField value={password} change={setPassword} busy={busy} />
      {error && (
        <p className="login-error" role="alert">
          {error}
        </p>
      )}
      <button
        type="submit"
        className="login-submit"
        disabled={busy || !!retry || !identifier.trim() || !password}
      >
        {busy ? '正在登录…' : retry ? retry + ' 秒后重试' : '登录'}
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 12h16m-6-6 6 6-6 6" />
        </svg>
      </button>
      <p className="login-switch">
        还没有账号？ <a href={authLink('register')}>注册账号</a>
      </p>
    </form>
  );
}

function Receipt({ profile, purpose }: { profile: Profile; purpose: Purpose }) {
  const [label, setLabel] = useState('复制 ID');
  return (
    <div className="login-form login-receipt">
      <h1>
        {purpose === 'register' ? '注册成功' : '密码已重设'}
        <img src={spark} alt="" />
      </h1>
      <p className="login-hint">{profile.nickname}，你的 LimeA ID 是</p>
      <div className="receipt-id">
        <strong>{profile.userId}</strong>
        <button
          type="button"
          aria-live="polite"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(profile.userId);
              setLabel('已复制');
            } catch {
              setLabel('请手动复制');
            }
          }}
        >
          {label}
        </button>
      </div>
      <p className="login-hint">记下这串数字，以后可以用它或邮箱登录。修改昵称不会改变 ID。</p>
      <a className="login-submit" href={authLink('login')}>
        用这个 ID 登录 →
      </a>
    </div>
  );
}

function EmailForm({
  purpose,
  initialEmail,
  signedIn,
  complete,
}: {
  purpose: Purpose;
  initialEmail: string;
  signedIn: boolean;
  complete: (profile: Profile) => void;
}) {
  const register = purpose === 'register';
  const [email, setEmail] = useState(initialEmail);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [nickname, setNickname] = useState('');
  const [password, setPassword] = useState('');
  const [captcha, setCaptcha] = useState<Captcha | null>(null);
  const [answer, setAnswer] = useState('');
  const [sent, setSent] = useState<(Challenge & { email: string }) | null>(null);
  const [editing, setEditing] = useState(true);
  const challenge = editing ? null : sent;
  const sameEmail = sent?.email === email.trim().toLowerCase();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [retryAt, setRetryAt] = useState(0);
  const retry = useCountdown(retryAt);
  const cooldown = useCountdown(sent?.resendAt ?? 0);
  const delay = retry || (editing && sameEmail ? cooldown : 0);
  const pending = useRef<AbortController | null>(null);
  const emailField = useRef<HTMLInputElement>(null);
  const answerField = useRef<HTMLInputElement>(null);
  const codeField = useRef<HTMLInputElement>(null);

  const fail = useCallback((cause: unknown) => {
    setError(explain(cause));
    if (cause instanceof AccountError && ['rate_limited', 'mail_failed'].includes(cause.message)) {
      setRetryAt(Date.now() + 60_000);
    }
  }, []);

  const refresh = useCallback(async () => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setLoading(true);
    setCaptcha(null);
    setAnswer('');
    try {
      const next = await account.captcha(controller.signal);
      if (!controller.signal.aborted) setCaptcha(next);
    } catch (cause) {
      if (!controller.signal.aborted) fail(cause);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [fail]);

  useEffect(() => {
    // StrictMode may mount twice. Only request a one-use image for the active form.
    const start = window.setTimeout(refresh, 0);
    return () => {
      window.clearTimeout(start);
      pending.current?.abort();
    };
  }, [refresh]);

  function changeEmail(edit: boolean) {
    setEditing(true);
    setCode('');
    setPassword('');
    setError('');
    void refresh();
    requestAnimationFrame(() => (edit ? emailField : answerField).current?.focus());
  }

  function enterCode() {
    pending.current?.abort();
    setEditing(false);
    setCaptcha(null);
    setAnswer('');
    setError('');
    requestAnimationFrame(() => codeField.current?.focus());
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || delay || (!challenge && !captcha)) return;
    const controller = new AbortController();
    pending.current = controller;
    const { signal } = controller;
    setBusy(true);
    setError('');
    try {
      if (challenge) {
        const length = [...password].length;
        if (length < minPasswordLength || length > maxPasswordLength || !password.trim()) {
          setError(`密码需要 ${passwordLengthHint}，不能全是空格。`);
          return;
        }
        if ([...nickname.trim()].length > 24) {
          setError('昵称最多 24 个字符。');
          return;
        }
        const result = await account.complete(
          purpose,
          {
            challengeId: challenge.challengeId,
            code,
            password,
            ...(register && nickname.trim() ? { nickname: nickname.trim() } : {}),
          },
          signal,
        );
        if (!signal.aborted) {
          setCode('');
          setPassword('');
          setProfile(result);
          complete(result);
        }
      } else if (captcha) {
        const next = await account.send(
          purpose,
          email.trim(),
          captcha.captchaId,
          answer.trim(),
          signal,
        );
        if (signal.aborted) return;
        const address = email.trim().toLowerCase();
        setEmail(address);
        setSent({ ...next, email: address });
        enterCode();
      }
    } catch (cause) {
      if (signal.aborted) return;
      fail(cause);
      if (challenge) {
        codeField.current?.select();
      } else {
        // Even a timed-out request may have consumed this challenge.
        setCaptcha(null);
        setAnswer('');
        if (!(cause instanceof AccountError && cause.message === 'rate_limited')) void refresh();
        answerField.current?.focus();
      }
    } finally {
      setBusy(false);
    }
  }

  if (profile) return <Receipt profile={profile} purpose={purpose} />;
  return (
    <form
      className={'login-form' + (challenge ? ' login-verify' : '')}
      onSubmit={submit}
      onInput={() => {
        if (error && !delay && (challenge || captcha)) setError('');
      }}
    >
      {challenge ? (
        <>
          <h1>
            {register ? '完成注册' : '设置新密码'} <img src={letter} alt="" />
          </h1>
          <p className="login-hint">
            {import.meta.env.DEV
              ? '本地预览请在账号服务终端查看验证码。'
              : '验证码已发往以下邮箱，10 分钟内有效。'}
          </p>
          <div className="login-recipient">
            <span>{email}</span>
            {!signedIn && (
              <button type="button" disabled={busy || !!retry} onClick={() => changeEmail(true)}>
                修改邮箱
              </button>
            )}
          </div>
          <div className="password-label">
            <label htmlFor="email-code">邮箱验证码</label>
            <button
              className="login-resend"
              type="button"
              disabled={busy || !!cooldown || !!retry}
              onClick={() => changeEmail(false)}
            >
              {cooldown ? cooldown + ' 秒后重新获取' : '重新获取验证码'}
            </button>
          </div>
          <input
            id="email-code"
            ref={codeField}
            required
            autoComplete="one-time-code"
            inputMode="numeric"
            maxLength={6}
            placeholder="6 位数字"
            value={code}
            readOnly={busy}
            onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
          />
          {register && (
            <>
              <label htmlFor="new-nickname">
                昵称 <small>选填，之后随时可改</small>
              </label>
              <input
                id="new-nickname"
                autoComplete="nickname"
                maxLength={48}
                placeholder="给自己起个名字"
                readOnly={busy}
                value={nickname}
                onChange={(event) => setNickname(event.target.value)}
              />
            </>
          )}
          <input type="hidden" autoComplete="username" value={email} />
          <label htmlFor="login-password">{register ? '设置密码' : '新密码'}</label>
          <PasswordField create value={password} change={setPassword} busy={busy} />
        </>
      ) : (
        <>
          <h1>
            {register ? '注册账号' : signedIn ? '设置密码' : '找回密码'} <img src={letter} alt="" />
          </h1>
          <p className="login-hint">
            {register
              ? '验证邮箱并设置密码后，你会获得一个固定的 8 位 ID。'
              : '用注册邮箱验证身份。老账号首次设置密码也从这里开始。'}
          </p>
          <label htmlFor="login-email">邮箱地址</label>
          <input
            id="login-email"
            ref={emailField}
            type="email"
            required
            autoComplete="email"
            maxLength={254}
            placeholder="你的常用邮箱"
            value={email}
            readOnly={busy || signedIn}
            onChange={(event) => setEmail(event.target.value)}
          />
          <label htmlFor="image-code">图形验证码</label>
          <div className="login-captcha">
            <input
              id="image-code"
              ref={answerField}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              required
              placeholder="图中 5 位字符"
              maxLength={5}
              value={answer}
              readOnly={busy}
              onChange={(event) => setAnswer(event.target.value.replace(/\s/g, ''))}
            />
            <button
              type="button"
              aria-label="换一张图形验证码"
              title="点击换一张"
              disabled={busy || loading || !!retry}
              onClick={() => {
                setError('');
                void refresh();
              }}
            >
              {captcha ? (
                <img
                  alt="图形验证码"
                  src={'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(captcha.image)}
                  onError={() => {
                    setCaptcha(null);
                    setError('图片加载失败，请换一张。');
                  }}
                />
              ) : loading ? (
                '加载中…'
              ) : (
                '重新加载'
              )}
            </button>
          </div>
          <p className="login-tip">不区分大小写，点击图片可换一张</p>
        </>
      )}
      {error && (
        <p className="login-error" role="alert">
          {error}
        </p>
      )}
      <button
        type="submit"
        className="login-submit"
        disabled={
          busy ||
          !!delay ||
          (challenge
            ? code.length !== 6 || !password
            : !captcha || !email.trim() || answer.length !== 5)
        }
      >
        {busy
          ? challenge
            ? '正在保存…'
            : '正在发送…'
          : delay
            ? delay + ' 秒后重试'
            : challenge
              ? register
                ? '完成注册'
                : '确认重设密码'
              : '获取邮箱验证码'}
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 12h16m-6-6 6 6-6 6" />
        </svg>
      </button>
      {editing && sameEmail && (
        <button className="login-resend" type="button" disabled={busy} onClick={enterCode}>
          使用已收到的验证码
        </button>
      )}
      {!signedIn && (
        <p className="login-switch">
          <a href={authLink('login')}>返回登录</a>
          <span aria-hidden="true"> · </span>
          <a href={authLink(register ? 'reset' : 'register')}>
            {register ? '找回密码' : '注册账号'}
          </a>
        </p>
      )}
    </form>
  );
}

export function LoginPage({ page, state }: { page: AuthPage; state: AccountState }) {
  const [identifier, setIdentifier] = useState('');
  const back = loginReturn();
  const checking = state.checking || (page !== 'reset' && !!state.user);
  const title = page === 'register' ? '注册账号' : page === 'reset' ? '设置密码' : '登录';
  useLayoutEffect(() => {
    const previous = document.title;
    document.title = title + ' · LimeA';
    return () => {
      document.title = previous;
    };
  }, [title]);
  return (
    <div className="home login-page" id={page} tabIndex={-1}>
      <header className="site-header">
        <div className="nav-row">
          <a className="brand" href="#home" aria-label="LimeA 首页">
            <img src={portraitUrl(cast[0])} alt="" />
            <span className="wordmark">LimeA</span>
          </a>
          <a className="login-back" href={back}>
            <span aria-hidden="true">←</span>{' '}
            {back.startsWith('#products') ? '返回小铺' : '返回官网'}
          </a>
        </div>
      </header>
      <main>
        <div className="login-mail">
          <div className="login-paper">
            <div className="login-scenery" aria-hidden="true">
              <div className="login-photo">
                <img src={town} alt="" />
                <p>小镇见，等你一起出发！</p>
                <img className="login-letter" src={letter} alt="" />
                <img className="login-star" src={star} alt="" />
              </div>
            </div>
            {checking ? (
              <p className="login-form" role="status">
                正在确认登录状态…
              </p>
            ) : canSignIn ? (
              page === 'login' ? (
                <LoginForm
                  identifier={identifier}
                  setIdentifier={setIdentifier}
                  onLogin={state.setSession}
                />
              ) : (
                <EmailForm
                  key={page}
                  purpose={page}
                  signedIn={!!state.session}
                  initialEmail={
                    state.session?.email ?? (identifier.includes('@') ? identifier : '')
                  }
                  complete={(result) => {
                    if (page === 'reset') state.setSession(null);
                    setIdentifier(result.userId);
                  }}
                />
              )
            ) : (
              <div className="login-form">
                <h1>登录 LimeA</h1>
                <p className="login-hint">
                  请从{import.meta.env.DEV ? '本地官网' : '官网'}打开登录页。
                </p>
                <a className="login-submit" href={authLink(page)}>
                  前往登录 →
                </a>
              </div>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
