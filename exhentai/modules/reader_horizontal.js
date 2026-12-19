/**
 * 水平翻頁閱讀器模組 (v1.3.2)
 * - 新增：在下方的狀態列中，增加一個「返回目錄」的圖示按鈕，提供快捷鍵以外的退出方式。
 * - 修正：重構 navigateTo 函式以解決競爭條件問題，防止在快速翻頁時跳轉到錯誤的頁面。
 * - 更新：使用 try...finally 結構確保導覽鎖的可靠釋放。
 * - 移除：廢除不穩定的 setTimeout 延遲來釋放導覽鎖。
 * - 修正：替換了 `findIndex` 中不可靠的 `.includes()` 檢查，改用精準的 URL Pathname 比對，解決初始化時可能跳轉到錯誤頁面的問題。
 * - 新增：新增 `getPageNumberFromUrl` 輔助函式，統一頁碼解析邏輯。
 * - 新增：加入設定變更監聽器，讓 popup 中的選項可以即時生效，無需重整頁面。
 * - 優化：將預先載入的順序從線性改為由近到遠的交錯順序，以提升體驗。
 */
import { fetchAndParsePage, reloadImageFromAPI, getI18nMessages, sanitizeSafeGalleryUrl } from './utils.js';

const FIT_STYLE_ID = 'exh-helper-fit-style';
const VIEWER_STYLE_ID = 'exh-helper-viewer-style';
const STATUS_STYLE_ID = 'exh-helper-status-style';
let ensurePagesAreIndexed; // 由主模組傳入
let exitTooltipText = 'Back to Gallery (E)'; // 預設提示文字
let hasInitializedHorizontalReader = false;
let hiddenElements = [];
let originalBodyOverflow = '';
let hasBoundPreviewClick = false;
let lastWheelFlipTime = 0;
const WHEEL_FLIP_COOLDOWN_MS = 220;
const landscapePageIndexSet = new Set();
const AUTOPLAY_INTERVALS_SEC = [0, 3, 5, 10];
let autoPlayIndex = 0;
let autoPlayTimer = null;
const MIN_ZOOM_PERCENT = 50;
const MAX_ZOOM_PERCENT = 300;
const ZOOM_STEP_PERCENT = 10;
const BRIGHTNESS_LEVELS = [100, 85, 70, 60];
let dragPanState = null;

// --- 新增：統一的頁碼解析函式 ---
function getPageNumberFromUrl(url) {
    if (!url) return null;
    try {
        // 優先使用正規表示式從字串末尾解析，最為可靠
        const match = String(url).match(/-(\d+)(?:[/?#]|$)/);
        if (match) return match[1];

        // 備用方法：如果正規表示式失敗，再嘗試 URL 解析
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

// --- 新增：精準的網址比對函式 ---
function findIndexInMasterList(masterList, urlToFind) {
    if (!urlToFind) return -1;
    try {
        const path = new URL(urlToFind).pathname; // e.g. /s/hash/123-1
        const match = path.match(/\/s\/[^\/]+\/(\d+-\d+)/);
        const identifier = match ? match[1] : null;

        return masterList.findIndex(link => {
            if (identifier) {
                const linkMatch = new URL(link).pathname.match(/\/s\/[^\/]+\/(\d+-\d+)/);
                if (linkMatch && linkMatch[1] === identifier) return true;
            }
            // 備用比對
            return new URL(link).pathname === path;
        });
    } catch (e) {
        return masterList.findIndex(link => link.includes(urlToFind));
    }
}


/**
 * 判斷指定索引在雙頁模式下是否應以單頁顯示（例如首頁封面或最後一頁落單）
 * @param {number} index - 目標槽位索引
 * @returns {boolean}
 */
function isSinglePageSlot(index) {
    if (!window.scriptSettings.doublePageMode) return true;
    if (window.scriptSettings.doublePageCoverSingle && index === 0) return true;
    if (window.scriptSettings.doublePageAutoSpread && (landscapePageIndexSet.has(index) || landscapePageIndexSet.has(index + 1))) {
        return true;
    }
    if (index >= window.navigationContext.masterList.length - 1) return true;
    return false;
}

/**
 * 從本地或背景快取取得指定頁面的圖片網址，若未快取則抓取並寫入快取
 * @param {string} galleryId - 圖庫 ID
 * @param {string} pageUrl - 頁面網址
 * @returns {Promise<string|null>}
 */
async function resolvePageImageUrl(galleryId, pageUrl) {
    if (!pageUrl) return null;
    if (!window.navigationContext.preloadedPages) {
        window.navigationContext.preloadedPages = new Map();
    }
    if (window.navigationContext.preloadedPages.has(pageUrl)) {
        return window.navigationContext.preloadedPages.get(pageUrl);
    }

    const bgResp = await browser.runtime.sendMessage({ type: 'get_all_links', galleryId }).catch(() => null);
    if (bgResp?.preloadedPages) {
        for (const [k, v] of Object.entries(bgResp.preloadedPages)) {
            window.navigationContext.preloadedPages.set(k, v);
        }
        if (bgResp.preloadedPages[pageUrl]) {
            return bgResp.preloadedPages[pageUrl];
        }
    }

    const doc = await fetchAndParsePage(pageUrl);
    const imgUrl = doc?.getElementById('img')?.src || null;
    if (imgUrl) {
        window.navigationContext.preloadedPages.set(pageUrl, imgUrl);
        browser.runtime.sendMessage({ type: 'cache_image', galleryId, pageUrl, imageUrl: imgUrl }).catch(() => {});
    }
    return imgUrl;
}

/**
 * 將當前閱讀頁碼記錄至背景儲存區，供歷史紀錄與繼續閱讀功能使用
 * @param {number} index - 當前圖片索引
 */
function recordCurrentProgress(index) {
    const { masterList, galleryId, totalImageCount, cleanBaseGalleryUrl, backToGalleryUrl } = window.navigationContext;
    if (!galleryId || !masterList || index < 0 || index >= masterList.length) return;
    let effectiveIndex = index;
    if (window.scriptSettings.doublePageMode && !isSinglePageSlot(index) && index + 1 < masterList.length) {
        effectiveIndex = index + 1;
    }
    const pageUrl = masterList[effectiveIndex] || masterList[index];
    const pageNum = parseInt(getPageNumberFromUrl(pageUrl) || '', 10);
    if (!Number.isFinite(pageNum)) return;
    browser.runtime.sendMessage({
        type: 'update_reading_progress',
        galleryId,
        currentPage: pageNum,
        totalPages: totalImageCount || masterList.length,
        lastPageUrl: masterList[index],
        galleryUrl: cleanBaseGalleryUrl || backToGalleryUrl,
    }).catch(() => {});
}

/**
 * 同步狀態列上的雙頁模式與閱讀方向切換按鈕狀態
 */
let i18n = {};

function updateControlButtonsUI() {
    const doubleBtn = document.getElementById('exh-double-page-btn');
    const coverBtn = document.getElementById('exh-cover-single-btn');
    const dirBtn = document.getElementById('exh-direction-btn');

    const isDouble = Boolean(window.scriptSettings.doublePageMode);
    const isCoverSingle = Boolean(window.scriptSettings.doublePageCoverSingle);
    const isRtl = Boolean(window.scriptSettings.reverseReadingDirection);

    if (doubleBtn) {
        doubleBtn.textContent = isDouble
            ? (i18n.readerBtnDoublePage || '2P 雙頁')
            : (i18n.readerBtnSinglePage || '1P 單頁');
        doubleBtn.title = i18n.readerTitleToggleDoublePage || '切換單頁 / 雙頁併排模式';
        doubleBtn.classList.toggle('active', isDouble);
    }
    if (coverBtn) {
        coverBtn.style.display = isDouble ? 'inline-flex' : 'none';
        coverBtn.textContent = isCoverSingle
            ? (i18n.readerBtnCoverSingleOn || '封面單頁:開')
            : (i18n.readerBtnCoverSingleOff || '封面單頁:關');
        coverBtn.title = i18n.readerTitleToggleCoverSingle || '切換雙頁模式下第 1 頁是否單獨顯示為封面';
        coverBtn.classList.toggle('active', isCoverSingle);
    }
    if (dirBtn) {
        dirBtn.textContent = isRtl
            ? (i18n.readerBtnDirectionRtl || '⬅ 右開 (RTL)')
            : (i18n.readerBtnDirectionLtr || '左開 (LTR) ➡');
        dirBtn.title = i18n.readerTitleToggleDirection || '切換翻頁與雙頁排列方向（左開 LTR / 右開 RTL）';
        dirBtn.classList.toggle('active', isRtl);
    }

    const fullScreenBtn = document.getElementById('exh-fullscreen-img-btn');
    const isFullScreen = Boolean(window.scriptSettings.fullScreenImage);
    if (fullScreenBtn) {
        const fsKey = (window.scriptSettings.keyFullScreen || 'F').toUpperCase();
        fullScreenBtn.textContent = isFullScreen
            ? (i18n.readerBtnFullScreenOn || '⛶ 全畫面:開')
            : (i18n.readerBtnFullScreenOff || '⛶ 全畫面');
        fullScreenBtn.title = (i18n.readerTitleToggleFullScreen || '切換圖片全畫面（超出縮小／小於放大）({key})').replace('{key}', fsKey);
        fullScreenBtn.classList.toggle('active', isFullScreen);
    }

    const zoomResetBtn = document.getElementById('exh-zoom-reset-btn');
    if (zoomResetBtn) {
        const zoomPercent = getNormalizedZoomPercent();
        const resetKey = (window.scriptSettings.keyZoomReset || '0').toUpperCase();
        zoomResetBtn.textContent = `${zoomPercent}%`;
        zoomResetBtn.title = (i18n.readerTitleZoomReset || '重設圖片縮放比例 ({key})').replace('{key}', resetKey);
        zoomResetBtn.classList.toggle('active', zoomPercent !== 100);
    }

    const brightnessBtn = document.getElementById('exh-brightness-btn');
    if (brightnessBtn) {
        const b = getNormalizedBrightness();
        brightnessBtn.textContent = `☀ ${b}%`;
        brightnessBtn.title = i18n.readerTitleBrightness || '調整夜間閱讀圖片亮度 (100% / 85% / 70% / 60%)';
        brightnessBtn.classList.toggle('active', b < 100);
    }

    updateAutoPlayButtonUI();
}

/**
 * 取得正規化後的閱讀器圖片亮度百分比 (60 ~ 100)
 * @returns {number}
 */
function getNormalizedBrightness() {
    const raw = Number(window.scriptSettings.readerBrightness);
    if (!Number.isFinite(raw)) return 100;
    return Math.max(60, Math.min(100, Math.round(raw)));
}

/**
 * 循環切換夜間閱讀亮度等級（100% -> 85% -> 70% -> 60% -> 100%）
 */
async function cycleReaderBrightness() {
    const current = getNormalizedBrightness();
    const idx = BRIGHTNESS_LEVELS.indexOf(current);
    const next = idx === -1 ? BRIGHTNESS_LEVELS[1] : BRIGHTNESS_LEVELS[(idx + 1) % BRIGHTNESS_LEVELS.length];
    window.scriptSettings.readerBrightness = next;
    await browser.storage.local.set({ readerBrightness: next });
    applyFitStyle();
}

/**
 * 同步更新隱藏狀態列時的底部微細進度條寬度與顯隱狀態
 */
function updateMiniProgressBar() {
    const bar = document.getElementById('exh-mini-progress-bar');
    const fill = document.getElementById('exh-mini-progress-fill');
    if (!bar || !fill) return;

    const statusBar = document.getElementById('exh-status-bar');
    const isHidden = Boolean(statusBar && statusBar.classList.contains('exh-bar-hidden'));
    bar.style.display = isHidden ? 'block' : 'none';

    const { masterList, currentIndex, totalImageCount } = window.navigationContext;
    const total = totalImageCount || masterList.length || 1;
    const currentUrl = masterList[currentIndex];
    const currentPage = parseInt(getPageNumberFromUrl(currentUrl) || '', 10) || (currentIndex + 1);
    const pct = Math.max(0, Math.min(100, (currentPage / total) * 100));
    fill.style.width = `${pct.toFixed(2)}%`;
}

/**
 * 下載目前頁面的圖片（自動以畫廊標題與頁碼命名，若受跨來源限制則改開新分頁）
 */
async function downloadCurrentSlotImage() {
    const slider = document.getElementById('exh-image-slider');
    const { currentIndex, masterList } = window.navigationContext;
    const slot = slider?.children?.[currentIndex];
    const imgs = slot ? Array.from(slot.querySelectorAll('img')).filter(img => img.src) : [];
    if (imgs.length === 0) return;

    const rawTitle = (document.title || 'exhentai').replace(/\s*-\s*(ExHentai|E-Hentai).*$/i, '').trim();
    const safeTitle = (rawTitle || 'gallery').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 80);

    for (let i = 0; i < imgs.length; i++) {
        const imgSrc = imgs[i].src;
        const pageUrl = masterList[currentIndex + i] || masterList[currentIndex];
        const pageNum = getPageNumberFromUrl(pageUrl) || String(currentIndex + i + 1);
        const extMatch = imgSrc.match(/\.([a-zA-Z0-9]{2,5})(?:[?#]|$)/);
        const ext = extMatch ? extMatch[1].toLowerCase() : 'jpg';
        const filename = `${safeTitle}_P${pageNum}.${ext}`;

        try {
            const resp = await fetch(imgSrc);
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            const blob = await resp.blob();
            const blobUrl = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = blobUrl;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(blobUrl), 2000);
        } catch (_) {
            window.open(imgSrc, '_blank', 'noopener');
        }
    }
}

/**
 * 手動強制重新載入目前顯示槽位中的圖片（透過官方 ?nl= 與 /api.php 換線）
 */
async function reloadCurrentSlotImages() {
    const slider = document.getElementById('exh-image-slider');
    const { currentIndex, masterList, galleryId } = window.navigationContext;
    const slot = slider?.children?.[currentIndex];
    if (!slot) return;

    const imgs = Array.from(slot.querySelectorAll('img'));
    if (imgs.length === 0) {
        delete slot.dataset.loading;
        delete slot.dataset.renderedMode;
        slot.innerHTML = '';
        await loadSlot(currentIndex);
        return;
    }

    for (let i = 0; i < imgs.length; i++) {
        const img = imgs[i];
        const pageUrl = masterList[currentIndex + i] || masterList[currentIndex];
        if (!pageUrl) continue;
        img.style.opacity = '0.5';
        const ok = await reloadImageFromAPI(pageUrl, img);
        img.style.opacity = '';
        if (ok) {
            window.navigationContext.preloadedPages?.set(pageUrl, img.src);
            await browser.runtime.sendMessage({ type: 'cache_image', galleryId, pageUrl, imageUrl: img.src }).catch(() => {});
        }
    }
}

/**
 * 更新自動翻頁按鈕的顯示文字與啟用樣式
 */
function updateAutoPlayButtonUI() {
    const autoPlayBtn = document.getElementById('exh-autoplay-btn');
    if (!autoPlayBtn) return;
    const sec = AUTOPLAY_INTERVALS_SEC[autoPlayIndex] || 0;
    if (sec > 0) {
        const onLabel = (i18n.readerAutoPlayOn || '⏸ {sec}s').replace('{sec}', String(sec));
        autoPlayBtn.textContent = onLabel;
        autoPlayBtn.classList.add('active');
    } else {
        autoPlayBtn.textContent = i18n.readerAutoPlayOff || '▶ 自動翻頁';
        autoPlayBtn.classList.remove('active');
    }
}

/**
 * 停止自動翻頁計時器並重置狀態
 */
function stopAutoPlay() {
    if (autoPlayTimer) {
        clearInterval(autoPlayTimer);
        autoPlayTimer = null;
    }
    autoPlayIndex = 0;
    updateAutoPlayButtonUI();
}

/**
 * 跳回目前畫廊的目錄頁面
 */
function returnToGallery() {
    const rawTarget = window.navigationContext.backToGalleryUrl || window.navigationContext.cleanBaseGalleryUrl;
    const targetUrl = sanitizeSafeGalleryUrl(rawTarget);
    if (targetUrl) {
        stopAutoPlay();
        window.location.href = targetUrl;
    }
}

/**
 * 循環切換自動翻頁間隔（關閉 -> 3秒 -> 5秒 -> 10秒 -> 關閉）
 */
function cycleAutoPlay() {
    if (autoPlayTimer) {
        clearInterval(autoPlayTimer);
        autoPlayTimer = null;
    }
    autoPlayIndex = (autoPlayIndex + 1) % AUTOPLAY_INTERVALS_SEC.length;
    const sec = AUTOPLAY_INTERVALS_SEC[autoPlayIndex];
    if (sec > 0) {
        autoPlayTimer = setInterval(() => {
            const { currentIndex, totalImageCount, masterList } = window.navigationContext;
            const forwardStep = (window.scriptSettings.doublePageMode && !isSinglePageSlot(currentIndex)) ? 2 : 1;
            const effectiveTotal = totalImageCount || masterList.length || 0;
            if (effectiveTotal > 0 && currentIndex + forwardStep >= effectiveTotal) {
                stopAutoPlay();
                return;
            }
            stepPage(1, false);
        }, sec * 1000);
    }
    updateAutoPlayButtonUI();
}

/**
 * 點擊狀態列頁碼時，於中央容器顯示快速跳頁輸入框並處理跳轉
 */
function openHorizontalJumpInput() {
    const centralContainer = document.getElementById('exh-central-container');
    if (!centralContainer || document.getElementById('exh-jump-page-input')) return;

    const totalPages = window.navigationContext.totalImageCount || window.navigationContext.masterList.length || 1;
    const currentUrl = window.navigationContext.masterList[window.navigationContext.currentIndex];
    const currentPage = parseInt(getPageNumberFromUrl(currentUrl) || '', 10) || (window.navigationContext.currentIndex + 1);

    const input = document.createElement('input');
    input.type = 'number';
    input.id = 'exh-jump-page-input';
    input.min = '1';
    input.max = String(totalPages);
    input.value = String(currentPage);
    input.placeholder = `1-${totalPages}`;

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
        if (!Number.isFinite(pageNum) || pageNum < 1 || pageNum > totalPages) return;

        const targetIdx = pageNum - 1;
        const { galleryId, cleanBaseGalleryUrl, backToGalleryUrl, imagesPerIndexPage } = window.navigationContext;
        const baseUrl = cleanBaseGalleryUrl || backToGalleryUrl;
        const perPage = imagesPerIndexPage || 40;
        const targetGalleryPage = Math.floor(targetIdx / perPage);

        await ensurePagesAreIndexed(galleryId, [targetGalleryPage], baseUrl);
        rebuildSlider(window.navigationContext.masterList);

        const matchedIdx = window.navigationContext.masterList.findIndex(
            link => parseInt(getPageNumberFromUrl(link) || '', 10) === pageNum
        );
        const resolvedIdx = matchedIdx !== -1
            ? matchedIdx
            : Math.max(0, Math.min(window.navigationContext.masterList.length - 1, targetIdx));
        navigateTo(resolvedIdx, window.navigationContext.masterList[resolvedIdx] || null);
    });

    input.addEventListener('blur', removeInput);

    const statusText = document.getElementById('exh-status-text');
    if (statusText && statusText.parentElement === centralContainer) {
        statusText.insertAdjacentElement('afterend', input);
    } else {
        centralContainer.prepend(input);
    }
    input.focus();
    input.select();
}

/**
 * 當雙頁模式或閱讀方向變更時，重新渲染目前與鄰近槽位
 */
function refreshCurrentSlotsLayout() {
    updateControlButtonsUI();
    const { currentIndex, masterList } = window.navigationContext;
    if (currentIndex < 0 || !masterList.length) return;

    const slider = document.getElementById('exh-image-slider');
    if (slider) {
        const indicesToRefresh = [currentIndex - 2, currentIndex - 1, currentIndex, currentIndex + 1, currentIndex + 2];
        for (const idx of indicesToRefresh) {
            if (idx >= 0 && idx < slider.children.length) {
                const slot = slider.children[idx];
                slot.dataset.loadSeq = String((Number(slot.dataset.loadSeq) || 0) + 1);
                delete slot.dataset.loading;
                delete slot.dataset.renderedMode;
                slot.innerHTML = '';
            }
        }
    }
    loadSlot(currentIndex - 1);
    loadSlot(currentIndex);
    loadSlot(currentIndex + 1);
    if (window.scriptSettings.doublePageMode) {
        loadSlot(currentIndex + 2);
    }
    updateStatusText();
}

function createStatusDisplay() {
    if (document.getElementById('exh-status-bar')) return;
    const statusBar = document.createElement('div');
    statusBar.id = 'exh-status-bar';
    statusBar.style.cssText = `
        position: fixed; bottom: 0; left: 0; width: 100%;
        background-color: rgba(20, 20, 20, 0.9); color: #e0e0e0;
        display: flex; justify-content: space-between; align-items: center;
        padding: 5px 15px; font-size: 14px;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
        z-index: 10001; border-top: 1px solid #444; box-sizing: border-box; height: 55px;
    `;
    const prevPreviewArea = document.createElement('div');
    prevPreviewArea.id = 'exh-prev-previews';
    prevPreviewArea.style.cssText = `display: flex; flex-direction: row-reverse; gap: 8px; align-items: center; overflow-x: auto; flex: 1; justify-content: flex-start;`;

    const statusText = document.createElement('span');
    statusText.id = 'exh-status-text';
    statusText.style.cursor = 'pointer';
    statusText.title = i18n.readerJumpPageTitle || 'Click to jump to page';
    statusText.textContent = i18n.readerStatusInitializing || 'Initializing reader...';
    statusText.addEventListener('click', openHorizontalJumpInput);

    const nextPreviewArea = document.createElement('div');
    nextPreviewArea.id = 'exh-next-previews';
    nextPreviewArea.style.cssText = `display: flex; gap: 8px; align-items: center; overflow-x: auto; flex: 1; justify-content: flex-start;`;

    // 雙頁併排切換按鈕
    const doublePageBtn = document.createElement('button');
    doublePageBtn.id = 'exh-double-page-btn';
    doublePageBtn.className = 'exh-status-ctrl-btn';
    doublePageBtn.title = i18n.readerTitleToggleDoublePage || '切換單頁 / 雙頁併排模式';
    doublePageBtn.addEventListener('click', async () => {
        window.scriptSettings.doublePageMode = !window.scriptSettings.doublePageMode;
        await browser.storage.local.set({ doublePageMode: window.scriptSettings.doublePageMode });
        refreshCurrentSlotsLayout();
    });

    // 首頁封面單頁切換按鈕
    const coverSingleBtn = document.createElement('button');
    coverSingleBtn.id = 'exh-cover-single-btn';
    coverSingleBtn.className = 'exh-status-ctrl-btn';
    coverSingleBtn.title = i18n.readerTitleToggleCoverSingle || '切換雙頁模式下第 1 頁是否單獨顯示為封面';
    coverSingleBtn.addEventListener('click', async () => {
        window.scriptSettings.doublePageCoverSingle = !window.scriptSettings.doublePageCoverSingle;
        await browser.storage.local.set({ doublePageCoverSingle: window.scriptSettings.doublePageCoverSingle });
        refreshCurrentSlotsLayout();
    });

    // 閱讀方向 (LTR / RTL) 切換按鈕
    const directionBtn = document.createElement('button');
    directionBtn.id = 'exh-direction-btn';
    directionBtn.className = 'exh-status-ctrl-btn';
    directionBtn.title = i18n.readerTitleToggleDirection || '切換翻頁與雙頁排列方向（左開 LTR / 右開 RTL）';
    directionBtn.addEventListener('click', async () => {
        window.scriptSettings.reverseReadingDirection = !window.scriptSettings.reverseReadingDirection;
        await browser.storage.local.set({ reverseReadingDirection: window.scriptSettings.reverseReadingDirection });
        refreshCurrentSlotsLayout();
    });

    // 圖片全畫面縮放切換按鈕
    const fullScreenBtn = document.createElement('button');
    fullScreenBtn.id = 'exh-fullscreen-img-btn';
    fullScreenBtn.className = 'exh-status-ctrl-btn';
    fullScreenBtn.addEventListener('click', toggleFullScreenImage);

    // 圖片縮放比例控制按鈕群 (- / 100% / +)
    const zoomOutBtn = document.createElement('button');
    zoomOutBtn.id = 'exh-zoom-out-btn';
    zoomOutBtn.className = 'exh-status-ctrl-btn exh-zoom-step-btn';
    zoomOutBtn.textContent = '−';
    zoomOutBtn.title = (i18n.readerTitleZoomOut || '縮小圖片比例 ({key})').replace('{key}', (window.scriptSettings.keyZoomOut || '-').toUpperCase());
    zoomOutBtn.addEventListener('click', () => adjustImageZoom(-ZOOM_STEP_PERCENT));

    const zoomResetBtn = document.createElement('button');
    zoomResetBtn.id = 'exh-zoom-reset-btn';
    zoomResetBtn.className = 'exh-status-ctrl-btn';
    zoomResetBtn.textContent = `${getNormalizedZoomPercent()}%`;
    zoomResetBtn.addEventListener('click', resetImageZoom);

    const zoomInBtn = document.createElement('button');
    zoomInBtn.id = 'exh-zoom-in-btn';
    zoomInBtn.className = 'exh-status-ctrl-btn exh-zoom-step-btn';
    zoomInBtn.textContent = '+';
    zoomInBtn.title = (i18n.readerTitleZoomIn || '放大圖片比例 ({key})').replace('{key}', (window.scriptSettings.keyZoomIn || '=').toUpperCase());
    zoomInBtn.addEventListener('click', () => adjustImageZoom(ZOOM_STEP_PERCENT));

    // 夜間閱讀亮度切換按鈕
    const brightnessBtn = document.createElement('button');
    brightnessBtn.id = 'exh-brightness-btn';
    brightnessBtn.className = 'exh-status-ctrl-btn';
    brightnessBtn.addEventListener('click', cycleReaderBrightness);

    // 單頁圖片快速下載按鈕
    const downloadBtn = document.createElement('button');
    downloadBtn.id = 'exh-download-img-btn';
    downloadBtn.className = 'exh-status-ctrl-btn';
    downloadBtn.textContent = '⬇';
    downloadBtn.title = i18n.readerTitleDownloadImage || '下載目前頁面圖片';
    downloadBtn.addEventListener('click', downloadCurrentSlotImage);

    // 自動翻頁切換按鈕
    const autoPlayBtn = document.createElement('button');
    autoPlayBtn.id = 'exh-autoplay-btn';
    autoPlayBtn.className = 'exh-status-ctrl-btn';
    autoPlayBtn.textContent = i18n.readerAutoPlayOff || '▶ 自動翻頁';
    autoPlayBtn.addEventListener('click', cycleAutoPlay);

    // *** 新增：建立返回目錄按鈕 ***
    const exitButtonLink = document.createElement('a');
    exitButtonLink.id = 'exh-exit-btn';
    exitButtonLink.href = sanitizeSafeGalleryUrl(window.navigationContext.backToGalleryUrl) || '#';
    exitButtonLink.title = exitTooltipText;
    const exitIcon = document.createElement('img');
    exitIcon.src = `${window.location.origin}/img/b.png`;
    exitIcon.style.cssText = 'height: 18px; display: block;';
    exitIcon.referrerPolicy = 'no-referrer';
    exitIcon.onerror = () => {
        exitIcon.remove();
        exitButtonLink.textContent = '↩';
    };
    exitButtonLink.appendChild(exitIcon);
    exitButtonLink.addEventListener('click', (e) => {
        e.preventDefault();
        returnToGallery();
    });

    // *** 新增：建立中央容器 ***
    const centralContainer = document.createElement('div');
    centralContainer.id = 'exh-central-container';
    centralContainer.appendChild(statusText);
    centralContainer.appendChild(doublePageBtn);
    centralContainer.appendChild(coverSingleBtn);
    centralContainer.appendChild(directionBtn);
    centralContainer.appendChild(fullScreenBtn);
    centralContainer.appendChild(zoomOutBtn);
    centralContainer.appendChild(zoomResetBtn);
    centralContainer.appendChild(zoomInBtn);
    centralContainer.appendChild(brightnessBtn);
    centralContainer.appendChild(downloadBtn);
    centralContainer.appendChild(autoPlayBtn);
    centralContainer.appendChild(exitButtonLink);

    const styleSheet = document.createElement("style");
    styleSheet.id = STATUS_STYLE_ID;
    styleSheet.innerText = `
        #exh-prev-previews::-webkit-scrollbar, #exh-next-previews::-webkit-scrollbar { height: 4px; }
        #exh-prev-previews::-webkit-scrollbar-track, #exh-next-previews::-webkit-scrollbar-track { background: #333; }
        #exh-prev-previews::-webkit-scrollbar-thumb, #exh-next-previews::-webkit-scrollbar-thumb { background: #666; border-radius: 2px; }
        .exh-bar-hidden { display: none !important; }
        /* *** 新增：中央容器與按鈕的樣式 *** */
        #exh-central-container { display: flex; align-items: center; gap: 8px; flex-shrink: 0; padding: 0 10px; }
        #exh-status-text { cursor: pointer; padding: 2px 6px; border-radius: 4px; transition: background-color 0.15s ease; }
        #exh-status-text:hover { background-color: rgba(255, 255, 255, 0.12); }
        #exh-jump-page-input {
            width: 64px;
            padding: 2px 6px;
            font-size: 12px;
            border: 1px solid #3b82f6;
            border-radius: 4px;
            background: #1f2937;
            color: #fff;
            outline: none;
        }
        .exh-status-ctrl-btn {
            background: rgba(255, 255, 255, 0.08);
            color: #ccc;
            border: 1px solid #555;
            border-radius: 4px;
            padding: 3px 8px;
            font-size: 12px;
            cursor: pointer;
            transition: all 0.15s ease;
            white-space: nowrap;
        }
        .exh-status-ctrl-btn:hover { background: rgba(255, 255, 255, 0.18); color: #fff; }
        .exh-status-ctrl-btn.active { background: #2563eb; border-color: #3b82f6; color: #fff; }
        #exh-exit-btn { display: flex; align-items: center; justify-content: center; padding: 6px; border-radius: 5px; transition: background-color 0.2s; }
        #exh-exit-btn:hover { background-color: rgba(255, 255, 255, 0.1); }
    `;
    document.head.appendChild(styleSheet);

    statusBar.appendChild(prevPreviewArea);
    statusBar.appendChild(centralContainer);
    statusBar.appendChild(nextPreviewArea);
    document.body.appendChild(statusBar);

    if (!document.getElementById('exh-mini-progress-bar')) {
        const miniBar = document.createElement('div');
        miniBar.id = 'exh-mini-progress-bar';
        miniBar.style.cssText = `
            position: fixed; bottom: 0; left: 0; width: 100%; height: 3px;
            background: rgba(255, 255, 255, 0.14); z-index: 10002;
            pointer-events: none; display: none;
        `;
        const miniFill = document.createElement('div');
        miniFill.id = 'exh-mini-progress-fill';
        miniFill.style.cssText = `
            height: 100%; width: 0%; background: #3b82f6;
            transition: width 0.2s ease;
        `;
        miniBar.appendChild(miniFill);
        document.body.appendChild(miniBar);
    }

    updateControlButtonsUI();
    updateMiniProgressBar();
}

function addPreviewImageToStatus(imageUrl, pageUrl, direction, updateId) {
    if (window.navigationContext.previewUpdateId !== updateId) return;
    const containerId = direction === 'prev' ? 'exh-prev-previews' : 'exh-next-previews';
    const previewArea = document.getElementById(containerId);
    if (!previewArea) return;
    const existingLink = Array.from(previewArea.querySelectorAll('a')).find(
        a => a.getAttribute('href') === pageUrl
    );
    if (existingLink) return;
    const link = document.createElement('a');
    link.href = pageUrl;
    const img = document.createElement('img');
    img.src = imageUrl;
    img.style.cssText = `height: 40px; width: 40px; border-radius: 3px; border: 1px solid #555; object-fit: cover; display: block;`;
    link.appendChild(img);

    if (direction === 'prev') {
        previewArea.appendChild(link); // For reverse-flex, append works as intended
    } else {
        previewArea.appendChild(link);
    }
}

function updateStatusText() {
    const statusText = document.getElementById('exh-status-text');
    if (!statusText) return;

    const { masterList, currentIndex, totalImageCount } = window.navigationContext;
    const currentUrl = masterList[currentIndex];
    const currentPage = getPageNumberFromUrl(currentUrl) || '?';

    let pageLabel = `${currentPage}`;
    if (window.scriptSettings.doublePageMode && !isSinglePageSlot(currentIndex) && currentIndex + 1 < masterList.length) {
        const secondPage = getPageNumberFromUrl(masterList[currentIndex + 1]);
        if (secondPage) {
            pageLabel = `${currentPage}-${secondPage}`;
        }
    }

    const totalPages = totalImageCount || '?';
    const pageInfo = `${pageLabel} / ${totalPages}`;
    const prevCount = document.getElementById('exh-prev-previews')?.children.length || 0;
    const nextCount = document.getElementById('exh-next-previews')?.children.length || 0;
    let preloadInfo = '';
    if (prevCount > 0 || nextCount > 0) {
        const loadedParts = [];
        if (prevCount > 0) {
            loadedParts.push((i18n.readerPreloadPrev || 'Prev {count}').replace('{count}', String(prevCount)));
        }
        if (nextCount > 0) {
            loadedParts.push((i18n.readerPreloadNext || 'Next {count}').replace('{count}', String(nextCount)));
        }
        preloadInfo = `| ✅ ${loadedParts.join(' / ')}`;
    }
    statusText.textContent = `${pageInfo} ${preloadInfo}`;
    updateMiniProgressBar();
}

/**
 * 取得目前經正規化後的圖片縮放比例 (50 ~ 300)
 * @returns {number}
 */
function getNormalizedZoomPercent() {
    const raw = Number(window.scriptSettings.imageZoomScale);
    if (!Number.isFinite(raw)) return 100;
    return Math.max(MIN_ZOOM_PERCENT, Math.min(MAX_ZOOM_PERCENT, Math.round(raw)));
}

/**
 * 依據目前 1P/2P 模式、圖片全畫面模式、適應視窗與縮放比例，計算並套用單張圖片的精準顯示尺寸
 * @param {HTMLImageElement} img - 目標圖片元素
 * @param {HTMLElement} slot - 圖片所屬槽位元素
 */
function applyImageSizing(img, slot) {
    if (!img || !slot || !img.naturalWidth || !img.naturalHeight) return;

    const statusBar = document.getElementById('exh-status-bar');
    const isBarHidden = statusBar && statusBar.classList.contains('exh-bar-hidden');
    const barHeight = (!isBarHidden && statusBar) ? statusBar.offsetHeight : 0;

    const isFullScreen = Boolean(window.scriptSettings.fullScreenImage);
    const isFit = Boolean(window.scriptSettings.fitToWindow);
    const zoomScale = getNormalizedZoomPercent() / 100;
    const isDoubleSlot = slot.classList.contains('exh-double-slot');

    const viewportW = window.innerWidth;
    const viewportH = Math.max(100, window.innerHeight - barHeight);
    const boxW = isDoubleSlot ? Math.max(50, (viewportW - 4) / 2) : viewportW;
    const boxH = viewportH;

    const fitRatio = Math.min(boxW / img.naturalWidth, boxH / img.naturalHeight);
    let baseRatio;
    if (isFullScreen) {
        // 圖片全畫面模式：超出畫面時縮小，小於畫面時放大填滿
        baseRatio = fitRatio;
    } else if (isFit) {
        // 一般適應視窗模式：超出畫面時縮小，小於畫面時維持原尺寸
        baseRatio = Math.min(1, fitRatio);
    } else {
        // 原始尺寸模式
        baseRatio = 1;
    }

    const finalRatio = baseRatio * zoomScale;
    const targetW = Math.max(1, Math.round(img.naturalWidth * finalRatio));
    const targetH = Math.max(1, Math.round(img.naturalHeight * finalRatio));

    img.style.width = `${targetW}px`;
    img.style.height = `${targetH}px`;
    img.style.maxWidth = 'none';
    img.style.maxHeight = 'none';
    img.style.flexShrink = '0';
}

/**
 * 重新計算目前所有已載入槽位中的圖片顯示尺寸
 */
function recalculateAllSlotImageSizes() {
    const slider = document.getElementById('exh-image-slider');
    if (!slider) return;
    Array.from(slider.children).forEach(slot => {
        slot.querySelectorAll('img').forEach(img => {
            if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                applyImageSizing(img, slot);
            }
        });
    });
}

function applyFitStyle() {
    const existingStyle = document.getElementById(FIT_STYLE_ID);
    if (existingStyle) existingStyle.remove();
    const statusBar = document.getElementById('exh-status-bar');
    const isBarHidden = statusBar && statusBar.classList.contains('exh-bar-hidden');
    const barHeight = (!isBarHidden && statusBar) ? statusBar.offsetHeight : 0;
    const style = document.createElement('style');
    style.id = FIT_STYLE_ID;

    const isFullScreen = Boolean(window.scriptSettings.fullScreenImage);
    const isFit = Boolean(window.scriptSettings.fitToWindow);
    const zoomPercent = getNormalizedZoomPercent();
    const brightness = getNormalizedBrightness();
    const needsSlotScroll = !isFit || zoomPercent > 100;

    style.textContent = `
        #exh-viewer { height: calc(100vh - ${barHeight}px) !important; overflow: hidden !important; }
        .exh-image-slot {
            overflow: ${needsSlotScroll ? 'auto' : 'hidden'} !important;
            justify-content: safe center !important;
            align-items: safe center !important;
        }
        .exh-image-slot img {
            filter: brightness(${brightness}%) !important;
            user-select: none;
            -webkit-user-drag: none;
        }
        ${isFullScreen ? `
        .exh-image-slot:not(.exh-double-slot) img { width: 100%; height: 100%; object-fit: contain; }
        .exh-image-slot.exh-double-slot img { width: calc(50% - 2px); height: 100%; object-fit: contain; }
        ` : (!isFit ? `.exh-image-slot img { max-height: none !important; }` : '')}
    `;
    document.head.appendChild(style);
    recalculateAllSlotImageSizes();
    updateControlButtonsUI();
    updateMiniProgressBar();
}

function setPreviewBarVisibility(shouldHide) {
    const statusBar = document.getElementById('exh-status-bar');
    if (statusBar) {
        statusBar.classList.toggle('exh-bar-hidden', shouldHide);
        applyFitStyle();
    }
}

async function toggleFitToWindow() {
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
    applyFitStyle();
}

/**
 * 切換圖片全畫面縮放模式（超出畫面縮小、小於全畫面時放大，同時支援 1P 與 2P）
 */
async function toggleFullScreenImage() {
    window.scriptSettings.fullScreenImage = !window.scriptSettings.fullScreenImage;
    await browser.storage.local.set({ fullScreenImage: window.scriptSettings.fullScreenImage });
    applyFitStyle();
}

/**
 * 依指定增量調整圖片顯示縮放比例並持久化設定
 * @param {number} deltaPercent - 縮放百分比增減量（正值為放大、負值為縮小）
 */
async function adjustImageZoom(deltaPercent) {
    const current = getNormalizedZoomPercent();
    const next = Math.max(MIN_ZOOM_PERCENT, Math.min(MAX_ZOOM_PERCENT, current + deltaPercent));
    if (next === current) return;
    window.scriptSettings.imageZoomScale = next;
    await browser.storage.local.set({ imageZoomScale: next });
    applyFitStyle();
}

/**
 * 將圖片顯示縮放比例重設為 100%
 */
async function resetImageZoom() {
    window.scriptSettings.imageZoomScale = 100;
    await browser.storage.local.set({ imageZoomScale: 100 });
    applyFitStyle();
}

async function togglePreviewBar() {
    window.scriptSettings.hidePreviewBar = !window.scriptSettings.hidePreviewBar;
    await browser.storage.local.set({ hidePreviewBar: window.scriptSettings.hidePreviewBar });
    setPreviewBarVisibility(window.scriptSettings.hidePreviewBar);
}

/**
 * 同步更新滑動槽位，保留已載入圖片的 DOM 節點，避免重建時畫面閃爍或跳動
 * @param {string[]} list - 完整的圖片頁面網址陣列
 */
function rebuildSlider(list) {
    const slider = document.getElementById('exh-image-slider');
    if (!slider) return;

    const existingSlotsByUrl = new Map();
    Array.from(slider.children).forEach(child => {
        if (child.dataset.pageUrl) {
            existingSlotsByUrl.set(child.dataset.pageUrl, child);
        }
    });

    const fragment = document.createDocumentFragment();
    for (let i = 0; i < list.length; i++) {
        const pageUrl = list[i];
        let slot = existingSlotsByUrl.get(pageUrl);
        if (!slot) {
            slot = document.createElement('div');
            slot.className = 'exh-image-slot';
            slot.dataset.pageUrl = pageUrl;
        }
        slot.dataset.index = i;
        fragment.appendChild(slot);
    }

    slider.innerHTML = '';
    slider.appendChild(fragment);
}

/**
 * 在不觸發滑動動畫的情況下，將 slider 定位到指定索引
 * @param {number} index - 目標索引
 */
function syncSliderPositionInstant(index) {
    const slider = document.getElementById('exh-image-slider');
    if (!slider || index < 0) return;
    const prevTransition = slider.style.transition;
    slider.style.transition = 'none';
    slider.style.transform = `translateX(-${index * 100}vw)`;
    // 強制瀏覽器同步計算排版，確保無動畫瞬移生效
    void slider.offsetHeight;
    slider.style.transition = prevTransition;
}

function setSlotError(slot, message, pageIdentifier) {
    while (slot.firstChild) {
        slot.removeChild(slot.firstChild);
    }
    const errorDiv = document.createElement('div');
    errorDiv.style.color = '#ff8a8a';
    errorDiv.style.textAlign = 'center';
    const text1 = document.createTextNode(message);
    errorDiv.appendChild(text1);
    if (pageIdentifier) {
        const br = document.createElement('br');
        const text2 = document.createTextNode(pageIdentifier);
        errorDiv.appendChild(br);
        errorDiv.appendChild(text2);
    }

    const retryBtn = document.createElement('button');
    retryBtn.type = 'button';
    retryBtn.className = 'exh-status-ctrl-btn exh-retry-img-btn';
    retryBtn.textContent = i18n.readerRetryImageBtn || '↻ 重新載入圖片';
    retryBtn.style.marginTop = '12px';
    retryBtn.style.display = 'inline-block';
    retryBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const slotIdx = parseInt(slot.dataset.index, 10);
        if (!Number.isFinite(slotIdx)) return;
        const pageUrl = slot.dataset.pageUrl;
        if (pageUrl) {
            window.navigationContext.preloadedPages?.delete(pageUrl);
        }
        delete slot.dataset.loading;
        delete slot.dataset.renderedMode;
        slot.innerHTML = '';
        await loadSlot(slotIdx);
    });
    errorDiv.appendChild(document.createElement('br'));
    errorDiv.appendChild(retryBtn);
    slot.appendChild(errorDiv);
}

/**
 * 建立具備破圖智慧重載能力與載入回呼的圖片元素
 * @param {string} galleryId - 圖庫 ID
 * @param {string} pageUrl - 圖片頁面網址
 * @param {string} imgUrl - 圖片網址
 * @param {HTMLElement} slot - 所屬槽位
 * @param {Function|null} [onLoadCallback=null] - 圖片載入完成後的回呼函式
 * @returns {HTMLImageElement}
 */
function createReaderImageElement(galleryId, pageUrl, imgUrl, slot, onLoadCallback = null) {
    const img = document.createElement('img');
    if (typeof onLoadCallback === 'function') {
        img.onload = () => onLoadCallback(img);
    }
    img.onerror = async () => {
        console.warn(`[ExH] 圖片 ${imgUrl} 載入失敗。正在嘗試智慧重載...`);
        img.onerror = null;
        const success = await reloadImageFromAPI(pageUrl, img);
        if (!success) {
            if (slot.children.length <= 1) {
                setSlotError(slot, i18n.readerErrReloadFailed || 'Image reload failed', pageUrl.split('/').pop());
            }
        } else {
            window.navigationContext.preloadedPages?.set(pageUrl, img.src);
            await browser.runtime.sendMessage({ type: 'cache_image', galleryId, pageUrl, imageUrl: img.src }).catch(() => {});
        }
    };
    img.src = imgUrl;
    return img;
}

/**
 * 處理圖片載入後的橫向跨頁圖偵測，必要時將該槽位即時調整為單頁顯示
 * @param {HTMLImageElement} img - 已載入的圖片元素
 * @param {number} imgIndex - 該圖片在 masterList 中的索引
 * @param {HTMLElement} slot - 圖片所屬的槽位容器
 * @param {boolean} isRtl - 目前是否為右開 (RTL) 閱讀方向
 */
function handleLandscapeImageCheck(img, imgIndex, slot, isRtl) {
    if (!img || !img.naturalWidth || !img.naturalHeight) return;
    if (img.naturalWidth > img.naturalHeight * 1.05 && !landscapePageIndexSet.has(imgIndex)) {
        landscapePageIndexSet.add(imgIndex);
        if (window.scriptSettings.doublePageAutoSpread && slot && slot.classList.contains('exh-double-slot')) {
            slot.classList.remove('exh-double-slot', 'exh-rtl-slot');
            while (slot.children.length > 1) {
                slot.removeChild(slot.lastChild);
            }
            slot.dataset.renderedMode = `1P_${isRtl ? 'RTL' : 'LTR'}`;
            updateStatusText();
            slot.querySelectorAll('img').forEach(remainImg => applyImageSizing(remainImg, slot));
            return;
        }
    }
    applyImageSizing(img, slot);
}

async function loadSlot(index) {
    const { masterList, galleryId } = window.navigationContext;
    if (index < 0 || index >= masterList.length) return;
    const slider = document.getElementById('exh-image-slider');
    if (!slider || !slider.children[index]) return;
    const slot = slider.children[index];
    const pageUrl = masterList[index];
    slot.dataset.pageUrl = pageUrl;

    const shouldDouble = window.scriptSettings.doublePageMode && !isSinglePageSlot(index) && (index + 1 < masterList.length);
    const isRtl = Boolean(window.scriptSettings.reverseReadingDirection);
    const targetModeKey = `${shouldDouble ? '2P' : '1P'}_${isRtl ? 'RTL' : 'LTR'}`;

    if (slot.dataset.loading === 'true' || (slot.children.length > 0 && slot.dataset.renderedMode === targetModeKey)) {
        return;
    }
    slot.classList.toggle('exh-double-slot', shouldDouble);
    slot.classList.toggle('exh-rtl-slot', shouldDouble && isRtl);
    const loadSeq = (Number(slot.dataset.loadSeq) || 0) + 1;
    slot.dataset.loadSeq = String(loadSeq);
    slot.dataset.loading = 'true';

    try {
        const primaryUrlPromise = resolvePageImageUrl(galleryId, pageUrl);
        const secondaryPageUrl = shouldDouble ? masterList[index + 1] : null;
        const secondaryUrlPromise = secondaryPageUrl ? resolvePageImageUrl(galleryId, secondaryPageUrl) : Promise.resolve(null);

        const [imgUrl, secondImgUrl] = await Promise.all([primaryUrlPromise, secondaryUrlPromise]);
        if (!slot.isConnected || slot.dataset.loadSeq !== String(loadSeq)) {
            return;
        }

        if (!imgUrl) {
            setSlotError(slot, i18n.readerErrImageNotFound || 'Image link not found', pageUrl.split('/').pop());
            return;
        }

        while (slot.firstChild) slot.removeChild(slot.firstChild);

        const primaryImg = createReaderImageElement(
            galleryId,
            pageUrl,
            imgUrl,
            slot,
            (loadedImg) => handleLandscapeImageCheck(loadedImg, index, slot, isRtl)
        );
        slot.appendChild(primaryImg);

        if (shouldDouble && secondImgUrl && secondaryPageUrl) {
            const secondaryImg = createReaderImageElement(
                galleryId,
                secondaryPageUrl,
                secondImgUrl,
                slot,
                (loadedImg) => handleLandscapeImageCheck(loadedImg, index + 1, slot, isRtl)
            );
            slot.appendChild(secondaryImg);
        }

        slot.dataset.renderedMode = targetModeKey;
    } catch (error) {
        if (!slot.isConnected || slot.dataset.loadSeq !== String(loadSeq)) return;
        console.error(`[ExH] 載入 slot ${index} (${pageUrl}) 時發生嚴重錯誤:`, error);
        setSlotError(slot, i18n.readerErrLoadFailed || 'Error loading image', null);
    } finally {
        if (slot.dataset.loadSeq === String(loadSeq)) {
            delete slot.dataset.loading;
        }
    }
}

async function processLink(pageUrl, direction, preloadedPagesMap, galleryId, updateId) {
    if (window.navigationContext.previewUpdateId !== updateId) return;
    if (window.navigationContext.preloadedPages?.has(pageUrl)) {
        preloadedPagesMap.set(pageUrl, window.navigationContext.preloadedPages.get(pageUrl));
    }
    if (preloadedPagesMap.has(pageUrl)) {
        addPreviewImageToStatus(preloadedPagesMap.get(pageUrl), pageUrl, direction, updateId);
    } else {
        const doc = await fetchAndParsePage(pageUrl);
        if (window.navigationContext.previewUpdateId !== updateId) return;
        if (doc) {
            const imageElement = doc.getElementById('img');
            if (imageElement && imageElement.src) {
                const imageUrl = imageElement.src;
                new Image().src = imageUrl;
                addPreviewImageToStatus(imageUrl, pageUrl, direction, updateId);
                window.navigationContext.preloadedPages?.set(pageUrl, imageUrl);
                await browser.runtime.sendMessage({ type: 'cache_image', galleryId, pageUrl, imageUrl }).catch(() => {});
            }
        }
    }
}

async function updatePreviewBar() {
    const { masterList, currentIndex, galleryId } = window.navigationContext;
    if (!masterList || currentIndex === -1 || !galleryId) return;

    const currentUpdateId = ++window.navigationContext.previewUpdateId;
    const prevPreviewsEl = document.getElementById('exh-prev-previews');
    const nextPreviewsEl = document.getElementById('exh-next-previews');
    if (prevPreviewsEl) prevPreviewsEl.textContent = '';
    if (nextPreviewsEl) nextPreviewsEl.textContent = '';
    updateStatusText();

    const linksRes = await browser.runtime.sendMessage({ type: 'get_all_links', galleryId }).catch(() => ({ preloadedPages: {} }));
    const preloadedPages = linksRes?.preloadedPages;
    const preloadedPagesMap = new Map(Object.entries(preloadedPages || {}));

    // *** 修改重點：產生由近到遠的交錯載入順序，並將同一距離的頁面並行載入以提升速度 ***
    const preloadCount = window.scriptSettings.preloadCount;
    for (let i = 1; i <= preloadCount; i++) {
        if (window.navigationContext.previewUpdateId !== currentUpdateId) return;
        
        const nextIndex = currentIndex + i;
        const prevIndex = currentIndex - i;
        const batch = [];

        // 新增下一頁的連結 (如果存在)
        if (nextIndex < masterList.length) {
            batch.push({ url: masterList[nextIndex], direction: 'next' });
        }
        // 新增上一頁的連結 (如果存在)
        if (prevIndex >= 0) {
            batch.push({ url: masterList[prevIndex], direction: 'prev' });
        }

        // 並行處理同一個距離的 next 和 prev 頁面，大幅加快整體載入速度
        if (batch.length > 0) {
            await Promise.all(batch.map(item => 
                processLink(item.url, item.direction, preloadedPagesMap, galleryId, currentUpdateId)
            ));
        }
    }

    if (window.navigationContext.previewUpdateId === currentUpdateId) updateStatusText();
}

/**
 * 取得目前已索引的圖庫分頁編號陣列（優先使用本地 Map，防止 MV3 背景腳本休眠遺失）
 * @returns {Promise<number[]>}
 */
async function getIndexedPageNumbers() {
    const { galleryId, indexedPages } = window.navigationContext;
    if (indexedPages && indexedPages.size > 0) {
        return Array.from(indexedPages.keys()).map(Number);
    }
    const galleryData = await browser.runtime.sendMessage({ type: 'get_gallery_data', galleryId }).catch(() => null);
    return galleryData && galleryData.pages ? Object.keys(galleryData.pages).map(Number) : [];
}

async function proactiveIndexCheck(currentIndex) {
    try {
        const { galleryId, totalGalleryPages, cleanBaseGalleryUrl, backToGalleryUrl } = window.navigationContext;
        const baseUrl = cleanBaseGalleryUrl || backToGalleryUrl;
        const indexedPageNumbers = await getIndexedPageNumbers();
        const lastIndexedPage = indexedPageNumbers.length > 0 ? Math.max(...indexedPageNumbers) : -1;
        const lastKnownImageIndex = window.navigationContext.masterList.length - 1;
        const triggerIndex = lastKnownImageIndex - window.scriptSettings.preloadCount;

        if (currentIndex >= triggerIndex && lastIndexedPage < totalGalleryPages - 1) {
            const nextPageIndex = lastIndexedPage + 1;
            if (window.navigationContext.isIndexingPage === nextPageIndex) return;
            window.navigationContext.isIndexingPage = nextPageIndex;

            const previousLength = window.navigationContext.masterList.length;
            console.log(`[ExH] 預測性觸發：已到達頁面 ${currentIndex + 1}，開始索引下一個圖庫分頁 (${nextPageIndex + 1})。`);
            await ensurePagesAreIndexed(galleryId, [nextPageIndex], baseUrl);

            const newMasterList = window.navigationContext.masterList;
            if (newMasterList.length > previousLength) {
                console.log(`[ExH] 預測性更新 masterList：從 ${previousLength} 到 ${newMasterList.length} 個項目。`);
                rebuildSlider(newMasterList);

                // 若目前不在翻頁動畫中，根據當前網址重新校準索引與位置
                if (!window.navigationContext.isNavigating) {
                    const resolvedIdx = findIndexInMasterList(newMasterList, window.location.href);
                    if (resolvedIdx !== -1 && resolvedIdx !== window.navigationContext.currentIndex) {
                        window.navigationContext.currentIndex = resolvedIdx;
                        syncSliderPositionInstant(resolvedIdx);
                    }
                    const actualCurrentIndex = window.navigationContext.currentIndex;
                    loadSlot(actualCurrentIndex - 1);
                    loadSlot(actualCurrentIndex);
                    loadSlot(actualCurrentIndex + 1);
                    updatePreviewBar();
                }
            }
            window.navigationContext.isIndexingPage = null;
        }
    } catch (error) {
        console.error("[ExH] 預測性索引檢查時發生錯誤:", error);
        window.navigationContext.isIndexingPage = null;
    }
}

async function navigateTo(targetIndex, targetUrlOverride = null, allowBoundaryExit = false) {
    if (window.navigationContext.isNavigating) {
        return;
    }
    window.navigationContext.isNavigating = true;
    try {
        const { galleryId, totalGalleryPages, cleanBaseGalleryUrl, backToGalleryUrl } = window.navigationContext;
        const safeTotalGalleryPages = totalGalleryPages || 1;
        const baseUrl = cleanBaseGalleryUrl || backToGalleryUrl;
        const currentUrlBeforeWait = window.navigationContext.masterList[window.navigationContext.currentIndex] || window.location.href;
        const relativeStep = targetIndex - window.navigationContext.currentIndex;

        // 若預測性索引 (proactiveIndexCheck) 正在進行中，先等待佇列完成，避免重複抓頁或跳頁
        if (window.navigationContext.isIndexingPage !== null) {
            await ensurePagesAreIndexed(galleryId, [], baseUrl);
            rebuildSlider(window.navigationContext.masterList);
            const anchoredIdx = findIndexInMasterList(window.navigationContext.masterList, currentUrlBeforeWait);
            if (anchoredIdx !== -1) {
                window.navigationContext.currentIndex = anchoredIdx;
                syncSliderPositionInstant(anchoredIdx);
                targetIndex = targetUrlOverride
                    ? findIndexInMasterList(window.navigationContext.masterList, targetUrlOverride)
                    : anchoredIdx + relativeStep;
            }
        }

        if (targetIndex < 0) {
            const indexedPageNumbers = await getIndexedPageNumbers();
            const firstIndexedPage = indexedPageNumbers.length > 0 ? Math.min(...indexedPageNumbers) : -1;
            if (firstIndexedPage > 0) {
                const prevPageToIndex = firstIndexedPage - 1;
                const previousMasterListLength = window.navigationContext.masterList.length;
                await ensurePagesAreIndexed(galleryId, [prevPageToIndex], baseUrl);
                const newMasterList = window.navigationContext.masterList;
                if (newMasterList.length > previousMasterListLength) {
                    rebuildSlider(newMasterList);
                    const newCurrentIdx = findIndexInMasterList(newMasterList, currentUrlBeforeWait);
                    if (newCurrentIdx !== -1) {
                        window.navigationContext.currentIndex = newCurrentIdx;
                        syncSliderPositionInstant(newCurrentIdx);
                        targetIndex = newCurrentIdx + relativeStep;
                    } else {
                        const addedCount = newMasterList.length - previousMasterListLength;
                        window.navigationContext.currentIndex += addedCount;
                        syncSliderPositionInstant(window.navigationContext.currentIndex);
                        targetIndex = window.navigationContext.currentIndex - 1;
                    }
                } else {
                    return;
                }
            } else {
                if (allowBoundaryExit) {
                    returnToGallery();
                }
                return;
            }
        }

        if (targetIndex >= window.navigationContext.masterList.length) {
            const indexedPageNumbers = await getIndexedPageNumbers();
            const lastIndexedPage = indexedPageNumbers.length > 0 ? Math.max(...indexedPageNumbers) : -1;

            if (lastIndexedPage < safeTotalGalleryPages - 1) {
                const nextPageToIndex = lastIndexedPage + 1;
                const previousMasterListLength = window.navigationContext.masterList.length;
                await ensurePagesAreIndexed(galleryId, [nextPageToIndex], baseUrl);

                const newMasterList = window.navigationContext.masterList;
                if (newMasterList.length > previousMasterListLength) {
                    rebuildSlider(newMasterList);
                    const newCurrentIdx = findIndexInMasterList(newMasterList, currentUrlBeforeWait);
                    if (newCurrentIdx !== -1) {
                        window.navigationContext.currentIndex = newCurrentIdx;
                        syncSliderPositionInstant(newCurrentIdx);
                        targetIndex = targetUrlOverride
                            ? findIndexInMasterList(newMasterList, targetUrlOverride)
                            : newCurrentIdx + relativeStep;
                    }
                } else {
                    return;
                }
            } else {
                if (allowBoundaryExit) {
                    returnToGallery();
                }
                return;
            }
        }

        const targetUrl = window.navigationContext.masterList[targetIndex];
        if (targetUrl) {
            history.pushState(null, '', targetUrl);
            window.navigationContext.currentIndex = targetIndex;
            window.navigationContext.lastKnownUrlIndex = targetIndex;
            const slider = document.getElementById('exh-image-slider');
            if (!slider) return;
            slider.style.transform = `translateX(-${targetIndex * 100}vw)`;
            proactiveIndexCheck(targetIndex);
            recordCurrentProgress(targetIndex);
        } else {
            return;
        }
        loadSlot(targetIndex - 1);
        loadSlot(targetIndex);
        loadSlot(targetIndex + 1);
        if (window.scriptSettings.doublePageMode) {
            loadSlot(targetIndex + 2);
        }
        updatePreviewBar();

    } catch (error) {
        console.error(`[ExH] 導覽至索引 ${targetIndex} 時發生錯誤:`, error);
    } finally {
        window.navigationContext.isNavigating = false;
    }
}

/**
 * 依據指定方向進行翻頁步進（支援單頁、雙頁模式、橫向寬圖單頁、跨分頁索引與頭尾頁跳回目錄）
 * @param {number} direction - 翻頁方向：1 為下一頁，-1 為上一頁
 * @param {boolean} [allowBoundaryExit=true] - 位於頭頁往回翻或尾頁往後翻時，是否跳回畫廊目錄
 */
function stepPage(direction, allowBoundaryExit = true) {
    const currentUrl = window.location.href;
    const resolvedIndexFromPath = findIndexInMasterList(window.navigationContext.masterList, currentUrl);
    const baseIndex = resolvedIndexFromPath !== -1 ? resolvedIndexFromPath : window.navigationContext.currentIndex;

    if (resolvedIndexFromPath !== -1 && resolvedIndexFromPath !== window.navigationContext.currentIndex) {
        window.navigationContext.currentIndex = resolvedIndexFromPath;
    }

    if (direction > 0) {
        const forwardStep = (window.scriptSettings.doublePageMode && !isSinglePageSlot(baseIndex)) ? 2 : 1;
        navigateTo(baseIndex + forwardStep, null, allowBoundaryExit);
    } else if (direction < 0) {
        let backwardStep = 1;
        if (window.scriptSettings.doublePageMode) {
            if (baseIndex === 1 && window.scriptSettings.doublePageCoverSingle) {
                backwardStep = 1;
            } else if (baseIndex > 0 && isSinglePageSlot(baseIndex - 1)) {
                backwardStep = 1;
            } else {
                backwardStep = 2;
            }
        }
        // 若目前並非位於索引 0（例如雙頁模式在第 2 頁往回翻 2 頁），先停在第 1 頁，避免未看第 1 頁就直接跳回目錄
        const targetIndex = (baseIndex > 0 && baseIndex - backwardStep < 0) ? 0 : baseIndex - backwardStep;
        navigateTo(targetIndex, null, allowBoundaryExit);
    }
}

/**
 * 判斷按下的按鍵是否符合目標快捷鍵（針對 '=' / '+' 與 '-' / '_' 提供鍵盤相容支援）
 * @param {string} pressedKey - 使用者按下的按鍵（小寫）
 * @param {string} configuredKey - 設定的快捷鍵（小寫）
 * @returns {boolean}
 */
function matchesHotkey(pressedKey, configuredKey) {
    if (!pressedKey || !configuredKey) return false;
    const target = String(configuredKey).toLowerCase();
    if (pressedKey === target) return true;
    if (target === '=' && pressedKey === '+') return true;
    if (target === '+' && pressedKey === '=') return true;
    if (target === '-' && pressedKey === '_') return true;
    return false;
}

/**
 * 處理水平閱讀模式的滑鼠滾輪翻頁事件，具備縮放保護、狀態列保護、原始尺寸與放大捲動保護與 220ms 防抖冷卻
 * @param {WheelEvent} event - 滑鼠滾輪事件物件
 */
function handleHorizontalWheel(event) {
    if (!window.scriptSettings.enableWheelFlip) return;
    if (event.ctrlKey || event.target?.tagName === 'INPUT' || event.target?.tagName === 'TEXTAREA') return;
    if (event.target?.closest?.('#exh-status-bar')) return;

    if (!window.scriptSettings.fitToWindow || getNormalizedZoomPercent() > 100) {
        const activeSlot = document.getElementById('exh-image-slider')?.children?.[window.navigationContext.currentIndex];
        const scrollContainer = (activeSlot && activeSlot.scrollHeight > activeSlot.clientHeight + 2)
            ? activeSlot
            : document.getElementById('exh-viewer');
        if (scrollContainer && scrollContainer.scrollHeight > scrollContainer.clientHeight + 2) {
            if (event.deltaY > 0 && scrollContainer.scrollTop + scrollContainer.clientHeight < scrollContainer.scrollHeight - 5) {
                return;
            }
            if (event.deltaY < 0 && scrollContainer.scrollTop > 5) {
                return;
            }
        }
    }

    if (Math.abs(event.deltaY) < 15) return;

    const now = Date.now();
    if (now - lastWheelFlipTime < WHEEL_FLIP_COOLDOWN_MS) {
        event.preventDefault();
        return;
    }

    lastWheelFlipTime = now;
    event.preventDefault();
    if (event.deltaY > 0) {
        stepPage(1);
    } else if (event.deltaY < 0) {
        stepPage(-1);
    }
}

function handleHorizontalKeyDown(event) {
    const tagName = event.target?.tagName;
    if (tagName === 'INPUT' || tagName === 'TEXTAREA' || event.target?.isContentEditable) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const key = event.key.toLowerCase();

    if (matchesHotkey(key, window.scriptSettings.keyFit)) { event.preventDefault(); toggleFitToWindow(); return; }
    if (matchesHotkey(key, window.scriptSettings.keyFullScreen)) { event.preventDefault(); toggleFullScreenImage(); return; }
    if (matchesHotkey(key, window.scriptSettings.keyZoomIn)) { event.preventDefault(); adjustImageZoom(ZOOM_STEP_PERCENT); return; }
    if (matchesHotkey(key, window.scriptSettings.keyZoomOut)) { event.preventDefault(); adjustImageZoom(-ZOOM_STEP_PERCENT); return; }
    if (matchesHotkey(key, window.scriptSettings.keyZoomReset)) { event.preventDefault(); resetImageZoom(); return; }
    if (matchesHotkey(key, window.scriptSettings.keyReload)) { event.preventDefault(); reloadCurrentSlotImages(); return; }
    if (matchesHotkey(key, window.scriptSettings.keyHide)) { event.preventDefault(); togglePreviewBar(); return; }
    if (matchesHotkey(key, window.scriptSettings.keyExit)) {
        event.preventDefault();
        returnToGallery();
        return;
    }
    if (matchesHotkey(key, window.scriptSettings.keyClear)) {
        event.preventDefault();
        if (window.navigationContext.preloadedPages) {
            window.navigationContext.preloadedPages.clear();
        }
        browser.runtime.sendMessage({ type: 'clear_all_cache' }).then(response => {
            if (response && response.success) {
                const statusText = document.getElementById('exh-status-text');
                if (statusText) {
                    const msg = i18n.cacheClearedSuccess
                        ? i18n.cacheClearedSuccess.replace('{count}', response.clearedCount)
                        : `✅ 已清除 ${response.clearedCount} 個圖庫的快取！`;
                    statusText.textContent = msg;
                    setTimeout(() => { updateStatusText(); }, 2000);
                }
            }
        }).catch(() => {});
        return;
    }
    const isPrevKey = key === 'arrowleft' || matchesHotkey(key, window.scriptSettings.keyPrev);
    const isNextKey = key === 'arrowright' || matchesHotkey(key, window.scriptSettings.keyNext);
    if (isPrevKey || isNextKey) {
        event.preventDefault();
        event.stopImmediatePropagation();

        const isLeftAction = isPrevKey;
        const isRtl = Boolean(window.scriptSettings.reverseReadingDirection);
        const shouldGoForward = isRtl ? isLeftAction : !isLeftAction;
        stepPage(shouldGoForward ? 1 : -1);
    }
}

/**
 * 處理閱讀器畫面滑鼠按下事件，於圖片超出槽位時啟動拖曳平移，並記錄點擊起始座標供點擊翻頁判斷
 * @param {MouseEvent} event - 滑鼠按下事件
 */
function handleViewerMouseDown(event) {
    if (event.button !== 0) return;
    if (event.target?.closest?.('#exh-status-bar, button, a, input')) return;
    const activeSlot = document.getElementById('exh-image-slider')?.children?.[window.navigationContext.currentIndex];
    if (!activeSlot) return;

    const isScrollable = activeSlot.scrollWidth > activeSlot.clientWidth + 2 || activeSlot.scrollHeight > activeSlot.clientHeight + 2;
    dragPanState = {
        slot: activeSlot,
        startX: event.clientX,
        startY: event.clientY,
        scrollLeft: activeSlot.scrollLeft,
        scrollTop: activeSlot.scrollTop,
        isScrollable,
        moved: false,
    };
    if (isScrollable) {
        activeSlot.style.cursor = 'grabbing';
        event.preventDefault();
    }
}

/**
 * 處理拖曳平移時的滑鼠移動事件，同步更新槽位捲動偏移量
 * @param {MouseEvent} event - 滑鼠移動事件
 */
function handleViewerMouseMove(event) {
    if (!dragPanState) return;
    const dx = event.clientX - dragPanState.startX;
    const dy = event.clientY - dragPanState.startY;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
        dragPanState.moved = true;
    }
    if (dragPanState.isScrollable && dragPanState.moved) {
        dragPanState.slot.scrollLeft = dragPanState.scrollLeft - dx;
        dragPanState.slot.scrollTop = dragPanState.scrollTop - dy;
    }
}

/**
 * 處理滑鼠放開事件，結束拖曳平移；若未拖曳且開啟點擊翻頁則依左右半區與閱讀方向翻頁
 * @param {MouseEvent} event - 滑鼠放開事件
 */
function handleViewerMouseUp(event) {
    if (!dragPanState) return;
    const state = dragPanState;
    dragPanState = null;
    if (state.slot) {
        state.slot.style.cursor = '';
    }
    if (!state.moved && window.scriptSettings.enableClickFlip) {
        if (event.target?.closest?.('#exh-status-bar, button, a, input')) return;
        const isLeftHalf = event.clientX < window.innerWidth / 2;
        const isRtl = Boolean(window.scriptSettings.reverseReadingDirection);
        const shouldGoForward = isRtl ? isLeftHalf : !isLeftHalf;
        stepPage(shouldGoForward ? 1 : -1);
    }
}

function runHorizontalSliderReader() {
    if (!hasBoundPreviewClick) {
        document.body.addEventListener('click', handlePreviewClick, true);
        hasBoundPreviewClick = true;
    }

    createStatusDisplay();
    setPreviewBarVisibility(window.scriptSettings.hidePreviewBar);

    const viewer = document.createElement('div');
    viewer.id = 'exh-viewer';
    const slider = document.createElement('div');
    slider.id = 'exh-image-slider';
    originalBodyOverflow = document.body.style.overflow || '';
    hiddenElements = [];
    Array.from(document.body.children).forEach(child => {
        if (child.id !== 'exh-status-bar' && child.id !== 'exh-mini-progress-bar') {
            hiddenElements.push({ element: child, display: child.style.display || '' });
            child.style.display = 'none';
        }
    });
    document.body.style.overflow = 'hidden';
    document.body.appendChild(viewer);
    viewer.appendChild(slider);
    const viewerStyle = document.createElement('style');
    viewerStyle.id = VIEWER_STYLE_ID;
    viewerStyle.textContent = `
        #exh-viewer { position: fixed; top: 0; left: 0; width: 100vw; height: 100vh; overflow: hidden; z-index: 10000; }
        #exh-image-slider { display: flex; height: 100%; transition: transform 0.3s ease-in-out; }
        .exh-image-slot { width: 100vw; height: 100%; flex-shrink: 0; display: flex; justify-content: center; align-items: center; }
        .exh-image-slot img { max-width: 100%; max-height: 100%; width: auto; height: auto; object-fit: contain; }
        .exh-image-slot.exh-double-slot { gap: 4px; }
        .exh-image-slot.exh-double-slot img { max-width: calc(50% - 2px); max-height: 100%; }
        .exh-image-slot.exh-rtl-slot { flex-direction: row-reverse; }`;
    document.head.appendChild(viewerStyle);

    const statusText = document.getElementById('exh-status-text');
    if (statusText) {
        statusText.textContent = i18n.readerStatusInitializing || 'Initializing reader...';
    }

    const currentUrl = window.location.href;

    // --- 修改：完全廢除 pageNumber - 1，使用精準網址比對 ---
    let currentIndex = findIndexInMasterList(window.navigationContext.masterList, currentUrl);

    if (currentIndex === -1 && window.navigationContext.masterList.length > 0) {
        // 如果連精準比對都失敗，再使用原先的 pageNumber - 1 當作最後手段
        const pageNumber = parseInt(getPageNumberFromUrl(currentUrl) || '', 10);
        const fallbackIndex = Number.isFinite(pageNumber) ? pageNumber - 1 : -1;
        currentIndex = (fallbackIndex >= 0 && fallbackIndex < window.navigationContext.masterList.length) ? fallbackIndex : 0;
        console.warn(`[ExH] 無法在 masterList 找到網址，退回備用索引: ${currentIndex}`);
    }

    if (currentIndex === -1) {
        if (statusText) {
            statusText.textContent = i18n.readerStatusPageNotFound || '❌ Error: Page not found in current index range.';
        }
        return;
    }

    rebuildSlider(window.navigationContext.masterList);
    slider.style.transition = 'none';

    window.navigationContext.currentIndex = currentIndex;
    slider.style.transform = `translateX(-${currentIndex * 100}vw)`;
    loadSlot(currentIndex - 1);
    loadSlot(currentIndex);
    loadSlot(currentIndex + 1);
    if (window.scriptSettings.doublePageMode) {
        loadSlot(currentIndex + 2);
    }
    updatePreviewBar();
    recordCurrentProgress(currentIndex);

    setTimeout(() => { slider.style.transition = ''; }, 50);
    applyFitStyle();
    document.addEventListener('keydown', handleHorizontalKeyDown, true);
    window.addEventListener('wheel', handleHorizontalWheel, { passive: false, capture: true });
    window.addEventListener('resize', recalculateAllSlotImageSizes);
    viewer.addEventListener('mousedown', handleViewerMouseDown);
    window.addEventListener('mousemove', handleViewerMouseMove);
    window.addEventListener('mouseup', handleViewerMouseUp);
}

function handlePreviewClick(e) {
    const link = e.target.closest('#exh-prev-previews a, #exh-next-previews a');
    if (link) {
        e.preventDefault();
        const targetUrl = link.href;
        const targetIndex = findIndexInMasterList(window.navigationContext.masterList, targetUrl);
        if (targetIndex !== -1) navigateTo(targetIndex, targetUrl);
    }
}

function restoreBodyState() {
    hiddenElements.forEach(({ element, display }) => {
        if (element && element.style) {
            element.style.display = display || '';
        }
    });
    hiddenElements = [];
    document.body.style.overflow = originalBodyOverflow;
}

let hasBoundStorageListener = false;

// *** 新增：監聽來自 popup 的即時設定變更 ***
function listenForSettingsChanges() {
    if (hasBoundStorageListener) return;
    hasBoundStorageListener = true;

    browser.storage.onChanged.addListener((changes, area) => {
        // 確保監聽器只在本地儲存區變更，且水平閱讀器處於啟用狀態時作用
        if (area !== 'local' || !document.getElementById('exh-viewer')) {
            return;
        }

        // 處理「圖片適應視窗 / 全畫面縮放 / 縮放比例 / 亮度」的變更
        if (changes.fitToWindow || changes.fullScreenImage || changes.imageZoomScale || changes.readerBrightness) {
            if (changes.fitToWindow !== undefined) {
                window.scriptSettings.fitToWindow = changes.fitToWindow.newValue;
            }
            if (changes.fullScreenImage !== undefined) {
                window.scriptSettings.fullScreenImage = changes.fullScreenImage.newValue;
            }
            if (changes.imageZoomScale !== undefined) {
                window.scriptSettings.imageZoomScale = changes.imageZoomScale.newValue;
            }
            if (changes.readerBrightness !== undefined) {
                window.scriptSettings.readerBrightness = changes.readerBrightness.newValue;
            }
            applyFitStyle();
        }

        // 處理「滑鼠滾輪翻頁 / 點擊翻頁」的變更
        if (changes.enableWheelFlip !== undefined) {
            window.scriptSettings.enableWheelFlip = changes.enableWheelFlip.newValue;
        }
        if (changes.enableClickFlip !== undefined) {
            window.scriptSettings.enableClickFlip = changes.enableClickFlip.newValue;
        }

        // 處理「隱藏預覽列」的變更
        if (changes.hidePreviewBar) {
            const newValue = changes.hidePreviewBar.newValue;
            window.scriptSettings.hidePreviewBar = newValue;
            setPreviewBarVisibility(newValue);
        }

        // 處理「雙頁模式 / 封面單頁 / 橫向跨頁自動單頁 / 閱讀方向」的變更
        if (changes.doublePageMode || changes.doublePageCoverSingle || changes.doublePageAutoSpread || changes.reverseReadingDirection) {
            if (changes.doublePageMode !== undefined) {
                window.scriptSettings.doublePageMode = changes.doublePageMode.newValue;
            }
            if (changes.doublePageCoverSingle !== undefined) {
                window.scriptSettings.doublePageCoverSingle = changes.doublePageCoverSingle.newValue;
            }
            if (changes.doublePageAutoSpread !== undefined) {
                window.scriptSettings.doublePageAutoSpread = changes.doublePageAutoSpread.newValue;
            }
            if (changes.reverseReadingDirection !== undefined) {
                window.scriptSettings.reverseReadingDirection = changes.reverseReadingDirection.newValue;
            }
            refreshCurrentSlotsLayout();
        }

        // 處理「預先載入數量」的變更
        if (changes.preloadCount) {
            window.scriptSettings.preloadCount = changes.preloadCount.newValue;
            updatePreviewBar();
        }
    });
}


// *** 新增：非同步啟動函式 ***
async function setupAndRunReader() {
    try {
        i18n = await getI18nMessages('all');
        if (i18n && i18n.keyExitWithShortcut) {
            const key = window.scriptSettings.keyExit || 'E';
            exitTooltipText = i18n.keyExitWithShortcut.replace('{key}', key.toUpperCase());
        }
    } catch (e) {
        console.warn('[ExH] 讀取閱讀器 i18n 訊息時失敗。', e);
    }
    if (!hasInitializedHorizontalReader) return;
    runHorizontalSliderReader();
}

export async function initHorizontalReader(ensurePagesFunc) {
    if (hasInitializedHorizontalReader) {
        console.warn('[ExH] 水平閱讀器模組已初始化，跳過重複執行。');
        return;
    }
    hasInitializedHorizontalReader = true;
    ensurePagesAreIndexed = ensurePagesFunc;
    await setupAndRunReader();
    listenForSettingsChanges(); // <<< 在此處呼叫新的監聽器
}

export function teardownHorizontalReader() {
    window.navigationContext.previewUpdateId = (window.navigationContext.previewUpdateId || 0) + 1;
    window.navigationContext.isNavigating = false;
    window.navigationContext.isIndexingPage = null;

    const viewer = document.getElementById('exh-viewer');
    if (viewer) viewer.remove();

    const statusBar = document.getElementById('exh-status-bar');
    if (statusBar) statusBar.remove();

    const miniProgressBar = document.getElementById('exh-mini-progress-bar');
    if (miniProgressBar) miniProgressBar.remove();

    const viewerStyle = document.getElementById(VIEWER_STYLE_ID);
    if (viewerStyle) viewerStyle.remove();

    const fitStyle = document.getElementById(FIT_STYLE_ID);
    if (fitStyle) fitStyle.remove();

    const statusStyle = document.getElementById(STATUS_STYLE_ID);
    if (statusStyle) statusStyle.remove();

    document.removeEventListener('keydown', handleHorizontalKeyDown, true);
    window.removeEventListener('wheel', handleHorizontalWheel, { capture: true });
    window.removeEventListener('resize', recalculateAllSlotImageSizes);
    window.removeEventListener('mousemove', handleViewerMouseMove);
    window.removeEventListener('mouseup', handleViewerMouseUp);
    dragPanState = null;
    stopAutoPlay();
    landscapePageIndexSet.clear();
    if (hasBoundPreviewClick) {
        document.body.removeEventListener('click', handlePreviewClick, true);
        hasBoundPreviewClick = false;
    }

    restoreBodyState();
    hasInitializedHorizontalReader = false;
}