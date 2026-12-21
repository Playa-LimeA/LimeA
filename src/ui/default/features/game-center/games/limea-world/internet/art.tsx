// All the illustrations are local geometry. Nothing from a post is interpreted as markup.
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
