/**
 * 單一真相設定結構、語系白名單與設定值驗證模組（Firefox 專用共用核心）
 */

export const SUPPORTED_UI_LANGUAGES = Object.freeze([
    'auto',
    'zh_TW',
    'en',
    'ja',
    'ko',
    'es',
    'de',
    'fr',
    'pt_BR',
    'ru',
]);

export const VALID_UI_LANGUAGES = new Set(SUPPORTED_UI_LANGUAGES);

export const VALID_READER_MODES = new Set(['horizontal', 'vertical', 'default']);
export const VALID_THEME_MODES = new Set(['system', 'light', 'dark']);

export const DEFAULT_HOTKEYS = Object.freeze({
    keyPrev: 'a',
    keyNext: 'd',
    keyFit: 's',
    keyFullScreen: 'f',
    keyZoomIn: '=',
    keyZoomOut: '-',
    keyZoomReset: '0',
    keyReload: 'r',
    keyHide: 'q',
    keyExit: 'e',
    keyClear: 'w',
});

export const DEFAULT_SETTINGS = Object.freeze({
    enableGridView: false,
    gridColumns: 5,
    readerMode: 'horizontal',
    preloadCount: 3,
    cacheSize: 50,
    maxHistoryCount: 200,
    fitToWindow: true,
    fullScreenImage: false,
    imageZoomScale: 100,
    readerBrightness: 100,
    hidePreviewBar: false,
    doublePageMode: false,
    doublePageCoverSingle: true,
    doublePageAutoSpread: true,
    enableWheelFlip: true,
    enableClickFlip: false,
    preferOriginalDownload: false,
    hideCompletedInGrid: false,
    reverseReadingDirection: false,
    themeMode: 'system',
    uiLanguage: 'auto',
    ...DEFAULT_HOTKEYS,
});

export const DEFAULT_CONTENT_SETTINGS = Object.freeze({
    enableGridView: DEFAULT_SETTINGS.enableGridView,
    gridColumns: DEFAULT_SETTINGS.gridColumns,
    readerMode: DEFAULT_SETTINGS.readerMode,
    fitToWindow: DEFAULT_SETTINGS.fitToWindow,
    fullScreenImage: DEFAULT_SETTINGS.fullScreenImage,
    imageZoomScale: DEFAULT_SETTINGS.imageZoomScale,
    readerBrightness: DEFAULT_SETTINGS.readerBrightness,
    hidePreviewBar: DEFAULT_SETTINGS.hidePreviewBar,
    doublePageMode: DEFAULT_SETTINGS.doublePageMode,
    doublePageCoverSingle: DEFAULT_SETTINGS.doublePageCoverSingle,
    doublePageAutoSpread: DEFAULT_SETTINGS.doublePageAutoSpread,
    enableWheelFlip: DEFAULT_SETTINGS.enableWheelFlip,
    enableClickFlip: DEFAULT_SETTINGS.enableClickFlip,
    preferOriginalDownload: DEFAULT_SETTINGS.preferOriginalDownload,
    hideCompletedInGrid: DEFAULT_SETTINGS.hideCompletedInGrid,
    reverseReadingDirection: DEFAULT_SETTINGS.reverseReadingDirection,
    preloadCount: DEFAULT_SETTINGS.preloadCount,
    themeMode: DEFAULT_SETTINGS.themeMode,
    ...DEFAULT_HOTKEYS,
});

export const DEFAULT_POPUP_SETTINGS = Object.freeze({
    enableGridView: DEFAULT_SETTINGS.enableGridView,
    gridColumns: DEFAULT_SETTINGS.gridColumns,
    readerMode: DEFAULT_SETTINGS.readerMode,
    preloadCount: DEFAULT_SETTINGS.preloadCount,
    cacheSize: DEFAULT_SETTINGS.cacheSize,
    maxHistoryCount: DEFAULT_SETTINGS.maxHistoryCount,
    fitToWindow: DEFAULT_SETTINGS.fitToWindow,
    fullScreenImage: DEFAULT_SETTINGS.fullScreenImage,
    hidePreviewBar: DEFAULT_SETTINGS.hidePreviewBar,
    doublePageMode: DEFAULT_SETTINGS.doublePageMode,
    doublePageCoverSingle: DEFAULT_SETTINGS.doublePageCoverSingle,
    doublePageAutoSpread: DEFAULT_SETTINGS.doublePageAutoSpread,
    enableWheelFlip: DEFAULT_SETTINGS.enableWheelFlip,
    enableClickFlip: DEFAULT_SETTINGS.enableClickFlip,
    preferOriginalDownload: DEFAULT_SETTINGS.preferOriginalDownload,
    readerBrightness: DEFAULT_SETTINGS.readerBrightness,
    reverseReadingDirection: DEFAULT_SETTINGS.reverseReadingDirection,
    themeMode: DEFAULT_SETTINGS.themeMode,
    uiLanguage: DEFAULT_SETTINGS.uiLanguage,
});

export const DEFAULT_BACKGROUND_SETTINGS = Object.freeze({
    cacheSize: DEFAULT_SETTINGS.cacheSize,
    maxHistoryCount: DEFAULT_SETTINGS.maxHistoryCount,
    uiLanguage: DEFAULT_SETTINGS.uiLanguage,
});

export const SETTINGS_KEYS = Object.freeze(Object.keys(DEFAULT_SETTINGS));

export const SETTING_VALIDATORS = Object.freeze({
    enableGridView: v => (typeof v === 'boolean' ? v : undefined),
    gridColumns: v => (Number.isInteger(v) && v >= 2 && v <= 10 ? v : undefined),
    readerMode: v => (VALID_READER_MODES.has(v) ? v : undefined),
    preloadCount: v => (Number.isInteger(v) && v >= 0 && v <= 20 ? v : undefined),
    cacheSize: v => (Number.isInteger(v) && v >= 10 && v <= 500 ? v : undefined),
    maxHistoryCount: v => (Number.isInteger(v) && v >= 10 && v <= 2000 ? v : undefined),
    fitToWindow: v => (typeof v === 'boolean' ? v : undefined),
    fullScreenImage: v => (typeof v === 'boolean' ? v : undefined),
    imageZoomScale: v => (Number.isFinite(v) && v >= 50 && v <= 300 ? Math.round(v) : undefined),
    readerBrightness: v => (Number.isFinite(v) && v >= 60 && v <= 100 ? Math.round(v) : undefined),
    hidePreviewBar: v => (typeof v === 'boolean' ? v : undefined),
    doublePageMode: v => (typeof v === 'boolean' ? v : undefined),
    doublePageCoverSingle: v => (typeof v === 'boolean' ? v : undefined),
    doublePageAutoSpread: v => (typeof v === 'boolean' ? v : undefined),
    enableWheelFlip: v => (typeof v === 'boolean' ? v : undefined),
    enableClickFlip: v => (typeof v === 'boolean' ? v : undefined),
    preferOriginalDownload: v => (typeof v === 'boolean' ? v : undefined),
    hideCompletedInGrid: v => (typeof v === 'boolean' ? v : undefined),
    reverseReadingDirection: v => (typeof v === 'boolean' ? v : undefined),
    themeMode: v => (VALID_THEME_MODES.has(v) ? v : undefined),
    uiLanguage: v => (VALID_UI_LANGUAGES.has(v) ? v : undefined),
});

/**
 * 驗證並清理單一設定值（例如備份匯入或外部設定寫入），無效時回傳 undefined
 * @param {string} key - 設定鍵名
 * @param {unknown} rawValue - 待驗證的原始值
 * @returns {unknown}
 */
export function sanitizeSettingValue(key, rawValue) {
    if (Object.prototype.hasOwnProperty.call(SETTING_VALIDATORS, key)) {
        return SETTING_VALIDATORS[key](rawValue);
    }
    if (
        Object.prototype.hasOwnProperty.call(DEFAULT_HOTKEYS, key) &&
        typeof rawValue === 'string' &&
        rawValue.length >= 1 &&
        rawValue.length <= 20
    ) {
        return rawValue;
    }
    return undefined;
}

/**
 * 驗證並正規化介面語系代碼，若不在支援白名單內則回退為 'auto'
 * @param {unknown} lang - 語系代碼
 * @returns {string}
 */
export function normalizeUiLanguage(lang) {
    return typeof lang === 'string' && VALID_UI_LANGUAGES.has(lang) ? lang : 'auto';
}

/**
 * 將瀏覽器語系代碼轉換為依優先順序嘗試的 _locales 資料夾名稱陣列（支援 zh_* -> zh_TW 與 pt_* -> pt_BR）
 * @param {string} rawLang - 原始語系代碼
 * @returns {string[]}
 */
export function buildLocaleCandidates(rawLang) {
    const locale = String(rawLang || 'en').replace('-', '_');
    const base = locale.split('_')[0].toLowerCase();
    const candidates = [locale];
    if (base === 'zh' && locale !== 'zh_TW') {
        candidates.push('zh_TW');
    } else if (base === 'pt' && locale !== 'pt_BR') {
        candidates.push('pt_BR');
    } else if (base && base !== locale) {
        candidates.push(base);
    }
    return candidates;
}
