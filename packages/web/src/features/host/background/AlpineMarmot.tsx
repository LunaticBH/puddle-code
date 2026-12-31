import { useId } from 'react';

export function AlpineMarmot() {
  const id = useId();
  const paint = (name: string) => `url(#${id}-${name})`;
  return (
    <svg
      className="workspace-wallpaper"
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 1000 580"
      preserveAspectRatio="xMidYMid slice"
    >
      <defs>
        <linearGradient id={id + '-sky'} x1=".6" x2=".4" y2="1">
          <stop stopColor="var(--alp-sky)" />
          <stop offset=".85" stopColor="var(--alp-haze)" />
        </linearGradient>
        <linearGradient id={id + '-ridge'} x2=".25" y2="1">
          <stop stopColor="var(--alp-haze)" />
          <stop offset=".32" stopColor="var(--alp-distance)" />
          <stop offset="1" stopColor="var(--alp-slate)" />
        </linearGradient>
        <linearGradient id={id + '-meadow'} x2=".45" y2="1">
          <stop stopColor="var(--alp-grass)" />
          <stop offset="1" stopColor="var(--alp-slate)" />
        </linearGradient>
        <linearGradient id={id + '-stone'} x2=".7" y2="1">
          <stop stopColor="var(--alp-haze)" />
          <stop offset=".53" stopColor="var(--alp-distance)" />
          <stop offset="1" stopColor="var(--alp-slate)" />
        </linearGradient>
        <linearGradient id={id + '-coat'} x1=".75" x2=".22" y1=".05" y2=".94">
          <stop stopColor="var(--alp-buff)" />
          <stop offset=".29" stopColor="var(--alp-ochre)" />
          <stop offset=".66" stopColor="var(--alp-umber)" />
          <stop offset=".86" stopColor="var(--alp-ochre)" />
          <stop offset="1" stopColor="var(--alp-umber)" />
        </linearGradient>
        <linearGradient id={id + '-hood'} x1=".35" x2=".65" y2="1">
          <stop stopColor="var(--alp-slate)" />
          <stop offset=".28" stopColor="var(--alp-umber)" />
          <stop offset=".61" stopColor="var(--alp-buff)" />
          <stop offset="1" stopColor="var(--alp-ochre)" />
        </linearGradient>
        <linearGradient id={id + '-sleeve'} x1=".87" x2=".15" y2=".9">
          <stop stopColor="var(--alp-buff)" />
          <stop offset=".46" stopColor="var(--alp-ochre)" />
          <stop offset="1" stopColor="var(--alp-umber)" />
        </linearGradient>
      </defs>
      <rect width="1000" height="580" fill={paint('sky')} />
      {/* The head sits in an open saddle between the two distant ridgelines. */}
      <path
        fill="var(--alp-distance)"
        opacity=".45"
        d="M0 188 52 160 78 159 130 118 147 125 172 119 226 159 247 164 278 187 326 201 376 222 425 228 492 252 552 236 622 201 647 200 723 156 758 148 792 117 815 122 858 91 876 95 900 79 951 111 1000 102V580H0Z"
      />
      <path
        fill={paint('ridge')}
        d="M0 209 46 185 63 190 109 155 123 150 144 117 156 126 180 157 194 166 209 190 221 183 251 207 294 218 323 244 356 254 371 268 421 277 491 307 613 291 700 249 766 232 829 185 852 180 898 147 921 149 967 116 983 126 1000 117V580H0Z"
      />
      <path
        fill="var(--alp-haze)"
        opacity=".85"
        d="m55 201 54-46 14-5 21-33-7 27-12 14-2 11-16 7 5-11-25 19 2-5Zm89-84 12 9 24 31 14 9 15 24-22-17-4 1-13-17 2 10-15-14-6-21Zm71 78 6-12 30 24-20-10-4 3-8-10Zm647-10 36-38 23 2 46-33-15 20-11 4-17 18-4-4-22 2Zm105-69 16 10 17-9v11l-18 10-6-7Z"
      />
      <path
        fill="var(--alp-slate)"
        opacity=".22"
        d="m0 245 92-48-22 20 55-33-67 54-58 33Zm138-82-26 46-61 53 45-28 30-24 25-52Zm42 19 28 31 58 31-53-40Zm754-21-46 62-61 44 84-49 41-65Z"
      />
      <path
        fill="var(--alp-distance)"
        d="M0 255Q96 258 174 290T304 320Q407 346 502 324T692 263Q792 223 873 216T1000 177V580H0Z"
      />
      <path
        fill={paint('meadow')}
        d="M0 326Q56 310 121 321T257 346Q338 355 401 365Q510 380 633 311T835 241Q926 226 1000 183V580H0Z"
      />
      <path
        fill="var(--alp-distance)"
        opacity=".56"
        d="M0 351Q97 333 198 354T389 377Q293 377 201 361T0 365ZM392 378q95-7 198-54-95 49-198 54l-20 1Z"
      />
      <path
        fill="var(--alp-grass)"
        d="M0 398Q110 393 192 416T347 434Q467 433 586 389L1000 323V580H0Z"
      />

      {/* Granite planes wrap over the lip of the outcrop under the forepaws. */}
      <path
        fill={paint('stone')}
        d="m0 522 74-18 58-28 96 2 67-25 38-36 73-28 40 4 36-11 59 1 54-10 82-6 50-20 61-7 44-15 64 6 71-13 33 4V580H0Z"
      />
      <path
        fill="var(--alp-haze)"
        opacity=".57"
        d="m221 488 85-34 34-31 67-28 42 5 38-12 57 2 53-10-46 19-52 1-41 22-61-3-56 24Zm401-92 60-26 49-16 58-9 47-14 49 5-51 8-51 26-50 1Z"
      />
      <path
        fill="var(--alp-slate)"
        opacity=".65"
        d="m63 580 110-74 59-12 79-33-46 35-47 17-52 67Zm298 0 55-98 68-37 38-38 29-8-25 36-18 6-38 45-24 94Zm196 0 73-58 37-47 83-34 59-56 70-25 88-42-62 45-63 31-36 59-102 44-35 52-34 31Z"
      />
      <path
        fill="var(--alp-ink)"
        opacity=".22"
        d="m177 545 48-30 60-15-59 21Zm301-25 43-48 33-14-35 23Zm267-41 73-48 24-38-16 39Zm62 40 33-21 63-14 49-30-43 35-62 16Zm118-92 37-30 38-11v4l-36 11Z"
      />

      <g transform="translate(337 118)">
        <path
          fill="var(--alp-slate)"
          opacity=".57"
          d="M195 311q28-21 66-34l96-40 91-15-32 21-79 24-74 31-45 17Z"
        />
        {/* One continuous profile from the blunt muzzle to the low, rounded rump. */}
        <path
          fill={paint('coat')}
          d="M119 46Q122 37 144 32Q165 20 188 20Q209 19 224 29Q240 22 244 33Q247 41 240 49Q253 63 263 75Q283 88 305 101L301 97Q334 118 362 128Q402 139 431 157Q455 171 461 194Q469 210 463 224Q448 221 428 225Q401 230 383 241Q367 241 351 246Q341 258 328 269L303 276Q287 286 271 293Q252 301 241 311L224 316Q215 317 221 305Q211 300 204 283Q193 273 190 255Q179 241 176 220L173 224Q171 206 165 194Q160 179 162 158L159 163Q161 144 158 125Q157 107 150 98Q131 89 127 78Q119 73 121 63Q115 57 119 46Z"
        />
        {/* Broken bands on the back and haunch follow the lie of the guard hairs. */}
        <path
          fill="var(--alp-umber)"
          opacity=".44"
          d="M226 58Q249 64 264 84Q309 119 354 134L339 134Q368 144 379 155Q351 143 327 139L337 149Q288 130 267 118L274 131Q245 110 226 89Z"
        />
        <path
          fill="var(--alp-buff)"
          opacity=".6"
          d="M300 102Q328 121 364 131Q410 142 433 160Q408 147 387 147L403 156Q376 145 353 142L359 147Q324 135 301 122L314 125Z"
        />
        <path
          fill="var(--alp-ochre)"
          opacity=".77"
          d="M463 216Q450 197 418 189Q394 185 361 191Q385 179 411 182Q395 176 380 175Q425 171 449 195Q436 182 423 178Q454 187 463 216Z"
        />
        <path
          fill="var(--alp-umber)"
          opacity=".6"
          d="M380 208Q346 220 334 251L348 241 342 254Q360 244 375 242Q402 229 419 227Q389 226 372 233L377 226 366 230Z"
        />
        <path
          fill={paint('hood')}
          d="M120 45Q130 36 147 32Q175 15 204 22Q229 25 240 47Q252 65 266 78L257 77Q274 96 291 105Q280 104 275 101l9 12q-12-3-22-10l7 13q-11-4-21-12l6 17q-16-6-28-18 4 14 3 27l-6-7q0 12-4 23l-7-13-3 13q-5-18-16-28l-1 12q-12-12-16-28Q163 107 150 98Q128 88 127 77Q120 74 121 61Q116 55 120 45Z"
        />
        <path
          fill="var(--alp-buff)"
          opacity=".8"
          d="M119 49Q122 36 151 32Q164 29 175 26Q161 34 152 38Q144 46 143 55Q137 54 134 60Q126 66 121 61Z"
        />
        <path
          fill="var(--alp-umber)"
          opacity=".76"
          d="M132 69Q151 73 169 65Q181 63 193 64Q179 66 173 73Q158 82 145 82Q134 78 132 69Z"
        />
        <path fill="var(--alp-ochre)" d="M126 70q4 3 9 3l-2 5q-5-1-7-8Z" />
        <path fill="var(--alp-ink)" d="M118 47q3-4 11-3l6 3q-7 2-10 9l-3 1q-5-4-4-10Z" />
        <path fill="var(--alp-umber)" d="M170 37q5-14 15-13 8 2 8 10-10 7-23 3Z" />
        <path fill="var(--alp-ink)" d="M173 35q3-8 10-8 7 0 7 7-9 5-17 1Z" />
        <ellipse cx="185" cy="29" rx="2.5" ry="1.25" fill="var(--host-paper)" />
        <path
          fill="var(--alp-buff)"
          d="M218 38Q220 25 233 27Q249 26 243 41Q239 50 229 52L232 47Q241 42 239 33Q232 29 224 39Z"
        />
        <path fill="var(--alp-umber)" d="M223 40q5-11 13-8 7 5-4 15l-5 1 4-7Z" />
        <path
          fill="var(--alp-ink)"
          opacity=".66"
          d="M189 177Q201 185 202 211Q205 239 217 260L229 276 237 300 224 311Q207 300 202 277Q187 239 189 216Z"
        />
        <path
          fill={paint('sleeve')}
          d="M240 135Q260 143 277 169Q292 193 301 208L294 203Q303 224 305 242Q302 254 310 270Q314 278 309 283L300 282 290 288 281 287 269 298 263 295Q262 288 270 278Q272 266 260 254L263 262Q246 246 239 226Q230 209 229 195L224 200Q223 168 240 135Z"
        />
        <path
          fill="var(--alp-umber)"
          d="M271 278q10-5 17-5 12-9 22-2l4 6-7-1-7 7-5-2-8 6-5-1-13 11-5-2q1-9 7-17Zm-53 21q13-3 23-1l11-5-6 10-6 2-6 8-5-2-9 6-5-2Z"
        />
        <path
          fill="var(--alp-slate)"
          d="m268 290 3-4q-1 8-7 12ZM281 286l5-6q-1 7-6 10Zm17-6 4-5-1 6-4 3Zm-80 30 5-7q0 9-6 14Zm12-2 5-5-2 8-5 3Z"
        />
        <g fill="var(--alp-buff)" opacity=".38">
          <path d="M146 51q5-8 14-9-8 4-14 9Zm5 3q7-8 14-9-7 5-14 9Zm8 1q8-8 13-8Zm37-21q10-4 17-2-9 0-17 2Zm0 5q9-5 15-4Zm-25 43q9 4 16 3-6 4-16-3Zm8 6q11 3 19 1-8 5-19-1Z" />
          <path d="M243 80q13 6 21 14-11-6-21-14Zm-4 4q14 6 20 15Zm-51 69q7 16 7 26-4-12-7-26Zm-6 5q6 11 6 19Zm62 6q8 8 14 22-8-10-14-22Zm6-1q8 7 14 20Zm2 27q8 13 9 21-6-11-9-21Zm24 40q7 11 8 21Zm-4 1q7 11 7 18Z" />
          <path d="M303 145q22 6 35 18-15-9-35-18Zm15 1q14 4 24 12Zm24 12q12 3 24 12Zm44-8q12 1 24 8-12-4-24-8Zm13 9q16 4 25 10Zm12 3q11 2 18 8Zm-50 43q16-6 25-5-15 2-25 5Zm-5 4q16-5 23-4Z" />
        </g>
        <g fill="none" stroke="var(--alp-buff)" strokeLinecap="round" opacity=".61">
          <path d="M169 90q11 8 23 9m-5 2 12 5m-24-13 9 6m29-26 9 5m-6-1 13 9m7 10 10 6m6 1 11 9m35 20 19 10m-12-4 8 6m9-6 12 6m-67 44 8 12m-1-6 9 14m-6-1 4 10m69-43 13 5m-7-1 11 6" />
        </g>
        <path
          fill="none"
          stroke="var(--alp-ink)"
          strokeWidth=".7"
          opacity=".56"
          d="M142 63q-13-4-28-2m26 5q-17-2-30 3m34 0q-13 0-24 7"
        />
      </g>
      {/* Low grasses and spring gentians in a seam of the granite. */}
      <g transform="translate(243 479)">
        <path
          fill="var(--alp-grass)"
          d="m-48 11 16-5-9-10 15 9-1-13 5 12L-15-4l-4 10L0 0l-7-15 12 13 3-26 2 24 11-15-5 14 17-11-11 12 30-6-32 10-37 7Z"
        />
        <path fill="none" stroke="var(--alp-grass)" strokeWidth="2" d="m2 2-9-19M9-2q5-12 17-22" />
        <path
          fill="var(--wall-hue)"
          d="m-7-16-7-6 4 1-1-6 4 4 2-8 2 7 4-3-3 8Zm31-6-4-9 4 3 2-7 2 6 5-5-2 7 6-2-8 7Z"
        />
        <path fill="var(--alp-buff)" d="m-8-23 2 4 3-5-3 1Zm33-6 1 4 3-5Z" />
      </g>
    </svg>
  );
}
