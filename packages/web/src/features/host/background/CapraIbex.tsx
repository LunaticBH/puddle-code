import { useId } from 'react';

// Inner and outer edges of the right horn, from the crown to the hooked tip.
// The sections crowd together where the horn turns away from the viewer.
const hornSections = [
  [65, 242, 17, 226],
  [73, 218, 28, 197],
  [83, 196, 40, 172],
  [94, 174, 53, 146],
  [105, 153, 67, 124],
  [117, 134, 83, 104],
  [129, 117, 100, 86],
  [142, 103, 117, 73],
  [155, 93, 135, 63],
  [169, 86, 154, 57],
  [182, 83, 173, 55],
  [195, 83, 193, 57],
  [207, 87, 211, 64],
  [219, 95, 226, 76],
  [230, 106, 237, 91],
  [240, 121, 246, 111],
  [248, 139, 252, 133],
  [256, 158, 256, 158],
] as const;

function Horn() {
  const outline = [
    ...hornSections.map(([x, y]) => [x, y]),
    ...hornSections.map(([, , x, y]) => [x, y]).reverse(),
  ];
  return (
    <g>
      <polygon points={outline.map((point) => point.join(',')).join(' ')} fill="var(--ibex-ink)" />
      {hornSections.slice(1).map(([ix, iy, ox, oy], i) => {
        const [ax, ay, bx, by] = hornSections[i]!;
        // Break each ring over a longitudinal spine to give the horn a rounded volume.
        const spine = [ix + (ox - ix) * 0.54, iy + (oy - iy) * 0.54 - 3];
        const lastSpine = [ax + (bx - ax) * 0.54, ay + (by - ay) * 0.54 - 3];
        const lip = [ox + (ox - ix) * 0.048, oy + (oy - iy) * 0.048];
        return (
          <g key={ix}>
            <polygon
              fill="var(--horn-flank)"
              points={`${ax},${ay} ${lastSpine} ${spine} ${ix},${iy}`}
            />
            <polygon fill="var(--horn-ridge)" points={`${lastSpine} ${bx},${by} ${lip} ${spine}`} />
            <path
              fill="var(--horn-light)"
              d={`M${ix} ${iy} L${spine} ${lip} ${ox + (bx - ox) * 0.26} ${oy + (by - oy) * 0.26} L${spine[0]! + (ax - ix) * 0.17} ${spine[1]! + (ay - iy) * 0.17}Z`}
            />
          </g>
        );
      })}
    </g>
  );
}

function FacePlanes() {
  return (
    <g>
      {/* Long ears sit behind the crown; the folded inner edge turns into the temple. */}
      <path
        fill="var(--ibex-edge)"
        d="M50 264 70 238 96 223 117 203 113 228 100 252 77 274 59 281Z"
      />
      <path fill="var(--plane-mid)" d="m62 266 16-24 24-17 10-15-6 23-20 28-17 12Z" />
      <path fill="var(--ibex-deep)" d="m66 267 22-26 16-12-9 18-17 18Z" />
      {/* Temple, orbital rim, cheekbone and muzzle follow the long axis of the skull. */}
      <path
        fill="var(--plane-mid)"
        d="M0 222 23 214 49 220 64 236 70 258 79 275 74 298 67 308 65 327 52 350 41 367 37 388 26 404 12 411H0Z"
      />
      <path fill="var(--plane-light)" d="M0 224 24 217 46 223 32 240 14 247Z" />
      <path fill="var(--plane-deep)" d="m46 223 17 14 7 22 9 16-15-9-18-17-14-9Z" />
      <path fill="var(--plane-mid)" d="m46 228 13 11 5 14-14-8-10-7Z" />
      <path fill="var(--plane-light)" d="m14 247 18-7 14 9 18 17-17-5-19 9Z" />
      <path fill="var(--ibex-edge)" d="m28 270 18-10 18 6-17-2-15 10Z" />
      <path fill="var(--plane-deep)" d="m29 273 15-9 18 3 13 11-5 11-15 8-14-5-6-11Z" />
      <path fill="var(--ibex-ink)" d="m36 279 11-7 13 1 9 6-8 10-12 1-8-4Z" />
      <path fill="var(--ibex-amber)" d="m40 280 10-5 9 1 5 4-7 6-8-1Z" />
      <path fill="var(--ibex-ink)" d="m43 280 9-2 9 1-3 2-12 1Z" />
      <path fill="var(--plane-light)" d="m69 286-4 12-14 11-9 18 1-19 11-13Z" />
      <path fill="var(--plane-deep)" d="m74 296-7 25-17 25 2-19 12-19Z" />
      <path fill="var(--plane-light)" d="m40 291 9 4-9 16-8 23-13 17 9-33Z" />
      <path fill="var(--plane-mid)" d="m33 331 9-14-2 25-12 17-5-7Z" />
      <path fill="var(--plane-deep)" d="m49 320-2 24-11 19-9 4 12-24Z" />
      <path fill="var(--plane-light)" d="m18 349 10-6-2 11 12 10 1 14-12 8-24-14Z" />
      <g fill="none" stroke="var(--ibex-thread)" strokeWidth="1.1" opacity=".75">
        <path d="m19 236 7-5 9-3m-13 14 8-6 8-3m21 61-9 7-4 7m18-10-9 8-3 6m8-1-7 8m-23 30 5-6" />
      </g>
      <path fill="var(--plane-deep)" d="m23 361 2-2 2 2-2 2Zm8 4 2-1 1 2-2 1Zm-9 4 2-2 2 2-2 1Z" />
    </g>
  );
}

export function CapraIbex() {
  const id = useId();
  return (
    <svg className="workspace-wallpaper" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={id + '-field'} x1="0" y1="0" x2="1" y2="1">
          <stop stopColor="var(--ibex-field)" />
          <stop offset="1" stopColor="var(--ibex-field-end)" />
        </linearGradient>
        <linearGradient id={id + '-blaze'} x1=".2" x2=".8" y2="1">
          <stop stopColor="var(--ibex-thread)" />
          <stop offset=".46" stopColor="var(--ibex-edge)" />
          <stop offset="1" stopColor="var(--ibex-mid)" />
        </linearGradient>
      </defs>
      <rect width="100%" height="100%" fill={`url(#${id}-field)`} />
      <svg width="100%" height="100%" viewBox="-285 19 570 463" preserveAspectRatio="xMidYMid meet">
        {/* The beard tapers into separate locks below the pale lower lip. */}
        <path
          fill="var(--ibex-deep)"
          d="m-36 351 16 15 40-1 17-14-3 37-11 23-1 13-8-6-9 26-2-9-12 14 1-18-6 5-1-16-9-12-8-18Z"
        />
        <path fill="var(--ibex-mid)" d="m-32 370 13 23 8 5 5 17-1 14-7-20-6-2Z" />
        <path fill="var(--ibex-ink)" d="m26 377-5 26-8 12-7 22 2-28 8-13Z" />
        <g className="ibex-lit" transform="scale(-1 1)">
          <Horn />
          <FacePlanes />
        </g>
        <g className="ibex-shaded">
          <g transform="rotate(2 43 234)">
            <Horn />
          </g>
          <FacePlanes />
        </g>
        {/* Interlocking crown facets lead into a narrow blaze and the two nostrils. */}
        <path fill="var(--ibex-mid)" d="m-25 218 12-6 11 2 9-3 18 7-11 24-14 13-13-16Z" />
        <path fill="var(--ibex-edge)" d="m-25 218 12-6 10 3-8 7-3 13Z" />
        <path fill="var(--ibex-light)" d="m-3 215 10-4 15 7-13 5-10 22-5-17Z" />
        <path
          fill={`url(#${id}-blaze)`}
          d="m0 232 11 9 11 19-4 18 6 19-6 25 2 17-10 14-10 5-13-7-8-13 4-23-6-20 6-18-4-18 11-18Z"
        />
        <path fill="var(--ibex-light)" d="m-1 238-9 18 4 14-7 19 6 23-2 17 8-10 4-23-5-20 5-18Z" />
        <path fill="var(--ibex-mid)" d="m11 252 7 11-4 14 6 20-6 21-4 21-7 8 5-28 4-21-3-21Z" />
        <path
          fill="none"
          stroke="var(--ibex-thread)"
          strokeWidth="1.2"
          d="m-10 253-5 10 2 10m18 27-4 17-5 9"
        />
        <path
          fill="var(--ibex-light)"
          d="m-25 348 13-9 15 4 12-4 13 9 7 13-9 21-16 13-17 1-19-13-8-19Z"
        />
        <path fill="var(--ibex-deep)" d="m-25 350 14-6 11 4 13-4 13 6-5 13-15 9-6 4-7-6-14-6Z" />
        <path fill="var(--ibex-mid)" d="m-18 350 10-2 8 3 9-3 11 2-14 5-6 12-5-12Z" />
        <path fill="var(--ibex-ink)" d="m-25 350 12 3 8 9-12-3-6-4Zm50 0-12 3-8 9 13-3 5-4Z" />
        <path
          fill="var(--ibex-edge)"
          d="m-31 367 11 7 15 2 5-3 5 3 16-3 10-6-8 13-13 7H-9l-15-8Z"
        />
        <path fill="var(--ibex-ink)" d="m-29 378 17 3 11 1v-9h2v9l11-1 17-3-13 6-16 2-17-2Z" />
        <path fill="var(--ibex-light)" d="m-23 389 23 2 23-3-10 10-12 5-15-5Z" />
      </svg>
    </svg>
  );
}
