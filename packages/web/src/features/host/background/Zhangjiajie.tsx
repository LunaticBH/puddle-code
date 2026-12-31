import { useId } from 'react';

const tower =
  'M-12 286 0 247l4-36 5-9-2-28 5-6-1-24 4-11-1-18 6-10-3-18 5-7-2-24 5-9 1-24 5-14 8-10 13-2 11 3 8-1 7 6 3 17 4 9-3 15 4 7-3 20 5 8-3 17 6 6-3 18 4 11-2 19 7 12-2 21 6 10-1 19 9 14 4 27 11 24Z';
const crag =
  'M-12 230 1 198l2-24 7-10-1-20 5-7-2-18 7-11 1-18 5-6-2-16 5-7 1-23 6-8 2-18 8-8 14-2 7-5 10 1 9-5 16 1 8 7 12 1 4 9 10 4 2 17 6 7-2 14 7 9-2 11 5 7-3 16 5 11-3 15 6 10-2 23 8 15 1 26 16 36Z';

const spire =
  'M-13 310 0 263l4-48-1-26 5-11-2-34 4-18-1-52 5-19-1-24 5-12 2-18 9-4 6 3 5-1 3 8-2 17 6 9-3 25 4 9-3 25 2 17-4 22 5 14-2 19 6 14-3 24 6 14 1 35 8 19 3 27 11 21Z';

export function Zhangjiajie() {
  const id = useId();
  const ref = (part: string) => '#' + id + '-' + part;
  const paint = (part: string) => 'url(' + ref(part) + ')';

  return (
    <svg
      aria-hidden="true"
      focusable="false"
      className="workspace-wallpaper"
      viewBox="0 0 1000 610"
      preserveAspectRatio="xMidYMid slice"
    >
      <defs>
        <linearGradient id={id + '-face'} x1=".02" y1=".18" x2=".86" y2=".59">
          <stop stopColor="var(--zj-sun)" />
          <stop offset=".4" stopColor="var(--zj-rock)" />
          <stop offset="1" stopColor="var(--zj-ink)" />
        </linearGradient>
        <linearGradient id={id + '-depth'} x2="0" y2="1">
          <stop offset=".65" stopColor="white" />
          <stop offset=".99" stopColor="white" stopOpacity="0" />
        </linearGradient>
        <mask id={id + '-valley'} maskContentUnits="objectBoundingBox">
          <rect width="1" height="1" fill={paint('depth')} />
        </mask>
        <pattern
          id={id + '-needles'}
          width="29"
          height="20"
          patternUnits="userSpaceOnUse"
          patternTransform="rotate(-9)"
        >
          <rect width="29" height="20" fill="var(--zj-jade)" />
          <path
            d="m-3 9 4-4 2 1 3-3 5 4-6-1-2 3Zm18 6 2-4 3 1 3-4 5 3-4-1-4 5Z"
            fill="var(--zj-lichen)"
            opacity=".58"
          />
          <path
            d="m4 16 3-4 3 1 2-2 4 4-5-1-3 2Zm16-12 2-3 5 1-4 1Z"
            fill="var(--zj-ink)"
            opacity=".64"
          />
        </pattern>
        <radialGradient id={id + '-fog'}>
          <stop stopColor="var(--zj-mist)" />
          <stop offset=".44" stopColor="var(--zj-mist)" stopOpacity=".82" />
          <stop offset="1" stopColor="var(--zj-mist)" stopOpacity="0" />
        </radialGradient>
        <pattern
          id={id + '-grain'}
          width="49"
          height="49"
          patternUnits="userSpaceOnUse"
          patternTransform="skewX(-3)"
        >
          <path
            d="m4-2 1 11-2 8m8-9 1 7m4 11-1 13-2 7m10-38-1 8 1 6m6 8-1 10m8-45-2 15 1 6m4 2-1 9m6-3 1 10-2 7"
            stroke="var(--zj-ink)"
            strokeWidth=".8"
            opacity=".43"
            fill="none"
          />
          <path
            d="m1 22 5-1m9-14 6 1m3 30 8-2m5-15 7-1m-34 23 5-1"
            stroke="var(--zj-sun)"
            strokeWidth=".9"
            opacity=".6"
          />
        </pattern>
        <g id={id + '-pine'}>
          <path
            d="M-1 1q2-6 1-10l-3-7 1-6 2 1-1 5 3 6 4-3 4-1-6 4-2 2 1 8Zm0-13-7-2-5-3 6 2 5 1Z"
            fill="var(--zj-ink)"
          />
          <path
            d="m-18-16 4-2 2-2 3 1 3-1 5 3-7 1-4-1Zm8-7 3-1 3-3 4 1 2-1 5 2 4 2-8 1-4-1Zm13 8 3-3 3 1 2-2 4 1 5 3-7 1-4-1Z"
            fill="var(--zj-jade)"
          />
          <path
            d="m-15-18 5-2 3 1m4-6 4-1 5 2m2 7 3-1 4 1"
            fill="none"
            stroke="var(--zj-lichen)"
            strokeWidth=".85"
          />
        </g>
        <clipPath id={id + '-tower-outline'}>
          <path d={tower} />
        </clipPath>
        <g id={id + '-tower'} mask={paint('valley')}>
          <path d={tower} fill={paint('face')} />
          <g clipPath={paint('tower-outline')}>
            <path
              d="m20 104 7-16-2-12 7-20 1-20 8-13-3 38-5 15-1 20-7 14-4 34-6 11 3-36Zm14 72 8-29 2-36 7-15-2 37 2 15-7 25-4 31-9 24Zm-25 42 10-12 3-15-2 32-10 26Z"
              fill="var(--zj-sun)"
              opacity=".63"
            />
            <path
              d="m72 6 6 12-3 28-6 10 3 17-7 29 2 30-5 24 5-6 3-26-1-18 8-28-1-19 6-10 1-19Zm-22 52-3 22 1 19-4 13 3-3 5-18-1-8 3-26Zm27 104-7 20 1 25-4 20 6-9 4-30 4-11Z"
              fill="var(--zj-ink)"
              opacity=".7"
            />
            <path d={tower} fill={paint('grain')} />
            <g fill="none" stroke="var(--zj-ink)" strokeWidth="1.3" opacity=".72">
              <path d="m25 48 9 2 14-3 8 1m-37 38 12 1 8-3m-23 47 8 1 13-4 11 1m-34 33 9 2 15-3m24-62 12-2 7 1m-73 108 16-4 7 1" />
            </g>
            <g fill={paint('needles')}>
              <path d="m25 43 2-16 6-5 1-12 5-4 3 2 3-7 5 1 3-4 7 2 5-2 4 4 6-1 4 5 4 3 2 16-6-4-6 3-4-5-7 4-9-2-3 7-6-2-5 8-7 1Z" />
              <path d="m15 131 5-6 5-1 4-6 4 2 5-4 8 4-4 3-8 1-6 5-7-1Zm46-33 6-6 5 1 4-3 8 3-2 4-9-2Z" />
            </g>
          </g>
          <use href={ref('pine')} transform="translate(48 7) scale(.56)" />
          <use href={ref('pine')} transform="translate(65 4) scale(-.41 .41)" />
          <use href={ref('pine')} transform="translate(28 124) scale(.31)" />
        </g>
        <clipPath id={id + '-crag-outline'}>
          <path d={crag} />
        </clipPath>
        <g id={id + '-crag'} mask={paint('valley')}>
          <path d={crag} fill={paint('face')} />
          <g clipPath={paint('crag-outline')}>
            <path
              d="m24 65 12-8 1-10 8-8 7-14 3 11-8 24-9 14-6 18-8 8Zm37-5 10-17 2 18-6 22 1 17-8 12 3-24Zm-52 104 13-11 7-13 3-23 8-8-2 25-5 17-12 13-7 20Zm58-1 11-12 3-23 9-10-1 20-6 18-10 9-6 20Z"
              fill="var(--zj-sun)"
              opacity=".65"
            />
            <path
              d="m99 24-3 27 3 13-6 19 3 13-5 21 8-12 4-23-2-17 5-18-3-13Zm25 30-4 22 3 19-7 28 2 15 4-10 4-25-1-19 5-18Z"
              fill="var(--zj-ink)"
              opacity=".7"
            />
            <path d={crag} fill={paint('grain')} />
            <path
              d="m29 47 15 1 10-5 15 1 8-6m-54 40 11 2 19-5 14 1m-55 42 15-2 12-5 19-1m-54 47 12-1 13-6m49-52 15-4 7 1m-52 75 20-5 11 1"
              fill="none"
              stroke="var(--zj-ink)"
              strokeWidth="1.2"
              opacity=".7"
            />
            <path
              d="m24 69 5-27 7-7-1-10 6-4 2-9 10-6 5 1 10-8 6 1 7-5 7 2 5-5 9 2 4 4 6-1 6 6 10 1 5 7 5 2 1 8 9 9-9-2-4 4-11-4-4 4-9-3-7 6-9-1-6 7-9-1-8 7-10 1-7 9-8 1Z"
              fill={paint('needles')}
            />
            <path
              d="m9 158 3-12 5-4 1-5 5-2 4-5 5 2 10-6 6 3 5-3 8 4-6 4-16 3-6 7-7 1-6 8Zm69-57 9-11 7-2 6-6 6 2 7-4 9 7-9 2-7-1-9 7-8 1Z"
              fill={paint('needles')}
            />
          </g>
          <use href={ref('pine')} transform="translate(54 12) scale(.55)" />
          <use href={ref('pine')} transform="translate(82 3) scale(.76)" />
          <use href={ref('pine')} transform="translate(107 4) scale(-.47 .47)" />
          <use href={ref('pine')} transform="translate(124 16) scale(.32)" />
          <use href={ref('pine')} transform="translate(35 134) scale(-.44 .44)" />
          <use href={ref('pine')} transform="translate(104 87) scale(.36)" />
        </g>
        <clipPath id={id + '-spire-outline'}>
          <path d={spire} />
        </clipPath>
        <g id={id + '-spire'} mask={paint('valley')}>
          <path d={spire} fill={paint('face')} />
          <g clipPath={paint('spire-outline')}>
            <path
              d="m18 16 8-10-4 23 1 15-5 16 1 27-5 20 1-39-2-9 5-27Zm-9 126 8-18 3-17-2 33 3 14-7 19-3 28-2-17Z"
              fill="var(--zj-sun)"
              opacity=".76"
            />
            <path
              d="m30 9 6-6-2 26 5 10-5 17 1 22-5 16 2 26-6 12 1-22-2-13 5-25-2-21 5-15-4-11Z"
              fill="var(--zj-ink)"
              opacity=".76"
            />
            <path
              d="m15 30 10-1 9-4m-18 35 6 1 10-4m-21 45 9-3 8 1m-21 55 7-2 12 1m-20 37 12-1 6-3m10-45 6-3"
              fill="none"
              stroke="var(--zj-ink)"
              strokeWidth="1.5"
            />
            <path
              d="m17 14 0-9 5-4 1-6 7 2 4-2 4 3 4 1 1 6-7-2-4 3-7-1Zm-6 86 6-7 6 1 6-4 4 4-9 4-6-1Zm14 70 8-8 7 1 5-5 6 6-9 2-7-1Z"
              fill={paint('needles')}
            />
          </g>
          <use href={ref('pine')} transform="translate(24 1) scale(-.40 .4)" />
          <use href={ref('pine')} transform="translate(37 164) scale(.5)" />
        </g>
      </defs>

      {/* The far ridge and the silhouettes below it almost dissolve into the humid sky. */}
      <path
        d="M-15 89q27-6 46-20l22 2 13-6 21 5 16-4 24 7 21 13 24 5 31 18 17 3 31 12 15 1 22 8 16-5 14 2 20-13 24-6 25-15 29 5 20-4 18 6 14-1 16 7 18-3 10-7 10 1 21-13 13 2 20-8 16 1 23-12 15-1 25 7 22-4 28-17 28-5 12-7 14 1 22-10 18 2 24 12 24-4 19 8 13-1 20-14 16 2 25-15 24-3 18-10 14 2 27-14 17 3 20-12 40-3V640H-15Z"
        fill="var(--zj-distance)"
        opacity=".43"
      />
      <path
        d="M-10 154q34-25 51-21l16-15 19 6 11 16 6-4 14 17 14 3 6 19 13 9 9-8 8 3 6-21 10-4 7-20 10 1 8 14 3 26 12 11 5-18 12-5 3-24 9-5 8 5 2 28 9 13 9-8 7-22 12-1 9 16 5 27 14 12 12-10 13-31 9-5 6 5 7-14 8 2 7 14 7 36 12 16 19-9 9-18 11-1 7-31 5-4 4-14 9 2 10 20 2 25 10 14 9-3 11-23 8-4 13-22 9 2 4 11 11-5 11 11 8 22 11 5 8-16 4-28 10-7 8 4 4 25 11 11 5-30 11-7 7 4 4-31 8-7 7 5 9 23 6 28 15 8 8-16 11-2 6-27 12-3 7 8 8-4 16 11 7 16 10-9 10-23 14-2 9 8 9-17 14-4 10 3 12-13 17-3 17 13 16 3 13-9 14 4 19-23 11-3 16-19 19-4 18-14 18 5 17-11L1020 92V640H-10Z"
        fill="var(--zj-distance)"
        opacity=".78"
      />
      <ellipse cx="414" cy="262" rx="650" ry="126" fill={paint('fog')} />

      <g opacity=".47">
        <use href={ref('crag')} transform="translate(-74 166) scale(1.46 1.02)" />
        <use href={ref('tower')} transform="translate(132 210) scale(.54 .61)" />
        <use href={ref('crag')} transform="translate(298 188) scale(-.76 .88)" />
        <use href={ref('spire')} transform="translate(339 216) scale(.44 .70)" />
        <use href={ref('tower')} transform="translate(398 194) scale(.69 .70)" />
        <use href={ref('crag')} transform="translate(472 166) scale(1.22 1.02)" />
        <use href={ref('tower')} transform="translate(629 187) scale(.64 .85)" />
        <use href={ref('crag')} transform="translate(767 139) scale(1.55 1.25)" />
        <use href={ref('tower')} transform="translate(951 113) scale(.84 1.13)" />
      </g>
      <ellipse cx="438" cy="389" rx="633" ry="122" fill={paint('fog')} />
      <ellipse cx="875" cy="311" rx="281" ry="71" fill={paint('fog')} opacity=".81" />

      {/* Interlocking sandstone spurs frame a mist-filled passage through the centre. */}
      <path
        d="M-12 297q38-30 69-73l22 4 20 23 13 6 9 36 18 13 14 43 32 28 21 5 23 27 27 6 18 22 25 14 27 24 23 12 27 31 42 18 27 31 40 24 45 46H-12Z"
        fill="var(--zj-jade)"
      />
      <use href={ref('crag')} transform="translate(-51 167) scale(1.2 1.7)" />
      <use href={ref('tower')} transform="translate(76 238) scale(.63 1.25)" />
      <use href={ref('tower')} transform="translate(221 182) scale(.59 1.2)" />
      <use href={ref('crag')} transform="translate(161 265) scale(.94 1.21)" />
      <use href={ref('spire')} transform="translate(342 305) scale(.53 .86)" />
      <use href={ref('crag')} transform="translate(563 292) scale(-.71 1.04)" />
      <use href={ref('tower')} transform="translate(571 222) scale(.58 1.16)" />
      <use href={ref('crag')} transform="translate(803 233) scale(1.67 1.64)" />
      <ellipse cx="359" cy="516" rx="377" ry="126" fill={paint('fog')} />
      <ellipse cx="641" cy="442" rx="316" ry="89" fill={paint('fog')} />

      <path
        d="M519 632q61-44 105-119l26-16 11-24 22-16 13-23 17-9 17-28 23-12 18-34 34-19 17-29 23-10 15-35 36-13 18-37 24-9 16-23 32-6 13-22 37-3v449Z"
        fill="var(--zj-jade)"
      />
      <use href={ref('tower')} transform="translate(636 258) scale(.76 1.47)" />
      <use href={ref('spire')} transform="translate(697 114) skewX(-3) scale(1.23 1.9)" />
      <use href={ref('crag')} transform="translate(737 310) scale(1.55 1.63)" />
      <use href={ref('crag')} transform="translate(1050 187) scale(-1.4 1.96)" />
      <ellipse cx="510" cy="636" rx="262" ry="112" fill={paint('fog')} />
      <use href={ref('crag')} transform="translate(-108 305) scale(1.81 1.6)" />
      <use href={ref('tower')} transform="translate(65 381) scale(.99 1.36)" />
      <path
        d="M-12 441q31 14 50 42l19 2 10 13 16 3 13 12 17 2 10 15 18 6 15 14 19-1 13 11 12 2 21 13 23 3 23 15 21 1 19 10 24 2 19 12 32 7v30H-12Z"
        fill="var(--zj-ink)"
      />
      <g>
        <use href={ref('pine')} transform="translate(24 474) scale(1.53)" />
        <use href={ref('pine')} transform="translate(58 495) scale(-.93 .93)" />
        <use href={ref('pine')} transform="translate(128 538) scale(1.12)" />
        <use href={ref('pine')} transform="translate(189 566) scale(-.64 .64)" />
        <use href={ref('pine')} transform="translate(228 583) scale(.55)" />
      </g>
    </svg>
  );
}
