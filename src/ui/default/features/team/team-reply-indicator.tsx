import { useEffect, useMemo, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { useTranslation } from 'react-i18next';

const alternatives = ['chat.team.mulling', 'chat.team.working', 'chat.team.chipping'] as const;

// 与 OpenMausBot 的简洁模式同节奏，用本轮标识稳定地决定候选顺序和停留时长。
function phraseHash(value: string) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash = Math.imul(hash ^ value.charCodeAt(i), 0x01000193);
  }
  return hash >>> 0;
}

export function TeamReplyDots() {
  const reduced = useReducedMotion();
  return (
    <span className="team-reply-dots" aria-hidden="true">
      {[0, 1, 2].map((index) => (
        <motion.span
          key={index}
          animate={{ y: reduced ? 0 : [0, -3, 0, 0] }}
          transition={
            reduced
              ? { duration: 0 }
              : { duration: 1.05, delay: index * 0.14, times: [0, 0.2, 0.4, 1], repeat: Infinity }
          }
        />
      ))}
    </span>
  );
}

export function TeamReplyIndicator({ runId }: { runId: string }) {
  const { t } = useTranslation('shell');
  const reduced = useReducedMotion();
  const [step, setStep] = useState(0);
  const phrases = useMemo(() => {
    const ranked = alternatives.map((key, index) => ({
      key,
      rank: phraseHash(`${runId}|${index}`),
    }));
    ranked.sort((a, b) => a.rank - b.rank);
    return ['chat.team.thinking', ...ranked.map(({ key }) => key)] as const;
  }, [runId]);
  useEffect(() => {
    const delay = 4000 + (phraseHash(`${runId}#${step}`) % 2001);
    const timer = window.setTimeout(() => setStep(step + 1), delay);
    return () => window.clearTimeout(timer);
  }, [runId, step]);
  return (
    <div className="team-reply-indicator">
      <span className="sr-only">{t('chat.team.replying')}</span>
      <TeamReplyDots />
      <motion.span
        key={step}
        aria-hidden="true"
        initial={step && !reduced ? { opacity: 0 } : false}
        animate={{ opacity: 1 }}
        transition={{ duration: reduced ? 0 : 0.32 }}
      >
        {t(phrases[step % phrases.length]!)}
      </motion.span>
    </div>
  );
}
