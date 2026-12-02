/**
 * ICAO の地点コードのメンションに、METAR / TAF の原文と日本語の読み下しを返す
 *
 * 呼び方: 「@ai RJTT」（両方）、「@ai metar RJTT」「@ai RJTT taf」（片方だけ）
 * - 本文が大文字の 4 文字だけのとき、または metar / taf と地点コード（大文字・小文字どちらでも）だけのときに限って反応する
 *   （小文字の 4 文字だけ「kind」などは、実在の地点 KIND と同じつづりでも横取りしない）
 * - 地点のデータが無ければ false を返し、ほかのモジュールに回す
 * - 定期投稿: 定期便のある日本の空港（70 か所）から 1 つ選び、日本時間の 7〜22 時に 3 時間ごと（config で変えられる）に METAR を投稿する
 * - データは Aviation Weather Center（NOAA）の API。鍵は要らない
 */
import got from 'got';
import { bindThis } from '@/decorators.js';
import Module from '@/module.js';
import Message from '@/message.js';
import config from '@/config.js';
import { decodeMetar, decodeTaf, parseRequest, JP_AIRPORTS, pickAirport, jstHour } from './decode.js';
import type { AwcMetar, AwcTaf } from './decode.js';

const API = 'https://aviationweather.gov/api/data';
// AWC は独自の User-Agent を推奨（自動のフィルタで止められないように）。連絡先は別名のフォークの URL にする
const USER_AGENT = 'ai-chan-metar-module/1.0 (+https://github.com/sunataro-lab/ai)';
const CACHE_MS = 5 * 60 * 1000; // 地点ごとに 5 分（METAR は 30〜60 分ごとに出る）
const LIMIT_COUNT = 6; // 1 人あたり
const LIMIT_WINDOW_MS = 10 * 60 * 1000; // 10 分に 6 回まで
const MAX_LENGTH = 2900; // Misskey のノートの上限（3000 字）より少し短く
const FOOTER = '<small>出典: Aviation Weather Center（NOAA）。参考の読み下しです。飛行の判断には使わないでください</small>';

type Station = { at: number; metar: AwcMetar | null; taf: AwcTaf | null; failed?: boolean };
const FAIL_CACHE_MS = 2 * 60 * 1000; // 取りに行けなかった地点は 2 分おく

// 定期投稿: 定期便のある日本の空港（JP_AIRPORTS の 70 か所）から 1 つ選び、METAR の読み下しを投稿する
const AUTO_DEFAULT_INTERVAL_MIN = 180; // 3 時間ごと
const AUTO_CHECK_MS = 10 * 60 * 1000; // 10 分ごとに、投稿する時刻かを見る
const AUTO_HOUR_FROM = 7; // 日本時間の 7 時から
const AUTO_HOUR_TO = 22; // 22 時台まで（夜中は投稿しない）
const AUTO_AVOID_RECENT = 10; // 直近 10 回に選んだ空港は避ける
const AUTO_MAX_ATTEMPTS = 3; // METAR が無い空港に当たったら、別の空港で 3 回まで選び直す
const AUTO_MAX_AGE_SEC = 3 * 3600; // 3 時間より古い METAR は投稿しない

type AutoData = { lastPostedAt?: number; recent?: string[] };

export default class extends Module {
	public readonly name = 'metar';

	private cache = new Map<string, Station>();
	private recent = new Map<string, number[]>();

	@bindThis
	public install() {
		if (config.metarAutoPostEnabled !== false) {
			setInterval(this.autoPostTick, AUTO_CHECK_MS);
		}
		return {
			mentionHook: this.mentionHook,
		};
	}

	/** 10 分ごとに呼ばれ、前の投稿から間隔が空いていて、日本時間の昼間なら 1 件投稿する */
	@bindThis
	private async autoPostTick() {
		const now = Date.now();
		const hour = jstHour(now);
		if (hour < AUTO_HOUR_FROM || hour > AUTO_HOUR_TO) return;

		const intervalMin = Number(config.metarAutoPostIntervalMinutes) > 0 ? Number(config.metarAutoPostIntervalMinutes) : AUTO_DEFAULT_INTERVAL_MIN;
		const data: AutoData = this.getData() ?? {};
		// 起動し直した直後に続けて投稿しないよう、前回の時刻は記憶（memory.json）に残す
		if (data.lastPostedAt != null && now - data.lastPostedAt < intervalMin * 60 * 1000) return;

		// 先に時刻を記録する（取得に失敗しても、10 分ごとに API を叩き続けないため）
		const recent = [...(data.recent ?? [])];
		this.setData({ lastPostedAt: now, recent });

		// 小さな空港は朝の運用の前などで METAR がまだ無い（または古い）ことがあるので、別の空港で 3 回まで選び直す
		for (let attempt = 0; attempt < AUTO_MAX_ATTEMPTS; attempt++) {
			const icao = pickAirport(recent);
			recent.unshift(icao);
			recent.splice(AUTO_AVOID_RECENT);
			this.setData({ lastPostedAt: now, recent });
			try {
				const station = await this.fetchStation(icao);
				const obs = station.metar?.obsTime;
				if (station.metar == null || obs == null || now / 1000 - obs > AUTO_MAX_AGE_SEC) {
					this.log(`auto post: no recent METAR for ${icao}, trying another airport`);
					continue;
				}
				const text = `今の${JP_AIRPORTS[icao]}の天気（METAR）です✈\n\n${decodeMetar(station.metar, JP_AIRPORTS[icao])}\n\n${FOOTER}`;
				const visibility = config.metarAutoPostVisibility;
				await this.ai.post(visibility ? { text, visibility } : { text });
				this.log(`auto posted: ${icao}`);
				return;
			} catch (err: unknown) {
				this.log(`auto post failed for ${icao}: ${err instanceof Error ? err.message : String(err)}`);
				return; // API が落ちているときは選び直さない（次の回まで待つ）
			}
		}
		this.log('auto post skipped: no airport had a recent METAR');
	}

	@bindThis
	private async mentionHook(msg: Message) {
		if (msg.text == null) return false;
		const req = parseRequest(msg.extractedText);
		if (req == null) return false;

		// 回数の制限は、API を取りに行く前に見る（数えるのは返事をしたときだけ）
		if (this.isLimited(msg.userId)) {
			msg.reply('METAR / TAF は 10 分に 6 回までにしてね', { immediate: true });
			return true;
		}

		let station: Station;
		try {
			// 4 文字だけの呼びかけは再試行しない（API が落ちているときに、ほかのモジュールへ回すのが遅れないように）
			station = await this.fetchStation(req.icao, req.want === 'both' ? 0 : 1);
		} catch (err: unknown) {
			this.log(`fetch failed for ${req.icao}: ${err instanceof Error ? err.message : String(err)}`);
			// metar / taf と明示されたときだけ、失敗を伝える
			if (req.want === 'both') return false;
			msg.reply(`${req.icao} の気象情報を取れませんでした。少ししてからもう一度試してね`, { immediate: true });
			return true;
		}

		// 地点が見つからない: ほかのモジュールに回す（明示されていれば、見つからないと伝える）
		if (station.metar == null && station.taf == null) {
			if (req.want === 'both') return false;
			msg.reply(`${req.icao} の METAR / TAF は見つかりませんでした`, { immediate: true });
			return true;
		}

		let text: string;
		try {
			const parts: string[] = [];
			const jpName = JP_AIRPORTS[req.icao];
			if (req.want !== 'taf') parts.push(station.metar ? decodeMetar(station.metar, jpName) : `${req.icao} の METAR はありませんでした`);
			if (req.want !== 'metar') parts.push(station.taf ? decodeTaf(station.taf, jpName) : `${req.icao} の TAF はありませんでした`);
			text = parts.join('\n\n');
		} catch (err: unknown) {
			// API の返事の形が想定と違っても、藍が止まらないように（4 文字だけならほかのモジュールに回す）
			this.log(`decode failed for ${req.icao}: ${err instanceof Error ? err.message : String(err)}`);
			if (req.want === 'both') return false;
			msg.reply(`${req.icao} の気象情報を読み下せませんでした`, { immediate: true });
			return true;
		}

		if (text.length > MAX_LENGTH - FOOTER.length) {
			text = text.slice(0, MAX_LENGTH - FOOTER.length - 20) + '\n…（長いので省略）';
		}
		this.count(msg.userId);
		msg.reply(`${text}\n\n${FOOTER}`, { immediate: true });
		return true;
	}

	/** 1 人あたりの回数の制限に達しているか（数えない） */
	@bindThis
	private isLimited(userId: string): boolean {
		const now = Date.now();
		const list = (this.recent.get(userId) ?? []).filter(t => now - t < LIMIT_WINDOW_MS);
		this.recent.set(userId, list);
		return list.length >= LIMIT_COUNT;
	}

	@bindThis
	private count(userId: string) {
		const list = this.recent.get(userId) ?? [];
		list.push(Date.now());
		this.recent.set(userId, list);
	}

	@bindThis
	private async fetchStation(icao: string, retryLimit = 1): Promise<Station> {
		const hit = this.cache.get(icao);
		if (hit && Date.now() - hit.at < (hit.failed ? FAIL_CACHE_MS : CACHE_MS)) {
			if (hit.failed) throw new Error('recently failed (cached)');
			return hit;
		}

		let station: Station;
		try {
			const [metars, tafs] = await Promise.all([
				this.getJson<AwcMetar[]>(`${API}/metar`, icao, retryLimit),
				this.getJson<AwcTaf[]>(`${API}/taf`, icao, retryLimit),
			]);
			station = {
				at: Date.now(),
				metar: metars.find(m => m.icaoId === icao) ?? null,
				taf: tafs.find(t => t.icaoId === icao) ?? null,
			};
		} catch (err) {
			// 失敗も短くキャッシュする（API が落ちている間に、呼びかけのたびに取りに行かないように）
			this.cache.set(icao, { at: Date.now(), metar: null, taf: null, failed: true });
			throw err;
		}
		this.cache.set(icao, station);
		// キャッシュが増えすぎないように、古いものを捨てる
		if (this.cache.size > 200) {
			for (const [k, v] of this.cache) if (Date.now() - v.at >= CACHE_MS) this.cache.delete(k);
		}
		return station;
	}

	/** API を呼ぶ。地点が無いと本文が空（204）で返るので、空の配列にする */
	@bindThis
	private async getJson<T extends unknown[]>(url: string, icao: string, retryLimit: number): Promise<T> {
		const body = await got.get(url, {
			searchParams: { ids: icao, format: 'json' },
			headers: { 'user-agent': USER_AGENT },
			timeout: { request: 10_000 },
			retry: { limit: retryLimit },
		}).text();
		if (body.trim() === '') return [] as unknown as T;
		const parsed = JSON.parse(body);
		return (Array.isArray(parsed) ? parsed : []) as T;
	}
}
