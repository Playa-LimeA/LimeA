import { useLayoutEffect, useSyncExternalStore } from 'react';
import { cast } from './Cast';
import { project, loginReturn } from './site';
import { useAccount } from './account';
import { LoginPage } from './LoginPage';
import { Album } from './Album';
import { Navigation } from './Navigation';
import { Chapters } from './Chapters';
import { Shop } from './Shop';
import guideIcon from './assets/home/library.svg';
import twinkles from './assets/home/twinkles.svg';
import githubIcon from './assets/home/logo-github.svg';
import './home.css';

function subscribeToHash(onChange: () => void) {
  window.addEventListener('hashchange', onChange);
  return () => window.removeEventListener('hashchange', onChange);
}

function currentPage() {
  const path = window.location.hash.slice(1);
  const page = path.split('?')[0];
  if (page === 'login' || page === 'register' || page === 'reset') return page;
  if (path === 'products' || path.startsWith('products/')) {
    // The guide is a section on the product page, not a separate view.
    return path.replace(/^(products\/[^/]+)\/guide$/, '$1');
  }
  return 'home';
}

export function Home() {
  const account = useAccount();
  const pageId = useSyncExternalStore(subscribeToHash, currentPage);
  const shop = pageId.startsWith('products');
  const signedIn = !!account.user;

  useLayoutEffect(() => {
    if ((pageId === 'login' || pageId === 'register') && signedIn)
      window.location.replace(loginReturn());
  }, [pageId, signedIn]);

  // When changing pages the target of the new fragment may not have existed at click time.
  useLayoutEffect(() => {
    if (!window.location.hash) return;
    const target = document.getElementById(window.location.hash.slice(1));
    const chapter = target?.closest<HTMLElement>('.chapter, .product-guide');
    const page = chapter ?? document.getElementById(pageId);
    page?.scrollIntoView({ behavior: 'instant' });
    page?.focus({ preventScroll: true });
  }, [pageId]);

  if (pageId === 'login' || pageId === 'register' || pageId === 'reset') {
    return <LoginPage page={pageId} state={account} />;
  }

  return (
    <div className="home" id={pageId} tabIndex={-1}>
      <Navigation character={cast[0]} account={account} shop={shop} />
      <main>{shop ? <Shop path={pageId} signedIn={signedIn} /> : <FrontPage />}</main>
      <footer className="signoff">
        <a href="#home" className="wordmark">
          LimeA
        </a>
        <div>
          <a href={project.github} target="_blank" rel="noreferrer">
            <img src={githubIcon} alt="" />
            GitHub
          </a>
          <a href={project.guide} target="_blank" rel="noreferrer">
            使用指南
          </a>
          <a href={project.plugins} target="_blank" rel="noreferrer">
            插件市场
          </a>
          <a href={'#' + pageId}>回到顶部 ↑</a>
        </div>
      </footer>
    </div>
  );
}

function FrontPage() {
  return (
    <>
      <div className="desk">
        <div className="hero">
          <section className="welcome">
            <p className="label">开源桌面智能体</p>
            <h1 id="home-title">
              <span>
                让 <em>AI</em> 不止于智能
              </span>
              <br />
              更在于<em>陪伴</em>
              <img src={twinkles} alt="" />
            </h1>
            <p className="summary">
              和喜欢的角色一起写代码、读资料，
              <br />
              休息时再喊上大家玩上两把游戏。
            </p>
            <div className="actions">
              <a
                className="download"
                href={project.releases}
                target="_blank"
                rel="noreferrer"
                aria-label="在 GitHub 发布页下载 LimeA Windows x64 版"
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M12 3v12m-5-5 5 5 5-5M3 15v4q0 2 2 2h14q2 0 2-2v-4" />
                </svg>
                下载 Windows 版
              </a>
              <a className="guide" href={project.guide} target="_blank" rel="noreferrer">
                <img src={guideIcon} alt="" />
                使用指南
              </a>
            </div>
          </section>
          <Album />
        </div>
        <footer className="home-footer">
          <a href="#features" className="further">
            一起做点什么
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="m4 9 8 8 8-8" />
            </svg>
          </a>
          <svg className="paper-plane" viewBox="0 0 180 80" aria-hidden="true">
            <path
              d="M5 63C50 40 76 60 65 69S46 51 72 46Q86 42 124 47"
              stroke="#838bc2"
              strokeWidth="2.8"
              strokeDasharray="4 7"
            />
            <path d="M108 21L174 4 147 58 132 43 120 49 121 34Z" fill="#f8feff" />
            <path d="M174 4L121 34 120 49 132 43 127 40Z" fill="#91bcff" />
            <path d="M174 4L127 40 147 58Z" fill="#cbe9ff" />
          </svg>
        </footer>
      </div>
      <Chapters initial={cast[0]} />
    </>
  );
}
