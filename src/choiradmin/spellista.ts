/**
 * Gör en spellista från ChoirAdmin till en mapp med låtar i biblioteket.
 *
 * Här finns bara ren omräkning — inga nätanrop och ingen lagring — så att
 * reglerna går att pröva utan server.
 */
import { DEFAULT_BPM, clampBeatsPerBar, clampBpm } from '../audio/tempo.ts';
import type { SubdivisionId } from '../audio/subdivisions.ts';
import {
  type Folder,
  MAX_ANTECKNINGAR,
  MAX_ID,
  MAX_MAPPNAMN,
  MAX_TITEL,
  type Song,
  createSong,
  sortFolders,
  sortSongs,
} from '../store/songs.ts';
import type { Notuppgifter } from './musicxml.ts';

/** Det appen läser av en låt i ChoirAdmin. */
export interface CaLåt {
  id: string;
  title: string;
  /** Fjärdedelar per minut, satt på låten i ChoirAdmin. */
  tempoBpm: number | null;
  /** Kören sjunger låten så här många halvtoner från noterna. */
  transposeSemitones: number | null;
  files: { id: string; kind: string; fileName: string; size: number; uploadedAt: string }[];
}

export interface CaSpellista {
  id: string;
  choirId: string;
  name: string;
  items: { note: string | null; song: CaLåt }[];
}

/** En kort, stabil kontrollsumma — bara för id som annars blir för långa. */
function kortform(text: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i += 1) {
    const tecken = text.charCodeAt(i);
    a = Math.imul(a ^ tecken, 2654435761);
    b = Math.imul(b ^ tecken, 1597334677);
  }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}

/**
 * Mappens och låtarnas id härleds ur ChoirAdmins. Hämtas samma spellista en
 * gång till känns den därför igen, i stället för att bli en dubblett.
 */
export function mappId(spellisteId: string): string {
  const id = `ca-${spellisteId}`;
  return id.length <= MAX_ID ? id : `ca-${kortform(spellisteId)}`;
}

export function låtId(spellisteId: string, sångId: string): string {
  const id = `ca-${spellisteId}-${sångId}`;
  return id.length <= MAX_ID ? id : `ca-${kortform(spellisteId)}-${kortform(sångId)}`;
}

/** Större notfiler än så här hämtas inte. */
export const MAX_NOTFIL = 20_000_000;

/** Notfilen appen läser: låtens första MusicXML-fil av rimlig storlek. */
export function notfil(låt: CaLåt): CaLåt['files'][number] | undefined {
  return låt.files.find((fil) => fil.kind === 'MUSICXML' && fil.size <= MAX_NOTFIL);
}

/**
 * Kontrollsumma över allt i ChoirAdmin som låten här byggs av: titel, tempo,
 * transponering, spellistans anteckning och vilken notfil som gäller. En
 * ändring i något av dem ger en annan stämpel, och då hämtas låten om.
 */
export function källstämpel(låt: CaLåt, anteckning: string | null): string {
  const fil = notfil(låt);
  return kortform(
    JSON.stringify([
      låt.title,
      låt.tempoBpm,
      låt.transposeSemitones,
      anteckning,
      fil ? [fil.id, fil.uploadedAt, fil.size] : null,
    ]),
  );
}

/**
 * Räknar om fjärdedelar per minut till det slag dirigenten faktiskt slår.
 *
 * MusicXML och ChoirAdmin anger alltid tempot i fjärdedelar. Men 6/8 slås i
 * två, med tre åttondelar i varje slag, och alla breve i halvnoter. Utan
 * omräkningen skulle metronomen ticka fjärdedelar tvärs över takten.
 */
export function slagOchTempo(
  kvartarPerMinut: number,
  taktart: Notuppgifter['taktart'],
): { bpm: number; beatsPerBar: number; subdivision: SubdivisionId } {
  if (!taktart) {
    return { bpm: clampBpm(kvartarPerMinut), beatsPerBar: 4, subdivision: 'quarter' };
  }
  const { slag, enhet } = taktart;
  const sammansatt = enhet >= 8 && slag >= 6 && slag % 3 === 0;
  // Slagets längd i fjärdedelar.
  const slaglängd = sammansatt ? (3 * 4) / enhet : 4 / enhet;
  return {
    bpm: clampBpm(kvartarPerMinut / slaglängd),
    beatsPerBar: clampBeatsPerBar(sammansatt ? slag / 3 : slag),
    subdivision: sammansatt ? 'triplet' : 'quarter',
  };
}

/**
 * Låten som den ska ligga i biblioteket.
 *
 * Tempot tas från låten i ChoirAdmin och i andra hand ur notfilen. Tonerna
 * är notfilens första ackord, uppifrån och ner, flyttade med låtens
 * transponering — kören ska få de toner den sjunger, inte de som står tryckta.
 */
export function låtFrånChoirAdmin(
  spellisteId: string,
  låt: CaLåt,
  anteckning: string | null,
  noter: Notuppgifter | null,
  sortIndex: number,
): Song {
  const flytt = Number.isFinite(låt.transposeSemitones) ? Math.round(låt.transposeSemitones!) : 0;
  const kvartar =
    typeof låt.tempoBpm === 'number' && låt.tempoBpm > 0
      ? låt.tempoBpm
      : (noter?.kvartarPerMinut ?? null);
  const takt =
    kvartar === null
      ? { ...slagOchTempo(DEFAULT_BPM, noter?.taktart ?? null), bpm: DEFAULT_BPM }
      : slagOchTempo(kvartar, noter?.taktart ?? null);
  const grundton = noter?.grundton ?? null;

  return createSong({
    id: låtId(spellisteId, låt.id),
    title: (låt.title.trim() || '–').slice(0, MAX_TITEL),
    ...takt,
    tonicPitchClass: grundton === null ? 0 : (((grundton + flytt) % 12) + 12) % 12,
    tones: (noter?.toner ?? [])
      .map((ton) => ton + flytt)
      .filter((ton) => ton >= 0 && ton <= 127),
    notes: (anteckning ?? '').slice(0, MAX_ANTECKNINGAR),
    folderId: mappId(spellisteId),
    sortIndex,
    sourceStamp: källstämpel(låt, anteckning),
  });
}

export function mappFrånSpellista(lista: CaSpellista): Folder {
  return {
    id: mappId(lista.id),
    name: (lista.name.trim() || 'ChoirAdmin').slice(0, MAX_MAPPNAMN),
    createdAt: Date.now(),
  };
}

export interface Inhämtning {
  songs: Song[];
  folders: Folder[];
  tillagda: number;
  uppdaterade: number;
  oförändrade: number;
}

/**
 * Väver in en hämtad spellista i biblioteket.
 *
 * De hämtade låtarna är de som är nya eller har ändrats i ChoirAdmin sedan
 * förra gången. En ändrad låt byts ut mot den nya, men ligger kvar i den
 * mapp körledaren lagt den i. Låtar som är oförändrade på servern hämtas
 * inte alls och rörs inte — det körledaren rättat i dem står kvar.
 *
 * Låtar som blivit liggande utan mapp flyttas tillbaka: en borttagen mapp
 * som hämtas igen ska få tillbaka sina låtar. Kommer något nytt eller ändrat
 * ställs mappen i spellistans ordning, med låtar lagda dit för hand sist.
 */
export function vävInSpellista(
  songs: Song[],
  folders: Folder[],
  mapp: Folder,
  /** Spellistans alla låt-id i ordning, även de som redan fanns. */
  ordning: string[],
  /** Låtarna som är nya eller ändrade i ChoirAdmin. */
  hämtade: Song[],
): Inhämtning {
  const finns = new Map(songs.map((song) => [song.id, song]));
  const iListan = new Set(ordning);
  const aktuella = hämtade.filter((song) => iListan.has(song.id));
  const tillkomna = aktuella.filter((song) => !finns.has(song.id));
  const ändrade = new Map(
    aktuella.filter((song) => finns.has(song.id)).map((song) => [song.id, song]),
  );

  let allaLåtar = [
    ...songs.map((song) => {
      const ny = ändrade.get(song.id);
      // Den ändrade låten tar över innehållet men inte platsen.
      const låt = ny ? { ...ny, folderId: song.folderId, sortIndex: song.sortIndex } : song;
      return iListan.has(låt.id) && låt.folderId === null
        ? { ...låt, folderId: mapp.id }
        : låt;
    }),
    ...tillkomna,
  ];

  if (aktuella.length > 0) {
    const plats = new Map(ordning.map((id, index) => [id, index]));
    const iMappen = sortSongs(allaLåtar.filter((song) => song.folderId === mapp.id));
    const ordnade = [
      ...iMappen
        .filter((song) => plats.has(song.id))
        .sort((a, b) => plats.get(a.id)! - plats.get(b.id)!),
      ...iMappen.filter((song) => !plats.has(song.id)),
    ];
    // Numreringen börjar på ett, så att noll fortsätter betyda oplacerad.
    const nyaIndex = new Map(ordnade.map((song, index) => [song.id, index + 1]));
    allaLåtar = allaLåtar.map((song) =>
      nyaIndex.has(song.id) ? { ...song, sortIndex: nyaIndex.get(song.id)! } : song,
    );
  }

  return {
    songs: sortSongs(allaLåtar),
    folders: folders.some((folder) => folder.id === mapp.id)
      ? folders
      : sortFolders([...folders, mapp]),
    tillagda: tillkomna.length,
    uppdaterade: ändrade.size,
    oförändrade: ordning.filter((id) => finns.has(id) && !ändrade.has(id)).length,
  };
}
