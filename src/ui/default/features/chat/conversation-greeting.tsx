import { useEffect, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';

type TimeOfDay = 'earlyMorning' | 'morning' | 'noon' | 'afternoon' | 'evening' | 'lateNight';

function timeOfDay(): TimeOfDay {
  const hour = new Date().getHours();
  if (hour >= 5 && hour < 9) return 'earlyMorning';
  if (hour >= 9 && hour < 12) return 'morning';
  if (hour >= 12 && hour < 14) return 'noon';
  if (hour >= 14 && hour < 18) return 'afternoon';
  if (hour >= 18 && hour < 23) return 'evening';
  return 'lateNight';
}

function GreetingNickname({
  nickname,
  prefix,
  suffix,
  noNameSeparator,
}: {
  nickname: string;
  prefix: string;
  suffix: string;
  noNameSeparator: string;
}) {
  if (!nickname) return <>{noNameSeparator}</>;
  return (
    <>
      <span className="conversation-greeting-name-spacing">{prefix}</span>
      <bdi className="conversation-greeting-nickname" title={nickname}>
        {nickname}
      </bdi>
      <span className="conversation-greeting-name-spacing">{suffix}</span>
    </>
  );
}

export function ConversationGreeting({ nickname }: { nickname: string }) {
  const { t } = useTranslation();
  const [period, setPeriod] = useState(timeOfDay);
  useEffect(() => {
    const update = () => setPeriod(timeOfDay());
    const onVisible = () => {
      if (!document.hidden) update();
    };
    const interval = window.setInterval(update, 60_000);
    window.addEventListener('focus', update);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', update);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);
  return (
    <p className="conversation-greeting">
      <Trans
        t={t}
        i18nKey={`character.greetings.${period}`}
        components={{
          nickname: (
            <GreetingNickname
              nickname={nickname.trim()}
              prefix={t('character.greetingNamePrefix')}
              suffix={t('character.greetingNameSuffix')}
              noNameSeparator={t('character.greetingNoNameSeparator')}
            />
          ),
        }}
      />
    </p>
  );
}
