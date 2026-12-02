type Config = {
	host: string;
	serverName?: string;
	i: string;
	master?: string;
	wsUrl: string;
	apiUrl: string;
	keywordEnabled: boolean;
	reversiEnabled: boolean;
	notingEnabled: boolean;
	chartEnabled: boolean;
	serverMonitoring: boolean;
	checkEmojisEnabled?: boolean;
	checkEmojisAtOnce?: boolean;
	geminiProApiKey?: string;
	pLaMoApiKey?: string;
	prompt?: string;
	aichatRandomTalkEnabled?: boolean;
	aichatRandomTalkProbability?: string;
	aichatRandomTalkIntervalMinutes?: string;
	aichatGroundingWithGoogleSearchAlwaysEnabled?: boolean;
	/** METAR の定期投稿（既定 true。false で止める） */
	metarAutoPostEnabled?: boolean;
	/** METAR の定期投稿の間隔（分。既定 180） */
	metarAutoPostIntervalMinutes?: number;
	/** METAR の定期投稿の公開範囲（public / home。既定は藍のほかの投稿と同じ＝指定なし） */
	metarAutoPostVisibility?: string;
	mecab?: string;
	mecabDic?: string;
	memoryDir?: string;
};

import config from '../config.json' with { type: 'json' };

config.wsUrl = config.host.replace('http', 'ws');
config.apiUrl = config.host + '/api';

export default config as Config;
