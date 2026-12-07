/**
 * Låtbiblioteket: tempo, taktart, stämning och starttoner sparade per låt.
 */
import type { TuningSystem } from '../theory/tuning';
// SubdivisionId är en typ och måste märkas som sådan, annars försöker Node
// importera den i körläge när testerna går.
import { type SubdivisionId, toSubdivisionId } from '../audio/subdivisions.ts';
import { DEFAULT_BPM, clampBeatsPerBar, clampBpm } from '../audio/tempo.ts';

/**
 * Riktning genom en låts toner vid uppspelning.
 *
 * Tonerna sparas alltid i den ordning körledaren valde dem, så att både
 * tonhöjdsordning och den valda följden finns tillgängliga samtidigt.
 */
export type PlayDirection = 'chord' | 'up' | 'down' | 'chosen';

export interface Song {
  id: string;
  title: string;
  bpm: number;
  beatsPerBar: number;
  subdivision: SubdivisionId;
  tuningSystem: TuningSystem;
  /** Tonklass 0–11 för låtens grundton. */
  tonicPitchClass: number;
  /** MIDI-nummer för de toner kören ska få. Ordningen kan vara betydelsebärande. */
  tones: number[];
  notes: string;
  updatedAt: number;
  /** Mappen låten ligger i. null betyder att den ligger löst i listan. */
  folderId: string | null;
  /**
   * Låtens plats i sin egen grupp, satt av körledaren. En konsert går i sin
   * ordning, inte i bokstavsordning. Noll betyder oplacerad — då faller
   * sorteringen tillbaka på titeln, vilket är hur biblioteket såg ut innan
   * ordningen fanns.
   */
  sortIndex: number;
  /**
   * Bara på låtar hämtade från ChoirAdmin: en kontrollsumma över det låten
   * byggdes av där. Nästa hämtning jämför mot den för att se om något
   * ändrats på servern, utan att behöva läsa notfilen igen.
   */
  sourceStamp?: string;
}

/** En mapp att samla låtar i, till exempel en konsert eller en termin. */
export interface Folder {
  id: string;
  name: string;
  createdAt: number;
}

/**
 * Längsta texter som tas in. Klaviaturen och rutorna i appen håller sig
 * långt under dem; de finns för filer utifrån. En kopia med megabytelånga
 * titlar skulle annars sparas som den är, och på Android blir en rad i
 * lagringen oläslig någonstans över två megabyte.
 */
export const MAX_TITEL = 200;
export const MAX_MAPPNAMN = 100;
export const MAX_ANTECKNINGAR = 2000;
/** Appens egna id är ett tjugotal tecken. */
export const MAX_ID = 64;

export function createFolder(name: string): Folder {
  return {
    id: `f-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    name: name.trim() || 'Ny mapp',
    createdAt: Date.now(),
  };
}

function normalizeFolder(raw: unknown): Folder | null {
  if (typeof raw !== 'object' || raw === null) {
    return null;
  }
  const value = raw as Record<string, unknown>;
  if (
    typeof value.id !== 'string' ||
    value.id.length > MAX_ID ||
    typeof value.name !== 'string'
  ) {
    return null;
  }
  return {
    id: value.id,
    name: value.name.slice(0, MAX_MAPPNAMN),
    createdAt:
      typeof value.createdAt === 'number' && Number.isFinite(value.createdAt)
        ? value.createdAt
        : Date.now(),
  };
}

export function parseFolders(json: string | null): Folder[] {
  if (!json) {
    return [];
  }
  try {
    const parsed = JSON.parse(json);
    if (!Array.isArray(parsed)) {
      return [];
    }
    // Samma skäl som för låtarna: två mappar med samma id går inte att skilja åt.
    const sedda = new Set<string>();
    return parsed
      .map(normalizeFolder)
      .filter((folder): folder is Folder => folder !== null)
      .filter((folder) => {
        if (sedda.has(folder.id)) {
          return false;
        }
        sedda.add(folder.id);
        return true;
      });
  } catch {
    return [];
  }
}

export function sortFolders(folders: Folder[]): Folder[] {
  return [...folders].sort((a, b) => a.name.localeCompare(b.name, 'sv'));
}

/**
 * Låtar vars mapp inte längre finns läggs löst i listan i stället för att
 * försvinna. Kan hända om lagringen skrivits av en äldre version, eller om en
 * mapp tagits bort utan att låtarna hann flyttas.
 */
export function withValidFolders(songs: Song[], folders: Folder[]): Song[] {
  const finns = new Set(folders.map((folder) => folder.id));
  return songs.map((song) =>
    song.folderId && !finns.has(song.folderId) ? { ...song, folderId: null } : song,
  );
}

/** Filtrerar låtar på fritext i titeln. Tom sökning ger alla. */
export function searchSongs(songs: Song[], query: string): Song[] {
  const trimmed = query.trim().toLocaleLowerCase('sv');
  if (!trimmed) {
    return songs;
  }
  return songs.filter((song) =>
    song.title.toLocaleLowerCase('sv').includes(trimmed),
  );
}

/**
 * Hastigheten tonerna ges i en i taget. Den hör till körledarens arbetssätt och
 * inte till låten, så den ligger i inställningarna och gäller alla låtar.
 */
export const MIN_TONE_GAP_BPM = 40;
export const MAX_TONE_GAP_BPM = 360;
export const DEFAULT_TONE_GAP_BPM = 80;

export const MAX_TONES = 8;

export function createSong(partial: Partial<Song> = {}): Song {
  return {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    title: 'Ny låt',
    bpm: 90,
    beatsPerBar: 4,
    subdivision: 'quarter',
    tuningSystem: 'tempered',
    tonicPitchClass: 0,
    tones: [],
    notes: '',
    updatedAt: Date.now(),
    folderId: null,
    sortIndex: 0,
    ...partial,
  };
}

/**
 * Läser in en låt från lagring och fyller i fält som saknas, så att bibliotek
 * sparade av en äldre version av appen fortsätter fungera.
 */
export function normalizeSong(raw: unknown): Song | null {
  if (typeof raw !== 'object' || raw === null) {
    return null;
  }
  const value = raw as Record<string, unknown>;
  if (
    typeof value.id !== 'string' ||
    value.id.length > MAX_ID ||
    typeof value.title !== 'string'
  ) {
    return null;
  }

  // Ordningen bevaras med flit: den kan vara vald av körledaren och betyder
  // i vilken följd stämmorna får sina toner. Samma ton två gånger tas däremot
  // bort — klaviaturen kan inte skapa en sådan lista, och två röster på samma
  // frekvens hörs bara som en enda alltför stark ton.
  const tones = Array.isArray(value.tones)
    ? [
        ...new Set(
          value.tones
            .filter((tone): tone is number => typeof tone === 'number' && Number.isFinite(tone))
            .map((tone) => Math.round(tone))
            .filter((tone) => tone >= 0 && tone <= 127),
        ),
      ].slice(0, MAX_TONES)
    : [];

  const number = (input: unknown, fallback: number) =>
    typeof input === 'number' && Number.isFinite(input) ? input : fallback;

  return {
    id: value.id,
    title: value.title.slice(0, MAX_TITEL),
    bpm: clampBpm(number(value.bpm, DEFAULT_BPM)),
    beatsPerBar: clampBeatsPerBar(number(value.beatsPerBar, 4)),
    // Underdelningen sparades förr som antal klick per slag.
    subdivision: toSubdivisionId(value.subdivision),
    tuningSystem: value.tuningSystem === 'just' ? 'just' : 'tempered',
    tonicPitchClass: ((Math.round(number(value.tonicPitchClass, 0)) % 12) + 12) % 12,
    tones,
    notes: typeof value.notes === 'string' ? value.notes.slice(0, MAX_ANTECKNINGAR) : '',
    updatedAt: number(value.updatedAt, Date.now()),
    folderId:
      typeof value.folderId === 'string' && value.folderId.length <= MAX_ID
        ? value.folderId
        : null,
    // Bibliotek sparade före ordningen fanns får noll och sorteras på titel.
    sortIndex: Math.max(0, Math.round(number(value.sortIndex, 0))),
    ...(typeof value.sourceStamp === 'string' && value.sourceStamp.length <= MAX_ID
      ? { sourceStamp: value.sourceStamp }
      : {}),
  };
}

export function parseLibrary(json: string | null): Song[] {
  if (!json) {
    return [];
  }
  try {
    const parsed = JSON.parse(json);
    if (!Array.isArray(parsed)) {
      return [];
    }
    // Två låtar med samma id är inget appen kan skilja på: att ta bort den
    // ena skulle ta bort båda, och att ändra den ena ändra båda. Den första
    // behålls, resten faller bort.
    const sedda = new Set<string>();
    return parsed
      .map(normalizeSong)
      .filter((song): song is Song => song !== null)
      .filter((song) => {
        if (sedda.has(song.id)) {
          return false;
        }
        sedda.add(song.id);
        return true;
      });
  } catch {
    // Trasig lagring ska inte hindra appen från att starta.
    return [];
  }
}

/**
 * Ordnar biblioteket: körledarens egen följd först, titeln som utslag.
 *
 * Oplacerade låtar har noll och hamnar därför överst, i bokstavsordning —
 * så ser en mapp ut tills någon börjat flytta om i den.
 */
export function sortSongs(songs: Song[]): Song[] {
  return [...songs].sort(
    (a, b) =>
      a.sortIndex - b.sortIndex || a.title.localeCompare(b.title, 'sv'),
  );
}

/**
 * Flyttar en låt ett steg upp eller ner bland sina grannar i samma mapp.
 *
 * Hela gruppen numreras om från ett innan bytet. Utan det skulle låtar som
 * aldrig flyttats alla ligga på noll, och ett byte mellan två nollor skulle
 * inte synas.
 */
export function moveSongInFolder(
  songs: Song[],
  songId: string,
  direction: -1 | 1,
): Song[] {
  const song = songs.find((candidate) => candidate.id === songId);
  if (!song) {
    return songs;
  }

  const grupp = sortSongs(songs.filter((s) => s.folderId === song.folderId));
  const från = grupp.findIndex((s) => s.id === songId);
  const till = från + direction;
  if (från < 0 || till < 0 || till >= grupp.length) {
    return songs;
  }

  const omflyttad = [...grupp];
  [omflyttad[från], omflyttad[till]] = [omflyttad[till], omflyttad[från]];

  // Numreringen börjar på ett, så att noll fortsätter betyda oplacerad.
  const nyaIndex = new Map(omflyttad.map((s, index) => [s.id, index + 1]));
  return songs.map((s) =>
    nyaIndex.has(s.id) ? { ...s, sortIndex: nyaIndex.get(s.id)! } : s,
  );
}

/**
 * Flyttar en låt till en mapp — eller ut ur alla med null — och ställer den
 * på en vald plats bland de nya grannarna. Utan angiven plats hamnar den
 * sist: det är där något man lägger ifrån sig naturligt landar, inte överst.
 *
 * Hela målgruppen numreras om från ett, av samma skäl som vid stegflytten:
 * annars är platsen inte värd namnet bland osorterade nollor.
 */
export function placeSongInFolder(
  songs: Song[],
  songId: string,
  folderId: string | null,
  position?: number,
): Song[] {
  const song = songs.find((candidate) => candidate.id === songId);
  if (!song) {
    return songs;
  }

  const flyttade = songs.map((s) =>
    s.id === songId ? { ...s, folderId, updatedAt: Date.now() } : s,
  );
  const flyttad = flyttade.find((s) => s.id === songId)!;
  const grannar = sortSongs(
    flyttade.filter((s) => s.folderId === folderId && s.id !== songId),
  );
  const plats =
    position === undefined
      ? grannar.length
      : Math.max(0, Math.min(position, grannar.length));
  grannar.splice(plats, 0, flyttad);

  // Numreringen börjar på ett, så att noll fortsätter betyda oplacerad.
  const nyaIndex = new Map(grannar.map((s, index) => [s.id, index + 1]));
  return flyttade.map((s) =>
    nyaIndex.has(s.id) ? { ...s, sortIndex: nyaIndex.get(s.id)! } : s,
  );
}

/** Ställer tonerna i den följd de ska spelas. */
export function orderTones(tones: number[], direction: PlayDirection): number[] {
  switch (direction) {
    case 'up':
      return [...tones].sort((a, b) => a - b);
    case 'down':
      return [...tones].sort((a, b) => b - a);
    default:
      // Ackordet spelas ändå samtidigt, så den valda ordningen duger åt båda.
      return [...tones];
  }
}

/** Lägger till eller tar bort en ton. Nya toner hamnar sist, i vald ordning. */
export function toggleTone(tones: number[], midi: number): number[] {
  if (tones.includes(midi)) {
    return tones.filter((tone) => tone !== midi);
  }
  if (tones.length >= MAX_TONES) {
    return tones;
  }
  return [...tones, midi];
}
