import { useEffect, useRef, useState } from 'react';
import { portraitUrl, type Character } from './Cast';
import { loginUrl, project } from './site';
import type { AccountState } from './account';
import home from './assets/home/home.svg';
import features from './assets/home/workspace.svg';
import docs from './assets/home/library.svg';
import games from './assets/home/game-center.svg';
import products from './assets/home/plugins.svg';
import profile from './assets/home/profile.svg';
import github from './assets/home/logo-github.svg';
import './navigation.css';

const links = [
  { id: 'home', label: '首页', icon: home },
  { id: 'features', label: '功能说明', icon: features },
  { id: 'docs', label: '文档', icon: docs, href: project.guide },
  { id: 'play', label: '游戏', icon: games },
  { id: 'products', label: '小铺', icon: products },
];

function useCurrentChapter(shop: boolean) {
  const [current, setCurrent] = useState('home');
  useEffect(() => {
    if (shop) return;
    // The mode showcase, friends and model providers share one navigation entry.
    const sections = links
      .filter(({ id, href }) => !href && id !== 'products')
      .map(({ id }) => document.getElementById(id)!);
    const update = () => {
      const bottom =
        window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2;
      const line = Math.min(360, Math.max(160, window.innerHeight * 0.32));
      const visible = sections.findLast((section) => section.getBoundingClientRect().top <= line);
      setCurrent(bottom && window.scrollY > 0 ? 'play' : (visible?.id ?? 'home'));
    };
    update();
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    return () => {
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, [shop]);
  return shop ? 'products' : current;
}

type User = Readonly<{ name: string; avatarUrl?: string }>;

function AccountLabel({ user }: { user: User | null }) {
  const [failed, setFailed] = useState<string>();
  const avatar = user?.avatarUrl;
  return (
    <>
      {avatar && avatar !== failed ? (
        <img className="account-avatar" src={avatar} alt="" onError={() => setFailed(avatar)} />
      ) : (
        <img src={profile} alt="" />
      )}
      <span className="account-name">{user?.name ?? '登录'}</span>
    </>
  );
}

function ProfileMenu({ account, source }: { account: AccountState; source: string }) {
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [name, setName] = useState(account.session?.nickname ?? '');
  const user = account.session;
  if (!user) return <div className="nav-note">账号界面预览</div>;
  return (
    <div className="nav-note">
      {editing ? (
        <form
          onSubmit={async (event) => {
            event.preventDefault();
            if (saving || !name.trim()) return;
            if ([...name.trim()].length > 24) {
              setError('昵称最多 24 个字符。');
              return;
            }
            setSaving(true);
            setError('');
            try {
              await account.rename(name.trim());
              setEditing(false);
            } catch {
              setError('保存失败，请检查昵称后重试。');
            } finally {
              setSaving(false);
            }
          }}
        >
          <label>
            新昵称
            <input
              autoFocus
              value={name}
              maxLength={48}
              onChange={(e) => setName(e.target.value)}
              required
              readOnly={saving}
            />
          </label>
          <div className="profile-row">
            <button
              type="button"
              disabled={saving}
              onClick={() => {
                setEditing(false);
                setError('');
              }}
            >
              取消
            </button>
            <button type="submit" disabled={saving || !name.trim()}>
              {saving ? '保存中…' : '保存昵称'}
            </button>
          </div>
          {error && <span role="alert">{error}</span>}
        </form>
      ) : (
        <div className="profile-row">
          <strong>{user.nickname}</strong>
          <button
            type="button"
            disabled={account.leaving}
            onClick={() => {
              setName(user.nickname);
              setEditing(true);
            }}
          >
            改昵称
          </button>
        </div>
      )}
      <div className="profile-id">ID {user.userId}</div>
      <span className="profile-email">{user.email}</span>
      <a href={loginUrl(source, 'reset')}>{user.hasPassword ? '重设密码' : '设置登录密码'} →</a>
      <button type="button" disabled={account.leaving || saving} onClick={account.logout}>
        {account.leaving ? '正在退出…' : '退出登录'}
      </button>
      {account.logoutError && <span role="alert">退出失败，请重试。</span>}
    </div>
  );
}

export function Navigation({
  character,
  account,
  shop,
}: {
  character: Character;
  account: AccountState;
  shop: boolean;
}) {
  const { user } = account;
  const current = useCurrentChapter(shop);
  const path = window.location.hash.slice(1);
  const subsection = current === 'features' && ['friends', 'providers'].includes(path);
  const source = shop || subsection ? path : current;
  const [expanded, setExpanded] = useState(false);
  const [notice, setNotice] = useState(false);
  const header = useRef<HTMLElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  function dismiss() {
    setNotice(false);
    setExpanded(false);
  }

  useEffect(() => {
    if (notice && !user) {
      setNotice(false);
      trigger.current?.focus();
    }
  }, [notice, user]);

  useEffect(() => {
    if (!expanded && !notice) return;
    const outside = (event: Event) => {
      if (event.target instanceof Node && !header.current?.contains(event.target)) dismiss();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (notice) {
        setNotice(false);
        trigger.current?.focus();
      } else {
        dismiss();
        toggle.current?.focus();
      }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', escape);
    if (expanded) window.addEventListener('resize', dismiss);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', escape);
      window.removeEventListener('resize', dismiss);
    };
  }, [expanded, notice]);

  return (
    <header ref={header} className="site-header">
      <div className="nav-row">
        <a className="brand" href="#home" aria-label="LimeA 首页" onClick={dismiss}>
          <img src={portraitUrl(character)} alt="" />
          <span className="wordmark">LimeA</span>
        </a>
        <button
          className="round-button menu-toggle"
          ref={toggle}
          type="button"
          aria-expanded={expanded}
          aria-controls="main-nav"
          aria-label={expanded ? '收起导航' : '展开导航'}
          onClick={() => {
            setNotice(false);
            setExpanded(!expanded);
          }}
        >
          <svg aria-hidden="true" viewBox="0 0 24 24">
            <path d={expanded ? 'M5 5l14 14M19 5 5 19' : 'M3 5h18M3 12h18M3 19h18'} />
          </svg>
        </button>
        <nav id="main-nav" data-expanded={expanded} aria-label="主导航">
          {links.map(({ id, icon, label, href }) => (
            <a
              key={id}
              href={href ?? '#' + id}
              target={href && '_blank'}
              rel={href && 'noreferrer'}
              aria-current={current === id ? (shop ? 'page' : 'location') : undefined}
              onClick={dismiss}
            >
              <img alt="" src={icon} />
              {label}
              {current === id && (
                <svg viewBox="0 0 20 20" className="nav-glint" aria-hidden="true">
                  <path d="M10 1Q11 9 19 10Q11 11 10 19Q9 11 1 10Q9 9 10 1Z" />
                </svg>
              )}
            </a>
          ))}
        </nav>
        <div className="nav-tools">
          <div className="nav-account">
            <button
              type="button"
              className="round-button account-button"
              title={user?.name}
              ref={trigger}
              aria-expanded={user ? notice : undefined}
              onClick={() => {
                setExpanded(false);
                if (user) {
                  setNotice(!notice);
                  return;
                }
                window.location.assign(loginUrl(source));
              }}
            >
              <AccountLabel user={user} />
            </button>
            {notice && user && <ProfileMenu account={account} source={source} />}
          </div>
          <a
            href={project.github}
            className="round-button"
            target="_blank"
            rel="noreferrer"
            aria-label="GitHub"
            title="GitHub"
            onClick={dismiss}
          >
            <img src={github} alt="" />
          </a>
        </div>
      </div>
    </header>
  );
}
