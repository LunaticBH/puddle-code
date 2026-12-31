import { useId } from 'react';

// Broad gullies cut the face below the nearly level marine terrace.
const bluff =
  'M298 469l4-51-1-27 11-6 17-2 6-13 22-2 15 2 43-4 20 3 39-4 34 2 36-3 48 3 58-2 36 4 54-2 33 1 24-5 49-3 31-11 34-5 39-11 23-3 34-17 22-7v208l-60-7-27-3-17 2-26-3-29 1-15-4-52-1-21-5-31 3-20-2-11-7-13 4-18-2-16 1-32-4-14 2-50-2-41 1-38-6-13 1-30-4-25 1-16-5-27 2-16-4-24 4-19-3-16 1Z';

export function HalfMoonBay() {
  const id = useId();
  const paint = (part: string) => 'url(#' + id + '-' + part + ')';

  return (
    <svg
      aria-hidden="true"
      focusable="false"
      className="workspace-wallpaper"
      viewBox="0 0 1024 683"
      preserveAspectRatio="xMidYMid slice"
    >
      <defs>
        <linearGradient id={id + '-sky'} x2=".055" y2="1">
          <stop stopColor="var(--bay-sky)" />
          <stop offset=".48" stopColor="var(--bay-upper-glow)" />
          <stop offset=".77" stopColor="var(--bay-lower-glow)" />
          <stop offset="1" stopColor="var(--bay-horizon)" />
        </linearGradient>
        <linearGradient id={id + '-water'} x1="0" y1="0" x2=".17" y2="1">
          <stop stopColor="var(--bay-distance)" />
          <stop offset=".14" stopColor="var(--bay-water)" />
          <stop offset=".60" stopColor="var(--bay-water)" />
          <stop offset="1" stopColor="var(--bay-haze)" />
        </linearGradient>
        <linearGradient id={id + '-rock'} x1=".12" y1="0" x2=".2" y2="1">
          <stop stopColor="var(--bay-rim)" />
          <stop offset=".42" stopColor="var(--bay-clay)" />
          <stop offset=".86" stopColor="var(--bay-clay)" />
          <stop offset="1" stopColor="var(--bay-shale)" />
        </linearGradient>
        <linearGradient id={id + '-wash'} x1=".8" y1="0" x2=".23" y2="1">
          <stop stopColor="var(--bay-water)" />
          <stop offset=".62" stopColor="var(--bay-haze)" />
          <stop offset="1" stopColor="var(--bay-foam)" />
        </linearGradient>
        <pattern id={id + '-ripples'} width="157" height="15" patternUnits="userSpaceOnUse">
          <path
            d="M-6 6q16 0 33-2m11-1 14-1m17 8q24 1 43-2m21-4 18-1m-127 11 20-1"
            fill="none"
            stroke="var(--bay-foam)"
            strokeWidth="1"
          />
        </pattern>
        <clipPath id={id + '-face'}>
          <path d={bluff} />
        </clipPath>
      </defs>

      <path d="M0 0h1024v322H0Z" fill={paint('sky')} />
      <g fill="var(--bay-foam)" opacity="var(--bay-starlight)">
        <circle cx="126" cy="56" r=".95" />
        <circle cx="186" cy="88" r=".65" />
        <circle cx="484" cy="54" r=".7" />
        <circle cx="709" cy="75" r=".85" />
        <circle cx="955" cy="24" r="1" />
      </g>
      {/* The distant hills taper into the ocean horizon. */}
      <path
        d="m288 309 8-7 22-2 13 1 31-4 29 3 11-3 29-1 20-3 38 1 30-4 17 2 19-3 30 3 23-2 30 1 35-6 32-11q47-16 84-9l24-8 36-5 23-1 28-8 29-10 10 1 23-7 14 2 26-7 Q1026 215 1060 209 V318 H288Z"
        fill="var(--bay-distance)"
      />
      <path
        d="m544 310 66-4 28-4 32 1 36-4 50-2 29-6 22-2 29-6 28 1 48-12 39-3 30-8 43-3 Q1047 254 1060 250 V323 H544Z"
        fill="var(--bay-water)"
        opacity=".43"
      />

      <path d="M0 308h1024v375H0Z" fill={paint('water')} />
      <path
        d="M0 310q123-1 210 1t285 0M25 322l91-1m22 1 79-1m98 4 111-2"
        fill="none"
        stroke="var(--bay-foam)"
        strokeWidth="1"
        opacity=".45"
      />
      <path d="M0 328h1024v355H0Z" fill={paint('ripples')} opacity=".28" />
      <path
        d="M0 426q62 3 144-1t98 0q-47 5-122 5t-120 2Zm0 73q104 4 183-1 91-6 160-1-43 0-134 6Q90 512 0 505Z"
        fill="var(--bay-haze)"
        opacity=".4"
      />

      {/* Each successive terrace is lower in contrast across the bay. */}
      <path
        d="m544 346 5-20 12-13 61 1 78-2 44-3 82 2 55-5 74 1 69-15v62Z"
        fill="var(--bay-clay)"
      />
      <path
        d="m545 331 16-18 75 2 91-5 88 1 69-5 65 1 75-15v19l-99 9-61 2-79 1-56-1-58 3-38-3-38 1-20-3-10 5Z"
        fill="var(--bay-grass)"
      />
      <path
        d="m553 345 15-17 7-3 7 1-4 5-4 1-5 13Zm38 0 6-15 10-5 13-1-8 9-4 11Zm68-1 17-16 19-2-10 7-6 11Zm94-1 8-16 10-1-3 16Z"
        fill="var(--bay-rim)"
        opacity=".76"
      />
      <path
        d="m344 368 7-9 47-1 31-2 5-6 56-2 29-3 58 1 57-3 66 2 53-2 69 1 76-11 38 1 45-11 43-8v71l-680-1Z"
        fill="var(--bay-grass)"
      />
      <path
        d="M350 361q85-4 128-2l116-5 95 2 94-3-76 6-135-1-106 5-78-1Z"
        fill="var(--bay-rim)"
        opacity=".56"
      />
      <path
        d="M903 337q23-4 43-14l13-4 10-5 8 1 9-10 5 1 11-10 4 2 9-10 9-3 15-1 21-9v61q-58-7-92-2l-40 6Z"
        fill="var(--bay-shale)"
      />

      <path d={bluff} fill={paint('rock')} />
      <g clipPath={paint('face')}>
        <g fill="var(--bay-shale)">
          <path d="m285 479 30-25 6-27 7-15 2-21 10-6-5 21-2 36 8-13-5 24-8 19Z" opacity=".72" />
          <path d="m390 480 21-18 9-19 11-14 7-40 8-5-4 36-3 22 7-6-8 24 9 20Z" opacity=".66" />
          <path d="m459 491 31-10 31-21 15-17 12-17 6-23 12-16 18-4 14 5 2 17 21 33 8 21 24 30-34 7Z" />
          <path
            d="m680 505 27-13 15-17 7-33 12-34 4-23 16-4-4 23 4 27 11 29 7 20 14 22Z"
            opacity=".91"
          />
          <path d="m896 509 17-24 4-20 8-21 7-45 7-9-3 47 3 16-4 29 12 30Z" opacity=".62" />
        </g>
        <g fill="var(--bay-rim)" opacity=".7">
          <path d="m345 389 10-4-7 22-5 6Zm22-7 16-3-4 11-6 6-5 19-4 5 3-27Zm81 3 20-5-6 18-9 9 1-12-6 5Zm41 4 21-8-6 13-9 9-8 28-4 7 5-31Zm176-6 17 1-5 18-4 5 2 26-4 9-2-30 2-22Zm21 3 12-1-4 23-1 34-4-18Zm124-7 11-1-5 12-6 6Zm32 6 14-4-6 21 2 23-5 12-3-24 2-16Zm124-18 15-4-5 17-9 13Z" />
        </g>
        <path
          d="m297 389 35-13 26-7 45 3 58-5 42 2 53-3 40 3 60-2 38 3 45-3 39 1 41-4 37-6 62-16 53-7 62-23v63l-41 10-29-2-19 5-39-3-23 3-38-4-26 4-32-1-28 5-25-3-22 3-39-3-25 1-20-3-33 4-17-1-49 3-25-4-48 2-41-3-22 4-34-1-29 3-14-2-35 3Z"
          fill="var(--bay-grass)"
        />
        <g fill="none" stroke="var(--bay-shale)" strokeWidth="1.7" opacity=".58">
          <path d="m352 388-4 15-5 6m38-22-4 18-6 8-2 17m44-40-4 11-1 17m63-28-2 9-8 18-3 21m58-49-3 13-8 7-1 10m15 19-7 6-3 8m99-65 5 14 1 15 6 7m22-30-2 14 5 17 1 14m45-44-3 7 1 19m76 5 4 17 8 14m17-70-4 20 4 15m22-32 2 23-4 16m56-41-3 17-9 14 1 14m90-61-7 19 1 20-5 17" />
        </g>
      </g>
      <path
        d="m124 468 13-5 25 1 11-5 13-1 12 6 25 1 13-3 28 2 26-4 13 3 11 7-41 3-26-2-27 3-37-4-29 3Zm108-17 10-7 10-5 7-11 15-3 7 10 14 4 9 13-37 3Zm25 39 23-5 25 1 21-5 32 2 24 8-51 3-35-3Z"
        fill="var(--bay-shale)"
      />
      <path
        d="m117 470 12 2 17-1m16 3 25-2 20 1m24-21 17 2m13 38 25-1m67 3 32-2 17 1"
        fill="none"
        stroke="var(--bay-foam)"
        strokeWidth="1.7"
      />

      {/* Broken crests approach the viewer and arc into the wet sand. */}
      <path
        d="M1024 548q-58 7-90 34-36 30-113 47-64 15-132 22-66 8-125 32h460Z"
        fill={paint('wash')}
      />
      <path
        d="M1024 559q-75 13-102 42-32 25-121 47-53 12-123 20l-68 15h414Z"
        fill="var(--bay-clay)"
      />
      <path d="M1024 577q-45 8-75 27-83 52-189 67l-55 12h319Z" fill="var(--bay-haze)" />
      <path d="M1024 596q-47 9-72 25-56 35-158 62h230Z" fill="var(--bay-rim)" opacity=".68" />
      <g fill="var(--bay-foam)">
        <path
          d="M575 533q35-14 76-14l17-5 27 2 29-2 21 4 30-1q47 3 85-1l47-4q-42 9-101 13l-60 2-40-2-40 4-40 1Z"
          opacity=".84"
        />
        <path
          d="M0 596q100-7 165-21l55-4 34-7 42-2 31-6 65-2 40-5q61-1 129-7-49 12-114 14l-42 6-48 1-37 5-43 2-36 8-40 2Q100 596 0 601Z"
          opacity=".68"
        />
        <path d="M0 647q72-10 126-17l57-9 29 1 40-9 41 1 39-6 46 2 68-8 60 2q-52 3-86 9l-44 1-36 7-46-1-50 8-38 1q-109 14-206 30Z" />
        <path d="M508 678q51-17 128-20 91-7 150-22l44-9 45-17q-39 22-76 31-66 17-129 23-55 5-94 17l-18 2h-66Z" />
      </g>
      <g fill="none" stroke="var(--bay-foam)" strokeLinecap="round" opacity=".74">
        <path
          d="M7 547q47-4 81-4m12-2 43-3m83 18 52-3m5-2 34-2m-306 68q89-7 134-18m8-1 44-6m143 6q49-7 93-6m53-28 38-3m24-4 42-2m104 0q73 3 125-8m10-2 27-5m-177 95q87-9 146-25m12-4 43-14"
          strokeWidth="2"
        />
        <path
          d="M50 673q39-8 72-9m11-3 46-6m65-13q46-7 82-8m29-4 26-3m120 8q53-2 99-11m227-56 39-4 37-7m13-4 39-8"
          strokeWidth="2.6"
        />
      </g>
    </svg>
  );
}
