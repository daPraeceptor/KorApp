import { test } from 'node:test';
import assert from 'node:assert/strict';
import { strToU8, zipSync } from 'fflate';

import { createSong } from '../store/songs.ts';
import { läsNotfil, tolkaMusicXml } from './musicxml.ts';
import {
  type CaLåt,
  källstämpel,
  låtFrånChoirAdmin,
  låtId,
  mappId,
  slagOchTempo,
  vävInSpellista,
} from './spellista.ts';

const not = (steg: string, oktav: number, extra = '', längd = 2) =>
  `<note>${extra}<pitch><step>${steg}</step><octave>${oktav}</octave></pitch><duration>${längd}</duration></note>`;
const paus = (längd = 2) => `<note><rest/><duration>${längd}</duration></note>`;
const egenskaper = (mer = '') =>
  `<attributes><divisions>2</divisions><key><fifths>-3</fifths><mode>minor</mode></key><time><beats>6</beats><beat-type>8</beat-type></time>${mer}</attributes>`;
const partitur = (...stämmor: string[]) =>
  `<?xml version="1.0"?><score-partwise><part-list><score-part id="P1"><part-name>S</part-name></score-part></part-list>${stämmor
    .map((takter, i) => `<part id="P${i + 1}">${takter}</part>`)
    .join('')}</score-partwise>`;
const takt = (innehåll: string) => `<measure number="1">${innehåll}</measure>`;

test('första ackordet samlas från alla stämmor, uppifrån och ner', () => {
  const xml = partitur(
    takt(egenskaper() + not('G', 4) + not('E', 4, '<chord/>') + not('A', 4)),
    takt(egenskaper() + not('C', 3) + not('D', 3)),
  );
  assert.deepEqual(tolkaMusicXml(xml).toner, [67, 64, 48]);
});

test('en ensam ton ger en ton', () => {
  const xml = partitur(takt(egenskaper() + not('B', 3, '', 2).replace('</pitch>', '<alter>-1</alter></pitch>')));
  assert.deepEqual(tolkaMusicXml(xml).toner, [58]);
});

test('stämmor som börjar senare i takten hör inte till första ackordet', () => {
  const xml = partitur(
    takt(egenskaper() + not('G', 4)),
    takt(egenskaper() + paus() + not('C', 3)),
  );
  assert.deepEqual(tolkaMusicXml(xml).toner, [67]);
});

test('andra röster i samma stämma nås genom backup', () => {
  const xml = partitur(
    takt(egenskaper() + not('G', 4, '', 4) + '<backup><duration>4</duration></backup>' + not('E', 4, '', 4)),
  );
  assert.deepEqual(tolkaMusicXml(xml).toner, [67, 64]);
});

test('förslagsnoter och stickrepliker räknas inte', () => {
  const xml = partitur(
    takt(
      egenskaper() +
        '<note><grace/><pitch><step>A</step><octave>5</octave></pitch></note>' +
        not('G', 4, '<cue/>') +
        not('E', 4),
    ),
  );
  assert.deepEqual(tolkaMusicXml(xml).toner, [64]);
});

test('en tom första takt lämnar över till den första som klingar', () => {
  const xml = partitur(takt(egenskaper() + paus(6)) + takt(not('D', 4)));
  assert.deepEqual(tolkaMusicXml(xml).toner, [62]);
});

test('transponerande stämma ger klingande ton', () => {
  const xml = partitur(
    takt(egenskaper('<transpose><chromatic>-2</chromatic></transpose>') + not('D', 4)),
  );
  assert.deepEqual(tolkaMusicXml(xml).toner, [60]);
});

test('tempo, taktart och tonart läses ur filen', () => {
  const xml = partitur(
    takt(egenskaper() + '<direction><sound tempo="120"/></direction>' + not('C', 4)),
  );
  const uppgifter = tolkaMusicXml(xml);
  assert.equal(uppgifter.kvartarPerMinut, 120);
  assert.deepEqual(uppgifter.taktart, { slag: 6, enhet: 8 });
  // Tre b i moll är c-moll.
  assert.equal(uppgifter.grundton, 0);
});

test('metronomangivelsen räknas om till fjärdedelar', () => {
  const xml = partitur(
    takt(
      egenskaper() +
        '<metronome><beat-unit>quarter</beat-unit><beat-unit-dot/><per-minute>60</per-minute></metronome>' +
        not('C', 4),
    ),
  );
  assert.equal(tolkaMusicXml(xml).kvartarPerMinut, 90);
});

test('en fil utan noter ger tomma uppgifter i stället för fel', () => {
  assert.deepEqual(tolkaMusicXml('inte xml alls'), {
    kvartarPerMinut: null,
    taktart: null,
    grundton: null,
    toner: [],
  });
});

test('komprimerad mxl packas upp via innehållsförteckningen', () => {
  const xml = partitur(takt(egenskaper() + not('C', 4)));
  const mxl = zipSync({
    'META-INF/container.xml': strToU8(
      '<container><rootfiles><rootfile full-path="noter/visan.xml"/></rootfiles></container>',
    ),
    'noter/visan.xml': strToU8(xml),
  });
  assert.equal(läsNotfil(mxl), xml);
  assert.equal(läsNotfil(strToU8(xml)), xml);
});

test('6/8 slås i två, alla breve i halvnoter', () => {
  assert.deepEqual(slagOchTempo(120, { slag: 6, enhet: 8 }), {
    bpm: 80,
    beatsPerBar: 2,
    subdivision: 'triplet',
  });
  assert.deepEqual(slagOchTempo(120, { slag: 2, enhet: 2 }), {
    bpm: 60,
    beatsPerBar: 2,
    subdivision: 'quarter',
  });
  assert.deepEqual(slagOchTempo(96, { slag: 3, enhet: 4 }), {
    bpm: 96,
    beatsPerBar: 3,
    subdivision: 'quarter',
  });
});

const caLåt = (över: Partial<CaLåt> = {}): CaLåt => ({
  id: 's1',
  title: 'Visan',
  tempoBpm: null,
  transposeSemitones: null,
  files: [],
  ...över,
});
const noter = {
  kvartarPerMinut: 72,
  taktart: { slag: 4, enhet: 4 },
  grundton: 0,
  toner: [67, 64, 60],
};

test('låtens eget tempo går före notfilens', () => {
  assert.equal(låtFrånChoirAdmin('p', caLåt({ tempoBpm: 100 }), null, noter, 1).bpm, 100);
  assert.equal(låtFrånChoirAdmin('p', caLåt(), null, noter, 1).bpm, 72);
  assert.equal(låtFrånChoirAdmin('p', caLåt(), null, null, 1).bpm, 90);
});

test('transponeringen flyttar toner och grundton', () => {
  const låt = låtFrånChoirAdmin('p', caLåt({ transposeSemitones: -2 }), 'Solo först', noter, 3);
  assert.deepEqual(låt.tones, [65, 62, 58]);
  assert.equal(låt.tonicPitchClass, 10);
  assert.equal(låt.notes, 'Solo först');
  assert.equal(låt.folderId, mappId('p'));
  assert.equal(låt.id, låtId('p', 's1'));
  assert.equal(låt.sortIndex, 3);
});

test('för långa id kortas till något som ryms', () => {
  const långt = 'x'.repeat(80);
  assert.ok(mappId(långt).length <= 64);
  assert.ok(låtId(långt, långt).length <= 64);
  assert.equal(låtId(långt, 'a'), låtId(långt, 'a'));
  assert.notEqual(låtId(långt, 'a'), låtId(långt, 'b'));
});

test('spellistan blir en mapp i spellistans ordning', () => {
  const mapp = { id: mappId('p'), name: 'Julkonsert', createdAt: 1 };
  const nya = ['b', 'a', 'c'].map((id, i) =>
    låtFrånChoirAdmin('p', caLåt({ id, title: id.toUpperCase() }), null, noter, i + 1),
  );
  const resultat = vävInSpellista([], [], mapp, nya.map((l) => l.id), nya);
  assert.equal(resultat.tillagda, 3);
  assert.equal(resultat.uppdaterade, 0);
  assert.deepEqual(resultat.folders, [mapp]);
  assert.deepEqual(resultat.songs.map((l) => l.title), ['B', 'A', 'C']);
});

test('stämpeln ändras när något ändras i ChoirAdmin', () => {
  const fil = { id: 'f', kind: 'MUSICXML', fileName: 'a.xml', size: 10, uploadedAt: '2026-01-01' };
  const grund = källstämpel(caLåt({ files: [fil] }), null);
  assert.equal(källstämpel(caLåt({ files: [fil] }), null), grund);
  assert.notEqual(källstämpel(caLåt({ files: [fil], tempoBpm: 80 }), null), grund);
  assert.notEqual(källstämpel(caLåt({ files: [fil], title: 'Visa' }), null), grund);
  assert.notEqual(källstämpel(caLåt({ files: [fil] }), 'Solo'), grund);
  assert.notEqual(
    källstämpel(caLåt({ files: [{ ...fil, uploadedAt: '2026-02-02' }] }), null),
    grund,
  );
  // En pdf till på låten rör inte det appen läser.
  const pdf = { ...fil, id: 'p', kind: 'PDF' };
  assert.equal(källstämpel(caLåt({ files: [fil, pdf] }), null), grund);
  assert.equal(låtFrånChoirAdmin('p', caLåt({ files: [fil] }), null, noter, 1).sourceStamp, grund);
});

test('en ändrad låt byts ut men ligger kvar där den lagts', () => {
  const mapp = { id: mappId('p'), name: 'Julkonsert', createdAt: 1 };
  const annan = { id: 'egen-mapp', name: 'Favoriter', createdAt: 1 };
  const ordning = ['a', 'b'].map((id) => låtId('p', id));
  const gammalA = createSong({ id: ordning[0], title: 'A', bpm: 55, folderId: annan.id, sortIndex: 4 });
  const orördB = createSong({ id: ordning[1], title: 'B', bpm: 66, folderId: mapp.id, sortIndex: 1 });
  const nyA = låtFrånChoirAdmin('p', caLåt({ id: 'a', title: 'A ny', tempoBpm: 120 }), null, noter, 1);

  const resultat = vävInSpellista([gammalA, orördB], [mapp, annan], mapp, ordning, [nyA]);
  assert.deepEqual(
    [resultat.tillagda, resultat.uppdaterade, resultat.oförändrade],
    [0, 1, 1],
  );
  const a = resultat.songs.find((l) => l.id === ordning[0])!;
  assert.equal(a.title, 'A ny');
  assert.equal(a.bpm, 120);
  assert.deepEqual(a.tones, noter.toner);
  assert.equal(a.folderId, annan.id);
  assert.equal(resultat.songs.find((l) => l.id === ordning[1])?.bpm, 66);
});

test('oförändrade låtar rörs inte av en ny hämtning', () => {
  const mapp = { id: mappId('p'), name: 'Julkonsert', createdAt: 1 };
  const omdöpt = { ...mapp, name: 'Jul 2026' };
  const ordning = ['a', 'b', 'c'].map((id) => låtId('p', id));
  // A är rättad av körledaren, C har blivit liggande utan mapp.
  const rättad = createSong({ id: ordning[0], title: 'A', bpm: 55, folderId: mapp.id, sortIndex: 1 });
  const lös = createSong({ id: ordning[2], title: 'C', folderId: null });
  const egen = createSong({ id: 'egen', title: 'Extranummer', folderId: mapp.id, sortIndex: 2 });
  const ny = låtFrånChoirAdmin('p', caLåt({ id: 'b', title: 'B' }), null, noter, 2);

  const resultat = vävInSpellista([rättad, lös, egen], [omdöpt], mapp, ordning, [ny]);
  assert.equal(resultat.tillagda, 1);
  assert.equal(resultat.oförändrade, 2);
  assert.deepEqual(resultat.folders, [omdöpt]);
  assert.equal(resultat.songs.find((l) => l.id === ordning[0])?.bpm, 55);
  assert.deepEqual(
    resultat.songs.filter((l) => l.folderId === mapp.id).map((l) => l.title),
    ['A', 'B', 'C', 'Extranummer'],
  );
});
