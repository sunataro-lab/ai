/**
 * METAR / TAF の日本語の読み下し（Aviation Weather Center の API の JSON から作る）
 *
 * - 外部のものに頼らない純粋な関数だけを置く（単体で試せるように）
 * - 風・雲・気温・気圧は JSON の項目を使う。視程は METAR の生の電文から読む
 *   （JSON の visib は法定マイルの「6+」などに変換されていて、9999 の意味が落ちるため）
 * - 飛行の判断に使うものではない。読み下しは参考
 */

export type AwcCloud = { cover: string; base: number | null; type?: string | null };

export type AwcMetar = {
	icaoId: string;
	name?: string;
	obsTime?: number;
	rawOb: string;
	temp?: number | null;
	dewp?: number | null;
	wdir?: number | string | null;
	wspd?: number | null;
	wgst?: number | null;
	altim?: number | null;
	wxString?: string | null;
	clouds?: AwcCloud[];
	fltCat?: string | null;
	vertVis?: number | null;
};

export type AwcTafForecast = {
	timeFrom: number;
	timeTo: number;
	timeBec?: number | null;
	fcstChange?: string | null;
	probability?: number | null;
	wdir?: number | string | null;
	wspd?: number | null;
	wgst?: number | null;
	visib?: string | number | null;
	wxString?: string | null;
	clouds?: AwcCloud[];
	vertVis?: number | null;
};

export type AwcTaf = {
	icaoId: string;
	name?: string;
	issueTime?: string;
	validTimeFrom?: number;
	validTimeTo?: number;
	rawTAF: string;
	fcsts?: AwcTafForecast[];
};

// ---- 時刻（UTC の unix 秒 → 日本時間の「12/02 22:00」） ----

export function jst(unixSec: number): string {
	const d = new Date((unixSec + 9 * 3600) * 1000);
	const p = (n: number) => String(n).padStart(2, '0');
	return `${p(d.getUTCMonth() + 1)}/${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

// ---- 風 ----

const DIRS16 = ['北', '北北東', '北東', '東北東', '東', '東南東', '南東', '南南東', '南', '南南西', '南西', '西南西', '西', '西北西', '北西', '北北西'];

export function windText(wdir: number | string | null | undefined, wspd: number | null | undefined, wgst?: number | null): string | null {
	if (wspd == null) return null;
	if (wspd === 0) return '静穏';
	const gust = wgst != null ? `、最大瞬間 ${wgst}kt` : '';
	if (wdir === 'VRB' || wdir == null || typeof wdir === 'string') return `風向不定 ${wspd}kt（約 ${ms(wspd)}m/s）${gust}`;
	const name = DIRS16[Math.round(wdir / 22.5) % 16];
	return `${String(wdir).padStart(3, '0')}°（${name}）${wspd}kt（約 ${ms(wspd)}m/s）${gust}`;
}

function ms(kt: number): string {
	return (kt * 0.514444).toFixed(1).replace(/\.0$/, '');
}

// ---- 視程 ----

/** METAR の生の電文から視程を読む。見つからなければ null */
export function visibilityFromRaw(raw: string): string | null {
	const tokens = raw.split(/\s+/);
	if (tokens.includes('CAVOK')) return 'CAVOK（視程 10km 以上、5,000ft 未満に雲なし、悪天なし）';
	for (const t of tokens) {
		if (/^\d{4}$/.test(t) && !/^\d{4}$/.test(tokens[0] ?? '')) {
			// 時刻（ddhhmmZ）は Z が付くので当たらない。4 桁の数字は視程（m）
			const m = parseInt(t, 10);
			if (m === 9999) return '10km 以上';
			if (m >= 5000) return `${(m / 1000).toFixed(0)}km`;
			return `${m}m`;
		}
		const sm = t.match(/^(P|M)?(\d+)(?:\/(\d+))?SM$/);
		if (sm) {
			const v = sm[3] ? parseInt(sm[2], 10) / parseInt(sm[3], 10) : parseInt(sm[2], 10);
			const pre = sm[1] === 'P' ? '' : sm[1] === 'M' ? '未満 ' : '';
			const km = v * 1.609344;
			const kmText = km >= 10 ? `${km.toFixed(0)}km` : `${km.toFixed(1)}km`;
			return sm[1] === 'P' ? `${v} マイル超（約 ${kmText} 超）` : `${pre}${v} マイル（約 ${kmText}）`;
		}
	}
	return null;
}

/** TAF の JSON の visib（法定マイル。「6+」は 6 マイル以上 ＝ 9999 相当）を読む */
export function visibilityFromAwc(visib: string | number | null | undefined): string | null {
	if (visib == null || visib === '') return null;
	if (visib === '6+' || visib === '10+') return '10km 以上';
	const v = typeof visib === 'number' ? visib : parseFloat(visib);
	if (Number.isNaN(v)) return null;
	const m = v * 1609.344;
	if (m >= 5000) return `約 ${(m / 1000).toFixed(0)}km`;
	if (m >= 1000) return `約 ${(m / 1000).toFixed(1).replace(/\.0$/, '')}km`;
	return `約 ${Math.round(m / 100) * 100}m`;
}

// ---- 天気（wxString） ----

const WX_INTENSITY: Record<string, string> = { '-': '弱い', '+': '強い', 'VC': '付近で' };
const WX_DESCRIPTOR: Record<string, string> = {
	MI: '地を這う', BC: '散在する', PR: '部分的な', DR: '低い地吹雪の', BL: '高い地吹雪の',
	SH: 'しゅう雨性の', TS: '雷を伴う', FZ: '着氷性の',
};
const WX_PHENOMENA: Record<string, string> = {
	DZ: '霧雨', RA: '雨', SN: '雪', SG: '霧雪', IC: '細氷', PL: '凍雨', GR: 'ひょう', GS: '雪あられ', UP: '不明な降水',
	BR: 'もや', FG: '霧', FU: '煙', VA: '火山灰', DU: 'ちり', SA: '砂', HZ: '煙霧', PY: 'しぶき',
	PO: 'じん旋風', SQ: 'スコール', FC: '漏斗雲（竜巻など）', SS: '砂じん嵐', DS: '砂じん嵐',
};

// ---- 消毒 ----
// AWC 由来の文字列を <plain> の外に出すときは、電文に出うる文字（英数字・空白・/ + - . ,）以外を落とす。
// 利用者の入力は [A-Z]{4} に絞っているので注入の道は無いが、API の返事が想定外でも MFM やメンションにならないように

export function safeText(s: string | null | undefined): string {
	return (s ?? '').replace(/[^A-Za-z0-9 /+\-.,]/g, '').trim();
}

/** 数値の項目は、数でなければ null として扱う（API が想定外の型を返しても、文字列がそのまま出ないように） */
export function num(v: unknown): number | null {
	return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function cleanClouds(clouds: AwcCloud[] | undefined): AwcCloud[] {
	return (clouds ?? []).map(c => ({ ...c, base: num(c.base) }));
}

/** 原文を <plain> で囲む。原文の中の <plain> / </plain> は取り除く */
export function plainRaw(s: string): string {
	return `<plain>${s.replace(/<\/?plain>/gi, '')}</plain>`;
}

/** 1 つの天気の符号（例 "-SHRA"、"+TSRA"、"VCFG"）を日本語にする。読めない部分があれば原文を添える */
export function weatherToken(rawCode: string): string {
	const code = safeText(rawCode);
	if (code === 'NSW') return '顕著な天気の終わり';
	let rest = code;
	let intensity = '';
	if (rest.startsWith('VC')) { intensity = WX_INTENSITY.VC; rest = rest.slice(2); }
	else if (rest.startsWith('-') || rest.startsWith('+')) { intensity = WX_INTENSITY[rest[0]]; rest = rest.slice(1); }
	let desc = '';
	const d = rest.slice(0, 2);
	if (WX_DESCRIPTOR[d] && rest.length >= 2) {
		desc = WX_DESCRIPTOR[d];
		rest = rest.slice(2);
	}
	const phen: string[] = [];
	while (rest.length >= 2) {
		const p = WX_PHENOMENA[rest.slice(0, 2)];
		if (!p) return `${code}（読み下しできない符号）`;
		phen.push(p);
		rest = rest.slice(2);
	}
	if (rest.length > 0) return `${code}（読み下しできない符号）`;
	// 「TS」だけ（雷電）や「SH」だけはそのまま名詞にする
	if (phen.length === 0) {
		if (d === 'TS') return `${intensity}雷電`;
		return `${code}（読み下しできない符号）`;
	}
	return `${intensity}${desc}${phen.join('と')}`;
}

export function weatherText(wx: string | null | undefined): string | null {
	if (wx == null || wx.trim() === '') return null;
	return wx.trim().split(/\s+/).map(weatherToken).join('、');
}

// ---- 雲 ----

const COVER: Record<string, string> = {
	FEW: '少し（1〜2/8）', SCT: '散在（3〜4/8）', BKN: '多い（5〜7/8）', OVC: '全天（8/8）',
};

export function cloudsText(clouds: AwcCloud[] | undefined, raw?: string, vertVis?: number | null): string | null {
	if (vertVis != null) return `空が見えない（鉛直視程 ${vertVis.toLocaleString('en-US')}ft）`;
	if (!clouds || clouds.length === 0) {
		if (raw && /\bCAVOK\b/.test(raw)) return null; // CAVOK の説明に含める
		if (raw && /\b(NSC|NCD|SKC|CLR)\b/.test(raw)) return '目立った雲なし';
		return null;
	}
	const parts = clouds.map(c => {
		if (c.cover === 'CLR' || c.cover === 'SKC' || c.cover === 'NSC' || c.cover === 'NCD' || c.cover === 'CAVOK') return '目立った雲なし';
		const cover = COVER[c.cover] ?? safeText(c.cover);
		const base = c.base != null ? `${c.base.toLocaleString('en-US')}ft` : '';
		const type = c.type === 'CB' ? '（積乱雲）' : c.type === 'TCU' ? '（雄大積雲）' : '';
		return `${cover}${base}${type}`;
	});
	// 生の電文の CB / TCU（JSON に type が無いことがある）
	if (raw && clouds.every(c => !c.type)) {
		// 自動観測では高さの分からない雲が「//////TCU」の形で来る
		if (/(\b(FEW|SCT|BKN|OVC)\d{3}|\/{6})CB\b/.test(raw)) parts.push('（積乱雲あり）');
		else if (/(\b(FEW|SCT|BKN|OVC)\d{3}|\/{6})TCU\b/.test(raw)) parts.push('（雄大積雲あり）');
	}
	return parts.join('、');
}

// ---- 気温・湿度・気圧・飛行区分・傾向 ----

export function tempText(temp: number | null | undefined, dewp: number | null | undefined): string | null {
	if (temp == null) return null;
	const t = `気温 ${fmt1(temp)}℃`;
	if (dewp == null) return t;
	// Magnus の式で相対湿度を求める（参考）
	const rh = 100 * Math.exp((17.625 * dewp) / (243.04 + dewp)) / Math.exp((17.625 * temp) / (243.04 + temp));
	return `${t} / 露点 ${fmt1(dewp)}℃（湿度 約 ${Math.round(Math.min(rh, 100))}%）`;
}

function fmt1(v: number): string {
	return (Math.round(v * 10) / 10).toString();
}

export function pressureText(altim: number | null | undefined, raw?: string): string | null {
	if (altim == null) return null;
	const inHg = raw?.match(/\bA(\d{4})\b/);
	if (inHg) return `高度計規正値 ${(parseInt(inHg[1], 10) / 100).toFixed(2)}inHg（約 ${Math.round(altim)}hPa）`;
	return `QNH ${Math.round(altim)}hPa`;
}

const FLT_CAT: Record<string, string> = {
	VFR: 'VFR（有視界飛行の条件）',
	MVFR: 'MVFR（有視界の下限に近い）',
	IFR: 'IFR（計器飛行の条件）',
	LIFR: 'LIFR（計器飛行でも厳しい条件）',
};

export function trendText(raw: string): string | null {
	if (/\bNOSIG\b/.test(raw)) return 'NOSIG（2 時間は大きな変化なしの見込み）';
	const m = raw.match(/\b(BECMG|TEMPO)\b(.*)$/);
	if (m) {
		const rest = safeText(m[2]);
		return `${m[1] === 'BECMG' ? 'BECMG（しだいに変わる）' : 'TEMPO（一時的に）'}${rest ? `: ${rest}` : ''}`;
	}
	return null;
}

// ---- まとめ ----

/** AWC の地点名（"Tokyo/Haneda Intl, 13, JP"）の先頭だけを使う */
function shortName(name: string | undefined): string {
	return safeText((name ?? '').split(',')[0]);
}

/** displayName を渡すと、AWC の英語の地点名の代わりに使う（日本の空港の日本語名など） */
export function decodeMetar(m: AwcMetar, displayName?: string): string {
	const lines: string[] = [];
	const when = m.obsTime != null ? `（${jst(m.obsTime)} JST 観測）` : '';
	lines.push(`**${safeText(m.icaoId)}** ${displayName ?? shortName(m.name)} METAR${when}`.replace(/\s+/g, ' ').trim());
	lines.push(plainRaw(m.rawOb));
	const add = (label: string, v: string | null) => { if (v) lines.push(`${label}: ${v}`); };
	add('風', windText(typeof m.wdir === 'string' ? m.wdir : num(m.wdir), num(m.wspd), num(m.wgst)));
	add('視程', visibilityFromRaw(m.rawOb));
	add('天気', weatherText(m.wxString));
	add('雲', cloudsText(cleanClouds(m.clouds), m.rawOb, num(m.vertVis)));
	const t = tempText(num(m.temp), num(m.dewp));
	if (t) lines.push(t);
	add('気圧', pressureText(num(m.altim), m.rawOb));
	add('飛行区分', m.fltCat ? (FLT_CAT[m.fltCat] ?? safeText(m.fltCat)) : null);
	add('傾向', trendText(m.rawOb.replace(/\bRMK\b.*$/, '')));
	return lines.join('\n');
}

const CHANGE: Record<string, string> = {
	FM: 'から', BECMG: 'にかけてしだいに', TEMPO: 'の間に一時的に',
};

export function decodeTaf(t: AwcTaf, displayName?: string): string {
	const lines: string[] = [];
	const valid = t.validTimeFrom != null && t.validTimeTo != null ? `、${jst(t.validTimeFrom)}〜${jst(t.validTimeTo)} JST` : '';
	const issued = t.issueTime ? `${jst(Date.parse(t.issueTime) / 1000)} JST 発表` : '';
	lines.push(`**${safeText(t.icaoId)}** ${displayName ?? shortName(t.name)} TAF（${issued}${valid}）`.replace('（、', '（').replace(/\s+/g, ' '));
	lines.push(plainRaw(t.rawTAF));
	for (const f of t.fcsts ?? []) {
		const parts: string[] = [];
		const w = windText(typeof f.wdir === 'string' ? f.wdir : num(f.wdir), num(f.wspd), num(f.wgst));
		if (w) parts.push(`風 ${w}`);
		const v = visibilityFromAwc(f.visib);
		if (v) parts.push(`視程 ${v}`);
		const wx = weatherText(f.wxString);
		if (wx) parts.push(wx);
		const c = cloudsText(cleanClouds(f.clouds), undefined, num(f.vertVis));
		if (c) parts.push(`雲 ${c}`);
		const body = parts.length > 0 ? parts.join('、') : '（変化なし、または読み下せる項目なし）';
		let head: string;
		const p = num(f.probability);
		const prob = p != null ? `${p}% の確率で ` : '';
		if (f.fcstChange == null) {
			head = `${jst(f.timeFrom)}〜${jst(f.timeTo)}`;
		} else if (f.fcstChange === 'FM') {
			head = `${jst(f.timeFrom)} ${CHANGE.FM}（${jst(f.timeTo)} まで）`;
		} else if (f.fcstChange === 'BECMG' && f.timeBec != null) {
			head = `${jst(f.timeFrom)}〜${jst(f.timeBec)} ${CHANGE.BECMG}`;
		} else {
			head = `${prob}${jst(f.timeFrom)}〜${jst(f.timeTo)} ${CHANGE[f.fcstChange] ?? safeText(f.fcstChange)}`;
		}
		lines.push(`・${head}: ${body}`);
	}
	return lines.join('\n');
}

// ---- 定期便のある日本の空港（定期投稿の候補と、日本語名の表示に使う） ----
// 2026-12-02 に、定期便のある空港の候補 87 か所を Aviation Weather Center に問い合わせ、METAR が取れた 70 か所。
// 次の 17 か所は、AWC に 24 時間分の METAR が 1 件も無かったので外した（藍はこの API を使うので、メンションでも答えられない）:
// 利尻 RJER・奥尻 RJEO・三沢 RJSH・八丈島 RJTH・新島 RJAN・三宅島 RJTQ・神津島 RJAZ・名古屋（小牧）RJNA・隠岐 RJNO・
// 佐賀 RJDS・徳之島 RJKN・屋久島 RJFC・天草 RJDA・久米島 ROKJ・慶良間 RORA・粟国 ROAG・佐渡 RJSD
// 定期便の有無は 2026-12 時点の知識によるもので、航空会社の時刻表では確かめていない

export const JP_AIRPORTS: Record<string, string> = {
	RJTT: '東京国際空港（羽田）',
	RJAA: '成田国際空港',
	RJAF: '信州まつもと空港',
	RJAH: '茨城空港',
	RJBB: '関西国際空港',
	RJBD: '南紀白浜空港',
	RJBE: '神戸空港',
	RJBT: '但馬空港',
	RJCB: 'とかち帯広空港',
	RJCC: '新千歳空港',
	RJCH: '函館空港',
	RJCK: 'たんちょう釧路空港',
	RJCM: '女満別空港',
	RJCN: '根室中標津空港',
	RJCO: '札幌丘珠空港',
	RJCW: '稚内空港',
	RJDB: '壱岐空港',
	RJDC: '山口宇部空港',
	RJDT: '対馬空港',
	RJEB: 'オホーツク紋別空港',
	RJEC: '旭川空港',
	RJFE: '五島つばき空港（福江）',
	RJFF: '福岡空港',
	RJFG: '種子島空港',
	RJFK: '鹿児島空港',
	RJFM: '宮崎空港',
	RJFO: '大分空港',
	RJFR: '北九州空港',
	RJFT: '阿蘇くまもと空港',
	RJFU: '長崎空港',
	RJGG: '中部国際空港',
	RJKA: '奄美空港',
	RJKB: '沖永良部空港',
	RJKI: '喜界空港',
	RJNK: '小松空港',
	RJNS: '富士山静岡空港',
	RJNT: '富山空港',
	RJNW: '能登空港',
	RJOA: '広島空港',
	RJOB: '岡山空港',
	RJOC: '出雲空港',
	RJOH: '米子空港（美保）',
	RJOI: '岩国錦帯橋空港',
	RJOK: '高知龍馬空港',
	RJOM: '松山空港',
	RJOO: '大阪国際空港（伊丹）',
	RJOR: '鳥取空港',
	RJOS: '徳島空港',
	RJOT: '高松空港',
	RJOW: '萩・石見空港',
	RJSA: '青森空港',
	RJSC: '山形空港',
	RJSF: '福島空港',
	RJSI: 'いわて花巻空港',
	RJSK: '秋田空港',
	RJSN: '新潟空港',
	RJSR: '大館能代空港',
	RJSS: '仙台空港',
	RJSY: '庄内空港',
	RJTF: '調布飛行場',
	RJTO: '大島空港',
	ROAH: '那覇空港',
	ROIG: '新石垣空港',
	ROMD: '南大東空港',
	ROMY: '宮古空港',
	RORK: '北大東空港',
	RORS: '下地島空港',
	RORT: '多良間空港',
	RORY: '与論空港',
	ROYN: '与那国空港',
};

/** 直近に選んだものを避けて、候補から 1 つ選ぶ（random は 0 以上 1 未満を返す関数。試験で差し替える） */
export function pickAirport(recent: string[], random: () => number = Math.random): string {
	const all = Object.keys(JP_AIRPORTS);
	const pool = all.filter(c => !recent.includes(c));
	const from = pool.length > 0 ? pool : all;
	return from[Math.floor(random() * from.length)];
}

/** 日本時間の時（0〜23） */
export function jstHour(nowMs: number): number {
	return new Date(nowMs + 9 * 3600 * 1000).getUTCHours();
}

// ---- 呼びかけの判定 ----

/** メンションの本文（メンションを除いたもの）から ICAO と欲しいもの（両方 / METAR / TAF）を読む */
export function parseRequest(text: string): { icao: string; want: 'both' | 'metar' | 'taf' } | null {
	const t = text.trim();
	// 4 文字だけのときは大文字に限る（「kind」→ KIND のように、英単語が実在の地点と同じつづりで横取りされないため）
	if (/^[A-Z]{4}$/.test(t)) return { icao: t, want: 'both' };
	// metar / taf を付けたときは、小文字の地点コードも受ける
	const m = t.match(/^(?:(metar|taf)\s+([a-z]{4})|([a-z]{4})\s+(metar|taf))$/i);
	if (!m) return null;
	const kind = (m[1] ?? m[4]).toLowerCase();
	return { icao: (m[2] ?? m[3]).toUpperCase(), want: kind === 'metar' ? 'metar' : 'taf' };
}
