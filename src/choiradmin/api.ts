/**
 * Samtalen med ChoirAdmin. Bara läsning: inloggning, körens spellistor och
 * notfilerna i dem.
 *
 * Servern är ett litet webbhotell. Därför hämtas ingenting förrän användaren
 * ber om det, och filerna en i taget.
 */
import type { CaLåt, CaSpellista } from './spellista.ts';

/**
 * Servern appen hämtar från. Provkopian har samma data som den skarpa men
 * inga utskick. Byts adressen måste connect-src i public/.htaccess följa med.
 */
export const CHOIRADMIN = 'https://rabalder.huleteknik.se';

const TIDSGRÄNS_MS = 30_000;

export type Felsort =
  /** Fel e-post eller lösenord, eller ett pass som slutat gälla. */
  | 'obehorig'
  /** För många felaktiga försök — servern vill ha en kvarts vila. */
  | 'sparrad'
  /** Kontot får inte läsa det som efterfrågades. */
  | 'nekad'
  /** Servern nåddes inte, eller svarade med något oväntat. */
  | 'nat';

export class ChoirAdminFel extends Error {
  sort: Felsort;

  constructor(sort: Felsort) {
    super(sort);
    this.sort = sort;
  }
}

export interface CaKör {
  id: string;
  name: string;
}

async function anropa(väg: string, pass: string | null, kropp?: unknown): Promise<Response> {
  const avbrytare = new AbortController();
  const klocka = setTimeout(() => avbrytare.abort(), TIDSGRÄNS_MS);
  let svar: Response;
  try {
    svar = await fetch(CHOIRADMIN + väg, {
      method: kropp === undefined ? 'GET' : 'POST',
      headers: {
        ...(kropp === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(pass ? { Authorization: `Bearer ${pass}` } : {}),
      },
      body: kropp === undefined ? undefined : JSON.stringify(kropp),
      signal: avbrytare.signal,
    });
  } catch {
    throw new ChoirAdminFel('nat');
  } finally {
    clearTimeout(klocka);
  }
  if (svar.ok) {
    return svar;
  }
  throw new ChoirAdminFel(
    svar.status === 401
      ? 'obehorig'
      : svar.status === 429
        ? 'sparrad'
        : svar.status === 403
          ? 'nekad'
          : 'nat',
  );
}

async function json(svar: Response): Promise<unknown> {
  try {
    return await svar.json();
  } catch {
    throw new ChoirAdminFel('nat');
  }
}

function post(värde: unknown): Record<string, unknown> | null {
  return typeof värde === 'object' && värde !== null ? (värde as Record<string, unknown>) : null;
}

/** Körerna kontot är godkänd medlem i, ur svaret från inloggningen. */
function godkändaKörer(svar: unknown): CaKör[] {
  const medlemskap = post(svar)?.memberships;
  if (!Array.isArray(medlemskap)) {
    return [];
  }
  const körer = new Map<string, CaKör>();
  for (const rad of medlemskap) {
    const m = post(rad);
    const kör = post(m?.choir);
    if (m?.approval === 'APPROVED' && typeof m.choirId === 'string') {
      körer.set(m.choirId, {
        id: m.choirId,
        name: typeof kör?.name === 'string' ? kör.name : '',
      });
    }
  }
  return [...körer.values()];
}

/** Loggar in. Lösenordet lämnar aldrig det här anropet — bara passet sparas. */
export async function loggaIn(
  epost: string,
  lösenord: string,
): Promise<{ pass: string; körer: CaKör[] }> {
  const svar = await json(
    await anropa('/api/auth/login', null, { email: epost.trim(), password: lösenord }),
  );
  const pass = post(svar)?.token;
  if (typeof pass !== 'string' || !pass) {
    throw new ChoirAdminFel('nat');
  }
  return { pass, körer: godkändaKörer(svar) };
}

/** Prövar ett sparat pass och ger körerna det gäller för. */
export async function hämtaKörer(pass: string): Promise<CaKör[]> {
  return godkändaKörer(await json(await anropa('/api/auth/me', pass)));
}

function tillLåt(rå: unknown): CaLåt | null {
  const låt = post(rå);
  if (!låt || typeof låt.id !== 'string' || typeof låt.title !== 'string') {
    return null;
  }
  const filer = Array.isArray(låt.files) ? låt.files : [];
  return {
    id: låt.id,
    title: låt.title,
    tempoBpm: typeof låt.tempoBpm === 'number' ? låt.tempoBpm : null,
    transposeSemitones:
      typeof låt.transposeSemitones === 'number' ? låt.transposeSemitones : null,
    files: filer.flatMap((rad) => {
      const fil = post(rad);
      return fil && typeof fil.id === 'string'
        ? [
            {
              id: fil.id,
              kind: typeof fil.kind === 'string' ? fil.kind : '',
              fileName: typeof fil.fileName === 'string' ? fil.fileName : '',
              size: typeof fil.size === 'number' ? fil.size : 0,
              uploadedAt: typeof fil.uploadedAt === 'string' ? fil.uploadedAt : '',
            },
          ]
        : [];
    }),
  };
}

/** Körens spellistor, med låtarna i spellistans ordning. */
export async function hämtaSpellistor(pass: string, körId: string): Promise<CaSpellista[]> {
  const svar = await json(
    await anropa(`/api/choirs/${encodeURIComponent(körId)}/playlists`, pass),
  );
  if (!Array.isArray(svar)) {
    throw new ChoirAdminFel('nat');
  }
  return svar.flatMap((rå) => {
    const lista = post(rå);
    if (!lista || typeof lista.id !== 'string' || typeof lista.name !== 'string') {
      return [];
    }
    const rader = Array.isArray(lista.items) ? lista.items : [];
    return [
      {
        id: lista.id,
        choirId: körId,
        name: lista.name,
        items: rader.flatMap((rå2) => {
          const rad = post(rå2);
          const song = tillLåt(rad?.song);
          return song
            ? [{ note: typeof rad?.note === 'string' ? rad.note : null, song }]
            : [];
        }),
      },
    ];
  });
}

/**
 * En notfils innehåll. Utan download=1: en korist får läsa filen men inte
 * ladda hem den, och appen behåller den inte heller — bara tempot och
 * tonerna ur den.
 */
export async function hämtaFil(pass: string, filId: string): Promise<Uint8Array> {
  const svar = await anropa(`/api/files/${encodeURIComponent(filId)}/content`, pass);
  try {
    return new Uint8Array(await svar.arrayBuffer());
  } catch {
    throw new ChoirAdminFel('nat');
  }
}
