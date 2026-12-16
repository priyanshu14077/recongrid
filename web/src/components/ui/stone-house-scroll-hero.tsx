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

const STILE = `
.stone-house {
  --sh-ink: #1d1a16;
  --sh-bright: #f5efe6;
  --sh-base: var(--color-bg, #11100d);
  /* Room for the site navbar over the film. */
  --sh-nav: 64px;
  /* The film's box when it covers the frame. Type is placed in fractions of
     this box, so it lands on the same part of the picture at any aspect. */
  --sh-w: max(100vw, 177.78svh);
  --sh-h: max(100svh, 56.25vw);
  --sh-edge: clamp(20px, 3.4vw, 64px);
  position: relative;
  background: var(--sh-base);
  color: var(--sh-bright);
  font-family: "Albert Sans", system-ui, sans-serif;
  -webkit-font-smoothing: antialiased;
}
.stone-house *, .stone-house *::before, .stone-house *::after { box-sizing: border-box; }

/* Long enough that every line can be read after the picture has been looked
   at, at the pace of an ordinary swipe on a trackpad. */
.stone-house .sh-segment { position: relative; height: 780svh; }
.stone-house .sh-frame {
  position: sticky;
  top: 0;
  height: 100svh;
  overflow: hidden;
  background: var(--sh-base);
}
.stone-house .sh-film {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  transform-origin: 56% 46%;
}
.stone-house .sh-exposure,
.stone-house .sh-handover,
.stone-house .sh-grain {
  position: absolute;
  inset: 0;
  pointer-events: none;
}
.stone-house .sh-exposure { background: #0c0b09; opacity: 0; }
/* Plain white noise, drawn once at the screen's pixel density and laid on
   normally: a blend mode would re-render the film into a buffer of its own on
   every frame. It sits outside the film, so the push at the end does not
   enlarge it. */
.stone-house .sh-grain {
  opacity: 0.55;
  background-repeat: repeat;
  image-rendering: pixelated;
}
/* The forest at the foot of the last frame is already close to this colour.
   The ramp only finishes the job, in an s-curve that flattens at both ends,
   so there is no line where it starts and none where it meets the page. */
.stone-house .sh-handover {
  top: auto;
  height: 42%;
  opacity: 0;
  background: linear-gradient(
    to bottom,
    rgba(17, 16, 13, 0) 0%,
    rgba(17, 16, 13, 0.02) 12%,
    rgba(17, 16, 13, 0.08) 24%,
    rgba(17, 16, 13, 0.18) 36%,
    rgba(17, 16, 13, 0.33) 48%,
    rgba(17, 16, 13, 0.52) 60%,
    rgba(17, 16, 13, 0.72) 72%,
    rgba(17, 16, 13, 0.88) 84%,
    rgba(17, 16, 13, 0.97) 93%,
    rgb(17, 16, 13) 100%
  );
}

.stone-house .sh-part { position: absolute; z-index: 2; pointer-events: none; }
.stone-house .sh-part a,
.stone-house .sh-part button { pointer-events: auto; }

/* A line in its mask. Padded so nothing of a glyph touches the clip, and
   pulled back by the same amount so the padding costs no space. */
.stone-house .sh-z {
  display: block;
  overflow: hidden;
  overflow: clip;
  padding: 0.12em 0.14em 0.22em;
  margin: -0.12em -0.14em -0.22em;
}
.stone-house .sh-zi { display: block; }
.stone-house .sh-ink { color: var(--sh-ink); }
.stone-house .sh-light { color: var(--sh-bright); }

/* Placement in film fractions: --x from the left, --y from the top, --yb from
   the bottom, --xr from the right. Clamped to the window, so a strong crop
   pushes a block inwards instead of off the screen. */
.stone-house .sh-left { left: clamp(var(--sh-edge), calc((100vw - var(--sh-w)) / 2 + var(--x) * var(--sh-w)), 70vw); }
.stone-house .sh-right { right: max(var(--sh-edge), calc((100vw - var(--sh-w)) / 2 + var(--xr) * var(--sh-w))); }
.stone-house .sh-top { top: max(calc(var(--sh-nav) + 28px), calc((100svh - var(--sh-h)) / 2 + var(--y) * var(--sh-h))); }
.stone-house .sh-bottom { bottom: max(32px, calc((100svh - var(--sh-h)) / 2 + var(--yb) * var(--sh-h))); }
/* The words at the glass wall hang from their mullions, which stand further
   out than that clamp allows on a wide screen. */
.stone-house .sh-left.sh-frei { left: calc((100vw - var(--sh-w)) / 2 + var(--x) * var(--sh-w)); }

.stone-house .sh-small {
  display: block;
  font-size: 11px;
  font-weight: 550;
  letter-spacing: 0.18em;
  line-height: 1.4;
  text-transform: uppercase;
}
.stone-house .sh-small b { font-weight: 600; }

.stone-house .sh-brand,
.stone-house .sh-place { top: calc(var(--sh-nav) + clamp(12px, 2svh, 24px)); }
.stone-house .sh-brand { left: var(--sh-edge); }
.stone-house .sh-brand .sh-brand-name {
  display: block;
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.22em;
  text-transform: uppercase;
}
/* The switch stays where it can always be found, and changes colour with
   the corner it sits in: sky at the start and at the end, palms, roof and
   ceiling in between. */
.stone-house .sh-sound {
  position: absolute;
  z-index: 3;
  top: calc(var(--sh-nav) + clamp(12px, 2svh, 24px));
  right: var(--sh-edge);
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin: -8px;
  padding: 8px;
  border: 0;
  background: none;
  color: var(--sh-ink);
  font: inherit;
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.18em;
  line-height: 1;
  text-transform: uppercase;
  opacity: 0.82;
  cursor: pointer;
  transition: color 0.6s ease, opacity 0.6s ease;
}
.stone-house .sh-sound:hover { opacity: 1; }
.stone-house .sh-sound[data-present="false"] {
  opacity: 0;
  visibility: hidden;
  transition: color 0.6s ease, opacity 0.5s ease, visibility 0s linear 0.5s;
}
.stone-house .sh-sound:focus-visible { outline: 1px solid currentColor; outline-offset: 2px; }
.stone-house .sh-private { left: var(--sh-edge); top: calc(var(--sh-nav) + clamp(12px, 2svh, 24px)); opacity: 0.72; }
.stone-house .sh-place { left: 50%; translate: -50% 0; white-space: nowrap; opacity: 0.8; }

.stone-house .sh-one p {
  margin: 0;
  font-size: clamp(38px, 4.1vw, 80px);
  font-weight: 400;
  line-height: 1.06;
  letter-spacing: -0.028em;
}

.stone-house .sh-sentence {
  margin: 14px 0 0;
  font-size: clamp(24px, 2.2vw, 42px);
  font-weight: 430;
  line-height: 1.22;
  letter-spacing: -0.016em;
}
.stone-house .sh-note { opacity: 0.8; }

/* One word at a time, set at the thing it names, with a note the way a
   drawing labels its parts. */
.stone-house .sh-word { display: flex; flex-direction: column; align-items: flex-start; gap: 12px; }
.stone-house .sh-word strong {
  /* Sized by the picture, not the window: each word has to fit the pane of
     glass or the band of ceiling it is set in, and a 16:10 window crops
     those narrower than a 16:9 one. */
  font-size: clamp(38px, calc(var(--sh-w) * 0.036), 96px);
  font-weight: 360;
  line-height: 1;
  letter-spacing: 0.05em;
  text-transform: uppercase;
}
.stone-house .sh-word .sh-small { opacity: 0.9; }
.stone-house .sh-achse { translate: -50% 0; text-align: center; }
.stone-house .sh-achse .sh-sentence { font-size: max(20px, calc(var(--sh-w) * 0.0142)); line-height: 1.2; }

.stone-house .sh-serif {
  margin: 14px 0 0;
  font-family: "Instrument Serif", Georgia, serif;
  font-weight: 400;
  letter-spacing: -0.012em;
}
.stone-house .sh-light-sentence { font-size: clamp(52px, 5.4vw, 104px); line-height: 1.02; }

.stone-house .sh-end { display: flex; align-items: flex-end; gap: clamp(28px, 3.4vw, 64px); }
.stone-house .sh-end-sentence { font-size: clamp(60px, 6.6vw, 128px); line-height: 1; }
/* The last line is cut off along the pool's edge, so the wrapper around it
   carries the cut and the line itself only rises. */
.stone-house .sh-stairs { opacity: 0; }
.stone-house .sh-end-text {
  margin: 20px 0 0;
  font-size: 16px;
  line-height: 1.5;
  color: rgba(245, 239, 230, 0.76);
}

/* The invitation to listen. The film is a different thing with its sound,
   so it is said once, plainly, low on the right where the forest is dark,
   and it goes with the opening line. Five thin bars stand for the sound:
   they breathe slowly while it is off and move with it once it is on. */
.stone-house .sh-invite {
  display: inline-flex;
  align-items: center;
  gap: 20px;
  margin: -12px;
  padding: 12px;
  border: 0;
  background: none;
  color: var(--sh-bright);
  font: inherit;
  text-align: left;
  cursor: pointer;
  animation: sh-rein 1.1s cubic-bezier(0.22, 1, 0.36, 1) 1.2s both;
}
@keyframes sh-rein {
  from { opacity: 0; transform: translate3d(0, 10px, 0); }
  to { opacity: 1; transform: none; }
}
.stone-house .sh-waves { display: inline-flex; align-items: center; gap: 4px; height: 38px; }
.stone-house .sh-waves i {
  width: 2.5px;
  height: 100%;
  border-radius: 1px;
  background: currentColor;
  transform: scaleY(0.3);
  animation: sh-atmen 2.4s ease-in-out infinite;
}
.stone-house .sh-waves i:nth-child(2) { animation-delay: -0.4s; }
.stone-house .sh-waves i:nth-child(3) { animation-delay: -0.8s; }
.stone-house .sh-waves i:nth-child(4) { animation-delay: -1.2s; }
.stone-house .sh-waves i:nth-child(5) { animation-delay: -1.6s; }
.stone-house .sh-waves[data-on="true"] i { animation: sh-klingen 0.9s ease-in-out infinite; }
.stone-house .sh-waves[data-on="true"] i:nth-child(2) { animation-duration: 0.7s; }
.stone-house .sh-waves[data-on="true"] i:nth-child(3) { animation-duration: 1.1s; }
.stone-house .sh-waves[data-on="true"] i:nth-child(4) { animation-duration: 0.8s; }
.stone-house .sh-waves[data-on="true"] i:nth-child(5) { animation-duration: 1s; }
@keyframes sh-atmen { 0%, 100% { transform: scaleY(0.22); } 50% { transform: scaleY(0.5); } }
@keyframes sh-klingen { 0%, 100% { transform: scaleY(0.3); } 50% { transform: scaleY(1); } }
.stone-house .sh-invite small {
  display: block;
  margin-bottom: 7px;
  font-size: 11px;
  font-weight: 550;
  letter-spacing: 0.18em;
  text-transform: uppercase;
  opacity: 0.72;
}
.stone-house .sh-invite-word {
  position: relative;
  display: inline-block;
  font-size: clamp(19px, 1.35vw, 24px);
  font-weight: 430;
  letter-spacing: -0.012em;
  transition: font-weight 0.45s ease;
}
/* Hover draws a line under the words and gives them a little more weight,
   the same gesture as the rows further down. */
.stone-house .sh-invite-word::after {
  content: "";
  position: absolute;
  left: 0;
  right: 0;
  bottom: -5px;
  height: 1px;
  background: currentColor;
  transform: scaleX(0.18);
  transform-origin: 0 50%;
  opacity: 0.6;
  transition: transform 0.7s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.4s ease;
}
.stone-house .sh-invite:hover .sh-invite-word,
.stone-house .sh-invite:focus-visible .sh-invite-word { font-weight: 560; }
.stone-house .sh-invite:hover .sh-invite-word::after,
.stone-house .sh-invite:focus-visible .sh-invite-word::after { transform: scaleX(1); opacity: 1; }
.stone-house .sh-invite:focus-visible { outline: 1px solid currentColor; outline-offset: 2px; }

/* The one thing to press. A thin ring whose words turn once a minute,
   slowly enough to read as the light on a sundial moves. */
.stone-house .sh-cta { position: relative; flex: none; }
.stone-house .sh-cta a {
  position: relative;
  display: grid;
  place-items: center;
  width: clamp(108px, 7vw, 136px);
  aspect-ratio: 1;
  border-radius: 50%;
  color: var(--sh-bright);
  transition: transform 0.6s cubic-bezier(0.22, 1, 0.36, 1);
}
.stone-house .sh-cta a::before {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: 50%;
  border: 1px solid rgba(245, 239, 230, 0.5);
  transition: border-color 0.4s ease;
}
.stone-house .sh-ring {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  animation: sh-drehen 60s linear infinite;
}
.stone-house .sh-ring text {
  fill: currentColor;
  font-size: 7.4px;
  font-weight: 500;
  letter-spacing: 0.2em;
  text-transform: uppercase;
}
.stone-house .sh-cta svg.sh-arrow { transition: transform 0.5s cubic-bezier(0.22, 1, 0.36, 1); }
.stone-house .sh-cta a:hover { transform: scale(1.03); }
.stone-house .sh-cta a:hover::before { border-color: rgba(245, 239, 230, 0.9); }
.stone-house .sh-cta a:hover svg.sh-arrow { transform: translate(2px, 2px); }
.stone-house a:focus-visible { outline: 1px solid currentColor; outline-offset: 6px; }
.stone-house [tabindex="-1"]:focus { outline: none; }
@keyframes sh-drehen { to { transform: rotate(360deg); } }

/* The page after the film, on the colour the forest turned into, with the
   film's grain carried on over it so the two read as one surface. */
.stone-house .sh-after { position: relative; }
.stone-house .sh-after > .sh-grain { z-index: 3; }
/* A few pixels of the page's own colour laid back over the foot of the
   frame. Where the frame lets go, its lower edge and the top of this block
   meet on the same fractional pixel, and a browser rounds the two
   separately: on some frames the film's last row slipped out from under the
   fade and showed as a thin bright line. The fade is solid there by then, so
   covering it changes nothing else. */
.stone-house .sh-after::before {
  content: "";
  position: absolute;
  z-index: 2;
  left: 0;
  right: 0;
  top: -3px;
  height: 4px;
  background: var(--sh-base);
  pointer-events: none;
}

/* The first block after the film is the quiet one. It follows the loudest
   thing on the page, so it is small, soft type in a lot of dark, and it only
   names what the film has already shown. Nothing in it is ruled: space and
   weight carry the structure. */
.stone-house .sh-next {
  position: relative;
  padding: clamp(150px, 28svh, 320px) var(--sh-edge) clamp(130px, 22svh, 260px);
  scroll-margin-top: 0;
}
.stone-house .sh-next-head {
  display: grid;
  grid-template-columns: minmax(0, 6fr) minmax(0, 4fr);
  gap: 0 clamp(32px, 6vw, 120px);
  align-items: end;
  max-width: 1320px;
}
.stone-house .sh-next-head > .sh-small {
  grid-column: 1 / -1;
  margin-bottom: 26px;
  color: rgba(245, 239, 230, 0.42);
}
.stone-house .sh-next-sentence {
  margin: 0;
  font-size: clamp(34px, 3.7vw, 68px);
  font-weight: 380;
  line-height: 1.1;
  letter-spacing: -0.028em;
}
.stone-house .sh-next-text {
  margin: 0 0 0.5em;
  max-width: 36ch;
  font-size: 16px;
  line-height: 1.65;
  color: rgba(245, 239, 230, 0.56);
}

/* Four facts, set apart by space alone. Under the pointer the sign lifts
   and brightens and the fact takes a little more weight; nothing is drawn
   and nothing grows. */
.stone-house .sh-data {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 56px clamp(28px, 4vw, 80px);
  max-width: 1320px;
  margin: clamp(110px, 18svh, 220px) 0 0;
}
.stone-house .sh-datum { display: grid; align-content: start; gap: 10px; }
.stone-house .sh-datum svg {
  display: block;
  margin-bottom: 14px;
  color: rgba(245, 239, 230, 0.4);
  transition: color 0.4s ease, transform 0.6s cubic-bezier(0.22, 1, 0.36, 1);
}
.stone-house .sh-datum dt { color: rgba(245, 239, 230, 0.4); transition: color 0.4s ease; }
.stone-house .sh-datum dd {
  margin: 0;
  max-width: 24ch;
  font-size: clamp(16px, 1.15vw, 19px);
  font-weight: 400;
  line-height: 1.45;
  color: rgba(245, 239, 230, 0.76);
  transition: font-weight 0.45s ease, color 0.4s ease;
}
.stone-house .sh-datum:hover svg { color: var(--sh-bright); transform: translateY(-3px); }
.stone-house .sh-datum:hover dt { color: rgba(245, 239, 230, 0.72); }
.stone-house .sh-datum:hover dd { font-weight: 520; color: var(--sh-bright); }

/* The residence is the loud block again: the film's four places as stills
   on a stage that holds while the page moves. Each one rises into the frame
   from below over the one before, which steps up and darkens a little as it
   goes, so they read as one behind the other and not as two sheets lying on
   each other. Beside them the four names stand as an index, and the one in
   the frame is lit. */
.stone-house .sh-house { position: relative; height: calc(100svh + 3 * 85svh); }
.stone-house .sh-stage {
  position: sticky;
  top: 0;
  height: 100svh;
  display: grid;
  grid-template-columns: minmax(0, 7fr) minmax(0, 4fr);
  gap: clamp(32px, 5vw, 104px);
  align-items: center;
  padding: clamp(28px, 7svh, 88px) var(--sh-edge);
}
.stone-house .sh-window-pane {
  position: relative;
  height: min(74svh, 50vw);
  overflow: hidden;
  border-radius: 12px;
  background: #0c0b09;
  transform-origin: 50% 60%;
}
.stone-house .sh-sheet {
  position: absolute;
  inset: 0;
  overflow: hidden;
  will-change: transform;
}
.stone-house .sh-sheet img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  will-change: transform;
}
.stone-house .sh-shadow { position: absolute; inset: 0; background: #0c0b09; opacity: 0; }
.stone-house .sh-index > .sh-small { color: rgba(245, 239, 230, 0.42); }
.stone-house .sh-names {
  display: grid;
  gap: 2px;
  margin: 30px 0 0;
  padding: 0;
  list-style: none;
}
.stone-house .sh-name {
  display: flex;
  align-items: baseline;
  gap: 18px;
  font-size: clamp(34px, 3.3vw, 60px);
  font-weight: 330;
  line-height: 1.14;
  letter-spacing: -0.03em;
  color: rgba(245, 239, 230, 0.22);
  transition: color 0.7s ease, font-weight 0.7s ease;
}
.stone-house .sh-name small {
  min-width: 2.2em;
  font-size: 11px;
  font-weight: 550;
  letter-spacing: 0.16em;
  transition: color 0.7s ease;
}
.stone-house .sh-name[data-on="true"] { color: var(--sh-bright); font-weight: 420; }
/* The line under the names belongs to the room in the frame. All four stand
   in the same cell, so the block never changes height when they swap. */
.stone-house .sh-description { display: grid; max-width: 34ch; margin-top: clamp(26px, 4.5svh, 48px); }
.stone-house .sh-description p {
  grid-area: 1 / 1;
  margin: 0;
  font-size: 16px;
  line-height: 1.6;
  color: rgba(245, 239, 230, 0.62);
  opacity: 0;
  transform: translate3d(0, 10px, 0);
  transition: opacity 0.45s ease, transform 0.8s cubic-bezier(0.22, 1, 0.36, 1);
}
.stone-house .sh-description p[data-on="true"] {
  opacity: 1;
  transform: none;
  transition-delay: 0.12s;
}
/* The one call to action on the page. Its words roll up on hover, the
   second copy taking the place of the first, and the arrow steps on. */
.stone-house .sh-request {
  display: inline-flex;
  align-items: center;
  gap: 12px;
  margin-top: clamp(34px, 6svh, 64px);
  padding: 14px 20px 14px 22px;
  border-radius: 8px;
  background: linear-gradient(180deg, #f8f3ec 0%, #ece4d8 100%);
  color: #16140f;
  font-size: 15px;
  font-weight: 500;
  text-decoration: none;
}
.stone-house .sh-request-word { display: grid; overflow: hidden; height: 1.3em; line-height: 1.3; }
.stone-house .sh-request-word span {
  grid-area: 1 / 1;
  transition: transform 0.55s cubic-bezier(0.22, 1, 0.36, 1);
}
.stone-house .sh-request-word span + span { transform: translateY(110%); }
.stone-house .sh-request:hover .sh-request-word span:first-child,
.stone-house .sh-request:focus-visible .sh-request-word span:first-child { transform: translateY(-110%); }
.stone-house .sh-request:hover .sh-request-word span + span,
.stone-house .sh-request:focus-visible .sh-request-word span + span { transform: none; }
.stone-house .sh-request svg { transition: transform 0.5s cubic-bezier(0.22, 1, 0.36, 1); }
.stone-house .sh-request:hover svg,
.stone-house .sh-request:focus-visible svg { transform: translateX(3px); }

/* Without motion the four places stand as a plain sequence of stills, a
   little further down than the stage would be, so the quiet block above
   keeps its room. */
.stone-house .sh-stills {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 56px clamp(24px, 3vw, 48px);
  padding: clamp(60px, 12svh, 140px) var(--sh-edge) clamp(110px, 18svh, 220px);
}
.stone-house .sh-stills figure { margin: 0; }
.stone-house .sh-stills img {
  display: block;
  width: 100%;
  aspect-ratio: 16 / 10;
  object-fit: cover;
  border-radius: 10px;
}
.stone-house .sh-stills figcaption { margin-top: 18px; }
.stone-house .sh-stills b { display: block; font-size: 22px; font-weight: 420; letter-spacing: -0.015em; }
.stone-house .sh-stills p { margin: 6px 0 0; max-width: 40ch; font-size: 15px; line-height: 1.6; color: rgba(245, 239, 230, 0.62); }

/* Reduced motion: the held frame as a still, with the opening line where the
   last one would stand. */
.stone-house.sh-calm .sh-segment { height: 100svh; }
.stone-house.sh-calm .sh-frame { position: relative; }
.stone-house.sh-calm .sh-handover { opacity: 1; }
.stone-house.sh-calm .sh-ring { animation: none; }

@media (max-width: 900px) {
  .stone-house .sh-next-head { grid-template-columns: minmax(0, 1fr); gap: 28px; }
  .stone-house .sh-next-head > .sh-small { margin-bottom: 0; }
  .stone-house .sh-data { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 52px 28px; }
  /* A tall window: the frame on top, the index under it, and the four names
     two by two so the whole stage still fits between the toolbars. */
  .stone-house .sh-house { height: calc(100svh + 3 * 75svh); }
  .stone-house .sh-stage {
    grid-template-columns: minmax(0, 1fr);
    align-content: center;
    gap: 26px;
    padding: 18px 20px calc(env(safe-area-inset-bottom, 0px) + 22px);
  }
  .stone-house .sh-window-pane { height: 44svh; border-radius: 10px; }
  .stone-house .sh-names { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 2px 16px; margin-top: 16px; }
  .stone-house .sh-name { gap: 10px; font-size: 26px; }
  .stone-house .sh-name small { min-width: 0; font-size: 10px; }
  .stone-house .sh-description { margin-top: 16px; }
  .stone-house .sh-description p { font-size: 15px; }
  .stone-house .sh-request { margin-top: 22px; }
  .stone-house .sh-stills { grid-template-columns: minmax(0, 1fr); padding: 0 20px 110px; }
}
@media (max-width: 560px) {
  .stone-house .sh-data { grid-template-columns: minmax(0, 1fr); gap: 44px; }
  .stone-house .sh-datum { grid-template-columns: 34px minmax(0, 1fr); column-gap: 14px; }
  .stone-house .sh-datum svg { grid-row: span 2; margin: 1px 0 0; }
}
@media (max-width: 900px) and (max-height: 700px) {
  .stone-house .sh-window-pane { height: 38svh; }
}

/* Narrow screens see the middle of the picture only. Until they get crops of
   their own, every block is set light, low and inside the margins. */
@media (max-width: 767px) {
  .stone-house .sh-segment { height: 620svh; }
  .stone-house .sh-part.sh-left,
  .stone-house .sh-part.sh-right { left: 20px; right: 20px; }
  .stone-house .sh-part.sh-top,
  .stone-house .sh-part.sh-bottom { top: auto; bottom: calc(env(safe-area-inset-bottom, 0px) + 11svh); }
  .stone-house .sh-part.sh-ink { color: var(--sh-bright); }
  .stone-house .sh-place { display: none; }
  .stone-house .sh-end { flex-direction: column; align-items: flex-start; gap: 24px; }
  .stone-house .sh-achse { translate: none; text-align: left; }
  /* Above the opening line, which takes the bottom of the screen here. */
  .stone-house .sh-part.sh-invitation { bottom: calc(env(safe-area-inset-bottom, 0px) + 11svh + 132px); }
}

/* The three words stay together, so where the row cannot stand in the sky
   they cannot share one place either, as every other block does on a phone.
   With their heading they stand as a column at the foot, in the order they
   arrived, light over the darker floor. */
@media ${COLUMN} {
  .stone-house .sh-part.sh-row { left: var(--sh-edge); right: auto; top: auto; color: var(--sh-bright); }
  .stone-house .sh-row.sh-word strong { font-size: clamp(38px, calc(var(--sh-w) * 0.036), 60px); }
  .stone-house .sh-part.sh-w3 { bottom: calc(env(safe-area-inset-bottom, 0px) + 11svh); }
  .stone-house .sh-part.sh-w2 { bottom: calc(env(safe-area-inset-bottom, 0px) + 11svh + 100px); }
  .stone-house .sh-part.sh-w1 { bottom: calc(env(safe-area-inset-bottom, 0px) + 11svh + 200px); }
  .stone-house .sh-part.sh-wk { bottom: calc(env(safe-area-inset-bottom, 0px) + 11svh + 300px); }
}

@media (prefers-reduced-motion: reduce) {
  .stone-house .sh-ring { animation: none; }
  .stone-house .sh-cta a,
  .stone-house .sh-cta svg.sh-arrow,
  .stone-house .sh-datum svg,
  .stone-house .sh-request svg,
  .stone-house .sh-request-word span { transition: none; }
}
`;

/** Plain noise, one grain per device pixel, as a data URL for a tile. */
const grainTile = () => {
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  const side = Math.round(96 * dpr);
  const c = document.createElement("canvas");
  c.width = side;
  c.height = side;
  const g = c.getContext("2d");
  if (!g) return null;
  const image = g.createImageData(side, side);
  const d = image.data;
  for (let i = 0; i < d.length; i += 4) {
    const bright = Math.random() < 0.5;
    const v = bright ? 255 : 0;
    d[i] = v;
    d[i + 1] = v;
    d[i + 2] = v;
    d[i + 3] = Math.round(Math.random() * (bright ? 16 : 22));
  }
  g.putImageData(image, 0, 0);
  return { url: c.toDataURL("image/png"), size: side / dpr };
};

export function StoneHouseScrollHero() {
  const calm = useReducedMotion() ?? false;
  const ringId = useId().replace(/:/g, "");
  const segment = useRef<HTMLDivElement>(null);
  const frameBox = useRef<HTMLDivElement>(null);
  const film = useRef<HTMLVideoElement>(null);
  const exposure = useRef<HTMLDivElement>(null);
  const handover = useRef<HTMLDivElement>(null);
  const grain = useRef<HTMLDivElement>(null);
  const grainAfter = useRef<HTMLDivElement>(null);
  const parts = useRef<Partial<Record<Name, HTMLElement | null>>>({});
  const soundButton = useRef<HTMLButtonElement>(null);
  const stairs = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLParagraphElement>(null);
  /** The three words at the glass wall, which follow their mullions. */
  const words = useRef<(HTMLElement | null)[]>([]);
  const anlage = useRef<Anlage | null>(null);
  const [sound, setSound] = useState(false);
  /** Whether the sound has been switched on at least once. */
  const heard = useRef(false);

  const toggleSound = () => {
    if (!anlage.current) anlage.current = buildSound();
    const fresh = !sound;
    if (fresh) heard.current = true;
    anlage.current?.toggle(fresh);
    setSound(fresh);
  };
  useEffect(() => () => anlage.current?.close(), []);
  const hold = (name: Name) => (el: HTMLElement | null) => {
    parts.current[name] = el;
  };
  const setWord = (i: number, name: Name) => (el: HTMLElement | null) => {
    parts.current[name] = el;
    words.current[i] = el;
  };

  // One tile for the film and the page after it, so the grain runs on
  // across the join without a change of texture.
  useEffect(() => {
    const tile = grainTile();
    if (!tile) return;
    for (const k of [grain.current, grainAfter.current]) {
      if (!k) continue;
      k.style.backgroundImage = `url(${tile.url})`;
      k.style.backgroundSize = `${tile.size}px ${tile.size}px`;
    }
  }, []);

  useEffect(() => {
    if (calm) return;
    const el = segment.current;
    const image = frameBox.current;
    const v = film.current;
    const dark = exposure.current;
    const fuss = handover.current;
    if (!el || !image || !v || !dark || !fuss) return;
    const narrow = window.matchMedia("(max-width: 767px)");
    const column = window.matchMedia(COLUMN);

    /* The decoder is woken at once, not when the first frame has arrived: a
       phone does not fetch a video nobody has asked to play (iOS ignores
       preload), so waiting for that frame waits for ever and the film stays
       black or frozen. A muted, inline video may be started without a touch,
       so it is started and stopped straight away, which is enough for the
       browser to load it and to show the frame a seek asks for. The muted
       flag is set on the element as well as the attribute, because React
       only sets the property and some browsers check the attribute. Where a
       phone refuses even that (in power saving), the first touch on the page
       does it; a touch that ends a scroll counts. */
    let kicked = false;
    const wake = () => {
      if (kicked) return;
      v.muted = true;
      v.defaultMuted = true;
      v.setAttribute("muted", "");
      const run = v.play();
      if (!run) return;
      run
        .then(() => {
          kicked = true;
          v.pause();
        })
        .catch(() => {});
    };
    wake();
    window.addEventListener("touchend", wake, { passive: true });
    window.addEventListener("pointerup", wake, { passive: true });

    /* Styles are written only when they change. Most frames nothing has
       moved, and a style written is a style the browser has to look at. */
    const last = new Map<HTMLElement, Record<string, string>>();
    const write = (target: HTMLElement, property: string, value: string) => {
      let alt = last.get(target);
      if (!alt) last.set(target, (alt = {}));
      if (alt[property] === value) return;
      alt[property] = value;
      target.style.setProperty(property, value);
    };

    // The lines of each block, found once. They rise out of their masks one
    // after the other; the block around them only fades.
    const rows = new Map<Name, HTMLElement[]>();
    for (const name of Object.keys(BEATS) as Name[]) {
      const block = parts.current[name];
      if (block) rows.set(name, [...block.querySelectorAll<HTMLElement>(".sh-zi")]);
    }

    const set = (name: Name, p: number) => {
      const target = parts.current[name];
      if (!target) return;
      let visibility = 0;
      let enter = 0;
      let exit = 0;
      let windowPane: WindowPane | null = null;
      for (const f of BEATS[name] as readonly WindowPane[]) {
        const e = gentle(clamp((p - f.enter[0]) / (f.enter[1] - f.enter[0])));
        const a = f.exit ? gentle(clamp((p - f.exit[0]) / (f.exit[1] - f.exit[0]))) : 0;
        const s = e * (1 - a);
        if (s >= visibility || !windowPane) {
          visibility = s;
          enter = e;
          exit = a;
          windowPane = f;
        }
      }
      const damping = DAMPING[name];
      const opaque = visibility * (damping ? curve(damping, p) : 1);
      const lines = rows.get(name);
      if (lines?.length && windowPane) {
        const f = windowPane;
        /* In: each line rises out of its mask, one after the other. Out:
           the lines stay where they are and the block only fades, lifting
           eight pixels and softening by a pixel and a half. Pushed back
           through their masks they looked pulled away. */
        lines.forEach((z, j) => {
          const e = gentle(clamp((p - f.enter[0] - j * STAGGER) / (f.enter[1] - f.enter[0])));
          write(z, "transform", `translate3d(0, ${((1 - e) * 108).toFixed(2)}%, 0)`);
        });
        write(target, "opacity", opaque.toFixed(3));
        write(target, "transform", `translate3d(0, ${(-exit * 8).toFixed(2)}px, 0)`);
        write(
          target,
          "filter",
          exit < 0.02 || opaque < 0.002 ? "none" : `blur(${(exit * 1.5).toFixed(2)}px)`,
        );
        return;
      }
      // In from 14 px below, out 8 px upwards; never further than that.
      const y = (1 - enter) * 14 - exit * 8;
      const blur = (1 - enter) * 3.5 + exit * 1.5;
      write(target, "opacity", opaque.toFixed(3));
      write(target, "transform", `translate3d(0, ${y.toFixed(2)}px, 0)`);
      write(
        target,
        "filter",
        blur < 0.02 || visibility < 0.002 ? "none" : `blur(${blur.toFixed(2)}px)`,
      );
      if (INTERACTIVE.has(name))
        write(target, "visibility", visibility < 0.02 ? "hidden" : "visible");
    };

    let frame = 0;
    let running = false;
    let erst = true;
    let actual = 0;
    let doorReady = true;
    let lastDoor = Number.POSITIVE_INFINITY;
    let lastTime = 0;
    const beat = (current: number) => {
      if (!running) return;
      frame = requestAnimationFrame(beat);
      /* An eighth of the gap per sixtieth of a second, whatever the refresh
         rate; per frame it would run twice as fast at 120 Hz. Capped, so the
         first frame after a pause does not jump. */
      const dt = lastTime ? Math.min(64, current - lastTime) : 16.7;
      lastTime = current;
      const follow = 1 - Math.pow(1 - 0.12, dt / 16.7);

      // Geometry first, once, before anything is written.
      const high = image.clientHeight;
      const r = el.getBoundingClientRect();
      const range = Math.max(1, r.height - high);
      const travel = -r.top;
      const goal = clamp(travel / range);
      if (erst) {
        actual = goal;
        erst = false;
      }
      actual += (goal - actual) * follow;
      if (Math.abs(goal - actual) < 0.0003) actual = goal;
      const p = actual;
      const wide = image.clientWidth;
      const filmWide = Math.max(wide, (high * 16) / 9);
      const filmHigh = Math.max(high, wide * 0.5625);
      // Where the last line stands in the frame, read only near the end.
      const open = stairs.current;
      let openTop = 0;
      let openBottom = 0;
      if (open && p > 0.8) {
        const a = open.getBoundingClientRect();
        const b = image.getBoundingClientRect();
        openTop = a.top - b.top;
        openBottom = a.bottom - b.top;
      }

      /* Rounded to the middle of a frame, so a seek lands on that frame and
         not on the edge of the one before it; asked for only when that is a
         different frame from the one on screen. */
      const time = Math.min(filmTime(p), HALT);
      const imageTime = Math.min((Math.floor(fileImage(time)) + 0.5) / FRAME_RATE, HALT_FILE);
      if (v.readyState >= 1 && !v.seeking && Math.abs(v.currentTime - imageTime) > 0.04) {
        v.currentTime = imageTime;
      }
      /* The doors sound once, when the film crosses the moment they start to
         move going forwards. Scrolling back well before it arms it again. */
      if (doorReady && time >= DOOR_TIME && lastDoor < DOOR_TIME) {
        anlage.current?.door();
        doorReady = false;
      }
      if (time < DOOR_TIME - 0.5) doorReady = true;
      lastDoor = time;

      /* The held frame keeps coming closer by two percent, and by half a
         percent more while it leaves. */
      const halt = gentle(clamp((p - 0.96) / 0.04));
      const walk = clamp((travel - range) / high);
      const scale = 1 + 0.02 * halt + 0.005 * walk;
      write(
        v,
        "transform",
        `translate3d(0, ${(-4 * halt).toFixed(2)}px, 0) scale(${scale.toFixed(4)})`,
      );

      const coverage = narrow.matches
        ? curve(EXPOSURE_NARROW, p)
        : Math.max(curve(EXPOSURE, p), column.matches ? curve(EXPOSURE_COLUMN, p) : 0);
      write(dark, "opacity", coverage.toFixed(3));
      /* The foot turns into the page from raw geometry, not from the eased
         value: an eased fade lags a fast flick, and the lagging edge of the
         picture would come into view unfaded. */
      write(
        fuss,
        "opacity",
        gentle(clamp((travel - (range - high * 0.6)) / (high * 0.6))).toFixed(3),
      );

      for (const name of Object.keys(BEATS) as Name[]) set(name, p);

      /* The words at the glass wall ride with their mullions until the
         camera has come to rest; in the column at the foot they stand. */
      const inColumn = column.matches;
      words.current.forEach((w, i) => {
        if (!w) return;
        const dx = inColumn ? 0 : postOffset(time, (i + 1) as 1 | 2 | 3) * filmWide;
        write(w, "translate", inColumn ? "none" : `${dx.toFixed(1)}px 0`);
      });

      /* The last line is cut off where the pool's edge is on screen, so
         only what stands above the water shows, and it rises from just
         under where the edge was when the stretch began. The edge sinks as
         the camera comes over it and the line comes up to meet it; once
         the edge has passed below, the cut is dropped. */
      const tit = title.current;
      if (open && tit) {
        if (p <= 0.8) {
          write(open, "opacity", "0");
        } else {
          const top = (high - filmHigh) / 2;
          const edge = top + edgeAt(time) * filmHigh;
          const deep = Math.max(0, top + EDGE_AT_START * filmHigh - openTop + 6);
          const rise = gentle(clamp((p - STAIRS[0]) / (STAIRS[1] - STAIRS[0])));
          write(tit, "transform", `translate3d(0, ${(deep * (1 - rise)).toFixed(2)}px, 0)`);
          write(
            open,
            "clip-path",
            edge > openBottom + 40
              ? "none"
              : `inset(-40% -12% ${(openBottom - edge).toFixed(1)}px -12%)`,
          );
          write(open, "opacity", "1");
        }
      }

      /* The small switch keeps out of the first frame, where the large
         invitation already asks: it comes once the sound has been switched
         on, or once the invitation has gone with the opening line, so the
         sound can still be found later. */
      const tk = soundButton.current;
      if (tk) {
        const present = heard.current || p > 0.175;
        if (tk.dataset.present !== String(present)) tk.dataset.present = String(present);
        const bright = toneLight(time, wide < high);
        write(tk, "color", bright ? "var(--sh-bright)" : "var(--sh-ink)");
      }
      anlage.current?.set({
        birds: curve(KLANG.birds, time),
        wald: curve(KLANG.wald, time),
        surf: curve(KLANG.surf, time),
        water: curve(KLANG.water, time),
        room: curve(KLANG.room, time),
        muffled: curve(KLANG.muffled, time),
      });
    };

    /* The loop runs only while the stretch is within a third of a window of
       the screen; further away it reads nothing and writes nothing. */
    // The sound goes quiet with the loop: scrolled away or in a hidden tab.
    let inImage = false;
    const audible = () => anlage.current?.setVisible(inImage && !document.hidden);
    const start = () => {
      if (running) return;
      running = true;
      lastTime = 0;
      frame = requestAnimationFrame(beat);
    };
    const pause = () => {
      running = false;
      cancelAnimationFrame(frame);
    };
    const awake = new IntersectionObserver(
      ([entry]) => {
        inImage = !!entry?.isIntersecting;
        if (inImage) start();
        else pause();
        audible();
      },
      { rootMargin: "35% 0px" },
    );
    awake.observe(el);
    document.addEventListener("visibilitychange", audible);
    return () => {
      awake.disconnect();
      document.removeEventListener("visibilitychange", audible);
      window.removeEventListener("touchend", wake);
      window.removeEventListener("pointerup", wake);
      pause();
    };
  }, [calm]);

  /* Real anchors, so they work without script and can be opened in a new
     tab; with script the page glides there instead of jumping. */
  const springe = (e: MouseEvent<HTMLAnchorElement>, id: string) => {
    const target = document.getElementById(id);
    if (!target) return;
    e.preventDefault();
    target.scrollIntoView({ behavior: calm ? "auto" : "smooth", block: "start" });
    target.focus({ preventScroll: true });
  };

  const cta = (
    <div
      className="sh-cta"
      ref={hold("cta")}
      style={calm ? undefined : { opacity: 0, visibility: "hidden" }}
    >
      <a
        href={`#${ANCHOR_DETAILS}`}
        aria-label="See how it reconciles"
        onClick={(e) => springe(e, ANCHOR_DETAILS)}
      >
        <svg className="sh-ring" viewBox="0 0 100 100" aria-hidden>
          <defs>
            <path id={ringId} d="M 50,50 m -39,0 a 39,39 0 1,1 78,0 a 39,39 0 1,1 -78,0" />
          </defs>
          <text>
            <textPath href={`#${ringId}`} textLength={243} lengthAdjust="spacing">
              How it reconciles · How it reconciles ·
            </textPath>
          </text>
        </svg>
        <ArrowDownRight className="sh-arrow" size={22} strokeWidth={1.25} aria-hidden />
      </a>
    </div>
  );

  return (
    <section className={`stone-house${calm ? " sh-calm" : ""}`} aria-label="recongrid">
      <style>{STILE}</style>

      <div className="sh-segment" ref={segment}>
        <div className="sh-frame" ref={frameBox}>
          {calm ? (
            <img
              className="sh-film"
              src={POSTER}
              alt="Two steep green peaks rising from the sea at dusk, seen from a forested ridge"
            />
          ) : (
            <video
              ref={film}
              className="sh-film"
              preload="auto"
              poster={FIRST_IMAGE}
              muted
              playsInline
              disablePictureInPicture
              aria-label="A camera flight over a forested ridge above the sea, up stone steps onto a terrace, through a house with a deep timber roof and glass walls, and out over an infinity pool towards two steep peaks"
            >
              <source src={FILM_MP4} type='video/mp4; codecs="avc1.640032"' />
              <source src={FILM_WEBM} type="video/webm" />
            </video>
          )}
          <div className="sh-exposure" ref={exposure} aria-hidden />
          <div className="sh-handover" ref={handover} aria-hidden />
          <div className="sh-grain" ref={grain} aria-hidden />

          <span
            className="sh-part sh-private sh-ink sh-small"
            ref={hold("privateNote")}
            style={calm ? undefined : { opacity: 0 }}
          >
            Bank ↔ ledger reconciliation
          </span>
          {!calm && (
            <button
              type="button"
              ref={soundButton}
              className="sh-sound"
              data-present="false"
              aria-pressed={sound}
              onClick={toggleSound}
            >
              {sound ? (
                <Volume2 size={14} strokeWidth={1.5} aria-hidden />
              ) : (
                <VolumeX size={14} strokeWidth={1.5} aria-hidden />
              )}
              <span>{sound ? "Sound on" : "Sound off"}</span>
            </button>
          )}
          {!calm && (
            <div
              className="sh-part sh-right sh-bottom sh-light sh-invitation"
              ref={hold("invitation")}
              style={{ "--xr": 0.052, "--yb": 0.085 } as CSSProperties}
            >
              <button
                type="button"
                className="sh-invite"
                aria-pressed={sound}
                onClick={toggleSound}
              >
                <span className="sh-waves" data-on={sound} aria-hidden>
                  <i />
                  <i />
                  <i />
                  <i />
                  <i />
                </span>
                <span>
                  <small>{sound ? "Sound on" : "Best with sound"}</small>
                  <span className="sh-invite-word">
                    {sound ? "Now scroll slowly" : "Turn the sound on"}
                  </span>
                </span>
              </button>
            </div>
          )}
          <span
            className="sh-part sh-place sh-ink sh-small"
            ref={hold("place")}
            style={calm ? undefined : { opacity: 0 }}
          >
            {PLACE}
          </span>

          {calm ? (
            <div
              className="sh-part sh-right sh-bottom sh-light"
              style={{ "--xr": 0.052, "--yb": 0.1 } as CSSProperties}
            >
              <div className="sh-end">
                <div>
                  <p className="sh-serif sh-end-sentence">
                    Every payment,
                    <br />
                    accounted for.
                  </p>
                </div>
                {cta}
              </div>
            </div>
          ) : (
            <>
              {/* Place: low on the left, on the dark of the slope, under the
                  sea and clear of the house and the peaks. */}
              <div
                className="sh-part sh-one sh-left sh-bottom sh-light"
                ref={hold("one")}
                style={{ "--x": 0.052, "--yb": 0.085, opacity: 0 } as CSSProperties}
              >
                <p>
                  <Rows rows={["Every payment,", "accounted for."]} />
                </p>
              </div>

              {/* Stone: in the dark under the roof, right of the steps it
                  talks about. That dark holds for the whole stretch the
                  camera takes up the steps. */}
              <div
                className="sh-part sh-left sh-top sh-light"
                style={{ "--x": 0.62, "--y": 0.25 } as CSSProperties}
              >
                <span className="sh-small" ref={hold("stoneNumber")} style={{ opacity: 0 }}>
                  <b>01</b> / Ingest
                </span>
                <p className="sh-sentence" ref={hold("stoneSentence")} style={{ opacity: 0 }}>
                  <Rows rows={["Every line.", "Every invoice.", "Upserted once."]} />
                </p>
                <span
                  className="sh-small sh-note"
                  ref={hold("stoneNote")}
                  style={{ opacity: 0, marginTop: 18 }}
                >
                  Postgres · NATS JetStream
                </span>
              </div>

              {/* Shade: the stretch under the roof is left to the
                  architecture. Only a small label on the underside of the
                  roof, on the axis the camera travels along, between the
                  two rows of downlights. */}
              <div
                className="sh-part sh-left sh-top sh-light sh-achse"
                ref={hold("shadow")}
                style={{ "--x": 0.507, "--y": 0.042, opacity: 0 } as CSSProperties}
              >
                <span className="sh-small">
                  <b>02</b> / Workers
                </span>
              </div>

              {/* At the glass wall the camera nearly stops, and the frame
                  holds all three at once: the terrace, the roof, the view.
                  So do the words, which gather there into one row across
                  the sky, one to a pane: the heading in the first, then
                  each word hanging just right of a mullion. */}
              <div
                className="sh-part sh-left sh-top sh-ink sh-row sh-wk"
                ref={hold("wordHead")}
                style={{ "--x": 0.04, "--y": 0.165, opacity: 0 } as CSSProperties}
              >
                <span className="sh-small">
                  <b>03</b> / Layers
                </span>
              </div>
              <div
                className="sh-part sh-word sh-left sh-frei sh-top sh-ink sh-row sh-w1"
                ref={setWord(0, "wordStone")}
                style={{ "--x": 0.25, "--y": 0.165, opacity: 0 } as CSSProperties}
              >
                <strong>
                  <Rows rows={["Exact"]} />
                </strong>
                <span className="sh-small">Auto-accepted</span>
              </div>
              <div
                className="sh-part sh-word sh-left sh-frei sh-top sh-ink sh-row sh-w2"
                ref={setWord(1, "wordShadow")}
                style={{ "--x": 0.525, "--y": 0.165, opacity: 0 } as CSSProperties}
              >
                <strong>
                  <Rows rows={["Fuzzy"]} />
                </strong>
                <span className="sh-small">Name · fee · sum</span>
              </div>
              <div
                className="sh-part sh-word sh-left sh-frei sh-top sh-ink sh-row sh-w3"
                ref={setWord(2, "wordAir")}
                style={{ "--x": 0.794, "--y": 0.165, opacity: 0 } as CSSProperties}
              >
                <strong>
                  <Rows rows={["Agent"]} />
                </strong>
                <span className="sh-small">Claude proposes</span>
              </div>

              {/* Light: on the water, which is where the light is. */}
              <div
                className="sh-part sh-left sh-bottom sh-light"
                ref={hold("light")}
                style={{ "--x": 0.052, "--yb": 0.06, opacity: 0 } as CSSProperties}
              >
                <span className="sh-small">
                  <b>04</b> / Review
                </span>
                <p className="sh-serif sh-light-sentence">
                  <Rows rows={["Claude proposes.", "People decide."]} />
                </p>
              </div>

              {/* The held frame: low on the right, on the forest, which is
                  also where the page continues. The last line stands behind
                  the pool's edge and rises from behind it as the camera
                  comes over the water; the rest follows once it is up. */}
              <div
                className="sh-part sh-right sh-bottom sh-light"
                style={{ "--xr": 0.052, "--yb": 0.1 } as CSSProperties}
              >
                <div className="sh-end">
                  <div>
                    <span className="sh-small" ref={hold("endPlace")} style={{ opacity: 0 }}>
                      {PLACE_SHORT}
                    </span>
                    <div className="sh-stairs" ref={stairs}>
                      <p className="sh-serif sh-end-sentence" ref={title}>
                        Built to
                        <br />
                        balance.
                      </p>
                    </div>
                    <p className="sh-end-text" ref={hold("endText")} style={{ opacity: 0 }}>
                      Sum of bank = sum of ledger, or the gap is tagged.
                    </p>
                  </div>
                  {cta}
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {/* The recongrid story follows directly; this keeps the seam cover and
          carries the grain a little way past the join. */}
      <div className="sh-after" aria-hidden>
        <div className="sh-grain" ref={grainAfter} style={{ height: "40svh" }} />
      </div>
    </section>
  );
}
