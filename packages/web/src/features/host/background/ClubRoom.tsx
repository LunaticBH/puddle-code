import { useId } from 'react';

const bookHeights = [48, 53, 51, 54, 46, 49, 57, 58, 56, 60, 54, 62, 63, 64, 57, 60, 52];
const ropeLoops = [
  'M436 185C429 252 414 373 429 435S503 505 505 428Q506 347 485 237',
  'M440 186C430 290 420 374 436 431S501 489 500 426Q499 342 481 236',
  'M444 185C434 297 427 376 442 429S495 478 494 420Q492 331 477 237',
  'M447 185C440 303 434 379 449 425S490 463 488 416Q487 334 473 236',
  'M451 185C445 300 441 377 456 418S485 453 482 410Q478 322 469 235',
];

export function ClubRoom() {
  const id = useId();
  const href = (part: string) => '#' + id + '-' + part;
  const paint = (part: string) => 'url(' + href(part) + ')';

  return (
    <svg
      aria-hidden="true"
      focusable="false"
      className="workspace-wallpaper"
      viewBox="0 0 872 575"
      preserveAspectRatio="xMidYMid slice"
    >
      <defs>
        <radialGradient id={id + '-alcove'} cx=".55" cy=".66" r=".78">
          <stop stopColor="var(--club-amber)" />
          <stop offset=".48" stopColor="var(--club-wood)" />
          <stop offset="1" stopColor="var(--club-ink)" />
        </radialGradient>
        <linearGradient id={id + '-edge'} x2="1" y2=".08">
          <stop stopColor="var(--club-wood)" />
          <stop offset=".5" stopColor="var(--club-amber)" />
          <stop offset="1" stopColor="var(--club-wood)" />
        </linearGradient>
        <linearGradient id={id + '-shade'} x1="0" x2=".76" y1=".16" y2=".9">
          <stop stopColor="var(--host-paper)" />
          <stop offset=".49" stopColor="var(--club-paper)" />
          <stop offset="1" stopColor="var(--club-amber)" />
        </linearGradient>
        <radialGradient id={id + '-glow'}>
          <stop stopColor="var(--club-amber)" stopOpacity=".55" />
          <stop offset=".56" stopColor="var(--club-amber)" stopOpacity=".18" />
          <stop offset="1" stopColor="var(--club-amber)" stopOpacity="0" />
        </radialGradient>
        <pattern id={id + '-pages'} width="34" height="5.4" patternUnits="userSpaceOnUse">
          <path
            d="M0 1h13m2 0h6m2 0h10M1 3.6h9m3 0h16"
            stroke="var(--club-wood)"
            strokeWidth=".75"
          />
        </pattern>
        <pattern
          id={id + '-braid'}
          width="5"
          height="5"
          patternUnits="userSpaceOnUse"
          patternTransform="rotate(34)"
        >
          <path d="M0 1h5" stroke="var(--club-paper)" strokeWidth="1.35" />
          <path d="M0 2.5h5" stroke="var(--club-brass)" strokeWidth=".7" />
        </pattern>
        <g id={id + '-icefall'}>
          <rect width="88" height="106" fill="var(--club-binding)" />
          <path d="M0 6 14 0l6 16 13-5 7 10 12-4 10 6 9-14L88 3v103H0Z" fill="var(--club-ink)" />
          <path
            d="m11 4 9 12 13-5 7 10 12-4 5 9-12 1-5 13-9 5 1 13-11 3-5 16-10 9 12-24 7-9-2-11 7-12 1-11-9 4Zm52 21 8-16 7-3-6 23-8 12-1 19-10 9 4-20-4 2 8-17Z"
            fill="var(--club-paper)"
          />
          <path d="m5 106 23-23 11-3 10-14 10 4 10-12 19-14v62Z" fill="var(--club-wall)" />
          <path
            d="m25 106 20-14 6 2 7-11 11-2 19-20v11L72 88l-9 1-11 12Z"
            fill="var(--club-paper)"
            opacity=".62"
          />
        </g>
        <g id={id + '-certificate'}>
          <rect width="78" height="125" fill="var(--club-ink)" rx="1" />
          <rect x="3.5" y="3" width="71" height="118" fill="var(--club-paper)" />
          <rect
            x="8"
            y="9"
            width="62"
            height="104"
            fill="none"
            stroke="var(--club-brass)"
            strokeWidth=".9"
          />
          <circle cx="39" cy="20" r="6" fill="none" stroke="var(--club-brass)" />
          <path d="m34 22 4-6 2 3 2-1 2 4Z" fill="var(--club-wood)" />
          <path d="M18 34h43m-34 4h26m-31 9h36" stroke="var(--club-wood)" strokeWidth="1.35" />
          <path d="M15 55h48v34H15Zm5 40h24v4H20Z" fill={paint('pages')} />
          <path
            d="m43 104 5-3-2 4 6-2 5 1"
            fill="none"
            stroke="var(--club-wood)"
            strokeWidth=".85"
          />
        </g>
        <g id={id + '-peaks'}>
          <path d="M0 0h80v108H0Z" fill="var(--club-wall)" />
          <path d="m0 64 18-27 9 11L43 9l8 20 8 6 21 34v39H0Z" fill="var(--club-paper)" />
          <path
            d="m0 73 18-36-5 26 10-10 4-5 2 8 14-47-3 37-9 23 15-14 5-26 8 6L49 68l13-9 18 10v39H0Z"
            fill="var(--club-binding)"
          />
          <path d="m0 88 20-17 10 4 17-20-7 29 17-11 6-13 17 17v31H0Z" fill="var(--club-ink)" />
          <path
            d="m9 97 18-13 8 1 12-9m2-28 5-9m-28 26 6-13"
            fill="none"
            stroke="var(--club-paper)"
            strokeWidth="1"
            opacity=".62"
          />
        </g>
        <g id={id + '-lamp-head'}>
          <path d="M-2 9-7-4l3-4 6-1 6 5L3 9Z" fill="var(--club-brass)" />
          <path
            d="M-6-3C-15-9-23-25-28-46Q-21-55 1-56q20-1 27 6C24-31 13-10 6-4Q1-1-6-3Z"
            fill={paint('shade')}
          />
          <path d="M-28-46q20-15 56-4-24-3-47 6Z" fill="var(--host-paper)" opacity=".7" />
        </g>
      </defs>

      {/* Framed expedition photographs on the plaster wall. */}
      <path d="m666 115 53-43 58 43" fill="none" stroke="var(--club-wood)" strokeWidth="1.2" />
      <g transform="translate(622 112) rotate(1)">
        <rect width="208" height="141" fill="var(--club-ink)" rx="1.5" />
        <path d="M9 11h190v119H9Z" fill="var(--club-brass)" />
        <use href={href('peaks')} transform="translate(15 17) scale(1.03 .98)" />
        <use href={href('icefall')} transform="translate(105 17)" />
        <path d="M9 11h190" stroke="var(--club-paper)" opacity=".45" />
      </g>
      <g transform="translate(451 65) rotate(-1.5)">
        <rect width="129" height="105" fill="var(--club-ink)" />
        <rect x="6" y="6" width="117" height="93" fill="var(--club-paper)" />
        <use href={href('peaks')} transform="translate(13 15) scale(1.29 .69)" />
        {[43, 55, 66, 79, 91].map((x, i) => (
          <g key={x} transform={`translate(${x} ${68 + (i % 2) * 4})`} fill="var(--club-wood)">
            <circle cy="-9" r="2.8" />
            <path d="M-4 0v-5l2-2h4l2 2 1 7H2l1 7H0l-1-7-1 7h-3Z" />
          </g>
        ))}
      </g>

      {/* Archive journals and spiral bindings across two bays of timber shelving. */}
      <path d="M-40 0H39v575h-79ZM35 188h430v387H35Z" fill="var(--club-ink)" />
      <path d="M44 210h404v137H44ZM44 368h404v132H44Z" fill={paint('alcove')} />
      <path d="M38 189h420v22H38Zm1 154h421v12H39Zm0 156h422v12H39Z" fill="var(--club-wood)" />
      <path d="M38 190h420v6H38Zm1 153h421v4H39Zm0 155h422v3H39Z" fill={paint('edge')} />
      <path d="M448 193h14v381h-14Z" fill="var(--club-wood)" />

      <g transform="translate(222 25) rotate(1)">
        <path d="m0 0 82 3v160L0 160Z" fill="var(--club-binding)" />
        <path d="M3 4 78 6M3 154l75 4" fill="none" stroke="var(--club-brass)" strokeWidth="1.3" />
        <circle cx="41" cy="62" r="28" fill="var(--club-ink)" />
        <path d="m17 73 12-14 4 4 10-22 7 23 5-9 10 17q-24 19-48 1Z" fill="var(--club-brass)" />
      </g>
      <path d="m68 178 35-8 8-30 14-10 16 4 17 19-6 11-13-2-19 16-43 6Z" fill="var(--club-wood)" />
      <path
        d="m107 145 9-11 10-3 29 19-3 3-26-16-10 1Zm-37 35 48-6 20-12 11 2-28 16-50 5Z"
        fill="var(--club-brass)"
      />

      {bookHeights.map((height, i) => (
        <g key={i} transform={`translate(${131 + i * 14} 301)`}>
          <path
            d={`M0 0v-${height}l12 -1 1 ${height + 1}Z`}
            fill={i % 4 === 0 ? 'var(--club-brass)' : 'var(--club-paper)'}
          />
          <path
            d={`M2 -2v-${height - 5}m7 0v${height - 6}`}
            stroke="var(--club-wood)"
            opacity=".38"
            strokeWidth=".85"
          />
        </g>
      ))}
      {[144, 182, 219, 256, 293, 330, 367].map((x) => (
        <g key={x} transform={`translate(${x} 299)`}>
          <rect width="35" height="43" rx="1" fill="var(--club-paper)" />
          <path d="M5 4v34" stroke="var(--club-brass)" strokeWidth=".7" />
          <path d="M1 3v36" stroke="var(--club-ink)" strokeWidth="2.5" strokeDasharray="2 1.4" />
          <path d="M13 29h13m-10 2h6" stroke="var(--club-brass)" strokeWidth=".7" />
        </g>
      ))}
      <use href={href('certificate')} transform="matrix(1,-.025,.15,1.05,40,211)" />
      <use href={href('certificate')} transform="matrix(1.26,-.055,.06,1.06,41,373)" />
      {[280, 292, 305, 323, 343, 355, 370, 386, 402, 416].map((x, i) => (
        <g key={x} transform={`translate(${x} 497) rotate(${i < 3 ? 4 : 1})`}>
          <path d="M0 0v-106l10-1V0Z" fill={i % 3 ? 'var(--club-wood)' : 'var(--club-binding)'} />
          <path d="M2-98h6m-6 3h6m-6 80h6" stroke="var(--club-brass)" strokeWidth=".8" />
        </g>
      ))}

      {/* Lower bookcase, with a leaning picture and a stack of worn hardbacks. */}
      <path d="M511 439h375v150H511Z" fill="var(--club-ink)" />
      <path d="M509 435h375v13H509Z" fill="var(--club-wood)" />
      <path d="M511 435h370v3H511Z" fill={paint('edge')} />
      <g transform="translate(613 330) skewX(4)">
        <rect width="80" height="88" fill="var(--club-wood)" />
        <rect x="5" y="5" width="70" height="76" fill="var(--club-paper)" />
        <use href={href('peaks')} transform="translate(16 12) scale(.60 .53)" />
      </g>
      <g transform="translate(775 313)">
        <path d="m0 2 47-4 12-39 40-2v165H9Z" fill="var(--club-ink)" />
        <path d="m4 6 2 110m46-151 3 139" stroke="var(--club-brass)" opacity=".55" />
      </g>
      <g transform="translate(565 384) rotate(-2)">
        <path d="M0 0h63v43H0Z" fill="var(--club-paper)" />
        <path d="M4 5h54v31H4Z" fill="none" stroke="var(--club-brass)" strokeWidth=".7" />
        <path d="m37 14 5-5 4 2 3-5 7 8-7-2-5 3Z" fill="var(--club-wood)" />
        <path d="M8 22h38m-38 3h24m-24 5h29" stroke="var(--club-brass)" strokeWidth=".75" />
      </g>
      {[0, 1, 2].map((i) => (
        <g key={i} transform={`translate(${633 + i * 12} ${428 - i * 14}) rotate(${i * 2 - 3})`}>
          <path d="M0 0q-4-7 1-12h76l20 4-6 11Z" fill="var(--club-paper)" />
          <path d="M0 0l90 3 8-4v4l-8 4L-1 3Zm0-12h77l20 4-7 2-90-4Z" fill="var(--club-binding)" />
        </g>
      ))}
      {[531, 553, 577, 604, 631, 655].map((x, i) => (
        <g key={x} transform={`translate(${x} 475) rotate(${i % 2 ? -6 : -3})`}>
          <rect
            width="21"
            height="114"
            rx="2"
            fill={i % 3 ? 'var(--club-binding)' : 'var(--club-wood)'}
          />
          <path
            d="M3 6h15M4 14h13m-11 3h9m-12 78h15"
            stroke="var(--club-brass)"
            strokeWidth="1.2"
          />
        </g>
      ))}

      <ellipse cx="352" cy="342" rx="246" ry="178" fill={paint('glow')} />
      {/* Long doubled coils with visible lay and a bound crown. */}
      <g fill="none" strokeLinecap="round">
        {ropeLoops.map((d) => (
          <g key={d}>
            <path d={d} stroke="var(--club-wood)" strokeWidth="7.8" />
            <path d={d} stroke="var(--club-cord)" strokeWidth="5.7" />
            <path d={d} stroke={paint('braid')} strokeWidth="4.5" opacity=".76" />
          </g>
        ))}
        <path d="M415 183q9-40 24-62 13-17 33 3l11 18" stroke="var(--club-brass)" strokeWidth="6" />
        {Array.from({ length: 9 }, (_, i) => (
          <g key={i} transform={`translate(0 ${i * 4.7})`}>
            <path
              d="M413 154q14 5 32-6l5 5q-17 13-36 8Z"
              fill="var(--club-cord)"
              stroke="var(--club-wood)"
              strokeWidth="1"
            />
            <path d="m418 157 4 2m4-4 4 2m5-5 4 2" stroke="var(--club-paper)" strokeWidth="1.5" />
          </g>
        ))}
      </g>
      <g transform="rotate(-9 475 183)">
        <path d="M443 198q-1-40 15-56 11-11 27-7 22 6 25 57l-12 13Z" fill="var(--club-binding)" />
        <path d="M457 142q23-15 30 48" fill="none" stroke="var(--club-wood)" strokeWidth="1.6" />
        <path
          d="M443 194q30 11 63-3l-1 13q5 23-3 39-22 7-41-5-13-17-18-44Z"
          fill="var(--club-ink)"
        />
        <path d="m465 183 23 1v7l-23-1Z" fill="var(--club-brass)" />
        <path d="m475 183 4-5 4 5" fill="var(--club-paper)" />
      </g>

      {/* Five frosted shades branch from the same brass floor standard. */}
      <path
        d="M357 575v-123m1 3C354 382 331 350 299 326m60 129q8-83 37-133m-36 134q6-82 78-85m-81 80q-13-97-73-49m73 52q-20-80-91 11"
        fill="none"
        stroke="var(--club-ink)"
        strokeWidth="4.2"
      />
      <path
        d="M357 575v-123m1 3C354 382 331 350 299 326m60 129q8-83 37-133m-36 134q6-82 78-85m-81 80q-13-97-73-49m73 52q-20-80-91 11"
        fill="none"
        stroke="var(--club-brass)"
        strokeWidth="1.8"
      />
      <rect x="350" y="449" width="16" height="25" rx="4" fill="var(--club-wood)" />
      <path d="M353 451v19" stroke="var(--club-amber)" strokeWidth="1.7" />
      <use href={href('lamp-head')} transform="translate(298 325) rotate(-39) scale(1.08 1.38)" />
      <use href={href('lamp-head')} transform="translate(397 323) rotate(15) scale(1.14 1.18)" />
      <use href={href('lamp-head')} transform="translate(439 371) rotate(83) scale(1.17 1.20)" />
      <use href={href('lamp-head')} transform="translate(283 403) rotate(-113) scale(.98 1.13)" />
      <use href={href('lamp-head')} transform="translate(265 462) rotate(-148) scale(.92 1.34)" />
    </svg>
  );
}
