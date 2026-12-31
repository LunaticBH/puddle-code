import { useId } from 'react';

// Perspective shortens each successive truss bay towards Yerba Buena Island.
const bays = Array.from(
  { length: 37 },
  (_, index) => -87 + (985 * (1 - 0.962 ** index)) / (1 - 0.962 ** 36),
);
const deck = (x: number) => 183 + 0.12 * x;
const soffit = (x: number) => 222 + 0.08 * x;

export function SanFrancisco() {
  const id = useId();
  const paint = (part: string) => `url(#${id}-${part})`;
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      className="workspace-wallpaper san-francisco-art"
      viewBox="0 45 803 407"
    >
      <defs>
        <linearGradient
          id={id + '-bay'}
          gradientUnits="userSpaceOnUse"
          x1="0"
          y1="347"
          x2="30"
          y2="510"
        >
          <stop stopColor="var(--sf-horizon)" />
          <stop offset=".31" stopColor="var(--sf-tide)" />
          <stop offset="1" stopColor="var(--sf-bay)" />
        </linearGradient>
        <linearGradient id={id + '-pier'} x2=".15" y2="1">
          <stop stopColor="var(--sf-rim)" />
          <stop offset=".19" stopColor="var(--sf-shed)" />
          <stop offset="1" stopColor="var(--sf-steel)" />
        </linearGradient>
        <linearGradient id={id + '-gleam'} x2="0" y2="1">
          <stop stopColor="var(--sf-lamp)" stopOpacity=".8" />
          <stop offset="1" stopColor="var(--sf-lamp)" stopOpacity="0" />
        </linearGradient>
        <pattern id={id + '-water'} width="91" height="16" patternUnits="userSpaceOnUse">
          <path
            d="M-4 2q8 0 16-1m14 3 23-1m9 0 19-1m-61 7 18-1m14 2 12-1m9 0h17m-90 5 16-1m27 1h15"
            fill="none"
            stroke="var(--sf-rim)"
            strokeWidth=".85"
          />
        </pattern>
        <pattern id={id + '-hangers'} width="8.4" height="12" patternUnits="userSpaceOnUse">
          <path d="M1 0v12" stroke="var(--sf-steel)" strokeWidth=".7" />
        </pattern>
        <pattern id={id + '-doors'} width="38" height="32" patternUnits="userSpaceOnUse">
          <rect x="4" y="1" width="26" height="28" fill="var(--sf-shadow)" />
          <path d="M5 4h24m-24 3h24m-24 3h24" stroke="var(--sf-steel)" strokeWidth=".8" />
          <path d="M6 1h6" stroke="var(--sf-lamp)" strokeWidth="1.6" />
        </pattern>
        <g id={id + '-tower'}>
          <path d="M0 0h4l-1 211h-8Zm30-2h5l6 213h-8Z" fill="var(--sf-shadow)" />
          <path d="m-4 0 4-1-2 212h-7Zm32-2 4-1 7 214h-6Z" fill="var(--sf-steel)" />
          <g stroke="var(--sf-steel)" strokeWidth="3" fill="none" strokeLinejoin="bevel">
            <path d="M-1 3 31 1M-1 9l32-2M-1 12l33 34-33 41 34 41-36 42 38 37M30 9-1 48l33 37-35 44 38 40-39 40" />
          </g>
          <path
            d="m-2 3-3 204m36-206 5 205M0 4l29-2m-28 44 13-16m0 37 16 17m-30 43 16-20"
            fill="none"
            stroke="var(--sf-rim)"
            strokeWidth=".85"
          />
          <path d="M3 3v5m6-6v5m7-5v5m7-6v5" stroke="var(--sf-steel)" strokeWidth="1.6" />
          <circle cx="15" cy="-2.2" r="1.45" fill="var(--sf-lamp)" />
        </g>
        <g id={id + '-palm'} fill="var(--sf-shadow)">
          <path d="M-1 0 0-31l2-1L1 0Z" />
          <path d="M1-31q-10-9-16-1 7-4 13 1-9-2-12 6 5-5 12-5-6 2-6 9 2-6 9-9 5 2 7 10 1-9-5-11 9 1 12 7-1-9-11-9 6-4 12-1-5-8-14-1 2-6 7-7-8-1-10 7-5-8-10-7 6 3 7 9Z" />
        </g>
      </defs>

      {/* Thin bands of fog catch the last light above the island. */}
      <g fill="var(--sf-horizon)" opacity=".43">
        <path d="M-350 222Q-92 176 91 189t270-10q-136 27-254 21-216 1-457 43Z" />
        <path d="M513 207q91-18 166-14t193-16q-77 22-170 22t-189 8Z" />
      </g>
      <path
        fill="var(--sf-distance)"
        d="M685 328q44-17 71-18l13-6 8 1 14-8 9 1 13-10 15-2q33-19 81-21l410 21v84H685Z"
      />
      <path d="M-1200 348H1900v1600H-1200Z" fill={paint('bay')} />
      <path
        d="m149 374 7 1 12 48-27 39Zm135-7 6-1 10 46-23 39Zm323-2 7-1 4 34-17 17Z"
        fill={paint('gleam')}
      />
      <path fill={paint('water')} opacity=".57" d="M-1200 351H1900v1600H-1200Z" />

      {/* The two sides of the suspension span converge as the roadway recedes. */}
      <use href={`#${id}-tower`} transform="translate(719 200) scale(.57)" opacity=".8" />
      <path
        fill={paint('hangers')}
        opacity=".85"
        d="M-100 164Q161 222 417 102L448 100Q631 356 719 202L737 201Q779 286 843 282L843 286 733 274 448 237 417 233-100 171Z"
      />
      <g fill="none" stroke="var(--sf-steel)" strokeWidth="1.25">
        <path d="M-110 161Q156 222 417 102m0 0Q609 347 719 202m0 0q49 84 124 80" />
        <path d="M-110 165Q152 219 448 100m0 0Q640 355 737 201m0 0q43 87 106 81" />
      </g>
      <use href={`#${id}-tower`} transform="translate(417 100)" />

      {/* A double-deck truss, with daylight visible between its diagonals. */}
      <path d="M-900 75 1100 315l-.4 3.7L-900 84Z" fill="var(--sf-steel)" />
      <path d="M-900 150 1100 310v3L-900 158Z" fill="var(--sf-shadow)" />
      <g fill="none" stroke="var(--sf-shadow)">
        {bays.slice(1).map((right, i) => {
          const left = bays[i]!;
          const middle = (left + right) / 2;
          return (
            <path
              key={right}
              strokeWidth={(right - left) * 0.065}
              d={`M${left} ${deck(left) + 3} L${middle} ${soffit(middle)} ${right} ${deck(right) + 3} M${right} ${soffit(right)} V${deck(right) + 3}`}
            />
          );
        })}
      </g>
      <path
        d="M-110 168.9 890 288.9m-1000-77 1000 80"
        fill="none"
        stroke="var(--sf-rim)"
        strokeWidth="1.2"
      />
      <g fill="none" stroke="var(--sf-steel)" strokeWidth=".85">
        <path d="M61 190v-29q0-3-4-3m90 42v-28q0-2-3-2m130 45v-24q0-2-3-2m256 56v-16q0-2-2-2m110 32v-13" />
      </g>

      {/* Pier shed, stepped end façades, pilings and the white cap of the quay. */}
      <path d="m86 305 94-4 584 12 11 5-2 30-686 1Z" fill={paint('pier')} />
      <path d="m184 303 582 10v2l-583-7Z" fill="var(--sf-steel)" />
      <path d="M199 315 769 322v22l-570-1Z" fill={paint('doors')} />
      <path
        d="M107 341v-27l6-4v-7l5-1 3-6 3 6 4 1v10h44l5-5 3-8 5 2 3 8 6 4v27Z"
        fill="var(--sf-rim)"
      />
      <path
        d="M114 339v-15q3-8 6 0v15m4 0v-17q3-8 6 0v17m47 0v-16q4-8 8 0v16m3 0v-16q3-6 5 0v16"
        fill="var(--sf-shadow)"
      />
      <path
        d="M121 296v-19l6 3-6 1m66 20v-17l6 3-6 1"
        fill="var(--sf-shed)"
        stroke="var(--sf-steel)"
        strokeWidth=".55"
      />
      <path d="m74 349 795-4 8 11-792 19Z" fill="var(--sf-rim)" />
      <path d="m84 368 793-18v9L87 386Z" fill="var(--sf-steel)" />
      <path d="m88 378 785-23v3L90 389Z" fill="var(--sf-shadow)" />
      <g fill="var(--sf-shadow)">
        {[108, 176, 247, 304, 369, 428, 488, 548, 607, 663, 718, 774].map((x) => (
          <path key={x} transform={`translate(${x} ${382 - x * 0.032})`} d="M0-2h6l-.6 10-5 2Z" />
        ))}
      </g>
      <path
        d="m133 348 655-5m-547 8 148-2m75-1 96-1"
        stroke="var(--sf-lamp)"
        strokeWidth="1.1"
        opacity=".75"
      />

      {/* The near railing and receding palm-lined promenade frame the water. */}
      <path fill="var(--sf-shed)" d="M-1200 346 73 346 79 351 217 526 620 1100H-1200Z" />
      <g>
        {[
          [-4, 350, 0.58],
          [14, 348, 0.52],
          [33, 348, 0.67],
          [62, 347, 0.8],
          [94, 345, 1.14],
        ].map(([x, y, scale]) => (
          <use key={x} href={`#${id}-palm`} transform={`translate(${x} ${y}) scale(${scale})`} />
        ))}
      </g>
      <g stroke="var(--sf-steel)" strokeWidth="1.65">
        {[8, 25, 45, 71, 103, 145, 203, 612, 752].map((x, i) => {
          const y = i < 5 ? 348 : 344;
          const top = y - (i < 5 ? 51 - i * 4 : 32);
          return (
            <g key={x}>
              <path d={`M${x} ${y}V${top}l-3 2`} fill="none" />
              <circle cx={x - 3} cy={top + 2.5} r="1.8" fill="var(--sf-lamp)" strokeWidth=".45" />
            </g>
          );
        })}
      </g>
      <path d="m75 349 4 1 190 176h-22Z" fill="var(--sf-steel)" />
      <path d="m75 348 3 1 202 177h-14Z" fill="var(--sf-rim)" />
      <path d="m78 356 4 2 157 168h-9Zm9 18 3 1 117 151h-6Z" fill="var(--sf-steel)" />
      <path
        d="m77 349 3 1 3 41-3-4Zm22 20 5 4 8 67-5-9Zm43 38 8 6 18 113h-9Zm72 64 11 7 15 48h-12Z"
        fill="var(--sf-shadow)"
      />
      <path d="m221 505 21 21m-137-138 4 4" stroke="var(--sf-lamp)" opacity=".7" />
    </svg>
  );
}
