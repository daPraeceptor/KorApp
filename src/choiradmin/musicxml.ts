/**
 * Läser det appen behöver ur en MusicXML-fil: tempo, taktart, tonart och
 * tonerna i det första ackordet.
 *
 * Filen läses med reguljära uttryck och inte med en XML-tolk. Telefonen har
 * ingen DOMParser, och det som söks är få och enkla element — att dra in en
 * hel tolk för dem vore att bära en stege för att nå en hylla i knähöjd.
 * Priset är att bara partiturformen score-partwise stöds; det är den varje
 * notprogram skriver. En fil i score-timewise ger tempo men inga toner.
 */
import { unzipSync } from 'fflate';

import { MAX_TONES } from '../store/songs.ts';

export interface Notuppgifter {
  /** Tempot i fjärdedelar per minut, som MusicXML räknar det. */
  kvartarPerMinut: number | null;
  /** Taktartens täljare och nämnare, till exempel 6 och 8. */
  taktart: { slag: number; enhet: number } | null;
  /** Tonklass 0–11 för tonartens grundton. */
  grundton: number | null;
  /** MIDI-nummer för det första ackordets toner, uppifrån och ner. */
  toner: number[];
}

/** Större filer än så här packas inte upp — ett partitur är aldrig så stort. */
const MAX_UPPACKAT = 30_000_000;

/** PK-signaturen i början av en zip-fil. */
function ärZip(bytes: Uint8Array): boolean {
  return (
    bytes.length > 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07)
  );
}

/**
 * Bytes till text. Telefonens TextDecoder kan bara UTF-8, så UTF-16 och
 * Latin-1 — som äldre notprogram skriver — avkodas för hand.
 */
function avkoda(bytes: Uint8Array): string {
  const utf16 = (start: number, litenFörst: boolean) => {
    let text = '';
    for (let i = start; i + 1 < bytes.length; i += 2) {
      text += String.fromCharCode(
        litenFörst ? bytes[i] | (bytes[i + 1] << 8) : (bytes[i] << 8) | bytes[i + 1],
      );
    }
    return text;
  };
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return utf16(2, true);
  }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    return utf16(2, false);
  }
  const kropp =
    bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? bytes.subarray(3) : bytes;
  const text = new TextDecoder('utf-8').decode(kropp);
  const angiven = text.slice(0, 200).match(/<\?xml[^>]*encoding=["']([\w-]+)["']/i)?.[1];
  if (angiven && /^(iso-8859-1|latin-?1|windows-1252)$/i.test(angiven)) {
    // Noter och tal är rena ASCII, så det här spelar bara roll för texter —
    // men fel avkodade tecken ska inte kunna störa taggarna runt dem.
    let latin = '';
    for (let i = 0; i < kropp.length; i += 1) {
      latin += String.fromCharCode(kropp[i]);
    }
    return latin;
  }
  return text;
}

/**
 * Filens partitur som text, vare sig filen är okomprimerad (.xml, .musicxml)
 * eller en .mxl — en zip där META-INF/container.xml pekar ut partituret.
 * Null när filen inte går att läsa.
 */
export function läsNotfil(bytes: Uint8Array): string | null {
  if (!ärZip(bytes)) {
    return avkoda(bytes);
  }
  try {
    let behållare: Uint8Array | null = null;
    // Första svepet packar bara upp innehållsförteckningen.
    const första = unzipSync(bytes, {
      filter: (fil) => fil.name === 'META-INF/container.xml',
    });
    behållare = första['META-INF/container.xml'] ?? null;
    const utpekad = behållare
      ? /<rootfile\b[^>]*\bfull-path=["']([^"']+)["']/.exec(avkoda(behållare))?.[1]
      : undefined;

    let vald: string | undefined;
    const filer = unzipSync(bytes, {
      filter: (fil) => {
        if (vald || fil.originalSize > MAX_UPPACKAT) {
          return false;
        }
        const träff = utpekad
          ? fil.name === utpekad
          : !fil.name.startsWith('META-INF/') && /\.(musicxml|xml)$/i.test(fil.name);
        if (träff) {
          vald = fil.name;
        }
        return träff;
      },
    });
    return vald ? avkoda(filer[vald]) : null;
  } catch {
    return null;
  }
}

/** Innehållet i första elementet med det namnet, eller null. */
function element(xml: string, namn: string): string | null {
  return new RegExp(`<${namn}(?:\\s[^>]*)?>([\\s\\S]*?)</${namn}>`).exec(xml)?.[1] ?? null;
}

function tal(xml: string, namn: string): number | null {
  const text = element(xml, namn);
  if (text === null) {
    return null;
  }
  const värde = Number(text.trim());
  return Number.isFinite(värde) ? värde : null;
}

/** Notvärdets längd i fjärdedelar, för metronomangivelser. */
const NOTVÄRDE_I_KVARTAR: Record<string, number> = {
  whole: 4,
  half: 2,
  quarter: 1,
  eighth: 0.5,
  '16th': 0.25,
};

function läsTempo(xml: string): number | null {
  let tempo: number | null = null;
  // <sound tempo> är redan fjärdedelar per minut.
  const ljud = /<sound\b[^>]*\btempo=["']([\d.]+)["']/.exec(xml)?.[1];
  if (ljud) {
    tempo = Number(ljud);
  } else {
    const metronom = element(xml, 'metronome');
    const perMinut = metronom ? tal(metronom, 'per-minute') : null;
    if (metronom && perMinut !== null && perMinut > 0) {
      const enhet = element(metronom, 'beat-unit')?.trim() ?? 'quarter';
      const punkterad = /<beat-unit-dot\s*\/?>/.test(metronom);
      tempo = perMinut * (NOTVÄRDE_I_KVARTAR[enhet] ?? 1) * (punkterad ? 1.5 : 1);
    }
  }
  if (tempo === null || !Number.isFinite(tempo) || tempo < 20 || tempo > 400) {
    return null;
  }
  return tempo;
}

function läsTaktart(xml: string): Notuppgifter['taktart'] {
  const tid = element(xml, 'time');
  if (!tid) {
    return null;
  }
  // Sammansatta täljare skrivs «3+2»; för metronomen är det fem slag.
  const slag = (element(tid, 'beats') ?? '')
    .split('+')
    .map((del) => Number(del.trim()))
    .reduce((summa, del) => summa + del, 0);
  const enhet = tal(tid, 'beat-type');
  if (!Number.isInteger(slag) || slag < 1 || enhet === null || ![1, 2, 4, 8, 16, 32].includes(enhet)) {
    return null;
  }
  return { slag, enhet };
}

function läsGrundton(xml: string): number | null {
  const tonart = element(xml, 'key');
  const kvinter = tonart ? tal(tonart, 'fifths') : null;
  if (!tonart || kvinter === null || !Number.isInteger(kvinter) || Math.abs(kvinter) > 7) {
    return null;
  }
  const moll = (element(tonart, 'mode') ?? 'major').trim().toLowerCase() === 'minor';
  // Varje kvint upp är sju halvtoner; mollens grundton ligger en liten ters
  // under durens.
  return (((kvinter * 7 + (moll ? 9 : 0)) % 12) + 12) % 12;
}

const TONSTEG: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

interface Anslag {
  /** Tiden in i takten, i fjärdedelar. */
  tid: number;
  midi: number;
}

/**
 * Går igenom en stämma takt för takt och ger anslagen i varje.
 *
 * Tiden räknas som MusicXML gör: varje not flyttar läget framåt med sin
 * längd, <backup> och <forward> flyttar det utan att något klingar, och en
 * not märkt <chord/> börjar där den föregående började.
 */
function* anslagPerTakt(stämma: string): Generator<Anslag[]> {
  let delningar = 1;
  let transponering = 0;
  for (const takt of stämma.matchAll(/<measure(?:\s[^>]*)?>([\s\S]*?)<\/measure>/g)) {
    const anslag: Anslag[] = [];
    let läge = 0;
    let förraStart = 0;
    for (const del of takt[1].matchAll(
      /<(note|backup|forward|attributes)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/g,
    )) {
      const [, sort, inre] = del;
      if (sort === 'attributes') {
        const nya = tal(inre, 'divisions');
        if (nya !== null && nya > 0) {
          delningar = nya;
        }
        // Transponerande stämmor skrivs i en annan tonhöjd än de klingar.
        const flytt = element(inre, 'transpose');
        if (flytt !== null) {
          transponering =
            (tal(flytt, 'chromatic') ?? 0) + 12 * (tal(flytt, 'octave-change') ?? 0);
        }
        continue;
      }
      const längd = Math.max(0, tal(inre, 'duration') ?? 0);
      if (sort === 'backup') {
        läge = Math.max(0, läge - längd);
        continue;
      }
      if (sort === 'forward') {
        läge += längd;
        continue;
      }
      // Förslagsnoter har ingen egen tid och hör inte till ackordet.
      if (/<grace\b/.test(inre)) {
        continue;
      }
      const iAckord = /<chord\s*\/?>/.test(inre);
      const start = iAckord ? förraStart : läge;
      if (!iAckord) {
        förraStart = läge;
        läge += längd;
      }
      // Stickrepliker klingar inte, och en ton som bara är slutet på en
      // överbindning slogs an i en tidigare takt.
      if (/<rest\b/.test(inre) || /<cue\b/.test(inre)) {
        continue;
      }
      if (/<tie\b[^>]*type=["']stop["']/.test(inre) && !/<tie\b[^>]*type=["']start["']/.test(inre)) {
        continue;
      }
      const tonhöjd = element(inre, 'pitch');
      const steg = tonhöjd ? TONSTEG[(element(tonhöjd, 'step') ?? '').trim()] : undefined;
      const oktav = tonhöjd ? tal(tonhöjd, 'octave') : null;
      if (!tonhöjd || steg === undefined || oktav === null) {
        continue;
      }
      const midi = Math.round(
        12 * (oktav + 1) + steg + (tal(tonhöjd, 'alter') ?? 0) + transponering,
      );
      if (midi >= 0 && midi <= 127) {
        anslag.push({ tid: start / delningar, midi });
      }
    }
    yield anslag;
  }
}

/**
 * Tonerna i det första ackordet: allt som slås an samtidigt vid den första
 * klingande tidpunkten, i alla stämmor, uppifrån och ner. En ensam ton ger
 * en ton.
 *
 * Det är första takten som gäller. Är den tom — ett förspel som bara står
 * som paus i partituret — går sökningen vidare till första takten där något
 * klingar, eftersom en låt utan toner är till mindre nytta än en med de
 * första som finns.
 */
function läsFörstaAckordet(xml: string): number[] {
  const stämmor = [...xml.matchAll(/<part(?:\s[^>]*)?>([\s\S]*?)<\/part>/g)].map((träff) =>
    anslagPerTakt(träff[1]),
  );
  while (stämmor.length > 0) {
    const takt: Anslag[] = [];
    let någonKvar = false;
    for (const stämma of stämmor) {
      const nästa = stämma.next();
      if (!nästa.done) {
        någonKvar = true;
        takt.push(...nästa.value);
      }
    }
    if (!någonKvar) {
      break;
    }
    if (takt.length > 0) {
      const först = Math.min(...takt.map((anslag) => anslag.tid));
      const toner = takt
        .filter((anslag) => anslag.tid - först < 1e-6)
        .map((anslag) => anslag.midi);
      return [...new Set(toner)].sort((a, b) => b - a).slice(0, MAX_TONES);
    }
  }
  return [];
}

export function tolkaMusicXml(xml: string): Notuppgifter {
  const utanKommentarer = xml.replace(/<!--[\s\S]*?-->/g, '');
  return {
    kvartarPerMinut: läsTempo(utanKommentarer),
    taktart: läsTaktart(utanKommentarer),
    grundton: läsGrundton(utanKommentarer),
    toner: läsFörstaAckordet(utanKommentarer),
  };
}
