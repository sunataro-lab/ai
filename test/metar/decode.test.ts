// METAR / TAF の読み下しの試験。Node 24 以上で `node --test test/metar/` で動く（型を外して .ts をそのまま実行する）
// 試料は 2026-12-02 13:50〜14:00Z に Aviation Weather Center の API から取った実際の電文（test/metar/fixtures）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
	decodeMetar, decodeTaf, parseRequest, weatherToken, windText, visibilityFromRaw, visibilityFromAwc, jst,
	pickAirport, jstHour, JP_AIRPORTS,
} from '../../src/modules/metar/decode.ts';
import type { AwcMetar, AwcTaf } from '../../src/modules/metar/decode.ts';

const metars: AwcMetar[] = JSON.parse(readFileSync(new URL('./fixtures/metar.json', import.meta.url), 'utf8'));
const tafs: AwcTaf[] = JSON.parse(readFileSync(new URL('./fixtures/taf.json', import.meta.url), 'utf8'));
const metar = (id: string) => metars.find(m => m.icaoId === id)!;
const taf = (id: string) => tafs.find(t => t.icaoId === id)!;

test('呼びかけの読み取り', () => {
	assert.deepEqual(parseRequest('RJTT'), { icao: 'RJTT', want: 'both' });
	assert.deepEqual(parseRequest(' RJTT '), { icao: 'RJTT', want: 'both' });
	// 4 文字だけの小文字は受けない（英単語の横取りを防ぐ）
	assert.equal(parseRequest('rjtt'), null);
	assert.equal(parseRequest('kind'), null);
	assert.equal(parseRequest('ping'), null);
	assert.equal(parseRequest('Kind'), null);
	assert.deepEqual(parseRequest('metar RJTT'), { icao: 'RJTT', want: 'metar' });
	assert.deepEqual(parseRequest('METAR rjtt'), { icao: 'RJTT', want: 'metar' });
	assert.deepEqual(parseRequest('RJTT TAF'), { icao: 'RJTT', want: 'taf' });
	assert.deepEqual(parseRequest('rjtt taf'), { icao: 'RJTT', want: 'taf' });
	assert.equal(parseRequest('metar RJTT taf'), null);
	assert.equal(parseRequest('RJTT の天気は？'), null);
	assert.equal(parseRequest('RJ1T'), null);
	assert.equal(parseRequest('RJTTX'), null);
	assert.equal(parseRequest(''), null);
});

test('時刻は日本時間', () => {
	assert.equal(jst(1796216400), '12/02 22:00'); // 2026-12-02T13:00Z
});

test('風', () => {
	assert.equal(windText(340, 8), '340°（北北西）8kt（約 4.1m/s）');
	assert.equal(windText('VRB', 2), '風向不定 2kt（約 1m/s）');
	assert.equal(windText(210, 22, 32), '210°（南南西）22kt（約 11.3m/s）、最大瞬間 32kt');
	assert.equal(windText(0, 0), '静穏');
	assert.equal(windText(null, null), null);
});

test('視程', () => {
	assert.equal(visibilityFromRaw('METAR RJTT 021300Z 34008KT 9999 BKN020 15/10 Q1027 NOSIG'), '10km 以上');
	assert.match(visibilityFromRaw('METAR RJFF 021300Z 15009KT CAVOK 17/11 Q1024 NOSIG')!, /^CAVOK/);
	assert.equal(visibilityFromRaw('METAR XXXX 021300Z 00000KT 0400 FG VV001 05/05 Q1020'), '400m');
	assert.equal(visibilityFromRaw('METAR KJFK 021251Z 01006KT 10SM FEW037 03/M02 A3034'), '10 マイル（約 16km）');
	assert.match(visibilityFromRaw('METAR KXXX 021251Z 01006KT 1/2SM FG 03/M02 A3034')!, /^0\.5 マイル/);
	assert.equal(visibilityFromAwc('6+'), '10km 以上');
	assert.equal(visibilityFromAwc(''), null);
	assert.equal(visibilityFromAwc('3'), '約 4.8km');
	assert.equal(visibilityFromAwc('4'), '約 6km');
	assert.equal(visibilityFromAwc('1.86'), '約 3km');
	assert.equal(visibilityFromAwc('0.25'), '約 400m');
});

test('天気の符号', () => {
	assert.equal(weatherToken('-RA'), '弱い雨');
	assert.equal(weatherToken('+TSRA'), '強い雷を伴う雨');
	assert.equal(weatherToken('SHSN'), 'しゅう雨性の雪');
	assert.equal(weatherToken('VCFG'), '付近で霧');
	assert.equal(weatherToken('TS'), '雷電');
	assert.equal(weatherToken('RADZ'), '雨と霧雨');
	assert.equal(weatherToken('BR'), 'もや');
	assert.match(weatherToken('XX'), /読み下しできない/);
});

test('METAR: 羽田（雲・湿度・NOSIG）', () => {
	const s = decodeMetar(metar('RJTT'));
	assert.match(s, /^\*\*RJTT\*\* Tokyo\/Haneda Intl METAR（12\/02 23:00 JST 観測）/);
	assert.match(s, /<plain>METAR RJTT .*<\/plain>/);
	assert.match(s, /視程: 10km 以上/);
	assert.match(s, /雲: 多い（5〜7\/8）1,700ft/);
	assert.match(s, /気温 15℃ \/ 露点 9℃（湿度 約 67%）/);
	assert.match(s, /気圧: QNH 1026hPa/);
	assert.match(s, /飛行区分: MVFR/);
	assert.match(s, /傾向: NOSIG/);
});

test('METAR: ヒースロー（弱い雨・TEMPO）', () => {
	const s = decodeMetar(metar('EGLL'));
	assert.match(s, /天気: 弱い雨/);
	assert.match(s, /飛行区分: IFR/);
	assert.match(s, /傾向: TEMPO（一時的に）: 4000 RADZ/);
});

test('METAR: JFK（マイル・inHg・RMK は傾向に入れない）', () => {
	const s = decodeMetar(metar('KJFK'));
	assert.match(s, /視程: 10 マイル/);
	assert.match(s, /気圧: 高度計規正値 30\.33inHg/);
	assert.match(s, /<plain>[^<]*RMK [^<]*<\/plain>/);
	assert.doesNotMatch(s, /傾向:/);
});

test('METAR: 新千歳（氷点下）・福岡（NSC）・成田（自動観測の雄大積雲）', () => {
	assert.match(decodeMetar(metar('RJCC')), /気温 -2℃ \/ 露点 -5℃/);
	assert.match(decodeMetar(metar('RJFF')), /雲: 目立った雲なし/);
	assert.match(decodeMetar(metar('RJAA')), /（雄大積雲あり）/);
	assert.match(decodeMetar(metar('RJAA')), /^\*\*RJAA\*\* Narita Intl METAR/);
});

test('TAF: 羽田（BECMG / TEMPO と突風）', () => {
	const s = decodeTaf(taf('RJTT'));
	assert.match(s, /^\*\*RJTT\*\* Tokyo\/Haneda Intl TAF（12\/02 20:05 JST 発表、12\/02 21:00〜12\/04 03:00 JST）/);
	assert.match(s, /・12\/03 07:00〜12\/03 09:00 にかけてしだいに: 風 100°/);
	assert.match(s, /・12\/03 12:00〜12\/03 21:00 の間に一時的に: 風 210°（南南西）22kt.*最大瞬間 32kt/);
});

test('TAF: ヒースロー（PROB と天気）・JFK（FM）', () => {
	const e = decodeTaf(taf('EGLL'));
	assert.match(e, /40% の確率で .* の間に一時的に: 視程 約 3km、強い雨/);
	const k = decodeTaf(taf('KJFK'));
	assert.match(k, /・12\/03 02:00 から（12\/03 11:00 まで）: 風 200°/);
});

test('消毒: <plain> の外に MFM やメンションが出ない', () => {
	const evil = {
		icaoId: 'RJTT', name: '$[x2 @admin] <b>', obsTime: 1796216400,
		rawOb: 'METAR RJTT </plain>$[spin @someone] 021300Z 34008KT 9999 BECMG $[x2 @a] Q1027',
		fltCat: '@admin', wxString: '$[x2]', clouds: [{ cover: '@x', base: '$[x2 @b]' }],
		// 数値の項目に文字列が来ても、そのまま出さない
		wdir: 340, wspd: '$[spin @c]', wgst: '@d', temp: '@e', dewp: 5, altim: '<i>', vertVis: '@f',
	} as unknown as AwcMetar;
	const s = decodeMetar(evil);
	const outside = s.replace(/<plain>[^]*?<\/plain>/g, '');
	assert.doesNotMatch(outside, /[@$<>\[\]]/);
	assert.equal((s.match(/<plain>/g) ?? []).length, 1);
	assert.equal((s.match(/<\/plain>/g) ?? []).length, 1);
});

test('定期便のある日本の空港の表', () => {
	const keys = Object.keys(JP_AIRPORTS);
	assert.equal(keys.length, 70);
	assert.equal(keys[0], 'RJTT');
	for (const k of keys) assert.match(k, /^R[JO][A-Z]{2}$/, k);
	// AWC に METAR が無くて外したもの
	for (const k of ['RJTH', 'RJNA', 'RJSD', 'RJDS']) assert.equal(JP_AIRPORTS[k], undefined, k);
});

test('定期投稿の空港の選び方と日本時間の時', () => {
	assert.equal(pickAirport([], () => 0), 'RJTT');
	assert.notEqual(pickAirport(['RJTT'], () => 0), 'RJTT');
	assert.equal(pickAirport(Object.keys(JP_AIRPORTS), () => 0), 'RJTT'); // 全部避けると、全部から選ぶ
	assert.equal(jstHour(Date.parse('2026-12-02T22:00:00Z')), 7);
	assert.equal(jstHour(Date.parse('2026-12-02T13:59:00Z')), 22);
	assert.match(decodeMetar(metar('RJTT'), JP_AIRPORTS.RJTT), /^\*\*RJTT\*\* 東京国際空港（羽田） METAR/);
});

test('全部の試料で例外にならず、長さが投稿の上限（3000 字）に収まる', () => {
	for (const m of metars) assert.ok(decodeMetar(m).length < 1500, m.icaoId);
	for (const t of tafs) assert.ok(decodeTaf(t).length < 1500, t.icaoId);
});
