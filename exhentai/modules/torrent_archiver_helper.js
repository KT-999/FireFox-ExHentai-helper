/**
 * 種子 (.torrent) 與 H@H 歸檔 (archiver.php) 輔助面板模組
 * - 支援從畫廊詳情頁、網格視圖卡片與快速預覽抽屜一鍵開啟。
 * - 自動解析 gallerytorrents.php 列出可用 .torrent 檔案資訊與直連下載按鈕。
 * - 自動解析 archiver.php 並提供一鍵觸發 Hentai@Home (H@H) 客戶端遠端下載（原圖與各解析度）及開啟原生歸檔視窗。
 */
import {
    fetchAndParsePage,
    getI18nMessages,
    sanitizeSafeGalleryUrl,
} from './utils.js';
import {
    sanitizeTorrentUrl,
    extractGalleryIdAndToken,
} from '../shared/url_validator.js';

const HELPER_BACKDROP_ID = 'exh-archive-helper-backdrop';
const HELPER_MODAL_ID = 'exh-archive-helper-modal';
const HELPER_STYLE_ID = 'exh-archive-helper-style';

let helperGenerationId = 0;
let activeHelperAbortController = null;
let hasBoundHelperEscListener = false;

/**
 * 注入種子與 H@H 歸檔輔助面板的 CSS 樣式
 */
function ensureArchiveHelperStyles() {
    if (document.getElementById(HELPER_STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = HELPER_STYLE_ID;
    style.textContent = `
        #${HELPER_BACKDROP_ID} {
            position: fixed;
            inset: 0;
            background: rgba(0, 0, 0, 0.62);
            z-index: 10040;
            display: flex;
            align-items: center;
            justify-content: center;
            padding: 16px;
            box-sizing: border-box;
        }
        #${HELPER_MODAL_ID} {
            width: min(620px, 95vw);
            max-height: 86vh;
            background: #1e2026;
            color: #e5e7eb;
            border: 1px solid #4b5563;
            border-radius: 10px;
            box-shadow: 0 16px 40px rgba(0, 0, 0, 0.65);
            display: flex;
            flex-direction: column;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            font-size: 13px;
            overflow: hidden;
        }
        .exh-arch-header {
            padding: 12px 16px;
            background: #17191e;
            border-bottom: 1px solid #374151;
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 10px;
        }
        .exh-arch-title {
            margin: 0;
            font-size: 15px;
            font-weight: 700;
            color: #f9fafb;
        }
        #exh-archive-helper-close-btn {
            background: rgba(255, 255, 255, 0.08);
            color: #d1d5db;
            border: 1px solid #4b5563;
            border-radius: 6px;
            width: 28px;
            height: 28px;
            font-size: 17px;
            line-height: 1;
            cursor: pointer;
        }
        #exh-archive-helper-close-btn:hover {
            background: rgba(239, 68, 68, 0.28);
            color: #fff;
            border-color: #ef4444;
        }
        .exh-arch-body {
            padding: 14px 16px 18px;
            overflow-y: auto;
            display: flex;
            flex-direction: column;
            gap: 16px;
        }
        .exh-arch-section-head {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            border-bottom: 1px solid #2e333d;
            padding-bottom: 6px;
            margin-bottom: 8px;
        }
        .exh-arch-section-title {
            font-size: 13px;
            font-weight: 700;
            color: #93c5fd;
        }
        .exh-arch-native-link {
            font-size: 12px;
            color: #9ca3af;
            text-decoration: none;
        }
        .exh-arch-native-link:hover {
            color: #fff;
            text-decoration: underline;
        }
        .exh-torrent-list {
            display: flex;
            flex-direction: column;
            gap: 8px;
        }
        .exh-torrent-item {
            background: #272a33;
            border: 1px solid #3f4451;
            border-radius: 7px;
            padding: 9px 12px;
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 10px;
        }
        .exh-torrent-meta {
            flex: 1;
            min-width: 0;
        }
        .exh-torrent-name {
            font-weight: 600;
            color: #f3f4f6;
            margin-bottom: 3px;
            word-break: break-word;
        }
        .exh-torrent-stats {
            font-size: 11px;
            color: #9ca3af;
        }
        .exh-torrent-dl-link {
            background: rgba(16, 185, 129, 0.2);
            color: #6ee7b7 !important;
            border: 1px solid rgba(52, 211, 153, 0.5);
            border-radius: 5px;
            padding: 4px 10px;
            font-size: 12px;
            font-weight: 600;
            text-decoration: none !important;
            white-space: nowrap;
            flex-shrink: 0;
        }
        .exh-torrent-dl-link:hover {
            background: rgba(16, 185, 129, 0.35);
            color: #fff !important;
        }
        .exh-hath-grid {
            display: flex;
            flex-wrap: wrap;
            gap: 8px;
        }
        .exh-hath-res-btn {
            background: rgba(59, 130, 246, 0.18);
            color: #bfdbfe;
            border: 1px solid rgba(59, 130, 246, 0.5);
            border-radius: 6px;
            padding: 6px 12px;
            font-size: 12px;
            font-weight: 600;
            cursor: pointer;
            display: inline-flex;
            flex-direction: column;
            align-items: center;
            gap: 2px;
            min-width: 88px;
        }
        .exh-hath-res-btn:hover:not(:disabled) {
            background: #2563eb;
            color: #fff;
        }
        .exh-hath-res-btn:disabled {
            opacity: 0.45;
            cursor: not-allowed;
        }
        .exh-hath-cost {
            font-size: 10px;
            opacity: 0.85;
            font-weight: 400;
        }
        #exh-archiver-result-msg {
            margin-top: 8px;
            font-size: 12px;
            line-height: 1.4;
        }
    `;
    document.head.appendChild(style);
}

/**
 * 從 onclick="return popUp('https://...', ...)" 或 href 屬性提取網址
 * @param {Element|null} anchor - 連結元素
 * @param {string} baseUrl - 基準網址
 * @returns {string}
 */
function extractPopupOrHrefUrl(anchor, baseUrl) {
    if (!anchor) return '';
    const onclickAttr = anchor.getAttribute('onclick') || '';
    const popupMatch = onclickAttr.match(/popUp\(\s*['"]([^'"]+)['"]/i);
    const raw = (popupMatch?.[1] || anchor.getAttribute('href') || '').replace(/&amp;/g, '&');
    if (!raw || raw === '#') return '';
    try {
        return sanitizeSafeGalleryUrl(new URL(raw, baseUrl).href);
    } catch {
        return '';
    }
}

/**
 * 從畫廊網址與（可選）畫廊詳情頁 Document 解析 gallerytorrents.php 與 archiver.php 的完整網址
 * @param {string} safeGalleryUrl - 經安全驗證的畫廊網址
 * @param {Document|null} [galleryDoc=null] - 畫廊詳情頁 Document
 * @returns {{torrentPageUrl: string, archiverPageUrl: string}|null}
 */
export function resolveTorrentAndArchiverUrls(safeGalleryUrl, galleryDoc = null) {
    const parsedIds = extractGalleryIdAndToken(safeGalleryUrl);
    if (!parsedIds) return null;

    const origin = new URL(safeGalleryUrl).origin;
    let torrentPageUrl = `${origin}/gallerytorrents.php?gid=${parsedIds.gid}&t=${parsedIds.token}`;
    let archiverPageUrl = `${origin}/archiver.php?gid=${parsedIds.gid}&token=${parsedIds.token}`;

    if (galleryDoc) {
        const gd5Anchors = Array.from(galleryDoc.querySelectorAll('#gd5 a, a[onclick*="gallerytorrents.php"], a[onclick*="archiver.php"]'));
        for (const a of gd5Anchors) {
            const candidate = extractPopupOrHrefUrl(a, safeGalleryUrl);
            if (!candidate) continue;
            if (candidate.includes('gallerytorrents.php')) {
                torrentPageUrl = candidate;
            } else if (candidate.includes('archiver.php')) {
                archiverPageUrl = candidate;
            }
        }
    }

    return { torrentPageUrl, archiverPageUrl };
}

/**
 * 從 gallerytorrents.php Document 解析所有可用的種子項目清單
 * @param {Document|null} doc - gallerytorrents.php Document
 * @param {string} baseUrl - 基準網址
 * @returns {Array<{name: string, url: string, statsText: string}>}
 */
export function parseTorrentListFromDoc(doc, baseUrl) {
    if (!doc) return [];
    const results = [];
    const seenUrls = new Set();

    const anchors = doc.querySelectorAll('a[href*=".torrent"]');
    anchors.forEach(a => {
        let resolved = '';
        try {
            resolved = sanitizeTorrentUrl(new URL(a.getAttribute('href') || '', baseUrl).href);
        } catch (_) {}
        if (!resolved || seenUrls.has(resolved)) return;
        seenUrls.add(resolved);

        const name = (a.textContent || 'download.torrent').trim();
        const containerTable = a.closest('table') || a.closest('form');
        let statsText = '';
        if (containerTable) {
            const rawText = containerTable.textContent.replace(/\s+/g, ' ').trim();
            const sizeMatch = rawText.match(/Size:\s*([0-9.]+\s*[KMGT]?i?B)/i);
            const seedsMatch = rawText.match(/Seeds:\s*(\d+)/i);
            const peersMatch = rawText.match(/Peers:\s*(\d+)/i);
            const dlMatch = rawText.match(/Downloads:\s*(\d+)/i);
            const parts = [];
            if (sizeMatch) parts.push(`Size: ${sizeMatch[1]}`);
            if (seedsMatch) parts.push(`Seeds: ${seedsMatch[1]}`);
            if (peersMatch) parts.push(`Peers: ${peersMatch[1]}`);
            if (dlMatch) parts.push(`DL: ${dlMatch[1]}`);
            statsText = parts.join(' · ');
        }

        results.push({ name, url: resolved, statsText });
    });

    return results;
}

/**
 * 從 archiver.php Document 解析支援的 H@H 遠端下載解析度選項
 * @param {Document|null} doc - archiver.php Document
 * @param {string} origLabel - 「H@H 原圖」多語系標籤
 * @returns {Array<{resKey: string, label: string, cost: string}>}
 */
export function parseArchiverHathOptionsFromDoc(doc, origLabel = 'H@H 原圖') {
    const options = [];
    const seen = new Set();

    if (doc) {
        // 解析 onclick="document.getElementById('hathdl_xres').value='org'" 或 td 內的解析度連結
        const triggers = doc.querySelectorAll('[onclick*="hathdl_xres"], button[data-hath-res], a[data-hath-res]');
        triggers.forEach(el => {
            const onclickAttr = el.getAttribute('onclick') || '';
            const match = onclickAttr.match(/value\s*=\s*['"]([^'"]+)['"]/i);
            const resKey = (el.getAttribute('data-hath-res') || match?.[1] || '').trim();
            if (!resKey || seen.has(resKey)) return;
            seen.add(resKey);

            const cell = el.closest('td') || el.parentElement;
            const cellText = (cell?.textContent || '').replace(/\s+/g, ' ').trim();
            const costMatch = cellText.match(/(Free|[0-9,]+\s*GP)/i);
            const label = resKey === 'org' ? origLabel : `H@H ${resKey}x`;
            options.push({
                resKey,
                label,
                cost: costMatch ? costMatch[1] : '',
            });
        });
    }

    if (options.length === 0) {
        return [
            { resKey: 'org', label: origLabel, cost: '' },
            { resKey: '800', label: 'H@H 800x', cost: '' },
            { resKey: '1280', label: 'H@H 1280x', cost: '' },
            { resKey: '1600', label: 'H@H 1600x', cost: '' },
            { resKey: '2400', label: 'H@H 2400x', cost: '' },
        ];
    }
    return options;
}

/**
 * 處理按下 Escape 關閉種子／H@H 輔助面板
 * @param {KeyboardEvent} event - 鍵盤事件
 */
function handleArchiveHelperKeyDown(event) {
    if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeArchiveHelperModal();
    }
}

/**
 * 關閉並移除種子／H@H 輔助面板，中止未完成請求並卸載鍵盤監聽器
 */
export function closeArchiveHelperModal() {
    helperGenerationId += 1;
    if (activeHelperAbortController) {
        activeHelperAbortController.abort();
        activeHelperAbortController = null;
    }
    if (hasBoundHelperEscListener) {
        document.removeEventListener('keydown', handleArchiveHelperKeyDown, true);
        hasBoundHelperEscListener = false;
    }
    const backdrop = document.getElementById(HELPER_BACKDROP_ID);
    if (backdrop) backdrop.remove();
}

/**
 * 送出 H@H 遠端下載 POST 請求至 archiver.php 並回傳伺服器回應摘要
 * @param {string} archiverPageUrl - archiver.php 完整網址
 * @param {string} resKey - 解析度代碼（例如 'org', '1280'）
 * @returns {Promise<{ok: boolean, detail: string}>}
 */
async function triggerHathRemoteDownload(archiverPageUrl, resKey) {
    const safeArchiverUrl = sanitizeSafeGalleryUrl(archiverPageUrl);
    if (!safeArchiverUrl || !resKey) {
        return { ok: false, detail: '' };
    }
    const formData = new URLSearchParams();
    formData.set('hathdl_xres', resKey);

    const resp = await fetch(safeArchiverUrl, {
        method: 'POST',
        credentials: 'include',
        headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: formData.toString(),
    });
    if (!resp.ok) {
        return { ok: false, detail: `HTTP ${resp.status}` };
    }
    const html = await resp.text();
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const msgNode = doc.querySelector('#db p strong, #db p, p');
    const detail = (msgNode?.textContent || resKey).replace(/\s+/g, ' ').trim().slice(0, 140);
    return { ok: true, detail: detail || resKey };
}

/**
 * 開啟指定畫廊的種子 (.torrent) 與 H@H 歸檔 (archiver.php) 輔助面板
 * @param {string} rawGalleryUrl - 畫廊網址
 * @param {Document|null} [currentGalleryDoc=null] - 若目前位於畫廊詳情頁，可直接傳入 document 免重複抓取首頁
 * @returns {Promise<boolean>}
 */
export async function openTorrentArchiverHelperModal(rawGalleryUrl, currentGalleryDoc = null) {
    const safeGalleryUrl = sanitizeSafeGalleryUrl(rawGalleryUrl);
    if (!safeGalleryUrl) return false;

    ensureArchiveHelperStyles();
    const currentGen = ++helperGenerationId;
    if (activeHelperAbortController) {
        activeHelperAbortController.abort();
    }
    const abortController = new AbortController();
    activeHelperAbortController = abortController;

    const i18n = await getI18nMessages([
        'archiveHelperModalTitle',
        'archiveHelperLoading',
        'archiveHelperLoadFailed',
        'archiveHelperTorrentsSection',
        'archiveHelperNoTorrents',
        'archiveHelperDownloadTorrent',
        'archiveHelperOpenTorrentPage',
        'archiveHelperHathSection',
        'archiveHelperOpenArchiverPage',
        'archiveHelperHathOriginal',
        'archiveHelperHathQueued',
        'archiveHelperHathFailed',
        'quickPeekCloseTitle',
    ]);
    if (currentGen !== helperGenerationId) return false;

    let backdrop = document.getElementById(HELPER_BACKDROP_ID);
    if (!backdrop) {
        backdrop = document.createElement('div');
        backdrop.id = HELPER_BACKDROP_ID;
        backdrop.addEventListener('click', (e) => {
            if (e.target === backdrop) {
                closeArchiveHelperModal();
            }
        });
        document.body.appendChild(backdrop);
    }

    if (!hasBoundHelperEscListener) {
        document.addEventListener('keydown', handleArchiveHelperKeyDown, true);
        hasBoundHelperEscListener = true;
    }

    while (backdrop.firstChild) backdrop.removeChild(backdrop.firstChild);

    const modal = document.createElement('div');
    modal.id = HELPER_MODAL_ID;
    modal.dataset.state = 'loading';

    const header = document.createElement('div');
    header.className = 'exh-arch-header';

    const titleEl = document.createElement('h3');
    titleEl.className = 'exh-arch-title';
    titleEl.textContent = i18n.archiveHelperModalTitle || '🧲 種子與 H@H 歸檔輔助';

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.id = 'exh-archive-helper-close-btn';
    closeBtn.textContent = '×';
    closeBtn.title = i18n.quickPeekCloseTitle || '關閉 (Esc)';
    closeBtn.addEventListener('click', closeArchiveHelperModal);

    header.appendChild(titleEl);
    header.appendChild(closeBtn);

    const body = document.createElement('div');
    body.className = 'exh-arch-body';

    const loadingDiv = document.createElement('div');
    loadingDiv.style.textAlign = 'center';
    loadingDiv.style.padding = '24px 12px';
    loadingDiv.style.color = '#9ca3af';
    loadingDiv.textContent = i18n.archiveHelperLoading || '正在讀取種子與歸檔資訊...';
    body.appendChild(loadingDiv);

    modal.appendChild(header);
    modal.appendChild(body);
    backdrop.appendChild(modal);

    try {
        let galleryDoc = currentGalleryDoc;
        if (!galleryDoc) {
            galleryDoc = await fetchAndParsePage(safeGalleryUrl, 2, abortController.signal);
        }
        if (currentGen !== helperGenerationId || abortController.signal.aborted) return false;

        const endpoints = resolveTorrentAndArchiverUrls(safeGalleryUrl, galleryDoc);
        if (!endpoints) {
            throw new Error('Cannot resolve gallery gid/token');
        }

        const [torrentDoc, archiverDoc] = await Promise.all([
            fetchAndParsePage(endpoints.torrentPageUrl, 2, abortController.signal),
            fetchAndParsePage(endpoints.archiverPageUrl, 2, abortController.signal),
        ]);
        if (currentGen !== helperGenerationId || abortController.signal.aborted || !modal.isConnected) {
            return false;
        }

        const torrents = parseTorrentListFromDoc(torrentDoc, endpoints.torrentPageUrl);
        const hathOptions = parseArchiverHathOptionsFromDoc(
            archiverDoc,
            i18n.archiveHelperHathOriginal || 'H@H 原圖'
        );

        while (body.firstChild) body.removeChild(body.firstChild);

        // 區塊 1：種子檔案 (.torrent)
        const torrentSection = document.createElement('div');
        const torrentHead = document.createElement('div');
        torrentHead.className = 'exh-arch-section-head';

        const torrentTitle = document.createElement('span');
        torrentTitle.className = 'exh-arch-section-title';
        torrentTitle.textContent = `${i18n.archiveHelperTorrentsSection || '種子檔案 (.torrent)'} (${torrents.length})`;

        const openTorrentLink = document.createElement('a');
        openTorrentLink.id = 'exh-open-native-torrent-link';
        openTorrentLink.className = 'exh-arch-native-link';
        openTorrentLink.href = endpoints.torrentPageUrl;
        openTorrentLink.target = '_blank';
        openTorrentLink.rel = 'noopener noreferrer';
        openTorrentLink.textContent = i18n.archiveHelperOpenTorrentPage || '開啟原生種子頁 ↗';

        torrentHead.appendChild(torrentTitle);
        torrentHead.appendChild(openTorrentLink);
        torrentSection.appendChild(torrentHead);

        if (torrents.length === 0) {
            const emptyMsg = document.createElement('div');
            emptyMsg.style.color = '#9ca3af';
            emptyMsg.style.fontSize = '12px';
            emptyMsg.textContent = i18n.archiveHelperNoTorrents || '此畫廊目前沒有可用的種子檔。';
            torrentSection.appendChild(emptyMsg);
        } else {
            const listEl = document.createElement('div');
            listEl.className = 'exh-torrent-list';
            torrents.forEach(item => {
                const row = document.createElement('div');
                row.className = 'exh-torrent-item';

                const metaDiv = document.createElement('div');
                metaDiv.className = 'exh-torrent-meta';

                const nameDiv = document.createElement('div');
                nameDiv.className = 'exh-torrent-name';
                nameDiv.textContent = item.name;
                metaDiv.appendChild(nameDiv);

                if (item.statsText) {
                    const statsDiv = document.createElement('div');
                    statsDiv.className = 'exh-torrent-stats';
                    statsDiv.textContent = item.statsText;
                    metaDiv.appendChild(statsDiv);
                }

                const dlLink = document.createElement('a');
                dlLink.className = 'exh-torrent-dl-link';
                dlLink.href = item.url;
                dlLink.target = '_blank';
                dlLink.rel = 'noopener noreferrer';
                dlLink.textContent = i18n.archiveHelperDownloadTorrent || '⬇ 下載 .torrent';

                row.appendChild(metaDiv);
                row.appendChild(dlLink);
                listEl.appendChild(row);
            });
            torrentSection.appendChild(listEl);
        }
        body.appendChild(torrentSection);

        // 區塊 2：H@H 客戶端遠端下載與歸檔 (archiver.php)
        const hathSection = document.createElement('div');
        const hathHead = document.createElement('div');
        hathHead.className = 'exh-arch-section-head';

        const hathTitle = document.createElement('span');
        hathTitle.className = 'exh-arch-section-title';
        hathTitle.textContent = i18n.archiveHelperHathSection || 'H@H 客戶端遠端下載與歸檔 (archiver.php)';

        const openArchiverLink = document.createElement('a');
        openArchiverLink.id = 'exh-open-native-archiver-link';
        openArchiverLink.className = 'exh-arch-native-link';
        openArchiverLink.href = endpoints.archiverPageUrl;
        openArchiverLink.target = '_blank';
        openArchiverLink.rel = 'noopener noreferrer';
        openArchiverLink.textContent = i18n.archiveHelperOpenArchiverPage || '開啟原生歸檔視窗 ↗';

        hathHead.appendChild(hathTitle);
        hathHead.appendChild(openArchiverLink);
        hathSection.appendChild(hathHead);

        const hathGrid = document.createElement('div');
        hathGrid.className = 'exh-hath-grid';

        const resultMsg = document.createElement('div');
        resultMsg.id = 'exh-archiver-result-msg';

        hathOptions.forEach(opt => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'exh-hath-res-btn';
            btn.dataset.res = opt.resKey;

            const labelSpan = document.createElement('span');
            labelSpan.textContent = opt.label;
            btn.appendChild(labelSpan);

            if (opt.cost) {
                const costSpan = document.createElement('span');
                costSpan.className = 'exh-hath-cost';
                costSpan.textContent = opt.cost;
                btn.appendChild(costSpan);
            }

            btn.addEventListener('click', async () => {
                btn.disabled = true;
                try {
                    const res = await triggerHathRemoteDownload(endpoints.archiverPageUrl, opt.resKey);
                    if (res.ok) {
                        resultMsg.style.color = '#6ee7b7';
                        resultMsg.textContent = (i18n.archiveHelperHathQueued || '✅ 已送出 H@H 下載請求：{detail}')
                            .replace('{detail}', res.detail || opt.resKey);
                    } else {
                        resultMsg.style.color = '#fca5a5';
                        resultMsg.textContent = i18n.archiveHelperHathFailed || '❌ 送出 H@H 請求失敗';
                    }
                } catch (_) {
                    resultMsg.style.color = '#fca5a5';
                    resultMsg.textContent = i18n.archiveHelperHathFailed || '❌ 送出 H@H 請求失敗';
                } finally {
                    btn.disabled = false;
                }
            });

            hathGrid.appendChild(btn);
        });

        hathSection.appendChild(hathGrid);
        hathSection.appendChild(resultMsg);
        body.appendChild(hathSection);

        modal.dataset.state = 'ready';
        return true;
    } catch (error) {
        if (currentGen !== helperGenerationId || abortController.signal.aborted) return false;
        console.error('[ExH] 載入種子與 H@H 輔助面板失敗:', error);
        modal.dataset.state = 'error';
        loadingDiv.textContent = i18n.archiveHelperLoadFailed || '❌ 無法讀取種子或歸檔頁面';
        return false;
    }
}
