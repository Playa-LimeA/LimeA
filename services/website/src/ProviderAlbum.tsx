import { useRef, useState, type MouseEvent } from 'react';
import { project } from './site';
import catalog from './providers.json';
import letter from './assets/features/love-letter.svg';
import spark from './assets/home/twinkles.svg';
import deepseek from './assets/marks/logo-deepseek.svg';
import openai from './assets/marks/logo-gpt.svg';
import anthropic from './assets/marks/logo-anthropic.svg';
import glm from './assets/marks/logo-glm.svg';
import kimi from './assets/marks/logo-kimi.svg';
import google from './assets/marks/logo-gemini.svg';
import bytedance from './assets/marks/logo-volcengine.svg';
import alibaba from './assets/marks/logo-alibabacloud.svg';
import qwen from './assets/marks/logo-qwen.svg';
import minimax from './assets/marks/logo-minimax.svg';
import xiaomi from './assets/marks/logo-mimo.svg';
import xai from './assets/marks/logo-grok.svg';
import meta from './assets/marks/logo-meta.svg';
import openrouter from './assets/marks/openrouter.svg';
import siliconflow from './assets/marks/siliconcloud-color.svg';
import aihubmix from './assets/marks/aihubmix-color.svg';
import ai302 from './assets/marks/ai302-color.svg';
import vercel from './assets/marks/vercel.svg';
import zenmux from './assets/marks/zenmux.svg';
import opencode from './assets/marks/opencode.svg';
import './provider-album.css';

const marks: Record<string, string> = {
  deepseek,
  openai,
  anthropic,
  glm,
  kimi,
  google,
  bytedance,
  alibaba,
  qwen,
  minimax,
  xiaomi,
  xai,
  meta,
  openrouter,
  siliconflow,
  aihubmix,
  '302ai': ai302,
  vercel,
  zenmux,
  opencode,
};

const shortNames: Record<string, string> = { qwen: '千问', vercel: 'Vercel', google: 'Gemini' };
type Provider = (typeof catalog)[number];
const providers = catalog.toSorted(
  (a, b) => Number(b.id === 'deepseek') - Number(a.id === 'deepseek'),
);
const channelCount = providers.reduce((total, p) => total + p.channels.length, 0);

function ProviderMark({ provider }: { provider: Provider }) {
  const src = marks[provider.id];
  return src ? (
    <img src={src} alt="" loading="lazy" />
  ) : (
    <b aria-hidden="true">{provider.name[0]}</b>
  );
}

function Postcard({ provider }: { provider: Provider }) {
  const [index, setIndex] = useState(0);
  const { channels } = provider;
  const channel = channels[index] ?? channels[0]!;
  return (
    <>
      <div className="postcard-mark" aria-hidden="true">
        <ProviderMark provider={provider} />
        <svg viewBox="0 0 100 50">
          <path d="M3 15q10-7 20 0t20 0t20 0M3 24q10-7 20 0t20 0t20 0M3 33q10-7 20 0t20 0t20 0" />
          <circle cx="77" cy="24" r="20" />
          <path d="m77 12 4 8 9 1-7 6 2 9-8-5-8 5 2-9-7-6 9-1Z" />
        </svg>
      </div>
      <span className="tag">{provider.aggregator ? '聚合平台' : '模型厂商'}</span>
      <h3>{provider.name}</h3>
      {channels.length > 1 && (
        <label className="provider-channel">
          <span>{channels.length} 个渠道</span>
          <select
            value={index}
            onChange={(event) => setIndex(Number(event.target.value))}
            aria-label={provider.name + ' 接入渠道'}
          >
            {channels.map((item, i) => (
              <option key={item.name} value={i}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="model-samples">
        <h4>模型示例</h4>
        <ul>
          {channel.examples.map((model) => (
            <li key={model}>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M12 2Q13 10 22 12Q13 13 12 22Q10 13 2 12Q10 10 12 2Z" />
              </svg>
              {model}
            </li>
          ))}
        </ul>
      </div>
      <p>
        在「模型设置」里填入你的 API 密钥。
        <br />
        可用模型以所选渠道和账号权限为准。
      </p>
    </>
  );
}

export function ProviderAlbum() {
  const [activeId, select] = useState('deepseek');
  const active = providers.find((provider) => provider.id === activeId) ?? providers[0]!;
  const card = useRef<HTMLDivElement>(null);

  function choose(provider: Provider, event: MouseEvent) {
    select(provider.id);
    if (!event.detail || !matchMedia('(max-width: 800px)').matches) return;
    // Wait for the new channel selector to appear before measuring the postcard.
    requestAnimationFrame(() => {
      card.current?.scrollIntoView({
        block: 'nearest',
        behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      });
    });
  }

  return (
    <section id="providers" className="chapter" aria-labelledby="providers-title" tabIndex={-1}>
      <div className="provider-album">
        <h2 id="providers-title">
          <img src={letter} alt="" />
          想用哪家的<em>模型</em>？
          <img src={spark} alt="" />
        </h2>
        <p className="provider-hint">
          <strong>{providers.length}</strong> 家服务商，<strong>{channelCount}</strong> 个接入渠道。
          <span>点一枚邮票，看看有哪些模型。</span>
        </p>
        <div className="provider-spread">
          <div className="provider-stamps" role="group" aria-label="选择模型服务商">
            {providers.map((provider) => (
              <button
                type="button"
                key={provider.id}
                aria-label={provider.name}
                title={provider.name}
                aria-pressed={active.id === provider.id}
                aria-controls="provider-card"
                onClick={(event) => choose(provider, event)}
              >
                <span className="provider-stamp">
                  <span>
                    <ProviderMark provider={provider} />
                  </span>
                  {active === provider && (
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M12 21C-9 9 6-3 12 7 18-3 33 9 12 21Z" />
                    </svg>
                  )}
                </span>
                {shortNames[provider.id] ?? provider.name}
              </button>
            ))}
          </div>
          <div className="provider-postcard" id="provider-card" ref={card}>
            <div aria-live="polite">
              <Postcard key={active.id} provider={active} />
            </div>
            <a className="more" href={project.modelGuide} target="_blank" rel="noreferrer">
              查看模型配置指南
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M3 12h17m-6-6 6 6-6 6" />
              </svg>
            </a>
          </div>
        </div>
      </div>
    </section>
  );
}
