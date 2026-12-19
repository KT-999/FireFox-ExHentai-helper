/**
 * ExHentai 小幫手 - 背景腳本 (v1.2.6)
 */

const EXTENSION_ADDON_ID = browser.runtime.id || browser.runtime.getManifest().browser_specific_settings?.gecko?.id || '';
const EXTENSION_EDITION_LABEL = /\.dev$/i.test(EXTENSION_ADDON_ID) ? 'DEV' : 'Release';
console.log(`ExHentai 小幫手背景腳本 v${browser.runtime.getManifest().version} [${EXTENSION_EDITION_LABEL}] (${EXTENSION_ADDON_ID}) 已啟動。`);

const galleryCache = new Map();
const GALLERY_CACHE_TTL_MS = 120 * 60 * 1000;
const GALLERY_CACHE_MAX = 1000;
const HISTORY_STORAGE_KEY = 'viewingHistory';
const SAVED_TAGS_KEY = 'savedTags';
const CONTEXT_MENU_ID = "save-exh-tag";
const CONTEXT_MENU_BLOCK_TAG_ID = "block-exh-tag";
const CONTEXT_MENU_BLOCK_UPLOADER_ID = "block-exh-uploader";
const MIGRATION_FLAG_KEY = 'tagsMigrated_v1_2_5'; // 用於標記新物件結構的遷移
const BLOCKED_UPLOADERS_KEY = 'blockedUploaders';
const BLOCKED_TAGS_KEY = 'blockedTags';
const READING_PROGRESS_KEY = 'readingProgress';
const MAX_READING_PROGRESS_ITEMS = 500;
const SAVED_GALLERIES_KEY = 'savedGalleries';
const MAX_SAVED_GALLERIES = 1000;
const SEARCH_PRESETS_KEY = 'searchPresets';
const MAX_SEARCH_PRESETS = 100;
const VALID_UI_LANGUAGES = new Set([
    'auto', 'zh_TW', 'en', 'ja', 'ko', 'es', 'de', 'fr', 'pt_BR', 'ru'
]);
const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

let storageWriteQueue = Promise.resolve();

/**
 * 將對 browser.storage.local 的讀取-修改-寫入操作排入串列互斥佇列，防止併發競態導致更新遺失
 * @template T
 * @param {() => Promise<T>} taskFn - 要串列執行的非同步儲存任務
 * @returns {Promise<T>}
 */
function withStorageLock(taskFn) {
    const next = storageWriteQueue.then(taskFn, taskFn);
    storageWriteQueue = next.catch(() => {});
    return next;
}

/**
 * 檢查訊息發送端是否為擴充功能內部特權頁面（如 popup.html、tags_io.html、options.html）
 * @param {browser.runtime.MessageSender} sender - 訊息發送者資訊
 * @returns {boolean}
 */
function isPrivilegedExtensionSender(sender) {
    const rawUrl = String(sender?.url || sender?.tab?.url || '');
    if (!rawUrl) return !sender?.tab;
    const ownBaseUrl = browser.runtime.getURL('');
    return Boolean(ownBaseUrl && rawUrl.startsWith(ownBaseUrl));
}

/**
 * 檢查網址主機名稱是否屬於受信任的 ExHentai / E-Hentai 或本機測試環境網域
 * @param {string} hostname - 網址主機名稱
 * @param {boolean} allowCdn - 是否額外允許圖片 CDN 網域
 * @returns {boolean}
 */
function isTrustedExhHost(hostname, allowCdn = false) {
    const host = String(hostname || '').toLowerCase();
    if (host === 'exhentai.org' || host.endsWith('.exhentai.org') ||
        host === 'e-hentai.org' || host.endsWith('.e-hentai.org') ||
        host === '127.0.0.1' || host === 'localhost') {
        return true;
    }
    if (allowCdn && (host === 'ehgt.org' || host.endsWith('.ehgt.org') || host.endsWith('.hath.network'))) {
        return true;
    }
    return false;
}

/**
 * 驗證並清理畫廊或閱讀頁網址，防止 javascript: 等惡意協定或外部釣魚連結注入
 * @param {unknown} rawUrl - 原始網址
 * @returns {string} 合法網址，否則回傳空字串
 */
function sanitizeGalleryUrl(rawUrl) {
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
 * 驗證並清理縮圖網址，僅允許受信任網域之 http/https 網址或安全點陣圖 Data URI
 * @param {unknown} rawUrl - 原始縮圖網址
 * @returns {string} 合法縮圖網址，否則回傳空字串
 */
function sanitizeThumbnailUrl(rawUrl) {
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
 * 驗證並正規化介面語言設定值，防止空白或損毀值導致語系載入失敗
 * @param {string} lang - 語言設定值
 * @returns {string}
 */
function normalizeUiLanguage(lang) {
    return (typeof lang === 'string' && VALID_UI_LANGUAGES.has(lang)) ? lang : 'auto';
}

const settingsCache = {
    cacheSize: 50,
    maxHistoryCount: 200,
    uiLanguage: 'auto',
};
let settingsCacheModifiedMask = new Set();

/**
 * 從本地儲存區載入設定快取，並避免覆寫載入期間已由 storage.onChanged 更新的新值
 * @returns {Promise<void>}
 */
async function refreshSettingsCache() {
    const modifiedBefore = new Set(settingsCacheModifiedMask);
    try {
        const data = await browser.storage.local.get(settingsCache);
        for (const key of Object.keys(settingsCache)) {
            if (!settingsCacheModifiedMask.has(key) || modifiedBefore.has(key)) {
                if (data[key] !== undefined) {
                    settingsCache[key] = data[key];
                }
            }
        }
        const validLang = normalizeUiLanguage(settingsCache.uiLanguage);
        if (settingsCache.uiLanguage !== validLang) {
            settingsCache.uiLanguage = validLang;
            await browser.storage.local.set({ uiLanguage: 'auto' });
        }
    } catch (error) {
        console.warn('[BG] 無法載入設定快取，將使用預設值。', error);
    }
}

const settingsCacheReady = refreshSettingsCache();

// --- 資料遷移函式 ---
async function migrateTagsData() {
    return withStorageLock(async () => {
        try {
            const { [SAVED_TAGS_KEY]: savedTags, [MIGRATION_FLAG_KEY]: migrated } = await browser.storage.local.get([SAVED_TAGS_KEY, MIGRATION_FLAG_KEY]);

            // 如果已經遷移過，或沒有書籤資料，則不執行
            if (migrated || !savedTags || savedTags.length === 0) {
                return;
            }

            // 檢查第一筆資料是否為舊格式 (string)
            if (typeof savedTags[0] === 'string') {
                console.log('[BG] 偵測到舊版書籤資料，開始進行遷移...');
                const newTags = savedTags.map(tag => ({
                    original: tag,
                    display: tag
                }));

                // 儲存新格式的資料，並設定遷移完成旗標
                await browser.storage.local.set({
                    [SAVED_TAGS_KEY]: newTags,
                    [MIGRATION_FLAG_KEY]: true
                });
                console.log('[BG] 書籤資料已成功遷移至新格式。');
            } else if (typeof savedTags[0] === 'object' && Object.prototype.hasOwnProperty.call(savedTags[0], 'original')) {
                // 資料已經是新格式，只需設定旗標，避免未來重複檢查
                await browser.storage.local.set({ [MIGRATION_FLAG_KEY]: true });
                console.log('[BG] 書籤資料已是新格式，無需遷移。');
            }
        } catch (error) {
            console.error('[BG] 遷移書籤資料時發生錯誤:', error);
        }
    });
}


// --- 多語系處理 ---
let messageCache = null;
let fallbackMessageCache = null;
let localeLoadGeneration = 0;
let activeLocalePromise = null;

/**
 * 將瀏覽器語系代碼對應至專案實際支援的 _locales 資料夾名稱（支援 zh_* -> zh_TW 與 pt_* -> pt_BR）
 * @param {string} rawLang - 原始語系代碼
 * @returns {string[]} 依優先序嘗試的語系資料夾陣列
 */
function buildLocaleCandidates(rawLang) {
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

/**
 * 確保目前設定語系與預設英文備援語系已載入（具備請求去重與世代防競態保護）
 * @returns {Promise<void>}
 */
async function ensureLocaleCachesLoaded() {
    await settingsCacheReady;
    if (!fallbackMessageCache) {
        try {
            const enResponse = await fetch(browser.runtime.getURL('_locales/en/messages.json'));
            if (enResponse.ok) {
                fallbackMessageCache = await enResponse.json();
            }
        } catch (e) {
            console.warn('[BG] 無法載入預設英文語言檔案。', e);
        }
    }

    if (messageCache) return;
    if (activeLocalePromise) {
        await activeLocalePromise;
        return;
    }

    const gen = localeLoadGeneration;
    activeLocalePromise = (async () => {
        try {
            let lang = normalizeUiLanguage(settingsCache.uiLanguage);
            if (lang === 'auto') {
                lang = browser.i18n.getUILanguage() || 'en';
            }
            let loaded = null;
            for (const candidate of buildLocaleCandidates(lang)) {
                const resp = await fetch(browser.runtime.getURL(`_locales/${candidate}/messages.json`)).catch(() => null);
                if (resp && resp.ok) {
                    loaded = await resp.json();
                    break;
                }
            }
            if (!loaded) {
                throw new Error(`找不到語言檔案: ${lang}`);
            }
            if (gen === localeLoadGeneration) {
                messageCache = loaded;
            }
        } catch (e) {
            console.warn('[BG] 無法載入指定的語言檔案，將使用預設英文。', e);
            if (gen === localeLoadGeneration) {
                messageCache = fallbackMessageCache || {};
            }
        } finally {
            if (gen === localeLoadGeneration) {
                activeLocalePromise = null;
            }
        }
    })();

    await activeLocalePromise;
}

async function getLocalizedMessage(key) {
    await ensureLocaleCachesLoaded();
    return messageCache?.[key]?.message || fallbackMessageCache?.[key]?.message || key;
}

async function updateContextMenuTitle() {
    const gen = localeLoadGeneration;
    try {
        const [title, blockTagTitle, blockTitle] = await Promise.all([
            getLocalizedMessage("contextMenuSaveTag"),
            getLocalizedMessage("contextMenuBlockTag"),
            getLocalizedMessage("contextMenuBlockUploader"),
        ]);
        if (gen !== localeLoadGeneration) return;

        await Promise.all([
            browser.contextMenus.update(CONTEXT_MENU_ID, {
                title: title !== "contextMenuSaveTag" ? title : "Save this tag"
            }).catch(() => {}),
            browser.contextMenus.update(CONTEXT_MENU_BLOCK_TAG_ID, {
                title: blockTagTitle !== "contextMenuBlockTag" ? blockTagTitle : "Block this tag"
            }).catch(() => {}),
            browser.contextMenus.update(CONTEXT_MENU_BLOCK_UPLOADER_ID, {
                title: blockTitle !== "contextMenuBlockUploader" ? blockTitle : "Block uploader..."
            }).catch(() => {}),
        ]);
    } catch (error) {
        console.warn('[BG] 更新右鍵選單標題時發生錯誤:', error);
    }
}

/**
 * 確保右鍵選單項目已建立（支援 MV3 Event Page 喚醒、瀏覽器重啟與擴充功能更新，具備冪等性）
 */
function ensureContextMenus() {
    if (!browser.contextMenus) return;

    const docPatterns = ["https://exhentai.org/*", "https://e-hentai.org/*"];
    const tagPatterns = ["https://*.exhentai.org/tag/*", "https://*.e-hentai.org/tag/*", "https://exhentai.org/tag/*", "https://e-hentai.org/tag/*"];
    const uploaderPatterns = [
        "https://*.exhentai.org/g/*",
        "https://*.e-hentai.org/g/*",
        "https://exhentai.org/g/*",
        "https://e-hentai.org/g/*",
        "https://*.exhentai.org/uploader/*",
        "https://*.e-hentai.org/uploader/*",
        "https://exhentai.org/uploader/*",
        "https://e-hentai.org/uploader/*"
    ];

    browser.contextMenus.create({
        id: CONTEXT_MENU_ID,
        title: "Save this tag",
        contexts: ["link"],
        documentUrlPatterns: docPatterns,
        targetUrlPatterns: tagPatterns
    }, () => {
        void browser.runtime.lastError;
    });

    browser.contextMenus.create({
        id: CONTEXT_MENU_BLOCK_TAG_ID,
        title: "Block this tag",
        contexts: ["link"],
        documentUrlPatterns: docPatterns,
        targetUrlPatterns: tagPatterns
    }, () => {
        void browser.runtime.lastError;
    });

    browser.contextMenus.create({
        id: CONTEXT_MENU_BLOCK_UPLOADER_ID,
        title: "Block uploader...",
        contexts: ["link"],
        documentUrlPatterns: docPatterns,
        targetUrlPatterns: uploaderPatterns
    }, () => {
        void browser.runtime.lastError;
    });
}

// 背景腳本載入時立即同步註冊右鍵選單，並在讀取設定後更新多語系標題
ensureContextMenus();
settingsCacheReady
    .then(() => {
        localeLoadGeneration += 1;
        activeLocalePromise = null;
        messageCache = null;
        return updateContextMenuTitle();
    })
    .catch(error => {
        console.warn('[BG] 初始化設定快取失敗。', error);
    });

/**
 * 將 e-hentai.org 的有效登入 Cookie 同步至 .exhentai.org，並清除無效的 '0' 佔位 Cookie
 * @param {string} [storeId] 指定的 Cookie 儲存區 ID（支援容器分頁）
 * @returns {Promise<{isLoggedIn: boolean, hasEhLogin: boolean, hasExhLogin: boolean}>}
 */
async function syncEhAuthCookiesToExh(storeId) {
    const authNames = ['ipb_member_id', 'ipb_pass_hash', 'igneous', 'sk'];
    const isValidVal = (val) => Boolean(val && val !== '0' && val !== 'deleted' && val !== 'mystery');

    const getAllSafe = async (details) => {
        try {
            return await browser.cookies.getAll(details);
        } catch (e) {
            try {
                return await browser.cookies.getAll({ ...details, firstPartyDomain: null });
            } catch (_) {
                return [];
            }
        }
    };

    const queryBase = storeId ? { storeId } : {};
    const [exCookies, ehCookies] = await Promise.all([
        getAllSafe({ ...queryBase, domain: 'exhentai.org' }),
        getAllSafe({ ...queryBase, domain: 'e-hentai.org' })
    ]);

    // 清除 exhentai.org 上殘留的無效 '0' Cookie
    for (const c of exCookies) {
        if ((c.name === 'ipb_member_id' || c.name === 'ipb_pass_hash' || c.name === 'igneous') &&
            (c.value === '0' || c.value === 'deleted' || c.value === 'mystery')) {
            const protocol = c.secure ? 'https://' : 'http://';
            const cleanDomain = c.domain.startsWith('.') ? c.domain.slice(1) : c.domain;
            const removeDetails = {
                url: `${protocol}${cleanDomain}${c.path || '/'}`,
                name: c.name,
                storeId: c.storeId
            };
            if (c.firstPartyDomain !== undefined) {
                removeDetails.firstPartyDomain = c.firstPartyDomain;
            }
            try {
                await browser.cookies.remove(removeDetails);
            } catch (_) {}
        }
    }

    const ehMember = ehCookies.find(c => c.name === 'ipb_member_id' && isValidVal(c.value));
    const ehPass = ehCookies.find(c => c.name === 'ipb_pass_hash' && isValidVal(c.value));
    const exMember = exCookies.find(c => c.name === 'ipb_member_id' && isValidVal(c.value));
    const exPass = exCookies.find(c => c.name === 'ipb_pass_hash' && isValidVal(c.value));
    const hasEhLogin = Boolean(ehMember && ehPass);
    const hasExhLogin = Boolean(exMember && exPass);

    if (!hasEhLogin) {
        return { isLoggedIn: hasExhLogin, hasEhLogin, hasExhLogin };
    }

    const oneYearFromNow = Math.floor(Date.now() / 1000) + 365 * 24 * 60 * 60;

    for (const name of authNames) {
        const ehCookie = ehCookies.find(c => c.name === name && isValidVal(c.value));
        const exCookie = exCookies.find(c => c.name === name && isValidVal(c.value));
        if (ehCookie && (!exCookie || exCookie.value !== ehCookie.value || !exCookie.expirationDate)) {
            const setDetails = {
                url: 'https://exhentai.org/',
                domain: '.exhentai.org',
                name: ehCookie.name,
                value: ehCookie.value,
                path: '/',
                secure: true,
                httpOnly: ehCookie.httpOnly ?? false,
                expirationDate: ehCookie.expirationDate || oneYearFromNow,
                storeId: ehCookie.storeId
            };
            if (ehCookie.sameSite) {
                setDetails.sameSite = ehCookie.sameSite;
            }
            if (ehCookie.firstPartyDomain !== undefined) {
                setDetails.firstPartyDomain = ehCookie.firstPartyDomain;
            }
            try {
                await browser.cookies.set(setDetails);
            } catch (e) {
                try {
                    delete setDetails.sameSite;
                    await browser.cookies.set(setDetails);
                } catch (_) {}
            }
        }
    }

    return { isLoggedIn: true, hasEhLogin: true, hasExhLogin: true };
}

// --- 事件監聽器 ---
browser.runtime.onInstalled.addListener(async (details) => {
    ensureContextMenus();
    // 在安裝或更新後，首先執行資料遷移
    await migrateTagsData();
    await refreshSettingsCache();
    localeLoadGeneration += 1;
    activeLocalePromise = null;
    messageCache = null;
    await updateContextMenuTitle();
    await syncEhAuthCookiesToExh();
});

browser.runtime.onStartup.addListener(async () => {
    ensureContextMenus();
    // 瀏覽器啟動時也檢查一次，確保遷移成功並同步登入 Cookie
    await migrateTagsData();
    await refreshSettingsCache();
    localeLoadGeneration += 1;
    activeLocalePromise = null;
    messageCache = null;
    await updateContextMenuTitle();
    await syncEhAuthCookiesToExh();
});

// 當使用者在 forums.e-hentai.org 或 e-hentai.org 登入時，即時將登入 Cookie 同步至 .exhentai.org
if (browser.cookies && browser.cookies.onChanged) {
    const cookieSyncTimeouts = new Map();
    browser.cookies.onChanged.addListener((changeInfo) => {
        if (changeInfo.removed) return;
        const { cookie } = changeInfo;
        if (!cookie || !cookie.domain) return;
        const authNames = ['ipb_member_id', 'ipb_pass_hash', 'igneous', 'sk'];
        const cleanCookieDomain = cookie.domain.toLowerCase();
        if ((cleanCookieDomain === 'e-hentai.org' || cleanCookieDomain.endsWith('.e-hentai.org')) && authNames.includes(cookie.name)) {
            const storeKey = cookie.storeId || 'default';
            if (cookieSyncTimeouts.has(storeKey)) {
                clearTimeout(cookieSyncTimeouts.get(storeKey));
            }
            const timerId = setTimeout(() => {
                cookieSyncTimeouts.delete(storeKey);
                syncEhAuthCookiesToExh(cookie.storeId).catch(err => {
                    console.warn('[BG] 自動同步登入 Cookie 失敗:', err);
                });
            }, 300);
            cookieSyncTimeouts.set(storeKey, timerId);
        }
    });
}

browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.uiLanguage) {
        settingsCacheModifiedMask.add('uiLanguage');
        settingsCache.uiLanguage = normalizeUiLanguage(changes.uiLanguage.newValue);
        localeLoadGeneration += 1;
        activeLocalePromise = null;
        messageCache = null;
        ensureContextMenus();
        updateContextMenuTitle();
    }
    if (area === 'local' && changes.cacheSize) {
        settingsCacheModifiedMask.add('cacheSize');
        settingsCache.cacheSize = changes.cacheSize.newValue ?? settingsCache.cacheSize;
    }
    if (area === 'local' && changes.maxHistoryCount) {
        settingsCacheModifiedMask.add('maxHistoryCount');
        settingsCache.maxHistoryCount = changes.maxHistoryCount.newValue ?? settingsCache.maxHistoryCount;
    }
});

browser.contextMenus.onClicked.addListener(async (info, tab) => {
    if (info.menuItemId === CONTEXT_MENU_ID && info.linkUrl) {
        try {
            const url = new URL(info.linkUrl);
            if (url.pathname.startsWith('/tag/')) {
                const tag = decodeURIComponent(url.pathname.substring(5)).replace(/\+/g, ' ').trim();
                if (tag) {
                    await addTag(tag);
                }
            }
        } catch (error) {
            console.error('[BG] 儲存標籤失敗:', error);
        }
    } else if (info.menuItemId === CONTEXT_MENU_BLOCK_TAG_ID && info.linkUrl) {
        try {
            const url = new URL(info.linkUrl);
            if (url.pathname.startsWith('/tag/')) {
                const tag = decodeURIComponent(url.pathname.substring(5)).replace(/\+/g, ' ').trim();
                if (tag) {
                    await withStorageLock(async () => {
                        const data = await browser.storage.local.get({ [BLOCKED_TAGS_KEY]: [] });
                        const blockedTags = data[BLOCKED_TAGS_KEY];
                        if (!blockedTags.includes(tag)) {
                            blockedTags.push(tag);
                            await browser.storage.local.set({ [BLOCKED_TAGS_KEY]: blockedTags });
                            console.log(`[BG] 已封鎖標籤: ${tag}`);
                        }
                    });
                    if (tab?.id) {
                        browser.tabs.sendMessage(tab.id, { type: 'tag_blocked', tag }).catch(() => {});
                    }
                }
            }
        } catch (error) {
            console.error('[BG] 封鎖標籤失敗:', error);
        }
    } else if (info.menuItemId === CONTEXT_MENU_BLOCK_UPLOADER_ID && info.linkUrl) {
        try {
            let uploaderName = null;
            const url = new URL(info.linkUrl);

            // 若右鍵點擊的是 /uploader/* 連結，直接從網址解析上傳者名稱（支援畫廊內頁與所有頁面）
            if (url.pathname.startsWith('/uploader/')) {
                uploaderName = decodeURIComponent(url.pathname.substring('/uploader/'.length))
                    .replace(/\+/g, ' ')
                    .replace(/\/+$/, '')
                    .trim();
            }

            // 若是畫廊連結 (/g/*)，則向 content script 查詢該網址對應的上傳者
            if (!uploaderName && tab?.id) {
                const response = await browser.tabs.sendMessage(tab.id, { type: 'get_uploader_by_url', url: info.linkUrl });
                uploaderName = response?.uploader || null;
            }

            if (uploaderName) {
                await withStorageLock(async () => {
                    const data = await browser.storage.local.get({ [BLOCKED_UPLOADERS_KEY]: [] });
                    const blockedUploaders = data[BLOCKED_UPLOADERS_KEY];
                    if (!blockedUploaders.includes(uploaderName)) {
                        blockedUploaders.push(uploaderName);
                        await browser.storage.local.set({ [BLOCKED_UPLOADERS_KEY]: blockedUploaders });
                        console.log(`[BG] 已封鎖上傳者: ${uploaderName}`);
                    }
                });
                // 通知 content script 即時隱藏該上傳者的畫廊
                if (tab?.id) {
                    browser.tabs.sendMessage(tab.id, { type: 'uploader_blocked', uploader: uploaderName }).catch(() => {});
                }
            }
        } catch (error) {
            console.error('[BG] 封鎖上傳者失敗:', error);
        }
    }
});


async function handleCacheImage(message) {
    await settingsCacheReady;
    const { galleryId, pageUrl, imageUrl } = message;
    const galleryData = galleryCache.get(galleryId);
    if (!galleryData) return;

    galleryData.preloadedPages.set(pageUrl, imageUrl);
    galleryData.lastAccess = Date.now();

    while (galleryData.preloadedPages.size > settingsCache.cacheSize) {
        const oldestPageUrl = galleryData.preloadedPages.keys().next().value;
        galleryData.preloadedPages.delete(oldestPageUrl);
    }
}

function cleanupGalleryCache() {
    const now = Date.now();
    for (const [id, data] of galleryCache.entries()) {
        if (data.lastAccess && now - data.lastAccess > GALLERY_CACHE_TTL_MS) {
            galleryCache.delete(id);
        }
    }

    if (galleryCache.size > GALLERY_CACHE_MAX) {
        const sorted = Array.from(galleryCache.entries())
            .sort((a, b) => (a[1].lastAccess ?? 0) - (b[1].lastAccess ?? 0));
        const overflow = galleryCache.size - GALLERY_CACHE_MAX;
        for (let i = 0; i < overflow; i += 1) {
            galleryCache.delete(sorted[i][0]);
        }
    }
}

setInterval(cleanupGalleryCache, 5 * 60 * 1000);

/**
 * 從畫廊網址中提取圖庫 ID (gid)
 * @param {string} url - 畫廊網址
 * @returns {string|null}
 */
function extractGalleryIdFromUrl(url) {
    if (!url) return null;
    const match = String(url).match(/\/g\/(\d+)\//);
    return match ? match[1] : null;
}

// --- 歷史紀錄與閱讀進度處理函式 ---
async function addToHistory(item) {
    return withStorageLock(async () => {
        try {
            await settingsCacheReady;
            if (!item || typeof item !== 'object') {
                return { success: false };
            }
            const safeUrl = sanitizeGalleryUrl(item.url);
            if (!safeUrl) {
                return { success: false };
            }
            const safeThumbnail = sanitizeThumbnailUrl(item.thumbnailSrc);
            const safeLastPageUrl = sanitizeGalleryUrl(item.lastPageUrl);
            const settings = await browser.storage.local.get({
                [HISTORY_STORAGE_KEY]: [],
                [READING_PROGRESS_KEY]: {},
            });
            let history = settings[HISTORY_STORAGE_KEY];
            const progressMap = settings[READING_PROGRESS_KEY] || {};
            const maxHistoryCount = settingsCache.maxHistoryCount;

            const existingItem = history.find(h => h.url === safeUrl);
            const gid = extractGalleryIdFromUrl(safeUrl);
            const savedProgress = gid ? progressMap[gid] : null;

            const mergedItem = {
                ...existingItem,
                ...item,
                url: safeUrl,
                thumbnailSrc: safeThumbnail || existingItem?.thumbnailSrc || '',
                galleryId: gid || existingItem?.galleryId || null,
                lastReadPage: item.lastReadPage ?? savedProgress?.currentPage ?? existingItem?.lastReadPage ?? null,
                totalPages: item.totalPages ?? savedProgress?.totalPages ?? existingItem?.totalPages ?? null,
                lastPageUrl: safeLastPageUrl || savedProgress?.lastPageUrl || existingItem?.lastPageUrl || null,
            };

            history = history.filter(h => h.url !== safeUrl);
            history.unshift(mergedItem);

            if (history.length > maxHistoryCount) {
                history = history.slice(0, maxHistoryCount);
            }

            await browser.storage.local.set({ [HISTORY_STORAGE_KEY]: history });
            return { success: true };
        } catch (error) {
            console.error('[BG] 新增歷史紀錄時發生錯誤:', error);
            return { success: false };
        }
    });
}

/**
 * 更新指定圖庫的閱讀進度，並同步更新歷史紀錄中的進度資訊
 * @param {object} progress - 包含 galleryId, currentPage, totalPages, lastPageUrl, galleryUrl
 */
async function updateReadingProgress(progress) {
    return withStorageLock(async () => {
        try {
            const { galleryId, currentPage, totalPages, lastPageUrl, galleryUrl } = progress || {};
            const gidKey = galleryId != null ? String(galleryId).trim() : '';
            if (!gidKey || FORBIDDEN_OBJECT_KEYS.has(gidKey) || !currentPage) return { success: false };

            const safeLastPageUrl = sanitizeGalleryUrl(lastPageUrl);
            const safeGalleryUrl = sanitizeGalleryUrl(galleryUrl);

            const data = await browser.storage.local.get({
                [READING_PROGRESS_KEY]: {},
                [HISTORY_STORAGE_KEY]: [],
            });
            const progressMap = data[READING_PROGRESS_KEY] || {};
            const history = data[HISTORY_STORAGE_KEY] || [];

            progressMap[gidKey] = {
                currentPage: Number(currentPage),
                totalPages: Number(totalPages) || progressMap[gidKey]?.totalPages || null,
                lastPageUrl: safeLastPageUrl || progressMap[gidKey]?.lastPageUrl || null,
                galleryUrl: safeGalleryUrl || progressMap[gidKey]?.galleryUrl || null,
                updatedAt: Date.now(),
            };

            // 限制儲存上限，避免無限膨脹
            const keys = Object.keys(progressMap);
            if (keys.length > MAX_READING_PROGRESS_ITEMS) {
                keys.sort((a, b) => (progressMap[a]?.updatedAt || 0) - (progressMap[b]?.updatedAt || 0));
                const excess = keys.length - MAX_READING_PROGRESS_ITEMS;
                for (let i = 0; i < excess; i++) {
                    delete progressMap[keys[i]];
                }
            }

            let historyUpdated = false;
            for (const item of history) {
                const itemGid = item.galleryId || extractGalleryIdFromUrl(item.url);
                if (String(itemGid) === String(galleryId)) {
                    item.galleryId = String(galleryId);
                    item.lastReadPage = Number(currentPage);
                    if (totalPages) item.totalPages = Number(totalPages);
                    if (safeLastPageUrl) item.lastPageUrl = safeLastPageUrl;
                    historyUpdated = true;
                    break;
                }
            }

            const toSave = { [READING_PROGRESS_KEY]: progressMap };
            if (historyUpdated) {
                toSave[HISTORY_STORAGE_KEY] = history;
            }
            await browser.storage.local.set(toSave);
            return { success: true };
        } catch (error) {
            console.error('[BG] 更新閱讀進度時發生錯誤:', error);
            return { success: false };
        }
    });
}

/**
 * 批次合併匯入的閱讀進度，僅在新增或內容有實際變更時寫入並回傳實際筆數
 * @param {Record<string, object>} incomingMap - 欲合併的閱讀進度對應表
 * @returns {Promise<{success: boolean, addedCount: number, updatedCount: number}>}
 */
async function batchUpdateReadingProgress(incomingMap) {
    return withStorageLock(async () => {
        try {
            if (!incomingMap || typeof incomingMap !== 'object' || Array.isArray(incomingMap)) {
                return { success: true, addedCount: 0, updatedCount: 0 };
            }
            const data = await browser.storage.local.get({ [READING_PROGRESS_KEY]: {} });
            const progressMap = Object.assign(Object.create(null), data[READING_PROGRESS_KEY] || {});
            let addedCount = 0;
            let updatedCount = 0;

            for (const [gid, entry] of Object.entries(incomingMap)) {
                if (!gid || FORBIDDEN_OBJECT_KEYS.has(gid) || !entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
                const currentPage = Number(entry.currentPage);
                if (!Number.isFinite(currentPage) || currentPage < 1) continue;
                const totalPagesNum = Number(entry.totalPages);
                const sanitizedEntry = {
                    currentPage: Math.floor(currentPage),
                    totalPages: Number.isFinite(totalPagesNum) && totalPagesNum > 0 ? Math.floor(totalPagesNum) : null,
                    lastPageUrl: sanitizeGalleryUrl(entry.lastPageUrl) || null,
                    galleryUrl: sanitizeGalleryUrl(entry.galleryUrl) || null,
                    updatedAt: Number.isFinite(Number(entry.updatedAt)) ? Number(entry.updatedAt) : Date.now(),
                };
                const existing = progressMap[gid];
                if (!existing) {
                    progressMap[gid] = sanitizedEntry;
                    addedCount += 1;
                } else {
                    const isSame =
                        existing.currentPage === sanitizedEntry.currentPage &&
                        existing.totalPages === sanitizedEntry.totalPages &&
                        existing.lastPageUrl === sanitizedEntry.lastPageUrl &&
                        existing.galleryUrl === sanitizedEntry.galleryUrl;
                    if (!isSame && (!existing.updatedAt || sanitizedEntry.updatedAt >= existing.updatedAt)) {
                        progressMap[gid] = {
                            ...existing,
                            ...sanitizedEntry,
                            totalPages: sanitizedEntry.totalPages ?? existing.totalPages ?? null,
                            lastPageUrl: sanitizedEntry.lastPageUrl ?? existing.lastPageUrl ?? null,
                            galleryUrl: sanitizedEntry.galleryUrl ?? existing.galleryUrl ?? null,
                        };
                        updatedCount += 1;
                    }
                }
            }

            const keys = Object.keys(progressMap);
            if (keys.length > MAX_READING_PROGRESS_ITEMS) {
                keys.sort((a, b) => (progressMap[a]?.updatedAt || 0) - (progressMap[b]?.updatedAt || 0));
                const excess = keys.length - MAX_READING_PROGRESS_ITEMS;
                for (let i = 0; i < excess; i++) {
                    delete progressMap[keys[i]];
                }
            }

            if (addedCount > 0 || updatedCount > 0) {
                await browser.storage.local.set({ [READING_PROGRESS_KEY]: { ...progressMap } });
            }
            return { success: true, addedCount, updatedCount };
        } catch (error) {
            console.error('[BG] 批次匯入閱讀進度時發生錯誤:', error);
            return { success: false, addedCount: 0, updatedCount: 0 };
        }
    });
}

async function getHistory() {
    try {
        const data = await browser.storage.local.get({
            [HISTORY_STORAGE_KEY]: [],
            [READING_PROGRESS_KEY]: {},
        });
        const history = data[HISTORY_STORAGE_KEY] || [];
        const progressMap = data[READING_PROGRESS_KEY] || {};

        // 附加最新閱讀進度
        for (const item of history) {
            const gid = item.galleryId || extractGalleryIdFromUrl(item.url);
            if (gid && progressMap[gid]) {
                item.lastReadPage = progressMap[gid].currentPage ?? item.lastReadPage;
                item.totalPages = progressMap[gid].totalPages ?? item.totalPages;
                item.lastPageUrl = progressMap[gid].lastPageUrl ?? item.lastPageUrl;
            }
        }
        return { history };
    } catch (error) {
        console.error('[BG] 讀取歷史紀錄時發生錯誤:', error);
        return { history: [] };
    }
}

async function clearHistory() {
    return withStorageLock(async () => {
        try {
            await browser.storage.local.remove([HISTORY_STORAGE_KEY, READING_PROGRESS_KEY]);
            console.log('[BG] 已清除所有歷史紀錄與閱讀進度。');
            return { success: true };
        } catch (error) {
            console.error('[BG] 清除歷史紀錄時發生錯誤:', error);
            return { success: false };
        }
    });
}

async function deleteHistoryItem(url) {
    return withStorageLock(async () => {
        try {
            const data = await browser.storage.local.get({ [HISTORY_STORAGE_KEY]: [] });
            const history = data[HISTORY_STORAGE_KEY];
            const newHistory = history.filter(item => item.url !== url);
            await browser.storage.local.set({ [HISTORY_STORAGE_KEY]: newHistory });
            return { success: true };
        } catch (error) {
            console.error(`[BG] 刪除歷史紀錄 (${url}) 時發生錯誤:`, error);
            return { success: false };
        }
    });
}

// --- 本地畫廊收藏處理函式 ---
/**
 * 取得所有已收藏的畫廊清單，並附加最新的閱讀進度資訊
 * @returns {Promise<{galleries: Array<object>}>}
 */
async function getSavedGalleries() {
    try {
        const data = await browser.storage.local.get({
            [SAVED_GALLERIES_KEY]: [],
            [READING_PROGRESS_KEY]: {},
        });
        const galleries = data[SAVED_GALLERIES_KEY] || [];
        const progressMap = data[READING_PROGRESS_KEY] || {};

        for (const item of galleries) {
            const gid = item.galleryId || extractGalleryIdFromUrl(item.url);
            if (gid && progressMap[gid]) {
                item.lastReadPage = progressMap[gid].currentPage ?? item.lastReadPage ?? null;
                item.totalPages = progressMap[gid].totalPages ?? item.totalPages ?? null;
                item.lastPageUrl = progressMap[gid].lastPageUrl ?? item.lastPageUrl ?? null;
            }
        }
        return { galleries };
    } catch (error) {
        console.error('[BG] 讀取收藏畫廊清單時發生錯誤:', error);
        return { galleries: [] };
    }
}

/**
 * 切換指定畫廊的本地收藏狀態（若已存在則移除，否則加入至清單最前面）
 * @param {object} item - 畫廊資訊物件 ({ galleryId, url, title, thumbnailSrc, language, totalPages })
 * @returns {Promise<{saved: boolean, galleries: Array<object>}>}
 */
async function toggleSavedGallery(item) {
    return withStorageLock(async () => {
        try {
            if (!item || (!item.galleryId && !item.url)) {
                return { saved: false, galleries: [] };
            }
            const data = await browser.storage.local.get({ [SAVED_GALLERIES_KEY]: [] });
            let galleries = data[SAVED_GALLERIES_KEY] || [];
            const targetGid = item.galleryId ? String(item.galleryId) : extractGalleryIdFromUrl(item.url);
            const targetUrl = sanitizeGalleryUrl(item.url);
            const safeThumb = sanitizeThumbnailUrl(item.thumbnailSrc);
            if (!targetGid && !targetUrl) {
                return { saved: false, galleries };
            }

            const matchIndex = galleries.findIndex(g => {
                const gId = g.galleryId ? String(g.galleryId) : extractGalleryIdFromUrl(g.url);
                if (targetGid && gId && targetGid === gId) return true;
                if (targetUrl && g.url === targetUrl) return true;
                return false;
            });

            let saved = false;
            if (matchIndex > -1) {
                galleries.splice(matchIndex, 1);
                saved = false;
            } else {
                const newEntry = {
                    galleryId: targetGid || null,
                    url: targetUrl,
                    title: typeof item.title === 'string' ? item.title : '',
                    thumbnailSrc: safeThumb,
                    language: item.language || null,
                    totalPages: Number(item.totalPages) || 0,
                    addedAt: Date.now(),
                };
                galleries.unshift(newEntry);
                if (galleries.length > MAX_SAVED_GALLERIES) {
                    galleries = galleries.slice(0, MAX_SAVED_GALLERIES);
                }
                saved = true;
            }

            await browser.storage.local.set({ [SAVED_GALLERIES_KEY]: galleries });
            return { saved, galleries };
        } catch (error) {
            console.error('[BG] 切換畫廊收藏狀態時發生錯誤:', error);
            return { saved: false, galleries: [] };
        }
    });
}

/**
 * 依據 galleryId 或 url 移除單一收藏畫廊
 * @param {string|null} targetGalleryId - 畫廊 ID
 * @param {string|null} targetUrl - 畫廊網址
 * @returns {Promise<{success: boolean}>}
 */
async function removeSavedGallery(targetGalleryId, targetUrl) {
    return withStorageLock(async () => {
        try {
            const data = await browser.storage.local.get({ [SAVED_GALLERIES_KEY]: [] });
            let galleries = data[SAVED_GALLERIES_KEY] || [];
            const normalizedGid = targetGalleryId ? String(targetGalleryId) : extractGalleryIdFromUrl(targetUrl);

            galleries = galleries.filter(g => {
                const gId = g.galleryId ? String(g.galleryId) : extractGalleryIdFromUrl(g.url);
                if (normalizedGid && gId && normalizedGid === gId) return false;
                if (targetUrl && g.url === targetUrl) return false;
                return true;
            });

            await browser.storage.local.set({ [SAVED_GALLERIES_KEY]: galleries });
            return { success: true };
        } catch (error) {
            console.error('[BG] 移除收藏畫廊時發生錯誤:', error);
            return { success: false };
        }
    });
}

/**
 * 批次合併匯入的收藏畫廊清單並以 galleryId 或 url 去重
 * @param {Array<object>} galleriesToMerge - 欲合併的收藏畫廊陣列
 * @returns {Promise<{success: boolean, addedCount: number}>}
 */
async function batchUpdateSavedGalleries(galleriesToMerge) {
    return withStorageLock(async () => {
        try {
            if (!Array.isArray(galleriesToMerge) || galleriesToMerge.length === 0) {
                return { success: true, addedCount: 0 };
            }
            const data = await browser.storage.local.get({ [SAVED_GALLERIES_KEY]: [] });
            let galleries = data[SAVED_GALLERIES_KEY] || [];

            const existingGids = new Set(
                galleries.map(g => (g.galleryId ? String(g.galleryId) : extractGalleryIdFromUrl(g.url))).filter(Boolean)
            );
            const existingUrls = new Set(galleries.map(g => g.url).filter(Boolean));

            let addedCount = 0;
            const toPrepend = [];

            for (const item of galleriesToMerge) {
                if (!item || typeof item !== 'object') continue;
                const url = sanitizeGalleryUrl(item.url);
                const gid = item.galleryId ? String(item.galleryId) : extractGalleryIdFromUrl(url);
                if (!gid && !url) continue;
                if ((gid && existingGids.has(gid)) || (url && existingUrls.has(url))) continue;

                if (gid) existingGids.add(gid);
                if (url) existingUrls.add(url);
                toPrepend.push({
                    galleryId: gid || null,
                    url,
                    title: typeof item.title === 'string' ? item.title : '',
                    thumbnailSrc: sanitizeThumbnailUrl(item.thumbnailSrc),
                    language: item.language || null,
                    totalPages: Number(item.totalPages) || 0,
                    category: typeof item.category === 'string' ? item.category.trim() : '',
                    note: typeof item.note === 'string' ? item.note.trim() : '',
                    addedAt: Number.isFinite(Number(item.addedAt)) ? Number(item.addedAt) : Date.now(),
                });
                addedCount += 1;
            }

            if (addedCount > 0) {
                const keptNewCount = Math.min(toPrepend.length, MAX_SAVED_GALLERIES);
                galleries = [...toPrepend, ...galleries].slice(0, MAX_SAVED_GALLERIES);
                await browser.storage.local.set({ [SAVED_GALLERIES_KEY]: galleries });
                addedCount = keptNewCount;
            }
            return { success: true, addedCount };
        } catch (error) {
            console.error('[BG] 批次匯入收藏畫廊時發生錯誤:', error);
            return { success: false, addedCount: 0 };
        }
    });
}

/**
 * 更新指定收藏畫廊的自訂分類與備註
 * @param {string|null} targetGalleryId - 畫廊 ID
 * @param {string|null} targetUrl - 畫廊網址
 * @param {string} category - 自訂分類名稱
 * @param {string} note - 自訂備註文字
 * @returns {Promise<{success: boolean}>}
 */
async function updateSavedGalleryMeta(targetGalleryId, targetUrl, category, note) {
    return withStorageLock(async () => {
        try {
            const data = await browser.storage.local.get({ [SAVED_GALLERIES_KEY]: [] });
            const galleries = data[SAVED_GALLERIES_KEY] || [];
            const normalizedGid = targetGalleryId ? String(targetGalleryId) : extractGalleryIdFromUrl(targetUrl);

            const target = galleries.find(g => {
                const gId = g.galleryId ? String(g.galleryId) : extractGalleryIdFromUrl(g.url);
                if (normalizedGid && gId && normalizedGid === gId) return true;
                if (targetUrl && g.url === targetUrl) return true;
                return false;
            });

            if (!target) {
                return { success: false, error: 'Gallery not found' };
            }

            target.category = typeof category === 'string' ? category.trim() : '';
            target.note = typeof note === 'string' ? note.trim() : '';
            await browser.storage.local.set({ [SAVED_GALLERIES_KEY]: galleries });
            return { success: true };
        } catch (error) {
            console.error('[BG] 更新收藏畫廊分類與備註時發生錯誤:', error);
            return { success: false };
        }
    });
}

// --- 搜尋預設組合處理函式 ---
/**
 * 取得所有已儲存的常用搜尋組合清單
 * @returns {Promise<{presets: Array<object>}>}
 */
async function getSearchPresets() {
    try {
        const data = await browser.storage.local.get({ [SEARCH_PRESETS_KEY]: [] });
        return { presets: data[SEARCH_PRESETS_KEY] || [] };
    } catch (error) {
        console.error('[BG] 讀取搜尋組合清單時發生錯誤:', error);
        return { presets: [] };
    }
}

/**
 * 新增或覆寫一筆常用搜尋組合
 * @param {string} name - 搜尋組合名稱
 * @param {string} query - 對應的 f_search 搜尋語法字串
 * @returns {Promise<{success: boolean, presets: Array<object>}>}
 */
async function saveSearchPreset(name, query) {
    return withStorageLock(async () => {
        try {
            const cleanName = typeof name === 'string' ? name.trim() : '';
            const cleanQuery = typeof query === 'string' ? query.trim() : '';
            if (!cleanName || !cleanQuery) {
                return { success: false, presets: [] };
            }
            const data = await browser.storage.local.get({ [SEARCH_PRESETS_KEY]: [] });
            let presets = data[SEARCH_PRESETS_KEY] || [];
            const existingIdx = presets.findIndex(p => p.name === cleanName);
            if (existingIdx > -1) {
                presets[existingIdx].query = cleanQuery;
                presets[existingIdx].updatedAt = Date.now();
            } else {
                presets.unshift({
                    id: `preset_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
                    name: cleanName,
                    query: cleanQuery,
                    createdAt: Date.now(),
                });
                if (presets.length > MAX_SEARCH_PRESETS) {
                    presets = presets.slice(0, MAX_SEARCH_PRESETS);
                }
            }
            await browser.storage.local.set({ [SEARCH_PRESETS_KEY]: presets });
            return { success: true, presets };
        } catch (error) {
            console.error('[BG] 儲存搜尋組合時發生錯誤:', error);
            return { success: false, presets: [] };
        }
    });
}

/**
 * 刪除指定的常用搜尋組合
 * @param {string} presetId - 搜尋組合 ID
 * @returns {Promise<{success: boolean, presets: Array<object>}>}
 */
async function deleteSearchPreset(presetId) {
    return withStorageLock(async () => {
        try {
            const data = await browser.storage.local.get({ [SEARCH_PRESETS_KEY]: [] });
            const presets = (data[SEARCH_PRESETS_KEY] || []).filter(p => p.id !== presetId);
            await browser.storage.local.set({ [SEARCH_PRESETS_KEY]: presets });
            return { success: true, presets };
        } catch (error) {
            console.error('[BG] 刪除搜尋組合時發生錯誤:', error);
            return { success: false, presets: [] };
        }
    });
}

/**
 * 批次合併匯入的常用搜尋組合（依名稱去重）
 * @param {Array<object>} presetsToMerge - 欲匯入的搜尋組合陣列
 * @returns {Promise<{success: boolean, addedCount: number}>}
 */
async function batchUpdateSearchPresets(presetsToMerge) {
    return withStorageLock(async () => {
        try {
            if (!Array.isArray(presetsToMerge) || presetsToMerge.length === 0) {
                return { success: true, addedCount: 0 };
            }
            const data = await browser.storage.local.get({ [SEARCH_PRESETS_KEY]: [] });
            let presets = data[SEARCH_PRESETS_KEY] || [];
            const existingNames = new Set(presets.map(p => p.name));
            let addedCount = 0;
            const toPrepend = [];
            for (const p of presetsToMerge) {
                const name = typeof p?.name === 'string' ? p.name.trim() : '';
                const query = typeof p?.query === 'string' ? p.query.trim() : '';
                if (!name || !query || existingNames.has(name)) continue;
                existingNames.add(name);
                toPrepend.push({
                    id: (typeof p.id === 'string' && p.id.trim()) ? p.id.trim() : `preset_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
                    name,
                    query,
                    createdAt: Number.isFinite(Number(p.createdAt)) ? Number(p.createdAt) : Date.now(),
                });
                addedCount += 1;
            }
            if (addedCount > 0) {
                presets = [...toPrepend, ...presets].slice(0, MAX_SEARCH_PRESETS);
                await browser.storage.local.set({ [SEARCH_PRESETS_KEY]: presets });
            }
            return { success: true, addedCount };
        } catch (error) {
            console.error('[BG] 批次匯入搜尋組合時發生錯誤:', error);
            return { success: false, addedCount: 0 };
        }
    });
}

// --- 書籤 (標籤) 處理函式 ---
async function addTag(tagString) {
    return withStorageLock(async () => {
        try {
            const cleanTag = typeof tagString === 'string' ? tagString.trim() : '';
            if (!cleanTag) {
                return { success: false, error: 'Invalid tag' };
            }
            const data = await browser.storage.local.get({ [SAVED_TAGS_KEY]: [] });
            const savedTags = data[SAVED_TAGS_KEY];

            if (!savedTags.some(t => t.original === cleanTag)) {
                savedTags.push({ original: cleanTag, display: cleanTag });
                await browser.storage.local.set({ [SAVED_TAGS_KEY]: savedTags });
                console.log(`[BG] 已儲存標籤: ${cleanTag}`);
            } else {
                console.log(`[BG] 標籤 ${cleanTag} 已存在，無需儲存。`);
            }
            return { success: true };
        } catch (error) {
            console.error('[BG] 儲存標籤時發生錯誤:', error);
            return { success: false };
        }
    });
}

// --- 訊息監聽器 ---
browser.runtime.onMessage.addListener(async (message, sender) => {
    try {
    const type = message?.type || message?.action;
    const { galleryId } = message || {};

    const requiresGalleryId = new Set([
        'get_gallery_data',
        'set_gallery_metadata',
        'check_indexed_pages',
        'set_page_links',
        'get_all_links',
        'get_specific_page_links',
        'cache_image',
        'clear_gallery_cache',
    ]);

    const mutatesGalleryCache = new Set([
        'set_gallery_metadata',
        'set_page_links',
        'cache_image',
    ]);

    const privilegedOnlyTypes = new Set([
        'clear_history',
        'delete_history_item',
        'clear_saved_tags',
        'batch_update_tags',
        'batch_update_uploaders',
        'batch_update_blocked_tags',
        'batch_update_reading_progress',
        'batch_update_saved_galleries',
        'batch_update_search_presets',
        'update_saved_gallery_meta',
        'remove_saved_gallery',
    ]);

    if (privilegedOnlyTypes.has(type) && !isPrivilegedExtensionSender(sender)) {
        console.warn(`[BG] 拒絕非擴充功能特權頁面執行管理訊息: ${type}`);
        return { success: false, error: 'Forbidden sender' };
    }

    if (requiresGalleryId.has(type) && !galleryId) {
        console.warn(`[BG] 缺少 galleryId，無法處理訊息類型: ${type}`);
        return { success: false, error: 'Missing galleryId' };
    }

    if (mutatesGalleryCache.has(type) && galleryId && !galleryCache.has(galleryId)) {
        cleanupGalleryCache();
        galleryCache.set(galleryId, {
            pages: new Map(),
            preloadedPages: new Map(),
            totalPages: null,
            totalImages: null,
            lastAccess: Date.now(),
        });
    }
    const galleryData = requiresGalleryId.has(type) ? galleryCache.get(galleryId) : null;
    if (galleryData) {
        galleryData.lastAccess = Date.now();
    }

    switch (type) {
         case 'get_gallery_data':
            if (!galleryData) return null;
            return {
                pages: Object.fromEntries(galleryData.pages),
                preloadedPages: Object.fromEntries(galleryData.preloadedPages),
                totalPages: galleryData.totalPages,
                totalImages: galleryData.totalImages,
            };

        case 'set_gallery_metadata':
            if (!galleryData) return { success: false, error: 'Gallery cache missing' };
            galleryData.totalPages = message.totalPages;
            galleryData.totalImages = message.totalImages;
            return { success: true };

        case 'check_indexed_pages': {
            const pagesToCheck = Array.isArray(message.pagesToCheck) ? message.pagesToCheck : [];
            if (!galleryData) return { missingPages: pagesToCheck };
            const indexedPages = Array.from(galleryData.pages.keys());
            const missingPages = pagesToCheck.filter(p => !indexedPages.includes(p));
            return { missingPages };
        }

        case 'set_page_links':
            if (!galleryData || !Array.isArray(message.links)) return { success: false, error: 'Invalid page links payload' };
            galleryData.pages.set(message.pageIndex, message.links);
            return { success: true };
        
        case 'get_all_links': {
            if (!galleryData) return { masterList: [], preloadedPages: {} };
            let allLinks = [];
            const sortedPageKeys = Array.from(galleryData.pages.keys()).sort((a, b) => a - b);
            for (const pageIndex of sortedPageKeys) {
                const links = galleryData.pages.get(pageIndex);
                if (Array.isArray(links)) {
                    allLinks.push(...links);
                }
            }
            return {
                masterList: allLinks,
                preloadedPages: Object.fromEntries(galleryData.preloadedPages)
            };
        }

        case 'get_specific_page_links': {
            if (galleryData && galleryData.pages.has(message.pageIndex)) {
                return { links: galleryData.pages.get(message.pageIndex) };
            }
            return { links: null };
        }

        case 'cache_image':
            await handleCacheImage(message);
            return { success: true };
        
        case 'clear_gallery_cache':
            if (galleryCache.has(galleryId)) {
                galleryCache.delete(galleryId);
                console.log(`[BG] 已清除圖庫 ${galleryId} 的快取。`);
            }
            return { success: true };
        
        case 'clear_all_cache':
            const count = galleryCache.size;
            galleryCache.clear();
            console.log(`[BG] 已手動清除所有快取，共 ${count} 個圖庫。`);
            return { success: true, clearedCount: count };
        
        case 'add_to_history':
            return await addToHistory(message.item);

        case 'update_reading_progress':
            return await updateReadingProgress(message.progress || message);

        case 'get_reading_progress': {
            const data = await browser.storage.local.get({ [READING_PROGRESS_KEY]: {} });
            const progressMap = data[READING_PROGRESS_KEY] || {};
            if (message.targetGalleryId) {
                return { progress: progressMap[message.targetGalleryId] || null };
            }
            return { progressMap };
        }

        case 'batch_update_reading_progress': {
            const incoming = message.progressMapToMerge || message.progressMap || {};
            return await batchUpdateReadingProgress(incoming);
        }

        case 'get_history':
            return await getHistory();

        case 'clear_history':
            return await clearHistory();
            
        case 'delete_history_item':
            return await deleteHistoryItem(message.url);

        case 'get_saved_galleries':
            return await getSavedGalleries();

        case 'toggle_saved_gallery':
            return await toggleSavedGallery(message.item);

        case 'remove_saved_gallery':
            return await removeSavedGallery(message.galleryId, message.url);

        case 'batch_update_saved_galleries':
            return await batchUpdateSavedGalleries(message.galleriesToMerge);

        case 'update_saved_gallery_meta':
            return await updateSavedGalleryMeta(message.galleryId, message.url, message.category, message.note);

        case 'get_search_presets':
            return await getSearchPresets();

        case 'save_search_preset':
            return await saveSearchPreset(message.name, message.query);

        case 'delete_search_preset':
            return await deleteSearchPreset(message.presetId);

        case 'batch_update_search_presets':
            return await batchUpdateSearchPresets(message.presetsToMerge);

        case 'add_saved_tag':
            return await addTag(message.tag);

        case 'get_saved_tags': {
            const tagsData = await browser.storage.local.get({ [SAVED_TAGS_KEY]: [] });
            return { tags: tagsData[SAVED_TAGS_KEY] };
        }
        case 'delete_saved_tag': {
            return await withStorageLock(async () => {
                const tagData = await browser.storage.local.get({ [SAVED_TAGS_KEY]: [] });
                const tags = tagData[SAVED_TAGS_KEY];
                const newTags = tags.filter(t => t.original !== message.tagOriginal);
                await browser.storage.local.set({ [SAVED_TAGS_KEY]: newTags });
                return { success: true };
            });
        }
        case 'update_saved_tag': {
            if (!message.tag || typeof message.tag.original !== 'string') {
                return { success: false, error: 'Invalid tag payload' };
            }
            const { original, display } = message.tag;
            return await withStorageLock(async () => {
                const tagData = await browser.storage.local.get({ [SAVED_TAGS_KEY]: [] });
                const tags = tagData[SAVED_TAGS_KEY];
                const tagIndex = tags.findIndex(t => t.original === original);
                if (tagIndex > -1) {
                    tags[tagIndex].display = typeof display === 'string' ? display : original;
                    await browser.storage.local.set({ [SAVED_TAGS_KEY]: tags });
                    return { success: true };
                }
                return { success: false, error: 'Tag not found' };
            });
        }
        case 'batch_update_tags': {
            const tagsToAdd = Array.isArray(message.tagsToAdd) ? message.tagsToAdd : [];
            const tagsToUpdate = Array.isArray(message.tagsToUpdate) ? message.tagsToUpdate : [];
            return await withStorageLock(async () => {
                const data = await browser.storage.local.get({ [SAVED_TAGS_KEY]: [] });
                const savedTags = data[SAVED_TAGS_KEY];
                const savedTagsMap = new Map(savedTags.map(t => [t.original, t]));

                // 應用更新
                for (const tag of tagsToUpdate) {
                    if (tag && typeof tag.original === 'string' && savedTagsMap.has(tag.original)) {
                        savedTagsMap.get(tag.original).display = typeof tag.display === 'string' ? tag.display : tag.original;
                    }
                }

                // 應用新增
                for (const tag of tagsToAdd) {
                    if (tag && typeof tag.original === 'string' && tag.original.trim() && !savedTagsMap.has(tag.original)) {
                        savedTagsMap.set(tag.original, {
                            original: tag.original,
                            display: typeof tag.display === 'string' ? tag.display : tag.original
                        });
                    }
                }

                // 將 map 轉回陣列並儲存
                const newTagsArray = Array.from(savedTagsMap.values());
                await browser.storage.local.set({ [SAVED_TAGS_KEY]: newTagsArray });
                console.log(`[BG] 批次更新完成。新增: ${tagsToAdd.length}, 更新: ${tagsToUpdate.length}.`);
                return { success: true };
            });
        }
        case 'clear_saved_tags': {
            return await withStorageLock(async () => {
                await browser.storage.local.remove(SAVED_TAGS_KEY);
                return { success: true };
            });
        }
        case 'get_i18n_messages': {
            await ensureLocaleCachesLoaded();
            const messages = {};
            if (message.keys === 'all' || !message.keys) {
                const allKeys = new Set([
                    ...Object.keys(fallbackMessageCache || {}),
                    ...Object.keys(messageCache || {})
                ]);
                for (const key of allKeys) {
                    messages[key] = messageCache?.[key]?.message || fallbackMessageCache?.[key]?.message || key;
                }
                return { messages };
            }
            if (Array.isArray(message.keys)) {
                for (const key of message.keys) {
                    if (typeof key === 'string') {
                        messages[key] = messageCache?.[key]?.message || fallbackMessageCache?.[key]?.message || key;
                    }
                }
            }
            return { messages };
        }
        case 'get_blocked_uploaders': {
            const data = await browser.storage.local.get({ [BLOCKED_UPLOADERS_KEY]: [] });
            return { uploaders: data[BLOCKED_UPLOADERS_KEY] };
        }
        case 'add_blocked_uploader': {
            const cleanUploader = typeof message.uploader === 'string' ? message.uploader.trim() : '';
            if (!cleanUploader) return { success: false, error: 'Invalid uploader' };
            return await withStorageLock(async () => {
                const data = await browser.storage.local.get({ [BLOCKED_UPLOADERS_KEY]: [] });
                const blockedUploaders = data[BLOCKED_UPLOADERS_KEY];
                if (!blockedUploaders.includes(cleanUploader)) {
                    blockedUploaders.push(cleanUploader);
                    await browser.storage.local.set({ [BLOCKED_UPLOADERS_KEY]: blockedUploaders });
                }
                return { success: true };
            });
        }
        case 'remove_blocked_uploader': {
            return await withStorageLock(async () => {
                const data = await browser.storage.local.get({ [BLOCKED_UPLOADERS_KEY]: [] });
                let blockedUploaders = data[BLOCKED_UPLOADERS_KEY];
                blockedUploaders = blockedUploaders.filter(u => u !== message.uploader);
                await browser.storage.local.set({ [BLOCKED_UPLOADERS_KEY]: blockedUploaders });
                return { success: true };
            });
        }
        case 'batch_update_uploaders': {
            const uploadersToAdd = Array.isArray(message.uploadersToAdd) ? message.uploadersToAdd : [];
            return await withStorageLock(async () => {
                const data = await browser.storage.local.get({ [BLOCKED_UPLOADERS_KEY]: [] });
                const blockedUploaders = data[BLOCKED_UPLOADERS_KEY];
                let changed = false;
                for (const rawUploader of uploadersToAdd) {
                    const uploader = typeof rawUploader === 'string' ? rawUploader.trim() : '';
                    if (uploader && !blockedUploaders.includes(uploader)) {
                        blockedUploaders.push(uploader);
                        changed = true;
                    }
                }
                if (changed) {
                    await browser.storage.local.set({ [BLOCKED_UPLOADERS_KEY]: blockedUploaders });
                }
                return { success: true };
            });
        }
        case 'get_blocked_tags': {
            const data = await browser.storage.local.get({ [BLOCKED_TAGS_KEY]: [] });
            return { blockedTags: data[BLOCKED_TAGS_KEY] };
        }
        case 'add_blocked_tag': {
            const cleanBlockedTag = typeof message.tag === 'string' ? message.tag.trim() : '';
            if (!cleanBlockedTag) return { success: false, error: 'Invalid blocked tag' };
            return await withStorageLock(async () => {
                const data = await browser.storage.local.get({ [BLOCKED_TAGS_KEY]: [] });
                const blockedTags = data[BLOCKED_TAGS_KEY];
                if (!blockedTags.includes(cleanBlockedTag)) {
                    blockedTags.push(cleanBlockedTag);
                    await browser.storage.local.set({ [BLOCKED_TAGS_KEY]: blockedTags });
                }
                return { success: true };
            });
        }
        case 'remove_blocked_tag': {
            return await withStorageLock(async () => {
                const data = await browser.storage.local.get({ [BLOCKED_TAGS_KEY]: [] });
                let blockedTags = data[BLOCKED_TAGS_KEY];
                blockedTags = blockedTags.filter(t => t !== message.tag);
                await browser.storage.local.set({ [BLOCKED_TAGS_KEY]: blockedTags });
                return { success: true };
            });
        }
        case 'batch_update_blocked_tags': {
            const rawTags = Array.isArray(message.tagsToAdd) ? message.tagsToAdd : [];
            return await withStorageLock(async () => {
                const data = await browser.storage.local.get({ [BLOCKED_TAGS_KEY]: [] });
                const blockedTags = data[BLOCKED_TAGS_KEY];
                let changed = false;
                for (const rawTag of rawTags) {
                    const cleanTag = typeof rawTag === 'string' ? rawTag.trim() : '';
                    if (cleanTag && !blockedTags.includes(cleanTag)) {
                        blockedTags.push(cleanTag);
                        changed = true;
                    }
                }
                if (changed) {
                    await browser.storage.local.set({ [BLOCKED_TAGS_KEY]: blockedTags });
                }
                return { success: true };
            });
        }
        case 'sync_auth_cookies': {
            const targetStoreId = message.storeId || sender?.tab?.cookieStoreId;
            const authStatus = await syncEhAuthCookiesToExh(targetStoreId);
            return { success: true, ...authStatus };
        }
        default:
            return { success: false, error: `Unknown message type: ${type}` };
    }
    } catch (error) {
        console.error(`[BG] 處理訊息時發生未預期錯誤 (${message?.type || message?.action}):`, error);
        return { success: false, error: error?.message || 'Internal error' };
    }
});
