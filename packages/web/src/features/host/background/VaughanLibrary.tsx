import { useId } from 'react';

export function VaughanLibrary() {
  const id = useId();
  const ref = (name: string) => '#' + id + '-' + name;
  const paint = (name: string) => 'url(' + ref(name) + ')';

  return (
    <svg
      aria-hidden="true"
      focusable="false"
      className="workspace-wallpaper"
      viewBox="-40 0 758 453"
    >
      <defs>
        <linearGradient id={id + '-lawn'} x2=".16" y2="1">
          <stop stopColor="var(--vl-leaf)" />
          <stop offset=".49" stopColor="var(--vl-lawn)" />
          <stop offset="1" stopColor="var(--vl-leaf)" />
        </linearGradient>
        <linearGradient id={id + '-slates'} x2=".8" y2="1">
          <stop stopColor="var(--vl-roof)" />
          <stop offset=".65" stopColor="var(--vl-reveal)" />
          <stop offset="1" stopColor="var(--vl-roof)" />
        </linearGradient>
        <pattern
          id={id + '-tiles'}
          width="11"
          height="12"
          patternUnits="userSpaceOnUse"
          patternTransform="matrix(1 -.27 -.51 1 0 0)"
        >
          <path
            d="m0 0 2.75 3 2.75-3 2.75 3L11 0M0 6l2.75 3 2.75-3 2.75 3L11 6"
            fill="none"
            stroke="var(--vl-stone)"
            strokeWidth="1"
            opacity=".27"
          />
          <path d="m2.75 3 2.75 3 2.75-3-2.75 1Z" fill="var(--vl-brick)" opacity=".8" />
        </pattern>
        <pattern
          id={id + '-courses'}
          width="14"
          height="7"
          patternUnits="userSpaceOnUse"
          patternTransform="skewY(-10)"
        >
          <path
            d="M0 0h14M0 3.5h14M4 0v3.5m7 0V7"
            fill="none"
            stroke="var(--vl-stone)"
            strokeWidth=".55"
            opacity=".28"
          />
        </pattern>
        <g id={id + '-sash'}>
          <rect width="10" height="18" fill="var(--vl-stone)" />
          <rect x="1.2" y="1.4" width="7.6" height="15" fill="var(--vl-glass)" />
          <path d="M5 1v16M1 8h8" stroke="var(--vl-stone)" strokeWidth=".8" />
          <path d="M-1 18h12" stroke="var(--vl-stone)" strokeWidth="1.7" />
        </g>
        <g id={id + '-lancet'}>
          <path d="M-10 0v-37q0-13 10-21 10 8 10 21V0Z" fill="var(--vl-stone)" />
          <path d="M-8-2v-34q0-11 8-18 8 7 8 18v34Z" fill="var(--vl-reveal)" />
          <path
            d="M-6.4-2v-31q0-5 2.7-9 3 3 3 9v31Zm7.1 0v-31q0-6 3-9 2.7 4 2.7 9v31Z"
            fill="var(--vl-glass)"
          />
          <path d="M0-49q-4 3-2 5 2 2 2 4 0-2 2-4 2-2-2-5Z" fill="var(--vl-glass)" />
          <path
            d="M-7.4-1v-32q0-7 3.7-11 3.7 4 3.7 11 0-7 3.7-11Q7.4-40 7.4-33v32M0-33v32"
            fill="none"
            stroke="var(--vl-stone)"
            strokeWidth="1.15"
          />
          <path d="M-7-18H7" stroke="var(--vl-stone)" strokeWidth=".65" />
        </g>
        <g id={id + '-buttress'}>
          {/* The weathered stone slopes out from the wall. Each lower stage projects farther. */}
          <path d="m8 2 5-1v127l-1 16-18 3 3-44 2-48Z" fill="var(--vl-shade)" opacity=".34" />
          <path
            d="M5 0 9-1 7 18 6 58 4 64 3 100 1 105 0 145l-12 2 1-42 3-5 1-36 2-5 1-39Z"
            fill="var(--vl-reveal)"
          />
          <path
            d="m-3 18 6-1-1 40-7 2Zm-3 47 7-2-1 36-7 2Zm-3 42 7-2-1 40-8 2Z"
            fill="var(--vl-brick)"
          />
          <path d="m5 0 5-1-4 16-9 4Z" fill="var(--vl-stone)" />
          <path d="m10-1 2 2-2 19-4-5Z" fill="var(--vl-house-shadow)" />
          <path d="m-5 58 7-2 4 2-3 4-10 3Zm-3 43 8-3 4 1-3 5-11 3Z" fill="var(--vl-stone)" />
          <path
            d="m-3 19 9-4 4 5-13 2Zm-4 46 10-3 3-4v5l-13 5Zm-3 42 11-3 3-5v5l-14 6Z"
            fill="var(--vl-roof)"
            opacity=".8"
          />
        </g>
        <g id={id + '-shrub'}>
          <path
            d="M-14 0q-8-2-6-9-6-5-2-11-6-6 0-12-4-8 3-12-1-8 6-10 0-7 7-7 6-8 12 0 8-2 9 7 8 1 7 10 7 5 4 12 6 7 1 14 5 9-3 13 0 6-10 7Z"
            fill="currentColor"
          />
          <path
            d="M-18-27q-4-8 3-10m-1-5q3-9 9-7m3-7q5-3 8 1M1-42l5-3m-13 14 4-3"
            fill="none"
            stroke="var(--vl-stone)"
            strokeWidth="1.4"
            opacity=".42"
          />
          <path
            d="m-1 5 1-25-7-10 8 8 5-14-3 16 9-8-9 12 1 21Z"
            fill="var(--vl-shade)"
            opacity=".6"
          />
        </g>
        <g id={id + '-bench'} fill="var(--vl-roof)">
          <path d="M0-17h54v12H0Z" />
          <path
            d="M2-15h50m-50 3h50m-50 3h50"
            fill="none"
            stroke="var(--vl-stone)"
            strokeWidth="1"
            opacity=".64"
          />
          <path d="M-3-5h61v3H-3Zm3-13h2v18L0 5h-2Zm51 0h3v22h-2ZM5-3h2L6 5H4Zm47 0h2l3 8h-3Z" />
        </g>
      </defs>

      {/* Head Master’s House: a slate mansard, a canted window bay and a timber porch. */}
      <g fill="var(--vl-house-brick)">
        <path d="M66 282 139 266l19 9v127H66Z" />
        <path d="m60 281 18-14 57-4 8 8-77 15Z" fill="var(--vl-roof)" />
        <path d="M130 348l8-95 11-39 53-10 71 10-2 181-141 8Z" />
        <path d="m202 204 71 10-2 181-72 4Z" fill="var(--vl-house-shadow)" />
        <path d="M130 348l8-95 11-39 53-10 71 10-2 181-141 8Z" fill={paint('courses')} />
        <path d="m148 217 9-42 17-6 29 4-2 38Z" fill="var(--vl-house-shadow)" />
        <path d="m203 173 74 15-4 29-72-6Z" fill="var(--vl-roof)" />
        <path
          d="m156 175 18-6 29 4 73 15m-128 30 18-6 35-1 72 6"
          fill="none"
          stroke="var(--vl-stone)"
          strokeWidth="1.4"
        />
        {[0, 1, 2].map((bay) => (
          <g key={bay} transform={`matrix(1,.19,-.06,1,${206 + bay * 17},${181 + bay * 3.2})`}>
            <use href={ref('sash')} transform="scale(.85 .85)" />
          </g>
        ))}
        <use href={ref('sash')} transform="matrix(.68,-.19,-.05,.86,161,181)" />
        {/* The bay changes plane at its white window frames; the sills wrap the corners. */}
        <path d="m129 347 7-92 5-35 15-7 22 1-2 135-31 4Z" />
        <path d="m156 213 22 1-2 135-22 3Z" fill="var(--vl-house-shadow)" />
        <path
          d="m136 243 17-6 25 1-1 6-24-1-18 7Zm-7 99 17-4 30-1v4l-31 2-16 4Z"
          fill="var(--vl-stone)"
        />
        {[0, 1, 2].map((floor) => (
          <g key={floor} transform={`translate(${-floor * 3}, ${floor * 40})`}>
            <use href={ref('sash')} transform="matrix(.81,-.36,-.06,1.05,143,221)" />
            <use href={ref('sash')} transform="matrix(1.08,-.04,-.03,1.12,158,217)" />
          </g>
        ))}
        {[0, 1, 2].map((floor) => (
          <g key={floor} transform={`matrix(1,.10,-.012,1,192,${223 + floor * 42})`}>
            <use href={ref('sash')} />
            <use href={ref('sash')} x="22" />
          </g>
        ))}
        <path d="m104 366 93-5v35l-94 7Z" fill="var(--vl-house-shadow)" />
        <path d="m99 371 15-21 82-4 12 14-13 7Z" fill="var(--vl-roof)" />
        <path
          d="m99 371 96-4 13-7m-101 30 84-4"
          fill="none"
          stroke="var(--vl-stone)"
          strokeWidth="1.5"
        />
        <path
          d="m109 371-1 28m22-29-1 27m23-28-1 27m22-28v26m21-27v27"
          stroke="var(--vl-roof)"
          strokeWidth="3"
        />
      </g>

      {/* The long elevation rises towards the gable on the right. */}
      <path d="m233 221 260-58 9 201-271 37Z" fill="var(--vl-brick)" />
      <path d="m233 221 260-58 9 201-271 37Z" fill={paint('courses')} />
      <path d="m491 167 45-96 60 126 16 149-111 18Z" fill="var(--vl-reveal)" />
      <path d="m231 286 264-43 1 7-265 42Zm0 38 266-34 1 5-267 33Z" fill="var(--vl-stone)" />
      <path d="m495 243 105 20 1 5-105-18Zm2 47 108 19 1 4-108-18Z" fill="var(--vl-roof)" />

      {/* Diamond tiles, chimney caps and the ridge finial break the roofline. */}
      <path d="m277 171 8-37 1-41 8-4 14 6-1 44 5 13Z" fill="var(--vl-roof)" />
      <path d="m285 96 6 1-1 36-5 2Zm9 3 5 1-1 34-5-1Z" fill="var(--vl-stone)" opacity=".6" />
      <path d="m234 227 51-79 57-32 26 8 165-53-42 102Z" fill={paint('slates')} />
      <path d="m234 227 51-79 57-32 26 8 165-53-42 102Z" fill={paint('tiles')} />
      <path
        d="m233 226 258-54 43-101M286 149l56-33m27 8 162-53"
        stroke="var(--vl-stone)"
        strokeWidth="2.5"
        fill="none"
      />
      <path
        d="m490 174 45-105-4-24 3-7 9 1 5 4 1 31 48 124-6-3-51-111-44 95Z"
        fill="var(--vl-roof)"
      />
      <path d="m492 170 39-100 1-28 4-2 1 37-40 99Z" fill="var(--vl-stone)" />
      <path d="m397 117 2-13-1-2 3-15 2 14-2 4v12Z" fill="var(--vl-stone)" />

      {/* Paired lancets and their alternating brick and limestone arch stones. */}
      <g transform="matrix(1,-.21,0,1,234,286)">
        {[18, 36, 55, 151, 170, 205, 226].map((x) => (
          <use
            key={x}
            href={ref('lancet')}
            transform={`translate(${x} 0) scale(${x < 60 ? 0.88 : 1} 1)`}
          />
        ))}
      </g>
      {[242, 273, 381, 438].map((x) => (
        <g key={x} transform={`translate(${x} ${382 - (x - 242) * 0.124}) scale(.92 .71)`}>
          <use href={ref('lancet')} />
          <path
            d="M-11-32q0-20 11-28 11 8 11 28"
            fill="none"
            stroke="var(--vl-reveal)"
            strokeWidth="4"
            strokeDasharray="4 4"
          />
        </g>
      ))}
      {/* The narrow round turret stands just beyond the last bay. */}
      <path d="m208 291 27-4-1 108-29 4Z" fill="var(--vl-reveal)" />
      <path d="m210 290 16-2-2 109-17 1Z" fill="var(--vl-brick)" />
      <path d="m207 291 25-67 5 64Z" fill={paint('slates')} />
      <path d="m207 291 25-67-8 65Z" fill="var(--vl-stone)" opacity=".38" />
      <path d="m207 291 29-4m-30 42 28-4" stroke="var(--vl-stone)" strokeWidth="2" />
      <use href={ref('buttress')} transform="translate(237 230) scale(.54 1.14)" />
      <use href={ref('buttress')} transform="translate(278 220) scale(.73 1.19)" />
      <use href={ref('buttress')} transform="translate(415 193) scale(.89 1.25)" />
      <use href={ref('buttress')} transform="translate(492 177) scale(1.18 1.37)" />

      {/* The projecting bay has three planes and its own pyramidal roof. */}
      <path d="m300 196 32-5 42 5-3 176-73 10Z" fill="var(--vl-reveal)" />
      <path d="m300 197 31-6-3 186-31 5Z" fill="var(--vl-brick)" />
      <path d="m301 198 41-83 32 81-43-3Z" fill={paint('slates')} />
      <path d="m301 198 41-83-11 78Z" fill="var(--vl-brick)" opacity=".65" />
      <path d="m301 198 41-83 32 81-43-3Z" fill={paint('tiles')} />
      <path
        d="m301 198 30-5 43 3m-43-3 11-78 31 80m-31-80v-14"
        fill="none"
        stroke="var(--vl-stone)"
        strokeWidth="1.5"
      />
      <use href={ref('lancet')} transform="matrix(1.17,-.15,0,1.68,316,305)" />
      <use href={ref('lancet')} transform="matrix(1.56,.03,0,1.68,350,305)" />
      <path d="m298 308 31-5 43 2-1 8-42-2-31 5Z" fill="var(--vl-stone)" />
      <use href={ref('lancet')} transform="translate(312 376) scale(.9 .8)" />
      <use href={ref('lancet')} transform="translate(350 372) scale(1.15 .78)" />

      {/* The tall east window sits in the shadow of the gable. */}
      <g transform="matrix(1,.18,0,1,546,249)">
        <path
          d="M-27 0v-65q0-38 26-58 26 19 26 58V0Z"
          fill="var(--vl-roof)"
          stroke="var(--vl-stone)"
          strokeWidth="2.7"
        />
        {[-17, -6, 5, 16].map((x, i) => (
          <use
            key={x}
            href={ref('lancet')}
            transform={`translate(${x},-2) scale(.52 ${i === 1 || i === 2 ? 1.63 : 1.43})`}
          />
        ))}
        <g fill="var(--vl-glass)" stroke="var(--vl-stone)" strokeWidth="1.1">
          <circle cy="-94" r="6" />
          <circle cx="-9" cy="-86" r="3.4" />
          <circle cx="9" cy="-86" r="3.4" />
          <path d="M0-115q-9 8 0 13 9-5 0-13Z" />
        </g>
      </g>
      {[512, 527, 542, 557, 572, 587].map((x) => (
        <use
          key={x}
          href={ref('lancet')}
          transform={`matrix(.63,.10,0,.62,${x},${292 + (x - 512) * 0.16})`}
        />
      ))}

      <path
        d="M-1400 397Q100 412 280 384q144-26 317-31 119-14 391-19l1400-14v1100h-3788Z"
        fill={paint('lawn')}
      />
      <g stroke="var(--vl-stone)" fill="none" opacity=".25" strokeLinecap="round">
        <path
          d="M212 407q78-16 217-25m69-2 121-9m13 1 42-5M79 437q109-20 267-26m174-12 134-7"
          strokeWidth="3"
        />
        <path d="m359 389 45-4m98-8 33-3m-270 44 68-7m169-7 56-4m28 15 38-2" />
      </g>
      <g transform="matrix(1,-.058,0,1,366,351)" fill="var(--vl-stone)">
        <path d="M0 0h335v3H0Zm0 14h335v3H0Z" />
        {Array.from({ length: 38 }, (_, i) => (
          <path
            key={i}
            transform={`translate(${i * 9} 0)`}
            d="M0 2h5L4 6q-2 3 0 5l1 3H0l1-3q2-2 0-5Z"
          />
        ))}
      </g>
      <g color="var(--vl-leaf)">
        <use href={ref('shrub')} transform="translate(19 417) scale(2.7 2.5)" />
        <use href={ref('shrub')} transform="translate(80 401) scale(2 2.35)" />
        <use href={ref('shrub')} transform="translate(670 345) scale(1.8 1.4)" />
      </g>
      <g color="var(--vl-reveal)">
        <use href={ref('shrub')} transform="translate(211 430) scale(.85 1.2)" />
        <use href={ref('shrub')} transform="translate(476 441) scale(1.34 1.56)" />
      </g>
      <use href={ref('bench')} transform="translate(31 433) scale(.68)" />
      <use href={ref('bench')} transform="translate(121 434) scale(.79)" />
      <use href={ref('bench')} transform="translate(253 435) scale(1.16 .99)" />
      <use href={ref('bench')} transform="translate(341 436) scale(1.16 1.04)" />
      <use href={ref('bench')} transform="translate(532 439) scale(1.86 1.44)" />
    </svg>
  );
}
