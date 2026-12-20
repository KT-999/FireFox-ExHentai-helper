/**
 * 網址與縮圖安全驗證及圖庫 ID 解析模組（Firefox 專用共用核心）
 */

export const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * 檢查網址主機名稱是否屬於受信任的 ExHentai / E-Hentai 或本機測試環境網域
 * @param {string} hostname - 網址主機名稱
 * @param {boolean} [allowCdn=false] - 是否額外允許圖片 CDN 網域（ehgt.org / hath.network）
 * @returns {boolean}
 */
export function isTrustedExhHost(hostname, allowCdn = false) {
    const host = String(hostname || '').toLowerCase();
    if (
        host === 'exhentai.org' ||
        host.endsWith('.exhentai.org') ||
        host === 'e-hentai.org' ||
        host.endsWith('.e-hentai.org') ||
        host === '127.0.0.1' ||
        host === 'localhost'
    ) {
        return true;
    }
    if (
        allowCdn &&
        (host === 'ehgt.org' || host.endsWith('.ehgt.org') || host.endsWith('.hath.network'))
    ) {
        return true;
    }
    return false;
}

/**
 * 驗證並清理畫廊或閱讀頁網址，防止 javascript: 等惡意協定或外部釣魚連結注入
 * @param {unknown} rawUrl - 原始網址
 * @returns {string} 驗證通過的完整網址，否則回傳空字串
 */
export function sanitizeGalleryUrl(rawUrl) {
    if (typeof rawUrl !== 'string') return '';
    const trimmed = rawUrl.trim();
    if (!trimmed) return '';
    try {
        const parsed = new URL(trimmed);
        if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || !isTrustedExhHost(parsed.hostname, false)) {
            return '';
        }
        return parsed.href;
    } catch {
        return '';
    }
}

/**
 * 驗證並清理縮圖網址，僅允許受信任網域（含圖片 CDN）之 http/https 網址或安全點陣圖 Data URI
 * @param {unknown} rawUrl - 原始縮圖網址
 * @returns {string} 驗證通過的縮圖網址，否則回傳空字串
 */
export function sanitizeThumbnailUrl(rawUrl) {
    if (typeof rawUrl !== 'string') return '';
    const trimmed = rawUrl.trim();
    if (!trimmed) return '';
    if (/^data:image\/(?:png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) {
        return trimmed;
    }
    try {
        const parsed = new URL(trimmed);
        if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || !isTrustedExhHost(parsed.hostname, true)) {
            return '';
        }
        return parsed.href;
    } catch {
        return '';
    }
}

/**
 * 驗證並清理種子下載 (.torrent) 連結，允許 ExHentai / E-Hentai / ehtracker.org 與本機測試伺服器
 * @param {unknown} rawUrl - 原始種子網址
 * @returns {string} 驗證通過的完整網址，否則回傳空字串
 */
export function sanitizeTorrentUrl(rawUrl) {
    if (typeof rawUrl !== 'string') return '';
    const trimmed = rawUrl.trim();
    if (!trimmed) return '';
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
        const host = parsed.hostname.toLowerCase();
        if (isTrustedExhHost(host, false) || host === 'ehtracker.org' || host.endsWith('.ehtracker.org')) {
            return parsed.href;
        }
        return '';
    } catch {
        return '';
    }
}

/**
 * 從畫廊網址中提取圖庫 ID (gid) 與 token
 * @param {unknown} url - 畫廊網址
 * @returns {{gid: string, token: string}|null}
 */
export function extractGalleryIdAndToken(url) {
    if (!url) return null;
    const match = String(url).match(/\/g\/(\d+)\/([a-z0-9]+)/i);
    return match ? { gid: match[1], token: match[2] } : null;
}

/**
 * 從畫廊網址中提取圖庫 ID (gid)
 * @param {unknown} url - 畫廊網址
 * @returns {string|null}
 */
export function extractGalleryIdFromUrl(url) {
    if (!url) return null;
    const match = String(url).match(/\/g\/(\d+)\//);
    return match ? match[1] : null;
}
