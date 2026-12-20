/**
 * 閱讀器共用引擎模組
 * - 收斂水平翻頁閱讀器與垂直捲動閱讀器的重複邏輯：
 *   縮放／全畫面／亮度計算與持久化、快捷鍵比對、快速跳頁輸入框、
 *   三層圖片快取解析、頁碼 URL 解析、返回目錄按鈕與頁面 body 顯隱狀態管理。
 */
import { fetchAndParsePage, sanitizeSafeGalleryUrl } from './utils.js';

export const MIN_ZOOM_PERCENT = 50;
export const MAX_ZOOM_PERCENT = 300;
export const ZOOM_STEP_PERCENT = 10;
export const BRIGHTNESS_LEVELS = [100, 85, 70, 60];

/**
 * 從閱讀頁網址解析頁碼字串（例如 "1"、"2"），失敗時回傳 null
 * @param {string} url - 閱讀頁網址
 * @returns {string|null}
 */
export function getPageNumberFromUrl(url) {
    if (!url) return null;
    try {
        const match = String(url).match(/-(\d+)(?:[/?#]|$)/);
        if (match) return match[1];

        const path = new URL(url).pathname;
        const parts = path.split('-');
        const lastPart = parts[parts.length - 1];
        if (!isNaN(parseInt(lastPart, 10))) {
            return lastPart;
        }
        return null;
    } catch (e) {
        console.error(`[ExH] 從 URL 解析頁碼失敗: ${url}`, e);
        return null;
    }
}

/**
 * 從閱讀頁網址解析 1-based 整數頁碼，失敗時回傳 null
 * @param {string} url - 閱讀頁網址
 * @returns {number|null}
 */
export function parsePageNumberIntFromUrl(url) {
    const raw = getPageNumberFromUrl(url);
    if (!raw) return null;
    const parsed = parseInt(raw, 10);
    return Number.isFinite(parsed) ? parsed : null;
}

/**
 * 在 masterList 中依據 /s/<hash>/<gid>-<page> 識別碼或 pathname 精準尋找對應索引
 * @param {string[]} masterList - 已索引的閱讀頁網址陣列
 * @param {string} urlToFind - 欲比對的目標網址
 * @returns {number}
 */
export function findIndexInMasterList(masterList, urlToFind) {
    if (!urlToFind || !Array.isArray(masterList)) return -1;
    try {
        const path = new URL(urlToFind).pathname;
        const match = path.match(/\/s\/[^/]+\/(\d+-\d+)/);
        const identifier = match ? match[1] : null;

        return masterList.findIndex(link => {
            if (identifier) {
                const linkMatch = new URL(link).pathname.match(/\/s\/[^/]+\/(\d+-\d+)/);
                if (linkMatch && linkMatch[1] === identifier) return true;
            }
            return new URL(link).pathname === path;
        });
    } catch (_) {
        return masterList.findIndex(link => link.includes(urlToFind));
    }
}

/**
 * 從閱讀頁 Document 解析「Download original」未壓縮原圖連結（支援 fullimg.php 與 /fullimg/ 路徑）
 * @param {Document|ParentNode|null} doc - 閱讀頁 Document
 * @param {string} [baseUrl=window.location.href] - 解析相對路徑用的基準網址
 * @returns {string} 驗證通過的原圖網址，若無原圖則回傳空字串
 */
export function extractOriginalImageUrlFromDoc(doc, baseUrl = window.location.href) {
    if (!doc) return '';
    const origAnchor = doc.querySelector('#i7 a[href*="fullimg"], #i6 a[href*="fullimg"], a[href*="fullimg.php"], a[href*="/fullimg/"]');
    const rawHref = origAnchor?.getAttribute('href') || '';
    if (!rawHref) return '';
    try {
        return sanitizeSafeGalleryUrl(new URL(rawHref, baseUrl).href);
    } catch {
        return '';
    }
}

/**
 * 從三層快取（本地 Map -> 背景快取 -> 網路抓取 HTML 解析 #img）取得指定閱讀頁的圖片網址
 * @param {string} galleryId - 圖庫 ID
 * @param {string} pageUrl - 閱讀頁網址
 * @returns {Promise<string|null>}
 */
export async function resolveCachedPageImageUrl(galleryId, pageUrl) {
    if (!pageUrl) return null;
    if (!window.navigationContext.preloadedPages) {
        window.navigationContext.preloadedPages = new Map();
    }
    if (!window.navigationContext.originalImageMap) {
        window.navigationContext.originalImageMap = new Map();
    }
    if (window.navigationContext.preloadedPages.has(pageUrl)) {
        return window.navigationContext.preloadedPages.get(pageUrl);
    }

    const bgResp = await browser.runtime.sendMessage({ type: 'get_all_links', galleryId }).catch(() => null);
    if (bgResp?.preloadedPages) {
        for (const [k, v] of Object.entries(bgResp.preloadedPages)) {
            if (v) {
                window.navigationContext.preloadedPages.set(k, v);
            }
        }
        if (bgResp.preloadedPages[pageUrl]) {
            return bgResp.preloadedPages[pageUrl];
        }
    }

    const doc = await fetchAndParsePage(pageUrl);
    const origUrl = extractOriginalImageUrlFromDoc(doc, pageUrl);
    if (origUrl) {
        window.navigationContext.originalImageMap.set(pageUrl, origUrl);
    }
    const imgUrl = doc?.getElementById('img')?.src || null;
    if (imgUrl) {
        window.navigationContext.preloadedPages.set(pageUrl, imgUrl);
        browser.runtime.sendMessage({ type: 'cache_image', galleryId, pageUrl, imageUrl: imgUrl }).catch(() => {});
    }
    return imgUrl;
}

/**
 * 依據「優先下載未壓縮原圖 (preferOriginalDownload)」設定，解析指定閱讀頁的最佳下載網址
 * @param {string} pageUrl - 閱讀頁網址
 * @param {string} fallbackImgSrc - 目前顯示的壓縮預覽圖網址
 * @returns {Promise<string>}
 */
export async function resolveBestDownloadUrlForPage(pageUrl, fallbackImgSrc) {
    if (!window.scriptSettings?.preferOriginalDownload || !pageUrl) {
        return fallbackImgSrc;
    }
    if (!window.navigationContext.originalImageMap) {
        window.navigationContext.originalImageMap = new Map();
    }
    if (window.navigationContext.originalImageMap.has(pageUrl)) {
        return window.navigationContext.originalImageMap.get(pageUrl) || fallbackImgSrc;
    }
    const doc = await fetchAndParsePage(pageUrl, 2);
    const origUrl = extractOriginalImageUrlFromDoc(doc, pageUrl);
    if (origUrl) {
        window.navigationContext.originalImageMap.set(pageUrl, origUrl);
        return origUrl;
    }
    window.navigationContext.originalImageMap.set(pageUrl, '');
    return fallbackImgSrc;
}

/**
 * 切換「優先下載未壓縮原圖」設定並寫入 storage
 * @returns {Promise<boolean>} 切換後的狀態
 */
export async function togglePreferOriginalDownloadSetting() {
    window.scriptSettings.preferOriginalDownload = !Boolean(window.scriptSettings.preferOriginalDownload);
    await browser.storage.local.set({ preferOriginalDownload: window.scriptSettings.preferOriginalDownload });
    return window.scriptSettings.preferOriginalDownload;
}

/**
 * 取得經正規化後的圖片縮放比例百分比 (50 ~ 300)
 * @returns {number}
 */
export function getNormalizedZoomPercent() {
    const raw = Number(window.scriptSettings?.imageZoomScale);
    if (!Number.isFinite(raw)) return 100;
    return Math.max(MIN_ZOOM_PERCENT, Math.min(MAX_ZOOM_PERCENT, Math.round(raw)));
}

/**
 * 取得經正規化後的閱讀器夜間亮度百分比 (60 ~ 100)
 * @returns {number}
 */
export function getNormalizedBrightness() {
    const raw = Number(window.scriptSettings?.readerBrightness);
    if (!Number.isFinite(raw)) return 100;
    return Math.max(60, Math.min(100, Math.round(raw)));
}

/**
 * 依據全畫面模式、適應視窗與縮放比例，計算並套用圖片元素的寬高像素尺寸
 * @param {HTMLImageElement} img - 目標圖片元素
 * @param {number} boxW - 可用顯示容器寬度
 * @param {number} boxH - 可用顯示容器高度
 * @param {boolean} [lockFlexShrink=false] - 是否鎖定 flexShrink 為 '0'
 */
export function applyComputedImageDimensions(img, boxW, boxH, lockFlexShrink = false) {
    if (!img || !img.naturalWidth || !img.naturalHeight) return;

    const isFullScreen = Boolean(window.scriptSettings.fullScreenImage);
    const isFit = Boolean(window.scriptSettings.fitToWindow);
    const zoomScale = getNormalizedZoomPercent() / 100;

    const fitRatio = Math.min(boxW / img.naturalWidth, boxH / img.naturalHeight);
    let baseRatio;
    if (isFullScreen) {
        baseRatio = fitRatio;
    } else if (isFit) {
        baseRatio = Math.min(1, fitRatio);
    } else {
        baseRatio = 1;
    }

    const finalRatio = baseRatio * zoomScale;
    const targetW = Math.max(1, Math.round(img.naturalWidth * finalRatio));
    const targetH = Math.max(1, Math.round(img.naturalHeight * finalRatio));

    img.style.width = `${targetW}px`;
    img.style.height = `${targetH}px`;
    img.style.maxWidth = 'none';
    img.style.maxHeight = 'none';
    if (lockFlexShrink) {
        img.style.flexShrink = '0';
    }
}

/**
 * 切換「圖片適應視窗」設定並寫入 storage（若原處於全畫面模式則一併關閉全畫面）
 * @returns {Promise<void>}
 */
export async function toggleFitToWindowSetting() {
    if (window.scriptSettings.fullScreenImage) {
        window.scriptSettings.fullScreenImage = false;
        window.scriptSettings.fitToWindow = !window.scriptSettings.fitToWindow;
        await browser.storage.local.set({
            fullScreenImage: false,
            fitToWindow: window.scriptSettings.fitToWindow,
        });
    } else {
        window.scriptSettings.fitToWindow = !window.scriptSettings.fitToWindow;
        await browser.storage.local.set({ fitToWindow: window.scriptSettings.fitToWindow });
    }
}

/**
 * 切換「圖片全畫面縮放」設定並寫入 storage
 * @returns {Promise<void>}
 */
export async function toggleFullScreenImageSetting() {
    window.scriptSettings.fullScreenImage = !window.scriptSettings.fullScreenImage;
    await browser.storage.local.set({ fullScreenImage: window.scriptSettings.fullScreenImage });
}

/**
 * 依指定增量調整圖片顯示縮放比例並寫入 storage
 * @param {number} deltaPercent - 縮放百分比增減量（正數放大、負數縮小）
 * @returns {Promise<boolean>} 是否有實際變更縮放比例
 */
export async function adjustImageZoomSetting(deltaPercent) {
    const current = getNormalizedZoomPercent();
    const next = Math.max(MIN_ZOOM_PERCENT, Math.min(MAX_ZOOM_PERCENT, current + deltaPercent));
    if (next === current) return false;
    window.scriptSettings.imageZoomScale = next;
    await browser.storage.local.set({ imageZoomScale: next });
    return true;
}

/**
 * 將圖片顯示縮放比例重設為 100% 並寫入 storage
 * @returns {Promise<void>}
 */
export async function resetImageZoomSetting() {
    window.scriptSettings.imageZoomScale = 100;
    await browser.storage.local.set({ imageZoomScale: 100 });
}

/**
 * 循環切換夜間閱讀亮度等級（100% -> 85% -> 70% -> 60% -> 100%）並寫入 storage
 * @returns {Promise<number>} 切換後的亮度百分比
 */
export async function cycleReaderBrightnessSetting() {
    const current = getNormalizedBrightness();
    const idx = BRIGHTNESS_LEVELS.indexOf(current);
    const next = idx === -1 ? BRIGHTNESS_LEVELS[1] : BRIGHTNESS_LEVELS[(idx + 1) % BRIGHTNESS_LEVELS.length];
    window.scriptSettings.readerBrightness = next;
    await browser.storage.local.set({ readerBrightness: next });
    return next;
}

/**
 * 判斷事件目標是否為輸入框或可編輯區域（避免打字時誤觸快捷鍵）
 * @param {EventTarget|null} target - 事件目標元素
 * @returns {boolean}
 */
export function isEditableEventTarget(target) {
    if (!target || typeof target !== 'object') return false;
    const tagName = target.tagName;
    return tagName === 'INPUT' || tagName === 'TEXTAREA' || Boolean(target.isContentEditable);
}

/**
 * 判斷按下的按鍵是否符合目標快捷鍵（針對 '=' / '+' 與 '-' / '_' 提供鍵盤相容支援）
 * @param {string} pressedKey - 使用者按下的按鍵（小寫）
 * @param {string} configuredKey - 設定的快捷鍵
 * @returns {boolean}
 */
export function matchesReaderHotkey(pressedKey, configuredKey) {
    if (!pressedKey || !configuredKey) return false;
    const target = String(configuredKey).toLowerCase();
    if (pressedKey === target) return true;
    if (target === '=' && pressedKey === '+') return true;
    if (target === '+' && pressedKey === '=') return true;
    if (target === '-' && pressedKey === '_') return true;
    return false;
}

/**
 * 於指定容器內建立並開啟頁碼快速跳轉輸入框（支援 Enter 確認、Escape 或失焦關閉）
 * @param {object} options - 跳頁輸入框設定
 * @param {HTMLElement|null} options.container - 放置輸入框的父容器
 * @param {string} options.inputId - 輸入框 DOM ID
 * @param {HTMLElement|null} [options.anchorEl] - 插入位置參考元素（插於其後方）
 * @param {number} options.currentPage - 目前頁碼 (1-based)
 * @param {number} options.totalPages - 總頁數
 * @param {string} [options.cssText] - 自訂行內樣式
 * @param {(targetPage: number) => void|Promise<void>} options.onJump - 確認跳轉時的回呼函式
 */
export function openReaderJumpPageInput({
    container,
    inputId,
    anchorEl = null,
    currentPage,
    totalPages,
    cssText = '',
    onJump,
}) {
    if (!container || document.getElementById(inputId)) return;

    const safeTotal = Math.max(1, Number(totalPages) || 1);
    const safeCurrent = Math.max(1, Math.min(safeTotal, Number(currentPage) || 1));

    const input = document.createElement('input');
    input.type = 'number';
    input.id = inputId;
    input.min = '1';
    input.max = String(safeTotal);
    input.value = String(safeCurrent);
    input.placeholder = `1-${safeTotal}`;
    if (cssText) {
        input.style.cssText = cssText;
    }

    const removeInput = () => {
        if (input.isConnected) input.remove();
    };

    input.addEventListener('keydown', async (e) => {
        e.stopPropagation();
        if (e.key === 'Escape') {
            removeInput();
            return;
        }
        if (e.key !== 'Enter') return;
        e.preventDefault();
        const pageNum = parseInt(input.value, 10);
        removeInput();
        if (!Number.isFinite(pageNum) || pageNum < 1 || pageNum > safeTotal) return;
        if (typeof onJump === 'function') {
            await onJump(pageNum);
        }
    });

    input.addEventListener('blur', removeInput);

    if (anchorEl && anchorEl.parentElement === container) {
        anchorEl.insertAdjacentElement('afterend', input);
    } else {
        container.prepend(input);
    }
    input.focus();
    input.select();
}

/**
 * 取得經安全驗證後的返回畫廊目錄網址
 * @returns {string}
 */
export function getSafeBackToGalleryUrl() {
    const rawTarget = window.navigationContext?.backToGalleryUrl || window.navigationContext?.cleanBaseGalleryUrl;
    return sanitizeSafeGalleryUrl(rawTarget);
}

/**
 * 建立閱讀器控制列使用的「返回目錄」圖示連結元素（含圖示載入失敗時的文字備援）
 * @param {object} options - 按鈕選項
 * @param {string} [options.id] - 元素 ID
 * @param {string} options.title - 滑鼠懸停提示文字
 * @param {number} [options.iconHeightPx=18] - 圖示高度 (px)
 * @param {string} [options.cssText=''] - 連結額外行內樣式
 * @param {() => void} options.onExit - 點擊返回時的處理函式
 * @returns {HTMLAnchorElement}
 */
export function createBackToGalleryLink({ id = '', title, iconHeightPx = 18, cssText = '', onExit }) {
    const exitLink = document.createElement('a');
    if (id) exitLink.id = id;
    exitLink.href = sanitizeSafeGalleryUrl(window.navigationContext?.backToGalleryUrl) || '#';
    exitLink.title = title || 'Back to Gallery';
    if (cssText) {
        exitLink.style.cssText = cssText;
    }

    const exitIcon = document.createElement('img');
    exitIcon.src = `${window.location.origin}/img/b.png`;
    exitIcon.style.cssText = `height: ${iconHeightPx}px; display: block;`;
    exitIcon.referrerPolicy = 'no-referrer';
    exitIcon.onerror = () => {
        exitIcon.remove();
        exitLink.textContent = '↩';
    };
    exitLink.appendChild(exitIcon);

    exitLink.addEventListener('click', (e) => {
        e.preventDefault();
        if (typeof onExit === 'function') {
            onExit();
        }
    });
    return exitLink;
}

/**
 * 隱藏 document.body 下除白名單 ID 以外的所有子元素並覆寫 overflow，回傳可供還原的狀態快照
 * @param {string[]} excludeIds - 不隱藏的子元素 ID 陣列
 * @param {string} targetOverflow - 要套用至 body 的 overflow 值（如 'hidden' 或 'auto'）
 * @returns {{hiddenElements: Array<{element: HTMLElement, display: string}>, originalBodyOverflow: string}}
 */
export function hidePageBodyChildren(excludeIds = [], targetOverflow = 'hidden') {
    const excludeSet = new Set(excludeIds);
    const originalBodyOverflow = document.body.style.overflow || '';
    const hiddenElements = [];

    Array.from(document.body.children).forEach(child => {
        if (!excludeSet.has(child.id)) {
            hiddenElements.push({ element: child, display: child.style.display || '' });
            child.style.display = 'none';
        }
    });
    document.body.style.overflow = targetOverflow;

    return { hiddenElements, originalBodyOverflow };
}

/**
 * 依據 hidePageBodyChildren 回傳的狀態快照，還原原始頁面子元素顯隱與 body overflow
 * @param {{hiddenElements: Array<{element: HTMLElement, display: string}>, originalBodyOverflow: string}|null} snapshot - 狀態快照
 */
export function restorePageBodyChildren(snapshot) {
    if (!snapshot) return;
    if (Array.isArray(snapshot.hiddenElements)) {
        snapshot.hiddenElements.forEach(({ element, display }) => {
            if (element && element.style) {
                element.style.display = display || '';
            }
        });
    }
    document.body.style.overflow = snapshot.originalBodyOverflow || '';
}
