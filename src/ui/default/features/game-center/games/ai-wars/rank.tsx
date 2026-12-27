import { useTranslation } from 'react-i18next';

const ranks = ['RNN', 'Transformer', 'LLM', 'AGI', 'ASI'] as const;
type Rank = (typeof ranks)[number] | 'unranked';

// Enamel, rim and shadow.
const palette = {
  unranked: ['#b1a5fa', '#fff6df', '#7969ca'],
  RNN: ['#e99058', '#ffd9ab', '#b45a47'],
  Transformer: ['#57d8c6', '#e9fff4', '#379cb1'],
  LLM: ['#62b8ff', '#d6f4ff', '#5263d0'],
  AGI: ['#9370ff', '#e4d9ff', '#6441be'],
  ASI: ['#ff7474', '#ffe376', '#c63862'],
} as const;

export function RankPin({ rank = 'unranked' }: { rank?: Rank }) {
  const [face, rim, shade] = palette[rank];
  const wings = rank === 'AGI' || rank === 'ASI' || rank === 'unranked';
  const shield = 'M56 13 Q69 22 88 24 C88 56 83 74 56 89 C29 74 24 56 24 24 Q43 22 56 13Z';
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 112 96"
      fill={rim}
      stroke="#393359"
      strokeWidth="3.5"
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      {wings &&
        [false, true].map((right) => (
          <g key={String(right)} transform={right ? 'translate(112 0) scale(-1 1)' : undefined}>
            <path d="M33 39 Q17 36 3 27 Q3 42 12 48 L9 48 Q12 60 22 62 L19 63 Q22 71 37 70Z" />
            <path d="M12 48 L25 53 M22 62 L28 63" fill="none" strokeWidth="2.6" />
            <path d="M8 35 L20 40" stroke="#fff" strokeWidth="3" />
          </g>
        ))}
      <path d={shield} fill={shade} transform="translate(0 3)" />
      <path d={shield} />
      <path
        d="M56 22 Q68 29 80 30 Q80 64 56 80 Q32 64 32 30 Q44 29 56 22Z"
        fill={face}
        strokeWidth="2.5"
      />
      <path d="M77 37 Q73 57 48 70 L56 78 Q75 65 77 37" stroke="none" fill={shade} />
      <path d="M38 44 L37 34 L48 31" stroke="#fff" fill="none" />
      {rank === 'unranked' && (
        <g transform="rotate(10 56 50)" strokeWidth="2.8">
          <rect x="44" y="33" width="24" height="34" rx="4" fill="#fffdf6" />
          <path d="M56 39 L63 50 L56 61 L49 50Z" fill="#ffce55" />
        </g>
      )}
      {rank === 'RNN' && (
        <g fill="none">
          <path d="M70 46 A15 15 0 1 0 69 57" strokeWidth="8" />
          <path d="M70 46 A15 15 0 1 0 69 57" stroke="#fff9e9" strokeWidth="3.2" />
          <path d="M72 49 L59 46 L72 35Z" fill="#fff9e9" strokeWidth="3" />
        </g>
      )}
      {rank === 'Transformer' && (
        <g strokeWidth="3">
          <path d="M39 56 L56 65 L73 56 M39 48 L56 57 L73 48" fill="none" strokeWidth="4.5" />
          <path d="M37 40 L56 31 L75 40 L56 50Z" fill="#ffdf70" />
        </g>
      )}
      {rank === 'LLM' && (
        <g fill="white">
          <path
            d="M39 44 Q39 36 47 36 H65 Q73 36 73 44 V52 Q73 60 65 60 H59 L48 68 L49 60 H47 Q39 60 39 52Z"
            strokeWidth="3"
          />
          <path d="M47 48h.1 M56 48h.1 M65 48h.1" strokeWidth="5" />
        </g>
      )}
      {rank === 'ASI' && (
        <g fill="#ffd653">
          <path d="M32 26 L27 6 L45 15 L56 2 L67 15 L85 6 L80 26 Q56 20 32 26Z" />
          <path d="M56 30 L62 43 L76 45 L65 55 L68 69 L56 62 L44 69 L47 55 L36 45 L50 43Z" />
        </g>
      )}
      {rank === 'AGI' && (
        <g>
          <ellipse
            cx="56"
            cy="49"
            rx="24"
            ry="8"
            transform="rotate(-32 56 49)"
            fill="none"
            stroke="#fff2b0"
            strokeWidth="3"
          />
          <path
            d="M56 28 Q59 45 75 49 Q60 53 56 70 Q52 53 37 49 Q52 46 56 28Z"
            fill="#fff6ab"
            strokeWidth="3"
          />
        </g>
      )}
      {(rank === 'ASI' || rank === 'unranked') && (
        <path
          d="M19 4 Q20 13 28 14 Q21 16 19 24 Q17 16 10 14 Q18 13 19 4Z M95 11 L97 16 L102 18 L97 20 L95 25 L93 20 L88 18 L93 16Z"
          fill="#ffda58"
          strokeWidth="2.2"
        />
      )}
    </svg>
  );
}

export function RankPreview() {
  const { t } = useTranslation('shell', { keyPrefix: 'gameCenter.aiWars' });
  return (
    <>
      <p className="aw-rank-status">
        <strong>{t('unranked')}</strong>
        {t('rankHint')}
      </p>
      <h3 className="aw-rank-heading">{t('rankPreview')}</h3>
      <ol className="aw-ranks">
        {ranks.map((rank) => (
          <li key={rank}>
            <RankPin rank={rank} />
            {rank}
          </li>
        ))}
      </ol>
    </>
  );
}
