/**
 * ExHentai 小幫手 - 內容腳本 (v1.3.6)
 * - 新增：在書籍詳情頁載入 tag_translator.js 模組，以顯示自訂標籤名稱。
 */

console.log(`ExHentai 小幫手 v${browser.runtime.getManifest().version} 已啟動 (模組化)。`);

const moduleInitState = window.exhentaiModuleInitState || {
    mainInProgress: false,
    initializedModules: new Set(),
};
window.exhentaiModuleInitState = moduleInitState;

function initModuleOnce(moduleName, initFn) {
    if (moduleInitState.initializedModules.has(moduleName)) {
        console.warn(`[ExH] 模組 ${moduleName} 已初始化，跳過重複執行。`);
        return null;
    }
    moduleInitState.initializedModules.add(moduleName);
    return initFn();
}

async function importModuleWithRetry(moduleName, modulePath, { retries = 1, retryDelayMs = 300 } = {}) {
    for (let attempt = 1; attempt <= retries + 1; attempt += 1) {
        try {
            return await import(browser.runtime.getURL(modulePath));
        } catch (error) {
            const isLastAttempt = attempt > retries;
            console.error(`[ExH] 載入模組失敗: ${moduleName} (第 ${attempt} 次)`, error);
            if (isLastAttempt) {
                return null;
            }
            await new Promise(resolve => setTimeout(resolve, retryDelayMs));
        }
    }
    return null;
}

// --- 全域變數 (供各模組使用) ---
window.navigationContext = window.navigationContext || {
    masterList: [],
    currentIndex: -1,
    isNavigating: false,
    backToGalleryUrl: null,
    galleryId: null,
    previewUpdateId: 0,
    currentGalleryPageIndex: 0,
    totalGalleryPages: 0,
    totalImageCount: 0,
    imagesPerIndexPage: 40,
    isIndexingPage: null,
    preloadedPages: new Map(),
};

window.scriptSettings = window.scriptSettings || {
    enableGridView: false,
    gridColumns: 5,
    readerMode: 'horizontal',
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
    hideCompletedInGrid: false,
    reverseReadingDirection: false,
    preloadCount: 3,
    themeMode: 'system',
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
};

let cachedPageContext = null;

function getPageContext() {
    if (cachedPageContext) return cachedPageContext;

    cachedPageContext = {
        isReaderPage: window.location.pathname.startsWith('/s/'),
        isSingleGalleryPage: window.location.pathname.match(/^\/g\/\d+\/[a-z0-9]+\/?$/),
        hasSearchBox: !!(document.getElementById('searchbox') || document.querySelector('input[name="f_search"]')),
        isGalleryListPage: !!document.querySelector('.itg'),
    };

    return cachedPageContext;
}

// --- 路由器與初始化 ---
async function main() {
    if (moduleInitState.mainInProgress) {
        console.warn('[ExH] 主程式正在執行，跳過重複啟動。');
        return;
    }
    moduleInitState.mainInProgress = true;
    browser.runtime.sendMessage({ type: 'sync_auth_cookies' }).catch(() => {});

    // 1. 載入設定
    const settings = await browser.storage.local.get(window.scriptSettings);
    Object.assign(window.scriptSettings, settings);

    // 2. 判斷頁面類型
    const { isReaderPage, isSingleGalleryPage, hasSearchBox, isGalleryListPage } = getPageContext();

    // 3. 根據頁面類型，動態載入並執行對應的模組
    try {
        if (isReaderPage) {
            const readerModule = await importModuleWithRetry('reader', 'modules/reader.js', { retries: 1 });
            if (readerModule) {
                initModuleOnce('reader', () => readerModule.initReader());
            }
        } else if (isSingleGalleryPage) {
            // 在書籍詳情頁，同時啟用歷史紀錄和標籤翻譯功能
            const historyModule = await importModuleWithRetry('history', 'modules/history.js', { retries: 1 });
            if (historyModule) {
                initModuleOnce('history', () => historyModule.initHistoryRecording());
            }

            // *** 新增 ***: 載入並執行標籤翻譯模組
            const tagTranslatorModule = await importModuleWithRetry('tag_translator', 'modules/tag_translator.js', { retries: 1 });
            if (tagTranslatorModule) {
                initModuleOnce('tag_translator', () => tagTranslatorModule.initTagTranslator());
            }
        }

        if (isGalleryListPage) {
            const blockerModule = await importModuleWithRetry('uploader_blocker', 'modules/uploader_blocker.js', { retries: 1 });
            if (blockerModule) {
                initModuleOnce('uploader_blocker', () => blockerModule.initUploaderBlocker());
            }

            if (window.scriptSettings.enableGridView) {
                const gridViewModule = await importModuleWithRetry('grid_view', 'modules/grid_view.js', { retries: 1 });
                if (gridViewModule) {
                    initModuleOnce('grid_view', () => gridViewModule.initGridView());
                }
            }
        }

        // 在所有包含搜尋框，但不是單一圖庫頁面的地方，載入搜尋增強器
        if (hasSearchBox && !isSingleGalleryPage) {
            const searchModule = await importModuleWithRetry('search_enhancer', 'modules/search_enhancer.js', { retries: 1 });
            if (searchModule) {
                initModuleOnce('search_enhancer', () => searchModule.initSearchEnhancer());
            }
        }

    } catch (e) {
        console.error("[ExH] 載入模組時發生錯誤:", e);
    } finally {
        moduleInitState.mainInProgress = false;
    }
}

// 監聽設定變更
browser.storage.onChanged.addListener(async (changes, area) => {
    if (area === 'local') {
        // 即時同步一般設定與快捷鍵
        for (const key of Object.keys(window.scriptSettings)) {
            if (changes[key] !== undefined && changes[key].newValue !== undefined) {
                window.scriptSettings[key] = changes[key].newValue;
            }
        }

        const { isGalleryListPage, isReaderPage } = getPageContext();

        if ((changes.enableGridView || changes.gridColumns) && isGalleryListPage) {
            const newEnableGridView = window.scriptSettings.enableGridView;
            const newGridColumns = window.scriptSettings.gridColumns;

            const gridViewModule = await importModuleWithRetry('grid_view', 'modules/grid_view.js', { retries: 1 });
            if (gridViewModule) {
                if (newEnableGridView) {
                    gridViewModule.updateGridColumns(newGridColumns);
                    gridViewModule.enableGridView();
                } else {
                    gridViewModule.disableGridView();
                }
            }
        }

        if (changes.readerMode && isReaderPage) {
            const newReaderMode = window.scriptSettings.readerMode;
            const readerModule = await importModuleWithRetry('reader', 'modules/reader.js', { retries: 1 });
            if (readerModule) {
                readerModule.switchReaderMode(newReaderMode);
            }
        }

        if (changes.themeMode && isReaderPage && window.scriptSettings.readerMode !== 'default') {
            const readerModule = await importModuleWithRetry('reader', 'modules/reader.js', { retries: 1 });
            if (readerModule && typeof readerModule.applyTheme === 'function') {
                readerModule.applyTheme(window.scriptSettings.themeMode);
            }
        }
    }
});

// --- 啟動腳本 ---
function initialize() {
    main().catch(err => console.error("[ExH] 主程式執行時發生未處理的錯誤:", err));
}

function handleNavigationChange() {
    // 閱讀器內部翻頁透過 history.pushState 更新網址時，無需重新執行初始化
    if (window.location.pathname.startsWith('/s/') && moduleInitState.initializedModules.has('reader')) {
        return;
    }
    cachedPageContext = null;
    initialize();
}

function setupNavigationListeners() {
    window.addEventListener('popstate', handleNavigationChange);
    const originalPushState = history.pushState;
    history.pushState = function (...args) {
        originalPushState.apply(this, args);
        handleNavigationChange();
    };
    const originalReplaceState = history.replaceState;
    history.replaceState = function (...args) {
        originalReplaceState.apply(this, args);
        handleNavigationChange();
    };
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initialize);
} else {
    initialize();
}

setupNavigationListeners();
