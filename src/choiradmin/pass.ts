/**
 * Inloggningspasset till ChoirAdmin — på webben.
 *
 * Webbläsaren har ingen nyckelring åt sidor. Passet läggs därför i
 * sessionStorage, som töms när fliken stängs: man loggar in en gång per
 * besök, och inget pass blir liggande kvar i en delad dator. Telefonens
 * motsvarighet ligger i pass.native.ts.
 */
const NYCKEL = 'choiradmin.pass';

export async function läsPass(): Promise<string | null> {
  try {
    return sessionStorage.getItem(NYCKEL);
  } catch {
    return null;
  }
}

export async function sparaPass(pass: string): Promise<void> {
  try {
    sessionStorage.setItem(NYCKEL, pass);
  } catch {
    // Privat läge kan vägra lagring. Passet gäller då tills rutan stängs.
  }
}

export async function glömPass(): Promise<void> {
  try {
    sessionStorage.removeItem(NYCKEL);
  } catch {
    // Finns inget att ta bort är det redan glömt.
  }
}
