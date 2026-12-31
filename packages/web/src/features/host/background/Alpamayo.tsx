import { useId } from 'react';

/** The summit seen obliquely from below the long left-hand ice ramp. */
export function Alpamayo() {
  const id = useId();
  const paint = (name: string) => `url(#${id}-${name})`;
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      className="workspace-wallpaper alpamayo-art"
      viewBox="0 0 330 247"
      preserveAspectRatio="xMaxYMid meet"
    >
      <defs>
        <linearGradient
          id={id + '-snow'}
          gradientUnits="userSpaceOnUse"
          x1="221"
          y1="26"
          x2="265"
          y2="228"
        >
          <stop stopColor="var(--alpa-sun)" />
          <stop offset=".51" stopColor="var(--alpa-snow)" />
          <stop offset="1" stopColor="var(--alpa-ice)" />
        </linearGradient>
        <linearGradient id={id + '-flute'} x1="0" y1=".4" x2="1" y2=".68">
          <stop stopColor="var(--alpa-snow)" />
          <stop offset=".44" stopColor="var(--alpa-ice)" />
          <stop offset=".86" stopColor="var(--alpa-rock)" />
          <stop offset="1" stopColor="var(--alpa-ice)" />
        </linearGradient>
        <linearGradient id={id + '-shelf'} x1=".3" y1="0" x2=".55" y2="1">
          <stop stopColor="var(--alpa-rock)" />
          <stop offset=".27" stopColor="var(--alpa-ice)" />
          <stop offset="1" stopColor="var(--alpa-snow)" />
        </linearGradient>
        <linearGradient id={id + '-drift'} x1=".35" y1="0" x2=".66" y2="1">
          <stop stopColor="var(--alpa-ice)" />
          <stop offset=".56" stopColor="var(--alpa-snow)" />
          <stop offset="1" stopColor="var(--alpa-sun)" />
        </linearGradient>
        <linearGradient id={id + '-cloud'} x2=".1" y2="1">
          <stop stopColor="var(--alpa-sun)" stopOpacity=".8" />
          <stop offset="1" stopColor="var(--alpa-snow)" stopOpacity="0" />
        </linearGradient>
      </defs>
      {/* A low bank of cloud behind the approach ridge gives the ice wall its scale. */}
      <path
        fill={paint('cloud')}
        d="M-350 173 Q-320 159-303 166T-242 161Q-220 153-199 159T-146 156Q-120 146-107 149T-68 147Q-55 137-41 143T-17 144Q-7 141-3 143 1 136 8 138 7 130 15 131 15 124 21 125 27 125 29 133 36 132 37 140 42 138 46 145 54 143 56 151 65 144 71 150 83 147 88 159L110 185H-350Z"
      />
      <path
        fill={paint('cloud')}
        opacity=".65"
        d="M-450 182Q-290 156-180 165T-45 166Q-28 154-17 159-8 147 1 153 6 145 14 149 15 139 22 139 28 138 31 146 37 145 40 151 49 149 52 157 60 153 67 163L88 181H-450Z"
      />

      {/* An uninterrupted diagonal from the cloud line to the short, uneven summit cornice. */}
      <path
        fill={paint('snow')}
        d="M-1500 379L-108 254-40 218-6 193 8 183 16 180 23 173 33 168 39 163 46 161 55 154 65 150 71 145 78 144 86 136 95 131 104 121 110 118 118 109 127 104 134 97 141 92 147 85 153 81 162 70 170 64 179 56 183 50 190 47 197 40 202 39 205 32 212 27 218 26 224 27 229 24 234 25 238 22 244 21 248 23 253 20 258 21 263 19 266 18 268 25 273 27 276 31 281 32 283 38 288 39 293 47 298 51 301 57 306 59 307 65 312 68 318 79 324 86 328 93 338 98 357 118 1200 270V2000H-1500Z"
      />
      {/* The right edge turns sharply away; the lit wall itself tilts towards the left. */}
      <path
        fill={paint('flute')}
        d="M266 18L268 25 274 28 278 34 282 34 284 40 289 41 293 47 298 51 302 59 307 64 313 70 320 81 329 94 343 104 361 122 349 118 334 106 327 100 319 93 314 83 309 79 305 69 297 63 295 56 289 51 284 43 275 38Z"
      />
      <g fill={paint('flute')}>
        <path d="M208 32Q205 40 194 49L186 61 176 69 170 79 150 96 163 81 171 67 183 56 189 46Z M219 28L214 39 207 46 202 56 191 68 182 80 168 91 179 77 184 66 196 53 202 42Z" />
        <path d="M230 25L225 37 220 44 218 51 204 69 199 80 189 91 182 99 188 87 195 76 199 66 211 49 214 39Z M240 23Q237 38 231 46L225 63 216 74 211 87 199 101 193 113 195 102 205 84 209 72 218 59 222 46 230 34Z" />
        <path d="M252 22L247 36 241 48 238 61 231 73 227 89 217 106 211 123 207 119 212 103 219 87 221 74 229 58 232 46 242 32Z M264 20Q261 36 255 51L251 66 246 77 243 95 236 109 232 126 226 132 228 118 235 99 237 83 242 66 246 49 254 33Z" />
        <path d="M272 27L271 41 266 58 267 65 260 84 257 101 248 120 246 132 241 132 243 117 250 98 251 82 259 60 261 45Z M281 34L282 46 279 61 277 77 270 92 268 110 260 128 256 136 257 122 262 108 264 90 270 74 272 58Z" />
        <path d="M291 44Q294 56 290 67L290 81 284 95 282 114 277 127 271 133 276 113 277 95 282 80 282 64Z M300 57L303 67 302 78 297 93 294 109 289 123 286 126 289 108 290 93 295 78Z M309 71L313 80 313 90 307 101 306 112 299 125 302 110 302 99 307 85Z" />
      </g>
      <g fill="var(--alpa-sun)">
        <path d="M209 34L202 47 191 59 185 71 175 80 183 67 188 56Z M226 29L218 47 209 59 201 75 193 84 201 67 212 50Z M242 27L235 45 232 58 225 69 220 85 216 92 219 77 226 59 229 45Z M257 27L251 46 247 62 242 73 246 52Z M268 33L267 50 261 71 258 89 253 101 256 81 261 62Z M279 53L278 69 273 87 270 103 272 84Z M291 71L290 87 285 104 287 84Z" />
        <path d="M164 76L183 55 178 65 168 76 159 89 147 99Z M184 93L196 78 191 89 178 105Z M222 95L219 109 214 119 216 108Z M239 109L236 124 233 130 235 118Z" />
      </g>
      <g fill={paint('flute')} opacity=".67">
        <path d="M199 44l-3 9-9 10-5 9 4-12 8-10Z M218 49l-2 9-7 12-5 5 6-13Z M232 63l-1 10-7 12-3 11 1-14 6-10Z M243 46l-3 17-4 6 2-13Z M257 57l-1 17-6 11 3-14Z M266 87l-1 20-5 14 3-20Z M283 77l1 11-5 13 0-12Z M298 67l2 9-5 11 1-12Z" />
        <path d="M147 89l-7 14-13 10 8-10Z M166 73l-9 15-10 10 6-10Z M185 77l-5 11-9 10 4-10Z M202 86l-3 11-11 15 5-12Z M220 103l-1 10-5 8 2-9Z M241 115l-1 10-4 5 2-9Z" />
      </g>
      {/* A broken bergschrund follows the foot of the flutes and turns up the right shoulder. */}
      <path
        fill={paint('shelf')}
        d="M161 106Q176 104 188 110L201 117 210 120 216 126 224 127 229 132 235 130 240 132 246 129 251 132 258 129 264 130 270 127 275 129 282 125 288 125 295 119 302 119 309 111 315 109 322 98 330 95 341 98 348 109 332 108 326 112 322 122 315 123 310 132 300 130 293 137 283 138 277 146 269 143 261 150 253 148 245 156 238 153 234 146 228 147 222 140 215 140 211 132 204 131 197 124 189 122 181 115Z"
      />
      <path
        fill="var(--alpa-rock)"
        opacity=".74"
        d="M198 116l11 5 5 7-9-5z M222 127l7 4 5-1-3 5-4-2z M247 130l5 1 6-2-3 4-6 1z M275 129l9-4 5 0-7 4z M304 117l6-7 6-2-6 6z"
      />

      {/* Overlapping ice terraces on the same ascending ramp, with fractured undersides. */}
      <path
        fill={paint('drift')}
        d="M-34 220Q7 192 40 169 69 150 97 138 115 131 134 119 151 108 164 108 179 107 193 122L206 130 194 131 185 126Q176 123 166 127L148 138Q126 146 112 150 92 154 77 165L50 182Q20 204-34 226Z"
      />
      <path
        fill={paint('shelf')}
        d="M-15 219L10 198 24 190 34 180 43 177 50 169 60 166 68 157 80 154 89 147 104 145 115 138 124 138 134 134 140 135 131 141 125 146 119 145 112 152 104 150 95 155 91 160 80 161 71 171 60 172 52 183 43 181 34 192 25 193 16 204 8 204Z"
      />
      <path
        fill={paint('drift')}
        d="M11 219Q32 194 67 180L102 166Q125 156 139 143 152 133 164 131L178 135 188 143Q176 143 166 150 155 159 139 162 114 166 102 177 76 190 63 190 36 195 11 219Z"
      />
      <path
        fill={paint('shelf')}
        d="M64 185L79 174 89 174 103 165 114 163 125 158 133 159 143 153 158 151 167 144 177 145 166 151 162 157 153 157 147 163 136 162 127 168 119 167 109 173 100 173 92 180 83 178Z"
      />
      <path
        fill={paint('drift')}
        d="M93 196Q124 171 153 169 177 166 197 152L209 141Q219 151 230 151L246 148Q234 158 228 170 223 182 204 187 182 193 159 190 129 186 93 196Z"
      />
      <path
        fill={paint('shelf')}
        d="M120 194Q130 189 141 192L148 198 161 202 173 202 183 207 204 209 214 213 201 214 185 212 174 214 164 209 153 209 144 204 134 203Z M227 191L239 189 249 190 264 185 280 180 287 175 297 176 303 169 310 167 304 178 296 181 290 180 282 185 266 188 257 193 247 192 239 195Z"
      />
      <path
        fill={paint('drift')}
        d="M148 247Q176 219 203 216 227 214 242 201 251 195 264 194L285 188Q274 201 261 214 247 232 241 249Z M288 247Q301 227 303 210 307 192 320 180L338 171V248Z"
      />
      <g fill="var(--alpa-rock)" opacity=".58">
        <path d="M41 180l5-7 6-2-4 4z M68 160l8-5 6-1-8 4z M97 147l9-4 6 0-7 3z M104 171l7-6 9-1-6 3z M154 154l7-3-3 4z M127 195l9-3 6 3-6 0z M147 204l9 2 5 3-10-2z M249 191l10-2 5-1-7 4z M286 179l6-4 4 1-6 4z" />
      </g>
    </svg>
  );
}
