/**
 * 網格／列表快速預覽抽屜模組 (Quick Peek Drawer)
 * - 於原生列表 (.itg) 與網格視圖 (.exh-grid-item) 提供一鍵快速預覽按鈕。
 * - 單次請求抓取畫廊首頁（含工作階段快取），於右側輕量抽屜呈現前 20 張縮圖（相容一般 img、.gdtm 與 Flexbox .gt100/.gt200 Sprite）、
 *   上傳者、頁數與完整分類標籤。
 * - 支援於抽屜內快速收藏／取消收藏畫廊、封鎖／解除封鎖上傳者、快速收藏／封鎖個別標籤，以及點擊任一縮圖直達該頁閱讀。
 */
import {
    fetchAndParsePage,
    parseImageUrlFromStyle,
    getI18nMessages,
    sanitizeSafeGalleryUrl,
    extractGalleryIdFromUrl,
} from './utils.js';
import { sanitizeThumbnailUrl } from '../shared/url_validator.js';
import { formatTranslatedTagDisplayValue, getTagColorType } from '../shared/tag_utils.js';
import { openTorrentArchiverHelperModal } from './torrent_archiver_helper.js';

const DRAWER_BACKDROP_ID = 'exh-quick-peek-backdrop';
const DRAWER_PANEL_ID = 'exh-quick-peek-drawer';
const DRAWER_STYLE_ID = 'exh-quick-peek-style';
const MAX_PEEK_THUMBS = 20;
const MAX_PEEK_CACHE_SIZE = 30;

const peekCache = new Map();
let peekGenerationId = 0;
let activePeekAbortController = null;
let hasBoundEscListener = false;
let hasInitializedListPeek = false;

/**
 * 注入快速預覽抽屜與列表預覽按鈕的 CSS 樣式
 */
function ensureQuickPeekStyles() {
    if (document.getElementById(DRAWER_STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = DRAWER_STYLE_ID;
    style.textContent = `
        .exh-list-peek-btn {
            display: inline-flex;
            align-items: center;
            gap: 3px;
            margin-left: 6px;
            padding: 1px 6px;
            font-size: 11px;
            line-height: 1.4;
            border-radius: 4px;
            border: 1px solid rgba(96, 165, 250, 0.45);
            background: rgba(37, 99, 235, 0.16);
            color: #93c5fd;
            cursor: pointer;
            vertical-align: middle;
            transition: background-color 0.15s ease, color 0.15s ease;
        }
        .exh-list-peek-btn:hover {
            background: rgba(37, 99, 235, 0.35);
            color: #fff;
        }
        #${DRAWER_BACKDROP_ID} {
            position: fixed;
            inset: 0;
            background: rgba(0, 0, 0, 0.55);
            z-index: 10030;
            display: flex;
            justify-content: flex-end;
        }
        #${DRAWER_PANEL_ID} {
            width: min(560px, 92vw);
            height: 100vh;
            background: #1e2026;
            color: #e5e7eb;
            border-left: 1px solid #374151;
            box-shadow: -8px 0 28px rgba(0, 0, 0, 0.6);
            display: flex;
            flex-direction: column;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            font-size: 13px;
            box-sizing: border-box;
            overflow: hidden;
        }
        .exh-peek-header {
            padding: 14px 16px;
            border-bottom: 1px solid #374151;
            background: #17191e;
            display: flex;
            align-items: flex-start;
            justify-content: space-between;
            gap: 10px;
        }
        .exh-peek-title-wrap {
            flex: 1;
            min-width: 0;
        }
        .exh-peek-title {
            font-size: 15px;
            font-weight: 700;
            color: #f9fafb;
            line-height: 1.35;
            margin: 0 0 4px;
            word-break: break-word;
        }
        .exh-peek-subtitle {
            font-size: 12px;
            color: #9ca3af;
            line-height: 1.3;
            word-break: break-word;
        }
        #exh-quick-peek-close-btn {
            background: rgba(255, 255, 255, 0.08);
            color: #d1d5db;
            border: 1px solid #4b5563;
            border-radius: 6px;
            width: 30px;
            height: 30px;
            font-size: 18px;
            line-height: 1;
            cursor: pointer;
            flex-shrink: 0;
        }
        #exh-quick-peek-close-btn:hover {
            background: rgba(239, 68, 68, 0.25);
            color: #fff;
            border-color: #ef4444;
        }
        .exh-peek-body {
            flex: 1;
            overflow-y: auto;
            padding: 14px 16px 24px;
            display: flex;
            flex-direction: column;
            gap: 14px;
        }
        .exh-peek-meta-bar {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            gap: 8px;
        }
        .exh-peek-badge {
            background: #2b2f3a;
            border: 1px solid #4b5563;
            color: #e5e7eb;
            border-radius: 5px;
            padding: 2px 8px;
            font-size: 12px;
            font-weight: 600;
        }
        .exh-peek-actions-bar {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            gap: 8px;
        }
        .exh-peek-btn {
            display: inline-flex;
            align-items: center;
            gap: 4px;
            padding: 5px 10px;
            border-radius: 6px;
            font-size: 12px;
            font-weight: 600;
            text-decoration: none !important;
            cursor: pointer;
            border: 1px solid #4b5563;
            background: #2b2f3a;
            color: #e5e7eb;
            transition: background-color 0.15s ease, border-color 0.15s ease;
        }
        .exh-peek-btn:hover {
            background: #374151;
            color: #fff;
        }
        .exh-peek-btn.is-primary {
            background: #2563eb;
            border-color: #3b82f6;
            color: #fff;
        }
        .exh-peek-btn.is-primary:hover {
            background: #1d4ed8;
        }
        .exh-peek-btn.is-fav-active {
            background: rgba(255, 215, 0, 0.18);
            border-color: #ffd700;
            color: #ffd700;
        }
        .exh-peek-btn.is-block-active {
            background: rgba(239, 68, 68, 0.25);
            border-color: #ef4444;
            color: #fca5a5;
        }
        .exh-peek-section-title {
            font-size: 12px;
            font-weight: 700;
            color: #9ca3af;
            text-transform: uppercase;
            letter-spacing: 0.03em;
            margin-bottom: 6px;
            border-bottom: 1px solid #2e333d;
            padding-bottom: 4px;
        }
        .exh-peek-tags-list {
            display: flex;
            flex-direction: column;
            gap: 6px;
        }
        .exh-peek-tag-ns-row {
            display: flex;
            align-items: flex-start;
            gap: 8px;
        }
        .exh-peek-tag-ns-label {
            min-width: 72px;
            font-size: 11px;
            font-weight: 700;
            color: #9ca3af;
            padding-top: 3px;
            text-align: right;
            flex-shrink: 0;
        }
        .exh-peek-tag-chips {
            display: flex;
            flex-wrap: wrap;
            gap: 5px;
            flex: 1;
        }
        .exh-peek-tag-chip {
            display: inline-flex;
            align-items: center;
            gap: 4px;
            padding: 2px 7px;
            border-radius: 4px;
            font-size: 11px;
            background: #2d323e;
            border: 1px solid #4b5563;
            color: #e5e7eb;
        }
        .exh-peek-tag-chip.is-saved {
            border-color: #ffd700;
            background: rgba(92, 75, 27, 0.65);
            color: #fff8dc;
        }
        .exh-peek-tag-chip.is-blocked {
            border-color: #ef4444;
            background: rgba(127, 29, 29, 0.55);
            color: #fecaca;
        }
        .exh-peek-tag-mini-btn {
            background: rgba(0, 0, 0, 0.35);
            color: #cbd5e1;
            border: 1px solid rgba(255, 255, 255, 0.2);
            border-radius: 3px;
            padding: 0 3px;
            font-size: 10px;
            line-height: 14px;
            cursor: pointer;
        }
        .exh-peek-tag-mini-btn:hover {
            background: rgba(255, 255, 255, 0.2);
            color: #fff;
        }
        .exh-peek-thumbs-grid {
            display: grid;
            grid-template-columns: repeat(auto-fill, minmax(110px, 1fr));
            gap: 10px;
        }
        .exh-peek-thumb-link {
            position: relative;
            display: flex;
            align-items: center;
            justify-content: center;
            aspect-ratio: 3 / 4;
            background: #121317;
            border: 1px solid #374151;
            border-radius: 6px;
            overflow: hidden;
            text-decoration: none !important;
            transition: transform 0.15s ease, border-color 0.15s ease;
        }
        .exh-peek-thumb-link:hover {
            transform: translateY(-2px);
            border-color: #60a5fa;
        }
        .exh-peek-thumb-link img {
            width: 100%;
            height: 100%;
            object-fit: cover;
            display: block;
        }
        .exh-peek-thumb-sprite {
            background-repeat: no-repeat;
            flex-shrink: 0;
        }
        .exh-peek-thumb-page {
            position: absolute;
            right: 5px;
            bottom: 5px;
            background: rgba(15, 17, 21, 0.85);
            color: #f3f4f6;
            font-size: 10px;
            font-weight: 700;
            padding: 1px 5px;
            border-radius: 4px;
            pointer-events: none;
        }
        .exh-peek-status-msg {
            padding: 36px 16px;
            text-align: center;
            color: #9ca3af;
            font-size: 14px;
        }
    `;
    document.head.appendChild(style);
}

/**
 * 檢查圖片網址是否為空白或網站原生 1x1 透明佔位圖 blank.gif
 * @param {string} url - 圖片網址
 * @returns {boolean}
 */
function isBlankPlaceholder(url) {
    return !url || /\/blank\.gif(?:[?#]|$)/i.test(url);
}

/**
 * 從畫廊首頁 Document 擷取快速預覽所需的所有欄位（標題、上傳者、頁數、封面、前 20 張縮圖與完整標籤）
 * @param {Document} doc - 畫廊首頁 Document
 * @param {string} galleryUrl - 安全畫廊網址
 * @returns {object}
 */
export function extractQuickPeekDataFromDoc(doc, galleryUrl) {
    const galleryId = extractGalleryIdFromUrl(galleryUrl) || '';
    const title = (doc.querySelector('#gn')?.textContent || doc.title || '').trim();
    const altTitle = (doc.querySelector('#gj')?.textContent || '').trim();
    const uploader = (doc.querySelector('#gdn a[href*="/uploader/"], #gdn a')?.textContent || '').trim();
    const category = (doc.querySelector('#gdc .cn, #gdc .cs')?.textContent || '').trim();

    let totalPages = 0;
    for (const td of doc.querySelectorAll('#gdd td.gdt2')) {
        const m = td.textContent.match(/([\d,]+)\s*pages/i);
        if (m) {
            totalPages = parseInt(m[1].replace(/,/g, ''), 10) || 0;
            break;
        }
    }
    if (!totalPages) {
        const gpcMatch = (doc.querySelector('p.gpc')?.textContent || '').match(/of\s+([\d,]+)/i);
        if (gpcMatch) {
            totalPages = parseInt(gpcMatch[1].replace(/,/g, ''), 10) || 0;
        }
    }

    // 解析封面縮圖（供快速收藏使用）
    let coverThumb = '';
    const gd1Bg = doc.querySelector('#gd1 div[style*="background"]');
    if (gd1Bg) {
        coverThumb = sanitizeThumbnailUrl(parseImageUrlFromStyle(gd1Bg.style.backgroundImage) || '');
    }
    if (!coverThumb) {
        const gd1Img = doc.querySelector('#gd1 img[src]');
        if (gd1Img && !isBlankPlaceholder(gd1Img.getAttribute('src'))) {
            coverThumb = sanitizeThumbnailUrl(new URL(gd1Img.getAttribute('src'), galleryUrl).href);
        }
    }

    // 解析完整標籤（依命名空間分組）
    const tagGroups = [];
    const nsMap = new Map();
    doc.querySelectorAll('#taglist a[id^="ta_"]').forEach(a => {
        const onclickAttr = a.getAttribute('onclick') || '';
        const match = onclickAttr.match(/'((?:\\.|[^'\\])*)'/);
        let fullTag = match?.[1]
            ? match[1].replace(/\\'/g, "'").replace(/\\\\/g, '\\')
            : '';
        if (!fullTag) {
            const td = a.closest('div[id^="td_"]');
            if (td?.id) {
                fullTag = td.id.slice(3).replace(/_/g, ' ');
            }
        }
        fullTag = fullTag.trim();
        if (!fullTag) return;

        const colonIdx = fullTag.indexOf(':');
        const ns = colonIdx > -1 ? fullTag.slice(0, colonIdx).trim() : 'other';
        const val = colonIdx > -1 ? fullTag.slice(colonIdx + 1).trim() : fullTag;
        if (!nsMap.has(ns)) {
            const arr = [];
            nsMap.set(ns, arr);
            tagGroups.push({ namespace: ns, tags: arr });
        }
        const list = nsMap.get(ns);
        if (!list.some(t => t.original === fullTag)) {
            list.push({ original: fullTag, value: val });
        }
    });

    const languageTag = nsMap.get('language')?.[0]?.value || null;

    // 解析前 MAX_PEEK_THUMBS 張縮圖（支援一般 <img>、舊版 .gdtm CSS Sprite 與新版 Flexbox #gdt.gt100/.gt200 CSS Sprite）
    const thumbnails = [];
    const readerAnchors = Array.from(doc.querySelectorAll('#gdt a[href*="/s/"]')).slice(0, MAX_PEEK_THUMBS);
    readerAnchors.forEach((anchor, idx) => {
        const rawHref = anchor.getAttribute('href') || '';
        let resolvedReaderUrl = '';
        try {
            resolvedReaderUrl = sanitizeSafeGalleryUrl(new URL(rawHref, galleryUrl).href);
        } catch (_) {}
        if (!resolvedReaderUrl) return;

        const pageMatch = resolvedReaderUrl.match(/-(\d+)(?:[/?#]|$)/);
        const pageNum = pageMatch ? parseInt(pageMatch[1], 10) : idx + 1;

        let imgSrc = '';
        let spriteBgPosition = '';
        let spriteW = 0;
        let spriteH = 0;

        const imgEl = anchor.querySelector('img[src]');
        if (imgEl && !isBlankPlaceholder(imgEl.getAttribute('src'))) {
            try {
                imgSrc = sanitizeThumbnailUrl(new URL(imgEl.getAttribute('src'), galleryUrl).href);
            } catch (_) {}
        }

        if (!imgSrc) {
            const styledEl =
                anchor.querySelector('div[style*="background"]') ||
                anchor.closest('div[style*="background"]') ||
                (anchor.getAttribute('style')?.includes('background') ? anchor : null);
            if (styledEl) {
                const styleAttr = styledEl.getAttribute('style') || '';
                const rawBgUrl = parseImageUrlFromStyle(styledEl.style?.backgroundImage || styleAttr) || '';
                if (rawBgUrl && !isBlankPlaceholder(rawBgUrl)) {
                    try {
                        imgSrc = sanitizeThumbnailUrl(new URL(rawBgUrl, galleryUrl).href);
                    } catch (_) {}
                }
                const posMatch = styleAttr.match(/background(?:-position)?\s*:[^;]*?(-?\d+(?:px)?\s+-?\d+(?:px)?)/i);
                if (posMatch) {
                    spriteBgPosition = posMatch[1].trim();
                }
                const wMatch = styleAttr.match(/(?:^|;)\s*width\s*:\s*(\d+)px/i);
                const hMatch = styleAttr.match(/(?:^|;)\s*height\s*:\s*(\d+)px/i);
                spriteW = wMatch ? parseInt(wMatch[1], 10) : 0;
                spriteH = hMatch ? parseInt(hMatch[1], 10) : 0;
            }
        }

        if (!coverThumb && imgSrc) {
            coverThumb = imgSrc;
        }

        thumbnails.push({
            pageNum,
            readerUrl: resolvedReaderUrl,
            imgSrc,
            spriteBgPosition,
            spriteW,
            spriteH,
        });
    });

    return {
        galleryId,
        galleryUrl,
        title,
        altTitle,
        uploader,
        category,
        language: languageTag,
        totalPages: totalPages || thumbnails.length,
        coverThumb,
        tagGroups,
        thumbnails,
    };
}

/**
 * 處理按下 Escape 關閉快速預覽抽屜
 * @param {KeyboardEvent} event - 鍵盤事件
 */
function handleDrawerKeyDown(event) {
    if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeQuickPeekDrawer();
    }
}

/**
 * 關閉並移除快速預覽抽屜，同時中止未完成的請求與清除鍵盤監聽器
 */
export function closeQuickPeekDrawer() {
    peekGenerationId += 1;
    if (activePeekAbortController) {
        activePeekAbortController.abort();
        activePeekAbortController = null;
    }
    if (hasBoundEscListener) {
        document.removeEventListener('keydown', handleDrawerKeyDown, true);
        hasBoundEscListener = false;
    }
    const backdrop = document.getElementById(DRAWER_BACKDROP_ID);
    if (backdrop) backdrop.remove();
}

/**
 * 將預覽資料渲染至抽屜主體並綁定快速收藏、封鎖與縮圖直達閱讀互動
 * @param {HTMLElement} drawer - 抽屜面板容器
 * @param {ReturnType<typeof extractQuickPeekDataFromDoc>} data - 畫廊預覽資料
 * @param {Record<string, string>} i18n - 多語系字串表
 */
async function renderQuickPeekContent(drawer, data, i18n) {
    const [savedGalleriesRes, blockedUploadersRes, savedTagsRes, blockedTagsRes] = await Promise.all([
        browser.runtime.sendMessage({ type: 'get_saved_galleries' }).catch(() => ({ galleries: [] })),
        browser.runtime.sendMessage({ type: 'get_blocked_uploaders' }).catch(() => ({ uploaders: [] })),
        browser.runtime.sendMessage({ type: 'get_saved_tags' }).catch(() => ({ tags: [] })),
        browser.runtime.sendMessage({ type: 'get_blocked_tags' }).catch(() => ({ blockedTags: [] })),
    ]);

    if (!drawer.isConnected) return;

    const titleEl = drawer.querySelector('.exh-peek-title');
    const subTitleEl = drawer.querySelector('.exh-peek-subtitle');
    if (titleEl) titleEl.textContent = data.title || `Gallery #${data.galleryId}`;
    if (subTitleEl) {
        subTitleEl.textContent = data.altTitle && data.altTitle !== data.title ? data.altTitle : '';
        subTitleEl.style.display = subTitleEl.textContent ? 'block' : 'none';
    }

    const body = drawer.querySelector('.exh-peek-body');
    if (!body) return;
    while (body.firstChild) body.removeChild(body.firstChild);

    // 1. 資訊徽章列（分類、頁數、上傳者 + 快速封鎖按鈕）
    const metaBar = document.createElement('div');
    metaBar.className = 'exh-peek-meta-bar';

    if (data.category) {
        const catBadge = document.createElement('span');
        catBadge.className = 'exh-peek-badge';
        catBadge.textContent = data.category;
        metaBar.appendChild(catBadge);
    }

    if (data.totalPages > 0) {
        const pagesBadge = document.createElement('span');
        pagesBadge.className = 'exh-peek-badge';
        pagesBadge.id = 'exh-peek-pages-badge';
        pagesBadge.textContent = (i18n.quickPeekPagesCount || '{count} 頁').replace('{count}', String(data.totalPages));
        metaBar.appendChild(pagesBadge);
    }

    const blockedUploaderSet = new Set(blockedUploadersRes?.uploaders || []);
    if (data.uploader) {
        const uploaderBadge = document.createElement('span');
        uploaderBadge.className = 'exh-peek-badge';
        uploaderBadge.id = 'exh-peek-uploader-badge';
        uploaderBadge.textContent = `${i18n.quickPeekUploaderLabel || '上傳者：'}${data.uploader}`;
        metaBar.appendChild(uploaderBadge);

        const blockUploaderBtn = document.createElement('button');
        blockUploaderBtn.type = 'button';
        blockUploaderBtn.id = 'exh-peek-block-uploader-btn';
        blockUploaderBtn.className = 'exh-peek-btn';
        const syncUploaderBtn = (isBlocked) => {
            blockUploaderBtn.textContent = isBlocked
                ? (i18n.uploaderBlockedBtn || '✓ 已封鎖')
                : (i18n.uploaderBlockBtn || '🚫 封鎖');
            blockUploaderBtn.classList.toggle('is-block-active', isBlocked);
            blockUploaderBtn.title = isBlocked
                ? (i18n.uploaderUnblockBtnTitle || '點擊解除封鎖此上傳者')
                : (i18n.uploaderBlockBtnTitle || '點擊封鎖此上傳者的所有畫廊');
        };
        syncUploaderBtn(blockedUploaderSet.has(data.uploader));
        blockUploaderBtn.addEventListener('click', async () => {
            const currentlyBlocked = blockedUploaderSet.has(data.uploader);
            if (currentlyBlocked) {
                const res = await browser.runtime.sendMessage({
                    type: 'remove_blocked_uploader',
                    uploader: data.uploader,
                }).catch(() => null);
                if (res?.success !== false) {
                    blockedUploaderSet.delete(data.uploader);
                    syncUploaderBtn(false);
                }
            } else {
                const res = await browser.runtime.sendMessage({
                    type: 'add_blocked_uploader',
                    uploader: data.uploader,
                }).catch(() => null);
                if (res?.success !== false) {
                    blockedUploaderSet.add(data.uploader);
                    syncUploaderBtn(true);
                }
            }
        });
        metaBar.appendChild(blockUploaderBtn);
    }
    body.appendChild(metaBar);

    // 2. 快捷操作列（從第 1 頁閱讀、開啟完整畫廊、收藏畫廊）
    const actionsBar = document.createElement('div');
    actionsBar.className = 'exh-peek-actions-bar';

    if (data.thumbnails.length > 0) {
        const firstReadLink = document.createElement('a');
        firstReadLink.id = 'exh-peek-read-first-btn';
        firstReadLink.className = 'exh-peek-btn is-primary';
        firstReadLink.href = data.thumbnails[0].readerUrl;
        firstReadLink.textContent = i18n.quickPeekStartReading || '▶ 從第 1 頁閱讀';
        actionsBar.appendChild(firstReadLink);
    }

    const openGalleryLink = document.createElement('a');
    openGalleryLink.id = 'exh-peek-open-gallery-btn';
    openGalleryLink.className = 'exh-peek-btn';
    openGalleryLink.href = data.galleryUrl;
    openGalleryLink.textContent = i18n.quickPeekOpenGallery || '開啟完整畫廊 ↗';
    actionsBar.appendChild(openGalleryLink);

    const savedGalleries = savedGalleriesRes?.galleries || [];
    let isFavGallery = savedGalleries.some(g =>
        (data.galleryId && String(g.galleryId) === String(data.galleryId)) ||
        (data.galleryUrl && g.url === data.galleryUrl)
    );
    const favGalleryBtn = document.createElement('button');
    favGalleryBtn.type = 'button';
    favGalleryBtn.id = 'exh-peek-fav-gallery-btn';
    favGalleryBtn.className = 'exh-peek-btn';
    const syncFavGalleryBtn = (fav) => {
        favGalleryBtn.textContent = fav
            ? (i18n.favGalleryAdded || '★ 已收藏')
            : (i18n.favGalleryAdd || '⭐ 收藏畫廊');
        favGalleryBtn.classList.toggle('is-fav-active', fav);
    };
    syncFavGalleryBtn(isFavGallery);
    favGalleryBtn.addEventListener('click', async () => {
        const res = await browser.runtime.sendMessage({
            type: 'toggle_saved_gallery',
            item: {
                galleryId: data.galleryId,
                url: data.galleryUrl,
                title: data.title,
                thumbnailSrc: data.coverThumb,
                language: data.language,
                totalPages: data.totalPages,
            },
        }).catch(() => null);
        if (res && typeof res.saved === 'boolean') {
            isFavGallery = res.saved;
            syncFavGalleryBtn(isFavGallery);
        }
    });
    actionsBar.appendChild(favGalleryBtn);

    const archBtn = document.createElement('button');
    archBtn.type = 'button';
    archBtn.id = 'exh-peek-archive-helper-btn';
    archBtn.className = 'exh-peek-btn';
    archBtn.textContent = i18n.archiveHelperBtn || '🧲 種子 / H@H';
    archBtn.title = i18n.archiveHelperBtnTitle || '開啟種子 (.torrent) 與 H@H 歸檔下載輔助面板';
    archBtn.addEventListener('click', () => {
        openTorrentArchiverHelperModal(data.galleryUrl);
    });
    actionsBar.appendChild(archBtn);
    body.appendChild(actionsBar);

    // 3. 縮圖預覽區（前 12-20 張縮圖，點擊直達該頁閱讀）
    if (data.thumbnails.length > 0) {
        const thumbsSection = document.createElement('div');
        const thumbsHeader = document.createElement('div');
        thumbsHeader.className = 'exh-peek-section-title';
        thumbsHeader.textContent = i18n.quickPeekThumbsHeader || '縮圖預覽（點擊直達該頁閱讀）';
        thumbsSection.appendChild(thumbsHeader);

        const thumbsGrid = document.createElement('div');
        thumbsGrid.className = 'exh-peek-thumbs-grid';

        data.thumbnails.forEach(thumb => {
            const link = document.createElement('a');
            link.className = 'exh-peek-thumb-link';
            link.href = thumb.readerUrl;
            link.dataset.page = String(thumb.pageNum);

            const hasNegativeSpriteOffset = /-\d+px/.test(thumb.spriteBgPosition);
            if (thumb.imgSrc && hasNegativeSpriteOffset && thumb.spriteW > 0 && thumb.spriteH > 0) {
                const spriteDiv = document.createElement('div');
                spriteDiv.className = 'exh-peek-thumb-sprite';
                spriteDiv.style.width = `${thumb.spriteW}px`;
                spriteDiv.style.height = `${thumb.spriteH}px`;
                spriteDiv.style.backgroundImage = `url("${thumb.imgSrc}")`;
                spriteDiv.style.backgroundPosition = thumb.spriteBgPosition;
                link.appendChild(spriteDiv);
            } else if (thumb.imgSrc) {
                const img = document.createElement('img');
                img.src = thumb.imgSrc;
                img.loading = 'lazy';
                img.alt = `P.${thumb.pageNum}`;
                link.appendChild(img);
            }

            const pageBadge = document.createElement('span');
            pageBadge.className = 'exh-peek-thumb-page';
            pageBadge.textContent = `#${thumb.pageNum}`;
            link.appendChild(pageBadge);
            thumbsGrid.appendChild(link);
        });

        thumbsSection.appendChild(thumbsGrid);
        body.appendChild(thumbsSection);
    }

    // 4. 完整標籤區（支援自訂翻譯顯示、快速收藏與快速封鎖）
    const tagsSection = document.createElement('div');
    const tagsHeader = document.createElement('div');
    tagsHeader.className = 'exh-peek-section-title';
    tagsHeader.textContent = i18n.quickPeekTagsHeader || '完整標籤';
    tagsSection.appendChild(tagsHeader);

    const savedTags = savedTagsRes?.tags || [];
    const savedTagSet = new Set();
    const translationMap = new Map();
    for (const t of savedTags) {
        if (t?.original) {
            savedTagSet.add(t.original);
            if (t.display && t.display !== t.original) {
                translationMap.set(t.original, t.display);
            }
        }
    }
    const blockedTagSet = new Set(blockedTagsRes?.blockedTags || []);

    if (data.tagGroups.length === 0) {
        const emptyTags = document.createElement('div');
        emptyTags.style.color = '#9ca3af';
        emptyTags.style.fontSize = '12px';
        emptyTags.textContent = i18n.quickPeekNoTags || '無標籤資訊';
        tagsSection.appendChild(emptyTags);
    } else {
        const tagsList = document.createElement('div');
        tagsList.className = 'exh-peek-tags-list';

        data.tagGroups.forEach(group => {
            const row = document.createElement('div');
            row.className = 'exh-peek-tag-ns-row';

            const nsLabel = document.createElement('div');
            nsLabel.className = 'exh-peek-tag-ns-label';
            nsLabel.textContent = `${group.namespace}:`;
            row.appendChild(nsLabel);

            const chipsWrap = document.createElement('div');
            chipsWrap.className = 'exh-peek-tag-chips';

            group.tags.forEach(tagObj => {
                const chip = document.createElement('span');
                const colorType = getTagColorType(tagObj.original);
                chip.className = `exh-peek-tag-chip exh-peek-tag--${colorType}`;
                chip.dataset.tag = tagObj.original;

                const labelSpan = document.createElement('span');
                const translated = translationMap.has(tagObj.original)
                    ? formatTranslatedTagDisplayValue(tagObj.original, translationMap.get(tagObj.original))
                    : tagObj.value;

                const favBtn = document.createElement('button');
                favBtn.type = 'button';
                favBtn.className = 'exh-peek-tag-mini-btn exh-peek-tag-fav-btn';

                const blockBtn = document.createElement('button');
                blockBtn.type = 'button';
                blockBtn.className = 'exh-peek-tag-mini-btn exh-peek-tag-block-btn';

                const syncChipVisuals = () => {
                    const isSaved = savedTagSet.has(tagObj.original);
                    const isBlocked = blockedTagSet.has(tagObj.original);
                    chip.classList.toggle('is-saved', isSaved);
                    chip.classList.toggle('is-blocked', isBlocked);
                    labelSpan.textContent = isSaved ? `★ ${translated}` : translated;
                    favBtn.textContent = isSaved ? '★' : '☆';
                    favBtn.title = isSaved
                        ? (i18n.tagQuickUnfavTitle || '取消收藏此標籤')
                        : (i18n.tagQuickFavTitle || '快速收藏此標籤');
                    blockBtn.textContent = isBlocked ? '✓🚫' : '🚫';
                    blockBtn.title = isBlocked
                        ? (i18n.tagQuickUnblockTitle || '解除封鎖此標籤')
                        : (i18n.tagQuickBlockTitle || '快速封鎖此標籤');
                };
                syncChipVisuals();

                favBtn.addEventListener('click', async (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (savedTagSet.has(tagObj.original)) {
                        const res = await browser.runtime.sendMessage({
                            type: 'delete_saved_tag',
                            tagOriginal: tagObj.original,
                        }).catch(() => null);
                        if (res?.success) savedTagSet.delete(tagObj.original);
                    } else {
                        const res = await browser.runtime.sendMessage({
                            type: 'add_saved_tag',
                            tag: tagObj.original,
                        }).catch(() => null);
                        if (res?.success) savedTagSet.add(tagObj.original);
                    }
                    syncChipVisuals();
                });

                blockBtn.addEventListener('click', async (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (blockedTagSet.has(tagObj.original)) {
                        const res = await browser.runtime.sendMessage({
                            type: 'remove_blocked_tag',
                            tag: tagObj.original,
                        }).catch(() => null);
                        if (res?.success) blockedTagSet.delete(tagObj.original);
                    } else {
                        const res = await browser.runtime.sendMessage({
                            type: 'add_blocked_tag',
                            tag: tagObj.original,
                        }).catch(() => null);
                        if (res?.success) blockedTagSet.add(tagObj.original);
                    }
                    syncChipVisuals();
                });

                chip.appendChild(labelSpan);
                chip.appendChild(favBtn);
                chip.appendChild(blockBtn);
                chipsWrap.appendChild(chip);
            });

            row.appendChild(chipsWrap);
            tagsList.appendChild(row);
        });
        tagsSection.appendChild(tagsList);
    }
    body.appendChild(tagsSection);
}

/**
 * 開啟指定畫廊網址的快速預覽抽屜（單次抓取畫廊首頁並寫入工作階段快取）
 * @param {string} rawGalleryUrl - 目標畫廊網址
 * @returns {Promise<boolean>}
 */
export async function openQuickPeekDrawer(rawGalleryUrl) {
    const safeUrl = sanitizeSafeGalleryUrl(rawGalleryUrl);
    if (!safeUrl) return false;

    const cleanUrlObj = new URL(safeUrl);
    cleanUrlObj.search = '';
    cleanUrlObj.hash = '';
    const targetGalleryUrl = cleanUrlObj.href;

    ensureQuickPeekStyles();
    const currentGen = ++peekGenerationId;
    if (activePeekAbortController) {
        activePeekAbortController.abort();
    }
    const abortController = new AbortController();
    activePeekAbortController = abortController;

    const i18n = await getI18nMessages([
        'quickPeekBtnLabel',
        'quickPeekLoading',
        'quickPeekLoadFailed',
        'quickPeekOpenGallery',
        'quickPeekStartReading',
        'quickPeekPagesCount',
        'quickPeekUploaderLabel',
        'quickPeekTagsHeader',
        'quickPeekThumbsHeader',
        'quickPeekNoTags',
        'quickPeekCloseTitle',
        'favGalleryAdd',
        'favGalleryAdded',
        'uploaderBlockBtn',
        'uploaderBlockedBtn',
        'uploaderBlockBtnTitle',
        'uploaderUnblockBtnTitle',
        'tagQuickFavTitle',
        'tagQuickUnfavTitle',
        'tagQuickBlockTitle',
        'tagQuickUnblockTitle',
        'archiveHelperBtn',
        'archiveHelperBtnTitle',
    ]);
    if (currentGen !== peekGenerationId) return false;

    let backdrop = document.getElementById(DRAWER_BACKDROP_ID);
    if (!backdrop) {
        backdrop = document.createElement('div');
        backdrop.id = DRAWER_BACKDROP_ID;
        backdrop.addEventListener('click', (e) => {
            if (e.target === backdrop) {
                closeQuickPeekDrawer();
            }
        });
        document.body.appendChild(backdrop);
    }

    if (!hasBoundEscListener) {
        document.addEventListener('keydown', handleDrawerKeyDown, true);
        hasBoundEscListener = true;
    }

    while (backdrop.firstChild) backdrop.removeChild(backdrop.firstChild);

    const drawer = document.createElement('aside');
    drawer.id = DRAWER_PANEL_ID;
    drawer.dataset.state = 'loading';
    drawer.dataset.galleryUrl = targetGalleryUrl;

    const header = document.createElement('div');
    header.className = 'exh-peek-header';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'exh-peek-title-wrap';

    const titleEl = document.createElement('h3');
    titleEl.className = 'exh-peek-title';
    titleEl.textContent = i18n.quickPeekLoading || '正在載入畫廊預覽...';

    const subTitleEl = document.createElement('div');
    subTitleEl.className = 'exh-peek-subtitle';
    subTitleEl.style.display = 'none';

    titleWrap.appendChild(titleEl);
    titleWrap.appendChild(subTitleEl);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.id = 'exh-quick-peek-close-btn';
    closeBtn.textContent = '×';
    closeBtn.title = i18n.quickPeekCloseTitle || '關閉預覽 (Esc)';
    closeBtn.addEventListener('click', closeQuickPeekDrawer);

    header.appendChild(titleWrap);
    header.appendChild(closeBtn);

    const body = document.createElement('div');
    body.className = 'exh-peek-body';
    const loadingMsg = document.createElement('div');
    loadingMsg.className = 'exh-peek-status-msg';
    loadingMsg.textContent = i18n.quickPeekLoading || '正在載入畫廊預覽...';
    body.appendChild(loadingMsg);

    drawer.appendChild(header);
    drawer.appendChild(body);
    backdrop.appendChild(drawer);

    try {
        let peekData = peekCache.get(targetGalleryUrl) || null;
        if (!peekData) {
            const doc = await fetchAndParsePage(targetGalleryUrl, 2, abortController.signal);
            if (currentGen !== peekGenerationId || abortController.signal.aborted) {
                return false;
            }
            if (!doc) {
                throw new Error('Failed to fetch gallery document');
            }
            peekData = extractQuickPeekDataFromDoc(doc, targetGalleryUrl);
            if (peekCache.size >= MAX_PEEK_CACHE_SIZE) {
                const oldestKey = peekCache.keys().next().value;
                peekCache.delete(oldestKey);
            }
            peekCache.set(targetGalleryUrl, peekData);
        }

        if (currentGen !== peekGenerationId || !drawer.isConnected) return false;
        await renderQuickPeekContent(drawer, peekData, i18n);
        if (currentGen === peekGenerationId && drawer.isConnected) {
            drawer.dataset.state = 'ready';
        }
        return true;
    } catch (error) {
        if (currentGen !== peekGenerationId || abortController.signal.aborted) return false;
        console.error('[ExH] Quick Peek 載入失敗:', error);
        drawer.dataset.state = 'error';
        titleEl.textContent = i18n.quickPeekLoadFailed || '❌ 無法載入畫廊預覽';
        loadingMsg.textContent = i18n.quickPeekLoadFailed || '❌ 無法載入畫廊預覽';
        return false;
    }
}

/**
 * 於原生畫廊列表 (.itg) 的每一列標題旁注入快速預覽按鈕（相容 Compact / Minimal / Extended / Thumbnail）
 * @param {ParentNode} [root=document] - 掃描的根容器
 */
export async function injectListQuickPeekButtons(root = document) {
    ensureQuickPeekStyles();
    const i18n = await getI18nMessages(['quickPeekBtnLabel', 'quickPeekBtnTitle']);
    const rows = root.querySelectorAll('.itg tbody > tr, .itg .gl1t, .itg > div[class^="gl1"]');

    rows.forEach(row => {
        if (row.querySelector('.exh-list-peek-btn')) return;
        const titleDiv = row.querySelector('.glink');
        const linkA = (titleDiv && titleDiv.closest('a[href*="/g/"]')) || row.querySelector('a[href*="/g/"]');
        if (!linkA) return;
        const safeHref = sanitizeSafeGalleryUrl(linkA.href);
        if (!safeHref) return;

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'exh-list-peek-btn';
        btn.textContent = i18n.quickPeekBtnLabel || '🔍 預覽';
        btn.title = i18n.quickPeekBtnTitle || '快速預覽畫廊縮圖、標籤與資訊';
        btn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            openQuickPeekDrawer(safeHref);
        });

        linkA.insertAdjacentElement('afterend', btn);
    });
}

/**
 * 初始化列表頁面的原生快速預覽按鈕
 */
export async function initQuickPeekListButtons() {
    if (hasInitializedListPeek) return;
    hasInitializedListPeek = true;
    await injectListQuickPeekButtons(document);
}
