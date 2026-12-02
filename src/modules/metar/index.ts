/**
 * ICAO の地点コードのメンションに、METAR / TAF の原文と日本語の読み下しを返す
 *
 * 呼び方: 「@ai RJTT」（両方）、「@ai metar RJTT」「@ai RJTT taf」（片方だけ）
 * - 本文が 4 文字の英字（と metar / taf）だけのときに限って反応する
 * - 地点のデータが無ければ false を返し、ほかのモジュールに回す（「@ai ping」などの 4 文字の語のため）
 * - データは Aviation Weather Center（NOAA）の API。鍵は要らない
 */
import got from 'got';
import { bindThis } from '@/decorators.js';
import Module from '@/module.js';
import Message from '@/message.js';
import { decodeMetar, decodeTaf, parseRequest } from './decode.js';
import type { AwcMetar, AwcTaf } from './decode.js';

const API = 'https://aviationweather.gov/api/data';
const USER_AGENT = 'ai-chan-metar-module/1.0';
const CACHE_MS = 5 * 60 * 1000; // 地点ごとに 5 分（METAR は 30〜60 分ごとに出る）
const LIMIT_COUNT = 6; // 1 人あたり
const LIMIT_WINDOW_MS = 10 * 60 * 1000; // 10 分に 6 回まで
const MAX_LENGTH = 2900; // Misskey のノートの上限（3000 字）より少し短く
const FOOTER = '<small>出典: Aviation Weather Center（NOAA）。参考の読み下しです。飛行の判断には使わないでください</small>';

type Station = { at: number; metar: AwcMetar | null; taf: AwcTaf | null };

export default class extends Module {
	public readonly name = 'metar';

	private cache = new Map<string, Station>();
	private recent = new Map<string, number[]>();

	@bindThis
	public install() {
		return {
			mentionHook: this.mentionHook,
		};
	}

	@bindThis
	private async mentionHook(msg: Message) {
		if (msg.text == null) return false;
		const req = parseRequest(msg.extractedText);
		if (req == null) return false;

		let station: Station;
		try {
			station = await this.fetchStation(req.icao);
		} catch (err: unknown) {
			this.log(`fetch failed for ${req.icao}: ${err instanceof Error ? err.message : String(err)}`);
			// metar / taf と明示されたときだけ、失敗を伝える（4 文字のほかの語を横取りしないため）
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

		if (!this.allow(msg.userId)) {
			msg.reply('METAR / TAF は 10 分に 6 回までにしてね', { immediate: true });
			return true;
		}

		const parts: string[] = [];
		if (req.want !== 'taf') parts.push(station.metar ? decodeMetar(station.metar) : `${req.icao} の METAR はありませんでした`);
		if (req.want !== 'metar') parts.push(station.taf ? decodeTaf(station.taf) : `${req.icao} の TAF はありませんでした`);

		let text = parts.join('\n\n');
		if (text.length > MAX_LENGTH - FOOTER.length) {
			text = text.slice(0, MAX_LENGTH - FOOTER.length - 20) + '\n…（長いので省略）';
		}
		msg.reply(`${text}\n\n${FOOTER}`, { immediate: true });
		return true;
	}

	/** 1 人あたりの回数の制限。超えていなければ数えて true */
	@bindThis
	private allow(userId: string): boolean {
		const now = Date.now();
		const list = (this.recent.get(userId) ?? []).filter(t => now - t < LIMIT_WINDOW_MS);
		if (list.length >= LIMIT_COUNT) {
			this.recent.set(userId, list);
			return false;
		}
		list.push(now);
		this.recent.set(userId, list);
		return true;
	}

	@bindThis
	private async fetchStation(icao: string): Promise<Station> {
		const hit = this.cache.get(icao);
		if (hit && Date.now() - hit.at < CACHE_MS) return hit;

		const [metars, tafs] = await Promise.all([
			this.getJson<AwcMetar[]>(`${API}/metar`, icao),
			this.getJson<AwcTaf[]>(`${API}/taf`, icao),
		]);
		const station: Station = {
			at: Date.now(),
			metar: metars.find(m => m.icaoId === icao) ?? null,
			taf: tafs.find(t => t.icaoId === icao) ?? null,
		};
		this.cache.set(icao, station);
		// キャッシュが増えすぎないように、古いものを捨てる
		if (this.cache.size > 200) {
			for (const [k, v] of this.cache) if (Date.now() - v.at >= CACHE_MS) this.cache.delete(k);
		}
		return station;
	}

	/** API を呼ぶ。地点が無いと本文が空（204）で返るので、空の配列にする */
	@bindThis
	private async getJson<T extends unknown[]>(url: string, icao: string): Promise<T> {
		const body = await got.get(url, {
			searchParams: { ids: icao, format: 'json' },
			headers: { 'user-agent': USER_AGENT },
			timeout: { request: 10_000 },
			retry: { limit: 1 },
		}).text();
		if (body.trim() === '') return [] as unknown as T;
		const parsed = JSON.parse(body);
		return (Array.isArray(parsed) ? parsed : []) as T;
	}
}
