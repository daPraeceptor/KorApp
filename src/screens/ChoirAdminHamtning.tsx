/**
 * Hämtar spellistor från ChoirAdmin till biblioteket.
 *
 * Ett kort i låtlistan öppnar en ruta: inloggning första gången, därefter
 * spellistorna i de körer man är med i. En vald spellista blir en mapp med
 * låtarna i spellistans ordning, där tempot kommer från låten eller notfilen
 * och tonerna från notfilens första ackord.
 *
 * Ingenting hämtas förrän rutan öppnas, och notfilerna läses en i taget —
 * servern är liten. Filerna sparas inte; bara tempot och tonerna ur dem.
 */
import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import {
  type CaKör,
  ChoirAdminFel,
  hämtaFil,
  hämtaKörer,
  hämtaSpellistor,
  loggaIn,
} from '../choiradmin/api';
import { type Notuppgifter, läsNotfil, tolkaMusicXml } from '../choiradmin/musicxml';
import { glömPass, läsPass, sparaPass } from '../choiradmin/pass';
import {
  type CaSpellista,
  källstämpel,
  låtFrånChoirAdmin,
  låtId,
  mappFrånSpellista,
  mappId,
  notfil,
} from '../choiradmin/spellista';
import { Button, Card, SectionTitle } from '../components/ui';
import { T } from '../i18n';
import { useAppState } from '../state/AppState';
import type { Song } from '../store/songs';
import { Palette, radius, spacing } from '../theme';
import { useTheme, useThemedStyles } from '../ThemeContext';

interface Körlistor {
  kör: CaKör;
  listor: CaSpellista[];
}

function feltext(fel: unknown, vidInloggning = false): string {
  const sort = fel instanceof ChoirAdminFel ? fel.sort : 'nat';
  switch (sort) {
    case 'obehorig':
      return vidInloggning ? T.choiradmin.felInloggning : T.choiradmin.felUtgånget;
    case 'sparrad':
      return T.choiradmin.felSpärrad;
    case 'nekad':
      return T.choiradmin.felNekad;
    default:
      return T.choiradmin.felNät;
  }
}

export function ChoirAdminHämtning() {
  const t = useTheme();
  const styles = useThemedStyles(makeStyles);
  const { songs, folders, läggInSpellista } = useAppState();
  /**
   * Hämtningen väntar på nätet i flera steg. Biblioteket läses därför genom
   * refar när den till sist skriver, inte ur värdena från när den började.
   */
  const senaste = useRef({ songs, läggInSpellista });
  senaste.current = { songs, läggInSpellista };

  const [öppen, setÖppen] = useState(false);
  /** null tills det sparade passet prövats; därefter passet eller tomt. */
  const [pass, setPass] = useState<string | null>(null);
  const [körer, setKörer] = useState<Körlistor[] | null>(null);
  const [arbetar, setArbetar] = useState(false);
  const [framsteg, setFramsteg] = useState<string | null>(null);
  const [fel, setFel] = useState<string | null>(null);
  const [besked, setBesked] = useState<string | null>(null);
  const [epost, setEpost] = useState('');
  const [lösenord, setLösenord] = useState('');
  /** Rutan kan stängas medan ett svar är på väg; då ska svaret inte ritas. */
  const lever = useRef(true);
  useEffect(() => {
    lever.current = true;
    return () => {
      lever.current = false;
    };
  }, []);

  const loggaUt = () => {
    void glömPass();
    setPass(null);
    setKörer(null);
    setBesked(null);
  };

  /** Passet gäller inte längre: glöm det och visa inloggningen igen. */
  const hanteraFel = (orsak: unknown, vidInloggning = false) => {
    if (!vidInloggning && orsak instanceof ChoirAdminFel && orsak.sort === 'obehorig') {
      loggaUt();
    }
    setFel(feltext(orsak, vidInloggning));
  };

  const läsSpellistor = async (giltigtPass: string, medlemskörer: CaKör[]) => {
    const resultat: Körlistor[] = [];
    for (const kör of medlemskörer) {
      resultat.push({ kör, listor: await hämtaSpellistor(giltigtPass, kör.id) });
    }
    if (lever.current) {
      setKörer(resultat);
    }
  };

  const öppna = async () => {
    setÖppen(true);
    setFel(null);
    setBesked(null);
    setArbetar(true);
    try {
      const sparat = pass ?? (await läsPass());
      if (sparat) {
        const medlemskörer = await hämtaKörer(sparat);
        setPass(sparat);
        await läsSpellistor(sparat, medlemskörer);
      }
    } catch (orsak) {
      hanteraFel(orsak);
    } finally {
      setArbetar(false);
    }
  };

  const skickaInloggning = async () => {
    if (!epost.trim() || !lösenord || arbetar) {
      return;
    }
    setFel(null);
    setArbetar(true);
    try {
      const svar = await loggaIn(epost, lösenord);
      // Lösenordet har gjort sitt och ska inte ligga kvar i rutan.
      setLösenord('');
      await sparaPass(svar.pass);
      setPass(svar.pass);
      await läsSpellistor(svar.pass, svar.körer);
    } catch (orsak) {
      hanteraFel(orsak, pass === null);
    } finally {
      setArbetar(false);
    }
  };

  const hämta = async (lista: CaSpellista) => {
    if (!pass || arbetar) {
      return;
    }
    setFel(null);
    setBesked(null);
    setArbetar(true);
    try {
      // Samma låt två gånger i spellistan blir en låt i mappen.
      const sedda = new Set<string>();
      const rader = lista.items.filter((rad) => {
        const id = låtId(lista.id, rad.song.id);
        if (sedda.has(id)) {
          return false;
        }
        sedda.add(id);
        return true;
      });
      // Bara det som är nytt, eller ändrat i ChoirAdmin sedan förra gången,
      // hämtas. Stämpeln räknas ur spellistan, så jämförelsen kostar inga
      // filhämtningar.
      const stämplar = new Map(
        senaste.current.songs.map((song) => [song.id, song.sourceStamp]),
      );
      const attHämta = rader.filter((rad) => {
        const id = låtId(lista.id, rad.song.id);
        return !stämplar.has(id) || stämplar.get(id) !== källstämpel(rad.song, rad.note);
      });

      const nya: Song[] = [];
      let utanToner = 0;
      for (const [index, rad] of attHämta.entries()) {
        setFramsteg(T.choiradmin.hämtarLåt(index + 1, attHämta.length));
        const fil = notfil(rad.song);
        let noter: Notuppgifter | null = null;
        if (fil) {
          try {
            const xml = läsNotfil(await hämtaFil(pass, fil.id));
            noter = xml ? tolkaMusicXml(xml) : null;
          } catch (orsak) {
            // En not kören inte får läsa — såld i notbutiken, till exempel —
            // ska inte stoppa resten av listan. Låten kommer med utan toner.
            if (!(orsak instanceof ChoirAdminFel) || orsak.sort !== 'nekad') {
              throw orsak;
            }
          }
        }
        const låt = låtFrånChoirAdmin(
          lista.id,
          rad.song,
          rad.note,
          noter,
          rader.indexOf(rad) + 1,
        );
        if (låt.tones.length === 0) {
          utanToner += 1;
        }
        nya.push(låt);
      }

      const resultat = senaste.current.läggInSpellista(
        mappFrånSpellista(lista),
        rader.map((rad) => låtId(lista.id, rad.song.id)),
        nya,
      );
      setBesked(
        T.choiradmin.klart(
          lista.name,
          resultat.tillagda,
          resultat.uppdaterade,
          resultat.oförändrade,
        ) +
          (utanToner > 0 ? ` ${T.choiradmin.utanToner(utanToner)}` : ''),
      );
    } catch (orsak) {
      hanteraFel(orsak);
    } finally {
      setFramsteg(null);
      setArbetar(false);
    }
  };

  const stäng = () => {
    // Mitt i en hämtning får rutan stå kvar: annars försvinner beskedet om
    // hur det gick.
    if (!arbetar) {
      setÖppen(false);
      setLösenord('');
    }
  };

  const hämtadeMappar = new Set(folders.map((folder) => folder.id));
  const inloggad = pass !== null && körer !== null;

  return (
    <Card>
      <SectionTitle>{T.choiradmin.rubrik}</SectionTitle>
      <Text style={styles.help}>{T.choiradmin.ingress}</Text>
      <Button label={T.choiradmin.öppna} onPress={() => void öppna()} />

      <Modal transparent animationType="fade" visible={öppen} onRequestClose={stäng}>
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={styles.scrim}
        >
          <View style={styles.box}>
            <Text style={styles.title}>{T.choiradmin.rubrik}</Text>
            <ScrollView
              style={styles.scroll}
              contentContainerStyle={styles.scrollContent}
              keyboardShouldPersistTaps="handled"
            >
              {inloggad ? (
                körer.length === 0 ? (
                  <Text style={styles.help}>{T.choiradmin.ingaKörer}</Text>
                ) : (
                  körer.map(({ kör, listor }) => (
                    <View key={kör.id} style={styles.choir}>
                      <Text style={styles.choirName}>{kör.name}</Text>
                      {listor.length === 0 ? (
                        <Text style={styles.help}>{T.choiradmin.ingaSpellistor}</Text>
                      ) : (
                        listor.map((lista) => (
                          <View key={lista.id} style={styles.row}>
                            <View style={styles.rowText}>
                              <Text style={styles.listName}>{lista.name}</Text>
                              <Text style={styles.help}>
                                {T.lista.antalLåtar(lista.items.length)}
                              </Text>
                            </View>
                            <Button
                              compact
                              label={
                                hämtadeMappar.has(mappId(lista.id))
                                  ? T.choiradmin.hämtaIgen
                                  : T.choiradmin.hämta
                              }
                              disabled={arbetar || lista.items.length === 0}
                              onPress={() => void hämta(lista)}
                            />
                          </View>
                        ))
                      )}
                    </View>
                  ))
                )
              ) : arbetar && !epost ? null : (
                <>
                  <Text style={styles.help}>{T.choiradmin.loggaInText}</Text>
                  <TextInput
                    value={epost}
                    onChangeText={setEpost}
                    placeholder={T.choiradmin.epost}
                    accessibilityLabel={T.choiradmin.epost}
                    placeholderTextColor={t.textMuted}
                    style={styles.input}
                    autoCapitalize="none"
                    autoCorrect={false}
                    autoComplete="email"
                    keyboardType="email-address"
                    textContentType="username"
                    maxLength={200}
                    returnKeyType="next"
                  />
                  <TextInput
                    value={lösenord}
                    onChangeText={setLösenord}
                    placeholder={T.choiradmin.lösenord}
                    accessibilityLabel={T.choiradmin.lösenord}
                    placeholderTextColor={t.textMuted}
                    style={styles.input}
                    secureTextEntry
                    autoCapitalize="none"
                    autoCorrect={false}
                    autoComplete="current-password"
                    textContentType="password"
                    maxLength={200}
                    returnKeyType="go"
                    onSubmitEditing={() => void skickaInloggning()}
                  />
                  <Button
                    variant="primary"
                    label={T.choiradmin.loggaIn}
                    disabled={arbetar || !epost.trim() || !lösenord}
                    onPress={() => void skickaInloggning()}
                  />
                </>
              )}

              {arbetar ? (
                <View style={styles.progress}>
                  <ActivityIndicator color={t.accent} />
                  <Text style={styles.help}>{framsteg ?? T.choiradmin.hämtar}</Text>
                </View>
              ) : null}
              {fel ? (
                <Text style={styles.error} accessibilityRole="alert">
                  {fel}
                </Text>
              ) : null}
              {besked ? (
                <Text style={styles.notice} accessibilityLiveRegion="polite">
                  {besked}
                </Text>
              ) : null}
            </ScrollView>

            <View style={styles.footer}>
              {inloggad ? (
                <Button
                  variant="ghost"
                  label={T.choiradmin.loggaUt}
                  disabled={arbetar}
                  onPress={loggaUt}
                />
              ) : (
                <View />
              )}
              <Button label={T.choiradmin.stäng} disabled={arbetar} onPress={stäng} />
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </Card>
  );
}

const makeStyles = (t: Palette) =>
  StyleSheet.create({
    help: {
      color: t.textMuted,
      fontSize: 13,
      lineHeight: 18,
    },
    scrim: {
      flex: 1,
      backgroundColor: 'rgba(0, 0, 0, 0.55)',
      alignItems: 'center',
      justifyContent: 'center',
      padding: spacing.md,
    },
    box: {
      width: '100%',
      maxWidth: 440,
      maxHeight: '90%',
      backgroundColor: t.surfaceRaised,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: t.border,
      padding: spacing.md,
      gap: spacing.sm,
    },
    title: {
      color: t.text,
      fontSize: 17,
      fontWeight: '700',
      textAlign: 'center',
    },
    scroll: {
      flexGrow: 0,
    },
    scrollContent: {
      gap: spacing.sm,
    },
    choir: {
      gap: spacing.sm,
    },
    choirName: {
      color: t.text,
      fontSize: 15,
      fontWeight: '700',
      marginTop: spacing.xs,
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: t.border,
      paddingTop: spacing.sm,
    },
    rowText: {
      flex: 1,
    },
    listName: {
      color: t.text,
      fontSize: 15,
    },
    input: {
      backgroundColor: t.surface,
      borderRadius: radius.sm,
      borderWidth: 1,
      borderColor: t.border,
      color: t.text,
      paddingHorizontal: spacing.md,
      paddingVertical: 12,
      fontSize: 15,
    },
    progress: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
    },
    error: {
      color: t.danger,
      fontSize: 13,
      lineHeight: 18,
    },
    notice: {
      color: t.text,
      fontSize: 13,
      lineHeight: 18,
    },
    footer: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      gap: spacing.sm,
      marginTop: spacing.xs,
    },
  });
