import { useEffect, useId, useRef, useState, type CSSProperties, type MouseEvent } from "react";
import { useReducedMotion } from "framer-motion";
import { ArrowDownRight, Volume2, VolumeX } from "lucide-react";

/* recongrid: this is the Stone House scroll film from 21st.dev with its
   copy replaced by recongrid's story, its top labels moved below the site
   navbar, and the villa blocks that followed the film removed (the
   recongrid story continues right after it). The film, the sound and the
   timing are unchanged. */

/* A house on a ridge above the sea, seen by moving through it: over the
   forest, up the stone steps, under the roof, through the glass and out to
   the edge of the pool, where the camera stops and looks at the two peaks
   the house was placed for.

   The film does not play. The scroll position is its playhead, so the camera
   moves only while the page does. It does not run at one pace either: where
   a line of type needs a moment (the steps, the ceiling, the glass wall, the
   water) a screen of scrolling buys less than a second of film, and where the
   camera rushes through palms or through a door it buys three. The speeds
   between those points are joined by a curve that has no corners, so the
   camera slows into a stop instead of hitting it.

   Every piece of type sits in a part of the frame the film leaves empty, and
   it is placed in the film's own coordinates, not the window's: a line set on
   the dark ceiling stays on the ceiling when a 16:10 screen crops the sides
   off the picture. Where the empty part is light (sky, water, stone in sun)
   the type is ink; where it is dark (forest, ceiling) it is warm white. That
   is the only reason a colour or a position changes.

   The last frame is chosen and held. The film is stopped a few frames short
   of its end on purpose: seeking onto the very last frame fires `ended`, and
   some browsers then show the first one. From there the picture only comes a
   little closer, never more than two and a half percent, and the dark of the
   forest in the lower half turns into the colour of the section below.

   The type follows the film instead of narrating it. A long opening line;
   then only film through the palms; the material on the steps; a stretch of
   architecture under the roof with nothing on it but a small label; the
   three words gathering in a row across the glass wall, one to a pane;
   nothing at all while the doors open and the sound takes over; the light
   on the water; the last line, rising from behind the pool's edge as the
   camera comes over it; the held last frame. Each line stands long enough
   to be read after the picture has been looked at. Lines rise out of their
   masks on the way in and only fade on the way out, half as fast again as
   they came, so they are let go of rather than pulled away.

   Seeks are asked for in whole frames. The film has 24 of them a second, a
   time between two of them shows nothing new, and asking for it only keeps
   the decoder busy; so the target is rounded to a frame and a seek is only
   asked for when the scroll has reached another one, and only once the
   previous seek has landed. Every new seek cancels the one in flight, and a
   decoder asked sixty times a second never gets to show a frame at all. The
   files are encoded for this: a full picture every quarter second, so no
   seek has to decode more than five frames to get where it is going, and no
   frame that can only be shown once a later one has been decoded.

   The file is not the take one to one. Where a line is read, the camera is
   slowed to a crawl, and in two of those places the take itself moves fast:
   up the steps, and in towards the glass. A screen of scrolling crossed only
   a handful of frames there, and each one jumped. Those two stretches are
   stored with three and four times the frames, drawn between the real ones,
   so the file runs longer than the take. Everything below is timed in the
   take's own seconds; only the seek converts.

   Files, all under public/videos:
     stone-house.webm, stone-house.mp4   the film, 1920 x 1080, 20 s of take
                                         in 586 frames
     stone-house-poster.webp             the held last frame, shown instead
                                         of the film under reduced motion
     stone-house-first.webp              the first frame, until the film loads
     stone-house-steps.webp,             four stills from the film, for the
     stone-house-living.webp,            residence block below
     stone-house-terrace.webp,
     stone-house-pool.webp
   and under public/audio/ambient, only fetched once the sound is switched on:
     birds-far.mp3, forest-dusk.mp3,     five loops
     surf-far.mp3, pool-water.mp3,
     room-air.mp3
     bird-call-1.mp3, bird-call-2.mp3    single calls, placed at random
     door-slide.mp3                      the glass doors, once, as they open

   The house, the place and every line of copy are invented. */

const FILM_WEBM = "https://cdn.21st.dev/assets/mirror/4c/4c594a34f2035ac399de31da4c17607a0f8a8600cad555451525ded5bb3f8a5c.webm";
const FILM_MP4 = "https://cdn.21st.dev/assets/mirror/01/017004afe0dc52afeb6159a3010f446361e896494c8637257e4e0d91092914ac.mp4";
const POSTER = "https://cdn.21st.dev/assets/mirror/5e/5e3468966ae011262943ae095525fd2c599d358d364644081cba993be3f6aaf1.webp";
/** The film's first frame, shown until the film itself can be. */
const FIRST_IMAGE = "https://cdn.21st.dev/assets/mirror/95/95c4186c76ab5d51e83e0c8ba312f095ef5d0e01e452a775752bd717fe8a4108.webp";

/** Where the ring button jumps: the recongrid story right after the film. */
const ANCHOR_DETAILS = "story";

/** Seconds into the take where the camera is held. */
const HALT = 19.85;

/* Scroll progress against film seconds. The flat stretches are the slow
   zones where type is read: the picture still moves there, only very little,
   so the reader looks at the film, then reads, then moves on, and the film
   does not pull away underneath a sentence. The steep ones are where the
   camera travels and nothing is written. */
const TRAVEL: readonly (readonly [number, number])[] = [
  [0, 0],
  [0.04, 0.35],
  [0.16, 2.5], // above the ridge, under the opening line
  [0.25, 5.7], // through the palms, film only
  [0.3, 6.25], // up the steps, under the material
  [0.35, 6.9],
  [0.48, 10.9], // under the roof: architecture and one small label
  [0.555, 11.2],
  [0.625, 11.45], // at the glass wall, all but still, while the three words gather
  [0.66, 11.85],
  [0.71, 14.2], // the doors open and the camera goes through them
  [0.77, 16.1],
  [0.82, 16.9], // along the water, under the light
  [0.86, 17.6],
  [0.93, 18.75], // slowly over the edge, while the last line rises behind it
  [0.96, HALT],
  [1, HALT],
];

/* Where the far edge of the pool is in the picture, as a share of the
   film's height, second by second, measured off the film. As the camera
   glides over it the edge sinks and leaves the frame just before 18.9 s.
   The last line stands behind it and is cut off exactly there, so it rises
   out from behind the water as the camera comes over. */
const EDGE: readonly (readonly [number, number])[] = [
  [16.4, 0.611],
  [16.8, 0.625],
  [17.2, 0.645],
  [17.6, 0.672],
  [17.9, 0.705],
  [18.1, 0.735],
  [18.3, 0.776],
  [18.45, 0.815],
  [18.6, 0.862],
  [18.7, 0.912],
  [18.8, 0.978],
  [18.9, 1.08],
];
/** The pool's edge at a film second, straight between the measurements. */
const edgeAt = (time: number) => {
  if (time <= EDGE[0][0]) return EDGE[0][1];
  for (let i = 0; i < EDGE.length - 1; i += 1) {
    const [t0, y0] = EDGE[i];
    const [t1, y1] = EDGE[i + 1];
    if (time <= t1) return y0 + ((y1 - y0) * (time - t0)) / (t1 - t0);
  }
  return 2;
};

/* The glass wall has three mullions, and each word at the wall hangs just
   right of one of them, one word to a pane, so the architecture sets the
   rhythm of the row. Measured off the film, as a share of its width, while
   the camera draws up to the glass: the right-hand edge of each mullion. The
   camera comes to rest at 11.45 s; before that the mullions still spread a
   little, and the words move with them as if they were on the glass. */
const POST: readonly (readonly [number, number, number, number])[] = [
  [10.9, 0.2, 0.491, 0.745],
  [11.0, 0.211, 0.497, 0.756],
  [11.1, 0.224, 0.504, 0.768],
  [11.2, 0.229, 0.507, 0.774],
  [11.3, 0.234, 0.51, 0.779],
  [11.45, 0.236, 0.511, 0.78],
];
/** How far mullion `i` still is from where it comes to rest, in film widths. */
const postOffset = (time: number, i: 1 | 2 | 3) => {
  const rest = POST[POST.length - 1][i];
  if (time <= POST[0][0]) return POST[0][i] - rest;
  for (let j = 0; j < POST.length - 1; j += 1) {
    const a = POST[j];
    const b = POST[j + 1];
    if (time <= b[0]) return a[i] + ((b[i] - a[i]) * (time - a[0])) / (b[0] - a[0]) - rest;
  }
  return 0;
};

/* Where the row of words cannot stand in the sky: a phone, and any window so
   much taller than the film that the outer panes are cropped away. There the
   words stack at the foot instead, in the order they arrived. */
const COLUMN = "(max-width: 767px), (max-aspect-ratio: 4/3)";

/** Frames a second in the file; seeks are asked for in whole frames. */
const FRAME_RATE = 24;

/* The two dense stretches, in frames of the take: from, to, and how many
   frames of the file each frame of the take became there. */
const DENSITY: readonly (readonly [number, number, number])[] = [
  [138, 162, 3], // up the steps
  [256, 275, 4], // in towards the glass wall, until the camera has settled
];
/** Where a second of the take lies in the file, in frames of the file. */
const fileImage = (time: number) => {
  const image = time * FRAME_RATE;
  let n = image;
  for (const [from, to, factor] of DENSITY) {
    n += Math.min(Math.max(image - from, 0), to - from) * (factor - 1);
  }
  return n;
};
/** The held frame, in the file's seconds. */
const HALT_FILE = fileImage(HALT) / FRAME_RATE;

/* Tangents for a monotone cubic through TRAVEL, worked out once. A straight
   line between the points would change speed with a jolt at every point;
   this keeps the speed continuous and never runs backwards. */
const TANGENTS = (() => {
  const n = TRAVEL.length;
  const d: number[] = [];
  for (let i = 0; i < n - 1; i += 1) {
    d.push((TRAVEL[i + 1][1] - TRAVEL[i][1]) / (TRAVEL[i + 1][0] - TRAVEL[i][0]));
  }
  const m = new Array<number>(n);
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i += 1) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i += 1) {
    if (d[i] === 0) {
      m[i] = 0;
      m[i + 1] = 0;
      continue;
    }
    const a = m[i] / d[i];
    const b = m[i + 1] / d[i];
    const s = a * a + b * b;
    if (s > 9) {
      const t = 3 / Math.sqrt(s);
      m[i] = t * a * d[i];
      m[i + 1] = t * b * d[i];
    }
  }
  return m;
})();

const filmTime = (p: number) => {
  let i = 0;
  while (i < TRAVEL.length - 2 && p > TRAVEL[i + 1][0]) i += 1;
  const [x0, y0] = TRAVEL[i];
  const [x1, y1] = TRAVEL[i + 1];
  const h = x1 - x0;
  const t = Math.min(1, Math.max(0, (p - x0) / h));
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    (2 * t3 - 3 * t2 + 1) * y0 +
    (t3 - 2 * t2 + t) * h * TANGENTS[i] +
    (-2 * t3 + 3 * t2) * y1 +
    (t3 - t2) * h * TANGENTS[i + 1]
  );
};

const clamp = (v: number, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
const gentle = (t: number) => t * t * (3 - 2 * t);

/* The last line rises from behind the pool's edge over this stretch of
   scroll. It starts just below where the edge is at the beginning of it, so
   none of it shows until it comes up, and it is at rest by the time the edge
   has left the frame. */
const STAIRS = [0.862, 0.935] as const;
const EDGE_AT_START = edgeAt(filmTime(STAIRS[0]));

/** A piecewise line through [progress, value] pairs, eased per piece. */
const curve = (points: readonly (readonly [number, number])[], p: number) => {
  if (p <= points[0][0]) return points[0][1];
  for (let i = 0; i < points.length - 1; i += 1) {
    const [x0, y0] = points[i];
    const [x1, y1] = points[i + 1];
    if (p <= x1) return y0 + (y1 - y0) * gentle((p - x0) / (x1 - x0));
  }
  return points[points.length - 1][1];
};

/* How much darker the whole picture is, never a region of it. Only where a
   line has to hold on the picture, and always over long ramps: a change of
   light over a percent or two of scroll, together with a line arriving and a
   seek landing, reads as a small jolt even when nothing is late. Where no
   line is set (the palms, the door) the film is shown as it is. Under the
   roof and at the glass wall a tenth, so the ceiling holds its label and the
   windows stop glaring, while the sky stays light enough for the row of
   words set on it in ink; more on the water; at the end a tenth, so the type
   over the forest settles. */
const EXPOSURE = [
  [0.34, 0],
  [0.4, 0.1],
  [0.64, 0.1],
  [0.69, 0],
  [0.74, 0],
  [0.795, 0.22],
  [0.855, 0.22],
  [0.93, 0.1],
  [1, 0.12],
] as const;

/* On a phone the picture is cropped to its middle, where most of the empty
   parts are gone, so every line is set light over a darker picture instead,
   over the same long ramps. */
const EXPOSURE_NARROW = [
  [0, 0],
  [0.035, 0.22],
  [0.14, 0.22],
  [0.19, 0],
  [0.22, 0],
  [0.26, 0.3],
  [0.335, 0.3],
  [0.37, 0.14],
  [0.47, 0.14],
  [0.51, 0.34],
  [0.655, 0.34],
  [0.7, 0],
  [0.74, 0],
  [0.79, 0.34],
  [0.86, 0.34],
  [0.93, 0.22],
  [1, 0.24],
] as const;

/* A window that is not a phone but too tall for the row of words gets them
   as a column at the foot, light over the terrace and the floor, which need
   the same shade there that a phone gives them. */
const EXPOSURE_COLUMN = [
  [0.47, 0],
  [0.505, 0.3],
  [0.64, 0.3],
  [0.69, 0],
] as const;

type WindowPane = { enter: readonly [number, number]; exit?: readonly [number, number] };

/* When each piece of type is on screen, in scroll progress. Every exit
   takes half as long again as the entrance. Two stretches have no type at
   all: the palms, and the doors, where the film and the sound carry it. The
   last state has no exit and stays until the frame itself leaves. */
const BEATS = {
  // The invitation to switch the sound on is there from the first frame and
  // goes with the opening line.
  invitation: [{ enter: [-1, -0.5], exit: [0.13, 0.175] }],
  brand: [{ enter: [0.004, 0.03], exit: [0.155, 0.2] }, { enter: [0.935, 0.955] }],
  privateNote: [{ enter: [0.028, 0.052], exit: [0.155, 0.2] }, { enter: [0.94, 0.96] }],
  place: [{ enter: [0.012, 0.04], exit: [0.155, 0.2] }],
  one: [{ enter: [0.03, 0.06], exit: [0.125, 0.17] }],
  stoneNumber: [{ enter: [0.255, 0.275], exit: [0.32, 0.35] }],
  stoneSentence: [{ enter: [0.26, 0.28], exit: [0.32, 0.35] }],
  stoneNote: [{ enter: [0.272, 0.292], exit: [0.318, 0.348] }],
  shadow: [{ enter: [0.385, 0.405], exit: [0.445, 0.475] }],
  wordHead: [{ enter: [0.49, 0.51], exit: [0.628, 0.66] }],
  wordStone: [{ enter: [0.49, 0.51], exit: [0.628, 0.66] }],
  wordShadow: [{ enter: [0.525, 0.545], exit: [0.628, 0.66] }],
  wordAir: [{ enter: [0.56, 0.58], exit: [0.628, 0.66] }],
  light: [{ enter: [0.785, 0.805], exit: [0.835, 0.865] }],
  // "Made for the heat." is not in here: the pool's edge lets it in.
  endPlace: [{ enter: [0.93, 0.95] }],
  endText: [{ enter: [0.94, 0.96] }],
  cta: [{ enter: [0.945, 0.965] }],
} satisfies Record<string, readonly WindowPane[]>;

type Name = keyof typeof BEATS;

/* The three words at the glass wall are one composition, not three slides.
   Each stays when the next arrives and only steps back to a third, then
   all three come up together for a moment and leave as one. */
const DAMPING: Partial<Record<Name, readonly (readonly [number, number])[]>> = {
  wordStone: [
    [0.525, 1],
    [0.545, 0.3],
    [0.592, 0.3],
    [0.607, 1],
  ],
  wordShadow: [
    [0.56, 1],
    [0.58, 0.3],
    [0.592, 0.3],
    [0.607, 1],
  ],
};

/** Whether an element takes part in focus; everything else is only read. */
const INTERACTIVE: ReadonlySet<Name> = new Set(["cta", "invitation"]);

/** How far behind the line above it each line of a block moves, in scroll
    progress: about three percent of a screen. */
const STAGGER = 0.006;

const PLACE = "Rust · Postgres · NATS · Claude";
const PLACE_SHORT = "recongrid · bank ↔ ledger";

/** Each line in its own mask. The mask is padded on every side, so accents,
    descenders and an italic's overhang are never cut by it. */
const Rows = ({ rows }: { rows: readonly string[] }) => (
  <>
    {rows.map((z) => (
      <span className="sh-z" key={z}>
        <span className="sh-zi">{z}</span>
      </span>
    ))}
  </>
);

/* The sound of the place, off until somebody asks for it. Five loops and a
   handful of single calls, mixed by the same number that drives the film,
   so the birds and the forest thin out where the camera goes indoors, the
   surf comes back where the sea does and the water comes up where it
   reaches the pool. The loops are plain buffers, not <audio>
   elements: a buffer loops to the sample, an element leaves a gap at every
   turn. Nothing is fetched before the first click. */
const SOUND = {
  birds: "https://cdn.21st.dev/assets/mirror/7a/7af382ed61b923aa25a9e8440ebb1612f78fc381113433a1584695442f67ee93.mp3",
  wald: "https://cdn.21st.dev/assets/mirror/90/90742736a1d3cd3ae77a81769743c5b862bad466d4ec0d5b93382c9bffbccc8c.mp3",
  surf: "https://cdn.21st.dev/assets/mirror/66/6681e5dfb057ab1909691b2e160fdc3d23814333816ac0ace7a4b69e6c68b610.mp3",
  water: "https://cdn.21st.dev/assets/mirror/60/6007a02e1f8e559126c9c8f86f06f63b3a2f57cd1c6dc6ad1a52c0241468892e.mp3",
  room: "https://cdn.21st.dev/assets/mirror/30/309081f512bb443e92c1296013146c579b45334d30ac70ad58e323823c95898f.mp3",
} as const;
const CALLS = ["https://cdn.21st.dev/assets/mirror/1a/1aee8e33751c07a4b1d46d08c0955d4eb7f3f40e705c5caea0e8a8e16ea62518.mp3", "https://cdn.21st.dev/assets/mirror/d4/d4b6bf9be056f8e8516ab1a83c6d5bc733be7a885b83968484685935c32a0f1d.mp3"] as const;
/** The glass doors sliding apart, played once as they start to move. */
const DOOR = "https://cdn.21st.dev/assets/mirror/b6/b66c7b3c317c14bf0bb09be17ee7795b27e5d8b699270422e56204dbd101ec2b.mp3";
/** Seconds into the take where the two middle doors begin to part. */
const DOOR_TIME = 11.92;
/** How loud each loop may get at most. The water and the surf are the
    densest and the easiest to hear as noise, so they get the least. */
const TIP = { birds: 0.9, wald: 0.7, surf: 0.45, water: 0.5, room: 0.75 } as const;

type Track = keyof typeof SOUND;
type Mix = Record<Track, number> & { muffled: number };

type Anlage = {
  set: (m: Mix) => void;
  door: () => void;
  toggle: (shown: boolean) => void;
  setVisible: (yes: boolean) => void;
  close: () => void;
};

/** Where a decoded loop really starts and ends. An mp3 decoder may leave a
    few milliseconds of silence at either end, and a loop that plays them
    stutters once per turn. */
const bounds = (b: AudioBuffer) => {
  const d = b.getChannelData(0);
  let a = 0;
  while (a < Math.min(d.length, 6000) && Math.abs(d[a]) < 1e-4) a += 1;
  let e = d.length - 1;
  while (e > d.length - 6000 && e > a && Math.abs(d[e]) < 1e-4) e -= 1;
  return [a / b.sampleRate, (e + 1) / b.sampleRate] as const;
};

const buildSound = (): Anlage | null => {
  const Ctx =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  const ctx = new Ctx();
  const sum = ctx.createGain();
  sum.gain.value = 0;
  sum.connect(ctx.destination);
  // Everything outside goes through one filter, so glass and walls take the
  // top off the birds and the water together.
  const muffled = ctx.createBiquadFilter();
  muffled.type = "lowpass";
  muffled.frequency.value = 16000;
  muffled.Q.value = 0.4;
  muffled.connect(sum);
  const tracks: Record<Track, GainNode> = {
    birds: ctx.createGain(),
    wald: ctx.createGain(),
    surf: ctx.createGain(),
    water: ctx.createGain(),
    room: ctx.createGain(),
  };
  tracks.birds.connect(muffled);
  tracks.wald.connect(muffled);
  tracks.surf.connect(muffled);
  tracks.water.connect(muffled);
  tracks.room.connect(sum);
  for (const g of Object.values(tracks)) g.gain.value = 0;

  let calls: AudioBuffer[] = [];
  let door: AudioBuffer | null = null;
  let shown = false;
  let onScreen = true;
  let nextCall = 0;
  let sleep = 0;
  const alt: Mix = { birds: -1, wald: -1, surf: -1, water: -1, room: -1, muffled: -1 };

  const loadBuffer = async (url: string) => {
    const reply = await fetch(url);
    return ctx.decodeAudioData(await reply.arrayBuffer());
  };
  void Promise.all([...Object.values(SOUND), ...CALLS, DOOR].map(loadBuffer))
    .then((puffer) => {
      (Object.keys(SOUND) as Track[]).forEach((track, i) => {
        const b = puffer[i];
        const [a, e] = bounds(b);
        const q = ctx.createBufferSource();
        q.buffer = b;
        q.loop = true;
        q.loopStart = a;
        q.loopEnd = e;
        q.connect(tracks[track]);
        // Each loop starts somewhere else, so their turns never line up.
        q.start(0, a + Math.random() * (e - a));
      });
      calls = puffer.slice(Object.keys(SOUND).length, -1);
      door = puffer[puffer.length - 1];
    })
    .catch(() => {});

  const updateLevel = () => {
    const loud = shown && onScreen;
    window.clearTimeout(sleep);
    if (loud && ctx.state !== "running") void ctx.resume();
    sum.gain.setTargetAtTime(loud ? 1 : 0, ctx.currentTime, loud ? 0.6 : 0.2);
    // Once it is quiet the context is put to sleep, so a page left open
    // with the sound switched on costs nothing while it is scrolled away.
    if (!loud) sleep = window.setTimeout(() => void ctx.suspend(), 1200);
  };

  const call = (strength: number) => {
    const b = calls[Math.floor(Math.random() * calls.length)];
    if (!b) return;
    const q = ctx.createBufferSource();
    q.buffer = b;
    q.playbackRate.value = 0.93 + Math.random() * 0.14;
    const g = ctx.createGain();
    g.gain.value = (0.3 + Math.random() * 0.35) * strength;
    q.connect(g);
    if (typeof ctx.createStereoPanner === "function") {
      const side = ctx.createStereoPanner();
      side.pan.value = (Math.random() * 2 - 1) * 0.75;
      g.connect(side);
      side.connect(muffled);
    } else {
      g.connect(muffled);
    }
    q.start();
  };

  return {
    set(m) {
      if (!shown || ctx.state !== "running") return;
      const current = ctx.currentTime;
      for (const track of Object.keys(SOUND) as Track[]) {
        if (Math.abs(m[track] - alt[track]) < 0.01) continue;
        alt[track] = m[track];
        tracks[track].gain.setTargetAtTime(m[track] * TIP[track], current, 0.35);
      }
      if (Math.abs(m.muffled - alt.muffled) >= 0.01) {
        alt.muffled = m.muffled;
        // From open air to behind glass on a log scale, the way it is heard.
        muffled.frequency.setTargetAtTime(16000 * Math.pow(900 / 16000, m.muffled), current, 0.35);
      }
      const clock = performance.now();
      if (calls.length && m.birds > 0.35 && clock > nextCall) {
        if (nextCall) call(m.birds);
        nextCall = clock + 3500 + Math.random() * 6500;
      }
    },
    // Inside the room, so it bypasses the filter that dulls the outside.
    door() {
      if (!shown || !onScreen || !door || ctx.state !== "running") return;
      const q = ctx.createBufferSource();
      q.buffer = door;
      const g = ctx.createGain();
      g.gain.value = 0.85;
      q.connect(g);
      g.connect(sum);
      q.start();
    },
    toggle(yes) {
      shown = yes;
      updateLevel();
    },
    setVisible(yes) {
      onScreen = yes;
      updateLevel();
    },
    close() {
      window.clearTimeout(sleep);
      void ctx.close();
    },
  };
};

/* The mix along the drive, in film seconds rather than scroll, so it stays
   with the camera however the drive is paced: birds and the insects of the
   forest at dusk in the open, the surf far below the cliff wherever the sea
   is in the picture, the room under the roof, the pool once the doors are
   open, and everything outside dulled while there is glass between the
   camera and it. */
const KLANG = {
  wald: [
    [0, 0.55],
    [5.3, 0.6],
    [6.15, 0.45],
    [7.52, 0.25],
    [12.95, 0.25],
    [15.9, 0.45],
    [HALT, 0.4],
  ],
  surf: [
    [0, 0.35],
    [2.7, 0.2],
    [7.52, 0.08],
    [12.3, 0.08],
    [15.3, 0.4],
    [18.07, 0.8],
    [HALT, 0.85],
  ],
  birds: [
    [0, 1],
    [5.3, 1],
    [6.15, 0.75],
    [7.52, 0.3],
    [12.95, 0.3],
    [15.9, 0.7],
    [HALT, 0.6],
  ],
  water: [
    [12.3, 0],
    [14.66, 0.5],
    [16.86, 1],
    [HALT, 0.9],
  ],
  room: [
    [0, 0.1],
    [6.15, 0.15],
    [7.76, 0.9],
    [12.95, 0.9],
    [15.9, 0.2],
    [HALT, 0.15],
  ],
  muffled: [
    [6.45, 0],
    [7.76, 1],
    [12.95, 1],
    [15.3, 0],
  ],
} as const;

/* The colour of the sound switch, from what the film shows in its corner at
   each second, measured once off the film itself. On a wide window the
   corner is forest and roof until the camera is out on the terrace; on a
   tall one it starts in the sky, is under the palms and the roof from about
   the sixth second, and is sky again on the terrace. A switch reading the
   picture live copied a frame back from the graphics card four times a
   second for the same answer. */
const TONE_COLOR = { wide: [14.65], high: [6.0, 14.5] } as const;
/** Whether the switch is light at this film second: light over the dark. */
const toneLight = (time: number, portrait: boolean) =>
  portrait ? time >= TONE_COLOR.high[0] && time < TONE_COLOR.high[1] : time < TONE_COLOR.wide[0];
