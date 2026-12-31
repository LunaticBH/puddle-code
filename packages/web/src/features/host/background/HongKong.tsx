import { useId } from 'react';

// The smaller blocks give the landmark towers a dense, uneven street frontage.
const blocks = [
  [0, 226, 27],
  [23, 200, 20],
  [47, 216, 28],
  [71, 185, 18],
  [129, 207, 22],
  [154, 194, 29],
  [185, 179, 21],
  [210, 202, 26],
  [232, 163, 27],
  [262, 183, 20],
  [285, 156, 24],
  [311, 185, 27],
  [344, 175, 20],
  [400, 146, 29],
  [431, 171, 23],
  [458, 197, 27],
  [489, 180, 26],
  [519, 162, 20],
  [543, 186, 22],
  [569, 153, 30],
  [602, 190, 26],
  [631, 173, 22],
  [656, 197, 26],
  [740, 158, 28],
  [770, 187, 19],
  [791, 168, 26],
  [822, 192, 30],
  [857, 152, 23],
  [885, 182, 31],
  [920, 205, 21],
  [947, 184, 26],
] as const;

export function HongKong() {
  const id = useId();
  const paint = (name: string) => `url(#${id}-${name})`;
  const glass = paint('glass');
  const bands = paint('bands');
  const windows = paint('windows');
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      className="workspace-wallpaper hong-kong-art"
      viewBox="0 28 960 362"
    >
      <defs>
        <linearGradient id={id + '-glass'} x2="1" y2=".18">
          <stop stopColor="var(--hk-glass)" />
          <stop offset=".64" stopColor="var(--hk-silver)" />
          <stop offset=".66" stopColor="var(--hk-slate)" />
          <stop offset="1" stopColor="var(--hk-glass)" />
        </linearGradient>
        <linearGradient
          id={id + '-water'}
          gradientUnits="userSpaceOnUse"
          x1="0"
          y1="285"
          x2="0"
          y2="430"
        >
          <stop stopColor="var(--hk-harbour)" />
          <stop offset="1" stopColor="var(--hk-deep)" />
        </linearGradient>
        <linearGradient id={id + '-roof'} x2=".3" y2="1">
          <stop stopColor="var(--hk-pearl)" />
          <stop offset=".68" stopColor="var(--hk-silver)" />
          <stop offset="1" stopColor="var(--hk-glass)" />
        </linearGradient>
        <pattern id={id + '-bands'} width="9" height="6" patternUnits="userSpaceOnUse">
          <path d="M0 1H9" fill="none" stroke="var(--hk-pearl)" strokeWidth=".9" />
        </pattern>
        <pattern id={id + '-windows'} width="17" height="14" patternUnits="userSpaceOnUse">
          <path d="M2 2h3m3 0h2m2 0h3M2 9h2m8 0h3" stroke="var(--hk-lamp)" strokeWidth="1.6" />
          <path d="M7 9h3" stroke="var(--hk-pearl)" strokeWidth="1.3" />
        </pattern>
        <pattern id={id + '-waterlines'} width="113" height="17" patternUnits="userSpaceOnUse">
          <path
            d="M-8 2h27m12 1h54m8-1h29M17 8h58m4 1h24M-3 13h39m10 1h17m17-1h41"
            fill="none"
            stroke="var(--hk-waterline)"
            strokeWidth="1.5"
          />
        </pattern>
        <pattern id={id + '-ripples'} width="91" height="15" patternUnits="userSpaceOnUse">
          <path
            stroke="black"
            strokeWidth="1.3"
            d="M-6 2h26m12 0h47m5 0h13M13 7h44m11 0h19M-2 12h37m18 0h43"
          />
        </pattern>
        <linearGradient
          id={id + '-fade'}
          gradientUnits="userSpaceOnUse"
          x1="0"
          y1="287"
          x2="0"
          y2="403"
        >
          <stop stopColor="white" stopOpacity=".7" />
          <stop offset="1" stopColor="white" stopOpacity="0" />
        </linearGradient>
        <mask
          id={id + '-reflection'}
          maskUnits="userSpaceOnUse"
          x="-60"
          y="287"
          width="1080"
          height="125"
        >
          <rect x="-60" y="287" width="1080" height="125" fill={paint('fade')} />
          <rect x="-60" y="287" width="1080" height="125" fill={paint('ripples')} />
        </mask>
        <pattern id={id + '-portholes'} width="6.5" height="6.5" patternUnits="userSpaceOnUse">
          <circle cx="3" cy="3" r="1.45" fill="var(--hk-slate)" />
        </pattern>
      </defs>

      {/* Victoria Peak recedes behind the city through layers of harbour haze. */}
      <path
        fill="var(--hk-haze)"
        d="M-1600 220H-90 Q-12 187 46 188 T149 172 Q191 158 221 163 T292 165 Q335 155 371 140 T431 119 Q464 120 494 108 T549 100 Q591 94 626 111 T697 128 Q731 127 772 145 T851 149 Q910 124 955 139 T1090 148 H2500V291H-1600Z"
      />
      <path
        fill="var(--hk-ridge)"
        d="M-1600 243H-93 Q-5 214 43 209 T118 218 Q155 212 188 195 T250 190 Q291 200 330 183 T401 160 Q437 154 463 140 T509 117 Q533 105 552 114 L571 126 Q607 121 642 145 T704 163 Q748 173 792 156 T860 164 Q897 172 944 158 T1070 167 H2500V290H-1600Z"
      />
      <path
        fill="var(--hk-far)"
        d="M-40 286V244H2V227H16V238H30V219H45V229H59V208H75V219H89V202H100V226H118V209H128V203H141V220H155V198H173V215H186V191H202V177H214V194H228V183H240V170H251V190H263V185H277V165H292V179H310V169H322V159H331V182H346V148H360V175H376V163H393V180H410V158H422V147H434V175H449V155H463V174H480V144H490V135H495V144H506V166H517V153H535V174H550V169H565V185H578V166H594V158H606V179H624V171H636V183H651V162H668V182H683V168H702V185H717V160H729V173H745V155H759V164H771V181H790V170H808V190H824V176H838V183H853V169H871V184H888V159H905V179H922V166H936V187H957V175H976V286Z"
      />

      <g id={id + '-city'}>
        {blocks.map(([x, top, width], i) => {
          const height = 285 - top;
          return (
            <g key={x} transform={`translate(${x} ${top})`}>
              <rect x="3" y="-3" width={width - 8} height="4" fill="var(--hk-slate)" />
              <rect width={width} height={height} fill={glass} />
              <rect
                x="2"
                y="3"
                width={width - 4}
                height={height - 3}
                fill={i % 3 === 1 ? bands : windows}
              />
            </g>
          );
        })}

        {/* Narrow strips of façade lighting give the waterfront separate pools of colour. */}
        <g fill="none" strokeWidth="2" opacity=".85">
          <path
            stroke="var(--hk-jade)"
            d="M26 277v-75h13M239 265v-98h16v98M574 262V157h21v104M797 268v-96h15"
          />
          <path
            stroke="var(--hk-sign)"
            d="M163 265v-67h17M315 267v-78h17v78M607 273v-78h17M862 268V155h13"
          />
          <path
            stroke="var(--hk-lamp)"
            d="M49 273v-52h22M290 271V160h14v111M404 263V150h20M745 263V162h18"
          />
        </g>

        {/* Central Plaza's triangular shoulders and needle above Wan Chai. */}
        <path fill={glass} d="M90 282V174l4-7v-9l14-14 14 14v9l4 7v108Z" />
        <path
          d="M108 143v-30m-1 29 1-7 1 7M95 158l13-12 13 12m-26 4h26m-27 5h29"
          fill="none"
          stroke="var(--hk-sign)"
          strokeWidth="1.7"
        />
        <path d="M94 173h28v109H94Z" fill={bands} />

        {/* Bank of China Tower: two masts and four diminishing triangular shafts. */}
        <path fill="var(--hk-slate)" d="M354 283V170l10-13v-26l16-18 16 17v64l10 12v77Z" />
        <path fill={glass} d="M365 131l15-17v42l-15 17Zm-10 44 25-23v46Zm0 54 25-30 24 29-24 25Z" />
        <path
          d="M365 132l15-18 15 16m-15-17V95m5 24V99m-20 33 30 30-40 39 48 46-47 34m39-151-30 32 38 38-48 47 35 34m-10-167v167"
          fill="none"
          stroke="var(--hk-sign)"
          strokeLinejoin="round"
          strokeWidth="1.7"
        />

        {/* Jardine House's circular windows and the two stepped Exchange Square blocks. */}
        <rect x="437" y="180" width="33" height="102" fill="var(--hk-silver)" />
        <rect x="439" y="183" width="29" height="99" fill={paint('portholes')} />
        <path fill={glass} d="M530 280v-86l4-5v-13h19v13l5 5v86Zm30 0v-96l5-7v-12h18v12l6 7v96Z" />
        <path fill={bands} d="M532 197h24v82h-24Zm30-10h25v93h-25Z" />

        {/* Two IFC's flared base, taper and open crown. */}
        <path fill={glass} d="M687 284l3-78 2-87 2-40 3-13 5-8 8-3 7 3 6 8 3 13 2 40 2 87 3 78Z" />
        <path fill={bands} d="M693 283l2-164 2-39h26l2 39 3 164Z" />
        <g fill="none" stroke="var(--hk-sign)">
          <path
            strokeWidth="1.5"
            d="M695 82q14-6 30 0m-28-10q13-6 26 0m-23-6 4-9m1 8 3-12m2 12V52m5 13-2-11m7 13-4-10"
          />
          <path
            opacity=".62"
            strokeWidth="1"
            d="m699 84-4 191m9-193-2 193m14-193 3 193m3-191 6 191"
          />
        </g>

        {/* Quayside podiums, ferry piers and the sweeping convention-centre roof. */}
        <path
          fill="var(--hk-slate)"
          d="M-60 284v-9h80v-5h41v9h44v-8h41v5h65v-11h47v5h55v6h57v-12h43v8h79v-6h61v8h36v-9h55v8h49v-12h38v12h65v-7h62v6h45v-8h61v8h83v13H-60Z"
        />
        <path fill="var(--hk-glass)" d="M50 280v-14q26-5 45-14 31-13 57-10 26 2 54 17v22Z" />
        <path
          fill={paint('roof')}
          d="M33 263q47-6 70-19 19-11 41-10 34 1 73 24-30-12-53-10-26 2-45 14-17 9-37 11 7-6 9-13-24 7-58 3Z"
        />
        <path
          d="M34 263q37 1 68-15m-20 24q34-3 58-18 30-16 76 4"
          fill="none"
          stroke="var(--hk-pearl)"
          strokeWidth="1.9"
        />
        <path
          d="M56 277h122m-69-5h64m27 7h45m56 1h31m109-1h39m129 0h59m135 1h27m32-1h60"
          fill="none"
          stroke="var(--hk-lamp)"
          strokeWidth="2"
        />
        <path d="M-90 284h1150" stroke="var(--hk-slate)" strokeWidth="5" />
        <path
          d="M-90 286h1150"
          stroke="var(--hk-lamp)"
          strokeWidth="1.4"
          strokeDasharray="15 3 2 2 38 6"
        />
      </g>

      <path d="M-1800 287H2600V2400H-1800Z" fill={paint('water')} />
      <g mask={paint('reflection')} opacity="var(--hk-reflection)">
        <use href={`#${id}-city`} transform="translate(0 413.28) scale(1 -.44)" />
      </g>
      <path d="M-80 288h1120v111H-80Z" fill={paint('waterlines')} opacity=".6" />
      {/* A small double-ended ferry gives the waterfront its scale. */}
      <g transform="translate(307 306)">
        <path d="M-4 4q20 1 43 0l-6 4H2Z" fill="var(--hk-slate)" />
        <path d="M2 3V0h3v-4h24v4h4v3Z" fill="var(--hk-pearl)" />
        <path d="M6-2h22M3 2h29" stroke="var(--hk-glass)" strokeWidth="1.6" strokeDasharray="3 1" />
        <path d="M-8 9h21m12 0h11m-55 2h16" stroke="var(--hk-pearl)" fill="none" opacity=".65" />
      </g>
    </svg>
  );
}
