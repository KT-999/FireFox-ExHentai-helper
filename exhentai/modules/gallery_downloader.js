/**
 * 整本畫廊打包下載模組 (.cbz / .zip，含 ComicInfo.xml)
 * - 支援從畫廊詳情頁與水平／垂直閱讀器工具列一鍵啟動。
 * - 自動索引全部分頁、可控併發抓圖（預設 3 併發）、破圖自動透過 ?nl= 與 /api.php 換線重試。
 * - 內建純前端無第三方依賴的串流 ZIP 封裝器（STORE 無損直寫 + UTF-8 檔名 + CRC-32），按頁碼順序串流寫入。
 * - 提供即時懸浮進度面板、.cbz / .zip 格式切換與隨時取消（AbortController）機制。
 */
import {
    fetchAndParsePage,
    resolveReloadedImageUrl,
    getI18nMessages,
    sanitizeSafeGalleryUrl,
    extractGalleryIdFromUrl,
} from './utils.js';
import { extractOriginalImageUrlFromDoc } from './reader_shared.js';

const DOWNLOAD_PANEL_ID = 'exh-cbz-progress-panel';
const DOWNLOAD_STYLE_ID = 'exh-cbz-downloader-style';
const DEFAULT_CONCURRENCY = 3;

let activeDownloadSession = null;

/**
 * 預先計算標準 IEEE 802.3 CRC-32 查找表
 * @returns {Uint32Array}
 */
function createCrc32Table() {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++) {
            c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        }
        table[i] = c >>> 0;
    }
    return table;
}

const CRC32_TABLE = createCrc32Table();
const textEncoder = new TextEncoder();

/**
 * 計算位元組陣列的無號 32-bit CRC-32 雜湊值
 * @param {Uint8Array} bytes - 檔案內容位元組
 * @returns {number}
 */
export function computeCrc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
        crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

/**
 * 將 JavaScript Date 轉換為 ZIP 規範的 MS-DOS 日期與時間欄位
 * @param {Date} [date=new Date()] - 時間物件
 * @returns {{dosTime: number, dosDate: number}}
 */
function toDosDateTime(date = new Date()) {
    const year = Math.max(1980, Math.min(2107, date.getFullYear()));
    const dosDate = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
    const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
    return { dosTime, dosDate };
}

/**
 * 建立純前端串流 ZIP / CBZ 寫入器（採用 STORE 模式避免對已壓縮圖片重複編碼，支援 UTF-8 檔名）
 * @returns {{addFile: (name: string, data: Uint8Array) => void, getEntryCount: () => number, finalize: (mimeType?: string) => Blob, clear: () => void}}
 */
export function createStreamingZipWriter() {
    const chunks = [];
    const entries = [];
    let currentOffset = 0;

    /**
     * 將單一檔案串流寫入 ZIP 區塊佇列
     * @param {string} filename - 壓縮檔內的相對檔名
     * @param {Uint8Array} fileBytes - 檔案二進位內容
     */
    function addFile(filename, fileBytes) {
        const data = fileBytes instanceof Uint8Array ? fileBytes : new Uint8Array(fileBytes);
        const nameBytes = textEncoder.encode(filename);
        const crc = computeCrc32(data);
        const { dosTime, dosDate } = toDosDateTime(new Date());

        const localHeader = new Uint8Array(30 + nameBytes.length);
        const view = new DataView(localHeader.buffer);
        view.setUint32(0, 0x04034b50, true); // Local file header signature
        view.setUint16(4, 20, true);         // Version needed to extract (2.0)
        view.setUint16(6, 0x0800, true);     // General purpose bit flag (Bit 11: UTF-8)
        view.setUint16(8, 0, true);          // Compression method: 0 (STORE)
        view.setUint16(10, dosTime, true);
        view.setUint16(12, dosDate, true);
        view.setUint32(14, crc, true);
        view.setUint32(18, data.byteLength, true);
        view.setUint32(22, data.byteLength, true);
        view.setUint16(26, nameBytes.byteLength, true);
        view.setUint16(28, 0, true);         // Extra field length
        localHeader.set(nameBytes, 30);

        const localHeaderOffset = currentOffset;
        chunks.push(localHeader, data);
        currentOffset += localHeader.byteLength + data.byteLength;

        entries.push({
            nameBytes,
            crc,
            size: data.byteLength,
            dosTime,
            dosDate,
            localHeaderOffset,
        });
    }

    /**
     * 取得目前已寫入的檔案數量
     * @returns {number}
     */
    function getEntryCount() {
        return entries.length;
    }

    /**
     * 寫入中央目錄（Central Directory）與結尾紀錄（EOCD），封裝回傳最終 Blob
     * @param {string} [mimeType='application/vnd.comicbook+zip'] - 輸出 MIME 類型
     * @returns {Blob}
     */
    function finalize(mimeType = 'application/vnd.comicbook+zip') {
        const centralDirOffset = currentOffset;
        let centralDirSize = 0;

        for (const entry of entries) {
            const cdHeader = new Uint8Array(46 + entry.nameBytes.byteLength);
            const view = new DataView(cdHeader.buffer);
            view.setUint32(0, 0x02014b50, true); // Central directory file header signature
            view.setUint16(4, 20, true);         // Version made by
            view.setUint16(6, 20, true);         // Version needed to extract
            view.setUint16(8, 0x0800, true);     // UTF-8 flag
            view.setUint16(10, 0, true);         // STORE
            view.setUint16(12, entry.dosTime, true);
            view.setUint16(14, entry.dosDate, true);
            view.setUint32(16, entry.crc, true);
            view.setUint32(20, entry.size, true);
            view.setUint32(24, entry.size, true);
            view.setUint16(28, entry.nameBytes.byteLength, true);
            view.setUint16(30, 0, true);         // Extra field length
            view.setUint16(32, 0, true);         // File comment length
            view.setUint16(34, 0, true);         // Disk number start
            view.setUint16(36, 0, true);         // Internal file attributes
            view.setUint32(38, 0, true);         // External file attributes
            view.setUint32(42, entry.localHeaderOffset, true);
            cdHeader.set(entry.nameBytes, 46);

            chunks.push(cdHeader);
            centralDirSize += cdHeader.byteLength;
            currentOffset += cdHeader.byteLength;
        }

        const eocd = new Uint8Array(22);
        const eocdView = new DataView(eocd.buffer);
        eocdView.setUint32(0, 0x06054b50, true); // End of central directory signature
        eocdView.setUint16(4, 0, true);          // Number of this disk
        eocdView.setUint16(6, 0, true);          // Disk where central directory starts
        eocdView.setUint16(8, entries.length, true);
        eocdView.setUint16(10, entries.length, true);
        eocdView.setUint32(12, centralDirSize, true);
        eocdView.setUint32(16, centralDirOffset, true);
        eocdView.setUint16(20, 0, true);         // Comment length
        chunks.push(eocd);

        return new Blob(chunks, { type: mimeType });
    }

    /**
     * 釋放暫存區塊記憶體（用於取消或下載完成後）
     */
    function clear() {
        chunks.length = 0;
        entries.length = 0;
        currentOffset = 0;
    }

    return { addFile, getEntryCount, finalize, clear };
}

/**
 * 轉義 XML 特殊字元，防止標題或標籤字元破壞 ComicInfo.xml 結構
 * @param {unknown} str - 原始字串
 * @returns {string}
 */
function escapeXml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

/**
 * 將 ExHentai 語言標籤映射為標準 ISO-639-1 語言代碼
 * @param {string[]} languageTags - language 命名空間標籤清單
 * @returns {string}
 */
function mapLanguageIso(languageTags) {
    const joined = (languageTags || []).map(t => t.toLowerCase());
    const mapping = [
        ['chinese', 'zh'],
        ['japanese', 'ja'],
        ['english', 'en'],
        ['korean', 'ko'],
        ['spanish', 'es'],
        ['german', 'de'],
        ['french', 'fr'],
        ['portuguese', 'pt'],
        ['russian', 'ru'],
    ];
    for (const [kw, iso] of mapping) {
        if (joined.some(item => item.includes(kw))) {
            return iso;
        }
    }
    return '';
}

/**
 * 從畫廊詳情頁 DOM 解析標題、上傳者、分類、總頁數與各命名空間標籤
 * @param {Document} doc - 畫廊詳情頁 Document
 * @param {string} galleryUrl - 乾淨的畫廊目錄網址
 * @returns {{galleryId: string, title: string, altTitle: string, uploader: string, category: string, totalImages: number, totalGalleryPages: number, tagsByNs: Record<string, string[]>, webUrl: string}}
 */
export function parseGalleryMetadataFromDoc(doc, galleryUrl) {
    const galleryId = extractGalleryIdFromUrl(galleryUrl) || '';
    const title = (doc.querySelector('#gn')?.textContent || doc.title || `Gallery_${galleryId}`).trim();
    const altTitle = (doc.querySelector('#gj')?.textContent || '').trim();
    const uploader = (doc.querySelector('#gdn a')?.textContent || '').trim();
    const category = (doc.querySelector('#gdc .cn, #gdc .cs')?.textContent || '').trim();

    let totalImages = 0;
    const gpcText = doc.querySelector('p.gpc')?.textContent || '';
    const gpcMatch = gpcText.match(/of\s+([\d,]+)/i);
    if (gpcMatch) {
        totalImages = parseInt(gpcMatch[1].replace(/,/g, ''), 10) || 0;
    }
    if (!totalImages) {
        for (const td of doc.querySelectorAll('#gdd td.gdt2')) {
            const m = td.textContent.match(/([\d,]+)\s*pages/i);
            if (m) {
                totalImages = parseInt(m[1].replace(/,/g, ''), 10) || 0;
                break;
            }
        }
    }

    const pageLinks = doc.querySelectorAll('.ptb td a, .ptt td a');
    const pageNumbers = Array.from(pageLinks)
        .map(a => parseInt(a.textContent.trim(), 10))
        .filter(n => Number.isFinite(n) && n > 0);
    const firstPageCount = doc.querySelectorAll('#gdt a[href*="/s/"]').length;
    const fallbackGalleryPages = (totalImages > 0 && firstPageCount > 0)
        ? Math.max(1, Math.ceil(totalImages / firstPageCount))
        : 1;
    const totalGalleryPages = pageNumbers.length > 0 ? Math.max(...pageNumbers) : fallbackGalleryPages;

    const tagsByNs = {};
    const tagAnchors = doc.querySelectorAll('#taglist a[id^="ta_"]');
    tagAnchors.forEach(a => {
        const onclickAttr = a.getAttribute('onclick') || '';
        const match = onclickAttr.match(/'((?:\\.|[^'\\])*)'/);
        let rawTag = match?.[1]
            ? match[1].replace(/\\'/g, "'").replace(/\\\\/g, '\\')
            : '';
        if (!rawTag) {
            const parentId = a.closest('div[id^="td_"]')?.id || '';
            if (parentId.startsWith('td_')) {
                rawTag = parentId.slice(3).replace(/_/g, ' ');
            }
        }
        if (!rawTag) return;
        const colonIdx = rawTag.indexOf(':');
        const ns = colonIdx > -1 ? rawTag.slice(0, colonIdx).trim().toLowerCase() : 'other';
        const val = colonIdx > -1 ? rawTag.slice(colonIdx + 1).trim() : rawTag.trim();
        if (!val) return;
        if (!tagsByNs[ns]) tagsByNs[ns] = [];
        if (!tagsByNs[ns].includes(val)) {
            tagsByNs[ns].push(val);
        }
    });

    return {
        galleryId,
        title,
        altTitle,
        uploader,
        category,
        totalImages,
        totalGalleryPages,
        tagsByNs,
        webUrl: galleryUrl,
    };
}

/**
 * 依據畫廊中繼資料產生符合 ComicRack / Komga / Kavita 標準的 ComicInfo.xml 內容
 * @param {ReturnType<typeof parseGalleryMetadataFromDoc>} meta - 畫廊中繼資料
 * @param {number} actualPageCount - 實際寫入的圖片總頁數
 * @returns {string}
 */
export function buildComicInfoXml(meta, actualPageCount) {
    const tagsByNs = meta.tagsByNs || {};
    const artists = [...(tagsByNs.artist || []), ...(tagsByNs.group || [])];
    const parodies = tagsByNs.parody || [];
    const characters = tagsByNs.character || [];
    const generalTags = [
        ...(tagsByNs.female || []).map(v => `female:${v}`),
        ...(tagsByNs.male || []).map(v => `male:${v}`),
        ...(tagsByNs.mixed || []).map(v => `mixed:${v}`),
        ...(tagsByNs.cosplay || []).map(v => `cosplay:${v}`),
        ...(tagsByNs.other || []),
    ];
    const langIso = mapLanguageIso(tagsByNs.language || []);
    const notesParts = [];
    if (meta.altTitle) notesParts.push(`Original Title: ${meta.altTitle}`);
    if (meta.uploader) notesParts.push(`Uploader: ${meta.uploader}`);
    if (meta.galleryId) notesParts.push(`Gallery ID: ${meta.galleryId}`);

    const lines = [
        '<?xml version="1.0" encoding="utf-8"?>',
        '<ComicInfo xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">',
        `  <Title>${escapeXml(meta.title)}</Title>`,
    ];
    if (parodies.length > 0) {
        lines.push(`  <Series>${escapeXml(parodies.join(', '))}</Series>`);
    }
    if (artists.length > 0) {
        lines.push(`  <Writer>${escapeXml(artists.join(', '))}</Writer>`);
    }
    if (meta.category) {
        lines.push(`  <Genre>${escapeXml(meta.category)}</Genre>`);
    }
    if (characters.length > 0) {
        lines.push(`  <Characters>${escapeXml(characters.join(', '))}</Characters>`);
    }
    if (generalTags.length > 0) {
        lines.push(`  <Tags>${escapeXml(generalTags.join(', '))}</Tags>`);
    }
    if (langIso) {
        lines.push(`  <LanguageISO>${escapeXml(langIso)}</LanguageISO>`);
    }
    lines.push(`  <PageCount>${Math.max(0, Number(actualPageCount) || 0)}</PageCount>`);
    if (meta.webUrl) {
        lines.push(`  <Web>${escapeXml(meta.webUrl)}</Web>`);
    }
    if (notesParts.length > 0) {
        lines.push(`  <Notes>${escapeXml(notesParts.join(' | '))}</Notes>`);
    }
    lines.push('</ComicInfo>');
    return lines.join('\n');
}

/**
 * 依據圖片網址與回應 Content-Type 推斷副檔名
 * @param {string} imgUrl - 圖片網址
 * @param {string} contentType - HTTP Content-Type 標頭
 * @returns {string}
 */
function detectImageExtension(imgUrl, contentType = '') {
    const ct = String(contentType || '').toLowerCase();
    if (ct.includes('image/png')) return 'png';
    if (ct.includes('image/webp')) return 'webp';
    if (ct.includes('image/gif')) return 'gif';
    if (ct.includes('image/svg')) return 'svg';
    if (ct.includes('image/avif')) return 'avif';
    if (ct.includes('image/jpeg') || ct.includes('image/jpg')) return 'jpg';

    const match = String(imgUrl || '').match(/\.([a-zA-Z0-9]{2,5})(?:[?#]|$)/);
    if (match) {
        const ext = match[1].toLowerCase();
        if (['jpg', 'jpeg', 'png', 'webp', 'gif', 'svg', 'avif'].includes(ext)) {
            return ext === 'jpeg' ? 'jpg' : ext;
        }
    }
    return 'jpg';
}

/**
 * 從閱讀頁 Document 提取圖片網址（若開啟原圖優先且存在原圖連結則回傳原圖，否則回傳 #img）
 * @param {Document|null} doc - 閱讀頁 Document
 * @param {string} [pageUrl=window.location.href] - 閱讀頁網址
 * @returns {string|null}
 */
export function extractTargetImageUrlFromReaderDoc(doc, pageUrl = window.location.href) {
    if (!doc) return null;
    if (window.scriptSettings?.preferOriginalDownload) {
        const safeOrig = extractOriginalImageUrlFromDoc(doc, pageUrl);
        if (safeOrig) {
            return safeOrig;
        }
    }
    return doc.getElementById('img')?.src || null;
}

/**
 * 下載指定圖片網址的二進位內容（優先直接 fetch，若遇跨來源限制則委由背景腳本代抓受信任圖片網域）
 * @param {string} imgUrl - 圖片網址
 * @param {AbortSignal} signal - 中止訊號
 * @returns {Promise<{bytes: Uint8Array, contentType: string}|null>}
 */
async function fetchImageBytesWithFallback(imgUrl, signal) {
    if (!imgUrl || signal?.aborted) return null;
    try {
        const resp = await fetch(imgUrl, { cache: 'no-cache', signal });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const buf = await resp.arrayBuffer();
        if (!buf || buf.byteLength === 0) throw new Error('Empty image response');
        return {
            bytes: new Uint8Array(buf),
            contentType: resp.headers.get('content-type') || '',
        };
    } catch (err) {
        if (signal?.aborted || err?.name === 'AbortError') return null;
        try {
            const bgRes = await browser.runtime.sendMessage({
                type: 'fetch_binary_image',
                url: imgUrl,
            });
            if (signal?.aborted || !bgRes?.success || !bgRes.buffer) return null;
            const bytes = bgRes.buffer instanceof Uint8Array
                ? bgRes.buffer
                : new Uint8Array(bgRes.buffer);
            if (bytes.byteLength === 0) return null;
            return {
                bytes,
                contentType: bgRes.contentType || '',
            };
        } catch (_) {
            return null;
        }
    }
}

/**
 * 抓取單一閱讀頁對應的圖片二進位資料，失敗時自動透過 ?nl= 與 /api.php 換線重試一次
 * @param {string} pageUrl - 閱讀頁網址
 * @param {Map<string, string>|null} preloadedMap - 本地已預載的圖片網址快取
 * @param {AbortSignal} signal - 中止訊號
 * @returns {Promise<{bytes: Uint8Array, ext: string}|null>}
 */
async function downloadSinglePageWithRetry(pageUrl, preloadedMap, signal) {
    if (signal?.aborted) return null;

    let imgUrl = (!window.scriptSettings?.preferOriginalDownload && preloadedMap?.get(pageUrl)) || null;
    if (!imgUrl) {
        const doc = await fetchAndParsePage(pageUrl, 2, signal);
        imgUrl = extractTargetImageUrlFromReaderDoc(doc, pageUrl);
    }

    if (imgUrl) {
        const result = await fetchImageBytesWithFallback(imgUrl, signal);
        if (result) {
            return {
                bytes: result.bytes,
                ext: detectImageExtension(imgUrl, result.contentType),
            };
        }
    }

    if (signal?.aborted) return null;

    // 破圖或節點失效時，自動觸發 ?nl= / /api.php 換線重試
    const reloadedUrl = await resolveReloadedImageUrl(pageUrl, imgUrl || '', signal);
    if (!reloadedUrl || signal?.aborted) return null;

    const retryResult = await fetchImageBytesWithFallback(reloadedUrl, signal);
    if (!retryResult) return null;

    if (preloadedMap) {
        preloadedMap.set(pageUrl, reloadedUrl);
    }
    return {
        bytes: retryResult.bytes,
        ext: detectImageExtension(reloadedUrl, retryResult.contentType),
    };
}

/**
 * 依網址末尾頁碼排序並去重閱讀頁連結清單
 * @param {string[]} links - 原始閱讀頁連結清單
 * @returns {string[]}
 */
function sortAndDedupeReaderLinks(links) {
    const seen = new Set();
    const unique = [];
    for (const link of links) {
        if (link && !seen.has(link)) {
            seen.add(link);
            unique.push(link);
        }
    }
    unique.sort((a, b) => {
        const numA = parseInt(a.match(/-(\d+)(?:[/?#]|$)/)?.[1] || '0', 10);
        const numB = parseInt(b.match(/-(\d+)(?:[/?#]|$)/)?.[1] || '0', 10);
        return numA - numB;
    });
    return unique;
}

/**
 * 注入懸浮下載進度面板的 CSS 樣式
 */
function ensureDownloaderStyles() {
    if (document.getElementById(DOWNLOAD_STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = DOWNLOAD_STYLE_ID;
    style.textContent = `
        #${DOWNLOAD_PANEL_ID} {
            position: fixed;
            right: 20px;
            bottom: 72px;
            width: 310px;
            background: rgba(22, 24, 29, 0.96);
            color: #f3f4f6;
            border: 1px solid #3b82f6;
            border-radius: 10px;
            padding: 12px 14px;
            z-index: 10025;
            box-shadow: 0 10px 28px rgba(0, 0, 0, 0.55);
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            font-size: 13px;
            box-sizing: border-box;
        }
        #${DOWNLOAD_PANEL_ID} .exh-cbz-header {
            display: flex;
            align-items: center;
            justify-content: space-between;
            font-weight: 700;
            margin-bottom: 8px;
            gap: 8px;
        }
        #${DOWNLOAD_PANEL_ID} .exh-cbz-format-btn {
            background: rgba(59, 130, 246, 0.2);
            color: #93c5fd;
            border: 1px solid rgba(59, 130, 246, 0.55);
            border-radius: 4px;
            padding: 1px 7px;
            font-size: 11px;
            font-weight: 700;
            cursor: pointer;
            text-transform: uppercase;
        }
        #${DOWNLOAD_PANEL_ID} .exh-cbz-format-btn:hover {
            background: rgba(59, 130, 246, 0.35);
            color: #fff;
        }
        #${DOWNLOAD_PANEL_ID} .exh-cbz-status {
            font-size: 12px;
            color: #d1d5db;
            margin-bottom: 8px;
            line-height: 1.4;
            word-break: break-word;
        }
        #${DOWNLOAD_PANEL_ID} .exh-cbz-bar-track {
            width: 100%;
            height: 8px;
            background: rgba(255, 255, 255, 0.12);
            border-radius: 999px;
            overflow: hidden;
            margin-bottom: 10px;
        }
        #${DOWNLOAD_PANEL_ID} .exh-cbz-bar-fill {
            height: 100%;
            width: 0%;
            background: linear-gradient(90deg, #3b82f6, #60a5fa);
            transition: width 0.18s ease;
        }
        #${DOWNLOAD_PANEL_ID} .exh-cbz-actions {
            display: flex;
            justify-content: flex-end;
        }
        #${DOWNLOAD_PANEL_ID} .exh-cbz-action-btn {
            background: rgba(239, 68, 68, 0.2);
            color: #fca5a5;
            border: 1px solid rgba(239, 68, 68, 0.5);
            border-radius: 5px;
            padding: 3px 12px;
            font-size: 12px;
            font-weight: 600;
            cursor: pointer;
        }
        #${DOWNLOAD_PANEL_ID} .exh-cbz-action-btn:hover {
            background: rgba(239, 68, 68, 0.35);
            color: #fff;
        }
        #${DOWNLOAD_PANEL_ID} .exh-cbz-action-btn.is-close {
            background: rgba(255, 255, 255, 0.12);
            color: #e5e7eb;
            border-color: #6b7280;
        }
    `;
    document.head.appendChild(style);
}

/**
 * 建立或重設右下角懸浮打包下載進度面板
 * @param {Record<string, string>} i18n - 多語系字串表
 * @param {'cbz'|'zip'} initialFormat - 預設封裝副檔名格式
 * @param {() => void} onCancelOrClose - 點擊取消或關閉時的回呼
 * @param {(nextFormat: 'cbz'|'zip') => void} onToggleFormat - 點擊格式切換時的回呼
 * @returns {{panel: HTMLElement, setStatus: (text: string, state?: string) => void, setProgress: (done: number, total: number) => void, markFinished: () => void}}
 */
function createOrResetProgressPanel(i18n, initialFormat, onCancelOrClose, onToggleFormat) {
    ensureDownloaderStyles();
    const existing = document.getElementById(DOWNLOAD_PANEL_ID);
    if (existing) existing.remove();

    let currentFormat = initialFormat === 'zip' ? 'zip' : 'cbz';

    const panel = document.createElement('div');
    panel.id = DOWNLOAD_PANEL_ID;
    panel.dataset.state = 'initializing';
    panel.dataset.format = currentFormat;

    const header = document.createElement('div');
    header.className = 'exh-cbz-header';

    const titleSpan = document.createElement('span');
    titleSpan.textContent = i18n.cbzPanelHeader || '📦 畫廊打包下載';

    const formatBtn = document.createElement('button');
    formatBtn.type = 'button';
    formatBtn.id = 'exh-cbz-format-btn';
    formatBtn.className = 'exh-cbz-format-btn';
    formatBtn.textContent = `.${currentFormat}`;
    formatBtn.title = i18n.cbzFormatToggleTitle || '點擊切換輸出格式 (.cbz / .zip)';
    formatBtn.addEventListener('click', () => {
        if (panel.dataset.state === 'completed' || panel.dataset.state === 'cancelled' || panel.dataset.state === 'failed') {
            return;
        }
        currentFormat = currentFormat === 'cbz' ? 'zip' : 'cbz';
        panel.dataset.format = currentFormat;
        formatBtn.textContent = `.${currentFormat}`;
        onToggleFormat(currentFormat);
    });

    header.appendChild(titleSpan);
    header.appendChild(formatBtn);

    const statusEl = document.createElement('div');
    statusEl.id = 'exh-cbz-status-text';
    statusEl.className = 'exh-cbz-status';

    const barTrack = document.createElement('div');
    barTrack.id = 'exh-cbz-progress-bar';
    barTrack.className = 'exh-cbz-bar-track';

    const barFill = document.createElement('div');
    barFill.id = 'exh-cbz-progress-fill';
    barFill.className = 'exh-cbz-bar-fill';
    barTrack.appendChild(barFill);

    const actions = document.createElement('div');
    actions.className = 'exh-cbz-actions';

    const actionBtn = document.createElement('button');
    actionBtn.type = 'button';
    actionBtn.id = 'exh-cbz-cancel-btn';
    actionBtn.className = 'exh-cbz-action-btn';
    actionBtn.textContent = i18n.cbzCancelBtn || '取消';
    actionBtn.addEventListener('click', onCancelOrClose);
    actions.appendChild(actionBtn);

    panel.appendChild(header);
    panel.appendChild(statusEl);
    panel.appendChild(barTrack);
    panel.appendChild(actions);
    document.body.appendChild(panel);

    return {
        panel,
        setStatus(text, state) {
            statusEl.textContent = text;
            if (state) panel.dataset.state = state;
        },
        setProgress(done, total) {
            const safeTotal = Math.max(1, Number(total) || 1);
            const pct = Math.max(0, Math.min(100, (done / safeTotal) * 100));
            barFill.style.width = `${pct.toFixed(1)}%`;
            panel.dataset.done = String(done);
            panel.dataset.total = String(total);
        },
        markFinished() {
            actionBtn.textContent = i18n.cbzCloseBtn || '關閉';
            actionBtn.classList.add('is-close');
        },
    };
}

/**
 * 清理檔名中的作業系統非法字元並限制長度
 * @param {string} rawTitle - 原始畫廊標題
 * @param {string} fallbackName - 備援名稱
 * @returns {string}
 */
function sanitizeArchiveBaseName(rawTitle, fallbackName = 'gallery') {
    const cleaned = String(rawTitle || '')
        .replace(/[\\/:*?"<>|\r\n\t]+/g, '_')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 110);
    return cleaned || fallbackName;
}

/**
 * 觸發瀏覽器下載已封裝完成的 Blob 檔案
 * @param {Blob} blob - 壓縮檔 Blob
 * @param {string} filename - 完整下載檔名
 */
function triggerBlobDownload(blob, filename) {
    if (window.__exhCaptureDownloadBlob) {
        window.__exhCapturedArchive = {
            blob,
            filename,
            byteLength: blob.size,
        };
    }
    if (window.__exhSkipNativeDownloadClick) {
        return;
    }
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);
}

/**
 * 啟動整本畫廊打包下載流程（若已有進行中任務則忽略重複觸發）
 * @param {object} [options] - 啟動選項
 * @param {string} [options.galleryUrl] - 畫廊目錄網址（於閱讀器內呼叫時傳入返回目錄網址）
 * @param {'cbz'|'zip'} [options.format='cbz'] - 預設輸出壓縮格式
 * @param {number} [options.concurrency=3] - 同時下載圖片的併發數量
 * @returns {Promise<boolean>}
 */
export async function startGalleryArchiveDownload({
    galleryUrl = '',
    format = 'cbz',
    concurrency = DEFAULT_CONCURRENCY,
} = {}) {
    if (activeDownloadSession && !activeDownloadSession.finished) {
        return false;
    }

    const i18n = await getI18nMessages([
        'cbzPanelHeader',
        'cbzFormatToggleTitle',
        'cbzStatusIndexing',
        'cbzStatusDownloading',
        'cbzStatusPackaging',
        'cbzStatusCompleted',
        'cbzStatusCompletedWithErrors',
        'cbzStatusCancelled',
        'cbzStatusFailed',
        'cbzCancelBtn',
        'cbzCloseBtn',
    ]);

    const rawBaseUrl = galleryUrl
        || window.navigationContext?.cleanBaseGalleryUrl
        || window.navigationContext?.backToGalleryUrl
        || window.location.href;
    const safeUrl = sanitizeSafeGalleryUrl(rawBaseUrl);
    if (!safeUrl) {
        return false;
    }

    const cleanGalleryUrlObj = new URL(safeUrl);
    cleanGalleryUrlObj.search = '';
    cleanGalleryUrlObj.hash = '';
    const cleanBaseUrl = cleanGalleryUrlObj.href;

    const abortController = new AbortController();
    const { signal } = abortController;
    const zipWriter = createStreamingZipWriter();

    const session = {
        abortController,
        format: format === 'zip' ? 'zip' : 'cbz',
        finished: false,
    };
    activeDownloadSession = session;

    const ui = createOrResetProgressPanel(
        i18n,
        session.format,
        () => {
            if (!session.finished) {
                abortController.abort();
            } else {
                ui.panel.remove();
            }
        },
        (nextFmt) => {
            session.format = nextFmt;
        }
    );

    try {
        // 1. 取得首頁 Document 與畫廊中繼資料
        const isCurrentPageCleanFirstGalleryPage =
            window.location.pathname.startsWith('/g/') &&
            (!window.location.search || window.location.search === '?p=0');

        ui.setStatus(
            (i18n.cbzStatusIndexing || '正在索引分頁 ({current}/{total})...')
                .replace('{current}', '1')
                .replace('{total}', '?'),
            'indexing'
        );

        const firstDoc = isCurrentPageCleanFirstGalleryPage
            ? document
            : await fetchAndParsePage(cleanBaseUrl, 3, signal);

        if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
        if (!firstDoc) throw new Error('Failed to fetch gallery index page');

        const meta = parseGalleryMetadataFromDoc(firstDoc, cleanBaseUrl);
        const totalIdxPages = Math.max(1, meta.totalGalleryPages || 1);

        // 2. 收集全部分頁的閱讀頁連結（優先重用閱讀器已索引的本地分頁）
        const pageLinksByIdx = new Map();
        const firstPageLinks = Array.from(firstDoc.querySelectorAll('#gdt a[href*="/s/"]')).map(a => a.href);
        if (firstPageLinks.length > 0) {
            pageLinksByIdx.set(0, firstPageLinks);
        }

        const readerIndexed = window.navigationContext?.indexedPages;
        if (
            readerIndexed instanceof Map &&
            String(window.navigationContext?.galleryId || '') === String(meta.galleryId || '')
        ) {
            for (const [idx, links] of readerIndexed.entries()) {
                if (Array.isArray(links) && links.length > 0 && !pageLinksByIdx.has(idx)) {
                    pageLinksByIdx.set(idx, links);
                }
            }
        }

        for (let p = 0; p < totalIdxPages; p++) {
            if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
            ui.setStatus(
                (i18n.cbzStatusIndexing || '正在索引分頁 ({current}/{total})...')
                    .replace('{current}', String(p + 1))
                    .replace('{total}', String(totalIdxPages)),
                'indexing'
            );
            ui.setProgress(p, totalIdxPages);

            if (pageLinksByIdx.has(p)) continue;
            const pageUrlObj = new URL(cleanBaseUrl);
            if (p > 0) pageUrlObj.searchParams.set('p', String(p));
            const pageDoc = await fetchAndParsePage(pageUrlObj.href, 3, signal);
            if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
            const links = pageDoc
                ? Array.from(pageDoc.querySelectorAll('#gdt a[href*="/s/"]')).map(a => a.href)
                : [];
            if (links.length > 0) {
                pageLinksByIdx.set(p, links);
            }
        }

        const allReaderLinks = sortAndDedupeReaderLinks(
            Array.from(pageLinksByIdx.keys())
                .sort((a, b) => a - b)
                .flatMap(idx => pageLinksByIdx.get(idx) || [])
        );

        if (allReaderLinks.length === 0) {
            throw new Error('No image links found in gallery');
        }

        // 3. 可控併發抓圖並以嚴格遞增頁碼順序串流寫入 ZIP 佇列
        const totalImages = allReaderLinks.length;
        const padWidth = Math.max(3, String(totalImages).length);
        const safeConcurrency = Math.max(1, Math.min(6, Number(concurrency) || DEFAULT_CONCURRENCY));
        const preloadedMap =
            String(window.navigationContext?.galleryId || '') === String(meta.galleryId || '')
                ? (window.navigationContext?.preloadedPages || null)
                : null;

        let nextFetchIndex = 0;
        let nextCommitIndex = 0;
        let completedCount = 0;
        let successCount = 0;
        let failedCount = 0;
        const readyBuffer = new Map();

        /**
         * 將已完成且頁碼連續的圖片立即串流寫入 ZIP 並釋放暫存緩衝
         */
        const flushOrderedBuffer = () => {
            while (readyBuffer.has(nextCommitIndex)) {
                const item = readyBuffer.get(nextCommitIndex);
                readyBuffer.delete(nextCommitIndex);
                if (item) {
                    const fileNumber = String(nextCommitIndex + 1).padStart(padWidth, '0');
                    zipWriter.addFile(`${fileNumber}.${item.ext}`, item.bytes);
                }
                nextCommitIndex += 1;
            }
        };

        ui.setStatus(
            (i18n.cbzStatusDownloading || '正在下載圖片 ({done}/{total})...')
                .replace('{done}', '0')
                .replace('{total}', String(totalImages)),
            'downloading'
        );
        ui.setProgress(0, totalImages);

        const workers = Array.from({ length: Math.min(safeConcurrency, totalImages) }, async () => {
            while (!signal.aborted) {
                const currentIdx = nextFetchIndex;
                if (currentIdx >= totalImages) break;
                nextFetchIndex += 1;

                const pageUrl = allReaderLinks[currentIdx];
                const downloaded = await downloadSinglePageWithRetry(pageUrl, preloadedMap, signal);
                if (signal.aborted) break;

                if (downloaded && downloaded.bytes.byteLength > 0) {
                    readyBuffer.set(currentIdx, downloaded);
                    successCount += 1;
                } else {
                    readyBuffer.set(currentIdx, null);
                    failedCount += 1;
                }
                flushOrderedBuffer();

                completedCount += 1;
                ui.setStatus(
                    (i18n.cbzStatusDownloading || '正在下載圖片 ({done}/{total})...')
                        .replace('{done}', String(completedCount))
                        .replace('{total}', String(totalImages)),
                    'downloading'
                );
                ui.setProgress(completedCount, totalImages);
            }
        });

        await Promise.all(workers);
        if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
        flushOrderedBuffer();

        if (successCount === 0) {
            throw new Error('All image downloads failed');
        }

        // 4. 寫入 ComicInfo.xml 並封裝最終 .cbz / .zip
        ui.setStatus(i18n.cbzStatusPackaging || '正在封裝壓縮檔...', 'packaging');
        const comicInfoXml = buildComicInfoXml(meta, successCount);
        zipWriter.addFile('ComicInfo.xml', textEncoder.encode(comicInfoXml));

        const finalExt = session.format === 'zip' ? 'zip' : 'cbz';
        const mimeType = finalExt === 'cbz' ? 'application/vnd.comicbook+zip' : 'application/zip';
        const archiveBlob = zipWriter.finalize(mimeType);
        const filename = `${sanitizeArchiveBaseName(meta.title, `gallery_${meta.galleryId || 'archive'}`)}.${finalExt}`;

        ui.panel.dataset.filename = filename;
        ui.panel.dataset.fileCount = String(zipWriter.getEntryCount());
        ui.panel.dataset.byteLength = String(archiveBlob.size);

        triggerBlobDownload(archiveBlob, filename);
        zipWriter.clear();

        if (failedCount > 0) {
            ui.setStatus(
                (i18n.cbzStatusCompletedWithErrors || '⚠ 已封裝 {done}/{total} 張（失敗 {failed} 張）')
                    .replace('{done}', String(successCount))
                    .replace('{total}', String(totalImages))
                    .replace('{failed}', String(failedCount)),
                'completed'
            );
        } else {
            ui.setStatus(
                (i18n.cbzStatusCompleted || '✅ 下載完成（共 {done}/{total} 張）')
                    .replace('{done}', String(successCount))
                    .replace('{total}', String(totalImages)),
                'completed'
            );
        }
        ui.setProgress(totalImages, totalImages);
        session.finished = true;
        ui.markFinished();
        return true;
    } catch (error) {
        zipWriter.clear();
        session.finished = true;
        if (signal.aborted || error?.name === 'AbortError') {
            ui.setStatus(i18n.cbzStatusCancelled || '⏹ 已取消打包下載', 'cancelled');
        } else {
            console.error('[ExH] 畫廊打包下載失敗:', error);
            ui.setStatus(i18n.cbzStatusFailed || '❌ 打包下載失敗', 'failed');
        }
        ui.markFinished();
        return false;
    }
}

/**
 * 取消並移除目前頁面上的打包下載面板（供閱讀器 teardown 使用）
 */
export function cancelActiveArchiveDownload() {
    if (activeDownloadSession && !activeDownloadSession.finished) {
        activeDownloadSession.abortController.abort();
        activeDownloadSession.finished = true;
    }
    const panel = document.getElementById(DOWNLOAD_PANEL_ID);
    if (panel) panel.remove();
}
