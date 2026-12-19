import { useId } from 'react';

// All the illustrations are local geometry. Nothing from a post is interpreted as markup.
export function Coast() {
  const id = useId();
  return (
    <svg
      className="wn-coast"
      role="presentation"
      viewBox="0 0 1200 560"
      preserveAspectRatio="xMidYMid slice"
    >
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="#a0cddb" />
          <stop offset=".68" stopColor="#ffebc6" />
        </linearGradient>
      </defs>
      <rect width="1200" height="560" fill={'url(#' + id + ')'} />
      <circle cx="848" cy="186" r="64" fill="#fff5d3" />
      <g fill="#fffdf1" opacity=".7">
        <path d="M85 165 Q202 146 269 151Q340 119 384 142 Q450 139 515 165Z" />
        <path d="M633 114 Q704 100 750 104Q805 85 832 101Q865 96 935 114Z" />
        <path d="M884 233 Q924 212 977 218Q1038 179 1096 205Q1140 191 1210 220V233Z" />
      </g>
      <path
        fill="#86b8bf"
        d="M0 285L265 257L428 275L587 224L651 234L703 221L855 267L952 268L1200 167V420H0Z"
      />
      <path
        fill="#639aa6"
        d="M470 307L620 291L766 253L876 284L960 268L1044 226L1200 207V352H470Z"
      />
      <path fill="#76b3c1" d="M0 309H1200V560H0z" />
      <g stroke="#ffe6b0" opacity=".8">
        {Array.from({ length: 16 }, (_, i) => (
          <path
            key={i}
            d={
              'M' +
              (822 - 23 * Math.sin(i * 8) - i * 3) +
              ' ' +
              (316 + i * 8) +
              'h' +
              (35 + i * 7 + 20 * Math.cos(i * 3))
            }
            strokeWidth={2 + (i % 3)}
          />
        ))}
      </g>
      <path d="M0 198Q93 222 210 226T456 290L719 322H0Z" fill="#467d85" />
      <g>
        {Array.from({ length: 32 }, (_, i) => {
          const h = 30 + ((i * 47) % 81),
            x = 40 + i * 13,
            y = 325 - h;
          return (
            <g key={i} transform={'translate(' + x + ' ' + y + ')'}>
              <rect width="25" height={h} fill={i % 3 ? '#567e83' : '#46717b'} />
              <rect x="15" width="10" height={h} fill={i % 2 ? '#ffdaac' : '#e0c6a5'} />
              <path d="M3 7h9M3 14h9M3 21h9" stroke="#9fbdb3" strokeWidth="3" />
            </g>
          );
        })}
      </g>
      <g fill="#fff8ea">
        <path d="M736 350h34l-8 6h-19zM752 312v34h-21zM755 323v23h11z" />
        <path d="M941 326h19l-4 3h-12zM950 303v21h-12z" />
      </g>
      <path fill="#357571" d="M0 245Q105 255 253 319T684 387L865 492H0Z" />
      <path fill="#205d5f" d="M0 358Q232 289 621 438Q987 350 1073 320L1200 298V560H0Z" />
      <path fill="#134851" d="M0 367L387 406L571 498L966 410L1200 360V560H0Z" />
      <g stroke="#315965" fill="none" strokeWidth="2.5">
        <path d="M558 166q10-4 16 5q6-13 19-11m24-18q7-2 12 4q4-8 12-9m-127 49q5-1 10 4q3-8 11-7" />
      </g>
      <g fill="#194f50">
        {[10, 45, 86, 121, 1060, 1103, 1160, 1187].map((x, i) => (
          <path
            key={x}
            transform={'translate(' + x + ' ' + (240 + ((i * 97) % 90)) + ')'}
            d="M0 0Q24 46 22 171H-21Q-22 55 0 0Z"
          />
        ))}
      </g>
    </svg>
  );
}

export type Motif = 'street' | 'studio' | 'audio' | 'photo' | 'chip' | 'paper';
const themes = {
  street: ['#fad9ac', '#db6d54', '#295967'],
  studio: ['#f8d899', '#d57c45', '#385067'],
  audio: ['#a3acda', '#524482', '#353461'],
  photo: ['#95d3d3', '#357f81', '#14354a'],
  chip: ['#b8d5aa', '#39846c', '#193d40'],
  paper: ['#e8c6b5', '#b85945', '#4a444b'],
};
export function Cover({ kind }: { kind: Motif }) {
  const [sky, accent, ink] = themes[kind];
  return (
    <svg
      className="wn-cover"
      viewBox="0 0 320 176"
      aria-hidden="true"
      preserveAspectRatio="xMidYMid slice"
    >
      <rect width={320} height={176} fill={sky} />
      {kind === 'street' ? (
        <>
          <circle fill="#fff7da" cx="212" cy="54" r="31" />
          <path d="M0 124L212 77L319 55V150H0" fill="#efac75" />
          <path d="M0 122L320 92V176H0Z" fill={accent} />
          {[2, 45, 90, 267, 303].map((x, i) => (
            <g key={x} transform={'translate(' + x + ' ' + (16 + ((i * 43) % 63)) + ')'}>
              <rect width="36" height="107" fill={ink} />
              <rect x="25" width="11" height="110" fill="#ffe1a5" />
              {[10, 25, 40].map((y) => (
                <rect key={y} x="4" y={y} width="14" height="7" fill="#bdcac4" />
              ))}
            </g>
          ))}
          <path d="M112 181L176 108H202L319 181ZM0 115L129 135V176H0Z" fill={ink} />
          <path d="M193 113l15 72" stroke="#f6ca8c" strokeWidth="4" strokeDasharray="11 7" />
        </>
      ) : kind === 'audio' ? (
        <>
          <circle cx="218" cy="82" r="72" fill={ink} />
          {[28, 38, 46, 55, 64].map((r) => (
            <circle key={r} cx="218" cy="82" r={r} stroke="#686195" fill="none" />
          ))}
          <circle cx="218" cy="82" r="22" fill="#f7ca7b" />
          <circle cx="218" cy="82" r="5" fill={ink} />
          {Array.from({ length: 18 }, (_, i) => (
            <path
              key={i}
              d={'M' + (18 + i * 8) + ' 92v' + Math.sin(i * 0.6) * 43}
              stroke={accent}
              strokeWidth="5"
              strokeLinecap="round"
            />
          ))}
        </>
      ) : kind === 'photo' ? (
        <>
          <path d="M0 139L80 61L180 127L278 43L320 80V176H0Z" fill={accent} />
          <circle cx="99" cy="38" r="18" fill="#fff5cf" />
          <g transform="rotate(-8,160,88)">
            <rect x="91" y="46" width="140" height="96" rx="12" fill={ink} />
            <path d="M91 60q0-14 13-14h110q17 0 17 14v7H91" fill="#fff4db" />
            <rect x="182" y="34" width="31" height="13" rx="4" fill={ink} />
            <circle cx="156" cy="93" r="34" fill={accent} stroke="#fff4db" strokeWidth="5" />
            <circle cx="156" cy="93" r="23" fill={ink} />
            <circle cx="165" cy="85" r="7" fill="#c4eee2" />
          </g>
        </>
      ) : kind === 'chip' ? (
        <>
          <g transform="rotate(-15,160,88)">
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <path
                key={i}
                stroke={accent}
                strokeWidth="5"
                d={'M0 ' + (48 + i * 16) + 'h320M' + (120 + i * 16) + ' -42v260'}
              />
            ))}
            <rect x="95" y="23" width="130" height="130" rx="14" fill={ink} />
            <rect x="111" y="39" width="98" height="98" rx="9" fill={accent} />
            <path d="M160 52l10 25 26 11-26 11-10 25-11-25-25-11 25-11Z" fill="#ecffdb" />
          </g>
        </>
      ) : kind === 'studio' ? (
        <>
          <path d="M0 124H320V176H0Z" fill={accent} />
          <rect x="100" y="25" width="162" height="97" rx="6" fill={ink} />
          <rect x="108" y="33" width="146" height="80" fill="#e6f2e6" />
          <path d="M181 115v20m-26 0h52" stroke={ink} strokeWidth="8" />
          <path d="M129 52h78m-78 13h106m-106 13h84" stroke="#75a8ab" strokeWidth="6" />
          <path d="M59 125Q0 15 59 88Q79 1 77 88Q108 51 72 125Z" fill="#47826c" />
          <path d="M45 104h40l-7 40H52Z" fill="#fff7da" />
        </>
      ) : (
        <>
          <g transform="rotate(11,160,88)">
            <rect x="113" y="23" width="109" height="139" rx="5" fill={accent} />
            <rect x="99" y="15" width="109" height="139" rx="4" fill="#fff9ed" />
            <path d="M117 38h47" stroke={ink} strokeWidth="8" />
            <path d="M117 61h66m-66 17h73m-73 17h49" stroke="#b0a6a0" strokeWidth="5" />
          </g>
          <path
            d="M190 102l15 15 40-53"
            stroke={ink}
            strokeWidth="14"
            fill="none"
            strokeLinecap="round"
          />
        </>
      )}
    </svg>
  );
}
