import { landingContent } from '../../content/landingContent';
import { Kicker } from './Kicker';
import { Reveal } from './Reveal';

const valueIcons = {
  quality: (
    <svg viewBox="0 0 24 24" focusable="false" aria-hidden="true">
      <circle cx="12" cy="9.5" r="5.5" />
      <path d="M12 6.8l1.2 2.5 2.7.4-2 1.9.5 2.7-2.4-1.3-2.4 1.3.5-2.7-2-1.9 2.7-.4z" />
      <path d="M9 14.2 7.5 21l4.5-2.4 4.5 2.4-1.5-6.8" />
    </svg>
  ),
  reliability: (
    <svg viewBox="0 0 24 24" focusable="false" aria-hidden="true">
      <path d="M12 3 5 5.8v5.4c0 4.4 3 8 7 9.8 4-1.8 7-5.4 7-9.8V5.8z" />
      <path d="m9 12 2.2 2.2L15.5 10" />
    </svg>
  ),
  commitment: (
    <svg viewBox="0 0 24 24" focusable="false" aria-hidden="true">
      <circle cx="9" cy="8.5" r="3" />
      <path d="M3.5 19c0-3 2.5-5 5.5-5s5.5 2 5.5 5" />
      <circle cx="16.5" cy="9.5" r="2.5" />
      <path d="M15 14.3c2.6-.3 5 1.4 5 4.5" />
    </svg>
  ),
};

const screenBars = [
  [70, 8], [91, 14], [112, 11], [133, 18], [154, 15],
  [175, 22], [196, 17], [217, 24], [238, 20], [259, 26],
];

function ValuesIllustration() {
  return (
    <svg viewBox="0 0 560 420" focusable="false" aria-hidden="true">
      <defs>
        <radialGradient id="cvx-val-bloom" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#2f7bff" stopOpacity="0.4" />
          <stop offset="55%" stopColor="#2f7bff" stopOpacity="0.1" />
          <stop offset="100%" stopColor="#2f7bff" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="cvx-val-ring" x1="0" x2="1" y1="0" y2="0">
          <stop offset="0%" stopColor="#60a5fa" stopOpacity="0" />
          <stop offset="50%" stopColor="#bae6fd" stopOpacity="0.95" />
          <stop offset="100%" stopColor="#60a5fa" stopOpacity="0" />
        </linearGradient>
        <linearGradient id="cvx-val-screen" x1="0" x2="1" y1="0" y2="1">
          <stop offset="0%" stopColor="#15406a" />
          <stop offset="100%" stopColor="#0b2133" />
        </linearGradient>
        <linearGradient id="cvx-val-deck" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor="#dbe7f3" />
          <stop offset="100%" stopColor="#6f859e" />
        </linearGradient>
        <linearGradient id="cvx-val-bar" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor="#bae6fd" />
          <stop offset="100%" stopColor="#2f7bff" />
        </linearGradient>
        <filter id="cvx-val-lift" x="-30%" y="-30%" width="160%" height="170%">
          <feDropShadow dx="0" dy="12" stdDeviation="10" floodColor="#01080f" floodOpacity="0.6" />
        </filter>
        <filter id="cvx-val-glow" x="-20%" y="-60%" width="140%" height="220%">
          <feGaussianBlur stdDeviation="8" />
        </filter>
      </defs>

      <circle cx="280" cy="200" r="206" fill="url(#cvx-val-bloom)" />
      <circle cx="280" cy="200" r="168" fill="none" stroke="#60a5fa" strokeOpacity="0.16" strokeDasharray="2 7" />
      <ellipse cx="280" cy="330" rx="236" ry="56" fill="none" stroke="#2f7bff" strokeOpacity="0.5" strokeWidth="16" filter="url(#cvx-val-glow)" />
      <ellipse cx="280" cy="330" rx="236" ry="56" fill="none" stroke="url(#cvx-val-ring)" strokeWidth="2" />
      <circle cx="44" cy="330" r="3" fill="#bae6fd" />
      <circle cx="516" cy="330" r="3" fill="#bae6fd" />
      <ellipse cx="300" cy="328" rx="150" ry="12" fill="#01080f" opacity="0.6" filter="url(#cvx-val-glow)" />

      <g transform="matrix(0.95 -0.16 0.12 0.88 150 150)">
        <rect width="300" height="182" rx="12" fill="#0e2740" stroke="#93c5fd" strokeOpacity="0.35" />
        <rect x="12" y="12" width="276" height="152" rx="5" fill="url(#cvx-val-screen)" />
        <rect x="12" y="12" width="36" height="152" rx="5" fill="#081a2b" />
        <circle cx="30" cy="30" r="4" fill="#60a5fa" />
        <rect x="23" y="48" width="14" height="3" rx="1.5" fill="#60a5fa" opacity="0.55" />
        <rect x="23" y="62" width="14" height="3" rx="1.5" fill="#60a5fa" opacity="0.35" />
        <rect x="23" y="76" width="14" height="3" rx="1.5" fill="#60a5fa" opacity="0.35" />
        <rect x="23" y="90" width="14" height="3" rx="1.5" fill="#60a5fa" opacity="0.35" />
        <rect x="58" y="22" width="222" height="100" rx="5" fill="#123a5e" />
        <path d="M70 62 C92 42 116 44 136 56 S180 40 204 60 S246 80 270 64 V112 H72 C68 98 64 80 70 62 Z" fill="#1d5680" opacity="0.85" />
        <path d="M92 100 C118 84 148 92 170 104 S218 90 252 100" fill="none" stroke="#7dd3fc" strokeWidth="1.2" strokeDasharray="3 3" opacity="0.8" />
        <circle cx="168" cy="78" r="10" fill="none" stroke="#60a5fa" strokeOpacity="0.5" />
        <path d="M168 54c-6 0-9.5 4.4-9.5 9 0 5.6 9.5 14.5 9.5 14.5s9.5-8.9 9.5-14.5c0-4.6-3.5-9-9.5-9z" fill="#60a5fa" stroke="#e0f2fe" strokeWidth="1.2" />
        <circle cx="168" cy="63" r="3" fill="#0b2133" />
        <rect x="58" y="132" width="222" height="32" rx="5" fill="#0f2f4d" />
        {screenBars.map(([x, h]) => (
          <rect key={x} x={x} y={158 - h} width="12" height={h} rx="2" fill="url(#cvx-val-bar)" />
        ))}
      </g>

      <polygon points="152,313 476,259 479,285 156,340" fill="url(#cvx-val-deck)" />
      <line x1="156" y1="340" x2="479" y2="285" stroke="#ffffff" strokeOpacity="0.35" />

      <g filter="url(#cvx-val-lift)">
        <rect x="34" y="34" width="160" height="104" rx="16" fill="#102a44" stroke="#93c5fd" strokeOpacity="0.25" />
        <rect x="52" y="52" width="44" height="6" rx="3" fill="#93c5fd" opacity="0.75" />
        <rect x="52" y="64" width="26" height="4" rx="2" fill="#93c5fd" opacity="0.3" />
        {[[56, 16], [78, 24], [100, 20], [122, 34], [144, 44]].map(([x, h]) => (
          <rect key={x} x={x} y={126 - h} width="14" height={h} rx="3" fill="url(#cvx-val-bar)" />
        ))}
      </g>

      <g filter="url(#cvx-val-lift)">
        <rect x="392" y="24" width="144" height="92" rx="16" fill="#102a44" stroke="#93c5fd" strokeOpacity="0.25" />
        <rect x="410" y="42" width="40" height="6" rx="3" fill="#93c5fd" opacity="0.75" />
        <line x1="410" y1="100" x2="518" y2="100" stroke="#93c5fd" strokeOpacity="0.2" />
        <polyline points="410,92 428,84 446,88 464,72 482,76 500,56 518,48" fill="none" stroke="#7dd3fc" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />
        <circle cx="518" cy="48" r="3.5" fill="#e0f2fe" />
      </g>

      <g filter="url(#cvx-val-lift)">
        <rect x="448" y="148" width="84" height="84" rx="18" fill="#102a44" stroke="#93c5fd" strokeOpacity="0.25" />
        <g transform="translate(490 190) scale(1.3) translate(-168 -66)">
          <path d="M168 54c-6 0-9.5 4.4-9.5 9 0 5.6 9.5 14.5 9.5 14.5s9.5-8.9 9.5-14.5c0-4.6-3.5-9-9.5-9z" fill="#60a5fa" stroke="#e0f2fe" strokeWidth="1" />
          <circle cx="168" cy="63" r="3" fill="#102a44" />
        </g>
      </g>

      <g filter="url(#cvx-val-lift)">
        <rect x="448" y="250" width="84" height="84" rx="18" fill="#102a44" stroke="#93c5fd" strokeOpacity="0.25" />
        <circle cx="478" cy="279" r="6" fill="none" stroke="#7dd3fc" strokeWidth="2" />
        <path d="M466 300c0-7 5-11 12-11s12 4 12 11" fill="none" stroke="#7dd3fc" strokeWidth="2" strokeLinecap="round" />
        <circle cx="506" cy="284" r="5" fill="none" stroke="#7dd3fc" strokeWidth="2" opacity="0.6" />
        <path d="M497 302c.8-5.5 4.2-8.5 9-8.5s8.5 3 9.2 8.5" fill="none" stroke="#7dd3fc" strokeWidth="2" strokeLinecap="round" opacity="0.6" />
      </g>

      <g filter="url(#cvx-val-lift)">
        <rect x="22" y="236" width="84" height="84" rx="18" fill="#102a44" stroke="#93c5fd" strokeOpacity="0.25" />
        <polygon points="64,256 86,267 64,278 42,267" fill="#93c5fd" />
        <polygon points="42,267 64,278 64,300 42,289" fill="#2f7bff" opacity="0.85" />
        <polygon points="86,267 64,278 64,300 86,289" fill="#1d4ed8" />
      </g>
    </svg>
  );
}

export function ValuesSection() {
  const { valuesIntro, values } = landingContent;
  const [lead, ...rest] = values;

  return (
    <section className="cvx-values" id="values" aria-labelledby="values-title">
      <div className="cvx-wrap">
        <Reveal as="div" className="cvx-section-head is-inverse">
          <div>
            <Kicker>{valuesIntro.kicker}</Kicker>
            <h2 id="values-title">{valuesIntro.title}</h2>
          </div>
          <p className="cvx-section-lead">{valuesIntro.lede}</p>
        </Reveal>

        <div className="cvx-values-layout">
          <div className="cvx-values-main">
            <div className="cvx-values-visual">
              <ValuesIllustration />
            </div>
            <article className="cvx-value-lead" id={lead.id} aria-labelledby={`${lead.id}-title`}>
              <p className="cvx-index-no">01</p>
              <h3 id={`${lead.id}-title`}>{lead.name}</h3>
              <p>{lead.text}</p>
            </article>
          </div>
          <div className="cvx-value-side">
            {rest.map((value, index) => (
              <article key={value.id} id={value.id} aria-labelledby={`${value.id}-title`}>
                <span className="cvx-value-badge">{valueIcons[value.id]}</span>
                <p className="cvx-index-no">{String(index + 2).padStart(2, '0')}</p>
                <h3 id={`${value.id}-title`}>{value.name}</h3>
                <p>{value.text}</p>
              </article>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
