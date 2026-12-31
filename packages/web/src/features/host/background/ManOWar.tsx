import { useId } from 'react';

// Each fold runs from the scalloped crest to a different point on the inflated float.
const pleats = [
  [414, 140, 432, 156],
  [416, 128, 439, 151],
  [423, 116, 447, 148],
  [430, 105, 454, 142],
  [439, 97, 461, 139],
  [448, 86, 469, 132],
  [458, 79, 477, 128],
  [468, 71, 483, 125],
  [479, 69, 492, 124],
  [489, 64, 500, 122],
  [500, 65, 506, 125],
  [512, 68, 514, 126],
  [523, 72, 521, 129],
  [535, 72, 529, 127],
  [546, 76, 536, 132],
  [558, 81, 543, 133],
  [570, 87, 549, 137],
  [580, 92, 557, 139],
  [589, 98, 565, 141],
  [599, 104, 572, 145],
  [607, 111, 578, 147],
  [615, 118, 585, 151],
  [621, 127, 592, 156],
  [624, 136, 598, 160],
] as const;

const crest =
  'M416 157 C411 150 412 136 416 128 Q415 123 422 116 Q424 109 430 105 Q433 98 439 97 Q441 90 448 86 Q450 81 458 79 Q462 71 468 71 Q474 67 479 69 Q484 63 489 64 Q495 61 500 65 Q505 63 512 68 Q518 68 523 72 Q529 71 535 72 Q541 72 546 76 Q553 76 558 81 Q565 81 570 87 Q576 86 580 92 Q585 92 589 98 Q596 98 599 104 Q605 104 607 111 Q612 112 615 118 Q620 120 621 127 Q625 130 624 136 Q628 148 618 161';
const float =
  'M405 169 C411 159 415 157 423 150 C449 132 468 120 495 119 C531 116 550 129 577 138 C601 146 609 157 620 160 Q639 167 647 177 Q652 181 641 184 C616 189 586 183 560 185 C529 186 505 196 476 196 C454 196 434 190 419 192 Q395 195 398 184 Q399 176 405 169Z';

// In the swell's local coordinates the float sits just behind its near edge.
const swell =
  'M-350 209 C-70 211 175 155 313 169 S515 194 650 181 S882 153 1046 162 S1270 192 1400 184';
const nearEdge =
  'M-350 229 C-70 225 175 170 313 184 S515 213 650 196 S882 166 1046 184 S1270 210 1400 199';

const streamers = [
  'M483 200 C495 236 455 259 469 285 S499 327 475 350 C441 379 446 398 456 413 S453 448 432 459 S407 483 419 488',
  'M500 202 C522 246 468 272 487 307 C501 334 533 338 506 376 S482 431 508 460 C555 507 518 524 525 550 Q532 572 548 558',
  'M519 201 C497 247 547 254 530 282 S502 330 531 355 C554 378 543 411 566 429 S605 464 589 487 Q578 503 592 512',
  'M535 199 C561 227 515 260 546 291 S567 333 556 350 Q547 366 562 378',
  'M476 201 C470 238 450 248 457 264 S459 295 441 304 Q432 310 438 322',
] as const;

export function ManOWar() {
  const id = useId();
  const paint = (name: string) => `url(#${id}-${name})`;
  return (
    <svg
      className="workspace-wallpaper"
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 1000 580"
      preserveAspectRatio="xMidYMin slice"
    >
      <defs>
        <linearGradient id={id + '-sky'} x2=".15" y2="1">
          <stop stopColor="var(--pelagic-sky)" />
          <stop offset="1" stopColor="var(--pelagic-pearl)" />
        </linearGradient>
        <linearGradient
          id={id + '-sea'}
          gradientUnits="userSpaceOnUse"
          x1="530"
          y1="150"
          x2="585"
          y2="600"
        >
          <stop stopColor="var(--pelagic-water)" />
          <stop offset=".48" stopColor="var(--pelagic-depth)" />
          <stop offset="1" stopColor="var(--pelagic-trench)" />
        </linearGradient>
        <linearGradient
          id={id + '-surface'}
          gradientUnits="userSpaceOnUse"
          x1="510"
          y1="158"
          x2="510"
          y2="207"
        >
          <stop stopColor="var(--pelagic-blue)" />
          <stop offset=".46" stopColor="var(--pelagic-sky)" />
          <stop offset=".7" stopColor="var(--pelagic-pearl)" />
          <stop offset="1" stopColor="var(--pelagic-blue)" />
        </linearGradient>
        <linearGradient id={id + '-film'} x2=".14" y2="1">
          <stop stopColor="var(--pelagic-orchid)" stopOpacity=".72" />
          <stop offset=".21" stopColor="var(--pelagic-pearl)" stopOpacity=".35" />
          <stop offset=".68" stopColor="var(--pelagic-aqua)" stopOpacity=".58" />
          <stop offset="1" stopColor="var(--pelagic-violet)" stopOpacity=".87" />
        </linearGradient>
        <linearGradient id={id + '-float'} x2=".18" y2="1">
          <stop stopColor="var(--pelagic-pearl)" stopOpacity=".86" />
          <stop offset=".38" stopColor="var(--pelagic-sky)" />
          <stop offset=".66" stopColor="var(--pelagic-aqua)" />
          <stop offset=".9" stopColor="var(--pelagic-blue)" />
          <stop offset="1" stopColor="var(--pelagic-violet)" />
        </linearGradient>
        <radialGradient id={id + '-opal'} cx=".38" cy=".38" r=".63">
          <stop stopColor="var(--pelagic-pearl)" stopOpacity=".91" />
          <stop offset=".51" stopColor="var(--pelagic-pearl)" stopOpacity=".33" />
          <stop offset=".8" stopColor="var(--pelagic-orchid)" stopOpacity=".17" />
          <stop offset="1" stopColor="var(--pelagic-aqua)" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={id + '-silk'} x2=".5" y2="1">
          <stop stopColor="var(--pelagic-orchid)" />
          <stop offset=".46" stopColor="var(--pelagic-violet)" />
          <stop offset=".78" stopColor="var(--pelagic-orchid)" />
          <stop offset="1" stopColor="var(--pelagic-depth)" stopOpacity=".4" />
        </linearGradient>
      </defs>
      <rect width="1000" height="580" fill={paint('sky')} />
      <g transform="translate(-53 48) rotate(12 520 190)">
        <path fill={paint('surface')} d={swell + ' V990 H-350Z'} />
        <path fill={paint('sea')} d={nearEdge + ' V990 H-350Z'} />
        <g fill="none" strokeLinecap="round">
          {streamers.map((d, i) => (
            <g key={d}>
              <path d={d} stroke={paint('silk')} strokeWidth={i === 1 ? 4.8 : 2.5} />
              <path
                d={d}
                stroke="var(--pelagic-pearl)"
                strokeWidth=".85"
                strokeDasharray="1 4"
                opacity=".68"
              />
            </g>
          ))}
          <path
            stroke="var(--pelagic-violet)"
            strokeWidth="1.1"
            d="M473 205 C488 256 440 267 454 294 S481 340 466 363 S417 402 431 426 M521 204 C541 249 489 280 521 308 S552 355 541 375 C516 421 568 435 571 457 S563 492 584 504"
          />
        </g>
        {/* The short folded zooids gather under the float before the finer lines separate. */}
        {Array.from({ length: 14 }, (_, i) => {
          const x = 465 + i * 5.6;
          const length = 36 + 22 * Math.sin(i * 1.8) + 25 * Math.sin(i / 4);
          return (
            <path
              key={x}
              transform={`translate(${x} 205) scale(1 ${length / 64})`}
              fill={paint('silk')}
              d="M0 -6 C15 7 -5 13 3 21 S10 31 3 36 S-4 45 2 50 Q10 56 -1 64 Q4 55 -1 54 C-13 46 -3 40 -2 36 C3 30 -11 23 -7 16 S2 5 0 -6Z"
            />
          );
        })}
        <g fill="var(--pelagic-pearl)" opacity=".48">
          <path d="M40 184 Q122 169 182 169 Q118 173 67 183Z M225 171 Q276 166 314 173 Q281 169 245 173Z M704 179 Q787 162 835 163 Q778 168 737 176Z M937 167 Q993 161 1060 171 Q993 165 966 169Z" />
        </g>
        <path
          fill="var(--pelagic-violet)"
          opacity=".55"
          d="M390 190 Q423 186 447 191 T499 192 Q526 187 569 188 Q543 190 521 194 Q482 202 454 196 Q421 190 390 193Z"
        />
        <path fill={paint('film')} d={crest + ' Q525 192 416 157Z'} />
        {pleats.map(([x, y, endX, endY]) => (
          <g key={x}>
            <path
              fill="var(--pelagic-blue)"
              opacity=".55"
              d={`M${x} ${y + 1} Q${x + 1} ${y + 11} ${endX} ${endY} Q${endX - 7} ${endY - 3} ${x} ${y + 1}Z`}
            />
            <path
              fill="none"
              stroke="var(--pelagic-pearl)"
              strokeWidth="1.35"
              d={`M${x + 2} ${y + 3} Q${x + 4} ${y + 13} ${endX + 1} ${endY - 1}`}
            />
          </g>
        ))}
        <path d={crest} fill="none" stroke="var(--pelagic-orchid)" strokeWidth="2.1" />
        <path
          d={crest}
          fill="none"
          stroke="var(--pelagic-pearl)"
          strokeWidth="1.6"
          strokeDasharray="3 5 1 4"
        />
        <path fill={paint('float')} d={float} />
        <path fill={paint('opal')} d={float} />
        <g fill="var(--pelagic-pearl)" opacity=".47">
          <path d="M436 146 Q448 129 443 117 Q450 132 446 138Z M462 132 Q470 120 464 102 Q475 120 471 128Z M495 124 Q501 118 496 102 Q504 112 504 123Z M536 133 Q544 120 549 105 Q549 123 544 130Z M576 145 Q586 139 597 126 Q590 143 580 146Z" />
        </g>
        <path
          fill="var(--pelagic-violet)"
          opacity=".38"
          d="M400 183 Q414 181 433 185 T470 188 Q490 189 509 183 C525 179 537 184 555 181 Q577 177 596 181 Q572 181 555 185 Q532 183 509 188 Q477 198 451 192 T400 190Z"
        />
        <path
          fill="var(--pelagic-pearl)"
          opacity=".69"
          d="M414 168 Q427 142 462 135 Q434 146 426 160 Q419 171 414 168Z M470 138 Q475 127 484 128 Q483 133 480 138 Q481 147 470 138Z M499 125 Q516 120 534 128 Q512 124 499 125Z"
        />
        <path
          fill="var(--pelagic-orchid)"
          opacity=".73"
          d="M602 155 Q612 160 621 162 Q640 169 646 177 Q634 172 620 170Z"
        />
        <path
          fill="none"
          stroke="var(--pelagic-pearl)"
          strokeWidth="1.6"
          d="M398 190 Q412 193 428 189 M454 195 Q478 199 509 190 M573 185 Q591 182 613 185"
        />
        <path
          d="M363 185 C410 185 439 194 477 194 Q516 192 542 188 Q573 184 606 185 C580 187 559 186 535 192 Q498 203 459 198 Q406 188 363 185Z"
          fill="var(--pelagic-sky)"
          opacity=".76"
        />
      </g>
    </svg>
  );
}
