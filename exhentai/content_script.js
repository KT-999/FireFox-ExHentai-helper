/**
 * ExHentai 小幫手 - 內容腳本 (v1.3.6)
 * - 新增：在書籍詳情頁載入 tag_translator.js 模組，以顯示自訂標籤名稱。
 */

const EXTENSION_ADDON_ID = browser.runtime.id || browser.runtime.getManifest().browser_specific_settings?.gecko?.id || '';
const EXTENSION_EDITION_LABEL = /\.dev$/i.test(EXTENSION_ADDON_ID) ? 'DEV' : 'Release';
console.log(`ExHentai 小幫手 v${browser.runtime.getManifest().version} [${EXTENSION_EDITION_LABEL}] 已啟動 (模組化)。`);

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
    preferOriginalDownload: false,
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

/**
 * 取得目前頁面的類型與關鍵 DOM 存在狀態（當文件仍在 loading 階段時不快取未完成結果，避免早期 storage 事件毒化快取）
 * @returns {{isReaderPage: boolean, isSingleGalleryPage: RegExpMatchArray|null, hasSearchBox: boolean, isGalleryListPage: boolean}}
 */
function getPageContext() {
    if (cachedPageContext) return cachedPageContext;

    const ctx = {
        isReaderPage: window.location.pathname.startsWith('/s/'),
        isSingleGalleryPage: window.location.pathname.match(/^\/g\/\d+\/[a-z0-9]+\/?$/),
        hasSearchBox: !!(document.getElementById('searchbox') || document.querySelector('input[name="f_search"]')),
        isGalleryListPage: !!document.querySelector('.itg'),
    };

    if (document.readyState !== 'loading') {
        cachedPageContext = ctx;
    }

    return ctx;
}

// --- 路由器與初始化 ---
async function main() {
    if (moduleInitState.mainInProgress) {
        console.warn('[ExH] 主程式正在執行，跳過重複啟動。');
        return;
    }
    moduleInitState.mainInProgress = true;
    browser.runtime.sendMessage({ type: 'sync_auth_cookies' }).catch(() => {});

    // 1. 載入共用預設設定並與儲存區合併，再判斷頁面類型並初始化對應模組
    try {
        const schemaModule = await importModuleWithRetry('settings_schema', 'shared/settings_schema.js', { retries: 1 });
        if (schemaModule?.DEFAULT_CONTENT_SETTINGS) {
            window.scriptSettings = { ...schemaModule.DEFAULT_CONTENT_SETTINGS, ...window.scriptSettings };
        }
        const settings = await browser.storage.local.get(window.scriptSettings);
        Object.assign(window.scriptSettings, settings);

        const { isReaderPage, isSingleGalleryPage, hasSearchBox, isGalleryListPage } = getPageContext();

        if (isReaderPage) {
            const readerModule = await importModuleWithRetry('reader', 'modules/reader.js', { retries: 1 });
            if (readerModule) {
                await initModuleOnce('reader', () => readerModule.initReader());
            }
        } else if (isSingleGalleryPage) {
            // 在書籍詳情頁，同時啟用歷史紀錄和標籤翻譯功能
            const historyModule = await importModuleWithRetry('history', 'modules/history.js', { retries: 1 });
            if (historyModule) {
                await initModuleOnce('history', () => historyModule.initHistoryRecording());
            }

            // *** 新增 ***: 載入並執行標籤翻譯模組
            const tagTranslatorModule = await importModuleWithRetry('tag_translator', 'modules/tag_translator.js', { retries: 1 });
            if (tagTranslatorModule) {
                await initModuleOnce('tag_translator', () => tagTranslatorModule.initTagTranslator());
            }
        }

        if (isGalleryListPage) {
            const blockerModule = await importModuleWithRetry('uploader_blocker', 'modules/uploader_blocker.js', { retries: 1 });
            if (blockerModule) {
                await initModuleOnce('uploader_blocker', () => blockerModule.initUploaderBlocker());
            }

            const quickPeekModule = await importModuleWithRetry('quick_peek', 'modules/quick_peek.js', { retries: 1 });
            if (quickPeekModule) {
                await initModuleOnce('quick_peek', () => quickPeekModule.initQuickPeekListButtons());
            }

            if (window.scriptSettings.enableGridView) {
                const gridViewModule = await importModuleWithRetry('grid_view', 'modules/grid_view.js', { retries: 1 });
                if (gridViewModule) {
                    await initModuleOnce('grid_view', () => gridViewModule.initGridView());
                }
            }
        }

        // 在所有包含搜尋框，但不是單一圖庫頁面的地方，載入搜尋增強器
        if (hasSearchBox && !isSingleGalleryPage) {
            const searchModule = await importModuleWithRetry('search_enhancer', 'modules/search_enhancer.js', { retries: 1 });
            if (searchModule) {
                await initModuleOnce('search_enhancer', () => searchModule.initSearchEnhancer());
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
