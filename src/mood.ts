// "How are you feeling?": turns whatever was typed into a mix from the downloaded songs.
// Everything happens on this computer: words are matched to moods, tempos, years, genres and
// artists, and songs are scored by tempo, loudness, genre and title.
import { genreOfSong, styleOfSong } from "./albums";
import { distance, searchText, textMatches } from "./fuzzy";
import { effectiveMeta } from "./meta";
import { rng } from "./mixes";
import { playList } from "./player";
import { get, set } from "./store";
import type { Library, Track } from "./types";

export type MoodLook = "happy" | "sad" | "angry" | "calm" | "love" | "hype" | "dreamy" | "dark" | "nostalgic" | "focus" | "any";

export interface MoodMix {
  /** What was typed. */
  text: string;
  look: MoodLook;
  ids: string[];
  /** What the mix is, in a few words. */
  note: string;
  /** Someone might be having a really hard time: shown quietly, with where to find help. */
  care?: boolean;
  /** Changes with every shuffle. */
  seed: number;
}

interface Mood {
  look: MoodLook;
  /** Unhappy 0 .. happy 1, and still 0 .. energetic 1. */
  v: number;
  e: number;
  words: string;
  /** Genres and styles that suit it. */
  genres: RegExp;
  note: string;
}

const MOODS: Mood[] = [
  { look: "happy", v: 0.92, e: 0.66, note: "bright and upbeat", genres: /pop|funk|disco|soul|ska|reggae|motown|k-pop|j-pop|dance/i, words: "happy joy joyful glad great good amazing awesome cheerful sunny smile smiling delighted excellent fantastic wonderful lucky grateful thankful blessed proud silly goofy giddy playful fun bubbly bright optimistic hopeful summer sunshine yay cute content ecstatic elated thrilled overjoyed merry jolly chipper radiant glowing beaming positive uplifting uplifted upbeat feelgood pleased satisfied fulfilled carefree lighthearted refreshed refreshing alive sparkly peppy perky zesty vibrant colorful spring beach picnic barbecue birthday celebration celebrating celebrate cheer laughing laugh giggly wholesome warm relieved relief appreciated loved welcome sweet charming whimsical" },
  { look: "sad", v: 0.12, e: 0.22, note: "slow and heavy-hearted", genres: /blues|folk|singer|acoustic|indie|emo|soul|ballad|slowcore|shoegaze/i, words: "sad down blue unhappy depressed depressing gloomy crying cry tears tearful heartbroken heartbreak lonely alone miserable hurt hurting grief grieving mourning upset hopeless disappointed rejected dumped breakup empty low melancholy melancholic somber sorrow regret homesick rainy rain heartache heartbreaking weepy sobbing sob bawling bummed gutted devastated crushed defeated broken shattered wrecked awful terrible horrible bad worse worst abandoned ignored unloved unwanted worthless useless ashamed shame embarrassed isolated misunderstood helpless pained suffering struggling mopey glum dejected despondent despair disheartened discouraged letdown loss losing goodbye farewell funeral ex divorce sorry remorse bleak grey gray dreary sulking sulky whiny blah" },
  { look: "angry", v: 0.18, e: 0.95, note: "loud and fast", genres: /metal|punk|hardcore|industrial|rock|trap|grunge|drill/i, words: "angry anger mad furious rage raging pissed annoyed irritated frustrated hate hateful livid violent aggressive heated fuming revenge betrayed salty bitter fight scream screaming destroy smash infuriated enraged outraged aggravated agitated annoying bothered irritable cranky grumpy grouchy vengeful spiteful resentful resentment hostile rebellious rebel defiant riot chaos chaotic feral savage ruthless brutal intense explosive venting vent rant ranting unhinged petty offended insulted cheated disrespected heavy thrash mosh moshing punch kick break" },
  { look: "calm", v: 0.66, e: 0.12, note: "soft and slow", genres: /ambient|classical|acoustic|chill|lo-?fi|jazz|new age|bossa|folk|soul|downtempo|piano/i, words: "calm peaceful peace relaxed relaxing relax chill chilled chilling serene quiet mellow soft gentle tranquil zen easy cozy comfy comfortable lazy slow breathe unwind sunday tea bath spa meditate meditation still soothing mild tender light airy breezy balanced grounded centered mindful mindfulness yoga stretching stretch massage hammock garden gardening nature forest breeze evening dusk dawn slowly laidback leisurely unbothered untroubled snug fireplace blanket candle candles candlelight wine snow snowy winter hush hushed silent silence delicate healing heal recover recovering sick ill headache hangover hungover rest resting restful" },
  { look: "calm", v: 0.55, e: 0.06, note: "quiet enough to drift off to", genres: /ambient|classical|acoustic|lo-?fi|new age|piano|folk/i, words: "sleepy sleep tired exhausted drained bed bedtime nap drowsy burnt burnout insomnia asleep slumber snooze snoozing yawning yawn fatigued fatigue weary worn beat pooped wiped sluggish groggy lethargic dozy zonked knackered insomniac lullaby lullabies pajamas" },
  { look: "calm", v: 0.6, e: 0.18, note: "steady, to take the edge off", genres: /ambient|acoustic|chill|lo-?fi|jazz|folk|soul|classical/i, words: "anxious anxiety nervous stressed stress worried worry overwhelmed panicky panic scared afraid tense restless overthinking nerves jittery jumpy uneasy unsettled paranoid terrified frightened fearful fear dread dreading pressured pressure exam exams deadline deadlines interview burdened swamped frazzled frantic spiraling spiralling insecure shaky uncertain unsure doubt doubtful confused conflicted" },
  { look: "love", v: 0.8, e: 0.4, note: "warm and close", genres: /r&b|soul|rnb|pop|jazz|bossa|ballad|funk/i, words: "love loving lovely romantic romance crush crushing flirty smitten date kiss kissing valentine valentines wedding passionate passion sensual affectionate butterflies adore intimate lovey infatuated enamored enamoured beloved cuddly cuddle cuddling snuggle snuggling hug hugs hugging anniversary honeymoon proposal soulmate darling baby charmed tenderness devoted sexy seductive sultry steamy horny flirting flirt yearning longing desire attraction attracted slowdance candlelit" },
  { look: "hype", v: 0.78, e: 0.96, note: "all energy", genres: /edm|electronic|house|techno|dance|hip.?hop|rap|trap|drum|dubstep|hardstyle|metal|punk/i, words: "hype hyped energetic energy pumped excited party partying dance dancing gym workout lifting running run sprint unstoppable powerful power strong adrenaline wild crazy lit fire beast motivated motivation confident confidence invincible victory winning win epic boss turnt rave fast energized energised amped psyched stoked buzzing electric electrifying jumping jump hop bouncing bouncy bounce club clubbing dancefloor festival concert drunk tipsy drinks cardio jog jogging cycling spin hiit boxing training train exercise exercising sweat sweaty pushups squats marathon race racing sprinting football basketball soccer skate skating skateboarding gaming game gamer battle ready fearless brave bold cocky badass swagger hustle hustling grind grinding determined ambitious champion champ warrior fierce mighty hyperactive hyper caffeinated coffee morning wake waking awake loud turbo speed pregame banger bangers slay iconic" },
  { look: "dreamy", v: 0.58, e: 0.3, note: "hazy and floating", genres: /dream|shoegaze|ambient|indie|synth|psychedelic|chill|vapor|trip.?hop|alternative/i, words: "dreamy dream dreaming floaty floating hazy high space spacey spaced ethereal magical mystical surreal trippy psychedelic stars starry night midnight moonlight ocean underwater cloudy foggy lost wandering curious weird daydream daydreaming daydreamy drifting drift adrift zoned stoned baked cosmic galaxy universe planet moon moony heavenly angelic enchanted enchanting fairytale fantasy whimsy otherworldly hypnotic hypnotized entranced mist misty fog blurry nebulous introspective contemplative pensive reflective wonder wonderstruck awe existential philosophical imaginative creative inspired artsy art painting drawing sunset twilight" },
  { look: "dark", v: 0.2, e: 0.6, note: "dark and brooding", genres: /goth|industrial|metal|dark|trip.?hop|post-?punk|witch|darkwave|techno|alternative/i, words: "dark evil spooky creepy haunted gothic goth villain villainous sinister brooding moody edgy eerie halloween vampire doom cursed numb jealous guilty cold mysterious darkness shadow shadows shadowy ominous menacing wicked devil devilish demon demonic witchy witch ghost ghostly grim macabre morbid twisted sinful sin poisonous toxic possessed bloody horror thriller suspense noir mysteriously cynical detached emotionless apathetic envious envy obsessed obsession secretive dangerous danger scheming plotting" },
  { look: "nostalgic", v: 0.6, e: 0.42, note: "older songs you know well", genres: /rock|pop|soul|oldies|classic|country|folk|disco|new wave/i, words: "nostalgic nostalgia memories memory remember childhood old oldschool throwback retro vintage bittersweet reminiscing reminisce wistful sentimental miss missing childlike kid teenage teenager highschool school prom reunion grandma grandpa mom dad parents hometown home family classic classics oldie oldies timeless antique vinyl cassette mixtape yesterday past yearbook" },
  { look: "focus", v: 0.56, e: 0.34, note: "steady background for getting things done", genres: /lo-?fi|ambient|classical|instrumental|jazz|electronic|chill|soundtrack|piano/i, words: "focus focused focusing study studying work working coding code homework reading read concentrate concentration productive writing thinking bored boring meh okay ok fine alright concentrated laser typing programming essay thesis paper office job commute commuting cleaning clean chores dishes laundry cooking cook baking bake tidying organizing organising planning paperwork library desk background neutral normal whatever idle busy efficient disciplined average indifferent patient crafting knitting sewing" },
  { look: "hype", v: 0.7, e: 0.6, note: "songs for the road", genres: /rock|pop|country|hip.?hop|indie|alternative/i, words: "driving drive road roadtrip trip travel adventure adventurous free freedom highway cruising drives traffic roadtripping journey journeying explore exploring wander wanderlust vacation holiday flying flight airport camping hiking hike mountains mountain escape escaping runaway liberated independent open window windows sunrise desert west" },
];

/** Things said in more than one word, and the word they come down to. */
const PHRASES: [RegExp, string][] = [
  [/\b(the|my|our|this) (house|garage|country|metal|swing)\b/g, " "], // the place, not the music
  [/\b(cheer|pick|lift) me up\b|\bon top of the world\b|\bover the moon\b|\b(good|great|best) (mood|vibes?|day)\b|\bcloud nine\b|\bmake me (smile|happy)\b/g, " want happy "],
  [/\b(hype|pump|wake|psych|amp) me up\b|\bfired up\b|\blet'?s go+\b|\blet loose\b|\bturn(ed)? up\b|\bget moving\b|\bmain character\b|\bleg day\b|\bwork(ing)? out\b/g, " want hyped "],
  [/\b(calm|slow|settle|cool) me down\b|\b(wind|winding|calm|slow) down\b|\bchill(ing)? out\b|\bpeace and quiet\b|\bat peace\b|\btake it easy\b|\brainy day\b/g, " want calm "],
  [/\bcan'?t (sleep|fall asleep)\b|\bfall asleep\b|\bgo(ing)? to (sleep|bed)\b|\bburn(t|ed)? out\b|\bworn out\b|\bwiped out\b|\bhalf asleep\b/g, " sleepy "],
  [/\b(broke|breaking|break) up\b|\bmiss(ing)? (my ex|him|her|them|you)\b|\bheart ?broken\b|\bbroken heart(ed)?\b|\blet down\b|\bfeel(ing)? down\b|\bunder the weather\b|\b(bad|rough|hard|long|terrible|awful) (day|week|time|mood)\b|\bneed a hug\b|\bin my feelings\b/g, " sad "],
  [/\bpissed( off)?\b|\bfed up\b|\bticked off\b|\bsick of\b|\bhad enough\b|\bso done\b|\bblow(ing)? off steam\b|\blose my mind\b/g, " angry "],
  [/\b(on edge|stressed out|freak(ed|ing)? out|butterflies in my stomach|too much going on)\b/g, " anxious "],
  [/\b(in|falling in|making) love\b|\bdate night\b|\bhead over heels\b|\bslow danc(e|ing)\b/g, " romantic "],
  [/\blate night\b|\b(zoned|spaced) out\b|\bhead in the clouds\b/g, " dreamy "],
  [/\b(good|the) old (days|times)\b|\bback in the day\b|\bold school\b|\bhigh school\b|\bgrow(ing)? up\b/g, " nostalgic "],
  [/\broad ?trip\b|\bwindows down\b|\blong drive\b/g, " roadtrip "],
  [/\block(ed)? in\b|\bget(ting)? (stuff|things|work) done\b|\bin the zone\b/g, " focused "],
];
const EMOJI: [RegExp, string][] = [
  [/😀|😃|😄|😁|😆|😊|🙂|☺️?|😎|🤗|🌞|☀️?|🌈|😋|😂|🤣/gu, " happy "],
  [/😢|😭|😞|😔|☹️?|🙁|💔|🥺|😿|🌧️?|😩|😫/gu, " sad "],
  [/😡|😠|🤬|👿|💢|😤/gu, " angry "],
  [/😌|🧘|🍵|🛀|🌿|☕/gu, " calm "],
  [/😴|💤|🥱|😪/gu, " sleepy "],
  [/😰|😨|😱|😬|😟|😖/gu, " anxious "],
  [/❤️?|🥰|😍|😘|💕|💖|💘|💗|🌹|💋/gu, " love "],
  [/🔥|🥳|🎉|💪|🏋️?|🏃|🕺|💃|⚡|🚀|🤘/gu, " hyped "],
  [/🌙|✨|🌌|☁️?|🦋|🔮|😶‍🌫️/gu, " dreamy "],
  [/😈|💀|☠️?|🖤|🦇|🧛|👻|🎃/gu, " dark "],
  [/📼|📻|🕰️?/gu, " nostalgic "],
  [/📚|💻|📖|✍️?|🤓/gu, " focus "],
  [/🚗|🛣️?|✈️?|🏕️?/gu, " roadtrip "],
];
/** "very" makes a feeling stronger, "a bit" weaker. */
const STRONG = new Set("very really super so extremely pretty too incredibly insanely absolutely totally completely fucking freaking hella mega ultra".split(" "));
const WEAK = new Set("bit little kinda kind sort sorta slightly somewhat mildly".split(" "));
/** What comes after these is what the mix should be, more than how things are now. */
const TURN = new Set("but want wanna need gimme although though instead".split(" "));

const STOP = new Set("i im i'm am is are was be been feel feeling feels like a an the of to and or so very really super kinda kind sort bit little my me today tonight now just some something music songs song play want need wanna give in on at for with it its that this from by please mood vibe vibes right pretty extremely too much more lot".split(" "));
const NOT = new Set(["not", "dont", "don't", "never", "no", "isnt", "aint", "without", "anti"]);

/** Genre names people type, and what they look like in song details. These are never read as moods. */
const GENRES: Record<string, RegExp> = Object.fromEntries(
  "jazz rock pop metal punk blues soul funk disco folk country classical ambient techno house trance dubstep trap reggae reggaeton ska gospel opera indie grunge emo shoegaze electronic electronica alternative acoustic latin salsa bossa samba swing bluegrass hardcore industrial synthwave vaporwave synthpop drill grime garage hyperpop psychedelic progressive soundtrack anime vocaloid instrumental piano orchestral ballad motown"
    .split(" ")
    .map((g) => [g, new RegExp(`(^|[^a-z])${g}`, "i")]),
);
Object.assign(GENRES, {
  rap: /\brap\b|hip.?hop|\btrap\b/i,
  hiphop: /hip.?hop|\brap\b/i,
  rnb: /r\s?&\s?b|\brnb\b|rhythm (and|&) blues/i,
  lofi: /lo.?fi/i,
  kpop: /k.?pop|korean/i,
  jpop: /j.?pop|japanese/i,
  jrock: /j.?rock/i,
  edm: /\bedm\b|electro|house|techno|dubstep|trance|dance/i,
  dnb: /drum.{0,5}bass|\bdnb\b|jungle/i,
  newwave: /new.?wave/i,
  triphop: /trip.?hop/i,
  citypop: /city.?pop/i,
});
/** Two-word genres (and spellings) as one word. */
const JOIN: [RegExp, string][] = [
  [/hip[\s-]?hop/g, "hiphop"],
  [/lo[\s-]?fi/g, "lofi"],
  [/\br\s?(?:&|n|and)\s?b\b/g, "rnb"],
  [/\bk[\s-]?pop/g, "kpop"],
  [/\bj[\s-]?pop/g, "jpop"],
  [/\bj[\s-]?rock/g, "jrock"],
  [/drum\s?(?:&|n|and)\s?bass/g, "dnb"],
  [/new[\s-]wave/g, "newwave"],
  [/trip[\s-]?hop/g, "triphop"],
  [/city[\s-]?pop/g, "citypop"],
  [/bossa\s?nova/g, "bossa"],
];

/** Said something that sounds like they may be in danger. */
const CARE = /\b(suicid\w*|self[\s-]?harm\w*|(kill|hurt|harm|cut)(ing|ting)?\s+my\s?self|end(ing)?\s+(it\s+all|my\s+life)|(want|wanna|wish)\s+(to\s+|i\s+(was|were)\s+)?(die|dead)|(don'?t|do not)\s+(want\s+to|wanna)\s+(live|be\s+alive|be\s+here|exist|wake\s+up)|better\s+off\s+dead|no\s+reason\s+to\s+live)\b/i;

const DECADES: Record<string, number> = { twenties: 1920, thirties: 1930, forties: 1940, fifties: 1950, sixties: 1960, seventies: 1970, eighties: 1980, nineties: 1990, noughties: 2000, aughts: 2000 };

export interface Wish {
  care: boolean;
  bpm?: { lo: number; hi: number; label: string };
  years?: { lo: number; hi: number; label: string };
  moods: { m: Mood; w: number; v: number; e: number }[];
  genres: string[];
  /** Words that weren't a mood, a genre, a number or filler. */
  rest: string[];
}

const BY_WORD = new Map<string, Mood>();
for (const m of MOODS) for (const w of m.words.split(" ")) if (!BY_WORD.has(w)) BY_WORD.set(w, m);

function moodWord(w: string): Mood | undefined {
  const hit = BY_WORD.get(w);
  if (hit || w.length < 5) return hit;
  // Small typos ("anrgy"), and endings ("sadness", "calmer").
  const stem = w.replace(/(ness|ful|ily|ly|er|est|ish|y)$/, "");
  let best: Mood | undefined;
  let bestD = w.length >= 8 ? 2.5 : 1.5;
  if (stem.length >= 3 && BY_WORD.has(stem)) return BY_WORD.get(stem);
  if (stem.length >= 3 && BY_WORD.has(`${stem}y`)) return BY_WORD.get(`${stem}y`);
  for (const [x, m] of BY_WORD) {
    if (x.length < 5 || x[0] !== w[0] || Math.abs(x.length - w.length) > 2) continue;
    const d = distance(w, x, 2);
    if (d < bestD) (bestD = d), (best = m);
  }
  return best;
}

export function parseWish(text: string): Wish {
  let s = ` ${text.toLowerCase().replace(/[’‘`]/g, "'")} `;
  const out: Wish = { care: CARE.test(text), moods: [], genres: [], rest: [] };
  for (const [re, to] of [...EMOJI, ...PHRASES, ...JOIN]) s = s.replace(re, to);
  const take = (re: RegExp, f: (m: RegExpMatchArray) => void) => {
    const m = s.match(re);
    if (m) (f(m), (s = s.replace(m[0], " ")));
    return !!m;
  };
  const okBpm = (n: number) => n >= 40 && n <= 260;

  // Tempo: "160bpm", "120-130 bpm", "over 150 bpm", "bpm 90".
  take(/(\d{2,3})\s*(?:-|–|to)\s*(\d{2,3})\s*bpm/, (m) => {
    const [a, b] = [Number(m[1]), Number(m[2])].sort((x, y) => x - y);
    if (okBpm(a) && okBpm(b)) out.bpm = { lo: a, hi: b, label: `${a} to ${b} BPM` };
  }) ||
    take(/(over|above|faster than|at least|under|below|slower than|at most)?\s*(\d{2,3})(\+)?\s*(?:bpm|beats per minute)|bpm\s*(\d{2,3})/, (m) => {
      const n = Number(m[2] ?? m[4]);
      if (!okBpm(n)) return;
      if (m[3] || /over|above|faster|least/.test(m[1] ?? "")) out.bpm = { lo: n, hi: 400, label: `over ${n} BPM` };
      else if (m[1]) out.bpm = { lo: 0, hi: n, label: `under ${n} BPM` };
      else out.bpm = { lo: n * 0.965, hi: n * 1.035, label: `around ${n} BPM` };
    });

  // Years: "1990's", "90s", "'90s", "nineties", "1997", "2005-2010", "before 1980".
  const early = (lo: number, m?: string) => (m === "early" ? { lo, hi: lo + 3 } : m === "mid" ? { lo: lo + 3, hi: lo + 6 } : m === "late" ? { lo: lo + 6, hi: lo + 9 } : { lo, hi: lo + 9 });
  const now = new Date().getFullYear();
  take(/\b((?:19|20)\d\d)\s*(?:-|–|to)\s*((?:19|20)\d\d)\b/, (m) => {
    const [a, b] = [Number(m[1]), Number(m[2])].sort((x, y) => x - y);
    out.years = { lo: a, hi: b, label: `${a} to ${b}` };
  }) ||
    take(/\b(?:(early|mid|late)[\s-]+)?(?:the\s+)?'?((?:19|20)?\d0)'?s\b/, (m) => {
      let d = Number(m[2]);
      if (d < 100) d += d <= now % 100 ? 2000 : 1900;
      out.years = { ...early(d, m[1]), label: `the ${m[1] ? `${m[1]} ` : ""}${d}s` };
    }) ||
    take(new RegExp(`\\b(?:(early|mid|late)[\\s-]+)?(${Object.keys(DECADES).join("|")})\\b`), (m) => {
      const d = DECADES[m[2]];
      out.years = { ...early(d, m[1]), label: `the ${m[1] ? `${m[1]} ` : ""}${d}s` };
    }) ||
    take(/\b(before|pre|after|since|post)?[\s-]*((?:19|20)\d\d)\b/, (m) => {
      const y = Number(m[2]);
      out.years = /before|pre/.test(m[1] ?? "") ? { lo: 0, hi: y - 1, label: `before ${y}` } : m[1] ? { lo: y, hi: 9999, label: `since ${y}` } : { lo: y, hi: y, label: String(y) };
    });

  const words = s.replace(/[^\p{L}\p{N}'&\s-]/gu, " ").split(/[\s-]+/).filter(Boolean);
  let negate = 0;
  let after = 1;
  let push = 1;
  for (const raw of words) {
    const w = raw.replace(/^'+|'+$/g, "");
    if (NOT.has(w)) {
      negate = 3;
      continue;
    }
    if (TURN.has(w)) {
      after = 2.2;
      negate = 0;
      continue;
    }
    if (STRONG.has(w)) push = 1.25;
    else if (WEAK.has(w)) push = 0.6;
    if (STOP.has(w) || STRONG.has(w) || WEAK.has(w)) continue;
    if (GENRES[w]) {
      out.genres.push(w);
      continue;
    }
    const m = moodWord(w.replace(/'/g, ""));
    if (m) {
      const more = (x: number) => Math.min(1, Math.max(0, 0.5 + (x - 0.5) * push));
      out.moods.push({ m, w: after, v: negate > 0 ? 1 - m.v : more(m.v), e: negate > 0 ? 1 - m.e * 0.6 : more(m.e) });
    } else out.rest.push(w);
    push = 1;
    negate--;
  }
  return out;
}

const HAPPY = /\b(love|happy|good|sun|sunshine|dance|smile|party|summer|heaven|beautiful|best|fun|joy|sweet|paradise|alive|celebrate)\b/i;
const SAD = /\b(sad|cry|crying|alone|lonely|tears|goodbye|broken|hurt|lost|die|dead|pain|sorry|rain|gone|without you|miss|empty|cold|hate|blood|kill|hell|war|dark)\b/i;
const CALM_G = /ambient|classical|acoustic|chill|lo-?fi|folk|new age|ballad|jazz|piano|soundtrack/i;
const LOUD_G = /metal|punk|hardcore|edm|techno|house|drum|dubstep|rock|trap|industrial|dance/i;
const BRIGHT_G = /pop|funk|disco|reggae|ska|dance|house|soul|k-pop|j-pop/i;
const GLOOM_G = /metal|goth|emo|blues|grunge|industrial|doom|slowcore|dark/i;

interface Feel {
  t: Track;
  v: number;
  e: number;
  tags: string;
  bpm?: number;
  year?: number;
  artist: string;
  text: string;
}

let feelLib: Library["tracks"] | null = null;
let feels: Feel[] = [];
/** How each downloaded song "feels", guessed from what's known about it. */
function songFeels(lib: Library): Feel[] {
  if (feelLib === lib.tracks) return feels;
  const tracks = Object.values(lib.tracks).filter((t) => t.status === "downloaded" && t.filePath);
  const rank = (vals: number[]) => {
    const sorted = [...vals].sort((a, b) => a - b);
    return (x: number | undefined) => {
      if (x === undefined || sorted.length < 5) return 0.5;
      let lo = 0;
      let hi = sorted.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (sorted[mid] < x) lo = mid + 1;
        else hi = mid;
      }
      return lo / Math.max(1, sorted.length - 1);
    };
  };
  const fold = (b?: number) => (b ? (b > 180 ? b / 2 : b < 66 ? b * 2 : b) : undefined);
  const loud = rank(tracks.map((t) => t.loudness).filter((x): x is number => typeof x === "number"));
  feels = tracks.map((t) => {
    const m = effectiveMeta(t);
    const tags = `${genreOfSong(m) ?? ""} ${styleOfSong(m) ?? ""}`;
    const b = fold(t.bpm);
    const tempo = b ? Math.min(1, Math.max(0, (b - 66) / 104)) : 0.5;
    let e = 0.45 * loud(t.loudness) + 0.35 * tempo + 0.1;
    if (CALM_G.test(tags)) e -= 0.14;
    if (LOUD_G.test(tags)) e += 0.14;
    const words = `${m.title} ${m.album}`;
    let v = 0.5 + (tempo - 0.5) * 0.12;
    if (BRIGHT_G.test(tags)) v += 0.16;
    if (GLOOM_G.test(tags)) v -= 0.18;
    if (HAPPY.test(words)) v += 0.18;
    if (SAD.test(words)) v -= 0.22;
    const year = Number(String(m.year).slice(0, 4)) || undefined;
    return { t, v: Math.min(1, Math.max(0, v)), e: Math.min(1, Math.max(0, e)), tags, bpm: t.bpm || undefined, year, artist: m.artists[0] ?? "", text: `${m.title} ${m.artists.join(" ")} ${m.album}` };
  });
  feelLib = lib.tracks;
  return feels;
}

const LENGTH = 30;

/** Builds the mix. `seed` changes the picks without changing the mood. */
export function makeMood(text: string, seed = 0): MoodMix {
  const wish = parseWish(text);
  let pool = songFeels(get().library);
  const r = rng(`${text}|${seed}|${new Date().toDateString()}`);
  const notes: string[] = [];
  if (wish.care) {
    const ids = pickSongs(pool, (f) => 1 - Math.hypot(f.v - 0.65, (f.e - 0.12) * 1.2), r);
    return { text, look: "calm", ids, note: "quiet songs", care: true, seed };
  }

  const narrow = (f: (x: Feel) => boolean, note: string) => {
    const kept = pool.filter(f);
    if (!kept.length) return false;
    pool = kept;
    notes.push(note);
    return true;
  };
  const missing: string[] = [];
  const named = (g: string) => ({ rnb: "R&B", hiphop: "hip-hop", lofi: "lo-fi", kpop: "K-pop", jpop: "J-pop", jrock: "J-rock", edm: "EDM", dnb: "drum and bass", newwave: "new wave", triphop: "trip-hop", citypop: "city pop", bossa: "bossa nova" })[g] ?? g;
  if (wish.genres.length) {
    // "jazz funk" can mean both or either: songs that are both come first, if there are enough.
    const res = wish.genres.map((g) => GENRES[g]);
    const all = pool.filter((x) => res.every((re) => re.test(x.tags))).length;
    const label = wish.genres.map(named).join(" and ");
    if (!narrow((x) => (all >= 10 ? res.every((re) => re.test(x.tags)) : res.some((re) => re.test(x.tags))), label)) missing.push(label);
  }
  if (wish.bpm) {
    const { lo, hi, label } = wish.bpm;
    const inside = (x: Feel) => !!x.bpm && x.bpm >= lo && x.bpm <= hi;
    const exact = pool.filter(inside).length;
    // Few songs at that tempo: ones at half or double time feel the same.
    const loose = (x: Feel) => inside(x) || (!!x.bpm && hi < 400 && lo > 0 && [x.bpm * 2, x.bpm / 2].some((b) => b >= lo && b <= hi));
    if (!narrow(exact >= 8 ? inside : loose, label)) missing.push(label);
  }
  if (wish.years) {
    const { lo, hi, label } = wish.years;
    if (!narrow((x) => !!x.year && x.year >= lo && x.year <= hi, `from ${label}`)) missing.push(`from ${label}`);
  }
  // Leftover words: a genre in the library, an artist, or something in the titles.
  let rest = wish.rest;
  if (rest.length) {
    const said = ` ${searchText(rest.join(" "))} `;
    const artists = [...new Set(pool.map((x) => x.artist))].filter((a) => a && searchText(a).length >= 2 && said.includes(` ${searchText(a)} `));
    if (artists.length && narrow((x) => artists.includes(x.artist), artists.slice(0, 2).join(" and "))) {
      const used = new Set(artists.flatMap((a) => searchText(a).split(" ")));
      rest = rest.filter((w) => !used.has(searchText(w)));
    }
    const genreWords = rest.filter((w) => w.length >= 3 && pool.some((x) => new RegExp(`(^|[^a-z])${w.replace(/[^a-z0-9&]/g, ".?")}([^a-z]|$)`, "i").test(x.tags)));
    if (genreWords.length) {
      const res = genreWords.map((w) => new RegExp(`(^|[^a-z])${w.replace(/[^a-z0-9&]/g, ".?")}([^a-z]|$)`, "i"));
      narrow((x) => res.some((re) => re.test(x.tags)), genreWords.join(" and "));
      rest = rest.filter((w) => !genreWords.includes(w));
    }
    if (rest.length && !wish.moods.length) {
      const q = rest.join(" ");
      const hits = pool.filter((x) => textMatches(x.text, q));
      if (hits.length) narrow((x) => hits.includes(x), `songs that mention "${q}"`);
    }
  }

  const lead = [...wish.moods].sort((a, b) => b.w - a.w)[0];
  const mood = lead?.m;
  let score: (f: Feel) => number;
  if (wish.moods.length) {
    const n = wish.moods.reduce((a, x) => a + x.w, 0);
    const v = wish.moods.reduce((a, x) => a + x.v * x.w, 0) / n;
    const e = wish.moods.reduce((a, x) => a + x.e * x.w, 0) / n;
    // Songs named after what was typed ("rainy" and "Rainy Avenue") fit a little better.
    const said = text.toLowerCase().split(/[^\p{L}]+/u).filter((w) => w.length > 3 && BY_WORD.has(w) && !STOP.has(w));
    const named = said.length ? new RegExp(`\\b(${said.join("|")})`, "i") : null;
    const flipped = wish.moods.every((x) => x.v !== x.m.v);
    const old = mood!.look === "nostalgic";
    score = (f) => {
      let s = 1 - Math.hypot((f.v - v) * 0.8, f.e - e);
      if (!flipped) for (const x of wish.moods) if (x.m.genres.test(f.tags)) s += (0.28 * x.w) / n;
      if (named?.test(f.text)) s += 0.12;
      if (old && f.year) s += Math.min(0.3, Math.max(0, (new Date().getFullYear() - 8 - f.year) * 0.02));
      return s;
    };
    notes.unshift(flipped ? (v > 0.5 ? "brighter" : "quieter") : [...new Set([...wish.moods].sort((a, b) => b.w - a.w).map((x) => x.m.note))].slice(0, 2).join(", and "));
  } else {
    score = () => 0;
    if (!notes.length) {
      // Nothing recognized: the same words always lean the same way.
      const lean = rng(text.toLowerCase());
      const v = lean();
      const e = lean();
      score = (f) => 1 - Math.hypot(f.v - v, f.e - e);
      notes.push(missing.length ? `nothing here is ${missing.join(" or ")}, so this is a guess` : "a new feeling for Offbeat, so this is a guess");
    }
  }
  if (missing.length && !notes[notes.length - 1].includes("nothing here")) notes.push(`nothing here is ${missing.join(" or ")}`);
  const ids = pickSongs(pool, score, r);
  const flippedLook = wish.moods.length > 0 && wish.moods.every((x) => x.v !== x.m.v);
  const look: MoodLook = flippedLook ? (lead.v > 0.5 ? "happy" : "calm") : mood?.look ?? (wish.genres.length && !wish.bpm ? genreLook(wish.genres[0]) : wish.years ? "nostalgic" : wish.bpm ? (wish.bpm.lo >= 125 ? "hype" : wish.bpm.hi <= 95 ? "calm" : "any") : "any");
  return { text, look, ids, note: notes.join(", "), seed };
}

function genreLook(g: string): MoodLook {
  if (/metal|punk|hardcore|grunge|industrial|drill|trap/.test(g)) return "angry";
  if (/edm|techno|house|trance|dubstep|dnb|hyperpop|hiphop|rap|disco/.test(g)) return "hype";
  if (/jazz|blues|soul|motown|swing|country|folk|bluegrass|gospel|citypop/.test(g)) return "nostalgic";
  if (/ambient|classical|lofi|piano|acoustic|orchestral|bossa/.test(g)) return "calm";
  if (/shoegaze|synthwave|vaporwave|psychedelic|triphop/.test(g)) return "dreamy";
  return /rnb|ballad/.test(g) ? "love" : "any";
}

function pickSongs(pool: Feel[], score: (f: Feel) => number, r: () => number): string[] {
  const ranked = pool.map((f) => ({ f, s: score(f) + r() * 0.13 })).sort((a, b) => b.s - a.s);
  const per = new Map<string, number>();
  const artists = new Set(pool.map((f) => f.artist)).size;
  const cap = artists < 6 ? LENGTH : 4;
  const picked: Feel[] = [];
  for (const { f } of ranked) {
    if (picked.length >= LENGTH) break;
    const n = per.get(f.artist) ?? 0;
    if (n >= cap) continue;
    per.set(f.artist, n + 1);
    picked.push(f);
  }
  // Mix them up, without the same artist twice in a row where possible.
  const left = picked.map((f) => ({ f, k: r() })).sort((a, b) => a.k - b.k).map((x) => x.f);
  const out: Feel[] = [];
  while (left.length) {
    const i = Math.max(0, left.findIndex((f) => f.artist !== out[out.length - 1]?.artist));
    out.push(left.splice(i, 1)[0]);
  }
  return out.map((f) => f.t.id);
}

/** Makes the mix and starts playing it. */
export function startMood(text: string, seed = 0): MoodMix {
  const mix = makeMood(text.trim().slice(0, 2000), seed);
  set({ mood: mix });
  if (mix.ids.length) playList("mood", mix.ids);
  return mix;
}
