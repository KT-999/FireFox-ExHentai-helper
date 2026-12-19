/**
 * 垂直捲動閱讀器模組 (v1.2)
 * - 新增：圖片載入併發佇列控制（最多同時 3 個請求，並優先載入最接近目前可視區域的頁面）。
 * - 新增：自動定位至進入閱讀器時的當前頁碼，不再強制回到第 1 頁。
 * - 新增：右下角懸浮狀態列（顯示目前頁碼、切換適應視窗、返回目錄按鈕）。
 * - 新增：捲動時即時更新網址列與記錄閱讀進度。
 */
import { fetchAndParsePage, reloadImageFromAPI, getI18nMessages, sanitizeSafeGalleryUrl } from './utils.js';

let i18n = {};

let verticalObserver = null;
let progressObserver = null;
let ensurePagesAreIndexed;
let hasInitializedVerticalReader = false;
let hiddenElements = [];
let originalBodyOverflow = '';

const MAX_CONCURRENT_LOADS = 3;
let activeLoadCount = 0;
const pendingLoadQueue = [];
let currentVisibleIndex = 0;
let verticalGenerationId = 0;
const MIN_ZOOM_PERCENT = 50;
const MAX_ZOOM_PERCENT = 300;
const ZOOM_STEP_PERCENT = 10;
const BRIGHTNESS_LEVELS = [100, 85, 70, 60];
let hasBoundVerticalStorageListener = false;

/**
 * 從閱讀頁網址解析 1-based 頁碼
 * @param {string} url - 閱讀頁網址
 * @returns {number|null}
 */
function parsePageNumFromUrl(url) {
    if (!url) return null;
    const match = String(url).match(/-(\d+)(?:[/?#]|$)/);
    return match ? parseInt(match[1], 10) : null;
}

/**
 * 將圖片載入任務排入併發佇列，並優先處理距離當前可視頁碼最近的項目
 * @param {number} index - 圖片索引 (0-based)
 * @param {Function} taskFn - 非同步載入函式
 */
function enqueueVerticalLoad(index, taskFn) {
    pendingLoadQueue.push({ index, taskFn });
    processVerticalLoadQueue();
}

/**
 * 執行佇列中的下一個垂直圖片載入任務
 */
function processVerticalLoadQueue() {
    const queueGen = verticalGenerationId;
    while (activeLoadCount < MAX_CONCURRENT_LOADS && pendingLoadQueue.length > 0) {
        pendingLoadQueue.sort((a, b) => Math.abs(a.index - currentVisibleIndex) - Math.abs(b.index - currentVisibleIndex));
        const nextTask = pendingLoadQueue.shift();
        if (!nextTask) break;
        activeLoadCount += 1;
        Promise.resolve()
            .then(() => nextTask.taskFn())
            .catch(err => console.error('[ExH] 垂直佇列任務錯誤:', err))
            .finally(() => {
                if (queueGen === verticalGenerationId) {
                    activeLoadCount = Math.max(0, activeLoadCount - 1);
                    processVerticalLoadQueue();
                }
            });
    }
}

/**
 * 更新右下角懸浮狀態列文字與記錄閱讀進度
 * @param {number} index - 當前可視圖片索引 (0-based)
 * @param {string} [pageUrl] - 對應的閱讀頁網址
 */
function updateVerticalActivePage(index, pageUrl) {
    currentVisibleIndex = index;
    const total = window.navigationContext.totalImageCount || '?';
    const pageNum = index + 1;

    const statusText = document.getElementById('exh-vertical-status-text');
    if (statusText) {
        statusText.textContent = `${pageNum} / ${total}`;
    }

    if (pageUrl) {
        try {
            if (window.location.href !== pageUrl) {
                history.replaceState(null, '', pageUrl);
            }
        } catch (_) {}

        if (window.navigationContext.galleryId) {
            browser.runtime.sendMessage({
                type: 'update_reading_progress',
                galleryId: window.navigationContext.galleryId,
                currentPage: pageNum,
                totalPages: window.navigationContext.totalImageCount,
                lastPageUrl: pageUrl,
                galleryUrl: window.navigationContext.cleanBaseGalleryUrl || window.navigationContext.backToGalleryUrl,
            }).catch(() => {});
        }
    }
}

/**
 * 取得目前經正規化後的垂直模式圖片縮放比例 (50 ~ 300)
 * @returns {number}
 */
function getVerticalZoomPercent() {
    const raw = Number(window.scriptSettings.imageZoomScale);
    if (!Number.isFinite(raw)) return 100;
    return Math.max(MIN_ZOOM_PERCENT, Math.min(MAX_ZOOM_PERCENT, Math.round(raw)));
}

/**
 * 判斷按下的按鍵是否符合目標快捷鍵（針對 '=' / '+' 與 '-' / '_' 提供鍵盤相容支援）
 * @param {string} pressedKey - 使用者按下的按鍵（小寫）
 * @param {string} configuredKey - 設定的快捷鍵（小寫）
 * @returns {boolean}
 */
function matchesVerticalHotkey(pressedKey, configuredKey) {
    if (!pressedKey || !configuredKey) return false;
    const target = String(configuredKey).toLowerCase();
    if (pressedKey === target) return true;
    if (target === '=' && pressedKey === '+') return true;
    if (target === '+' && pressedKey === '=') return true;
    if (target === '-' && pressedKey === '_') return true;
    return false;
}

/**
 * 依據全畫面縮放、適應視窗與縮放比例，計算並套用垂直閱讀器單張圖片尺寸
 * @param {HTMLImageElement} img - 目標圖片元素
 */
function applyVerticalImageSizing(img) {
    if (!img || !img.naturalWidth || !img.naturalHeight) return;

    const isFullScreen = Boolean(window.scriptSettings.fullScreenImage);
    const isFit = Boolean(window.scriptSettings.fitToWindow);
    const zoomScale = getVerticalZoomPercent() / 100;

    const boxW = Math.max(100, window.innerWidth * 0.96);
    const boxH = Math.max(100, window.innerHeight * 0.98);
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
    img.style.width = `${Math.max(1, Math.round(img.naturalWidth * finalRatio))}px`;
    img.style.height = `${Math.max(1, Math.round(img.naturalHeight * finalRatio))}px`;
    img.style.maxWidth = 'none';
    img.style.maxHeight = 'none';
}

/**
 * 重新計算所有已載入垂直圖片的顯示尺寸
 */
function recalculateVerticalImageSizes() {
    const imgs = document.querySelectorAll('#exh-vertical-viewer img.exh-vertical-img');
    imgs.forEach(img => applyVerticalImageSizing(img));
}

/**
 * 切換垂直閱讀器的圖片全畫面縮放模式（超出縮小／小於放大）
 */
async function toggleVerticalFullScreenImage() {
    window.scriptSettings.fullScreenImage = !window.scriptSettings.fullScreenImage;
    await browser.storage.local.set({ fullScreenImage: window.scriptSettings.fullScreenImage });
    applyVerticalFitStyle();
}

/**
 * 調整垂直閱讀器的圖片縮放比例並持久化儲存
 * @param {number} deltaPercent - 縮放百分比增減量
 */
async function adjustVerticalImageZoom(deltaPercent) {
    const current = getVerticalZoomPercent();
    const next = Math.max(MIN_ZOOM_PERCENT, Math.min(MAX_ZOOM_PERCENT, current + deltaPercent));
    if (next === current) return;
    window.scriptSettings.imageZoomScale = next;
    await browser.storage.local.set({ imageZoomScale: next });
    applyVerticalFitStyle();
}

/**
 * 將垂直閱讀器的圖片縮放比例重設為 100%
 */
async function resetVerticalImageZoom() {
    window.scriptSettings.imageZoomScale = 100;
    await browser.storage.local.set({ imageZoomScale: 100 });
    applyVerticalFitStyle();
}

/**
 * 取得正規化後的垂直閱讀器圖片亮度百分比 (60 ~ 100)
 * @returns {number}
 */
function getVerticalBrightness() {
    const raw = Number(window.scriptSettings.readerBrightness);
    if (!Number.isFinite(raw)) return 100;
    return Math.max(60, Math.min(100, Math.round(raw)));
}

/**
 * 循環切換垂直閱讀器的夜間亮度（100% -> 85% -> 70% -> 60% -> 100%）
 */
async function cycleVerticalBrightness() {
    const current = getVerticalBrightness();
    const idx = BRIGHTNESS_LEVELS.indexOf(current);
    const next = idx === -1 ? BRIGHTNESS_LEVELS[1] : BRIGHTNESS_LEVELS[(idx + 1) % BRIGHTNESS_LEVELS.length];
    window.scriptSettings.readerBrightness = next;
    await browser.storage.local.set({ readerBrightness: next });
    applyVerticalFitStyle();
}

/**
 * 手動強制重載目前可視區域對應的垂直閱讀圖片
 */
async function reloadCurrentVerticalImage() {
    const container = document.getElementById('exh-vertical-viewer');
    const target = container?.querySelector(`[data-index="${currentVisibleIndex}"]`);
    if (!target) return;
    if (target.tagName === 'IMG') {
        const pageUrl = target.dataset.pageUrl;
        if (!pageUrl) return;
        target.style.opacity = '0.5';
        const ok = await reloadImageFromAPI(pageUrl, target);
        target.style.opacity = '';
        if (ok) {
            window.navigationContext.preloadedPages?.set(pageUrl, target.src);
            await browser.runtime.sendMessage({
                type: 'cache_image',
                galleryId: window.navigationContext.galleryId,
                pageUrl,
                imageUrl: target.src
            }).catch(() => {});
        }
    } else if (target.classList.contains('exh-vertical-placeholder')) {
        delete target.dataset.loading;
        target.classList.remove('error');
        await loadVerticalImage(target);
    }
}

/**
 * 套用垂直閱讀器的圖片尺寸限制樣式與控制列狀態
 */
function applyVerticalFitStyle() {
    const styleId = 'exh-vertical-fit-style';
    let style = document.getElementById(styleId);
    if (!style) {
        style = document.createElement('style');
        style.id = styleId;
        document.head.appendChild(style);
    }
    const fitBtn = document.getElementById('exh-vertical-fit-btn');
    const fsBtn = document.getElementById('exh-vertical-fullscreen-btn');
    const zoomResetBtn = document.getElementById('exh-vertical-zoom-reset-btn');
    const brightnessBtn = document.getElementById('exh-vertical-brightness-btn');
    const isFullScreen = Boolean(window.scriptSettings.fullScreenImage);
    const zoomPercent = getVerticalZoomPercent();
    const brightness = getVerticalBrightness();

    style.textContent = `
        #exh-vertical-viewer img.exh-vertical-img {
            display: block;
            object-fit: contain;
            filter: brightness(${brightness}%) !important;
        }
    `;

    if (fitBtn) {
        fitBtn.textContent = window.scriptSettings.fitToWindow
            ? (i18n.readerFitWindowOn || '適應視窗:開')
            : (i18n.readerFitWindowOff || '原始尺寸');
    }
    if (fsBtn) {
        const fsKey = (window.scriptSettings.keyFullScreen || 'F').toUpperCase();
        fsBtn.textContent = isFullScreen
            ? (i18n.readerBtnFullScreenOn || '⛶ 全畫面:開')
            : (i18n.readerBtnFullScreenOff || '⛶ 全畫面');
        fsBtn.title = (i18n.readerTitleToggleFullScreen || '切換圖片全畫面（超出縮小／小於放大）({key})').replace('{key}', fsKey);
        fsBtn.style.background = isFullScreen ? '#2563eb' : 'rgba(255, 255, 255, 0.1)';
        fsBtn.style.borderColor = isFullScreen ? '#3b82f6' : '#555';
        fsBtn.style.color = isFullScreen ? '#fff' : '#ddd';
    }
    if (zoomResetBtn) {
        const resetKey = (window.scriptSettings.keyZoomReset || '0').toUpperCase();
        zoomResetBtn.textContent = `${zoomPercent}%`;
        zoomResetBtn.title = (i18n.readerTitleZoomReset || '重設圖片縮放比例 ({key})').replace('{key}', resetKey);
        zoomResetBtn.style.background = zoomPercent !== 100 ? '#2563eb' : 'rgba(255, 255, 255, 0.1)';
        zoomResetBtn.style.borderColor = zoomPercent !== 100 ? '#3b82f6' : '#555';
        zoomResetBtn.style.color = zoomPercent !== 100 ? '#fff' : '#ddd';
    }
    if (brightnessBtn) {
        brightnessBtn.textContent = `☀ ${brightness}%`;
        brightnessBtn.title = i18n.readerTitleBrightness || '調整夜間閱讀圖片亮度 (100% / 85% / 70% / 60%)';
        brightnessBtn.style.background = brightness < 100 ? '#2563eb' : 'rgba(255, 255, 255, 0.1)';
        brightnessBtn.style.borderColor = brightness < 100 ? '#3b82f6' : '#555';
        brightnessBtn.style.color = brightness < 100 ? '#fff' : '#ddd';
    }
    recalculateVerticalImageSizes();
}

/**
 * 點擊垂直模式懸浮狀態列頁碼時，顯示快速跳頁輸入框並捲動定位至目標頁面
 */
function openVerticalJumpInput() {
    const bar = document.getElementById('exh-vertical-bar');
    if (!bar || document.getElementById('exh-vertical-jump-input')) return;

    const totalPages = window.navigationContext.totalImageCount || window.navigationContext.masterList.length || 1;
    const input = document.createElement('input');
    input.type = 'number';
    input.id = 'exh-vertical-jump-input';
    input.min = '1';
    input.max = String(totalPages);
    input.value = String(currentVisibleIndex + 1);
    input.style.cssText = `
        width: 58px;
        padding: 2px 6px;
        font-size: 12px;
        border: 1px solid #3b82f6;
        border-radius: 4px;
        background: #1f2937;
        color: #fff;
        outline: none;
    `;

    const removeInput = () => {
        if (input.isConnected) input.remove();
    };

    input.addEventListener('keydown', (e) => {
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

        const targetIndex = pageNum - 1;
        const container = document.getElementById('exh-vertical-viewer');
        const targetEl = container?.querySelector(`[data-index="${targetIndex}"]`);
        if (targetEl) {
            targetEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
            updateVerticalActivePage(targetIndex, targetEl.dataset.pageUrl);
        }
    });

    input.addEventListener('blur', removeInput);

    const statusText = document.getElementById('exh-vertical-status-text');
    if (statusText && statusText.parentElement === bar) {
        statusText.insertAdjacentElement('afterend', input);
    } else {
        bar.prepend(input);
    }
    input.focus();
    input.select();
}

/**
 * 建立垂直閱讀模式的右下角懸浮控制列
 */
function createVerticalFloatingBar() {
    if (document.getElementById('exh-vertical-bar')) return;
    const bar = document.createElement('div');
    bar.id = 'exh-vertical-bar';
    bar.style.cssText = `
        position: fixed;
        bottom: 16px;
        right: 20px;
        background-color: rgba(20, 20, 20, 0.88);
        color: #e0e0e0;
        border: 1px solid #444;
        border-radius: 999px;
        padding: 6px 14px;
        display: flex;
        align-items: center;
        gap: 10px;
        font-size: 13px;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        z-index: 10001;
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.4);
    `;

    const statusText = document.createElement('span');
    statusText.id = 'exh-vertical-status-text';
    statusText.style.cursor = 'pointer';
    statusText.title = i18n.readerJumpPageTitle || 'Click to jump to page';
    statusText.textContent = `1 / ${window.navigationContext.totalImageCount || '?'}`;
    statusText.addEventListener('click', openVerticalJumpInput);

    const fitKey = (window.scriptSettings.keyFit || 'S').toUpperCase();
    const fitBtn = document.createElement('button');
    fitBtn.id = 'exh-vertical-fit-btn';
    fitBtn.title = i18n.readerTitleFitToggle
        ? i18n.readerTitleFitToggle.replace('{key}', fitKey)
        : `切換圖片縮放 (${fitKey})`;
    fitBtn.style.cssText = `
        background: rgba(255, 255, 255, 0.1);
        color: #ddd;
        border: 1px solid #555;
        border-radius: 999px;
        padding: 2px 8px;
        font-size: 12px;
        cursor: pointer;
    `;
    fitBtn.addEventListener('click', async () => {
        if (window.scriptSettings.fullScreenImage) {
            window.scriptSettings.fullScreenImage = false;
            window.scriptSettings.fitToWindow = !window.scriptSettings.fitToWindow;
            await browser.storage.local.set({
                fullScreenImage: false,
                fitToWindow: window.scriptSettings.fitToWindow
            });
        } else {
            window.scriptSettings.fitToWindow = !window.scriptSettings.fitToWindow;
            await browser.storage.local.set({ fitToWindow: window.scriptSettings.fitToWindow });
        }
        applyVerticalFitStyle();
    });

    const btnBaseStyle = `
        background: rgba(255, 255, 255, 0.1);
        color: #ddd;
        border: 1px solid #555;
        border-radius: 999px;
        padding: 2px 8px;
        font-size: 12px;
        cursor: pointer;
    `;

    const fullScreenBtn = document.createElement('button');
    fullScreenBtn.id = 'exh-vertical-fullscreen-btn';
    fullScreenBtn.style.cssText = btnBaseStyle;
    fullScreenBtn.addEventListener('click', toggleVerticalFullScreenImage);

    const zoomOutBtn = document.createElement('button');
    zoomOutBtn.id = 'exh-vertical-zoom-out-btn';
    zoomOutBtn.textContent = '−';
    zoomOutBtn.title = (i18n.readerTitleZoomOut || '縮小圖片比例 ({key})').replace('{key}', (window.scriptSettings.keyZoomOut || '-').toUpperCase());
    zoomOutBtn.style.cssText = btnBaseStyle;
    zoomOutBtn.addEventListener('click', () => adjustVerticalImageZoom(-ZOOM_STEP_PERCENT));

    const zoomResetBtn = document.createElement('button');
    zoomResetBtn.id = 'exh-vertical-zoom-reset-btn';
    zoomResetBtn.style.cssText = btnBaseStyle;
    zoomResetBtn.addEventListener('click', resetVerticalImageZoom);

    const zoomInBtn = document.createElement('button');
    zoomInBtn.id = 'exh-vertical-zoom-in-btn';
    zoomInBtn.textContent = '+';
    zoomInBtn.title = (i18n.readerTitleZoomIn || '放大圖片比例 ({key})').replace('{key}', (window.scriptSettings.keyZoomIn || '=').toUpperCase());
    zoomInBtn.style.cssText = btnBaseStyle;
    zoomInBtn.addEventListener('click', () => adjustVerticalImageZoom(ZOOM_STEP_PERCENT));

    const brightnessBtn = document.createElement('button');
    brightnessBtn.id = 'exh-vertical-brightness-btn';
    brightnessBtn.style.cssText = btnBaseStyle;
    brightnessBtn.addEventListener('click', cycleVerticalBrightness);

    const exitKey = (window.scriptSettings.keyExit || 'E').toUpperCase();
    const exitBtn = document.createElement('a');
    exitBtn.href = sanitizeSafeGalleryUrl(window.navigationContext.backToGalleryUrl) || '#';
    exitBtn.title = i18n.keyExitWithShortcut
        ? i18n.keyExitWithShortcut.replace('{key}', exitKey)
        : `Back to Gallery (${exitKey})`;
    const exitIcon = document.createElement('img');
    exitIcon.src = `${window.location.origin}/img/b.png`;
    exitIcon.style.cssText = 'height: 16px; display: block;';
    exitIcon.referrerPolicy = 'no-referrer';
    exitIcon.onerror = () => {
        exitIcon.remove();
        exitBtn.textContent = '↩';
    };
    exitBtn.appendChild(exitIcon);
    exitBtn.style.cssText = `display: flex; align-items: center; padding: 3px; border-radius: 4px;`;
    exitBtn.addEventListener('click', (e) => {
        e.preventDefault();
        const target = sanitizeSafeGalleryUrl(
            window.navigationContext.backToGalleryUrl || window.navigationContext.cleanBaseGalleryUrl
        );
        if (target) {
            window.location.href = target;
        }
    });

    bar.appendChild(statusText);
    bar.appendChild(fitBtn);
    bar.appendChild(fullScreenBtn);
    bar.appendChild(zoomOutBtn);
    bar.appendChild(zoomResetBtn);
    bar.appendChild(zoomInBtn);
    bar.appendChild(brightnessBtn);
    bar.appendChild(exitBtn);
    bar.style.display = window.scriptSettings.hidePreviewBar ? 'none' : 'flex';
    document.body.appendChild(bar);
    applyVerticalFitStyle();
}

async function loadVerticalImage(placeholder) {
    if (!placeholder.isConnected || placeholder.dataset.loading === 'true' || placeholder.querySelector('img')) return;
    placeholder.dataset.loading = 'true';
    placeholder.textContent = i18n.readerStatusLoading || '正在載入...';

    const pageUrl = placeholder.dataset.pageUrl;
    const index = parseInt(placeholder.dataset.index, 10);
    const galleryId = window.navigationContext.galleryId;

    try {
        if (!window.navigationContext.preloadedPages) {
            window.navigationContext.preloadedPages = new Map();
        }
        let imgUrl = window.navigationContext.preloadedPages.get(pageUrl) || null;

        if (!imgUrl) {
            const { preloadedPages } = await browser.runtime.sendMessage({ type: 'get_all_links', galleryId }).catch(() => ({}));
            if (preloadedPages && preloadedPages[pageUrl]) {
                imgUrl = preloadedPages[pageUrl];
                window.navigationContext.preloadedPages.set(pageUrl, imgUrl);
            }
        }

        if (!imgUrl) {
            const doc = await fetchAndParsePage(pageUrl);
            if (!doc) throw new Error("無法解析頁面文檔。");

            imgUrl = doc.getElementById('img')?.src;
            if (imgUrl) {
                window.navigationContext.preloadedPages.set(pageUrl, imgUrl);
                await browser.runtime.sendMessage({ type: 'cache_image', galleryId, pageUrl, imageUrl: imgUrl }).catch(() => {});
            }
        }

        if (!placeholder.isConnected) return;

        const pageLabel = (i18n.readerPagePlaceholder || 'Page {page}').replace('{page}', String(index + 1));

        if (!imgUrl) {
            placeholder.textContent = `${i18n.readerErrImageNotFound || 'Image link not found'} (${pageLabel})`;
            placeholder.classList.add('error');
            return;
        }

        /**
         * 顯示垂直閱讀圖片載入失敗提示與手動重試按鈕
         */
        const showRetryError = () => {
            if (!placeholder.isConnected) return;
            placeholder.textContent = '';
            const msg = document.createElement('span');
            msg.textContent = `${i18n.readerErrReloadFailed || 'Image reload failed'} (${pageLabel}) `;
            const retryBtn = document.createElement('button');
            retryBtn.type = 'button';
            retryBtn.textContent = i18n.readerRetryImageBtn || '↻ Reload Image';
            retryBtn.style.cssText = 'margin-left: 8px; padding: 4px 10px; cursor: pointer; border-radius: 4px; border: 1px solid #888; background: #333; color: #fff;';
            retryBtn.addEventListener('click', () => {
                window.navigationContext.preloadedPages?.delete(pageUrl);
                delete placeholder.dataset.loading;
                placeholder.classList.remove('error');
                loadVerticalImage(placeholder);
            });
            placeholder.appendChild(msg);
            placeholder.appendChild(retryBtn);
            placeholder.classList.add('error');
        };

        const img = document.createElement('img');
        img.className = 'exh-vertical-img';
        img.dataset.index = index;
        img.dataset.pageUrl = pageUrl;
        img.style.cssText = `
            max-width: 100%;
            height: auto;
            display: block;
        `;
        img.onerror = async () => {
            console.warn(`[ExH] 圖片 ${imgUrl} 載入失敗。正在嘗試智慧重載...`);
            img.onerror = () => {
                img.onerror = null;
                showRetryError();
            };
            if (placeholder.isConnected) {
                placeholder.textContent = i18n.readerReloading || 'Reloading...';
            }
            const success = await reloadImageFromAPI(pageUrl, img);
            if (!success) {
                img.onerror = null;
                showRetryError();
            } else {
                window.navigationContext.preloadedPages.set(pageUrl, img.src);
                await browser.runtime.sendMessage({ type: 'cache_image', galleryId, pageUrl, imageUrl: img.src }).catch(() => {});
            }
        };
        img.onload = () => {
            applyVerticalImageSizing(img);
            if (placeholder.isConnected) {
                placeholder.replaceWith(img);
                if (progressObserver) {
                    progressObserver.observe(img);
                }
            }
        };
        img.src = imgUrl;

    } catch (error) {
        console.error(`[ExH] 載入垂直圖片 ${index} (${pageUrl}) 時發生嚴重錯誤:`, error);
        const pageLabel = (i18n.readerPagePlaceholder || 'Page {page}').replace('{page}', String(index + 1));
        placeholder.textContent = `${i18n.readerErrLoadFailed || 'Error loading image'} (${pageLabel})`;
        placeholder.classList.add('error');
    }
}

function handleVerticalKeyDown(event) {
    const tagName = event.target?.tagName;
    if (tagName === 'INPUT' || tagName === 'TEXTAREA' || event.target?.isContentEditable) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const key = event.key.toLowerCase();

    if (matchesVerticalHotkey(key, window.scriptSettings.keyFit)) {
        event.preventDefault();
        if (window.scriptSettings.fullScreenImage) {
            window.scriptSettings.fullScreenImage = false;
            window.scriptSettings.fitToWindow = !window.scriptSettings.fitToWindow;
            browser.storage.local.set({
                fullScreenImage: false,
                fitToWindow: window.scriptSettings.fitToWindow
            });
        } else {
            window.scriptSettings.fitToWindow = !window.scriptSettings.fitToWindow;
            browser.storage.local.set({ fitToWindow: window.scriptSettings.fitToWindow });
        }
        applyVerticalFitStyle();
        return;
    }
    if (matchesVerticalHotkey(key, window.scriptSettings.keyFullScreen)) {
        event.preventDefault();
        toggleVerticalFullScreenImage();
        return;
    }
    if (matchesVerticalHotkey(key, window.scriptSettings.keyZoomIn)) {
        event.preventDefault();
        adjustVerticalImageZoom(ZOOM_STEP_PERCENT);
        return;
    }
    if (matchesVerticalHotkey(key, window.scriptSettings.keyZoomOut)) {
        event.preventDefault();
        adjustVerticalImageZoom(-ZOOM_STEP_PERCENT);
        return;
    }
    if (matchesVerticalHotkey(key, window.scriptSettings.keyZoomReset)) {
        event.preventDefault();
        resetVerticalImageZoom();
        return;
    }
    if (matchesVerticalHotkey(key, window.scriptSettings.keyReload)) {
        event.preventDefault();
        reloadCurrentVerticalImage();
        return;
    }
    if (matchesVerticalHotkey(key, window.scriptSettings.keyHide)) {
        event.preventDefault();
        const nextHidden = !Boolean(window.scriptSettings.hidePreviewBar);
        window.scriptSettings.hidePreviewBar = nextHidden;
        const bar = document.getElementById('exh-vertical-bar');
        if (bar) {
            bar.style.display = nextHidden ? 'none' : 'flex';
        }
        browser.storage.local.set({ hidePreviewBar: nextHidden }).catch(() => {});
        return;
    }
    if (matchesVerticalHotkey(key, window.scriptSettings.keyExit)) {
        event.preventDefault();
        const target = sanitizeSafeGalleryUrl(
            window.navigationContext.backToGalleryUrl || window.navigationContext.cleanBaseGalleryUrl
        );
        if (target) window.location.href = target;
        return;
    }
    if (matchesVerticalHotkey(key, window.scriptSettings.keyClear)) {
        event.preventDefault();
        window.navigationContext.preloadedPages?.clear();
        browser.runtime.sendMessage({ type: 'clear_all_cache' }).then(response => {
            if (response && response.success) {
                const msgDiv = document.createElement('div');
                msgDiv.textContent = i18n.cacheClearedSuccess
                    ? i18n.cacheClearedSuccess.replace('{count}', response.clearedCount)
                    : `✅ 已清除 ${response.clearedCount} 個圖庫的快取！`;
                msgDiv.style.cssText = `position: fixed; top: 10px; left: 50%; transform: translateX(-50%); background: #28a745; color: white; padding: 10px 20px; border-radius: 5px; z-index: 99999;`;
                document.body.appendChild(msgDiv);
                setTimeout(() => msgDiv.remove(), 3000);
            }
        }).catch(() => {});
        return;
    }
}

async function runVerticalReader() {
    originalBodyOverflow = document.body.style.overflow || '';
    hiddenElements = [];
    Array.from(document.body.children).forEach(child => {
        if (child.id !== 'exh-vertical-bar') {
            hiddenElements.push({ element: child, display: child.style.display || '' });
            child.style.display = 'none';
        }
    });
    document.body.style.overflow = 'auto';

    createVerticalFloatingBar();

    const container = document.createElement('div');
    container.id = 'exh-vertical-viewer';
    container.style.cssText = `
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 10px;
        padding: 20px 0 60px;
    `;
    document.body.appendChild(container);

    const totalCount = window.navigationContext.totalImageCount || window.navigationContext.masterList.length || 1;
    for (let i = 0; i < totalCount; i++) {
        const placeholder = document.createElement('div');
        placeholder.className = 'exh-vertical-placeholder';
        placeholder.dataset.index = i;
        placeholder.textContent = (i18n.readerPagePlaceholder || 'Page {page}').replace('{page}', String(i + 1));
        placeholder.style.cssText = `
            width: 80vw;
            min-height: 95vh;
            display: flex;
            align-items: center;
            justify-content: center;
            font-size: 18px;
            color: #666;
            border: 2px dashed #555;
            border-radius: 8px;
            box-sizing: border-box;
        `;
        container.appendChild(placeholder);
    }

    // 追蹤當前位於畫面中央的頁碼
    progressObserver = new IntersectionObserver((entries) => {
        for (const entry of entries) {
            if (entry.isIntersecting) {
                const idx = parseInt(entry.target.dataset.index, 10);
                if (Number.isFinite(idx)) {
                    updateVerticalActivePage(idx, entry.target.dataset.pageUrl);
                }
            }
        }
    }, {
        rootMargin: '-40% 0px -40% 0px',
        threshold: 0,
    });

    const observerCallback = (entries) => {
        for (const entry of entries) {
            if (!entry.isIntersecting) continue;

            const placeholder = entry.target;
            verticalObserver.unobserve(placeholder);

            const imageIndex = parseInt(placeholder.dataset.index, 10);
            enqueueVerticalLoad(imageIndex, async () => {
                const neededPageIndex = Math.floor(imageIndex / window.navigationContext.imagesPerIndexPage);
                const indexOnPage = imageIndex % window.navigationContext.imagesPerIndexPage;

                await ensurePagesAreIndexed(
                    window.navigationContext.galleryId,
                    [neededPageIndex],
                    window.navigationContext.cleanBaseGalleryUrl || window.navigationContext.backToGalleryUrl
                );

                let links = window.navigationContext.indexedPages?.get(neededPageIndex) || null;
                if (!links) {
                    const pageData = await browser.runtime.sendMessage({
                        type: 'get_specific_page_links',
                        galleryId: window.navigationContext.galleryId,
                        pageIndex: neededPageIndex
                    }).catch(() => null);
                    links = pageData?.links || null;
                }

                if (links && links[indexOnPage]) {
                    const pageUrl = links[indexOnPage];
                    placeholder.dataset.pageUrl = pageUrl;
                    await loadVerticalImage(placeholder);
                } else {
                    const pageLabel = (i18n.readerPagePlaceholder || 'Page {page}').replace('{page}', String(imageIndex + 1));
                    placeholder.textContent = `${i18n.readerErrImageNotFound || 'Image link not found'} (${pageLabel})`;
                    placeholder.classList.add('error');
                    console.error(`[ExH] 索引完成後，依然找不到索引為 ${imageIndex} 的圖片連結。`);
                }
            });
        }
    };

    verticalObserver = new IntersectionObserver(observerCallback, {
        rootMargin: '150% 0px',
    });

    const placeholders = document.querySelectorAll('.exh-vertical-placeholder');
    placeholders.forEach(el => {
        verticalObserver.observe(el);
        progressObserver.observe(el);
    });

    // 若進入時並非第 1 頁，自動捲動定位至目標頁碼
    const initialPageNum = parsePageNumFromUrl(window.location.href);
    if (initialPageNum && initialPageNum > 1 && initialPageNum <= placeholders.length) {
        const targetIndex = initialPageNum - 1;
        currentVisibleIndex = targetIndex;
        const targetEl = placeholders[targetIndex];
        if (targetEl) {
            targetEl.scrollIntoView({ behavior: 'instant', block: 'start' });
            updateVerticalActivePage(targetIndex, window.location.href);
        }
    } else {
        updateVerticalActivePage(0, window.location.href);
    }

    document.addEventListener('keydown', handleVerticalKeyDown);
    window.addEventListener('resize', recalculateVerticalImageSizes);
    listenForVerticalSettingsChanges();
}

/**
 * 監聽來自 Popup 或設定頁面的即時顯示設定變更（適應視窗／圖片全畫面／縮放比例）
 */
function listenForVerticalSettingsChanges() {
    if (hasBoundVerticalStorageListener) return;
    hasBoundVerticalStorageListener = true;

    browser.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local' || !document.getElementById('exh-vertical-viewer')) return;
        if (changes.hidePreviewBar !== undefined) {
            window.scriptSettings.hidePreviewBar = Boolean(changes.hidePreviewBar.newValue);
            const bar = document.getElementById('exh-vertical-bar');
            if (bar) {
                bar.style.display = window.scriptSettings.hidePreviewBar ? 'none' : 'flex';
            }
        }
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
            applyVerticalFitStyle();
        }
    });
}

export async function initVerticalReader(ensurePagesFunc) {
    if (hasInitializedVerticalReader) {
        console.warn('[ExH] 垂直閱讀器模組已初始化，跳過重複執行。');
        return;
    }
    hasInitializedVerticalReader = true;
    ensurePagesAreIndexed = ensurePagesFunc;
    try {
        i18n = await getI18nMessages('all');
    } catch (_) {}
    if (!hasInitializedVerticalReader) return;
    await runVerticalReader();
}

export function teardownVerticalReader() {
    verticalGenerationId += 1;
    activeLoadCount = 0;
    pendingLoadQueue.length = 0;
    if (verticalObserver) {
        verticalObserver.disconnect();
        verticalObserver = null;
    }
    if (progressObserver) {
        progressObserver.disconnect();
        progressObserver = null;
    }
    document.removeEventListener('keydown', handleVerticalKeyDown);
    window.removeEventListener('resize', recalculateVerticalImageSizes);

    const container = document.getElementById('exh-vertical-viewer');
    if (container) container.remove();

    const bar = document.getElementById('exh-vertical-bar');
    if (bar) bar.remove();

    const fitStyle = document.getElementById('exh-vertical-fit-style');
    if (fitStyle) fitStyle.remove();

    hiddenElements.forEach(({ element, display }) => {
        if (element && element.style) {
            element.style.display = display || '';
        }
    });
    hiddenElements = [];
    document.body.style.overflow = originalBodyOverflow;
    hasInitializedVerticalReader = false;
}