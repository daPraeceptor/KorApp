/**
 * Låtbiblioteket: skapa, byta namn på, ladda och ta bort låtar.
 *
 * Låtar kan samlas i mappar — en per konsert, termin eller vad körledaren
 * behöver. Mappar är avsiktligt platta: en nivå räcker för ett repertoarregister,
 * och slipper man undermappar slipper man också fundera på var en låt tog vägen.
 */
import React, {
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Alert,
  Animated,
  Dimensions,
  Easing,
  type LayoutChangeEvent,
  LayoutAnimation,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
  ViewStyle,
} from 'react-native';
import Svg, { Circle, Line, Path } from 'react-native-svg';

import { Button, Card, SectionTitle, SlideToConfirm } from '../components/ui';
import { Keyboard } from '../components/Keyboard';
import { MetronomeVisual } from '../components/MetronomeVisual';
import { VolumeNotice } from '../components/VolumeNotice';
import { haptik } from '../haptics';
import { T } from '../i18n';
import { ärLiggande } from '../orientering';
import { ChoirAdminHämtning } from './ChoirAdminHamtning';
import { klaviaturSpann } from './klaviaturSpann';
import { useAppState } from '../state/AppState';
import { getPulse } from '../state/pulse';
import { Folder, MAX_MAPPNAMN, Song, searchSongs } from '../store/songs';
import { noteName, noteNameWithOctave } from '../theory/tuning';
import { Palette, radius, spacing } from '../theme';
import { useTheme, useThemedStyles } from '../ThemeContext';

/**
 * Liten metronom som pendlar i låtens eget tempo. En blick över listan visar
 * hur låtarnas tempon förhåller sig till varandra, utan siffror.
 */
const MINI_UTSLAG = 0.42;
const MINI_NÅL = 13;

/**
 * Pendelns väg genom ett helt varv, som brytpunkter åt interpolate.
 *
 * Rörelsen är en kosinus: nålen står nästan stilla i vändlägena och far
 * snabbast genom mitten. Animated kan inte räkna kosinus, men en rät linje
 * mellan tillräckligt många punkter på kurvan går inte att skilja från den.
 *
 * Vinsten är att hela varvet blir en enda animering. En kedja av delrörelser
 * — ett halvslag åt gången — kan aldrig drivas inbyggt: varje del måste
 * avslutas tillbaka i JavaScript innan nästa startar, och just det uppehållet
 * syntes som ett ryck vid varje vändläge.
 *
 * Första och sista punkten är samma vinkel, så att varvskarven inte syns.
 */
const PENDELSTEG = 24;
const PENDELFAS = Array.from(
  { length: PENDELSTEG + 1 },
  (_, i) => i / PENDELSTEG,
);
const PENDELVINKEL = PENDELFAS.map(
  (fas) =>
    `${((MINI_UTSLAG * Math.cos(2 * Math.PI * fas) * 180) / Math.PI).toFixed(3)}deg`,
);

/**
 * Hur länge listan väntar efter senaste tangenttrycket innan den filtreras om.
 * Kort nog att kännas omedelbart, långt nog att en hel inskrivning bara ger
 * en enda omritning i stället för en per bokstav.
 */
const SÖKFÖRDRÖJNING_MS = 180;

/**
 * Sökrutan, med sin text hos sig själv.
 *
 * Bokstäverna hör bara rutan till. Låg texten i låtlistans eget tillstånd
 * skulle varje tangenttryck rita om hela listan — i ett stort bibliotek tar
 * det längre tid än man hinner mellan två bokstäver, och skrivandet hakar.
 * Härifrån går bara den färdiga sökningen vidare, och först efter en paus.
 */
function Sökruta({
  onSök,
  style,
  placeholderColor,
  onLayout,
}: {
  onSök: (sökning: string) => void;
  style: ViewStyle | ViewStyle[];
  placeholderColor: string;
  onLayout?: (händelse: LayoutChangeEvent) => void;
}) {
  const [text, setText] = useState('');
  const senaste = useRef('');

  useEffect(() => {
    if (text === senaste.current) {
      return;
    }
    const timer = setTimeout(() => {
      senaste.current = text;
      onSök(text);
    }, SÖKFÖRDRÖJNING_MS);
    return () => clearTimeout(timer);
  }, [text, onSök]);

  return (
    <TextInput
      value={text}
      onChangeText={setText}
      placeholder={T.lista.sök}
      placeholderTextColor={placeholderColor}
      style={style}
      returnKeyType="search"
      clearButtonMode="while-editing"
      onLayout={onLayout}
    />
  );
}

/** Metronomlådan: en låg trapets. Står stilla medan nålen svänger. */
function MiniLåda({ color }: { color: string }) {
  return (
    <Svg width={22} height={20} viewBox="0 0 22 20">
      <Path d="M7 19 L9.2 12 h3.6 L15 19 z" fill={color} opacity={0.35} />
    </Svg>
  );
}

/** Pendelns nål och lod, ritade rakt upp. Vinkeln läggs på utifrån. */
function MiniNål({ color }: { color: string }) {
  return (
    <Svg width={22} height={20} viewBox="0 0 22 20">
      <Line
        x1={11}
        y1={17.5}
        x2={11}
        y2={17.5 - MINI_NÅL}
        stroke={color}
        strokeWidth={1.8}
        strokeLinecap="round"
      />
      <Circle cx={11} cy={17.5 - (MINI_NÅL - 4)} r={2.1} fill={color} />
    </Svg>
  );
}

/**
 * Pendeln för den låt vars tempo faktiskt hörs.
 *
 * Bara den här varianten räknar sitt läge i JavaScript, och den finns i ett
 * enda exemplar: den ankras i de hörda klicken så att nålen vänder precis på
 * slaget. En fristående klocka glider annars ur fas med det man hör.
 *
 * Vinkeln skrivs direkt på den animerade noden med setValue, inte via React
 * state. Ett useReducer-tick per bildruta tvingade annars om hela kortet
 * sextio gånger i sekunden så länge låten spelade — under en hel repetition
 * hinner den ihållande omräkningen både skräpa ner minnet och konkurrera med
 * metronomens egen schemaläggare om samma tråd, och det syns till slut som
 * hack i just den här pendeln.
 */
function MiniMetronomeIPuls({ bpm, color }: { bpm: number; color: string }) {
  const vinkel = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const beatMs = 60000 / bpm;
    let raf = 0;
    const loop = () => {
      const puls = getPulse();
      let grader: number;
      if (puls) {
        // Andel av slaget sedan klicket, med vändning i ytterläget på slaget.
        const fas = Math.min(Math.max((Date.now() - puls.at) / beatMs, 0), 1);
        const riktning = puls.count % 2 === 1 ? -1 : 1;
        grader = (riktning * MINI_UTSLAG * Math.cos(Math.PI * fas) * 180) / Math.PI;
      } else {
        const beats = (Date.now() / 1000) * (bpm / 60);
        grader = (Math.sin(Math.PI * beats) * MINI_UTSLAG * 180) / Math.PI;
      }
      vinkel.setValue(grader);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [bpm, vinkel]);

  return (
    <View
      style={styles_mini.ram}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <MiniLåda color={color} />
      <Animated.View
        style={[
          styles_mini.nål,
          {
            transform: [
              {
                // Talvärdet är redan i grader — intervallet finns bara för att
                // ge setValue en enhet att skriva ut, inte för att räkna om.
                rotate: vinkel.interpolate({
                  inputRange: [-360, 360],
                  outputRange: ['-360deg', '360deg'],
                }),
              },
            ],
          },
        ]}
      >
        <MiniNål color={color} />
      </Animated.View>
    </View>
  );
}

/**
 * Liten metronom som pendlar i låtens eget tempo. En blick över listan visar
 * hur låtarnas tempon förhåller sig till varandra, utan siffror.
 *
 * Svängningen körs av Animated med native driver, inte av en egen bildslinga.
 * Skillnaden är hela poängen i en lång lista: en bildslinga per låt betyder
 * att varje kort ritas om sextio gånger i sekunden, alla samtidigt, och med
 * några hundra låtar äter det upp huvudtråden — samma tråd som metronomens
 * schemaläggare behöver för att hinna boka nästa klick i tid. Med Animated
 * ligger rörelsen utanför React och kostar ingen omritning alls.
 */
function MiniMetronome({
  bpm,
  color,
  följerPulsen = false,
}: {
  bpm: number;
  color: string;
  /** Sant för den låt vars tempo hörs just nu. */
  följerPulsen?: boolean;
}) {
  const svängning = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (följerPulsen) {
      return;
    }
    // Ett slag per svängning från kant till kant, som på en riktig metronom —
    // ett helt varv, höger till vänster och tillbaka igen, är alltså två slag.
    const varv = (2 * 60000) / bpm;
    const rörelse = Animated.loop(
      Animated.timing(svängning, {
        toValue: 1,
        duration: varv,
        // Rakt varv: in- och utsaktningen sitter i kurvan nedan. En easing
        // här skulle räknas ovanpå den och rycka i nålen.
        easing: Easing.linear,
        // Webben saknar den inbyggda drivningen men skriver ändå stilen
        // direkt på noden, utan att gå via React.
        useNativeDriver: Platform.OS !== 'web',
      }),
      // En ensam animering med inbyggd drivning kan loopa på egen hand, utan
      // att varje varv väckas av JavaScript. Varvet nollställs mellan varven,
      // men noll och ett är samma vinkel, så det syns inte.
      { iterations: -1 },
    );
    rörelse.start();
    return () => rörelse.stop();
  }, [bpm, följerPulsen, svängning]);

  if (följerPulsen) {
    return <MiniMetronomeIPuls bpm={bpm} color={color} />;
  }

  return (
    <View
      style={styles_mini.ram}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <MiniLåda color={color} />
      <Animated.View
        style={[
          styles_mini.nål,
          {
            transform: [
              {
                rotate: svängning.interpolate({
                  inputRange: PENDELFAS,
                  outputRange: PENDELVINKEL,
                }),
              },
            ],
          },
        ]}
      >
        <MiniNål color={color} />
      </Animated.View>
    </View>
  );
}

/**
 * Pendeln vrids kring sitt fäste nere i lådan, inte kring bildens mitt.
 * Lådan ritas för sig och står stilla.
 */
const styles_mini = {
  ram: { width: 22, height: 20 } as const,
  nål: {
    position: 'absolute',
    top: 0,
    left: 0,
    transformOrigin: '11px 17.5px',
  } as const,
};

/** Greppet man drar i för att flytta en låt i ordningen. */
/**
 * Apples standardsymbol för omflyttning: tre vågräta streck, som i
 * Påminnelser och alla andra iOS-listor som går att ordna om.
 */
function GripIcon({ color }: { color: string }) {
  return (
    <Svg width={26} height={26} viewBox="0 0 26 26">
      {[7, 13, 19].map((y) => (
        <Line
          key={y}
          x1={4}
          y1={y}
          x2={22}
          y2={y}
          stroke={color}
          strokeWidth={2.2}
          strokeLinecap="round"
        />
      ))}
    </Svg>
  );
}

/**
 * Apples standardsymbol för att redigera: en penna som skriver på ett
 * papper — samma bild som «square.and.pencil» i iOS egna appar. Papperet
 * lämnar en öppning uppe till höger där pennan går in.
 */
function PencilIcon({ color }: { color: string }) {
  return (
    <Svg width={22} height={22} viewBox="0 0 24 24">
      <Path
        d="M20 13 V18.5 A2.5 2.5 0 0 1 17.5 21 H5.5 A2.5 2.5 0 0 1 3 18.5 V6.5 A2.5 2.5 0 0 1 5.5 4 H11"
        stroke={color}
        strokeWidth={1.8}
        strokeLinecap="round"
        fill="none"
      />
      <Path
        d="M20.9 3.1a2 2 0 0 0-2.83 0l-7.4 7.4a1 1 0 0 0-.26.45l-.9 3.3a.55.55 0 0 0 .68.68l3.3-.9a1 1 0 0 0 .45-.26l7.4-7.4a2 2 0 0 0 0-2.83z"
        fill={color}
      />
    </Svg>
  );
}

/** Soptunna: lock med handtag, kropp och tre ränder. */
function TrashIcon({ color }: { color: string }) {
  return (
    <Svg width={24} height={24} viewBox="0 0 24 24">
      <Line
        x1={4.5}
        y1={6.3}
        x2={19.5}
        y2={6.3}
        stroke={color}
        strokeWidth={1.8}
        strokeLinecap="round"
      />
      <Path
        d="M9.5 6 V4.8 c0-.7 .6-1.3 1.3-1.3 h2.4 c.7 0 1.3 .6 1.3 1.3 V6"
        stroke={color}
        strokeWidth={1.8}
        strokeLinecap="round"
        fill="none"
      />
      <Path
        d="M6.3 6.5 l.9 12.9 a2 2 0 0 0 2 1.86 h5.6 a2 2 0 0 0 2-1.86 l.9-12.9"
        stroke={color}
        strokeWidth={1.8}
        strokeLinecap="round"
        fill="none"
      />
      {[9.7, 12, 14.3].map((x) => (
        <Line
          key={x}
          x1={x}
          y1={9.8}
          x2={x}
          y2={17.3}
          stroke={color}
          strokeWidth={1.5}
          strokeLinecap="round"
        />
      ))}
    </Svg>
  );
}

/** Webbläsaren tolkar annars dragningen som en sidscroll. */
const WEB_DRAG_STYLE =
  Platform.OS === 'web'
    ? ({ touchAction: 'none', userSelect: 'none' } as unknown as ViewStyle)
    : undefined;

/** Överstruken högtalare: metronomen går tyst. */
function MutedSpeakerIcon({ color }: { color: string }) {
  return (
    <Svg width={20} height={20} viewBox="0 0 20 20">
      <Path d="M3 7.4 h3 L10.6 4 v12 L6 12.6 H3 z" fill={color} />
      <Line
        x1={13}
        y1={7.5}
        x2={17.5}
        y2={12.5}
        stroke={color}
        strokeWidth={2}
        strokeLinecap="round"
      />
      <Line
        x1={17.5}
        y1={7.5}
        x2={13}
        y2={12.5}
        stroke={color}
        strokeWidth={2}
        strokeLinecap="round"
      />
    </Svg>
  );
}

/** Det skalet kan be listan om utifrån. */
export interface SongsScreenHandle {
  /**
   * Rullar fram upplåsningsrutan i listans slut om någon del av den syns.
   * Ligger den utanför skärmen anropas återfallet i stället, och skalet får
   * fälla fram sitt eget draglås.
   *
   * @param annars körs när rutan inte syns alls.
   */
  visaUpplåsning(annars: () => void): void;
}

export function SongsScreen({
  onOpenPlay,
  locked = false,
  onLock,
  onUnlock,
  onUnlockRowVisibilityChange,
  ref,
}: {
  onOpenPlay: () => void;
  /** I konsertläget går det bara att spela upp — inget går att ändra. */
  locked?: boolean;
  onLock?: () => void;
  onUnlock?: () => void;
  /**
   * Ropas när upplåsningsrutan sist i listan rullas in eller ut ur synhåll,
   * så att skalet kan fälla undan sitt eget flytande draglås i stället för
   * att låta två stå framme på samma skärm.
   */
  onUnlockRowVisibilityChange?: (synlig: boolean) => void;
  ref?: React.Ref<SongsScreenHandle>;
}) {
  const t = useTheme();
  const styles = useThemedStyles(makeStyles);
  /**
   * Liggande skärm i konsertläget ställer taktvisaren och tempoknappen till
   * höger om klaviaturen i stället för ovanför den. Höjden är det som tar slut
   * när telefonen ligger ner, och staplat tog kortet hela skärmen — då syns
   * varken nästa låt eller resten av listan.
   */
  const { height: fönsterhöjd, width: fönsterbredd } = useWindowDimensions();
  const {
    songs,
    folders,
    currentSong,
    settings,
    metronomeRunning,
    loadSong,
    updateSong,
    deleteSong,
    addFolder,
    renameFolder,
    deleteFolder,
    deleteFolderAndSongs,
    moveSongToFolder,
    moveSongInFolder,
    playTones,
    playSongTempo,
    stopMetronome,
  } = useAppState();
  // I webbläsaren avgör fönsterläget i inställningarna, se orientering.ts.
  const liggande = ärLiggande(fönsterbredd, fönsterhöjd, settings.webLayout);
  const liggandeKonsert = locked && liggande;

  const [newFolderName, setNewFolderName] = useState('');
  const scrollRef = useRef<ScrollView>(null);
  /** Rullningsläget, för att kunna räkna om skärmlägen till innehållslägen. */
  const scrollOffset = useRef(0);
  /** Sant när sökrutan redan gömts bakom det inledande rulläget på iOS. */
  const sökGömd = useRef(false);

  /**
   * Skapar mappen och rullar dit. Mapparna sorteras i bokstavsordning, så den
   * nya kan hamna var som helst i listan — långt från skaparkortet längst ner.
   * Utan rullningen ser det ut som att ingenting hände.
   */
  const skapaMapp = () => {
    if (!newFolderName.trim()) {
      return;
    }
    const mapp = addFolder(newFolderName);
    setNewFolderName('');
    // Vänta tills listan ritats om med den nya mappen; först då finns dess
    // vy att mäta på. Mappens ruta är också dess släppzon, så refen finns.
    setTimeout(() => {
      zoneRefs.current.get(mapp.id)?.measureInWindow((_x, y) => {
        scrollRef.current?.scrollTo({
          y: Math.max(0, scrollOffset.current + y - 90),
          animated: true,
        });
      });
    }, 120);
  };
  /** Den färdigskrivna sökningen. Bokstäverna på väg dit bor i sökrutan. */
  const [filter, setFilter] = useState('');
  /**
   * Varningsdialogen på webben, formad som Apples egen. Telefonen använder
   * systemets Alert i stället, så där förblir det här null.
   */
  const [dialog, setDialog] = useState<{
    titel: string;
    text: string;
    knappar: {
      label: string;
      variant?: 'danger' | 'ghost' | 'primary';
      onPress?: () => void;
    }[];
  } | null>(null);
  const [collapsed, setCollapsed] = useState<string[]>([]);
  /** Låten vars kort är uppfällt med spelbart piano. */
  const [expandedId, setExpandedId] = useState<string | null>(null);
  /**
   * Omflyttning genom dragning.
   *
   * Kortens höjder skiljer sig åt — ett uppfällt kort med piano är mångdubbelt
   * högre än ett hopfällt — och utan dem går det inte att veta när fingret
   * passerat en granne. Måtten tas med measureInWindow när greppet tas, inte
   * med onLayout: den senare avfyras aldrig för de här korten.
   */
  const cardRefs = useRef(new Map<string, View | null>());
  const heights = useRef(new Map<string, number>());
  /** Alla korts lägen vid greppet, för att veta var i mappen ett släpp sker. */
  const cardTops = useRef(new Map<string, { top: number; height: number }>());
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOffset, setDragOffset] = useState(0);
  /** Grannarnas ordning just nu, så att dragningen ser sina egna byten. */
  const dragGroup = useRef<string[]>([]);
  /** Hur långt de redan gjorda bytena flyttat kortet. */
  const dragCommitted = useRef(0);
  /** Mellanrummet mellan korten i gruppen — bytena flyttar kortet höjd + glapp. */
  const dragMellanrum = useRef(0);
  /** Rullningsläget när greppet togs, så att autoscrollen kan räknas bort. */
  const dragScrollStart = useRef(0);
  /** Fingrets senaste läge, läst av autoscrollen mellan rörelserna. */
  const fingerDy = useRef(0);
  const fingerMoveY = useRef(0);
  /** Låten som dras just nu — refvarianten, läst inifrån autoscrollen. */
  const draggingRef = useRef<string | null>(null);
  const autoScrollFrame = useRef<number | null>(null);
  /** Listans mått, för att kunna stanna autoscrollen vid ändarna. */
  const viewportH = useRef(0);
  const contentH = useRef(0);
  /** Varje låts grannar, uppdaterad vid utritningen och läst vid greppet. */
  const groupIds = useRef(new Map<string, string[]>());
  /** Vilken mapp varje låt ligger i, läst när greppet släpps. */
  const groupFolder = useRef(new Map<string, string | null>());

  /**
   * Släppzoner: varje mapp och området utanför mapparna.
   *
   * Zonernas lägen mäts när greppet tas, och fingrets läge jämförs mot dem
   * under dragningen. Släpper man över en annan mapp flyttas låten dit.
   */
  const LÖST = '__loose__';
  const zoneRefs = useRef(new Map<string, View | null>());
  const zoneBounds = useRef(new Map<string, { top: number; bottom: number }>());
  /** Mappen fingret svävar över, för att kunna lysa upp den. */
  const [hoverZone, setHoverZone] = useState<string | null>(null);
  const hoverRef = useRef<string | null>(null);

  /** Mappen under fingret, eller LÖST för området utanför mapparna. */
  const zonUnder = (y: number): string | null => {
    for (const [id, { top, bottom }] of zoneBounds.current) {
      if (y >= top && y <= bottom) {
        return id;
      }
    }
    return null;
  };
  /**
   * En bestående responder per låt.
   *
   * Den får inte skapas om vid varje utritning: dragningen uppdaterar läget
   * för varje rörelse, och en ny responder mitt i greppet gör att gesten
   * tappas. Allt föränderligt läses därför ur refar i stället för att fångas
   * i slutningen.
   */
  const responders = useRef(
    new Map<string, ReturnType<typeof PanResponder.create>>(),
  );

  /** Grannens höjd, mätt på plats om måttet ännu inte hunnit fram. */
  const grannHöjd = (id: string) => {
    const känd = heights.current.get(id) ?? 0;
    if (känd > 0) {
      return känd;
    }
    cardRefs.current
      .get(id)
      ?.measureInWindow((_x, _y, _w, h) => heights.current.set(id, h));
    return 0;
  };

  /**
   * Räknar om kortets läge efter en fingerrörelse eller en autoscroll.
   *
   * Kortet skall alltid ligga kvar under fingret — det är iOS-standarden och
   * det enda som känns rätt. Fingrets väg genom innehållet är dy plus det
   * listan hunnit rulla sedan greppet, och varje passerad granne räknas bort
   * med grannens höjd plus mellanrummet, så att förskjutningen inte driver.
   * Grannarna flyter undan direkt när fingret passerar dem — de gör plats åt
   * det man drar — och på telefonen glider de mjukt i stället för att rycka.
   */
  const uppdateraDrag = (songId: string) => {
    const rullat = scrollOffset.current - dragScrollStart.current;
    const rel = fingerDy.current + rullat;

    // Bytet räknas när fingret passerat halva grannen — samma tröskel åt båda
    // håll, så att kortet inte fastnar mellan två lägen. En snabb autoscroll
    // kan passera flera grannar mellan två uppdateringar, därav rundan.
    // Tröskeln måste vara halva steget ett byte flyttar räkningen, höjd och
    // mellanrum tillsammans — annars kan läget efter ett byte ligga över
    // tröskeln åt andra hållet, och rundan byter fram och tillbaka för evigt.
    // Taket är en säkerhetslina: fler byten än gruppen har medlemmar kan
    // aldrig behövas, så en räknemiss kan på sin höjd lämna kortet snett —
    // inte frysa appen.
    let plats = dragGroup.current.indexOf(songId);
    for (let varv = 0; varv < dragGroup.current.length; varv++) {
      const kvar = rel - dragCommitted.current;
      const granne =
        kvar > 0 ? dragGroup.current[plats + 1] : dragGroup.current[plats - 1];
      const höjd = granne ? grannHöjd(granne) : 0;
      if (
        !granne ||
        höjd <= 0 ||
        Math.abs(kvar) <= (höjd + dragMellanrum.current) / 2
      ) {
        break;
      }
      const riktning: -1 | 1 = kvar > 0 ? 1 : -1;
      // Varje passerad granne känns, som när man drar appar på hemskärmen.
      haptik.val();
      // Grannen glider mjukt undan på telefonen. Webben saknar stödet och
      // flyttar direkt, som förut.
      if (Platform.OS === 'ios') {
        LayoutAnimation.configureNext(
          LayoutAnimation.create(150, 'easeInEaseOut', 'opacity'),
        );
      }
      moveSongInFolder(songId, riktning);
      const ny = [...dragGroup.current];
      [ny[plats], ny[plats + riktning]] = [ny[plats + riktning], ny[plats]];
      dragGroup.current = ny;
      dragCommitted.current += riktning * (höjd + dragMellanrum.current);
      plats += riktning;
    }
    setDragOffset(rel - dragCommitted.current);

    // Vilken mapp svävar fingret över? Zonerna mättes vid greppet, så det
    // rullade läggs till för att jämföra i samma koordinater. Bara byten
    // ritas om, annars skulle varje rörelse kosta en omritning i onödan.
    const zon = zonUnder(fingerMoveY.current + rullat);
    if (zon !== hoverRef.current) {
      hoverRef.current = zon;
      setHoverZone(zon);
    }
  };

  /**
   * Autoscroll under dragning: när fingret närmar sig skärmens kant rullar
   * listan åt det hållet, fortare ju närmare kanten fingret är. Utan den går
   * det inte att dra en låt till en mapp utanför skärmen, eftersom listans
   * egen rullning är avstängd medan ett kort hålls i.
   */
  const KANT = 130;
  const MAX_FART = 14;
  const autoScrolla = (songId: string) => {
    autoScrollFrame.current = requestAnimationFrame(() => {
      if (draggingRef.current !== songId) {
        return;
      }
      const y = fingerMoveY.current;
      const skärm = Dimensions.get('window').height;
      let fart = 0;
      if (y > 0 && y < KANT) {
        fart = (-MAX_FART * (KANT - y)) / KANT;
      } else if (y > skärm - KANT) {
        fart = (MAX_FART * (y - (skärm - KANT))) / KANT;
      }
      if (fart !== 0) {
        const max = Math.max(0, contentH.current - viewportH.current);
        const ny = Math.min(max, Math.max(0, scrollOffset.current + fart));
        if (ny !== scrollOffset.current) {
          scrollOffset.current = ny;
          scrollRef.current?.scrollTo({ y: ny, animated: false });
          uppdateraDrag(songId);
        }
      }
      autoScrolla(songId);
    });
  };

  /** Städar efter greppet, vare sig det släpptes eller togs ifrån oss. */
  const avslutaDrag = () => {
    if (autoScrollFrame.current !== null) {
      cancelAnimationFrame(autoScrollFrame.current);
      autoScrollFrame.current = null;
    }
    draggingRef.current = null;
    hoverRef.current = null;
    setHoverZone(null);
    setDraggingId(null);
    setDragOffset(0);
  };

  const dragResponderFor = (songId: string) => {
    const redan = responders.current.get(songId);
    if (redan) {
      return redan;
    }
    const responder = PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (event) => {
        // Kortet lyfts: en tydlig knäpp bekräftar att greppet tog tag.
        haptik.medel();
        const group = groupIds.current.get(songId) ?? [];
        // Mät hela gruppen nu: höjderna kan ha ändrats sedan sist, och de
        // behövs redan vid första rörelsen.
        group.forEach((id) =>
          cardRefs.current
            .get(id)
            ?.measureInWindow((_x, _y, _w, h) => heights.current.set(id, h)),
        );
        // Mät släppzonerna: var mapparna ligger på skärmen just nu.
        zoneBounds.current.clear();
        zoneRefs.current.forEach((vy, id) =>
          vy?.measureInWindow((_x, y, _w, h) =>
            zoneBounds.current.set(id, { top: y, bottom: y + h }),
          ),
        );
        // Mät alla kort, inte bara grannarna: släpps låten i en annan mapp
        // avgör målgruppens korts lägen var i den mappen den hamnar.
        cardTops.current.clear();
        cardRefs.current.forEach((vy, id) =>
          vy?.measureInWindow((_x, y, _w, h) =>
            cardTops.current.set(id, { top: y, height: h }),
          ),
        );
        dragGroup.current = group;
        dragCommitted.current = 0;
        // Mellanrummet mellan grannarna: mappkroppen packar tätare än ytan
        // utanför mapparna. Måtten kommer ur samma stilar som ritar listan.
        dragMellanrum.current =
          (groupFolder.current.get(songId) ?? null) !== null
            ? spacing.sm
            : spacing.md;
        dragScrollStart.current = scrollOffset.current;
        fingerDy.current = 0;
        fingerMoveY.current = event.nativeEvent.pageY;
        hoverRef.current = null;
        setHoverZone(null);
        setDragOffset(0);
        setDraggingId(songId);
        draggingRef.current = songId;
        autoScrolla(songId);
      },
      onPanResponderMove: (_event, gesture) => {
        fingerDy.current = gesture.dy;
        fingerMoveY.current = gesture.moveY;
        uppdateraDrag(songId);
      },
      onPanResponderRelease: () => {
        // Släpp över en annan mapp flyttar låten dit — till platsen där den
        // släpptes, inte överst. Samma mapp betyder att dragningen bara
        // ordnade om, och då är den redan gjord.
        const zon = hoverRef.current;
        if (zon !== null) {
          const mål = zon === LÖST ? null : zon;
          const nuvarande = groupFolder.current.get(songId) ?? null;
          if (mål !== nuvarande) {
            // Fingrets läge i greppets koordinater, jämfört med målgruppens
            // kort så som de låg då: platsen är antalet kort vars mittlinje
            // fingret passerat.
            const rullat = scrollOffset.current - dragScrollStart.current;
            const fingerY = fingerMoveY.current + rullat;
            const medlem = [...groupFolder.current.entries()].find(
              ([id, mapp]) => id !== songId && (mapp ?? null) === mål,
            );
            const målGrupp = medlem
              ? (groupIds.current.get(medlem[0]) ?? [])
              : [];
            const mätbara = målGrupp.filter(
              (id) => id !== songId && cardTops.current.has(id),
            );
            // En hopfälld mapp har inga kort att jämföra med. Då finns ingen
            // plats att sikta på, och låten läggs sist i stället för överst.
            const plats =
              mätbara.length === 0
                ? undefined
                : mätbara.filter((id) => {
                    const mått = cardTops.current.get(id)!;
                    return mått.top + mått.height / 2 < fingerY;
                  }).length;
            moveSongToFolder(songId, mål, plats);
          }
        }
        avslutaDrag();
      },
      onPanResponderTerminate: () => {
        avslutaDrag();
      },
    });
    responders.current.set(songId, responder);
    return responder;
  };
  /**
   * Svep åt vänster på ett kort: kortet glider åt sidan och avslöjar «Byt
   * namn» och «Ta bort» — som i iOS egna listor. Ett kort i taget kan stå
   * öppet; ett tryck var som helst på kortet stänger det igen.
   */
  const SVEPBREDD = 88;
  const [swipedId, setSwipedId] = useState<string | null>(null);
  const swipedRef = useRef<string | null>(null);
  /** Kortet som sveps just nu och hur långt det har glidit. */
  const [sveparId, setSveparId] = useState<string | null>(null);
  const [svepDx, setSvepDx] = useState(0);
  const svepBas = useRef(0);
  /** Läget i refform: släppet läser det utan att bero på en omritning. */
  const svepDxRef = useRef(0);
  /** Fingrets väg, odämpad — den avgör om svepet räknas som fullbordat. */
  const svepRåRef = useRef(0);
  /** Sant medan kortet är draget förbi punkten där släppet räcker. */
  const fullsvepNådd = useRef(false);
  /** Vad ett fullsvep gör, per rad. Uppdateras vid varje utritning. */
  const fullsvepHandlingar = useRef(new Map<string, (() => void) | undefined>());
  const svepResponders = useRef(
    new Map<string, ReturnType<typeof PanResponder.create>>(),
  );

  const stängSvep = () => {
    swipedRef.current = null;
    setSwipedId(null);
  };

  /** Håller refen i takt med läget, så att släppet ser samma tal som bilden. */
  const sättSvepDx = (dx: number) => {
    svepDxRef.current = dx;
    setSvepDx(dx);
  };

  /**
   * Hur långt fingret måste vandra för att släppet självt ska räknas som ett
   * beslut. Samma vana som i iOS Mail: ett långt svep behöver inget tryck på
   * knappen efteråt.
   *
   * Måttet tas på fingret och inte på kortet: kortet bromsas in bortom
   * knappens bredd, och mot det dämpade läget hade tröskeln krävt ett drag
   * längre än telefonen är bred.
   */
  const FULLSVEP = 200;

  const svepResponderFor = (
    songId: string,
    /** Anropas när svepet dragits hela vägen och släpps. */
    påFullsvep?: () => void,
  ) => {
    // Verkan läses ur en ref: respondern skapas en gång, men vad raden gör
    // kan ändras mellan utritningarna.
    fullsvepHandlingar.current.set(songId, påFullsvep);
    const redan = svepResponders.current.get(songId);
    if (redan) {
      return redan;
    }
    const responder = PanResponder.create({
      // Bara tydligt vågräta rörelser tas: lodräta tillhör listans rullning
      // och stillastående tryck tillhör kortets knappar.
      onMoveShouldSetPanResponder: (_event, gesture) =>
        Math.abs(gesture.dx) > 10 &&
        Math.abs(gesture.dx) > Math.abs(gesture.dy) * 1.2,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => {
        svepBas.current = swipedRef.current === songId ? -SVEPBREDD : 0;
        sättSvepDx(svepBas.current);
        setSveparId(songId);
        // Ett annat öppet kort stängs så fort ett nytt grepp tas.
        if (swipedRef.current !== null && swipedRef.current !== songId) {
          stängSvep();
        }
      },
      onPanResponderMove: (_event, gesture) => {
        // Bortom knappens bredd går det trögare, men det går: motståndet
        // säger att man är på väg mot något mer än att bara öppna raden.
        const rå = svepBas.current + gesture.dx;
        svepRåRef.current = rå;
        const dx =
          rå < -SVEPBREDD
            ? -SVEPBREDD - (Math.abs(rå) - SVEPBREDD) * 0.55
            : Math.min(0, rå);
        // En knäpp när fingret passerar punkten där släppet räcker.
        if (rå <= -FULLSVEP && !fullsvepNådd.current) {
          fullsvepNådd.current = true;
          haptik.medel();
        } else if (rå > -FULLSVEP) {
          fullsvepNådd.current = false;
        }
        sättSvepDx(Math.max(dx, -SVEPBREDD - 90));
      },
      onPanResponderRelease: () => {
        const rå = svepRåRef.current;
        const dx = svepDxRef.current;
        fullsvepNådd.current = false;
        setSveparId(null);
        if (rå <= -FULLSVEP) {
          // Hela vägen: svepet självt är beslutet.
          stängSvep();
          sättSvepDx(0);
          fullsvepHandlingar.current.get(songId)?.();
          return;
        }
        if (dx < -SVEPBREDD / 2) {
          swipedRef.current = songId;
          setSwipedId(songId);
        } else if (swipedRef.current === songId) {
          stängSvep();
        }
      },
      onPanResponderTerminate: () => {
        fullsvepNådd.current = false;
        setSveparId(null);
      },
    });
    svepResponders.current.set(songId, responder);
    return responder;
  };

  const [editingFolderId, setEditingFolderId] = useState<string | null>(null);
  const [draftFolderName, setDraftFolderName] = useState('');

  const searching = filter.trim().length > 0;
  const matches = useMemo(() => searchSongs(songs, filter), [songs, filter]);
  const loose = matches.filter((song) => song.folderId === null);

  // Halvfärdiga redigeringar stängs när låset slår till, annars står en
  // öppen namnruta kvar och går att skriva i fast läget är låst.
  useEffect(() => {
    if (locked) {
      setDialog(null);
      setEditingFolderId(null);
      stängSvep();
    }
  }, [locked]);

  /**
   * Konsertläget lägger den valda låten mitt på skärmen.
   *
   * Körledaren behöver se nästa låt under den som sjungs just nu. Utan
   * rullningen kan den valda hamna var som helst — längst ner i rutan med bara
   * tomhet under sig, eller strax ovanför kanten.
   *
   * Måttet tas mot rullningens innehållsvy och inte mot skärmen: då är det
   * redan ett innehållsläge, och behöver inte räknas om med ett rullningsläge
   * som hinner ändras medan mätningen görs.
   */
  const centreraValdLåt = () => {
    const id = currentSong?.id;
    const kort = id ? cardRefs.current.get(id) : null;
    /** Innehållsvyn saknas i typerna men finns i både appen och webben. */
    const innehåll = (
      scrollRef.current as unknown as {
        getInnerViewRef?: () => unknown;
      } | null
    )?.getInnerViewRef?.();
    if (!kort || !innehåll) {
      return;
    }
    kort.measureLayout(
      innehåll as never,
      (_x, y, _bredd, höjd) => {
        // Ryms kortet inte i rutan går det inte att centrera. Då läggs
        // överkanten överst i stället, så att åtminstone rubriken syns.
        const luft = Math.max(0, (viewportH.current - höjd) / 2);
        const botten = Math.max(0, contentH.current - viewportH.current);
        scrollRef.current?.scrollTo({
          y: Math.min(Math.max(0, y - luft), botten),
          animated: true,
        });
      },
      () => {},
    );
  };

  /** Upplåsningsrutan sist i listan, att mäta och rulla fram. */
  const upplåsningsRef = useRef<View | null>(null);
  /** Rutans läge i innehållet, från dess eget onLayout — billigare än att mäta om vid varje rullning. */
  const upplåsningsLayout = useRef<{ y: number; höjd: number } | null>(null);
  /** Senast anmälda synlighet, så att skalet inte får samma besked två gånger i rad. */
  const upplåsningSynligFöreg = useRef(false);

  /**
   * Anmäler om upplåsningsrutan syns just nu, så att skalets flytande
   * draglås kan fällas undan när listans egen ruta redan är framme — annars
   * kan körledaren se två likadana reglage samtidigt om det flytande redan
   * stod framme när rutan rullades in.
   */
  const rapporteraUpplåsningSynlighet = () => {
    if (!locked || !onUnlockRowVisibilityChange) {
      return;
    }
    const layout = upplåsningsLayout.current;
    if (!layout) {
      return;
    }
    const topp = scrollOffset.current;
    const botten = topp + viewportH.current;
    const synlig = layout.y < botten && layout.y + layout.höjd > topp;
    if (synlig !== upplåsningSynligFöreg.current) {
      upplåsningSynligFöreg.current = synlig;
      onUnlockRowVisibilityChange(synlig);
    }
  };

  /**
   * Låset uppe i hörnet ska inte trolla fram ett andra draglås när det första
   * redan tittar fram nedanför — då står två likadana reglage på skärmen och
   * körledaren måste välja mellan dem. Syns rutan på minsta vis rullas den
   * i stället fram i sin helhet, och den vägen ut är den enda som behövs.
   */
  const visaUpplåsning = (annars: () => void) => {
    const ruta = upplåsningsRef.current;
    if (!ruta) {
      annars();
      return;
    }
    // Skärmläget räcker: rutan är sist i listan, så «hela rutan fram» är
    // detsamma som listans slut. Då behövs varken innehållets höjd eller
    // rullningsvyns egen — två mått som visat sig gå att lita på först efter
    // att något annat råkat mäta om dem.
    ruta.measureInWindow((_x, y, _bredd, höjd) => {
      if (y >= fönsterhöjd || y + höjd <= 0) {
        annars();
        return;
      }
      scrollRef.current?.scrollToEnd({ animated: true });
    });
  };

  useImperativeHandle(ref, () => ({ visaUpplåsning }));

  /**
   * Centreringen görs om vid varje låtbyte — ett tryck på ett kort utanför
   * konsertläget också, inte bara i det, och när låset slår till med en låt
   * redan vald. Samma rullning i båda lägena, så att det uppfällda kortet
   * aldrig hamnar gömt bortom kanten.
   *
   * Väntan: samma tryck fäller också upp kortet, och på iOS växer det med en
   * animering på 220 ms. Mäts kortet innan den är klar centreras den gamla,
   * lägre höjden — och låten hamnar för långt ner.
   */
  useEffect(() => {
    if (!currentSong) {
      return;
    }
    const väntan = setTimeout(
      centreraValdLåt,
      Platform.OS === 'ios' ? 260 : 60,
    );
    return () => clearTimeout(väntan);
  }, [locked, currentSong?.id]);

  /**
   * Raderingsfrågan i Apples egen stil: en riktig varningsdialog med rött
   * borttagningsval. På telefonen är det systemets dialog; webben saknar den
   * och får en likadant formad ruta över en tonad skärm.
   */
  const bekräftaRadering = (song: Song) => {
    if (Platform.OS === 'web') {
      setDialog({
        titel: T.lista.taBortLåt(song.title),
        text: T.lista.låtenFörsvinner,
        knappar: [
          { label: T.lista.avbryt, variant: 'ghost' },
          {
            label: T.lista.taBort,
            variant: 'danger',
            onPress: () => deleteSong(song.id),
          },
        ],
      });
      return;
    }
    Alert.alert(T.lista.taBortLåt(song.title), T.lista.låtenFörsvinner, [
      { text: T.lista.avbryt, style: 'cancel' },
      {
        text: T.lista.taBort,
        style: 'destructive',
        onPress: () => deleteSong(song.id),
      },
    ]);
  };

  /**
   * Mappfrågan i samma stil, men med två vägar: låtarna kan följa med i
   * fallet eller läggas utanför mappen. Båda sägs rent ut — det värsta vore
   * en körledare som trodde sig tömma en mapp och raderade repertoaren.
   */
  const bekräftaMappRadering = (mapp: Folder, antal: number) => {
    const titel = T.lista.taBortMapp(mapp.name);
    const text = T.lista.mappenInnehåller(antal);
    if (Platform.OS === 'web') {
      setDialog({
        titel,
        text,
        knappar: [
          { label: T.lista.avbryt, variant: 'ghost' },
          {
            label: T.lista.läggUtanför,
            onPress: () => deleteFolder(mapp.id),
          },
          {
            label: T.lista.taBortAlla,
            variant: 'danger',
            onPress: () => deleteFolderAndSongs(mapp.id),
          },
        ],
      });
      return;
    }
    Alert.alert(titel, text, [
      { text: T.lista.avbryt, style: 'cancel' },
      {
        text: T.lista.läggUtanför,
        onPress: () => deleteFolder(mapp.id),
      },
      {
        text: T.lista.taBortAlla,
        style: 'destructive',
        onPress: () => deleteFolderAndSongs(mapp.id),
      },
    ]);
  };

  const toggleFolder = (id: string) => {
    // Mappen fälls upp och ihop mjukt på telefonen.
    if (Platform.OS === 'ios') {
      LayoutAnimation.configureNext(
        LayoutAnimation.create(220, 'easeInEaseOut', 'opacity'),
      );
    }
    setCollapsed((current) =>
      current.includes(id) ? current.filter((x) => x !== id) : [...current, id],
    );
  };

  /**
   * @param grupp låtarna i samma mapp, i visad ordning. Dragningen behöver
   *              känna sina grannar för att veta vad den byter plats med.
   */
  const renderSong = (song: Song, grupp: Song[] = []) => {
    const isCurrent = currentSong?.id === song.id;
    const isPlayingTempo = isCurrent && metronomeRunning;
    const isExpanded = expandedId === song.id;

    /**
     * I knappraden delar tempot bredden med tongivningen. Uppe i rubriken
     * ska det bara ta sin egen plats, så att taktvisaren får resten.
     */
    const tempoKnapp = (style: ViewStyle) => (
      /* Etiketten säger vad trycket gör. Ikonen som stod här förut ersatte
         texten helt — knappen blev en stum symbol mitt under spelningen. */
      <Button
        label={isPlayingTempo ? '■ Stoppa' : '▶ Tempo'}
        variant="primary"
        onPress={() =>
          isPlayingTempo ? stopMetronome() : void playSongTempo(song)
        }
        style={style}
      />
    );

    /**
     * Uppfälld låt visar takten även när den är tyst: bilden går på egen
     * klocka tills ljudet slås på, och låser sig då vid de hörda klicken.
     *
     * @param lyft sant när visaren står i knappraden och ska sticka upp
     *             bredvid rubriken. Bredvid klaviaturen har den egen plats
     *             och ska ligga kvar i flödet — annars kryper den upp över
     *             raden ovanför.
     */
    const taktvisare = (lyft: boolean) => (
      /**
       * 30 % mindre än i spelvyn, och upplyft: skalan ritar visaren i 70 %
       * storlek, omslaget krymper platsen i samma mån, och minusmarginalen
       * låter den sticka upp ovanför knappraden — i x-led står den kvar
       * över tempoknappen, i y-led hamnar den till höger om rubriken.
       */
      <View style={lyft ? styles.taktvisareLyft : styles.taktvisareFritt}>
        <View style={styles.taktvisareSkala}>
          <MetronomeVisual
            style={settings.metronomeVisual}
            running={isExpanded || isPlayingTempo}
            bpm={song.bpm}
            // Bara den låt som faktiskt hörs följer klicken. De andra ritar
            // takten på egen klocka och behöver inte veta något om pulsen.
            följerPulsen={isPlayingTempo}
            silent={!isPlayingTempo}
            // 80 % bredare än standardstrecket: spalten är smal och bollen
            // behöver något att landa på i ögats mening.
            groundWidth="88%"
          />
        </View>
      </View>
    );

    /** Pennan på papperet — Apples redigeringssymbol — öppnar spelvyn. */
    const ändraKnapp = (
      <Pressable
        onPress={() => {
          loadSong(song.id);
          onOpenPlay();
        }}
        hitSlop={10}
        style={styles.editCorner}
      >
        <PencilIcon color={t.textMuted} />
      </Pressable>
    );

    const { från: klaviaturFrån, till: klaviaturTill } = klaviaturSpann(
      song.tones,
    );

    const klaviatur =
      song.tones.length > 0 ? (
        <Keyboard
          fromMidi={klaviaturFrån}
          toMidi={klaviaturTill}
          tuning={{
            system: song.tuningSystem,
            tonicPitchClass: song.tonicPitchClass,
            a4: settings.a4,
          }}
          labels={{
            system: settings.labelSystem,
            naming: settings.naming,
            reference: settings.labelReference,
            tonicPitchClass: song.tonicPitchClass,
          }}
          showLabels={settings.showNoteNames}
          // Grundtonen färgas inte här. Den är en av låtens toner, och med
          // grön grundton mitt bland de gula såg de fyra tonerna olika ut
          // fast de är samma sorts ton. Vilken grundtonen är står i raden
          // ovanför klaviaturen.
          markTonic={false}
          selectedTones={song.tones}
          selectMode={false}
          playableTones={song.tones}
          onSetTonic={() => {}}
          onToggleTone={() => {}}
          // Kortets fulla bredd, även när tonspannet bara är några tangenter.
          fillWidth
        />
      ) : (
        <Text style={styles.help}>
          {T.lista.ingaTonerAttSpela}
        </Text>
      );

    const isDragging = draggingId === song.id;
    // Dragningen ordnar om inom gruppen och flyttar mellan mappar. Den senare
    // är meningsfull även för en ensam låt, så länge det finns en mapp att dra
    // till. I konsertläget går ingetdera.
    const kanDras = !locked && (grupp.length > 1 || folders.length > 0);
    // Grannarna läses ur refen när greppet tas, så att respondern slipper
    // skapas om varje gång listan ritas.
    groupIds.current.set(song.id, grupp.map((s) => s.id));
    groupFolder.current.set(song.id, song.folderId);

    const underrubriker = (
      <>
        <Text style={styles.meta}>
          {song.bpm} {T.lista.slagPerMinut} · {song.beatsPerBar}/4 ·{' '}
          {song.tuningSystem === 'just'
            ? T.lista.renGrundton(noteName(song.tonicPitchClass, settings.naming))
            : T.lista.tempererad}
        </Text>
        {song.tones.length > 0 ? (
          <Text style={styles.tones}>
            {T.lista.toner}{' '}
            {song.tones
              .map((midi) => noteNameWithOctave(midi, settings.naming))
              .join('  ')}
          </Text>
        ) : (
          <Text style={styles.tonesEmpty}>{T.lista.ingaSparadeToner}</Text>
        )}
      </>
    );

    // Uppfälld i liggande läge tar klaviaturen över precis den vågräta
    // rörelsen svepet lyssnar på — utan spärren drog en rullning genom
    // tonerna fram raderingsknappen på köpet.
    const kanSvepas = !locked && !(liggande && isExpanded);
    const svepX =
      sveparId === song.id ? svepDx : swipedId === song.id ? -SVEPBREDD : 0;

    return (
      /**
       * Höjden mäts på omslaget och inte på kortet: react-native-webs Pressable
       * skickar inte vidare onLayout, och kortet är en Pressable så fort det
       * går att trycka på. Utan måttet vet dragningen inte när fingret passerat
       * en granne.
       */
      <View
        key={song.id}
        ref={(el) => {
          cardRefs.current.set(song.id, el);
        }}
        // Det dragna kortet svävar över grannarna det passerar — utan lyftet
        // gled det in under kort som ligger senare i listan.
        style={[styles.swipeWrap, isDragging ? styles.swipeWrapDragging : null]}
      >
      {/* Åtgärden ligger bakom kortet och syns när det glider åt sidan.
          Namn byts i redigeringsvyn, så svepet rymmer bara borttagningen:
          en rund soptunna som sakta växer sig fullstor ju längre man drar. */}
      {kanSvepas && (sveparId === song.id || svepX !== 0) ? (
        <View style={styles.swipeActions}>
          <Pressable
            style={[
              styles.swipeDelete,
              {
                transform: [
                  { scale: 0.3 + 0.7 * Math.min(1, -svepX / SVEPBREDD) },
                ],
              },
            ]}
            onPress={() => {
              stängSvep();
              bekräftaRadering(song);
            }}
          >
            <TrashIcon color={t.onAccent} />
          </Pressable>
        </View>
      ) : null}
      <View
        style={svepX !== 0 ? { transform: [{ translateX: svepX }] } : undefined}
        {...(kanSvepas
          ? svepResponderFor(song.id, () => bekräftaRadering(song)).panHandlers
          : {})}
      >
      <Card
        // Den valda låten får accentramen — samma ram som när metronomen går.
        // Den dragna lyfts ur listan så att man ser vad man håller i.
        style={[
          isCurrent ? styles.currentCard : undefined,
          isDragging
            ? {
                ...styles.draggingCard,
                transform: [{ translateY: dragOffset }, { scale: 1.02 }],
              }
            : undefined,
        ].reduce((a, b) => ({ ...a, ...b }), {})}
        // Ett tryck var som helst i rutan väljer låten och fäller upp pianot.
        // Trycket fäller aldrig ihop igen — den uppfällda rutan är full av
        // knappar och tangenter, och ett tryck bredvid dem skulle rycka undan
        // det man siktade på. Rutan stängs först när en annan låt väljs.
        // Står ett kort öppet efter ett svep stänger trycket bara det.
        onPress={() => {
          if (swipedRef.current !== null) {
            stängSvep();
            return;
          }
          // Kortet fälls upp mjukt på telefonen, som iOS egna listor.
          if (Platform.OS === 'ios' && expandedId !== song.id) {
            LayoutAnimation.configureNext(
              LayoutAnimation.create(220, 'easeInEaseOut', 'opacity'),
            );
          }
          loadSong(song.id);
          setExpandedId(song.id);
        }}
      >
        {/*
          * Rubriken och underrubrikerna ligger överst på hela bredden, i
          * båda lägena. Uppfälld följer taktvisaren på raden under;
          * hopfälld står den lilla taktvisaren i rubrikraden.
          */}
        {(
          <View>
            <View style={styles.titleRow}>
              {kanDras ? (
                <View
                  style={[styles.grip, WEB_DRAG_STYLE]}
                  {...dragResponderFor(song.id).panHandlers}
                >
                  <GripIcon color={isDragging ? t.accent : t.textMuted} />
                </View>
              ) : null}
              {/* Uppfälld visar den stora taktvisaren i stället — då säger
                  den lilla ingenting nytt. */}
              {isExpanded ? null : (
                <MiniMetronome
                  bpm={song.bpm}
                  color={isPlayingTempo ? t.accent : t.textMuted}
                  följerPulsen={isPlayingTempo}
                />
              )}
              <Text style={styles.title} numberOfLines={2}>
                {song.title}
              </Text>
              {/* Pennan uppe i högra hörnet öppnar redigeringen — Apples
                  egen symbol i stället för en Ändra-knapp. */}
              {locked ? null : ändraKnapp}
            </View>
            {underrubriker}
          </View>
        )}

        {/* Samma tre knappar i båda lägena. Uppfälld står taktvisaren rakt
            ovanför tempoknappen — de hör ihop: knappen sätter igång det
            visaren visar. Raden bottenjusteras så att knapparna ligger i
            linje fast tempospalten är högre. */}
        <View
          style={[
            styles.quickRow,
            isExpanded ? styles.quickRowExpanded : undefined,
          ]}
        >
          {/* En ensam ton har varken ackord eller ordning — bara sig själv,
              och behöver därför bara en knapp. */}
          {/* Knapparna väljer också låten, som ett tryck på kortet: den man
              just hörde är den man menar, och tempoknappen gör redan så. */}
          {song.tones.length > 1 ? (
            <>
              <Button
                label={'♪ ' + T.spel.ackord}
                variant="pure"
                onPress={() => {
                  loadSong(song.id);
                  playTones('chord', song);
                }}
                style={styles.quickButton}
              />
              <Button
                label="♪ ⇢"
                onPress={() => {
                  loadSong(song.id);
                  playTones('chosen', song);
                }}
                style={styles.quickButton}
              />
            </>
          ) : (
            <Button
              label={
                song.tones.length === 1
                  ? `♪ ${noteNameWithOctave(song.tones[0], settings.naming)}`
                  : T.lista.ingaToner
              }
              variant="pure"
              disabled={song.tones.length === 0}
              onPress={() => {
                loadSong(song.id);
                playTones('chord', song);
              }}
              style={styles.quickButton}
            />
          )}
          {/* Tempot sist i raden: tongivningen hör ihop och ska stå samlad,
              och metronomen är det enda som fortsätter låta efter trycket.
              Ligger skärmen ner i konsertläget delar tempoknappen rad med de
              andra två, precis som i det hopfällda kortet, och taktvisaren
              flyttar ensam ner bredvid klaviaturen. */}
          {!isExpanded || liggandeKonsert ? (
            tempoKnapp(styles.quickButton)
          ) : (
            <View style={styles.tempoColumn}>
              <View style={styles.headerMetronome}>{taktvisare(true)}</View>
              {tempoKnapp(styles.tempoColumnButton)}
            </View>
          )}
        </View>

        {/* Uppfällt kort: ett piano där bara låtens toner går att spela, i
            låtens egen stämning. Ren uppspelning — inget går att ändra
            härifrån. Med plats står taktvisaren till höger om klaviaturen. */}
        {isExpanded ? (
          liggandeKonsert ? (
            <View style={[styles.liggandeRad, styles.liggandeRadCompact]}>
              <View style={styles.liggandeKlaviatur}>{klaviatur}</View>
              {/* Taktvisaren står rakt under tempoknappen — de hör ihop:
                  knappen sätter igång det visaren visar. */}
              <View style={styles.liggandeTaktvisare}>{taktvisare(false)}</View>
            </View>
          ) : (
            klaviatur
          )
        ) : null}

        {/* Ta bort nås med ett svep åt vänster på kortet, som i iOS egna
            listor — frågan ställs i varningsdialogen. Flytt sker genom att
            dra kortet i greppet och redigeringen bakom pennan i hörnet. */}
      </Card>
      </View>
      </View>
    );
  };

  return (
    <ScrollView
      ref={scrollRef}
      style={styles.screen}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
      // Tangentbordet åker ner när man börjar rulla, som i iOS egna listor.
      keyboardDismissMode="on-drag"
      scrollEventThrottle={16}
      // Medan ett kort hålls i får listan inte panorera med fingret — det
      // drog innehållet åt fel håll under kortet. Rullning under dragning
      // sköts i stället av autoscrollen vid skärmkanterna. På webben behövs
      // spärren inte — greppet stänger av sidscrollen med touchAction — och
      // en försvinnande rullningslist får hela skärmen att hoppa i sidled.
      scrollEnabled={Platform.OS === 'web' || draggingId === null}
      // Ingen rullningslist på telefonen: den behövs inte och stör bilden.
      showsVerticalScrollIndicator={Platform.OS === 'web'}
      onScroll={(e) => {
        scrollOffset.current = e.nativeEvent.contentOffset.y;
        rapporteraUpplåsningSynlighet();
      }}
      onLayout={(e) => {
        viewportH.current = e.nativeEvent.layout.height;
        rapporteraUpplåsningSynlighet();
      }}
      onContentSizeChange={(_w, h) => {
        contentH.current = h;
        rapporteraUpplåsningSynlighet();
      }}
    >
      <VolumeNotice />

      {locked ? (
        <Card>
          <Text style={styles.help}>
            {T.lista.låstText}
          </Text>
        </Card>
      ) : null}

      {songs.length > 0 ? (
        <Sökruta
          onSök={setFilter}
          style={styles.search}
          placeholderColor={t.textMuted}
          // På telefonen börjar listan nedrullad förbi sökrutan, som i iOS
          // egna listor: den dras fram med ett neddrag när den behövs.
          onLayout={(e) => {
            if (Platform.OS !== 'ios' || sökGömd.current) {
              return;
            }
            sökGömd.current = true;
            const höjd = e.nativeEvent.layout.height + spacing.md;
            scrollRef.current?.scrollTo({ y: höjd, animated: false });
          }}
        />
      ) : null}

      {searching ? (
        <Text style={styles.searchInfo}>
          {matches.length === 0
            ? T.lista.ingenTräff(filter.trim())
            : T.lista.träffar(matches.length, filter.trim())}
        </Text>
      ) : null}

      {songs.length === 0 ? (
        <Card>
          <Text style={styles.help}>
            {T.lista.ingaLåtarÄn}
          </Text>
        </Card>
      ) : null}

      {folders.map((folder) => {
        const inFolder = matches.filter((song) => song.folderId === folder.id);
        // Under sökning fälls mappar med träffar upp, annars göms svaret.
        const open = searching ? inFolder.length > 0 : !collapsed.includes(folder.id);
        const isEditingFolder = editingFolderId === folder.id;

        if (searching && inFolder.length === 0) {
          return null;
        }

        // Svepets läge för mappens rubrikrad — samma maskineri som låtarna.
        const mappSvepX =
          sveparId === folder.id
            ? svepDx
            : swipedId === folder.id
              ? -SVEPBREDD
              : 0;
        // Antalet räknas på hela biblioteket, inte på sökträffarna: varningen
        // skall tala om vad mappen faktiskt rymmer.
        const antalIMappen = songs.filter(
          (s) => s.folderId === folder.id,
        ).length;

        return (
          /* Mappen är också en släppzon: drar man en låt hit hamnar den i
             mappen. Ramen lyser upp medan fingret svävar över. */
          <View
            key={folder.id}
            ref={(el) => {
              zoneRefs.current.set(folder.id, el);
            }}
            style={[
              styles.folder,
              hoverZone === folder.id ? styles.folderHover : undefined,
            ]}
          >
            {/* Rubrikraden sveps åt vänster för att ta bort mappen, precis
                som låtkorten: en rund soptunna växer fram bakom raden. */}
            <View style={styles.swipeWrap}>
              {!locked && (sveparId === folder.id || mappSvepX !== 0) ? (
                <View style={styles.swipeActions}>
                  <Pressable
                    style={[
                      styles.swipeDelete,
                      styles.swipeDeleteFolder,
                      {
                        transform: [
                          {
                            scale:
                              0.3 + 0.7 * Math.min(1, -mappSvepX / SVEPBREDD),
                          },
                        ],
                      },
                    ]}
                    onPress={() => {
                      stängSvep();
                      // En tom mapp försvinner direkt. Innehåller den låtar
                      // ställs varningsfrågan med de två vägarna.
                      if (antalIMappen === 0) {
                        deleteFolder(folder.id);
                      } else {
                        bekräftaMappRadering(folder, antalIMappen);
                      }
                    }}
                  >
                    <TrashIcon color={t.onAccent} />
                  </Pressable>
                </View>
              ) : null}
              <View
                style={
                  mappSvepX !== 0
                    ? { transform: [{ translateX: mappSvepX }] }
                    : undefined
                }
                {...(locked
                  ? {}
                  : svepResponderFor(folder.id, () => {
                      if (antalIMappen === 0) {
                        deleteFolder(folder.id);
                      } else {
                        bekräftaMappRadering(folder, antalIMappen);
                      }
                    }).panHandlers)}
              >
                {isEditingFolder ? (
                  <View style={styles.editRow}>
                    <TextInput
                      value={draftFolderName}
                      onChangeText={setDraftFolderName}
                      maxLength={MAX_MAPPNAMN}
                      style={[styles.input, styles.editInput]}
                      autoFocus
                      returnKeyType="done"
                      onSubmitEditing={() => {
                        renameFolder(folder.id, draftFolderName);
                        setEditingFolderId(null);
                      }}
                    />
                    <Button
                      label={T.lista.klart}
                      variant="primary"
                      onPress={() => {
                        renameFolder(folder.id, draftFolderName);
                        setEditingFolderId(null);
                      }}
                    />
                  </View>
                ) : (
                  <Pressable
                    onPress={() => {
                      if (swipedRef.current !== null) {
                        stängSvep();
                        return;
                      }
                      toggleFolder(folder.id);
                    }}
                    style={styles.folderHeader}
                  >
                    <Text style={styles.folderName}>
                      {open ? '▾' : '▸'}  {folder.name}
                    </Text>
                    <Text style={styles.folderCount}>
                      {T.lista.antalLåtar(inFolder.length)}
                    </Text>
                    {/* Pennan byter namn — samma symbol som på låtkorten. */}
                    {locked ? null : (
                      <Pressable
                        onPress={() => {
                          setEditingFolderId(folder.id);
                          setDraftFolderName(folder.name);
                        }}
                        hitSlop={10}
                        style={styles.editCorner}
                      >
                        <PencilIcon color={t.textMuted} />
                      </Pressable>
                    )}
                  </Pressable>
                )}
              </View>
            </View>

            {open ? (
              <View style={styles.folderBody}>
                {inFolder.length === 0 ? (
                  <Text style={styles.help}>
                    {T.lista.tomMapp}
                  </Text>
                ) : (
                  inFolder.map((song) => renderSong(song, inFolder))
                )}
              </View>
            ) : null}
          </View>
        );
      })}

      {loose.length > 0 || (!searching && folders.length > 0) ? (
        <SectionTitle>
          {folders.length > 0 ? T.lista.utanförMappar(loose.length) : T.lista.sparadeLåtar(loose.length)}
        </SectionTitle>
      ) : null}

      {/* Området utanför mapparna är också en släppzon: drar man en låt hit
          lämnar den sin mapp. */}
      <View
        ref={(el) => {
          zoneRefs.current.set(LÖST, el);
        }}
        style={[
          styles.looseZone,
          hoverZone === LÖST ? styles.folderHover : undefined,
        ]}
      >
        {loose.map((song) => renderSong(song, loose))}
        {/* I låst läge går det inte att dra något — då är tipset bara brus. */}
        {loose.length === 0 && folders.length > 0 && !locked ? (
          <Text style={styles.help}>
            {T.lista.allaLåtarIMappar}
          </Text>
        ) : null}
      </View>

      {/* Mappskapandet ligger under låtarna: det används sällan och ska inte
          stå i vägen för listan man faktiskt kom för. Göms i låst läge. */}
      {locked ? null : (
        <Card>
          <SectionTitle>{T.lista.nyMapp}</SectionTitle>
          <View style={styles.editRow}>
            <TextInput
              value={newFolderName}
              onChangeText={setNewFolderName}
              maxLength={MAX_MAPPNAMN}
              placeholder={T.lista.namnPåMappen}
              placeholderTextColor={t.textMuted}
              style={[styles.input, styles.editInput]}
              returnKeyType="done"
              onSubmitEditing={skapaMapp}
            />
            <Button
              label={T.lista.skapa}
              disabled={!newFolderName.trim()}
              onPress={skapaMapp}
            />
          </View>
        </Card>
      )}

      {/* Spellistor från ChoirAdmin blir mappar, så knappen står intill
          mappskapandet. Göms i låst läge, som allt annat som ändrar. */}
      {locked ? null : <ChoirAdminHämtning />}

      {/* Varningsdialogen på webben: Apples form — tonad skärm bakom och
          rutan i mitten med det röda valet sist. Telefonen använder
          systemets egen dialog och sätter aldrig det här tillståndet. */}
      {dialog ? (
        <Modal
          transparent
          animationType="fade"
          visible
          onRequestClose={() => setDialog(null)}
        >
          <View style={styles.alertScrim}>
            <View style={styles.alertBox}>
              <Text style={styles.alertTitle}>{dialog.titel}</Text>
              <Text style={styles.alertText}>{dialog.text}</Text>
              <View style={styles.alertButtons}>
                {dialog.knappar.map((knapp) => (
                  <Button
                    key={knapp.label}
                    label={knapp.label}
                    variant={knapp.variant}
                    onPress={() => {
                      setDialog(null);
                      knapp.onPress?.();
                    }}
                  />
                ))}
              </View>
            </View>
          </View>
        </Modal>
      ) : null}

      {/* Samma draggest åt båda hållen: in i konsertläget och ut ur det.
          Upplåsningen står alltid kvar sist i listan, även när den flytande
          raden längst ner är undanfälld — rullar man till slutet ska vägen ut
          finnas där, utan att man behöver veta om låset uppe i hörnet. */}
      {locked ? (
        /* Omslaget bär måttet: Card skickar inte vidare någon ref, och utan
           den vet låset i hörnet inte var rutan står. */
        <View
          ref={upplåsningsRef}
          onLayout={(e) => {
            const { y, height } = e.nativeEvent.layout;
            upplåsningsLayout.current = { y, höjd: height };
            rapporteraUpplåsningSynlighet();
          }}
        >
          <Card>
            <SectionTitle>{T.lista.konsertläge}</SectionTitle>
            <View style={styles.lockRow}>
              <SlideToConfirm
                hint={T.skal.låsUpp}
                onConfirm={onUnlock ?? (() => {})}
              />
            </View>
          </Card>
        </View>
      ) : songs.length > 0 ? (
        <Card>
          <SectionTitle>{T.lista.konsertläge}</SectionTitle>
          <Text style={styles.help}>{T.lista.konsertlägeText}</Text>
          <View style={styles.lockRow}>
            <SlideToConfirm
              hint={T.lista.draFörAttLåsa}
              onConfirm={onLock ?? (() => {})}
            />
          </View>
        </Card>
      ) : null}
    </ScrollView>
  );
}

const makeStyles = (t: Palette) => StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: t.background,
  },
  content: {
    padding: spacing.md,
    gap: spacing.md,
    paddingBottom: spacing.xl,
  },
  help: {
    color: t.textMuted,
    fontSize: 13,
    lineHeight: 18,
  },
  // Dragbanan fyller radens bredd — utan raden runt om har flex ingen riktning.
  lockRow: {
    flexDirection: 'row',
  },
  /**
   * Taktvisaren tar all plats som blir över mellan titeln och tempoknappen,
   * så att den hamnar så nära radens mitt som innehållet tillåter.
   */
  // Taktvisaren fyller spaltens bredd, så att pendeln svänger mitt över
  // tempoknappen under den.
  headerMetronome: {
    alignSelf: 'stretch',
  },
  /**
   * Visarens plats i flödet: 70 % av full höjd (150 → 105) och upplyft med
   * minusmarginalen så att den ritas bredvid rubriken och undertexterna i
   * stället för att trycka ner knappraden.
   */
  taktvisareLyft: {
    height: 105,
    marginTop: -64,
    justifyContent: 'center',
  },
  /**
   * Samma höjd utan lyftet: bredvid klaviaturen har visaren egen plats och
   * ska ligga kvar i flödet i stället för att sticka upp över raden ovanför.
   */
  taktvisareFritt: {
    height: 105,
    justifyContent: 'center',
  },
  /**
   * Liggande konsertläge: klaviaturen till vänster, taktvisaren i en egen
   * spalt till höger om den.
   *
   * Spalten är lika bred som en knapp i raden ovanför, så att visaren står
   * rakt under tempoknappen. Tre lika breda knappar med två mellanrum ger
   * varje knapp (bredden − 2 mellanrum) / 3; klaviaturen tar de två första
   * tredjedelarna plus mellanrummet mellan dem, och det mellanrummet är just
   * grundbredden nedan — resten fördelas två mot en.
   */
  liggandeRad: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  // Drar klaviaturraden en bit närmare knapparna ovanför — kortets egna
  // mellanrum (Card-gap) räcker, men i liggande läge i konsertläget är varje
  // sparad höjdpunkt värd att ta med.
  liggandeRadCompact: {
    marginTop: -spacing.xs,
  },
  liggandeKlaviatur: {
    flexGrow: 2,
    flexShrink: 1,
    flexBasis: spacing.sm,
  },
  liggandeTaktvisare: {
    flexGrow: 1,
    flexShrink: 0,
    flexBasis: 0,
  },
  // Skalningen ritar hela visaren mindre; minusmarginalerna tar bort
  // skillnaden mellan full och skalad höjd ur flödet (150 → 105).
  taktvisareSkala: {
    height: 150,
    marginTop: -22.5,
    marginBottom: -22.5,
    transform: [{ scale: 0.7 }],
  },
  // Knapparna ligger kvar i linje längst ner fast tempospalten är högre.
  quickRowExpanded: {
    alignItems: 'flex-end',
  },
  /**
   * Tempospalten tar samma plats i raden som tempoknappen gör hopfälld,
   * med taktvisaren staplad rakt ovanför knappen.
   */
  tempoColumn: {
    flexGrow: 1,
    flexBasis: 84,
    gap: spacing.xs,
  },
  tempoColumnButton: {
    alignSelf: 'stretch',
    paddingHorizontal: 6,
    paddingVertical: 11,
  },
  /** Greppet: liten yta, men hög nog att träffa med tummen. */
  grip: {
    paddingVertical: 6,
    paddingRight: 2,
  },
  // Det dragna kortet lyfts ur listan så att man ser vad man håller i.
  // Det dragna kortet lyfts som i iOS: lite större, med skugga under sig.
  draggingCard: {
    opacity: 0.95,
    borderColor: t.accent,
    elevation: 8,
    zIndex: 20,
    boxShadow: '0px 6px 12px rgba(0, 0, 0, 0.35)',
  },
  input: {
    backgroundColor: t.surfaceRaised,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: t.border,
    color: t.text,
    paddingHorizontal: spacing.md,
    paddingVertical: 12,
    fontSize: 15,
  },
  search: {
    backgroundColor: t.surfaceRaised,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: t.border,
    color: t.text,
    paddingHorizontal: spacing.md,
    paddingVertical: 12,
    fontSize: 15,
  },
  searchInfo: {
    color: t.textMuted,
    fontSize: 12,
    marginTop: -spacing.xs,
  },
  editRow: {
    flexDirection: 'row',
    gap: spacing.sm,
    alignItems: 'center',
  },
  editInput: {
    flex: 1,
  },
  folder: {
    backgroundColor: t.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: t.border,
    padding: spacing.sm,
    gap: spacing.sm,
  },
  folderHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.xs,
  },
  folderName: {
    color: t.text,
    fontSize: 16,
    fontWeight: '700',
    flex: 1,
  },
  folderCount: {
    color: t.textMuted,
    fontSize: 12,
  },
  // Rubrikraden är lägre än ett låtkort, så mappens soptunna är mindre.
  swipeDeleteFolder: {
    width: 40,
    height: 40,
  },
  // Dra-bekräftelsen behöver hela bredden, så den står i egen spalt.
  // Zonen utanför mapparna behöver egen höjd även när den är tom, annars
  // finns ingen yta att släppa på när allt ligger i mappar. Ramen är osynlig
  // tills fingret svävar över zonen — den finns där hela tiden för att
  // markeringen inte skall ändra layouten och rycka i kortet som dras.
  looseZone: {
    gap: spacing.md,
    minHeight: 48,
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: 'transparent',
    borderRadius: radius.md,
  },
  /**
   * Släppzonen under fingret: samma accentram som en vald låt. Bara färgerna
   * får skilja sig från vilozonens stil — en tjockare ram skulle flytta allt
   * under den och få det dragna kortet att hoppa.
   */
  folderHover: {
    borderColor: t.accent,
    backgroundColor: t.accentSurface,
  },
  folderBody: {
    gap: spacing.sm,
  },
  // Den valda låtens ruta lyser med accentram och tonad botten — samma
  // markering vare sig den valdes med ett tryck eller genom att tempot
  // startades.
  currentCard: {
    borderColor: t.accent,
    backgroundColor: t.accentSurface,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  title: {
    color: t.text,
    fontSize: 17,
    fontWeight: '700',
    flex: 1,
  },
  meta: {
    color: t.textMuted,
    fontSize: 12,
    marginTop: 2,
  },
  tones: {
    color: t.pure,
    fontSize: 13,
    marginTop: 4,
  },
  tonesEmpty: {
    color: t.textMuted,
    fontSize: 12,
    marginTop: 4,
    fontStyle: 'italic',
  },
  quickRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginTop: spacing.xs,
  },
  quickButton: {
    flexGrow: 1,
    flexBasis: 84,
    paddingHorizontal: 6,
    paddingVertical: 11,
  },
  /**
   * Svepets tre lager: omslaget håller måttet, åtgärderna ligger i botten
   * och kortet glider ovanpå. Åtgärderna fyller kortets hela höjd så att
   * träffytan är lika generös som i iOS egna listor.
   */
  swipeWrap: {
    position: 'relative',
  },
  swipeWrapDragging: {
    zIndex: 20,
    elevation: 20,
  },
  swipeActions: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    right: 0,
    width: 88,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // Helt rund soptunna. Skalan sätts vid utritningen och följer svepet.
  swipeDelete: {
    width: 56,
    height: 56,
    borderRadius: radius.pill,
    backgroundColor: t.danger,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // Pennan står överst i kortets högra hörn, i linje med rubriken.
  editCorner: {
    alignSelf: 'flex-start',
    padding: 2,
  },
  /** Varningsdialogen på webben, formad som Apples: tonat bakom, ruta i mitten. */
  alertScrim: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.55)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.md,
  },
  alertBox: {
    width: '100%',
    maxWidth: 340,
    backgroundColor: t.surfaceRaised,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: t.border,
    padding: spacing.md,
    gap: spacing.sm,
  },
  alertTitle: {
    color: t.text,
    fontSize: 17,
    fontWeight: '700',
    textAlign: 'center',
  },
  alertText: {
    color: t.textMuted,
    fontSize: 13,
    textAlign: 'center',
  },
  alertButtons: {
    gap: spacing.sm,
    marginTop: spacing.xs,
  },
});
