import type { ReactNode } from 'react';

export function ProfileRanking({
  title,
  metric,
  rows,
}: {
  title: string;
  metric: string;
  rows: {
    key: string;
    name: string;
    icon: ReactNode;
    detail?: ReactNode;
    value: string;
    exactValue?: string;
  }[];
}) {
  return (
    <section className="profile-favorites" aria-label={title}>
      <header>
        <h2>{title}</h2>
        <span>{metric}</span>
      </header>
      <ol>
        {rows.map((row, index) => (
          <li key={row.key}>
            <span className="profile-favorite-rank" aria-hidden="true">
              {index + 1}
            </span>
            {row.icon}
            <div className="profile-favorite-identity">
              <strong>
                <bdi>{row.name}</bdi>
              </strong>
              {row.detail}
            </div>
            <span className="profile-favorite-usage" title={row.exactValue}>
              {row.value}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
