/**
 * Inloggningspasset till ChoirAdmin — på telefonen.
 *
 * Passet ligger i systemets nyckelring (Keychain på iOS, Keystore på
 * Android), inte bland appens vanliga inställningar. Lösenordet sparas
 * aldrig någonstans. Webbens motsvarighet ligger i pass.ts.
 */
import * as SecureStore from 'expo-secure-store';

const NYCKEL = 'choiradmin.pass';

export async function läsPass(): Promise<string | null> {
  try {
    return await SecureStore.getItemAsync(NYCKEL);
  } catch {
    return null;
  }
}

export async function sparaPass(pass: string): Promise<void> {
  try {
    await SecureStore.setItemAsync(NYCKEL, pass);
  } catch {
    // Går passet inte att spara får användaren logga in nästa gång igen.
  }
}

export async function glömPass(): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(NYCKEL);
  } catch {
    // Finns inget att ta bort är det redan glömt.
  }
}
