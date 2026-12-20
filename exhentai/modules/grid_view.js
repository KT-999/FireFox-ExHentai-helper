/**
 * 網格視圖功能模組 (v1.3.2)
 * - 修正：擴大分頁列的搜尋範圍，以支援 .searchnav 結構，解決在首頁或搜尋頁面的無限滾動問題。
 * - 修正：無限滾動功能在標籤搜尋等頁面失效的問題，改用更可靠的方式尋找「下一頁」的連結。
 * - 新增：實現無限滾動功能，當使用者滾動到頁面底部時，會自動載入並附加下一頁的內容。
 * - 新增：在頁面底部增加載入狀態指示器。
 * - 重構：將單一項目從列表轉換為網格的邏輯提取到獨立函式中，以供重複使用。
 */
import { fetchAndParsePage, getI18nMessages, sanitizeSafeGalleryUrl, extractGalleryIdFromUrl } from './utils.js';
import { formatTranslatedTagDisplayValue } from '../shared/tag_utils.js';
import { openQuickPeekDrawer, closeQuickPeekDrawer } from './quick_peek.js';
import { openTorrentArchiverHelperModal, closeArchiveHelperModal } from './torrent_archiver_helper.js';

let i18n = {};
import { isUploaderBlocked, isTagBlocked } from './uploader_blocker.js';

let isLoadingNextPage = false;
let nextPageUrl = null;
let intersectionObserver = null;
const translationMap = new Map();
const savedTagSet = new Set();
const savedGalleryIdsSet = new Set();
const readingProgressMap = new Map();
let currentLoadedPageNumber = 1;
let hasInitializedGridView = false;
let isGridViewActive = false;
let hasBoundScrollListener = false;
let gridGenerationId = 0;

/**
 * 在分頁容器內尋找「下一頁」連結（支援新版 .searchnav 的 #unext / #dnext 語意 ID，以及傳統 .ptb / .ptt 的 ">" / "Next >"）
 * @param {ParentNode} root - 文件或分頁容器
 * @returns {HTMLAnchorElement|null}
 */
function findNextPageLink(root) {
    if (!root) return null;
    const semanticNext = root.querySelector('a#unext[href], a#dnext[href], .searchnav a[rel="next"][href]');
    if (semanticNext) return semanticNext;

    const paginations = root.querySelectorAll('.ptb, .ptt, .searchnav');
    for (const pagination of paginations) {
        const matched = Array.from(pagination.querySelectorAll('a[href]')).find(a => {
            const text = a.textContent.trim();
            return text === 'Next >' || text === '>' || a.id === 'unext' || a.id === 'dnext';
        });
        if (matched) return matched;
    }
    return null;
}

function buildGridViewCSS(columns) {
    const colCount = columns || window.scriptSettings.gridColumns || 5;
    return `
        .exh-grid-view {
            display: grid;
            grid-template-columns: repeat(${colCount}, 1fr);
            gap: 24px 18px;
        }
        .exh-grid-item {
            position: relative;
            background-color: #3c3c3c;
            border-radius: 8px;
            box-shadow: 0 4px 8px rgba(0,0,0,0.3);
            overflow: hidden;
            text-decoration: none !important;
            display: flex;
            flex-direction: column;
            transition: transform 0.2s ease-out, box-shadow 0.2s ease-out;
        }
        .exh-grid-item:hover {
            transform: translateY(-5px);
            box-shadow: 0 8px 16px rgba(0,0,0,0.4);
        }
        .exh-grid-thumbnail-link {
            position: relative;
            display: block;
            aspect-ratio: 3 / 4;
            overflow: hidden;
            background-color: #222;
        }
        .exh-grid-thumbnail-link img {
            width: 100%;
            height: 100%;
            object-fit: cover;
            transition: transform 0.3s ease;
        }
        .exh-grid-item:hover .exh-grid-thumbnail-link img {
            transform: scale(1.05);
        }
        .exh-grid-progress-badge {
            position: absolute;
            top: 8px;
            right: 8px;
            background: rgba(20, 20, 20, 0.85);
            color: #ffd700;
            font-size: 11px;
            font-weight: bold;
            padding: 2px 7px;
            border-radius: 12px;
            border: 1px solid rgba(255, 215, 0, 0.45);
            box-shadow: 0 2px 6px rgba(0,0,0,0.4);
            z-index: 2;
            pointer-events: none;
        }
        .exh-grid-progress-badge.exh-completed {
            color: #67c23a;
            border-color: rgba(103, 194, 58, 0.5);
        }
        .exh-grid-fav-btn {
            position: absolute;
            top: 8px;
            left: 8px;
            width: 28px;
            height: 28px;
            border-radius: 50%;
            border: 1px solid rgba(255, 255, 255, 0.35);
            background: rgba(20, 20, 20, 0.7);
            color: #ddd;
            font-size: 15px;
            line-height: 1;
            display: flex;
            align-items: center;
            justify-content: center;
            cursor: pointer;
            z-index: 3;
            opacity: 0.35;
            transition: opacity 0.2s ease, transform 0.15s ease, background-color 0.2s ease, color 0.2s ease, border-color 0.2s ease;
            padding: 0;
        }
        .exh-grid-item:hover .exh-grid-fav-btn {
            opacity: 0.95;
        }
        .exh-grid-fav-btn:hover {
            transform: scale(1.12);
            background: rgba(30, 30, 30, 0.92);
        }
        .exh-grid-fav-btn.is-favorited {
            opacity: 1;
            color: #ffd700;
            border-color: #ffd700;
            background: rgba(60, 48, 12, 0.9);
            box-shadow: 0 2px 6px rgba(0, 0, 0, 0.45);
        }
        .exh-grid-peek-btn {
            position: absolute;
            top: 8px;
            left: 42px;
            width: 28px;
            height: 28px;
            border-radius: 50%;
            border: 1px solid rgba(96, 165, 250, 0.45);
            background: rgba(20, 24, 34, 0.78);
            color: #bfdbfe;
            font-size: 13px;
            line-height: 1;
            display: flex;
            align-items: center;
            justify-content: center;
            cursor: pointer;
            z-index: 3;
            opacity: 0.35;
            transition: opacity 0.2s ease, transform 0.15s ease, background-color 0.2s ease;
            padding: 0;
        }
        .exh-grid-item:hover .exh-grid-peek-btn {
            opacity: 0.95;
        }
        .exh-grid-peek-btn:hover {
            transform: scale(1.12);
            background: #2563eb;
            color: #fff;
            border-color: #60a5fa;
        }
        .exh-grid-archive-btn {
            position: absolute;
            top: 8px;
            left: 76px;
            width: 28px;
            height: 28px;
            border-radius: 50%;
            border: 1px solid rgba(192, 132, 252, 0.45);
            background: rgba(24, 20, 36, 0.78);
            color: #e9d5ff;
            font-size: 13px;
            line-height: 1;
            display: flex;
            align-items: center;
            justify-content: center;
            cursor: pointer;
            z-index: 3;
            opacity: 0.35;
            transition: opacity 0.2s ease, transform 0.15s ease, background-color 0.2s ease;
            padding: 0;
        }
        .exh-grid-item:hover .exh-grid-archive-btn {
            opacity: 0.95;
        }
        .exh-grid-archive-btn:hover {
            transform: scale(1.12);
            background: #7e22ce;
            color: #fff;
            border-color: #c084fc;
        }
        .exh-grid-info {
            padding: 10px;
            flex-grow: 1;
            display: flex;
            flex-direction: column;
            justify-content: space-between;
        }
        .exh-grid-title {
            font-size: 13px;
            font-weight: 500;
            color: #eee;
            display: -webkit-box;
            -webkit-line-clamp: 2;
            -webkit-box-orient: vertical;
            overflow: hidden;
            text-overflow: ellipsis;
            line-height: 1.4;
            margin-bottom: 8px;
            height: 36px;
        }
        .exh-grid-category-row {
            margin-bottom: 8px;
        }
        .exh-grid-category-row .cn {
            display: block;
            width: 100%;
            padding: 3px 0;
            border-radius: 4px;
            font-size: 11px;
            color: #fff;
            font-weight: bold;
            border: 1px solid;
            text-align: center;
            box-sizing: border-box;
        }
        .exh-grid-info .ir {
            display: inline-block;
            width: 80px;
            height: 16px;
            vertical-align: middle;
            background-image: url(${window.location.origin}/img/ir.png);
            background-repeat: no-repeat;
            margin: 0 auto 8px;
        }
        .exh-grid-footer {
            display: flex;
            justify-content: space-between;
            align-items: center;
            font-size: 11px;
            color: #aaa;
            margin-top: auto;
        }
        .exh-grid-language {
            font-style: italic;
            opacity: 0.8;
            text-transform: capitalize;
        }
        .exh-grid-overlay {
            position: absolute;
            top: 0;
            left: 0;
            width: 100%;
            height: 100%;
            background: rgba(0,0,0,0.8);
            color: #fff;
            padding: 15px;
            display: flex;
            flex-direction: column;
            opacity: 0;
            visibility: hidden;
            transition: opacity 0.3s ease, visibility 0.3s ease;
            box-sizing: border-box;
            pointer-events: none;
        }
        .exh-grid-item:hover .exh-grid-overlay {
            opacity: 1;
            visibility: visible;
        }
        .exh-overlay-title {
            font-size: 15px;
            font-weight: bold;
            color: #fff;
            margin-bottom: 10px;
            border-bottom: 1px solid #555;
            padding-bottom: 8px;
        }
        .exh-overlay-tags {
            font-size: 12px;
            line-height: 1.6;
            opacity: 0.9;
            overflow-y: auto;
            flex-grow: 1;
        }
        .exh-overlay-tags .gt {
            display: inline-block;
            background-color: #555;
            padding: 2px 6px;
            border-radius: 3px;
            margin: 2px;
        }
        .exh-overlay-tags .gt.exh-saved-tag {
            background-color: #5c4b1b;
            border: 1px solid #ffd700;
            color: #fff8dc;
            font-weight: bold;
        }
        .exh-grid-page-divider {
            grid-column: 1 / -1;
            display: flex;
            align-items: center;
            justify-content: center;
            gap: 12px;
            margin: 8px 0;
            color: #aaa;
            font-size: 13px;
            font-weight: bold;
        }
        .exh-grid-page-divider::before,
        .exh-grid-page-divider::after {
            content: '';
            flex: 1;
            height: 1px;
            background: rgba(255, 255, 255, 0.15);
        }
        .exh-grid-loader {
            grid-column: 1 / -1; /* Span all columns */
            text-align: center;
            padding: 20px;
            font-size: 16px;
            color: #888;
        }
        .exh-grid-toolbar {
            display: flex;
            align-items: center;
            justify-content: flex-end;
            gap: 12px;
            padding: 8px 12px;
            margin-bottom: 12px;
            background: rgba(45, 45, 45, 0.85);
            border: 1px solid #555;
            border-radius: 6px;
            color: #e0e0e0;
            font-size: 13px;
        }
        .exh-grid-toolbar label {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            cursor: pointer;
            user-select: none;
        }
        .exh-grid-toolbar input[type="checkbox"] {
            cursor: pointer;
            width: 15px;
            height: 15px;
        }
        .exh-grid-item.exh-grid-item-hidden,
        .exh-grid-item.exh-grid-blocked-hidden {
            display: none !important;
        }
        #exh-back-to-top-btn {
            position: fixed;
            right: 24px;
            bottom: 24px;
            width: 44px;
            height: 44px;
            border-radius: 50%;
            border: 1px solid rgba(255, 255, 255, 0.25);
            background: rgba(30, 30, 30, 0.9);
            color: #fff;
            font-size: 20px;
            font-weight: bold;
            display: none;
            align-items: center;
            justify-content: center;
            cursor: pointer;
            z-index: 9999;
            box-shadow: 0 4px 12px rgba(0, 0, 0, 0.45);
            transition: transform 0.2s ease, background-color 0.2s ease;
        }
        #exh-back-to-top-btn.visible {
            display: flex;
        }
        #exh-back-to-top-btn:hover {
            background: #2563eb;
            transform: translateY(-2px);
        }
    `;
}

function injectGridViewCSS() {
    const styleId = 'exh-grid-view-style';
    const css = buildGridViewCSS(window.scriptSettings.gridColumns);
    const existingStyle = document.getElementById(styleId);
    if (existingStyle) {
        existingStyle.textContent = css;
        return;
    }
    const style = document.createElement('style');
    style.id = styleId;
    style.textContent = css;
    document.head.appendChild(style);
}

function createGridItemFromRow(row) {
    try {
        // 如果這個 row 是被網站原生或其他工具隱藏（而非本擴充功能封鎖器隱藏），直接略過
        if (row.style.display === 'none' && row.dataset.exhBlockerOriginalDisplay === undefined) {
            return null;
        }

        const uploaderLink = row.querySelector('a[href*="/uploader/"]');
        const uploaderName = uploaderLink ? uploaderLink.textContent.trim() : '';

        const tagElements = row.querySelectorAll('.gt, .gtl, .gtw');
        const rowTags = [];
        for (const tagNode of tagElements) {
            const tagTitle = tagNode.getAttribute('title');
            if (tagTitle) {
                rowTags.push(tagTitle);
            }
        }

        const isInitiallyBlocked =
            (uploaderName && isUploaderBlocked(uploaderName)) ||
            rowTags.some(t => isTagBlocked(t));

        // 相容 Compact (gl*c)、Minimal (gl*m)、Extended (gl*e) 與 Thumbnail (gl*t) 四種模式
        const categoryDiv = row.querySelector('.gl1c div, .gl1m div, .cn, .cs');
        const thumbImg = row.querySelector('.glthumb img, .gl1e img, .gl3t img');
        const titleDiv = row.querySelector('.glink');
        const linkA = (titleDiv && titleDiv.closest('a')) || row.querySelector('.gl3c a, .gl3m a, .gl2e a, .gl4t a, a[href*="/g/"]');
        const ratingDiv = row.querySelector('.ir');
        const pagesDiv = row.querySelector('.gl4c div:last-child') ||
            Array.from(row.querySelectorAll('.gl3e div, .gl5t div, .glhide div')).find(d => /\d+\s*pages/i.test(d.textContent));
        const dateDiv = row.querySelector('div[id^="posted_"]');
        const langTagDiv = row.querySelector('[title^="language:"]');

        if (!linkA || !titleDiv || !thumbImg) return null;
        const safeHref = sanitizeSafeGalleryUrl(linkA.href);
        if (!safeHref) return null;

        const gridItem = document.createElement('a');
        gridItem.className = 'exh-grid-item';
        gridItem.href = safeHref;
        const itemGalleryId = extractGalleryIdFromUrl(safeHref);
        if (itemGalleryId) {
            gridItem.dataset.galleryId = itemGalleryId;
        }
        if (uploaderName) {
            gridItem.dataset.uploader = uploaderName;
        }
        if (rowTags.length > 0) {
            gridItem.dataset.tags = JSON.stringify(rowTags);
        }
        if (isInitiallyBlocked) {
            gridItem.classList.add('exh-grid-blocked-hidden');
        }

        const imgSrc = thumbImg.getAttribute('data-src') || thumbImg.src;
        const ratingStyleAttr = ratingDiv ? ratingDiv.getAttribute('style') : '';
        const pagesText = pagesDiv ? pagesDiv.textContent.trim() : '';
        const dateText = dateDiv ? dateDiv.textContent.trim() : '';
        const langText = langTagDiv ? langTagDiv.textContent.trim() : '';

        const thumbnailLink = document.createElement('div');
        thumbnailLink.className = 'exh-grid-thumbnail-link';
        const img = document.createElement('img');
        img.src = imgSrc;
        img.alt = titleDiv.textContent;
        img.loading = 'lazy';
        thumbnailLink.appendChild(img);

        // 若該畫廊有閱讀進度紀錄，於縮圖右上角顯示進度徽章
        const galleryId = extractGalleryIdFromUrl(linkA.href);
        if (galleryId && readingProgressMap.has(galleryId)) {
            const prog = readingProgressMap.get(galleryId);
            const lastRead = prog?.lastReadPage ?? prog?.currentPage;
            if (prog && lastRead) {
                const badge = document.createElement('div');
                badge.className = 'exh-grid-progress-badge';
                if (prog.totalPages > 0 && lastRead >= prog.totalPages) {
                    badge.classList.add('exh-completed');
                    badge.textContent = i18n.readCompletedBadge
                        ? i18n.readCompletedBadge.replace('{total}', prog.totalPages)
                        : `✓ 已讀 (${prog.totalPages}p)`;
                } else {
                    badge.textContent = prog.totalPages
                        ? `📖 ${lastRead}/${prog.totalPages}`
                        : `📖 P.${lastRead}`;
                }
                thumbnailLink.appendChild(badge);
            }
        }

        // 於縮圖左上角加入本地收藏星號切換按鈕
        const favBtn = document.createElement('button');
        favBtn.type = 'button';
        favBtn.className = 'exh-grid-fav-btn';
        const isInitiallyFavorited = Boolean(galleryId && savedGalleryIdsSet.has(String(galleryId)));
        favBtn.classList.toggle('is-favorited', isInitiallyFavorited);
        favBtn.textContent = isInitiallyFavorited ? '★' : '☆';
        favBtn.title = isInitiallyFavorited
            ? (i18n.favGalleryAdded || '★ 已收藏')
            : (i18n.favGalleryAdd || '⭐ 收藏畫廊');

        const parsedTotalPages = parseInt(pagesText.replace(/\D/g, ''), 10) || 0;
        let cleanGalleryHref = linkA.href;
        try {
            const parsedUrl = new URL(linkA.href);
            parsedUrl.search = '';
            parsedUrl.hash = '';
            cleanGalleryHref = parsedUrl.href;
        } catch (_) {}

        favBtn.addEventListener('click', async (e) => {
            e.preventDefault();
            e.stopPropagation();
            const res = await browser.runtime.sendMessage({
                type: 'toggle_saved_gallery',
                item: {
                    galleryId,
                    url: cleanGalleryHref,
                    title: titleDiv.textContent,
                    thumbnailSrc: imgSrc,
                    language: langText || null,
                    totalPages: parsedTotalPages,
                }
            }).catch(() => null);
            if (res && typeof res.saved === 'boolean') {
                favBtn.classList.toggle('is-favorited', res.saved);
                favBtn.textContent = res.saved ? '★' : '☆';
                favBtn.title = res.saved
                    ? (i18n.favGalleryAdded || '★ 已收藏')
                    : (i18n.favGalleryAdd || '⭐ 收藏畫廊');
                if (galleryId) {
                    if (res.saved) {
                        savedGalleryIdsSet.add(String(galleryId));
                    } else {
                        savedGalleryIdsSet.delete(String(galleryId));
                    }
                }
            }
        });
        thumbnailLink.appendChild(favBtn);

        // 於縮圖左上角星號旁加入快速預覽抽屜按鈕 (Quick Peek)
        const peekBtn = document.createElement('button');
        peekBtn.type = 'button';
        peekBtn.className = 'exh-grid-peek-btn';
        peekBtn.textContent = '🔍';
        peekBtn.title = i18n.quickPeekBtnTitle || '快速預覽畫廊縮圖、標籤與資訊';
        peekBtn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            openQuickPeekDrawer(cleanGalleryHref);
        });
        thumbnailLink.appendChild(peekBtn);

        // 於縮圖左上角加入種子 (.torrent) / H@H 歸檔輔助按鈕
        const archiveHelperBtn = document.createElement('button');
        archiveHelperBtn.type = 'button';
        archiveHelperBtn.className = 'exh-grid-archive-btn';
        archiveHelperBtn.textContent = '🧲';
        archiveHelperBtn.title = i18n.archiveHelperBtnTitle || '開啟種子 (.torrent) 與 H@H 歸檔下載輔助面板';
        archiveHelperBtn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            openTorrentArchiverHelperModal(cleanGalleryHref);
        });
        thumbnailLink.appendChild(archiveHelperBtn);

        gridItem.appendChild(thumbnailLink);

        const infoDiv = document.createElement('div');
        infoDiv.className = 'exh-grid-info';

        const infoTopDiv = document.createElement('div');
        const titleEl = document.createElement('div');
        titleEl.className = 'exh-grid-title';
        titleEl.textContent = titleDiv.textContent;
        infoTopDiv.appendChild(titleEl);

        const categoryRow = document.createElement('div');
        categoryRow.className = 'exh-grid-category-row';
        if (categoryDiv) {
            const clonedCategory = categoryDiv.cloneNode(true);
            clonedCategory.classList.remove('cs');
            clonedCategory.classList.add('cn');
            categoryRow.appendChild(clonedCategory);
        }
        infoTopDiv.appendChild(categoryRow);
        infoDiv.appendChild(infoTopDiv);

        if (ratingDiv) {
            const ratingEl = document.createElement('div');
            ratingEl.className = ratingDiv.className || 'ir';
            if (!ratingEl.classList.contains('ir')) {
                ratingEl.classList.add('ir');
            }
            if (ratingDiv.style && ratingDiv.style.backgroundPosition) {
                ratingEl.style.backgroundPosition = ratingDiv.style.backgroundPosition;
            } else if (ratingStyleAttr) {
                const posMatch = ratingStyleAttr.match(/background-position\s*:\s*([^;]+)/i);
                if (posMatch) ratingEl.style.backgroundPosition = posMatch[1].trim();
            }
            infoDiv.appendChild(ratingEl);
        }

        const footerDiv = document.createElement('div');
        footerDiv.className = 'exh-grid-footer';

        const dateSpan = document.createElement('span');
        dateSpan.className = 'exh-grid-date';
        dateSpan.textContent = dateText;
        footerDiv.appendChild(dateSpan);

        if (langText) {
            const langSpan = document.createElement('span');
            langSpan.className = 'exh-grid-language';
            langSpan.textContent = langText;
            footerDiv.appendChild(langSpan);
        }

        if (pagesText) {
            const pagesSpan = document.createElement('span');
            pagesSpan.textContent = `${pagesText.replace(/\s*pages/i, '')}p`;
            footerDiv.appendChild(pagesSpan);
        }

        infoDiv.appendChild(footerDiv);
        gridItem.appendChild(infoDiv);

        const overlayDiv = document.createElement('div');
        overlayDiv.className = 'exh-grid-overlay';

        if (titleDiv) {
            const overlayTitle = document.createElement('div');
            overlayTitle.className = 'exh-overlay-title';
            overlayTitle.textContent = titleDiv.textContent;
            overlayDiv.appendChild(overlayTitle);
        }

        if (tagElements.length > 0) {
            const overlayTags = document.createElement('div');
            overlayTags.className = 'exh-overlay-tags';

            tagElements.forEach(tagNode => {
                const clonedTag = tagNode.cloneNode(true);
                clonedTag.classList.add('gt');
                const originalTag = clonedTag.getAttribute('title');

                if (originalTag && translationMap.has(originalTag)) {
                    const displayValue = formatTranslatedTagDisplayValue(originalTag, translationMap.get(originalTag));
                    if (displayValue) {
                        clonedTag.textContent = displayValue;
                    }
                }
                if (originalTag && savedTagSet.has(originalTag)) {
                    clonedTag.classList.add('exh-saved-tag');
                    clonedTag.textContent = `★ ${clonedTag.textContent}`;
                }
                overlayTags.appendChild(clonedTag);
            });
            overlayDiv.appendChild(overlayTags);
        }
        gridItem.appendChild(overlayDiv);
        return gridItem;
    } catch (e) {
        console.error('[ExH] 轉換單個項目到網格視圖時出錯:', e, row);
        return null;
    }
}

async function loadNextPage() {
    if (isLoadingNextPage || !nextPageUrl || !isGridViewActive) return;

    const sessionGen = gridGenerationId;
    const targetUrl = nextPageUrl;
    isLoadingNextPage = true;
    const loader = document.getElementById('exh-grid-loader');
    if (loader) loader.textContent = i18n.gridLoadingNextPage || '正在載入下一頁...';

    try {
        const doc = await fetchAndParsePage(targetUrl);
        if (sessionGen !== gridGenerationId || !isGridViewActive) {
            return;
        }
        if (!doc) {
            throw new Error('無法抓取或解析下一頁的內容。');
        }

        const gridContainer = document.querySelector('.exh-grid-view');
        if (!gridContainer || !gridContainer.isConnected) {
            return;
        }
        const newRows = doc.querySelectorAll('.itg tbody > tr, .itg .gl1t, .itg > div[class^="gl1"]');
        const validItems = [];
        newRows.forEach(row => {
            const gridItem = createGridItemFromRow(row);
            if (gridItem) {
                validItems.push(gridItem);
            }
        });

        if (validItems.length > 0) {
            currentLoadedPageNumber += 1;
            const divider = document.createElement('div');
            divider.className = 'exh-grid-page-divider';
            divider.textContent = i18n.gridPageDivider
                ? i18n.gridPageDivider.replace('{page}', currentLoadedPageNumber)
                : `第 ${currentLoadedPageNumber} 頁`;
            gridContainer.appendChild(divider);
            validItems.forEach(item => gridContainer.appendChild(item));
        }

        applyHideCompletedFilter();
        updateBackToTopVisibility();

        const nextLink = findNextPageLink(doc);

        if (nextLink && nextLink.href) {
            nextPageUrl = nextLink.href;
        } else {
            nextPageUrl = null;
            if (loader) loader.textContent = i18n.gridAllLoaded || '已載入所有內容。';
            if (intersectionObserver) intersectionObserver.disconnect();
        }

    } catch (error) {
        if (sessionGen !== gridGenerationId) return;
        console.error('[ExH] 載入下一頁時發生錯誤:', error);
        if (loader) loader.textContent = i18n.gridLoadFailed || '載入失敗，請檢查主控台。';
        if (intersectionObserver) intersectionObserver.disconnect();
    } finally {
        if (sessionGen === gridGenerationId) {
            isLoadingNextPage = false;
        }
    }
}

function setupInfiniteScroll() {
    const nextLink = findNextPageLink(document);

    if (nextLink && nextLink.href) {
        nextPageUrl = nextLink.href;
    } else {
        return; // 沒有下一頁了
    }

    const gridContainer = document.querySelector('.exh-grid-view');
    if (!gridContainer) return;
    const loader = document.createElement('div');
    loader.id = 'exh-grid-loader';
    loader.className = 'exh-grid-loader';
    gridContainer.insertAdjacentElement('afterend', loader);

    intersectionObserver = new IntersectionObserver(entries => {
        if (entries[0].isIntersecting) {
            loadNextPage();
        }
    }, { rootMargin: '200px' });

    intersectionObserver.observe(loader);
}

/**
 * 依據 hideCompletedInGrid 設定，隱藏或顯示網格視圖中已讀完的畫廊卡片
 */
function applyHideCompletedFilter() {
    const shouldHide = Boolean(window.scriptSettings.hideCompletedInGrid);
    const gridItems = document.querySelectorAll('.exh-grid-view .exh-grid-item');
    gridItems.forEach(item => {
        const isCompleted = Boolean(item.querySelector('.exh-completed'));
        item.classList.toggle('exh-grid-item-hidden', shouldHide && isCompleted);
    });
}

/**
 * 建立網格視圖頂部快捷工具列（含「隱藏已讀完畫廊」切換開關）
 * @returns {HTMLDivElement}
 */
function createGridToolbar() {
    const existingToolbar = document.querySelector('.exh-grid-toolbar');
    if (existingToolbar) existingToolbar.remove();

    const toolbar = document.createElement('div');
    toolbar.className = 'exh-grid-toolbar';

    const label = document.createElement('label');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.id = 'exh-grid-hide-completed';
    checkbox.checked = Boolean(window.scriptSettings.hideCompletedInGrid);

    checkbox.addEventListener('change', async () => {
        window.scriptSettings.hideCompletedInGrid = checkbox.checked;
        await browser.storage.local.set({ hideCompletedInGrid: checkbox.checked }).catch(() => {});
        applyHideCompletedFilter();
    });

    const labelText = document.createElement('span');
    labelText.textContent = i18n.gridHideCompleted || '隱藏已讀完畫廊';

    label.appendChild(checkbox);
    label.appendChild(labelText);
    toolbar.appendChild(label);
    return toolbar;
}

/**
 * 依據目前捲動位置與已載入頁數，更新「返回頂部」浮動按鈕的可見狀態
 */
function updateBackToTopVisibility() {
    const btn = document.getElementById('exh-back-to-top-btn');
    if (!btn) return;
    const shouldShow = currentLoadedPageNumber > 2 || window.scrollY > 800;
    btn.classList.toggle('visible', shouldShow);
}

/**
 * 建立並綁定網格視圖右下角「↑ 返回頂部」浮動按鈕
 */
function setupBackToTopButton() {
    if (!document.getElementById('exh-back-to-top-btn')) {
        const btn = document.createElement('button');
        btn.id = 'exh-back-to-top-btn';
        btn.type = 'button';
        btn.textContent = '↑';
        btn.title = i18n.gridBackToTopTitle || 'Back to Top';
        btn.addEventListener('click', () => {
            window.scrollTo({ top: 0, behavior: 'smooth' });
        });
        document.body.appendChild(btn);
    }
    if (!hasBoundScrollListener) {
        window.addEventListener('scroll', updateBackToTopVisibility, { passive: true });
        hasBoundScrollListener = true;
    }
    updateBackToTopVisibility();
}

/**
 * 取得底部分頁列元素（保留頂部分頁列方便跳頁）
 * @returns {HTMLElement|null}
 */
function getBottomPaginator() {
    const ptb = document.querySelector('.ptb');
    if (ptb) return ptb;
    const searchNavs = document.querySelectorAll('.searchnav');
    if (searchNavs.length > 1) {
        return searchNavs[searchNavs.length - 1];
    }
    return null;
}

async function transformToGridView(expectedGen) {
    const originalTable = document.querySelector('.itg');
    if (!originalTable || document.querySelector('.exh-grid-view')) return;

    console.log('[ExH] 啟用網格視圖並設定無限滾動...');
    const [savedTagsRes, progressRes, savedGalleriesRes] = await Promise.all([
        browser.runtime.sendMessage({ type: 'get_saved_tags' }).catch(() => ({ tags: [] })),
        browser.runtime.sendMessage({ type: 'get_reading_progress' }).catch(() => ({ progressMap: {} })),
        browser.runtime.sendMessage({ type: 'get_saved_galleries' }).catch(() => ({ galleries: [] }))
    ]);

    if (
        expectedGen !== gridGenerationId ||
        !window.scriptSettings?.enableGridView ||
        !originalTable.parentElement ||
        document.querySelector('.exh-grid-view')
    ) {
        return;
    }

    translationMap.clear();
    savedTagSet.clear();
    savedGalleryIdsSet.clear();
    readingProgressMap.clear();
    currentLoadedPageNumber = 1;

    injectGridViewCSS();

    const savedTags = savedTagsRes?.tags || [];
    for (const tag of savedTags) {
        savedTagSet.add(tag.original);
        if (tag.original !== tag.display) {
            translationMap.set(tag.original, tag.display);
        }
    }

    const progressObj = progressRes?.progressMap || {};
    for (const [gid, prog] of Object.entries(progressObj)) {
        readingProgressMap.set(gid, prog);
    }

    const savedGalleries = savedGalleriesRes?.galleries || [];
    for (const g of savedGalleries) {
        const gid = g.galleryId ? String(g.galleryId) : extractGalleryIdFromUrl(g.url);
        if (gid) savedGalleryIdsSet.add(gid);
    }

    const gridContainer = document.createElement('div');
    gridContainer.className = 'exh-grid-view';

    const rows = originalTable.querySelectorAll('tbody > tr, .gl1t, div[class^="gl1"]');
    rows.forEach(row => {
        const gridItem = createGridItemFromRow(row);
        if (gridItem) {
            gridContainer.appendChild(gridItem);
        }
    });

    if (!originalTable.dataset.exhGridOriginalDisplay) {
        originalTable.dataset.exhGridOriginalDisplay = originalTable.style.display || '';
    }

    originalTable.style.display = 'none';

    const bottomPagenator = getBottomPaginator();
    if (bottomPagenator) {
        if (!bottomPagenator.dataset.exhGridOriginalDisplay) {
            bottomPagenator.dataset.exhGridOriginalDisplay = bottomPagenator.style.display || '';
        }
        bottomPagenator.style.display = 'none';
    }

    const toolbar = createGridToolbar();
    originalTable.parentElement.insertBefore(toolbar, originalTable);
    originalTable.parentElement.insertBefore(gridContainer, originalTable);

    applyHideCompletedFilter();
    setupInfiniteScroll();
    setupBackToTopButton();
    isGridViewActive = true;
}

export function updateGridColumns(columns) {
    window.scriptSettings.gridColumns = columns;
    if (isGridViewActive) {
        injectGridViewCSS();
    }
}

export async function enableGridView() {
    if (isGridViewActive) {
        injectGridViewCSS();
        return;
    }
    const currentGen = ++gridGenerationId;
    try {
        i18n = await getI18nMessages('all');
    } catch (_) {}
    if (currentGen !== gridGenerationId || !window.scriptSettings?.enableGridView) {
        return;
    }
    await transformToGridView(currentGen);
    if (currentGen === gridGenerationId && document.querySelector('.exh-grid-view')) {
        isGridViewActive = true;
        hasInitializedGridView = true;
    }
}

export function disableGridView() {
    gridGenerationId += 1;
    if (!isGridViewActive && !document.querySelector('.exh-grid-view')) return;
    const toolbar = document.querySelector('.exh-grid-toolbar');
    const gridContainer = document.querySelector('.exh-grid-view');
    const loader = document.getElementById('exh-grid-loader');
    const backToTopBtn = document.getElementById('exh-back-to-top-btn');
    const gridStyle = document.getElementById('exh-grid-view-style');
    const originalTable = document.querySelector('.itg');
    const bottomPagenator = getBottomPaginator();

    if (intersectionObserver) {
        intersectionObserver.disconnect();
        intersectionObserver = null;
    }
    if (hasBoundScrollListener) {
        window.removeEventListener('scroll', updateBackToTopVisibility);
        hasBoundScrollListener = false;
    }
    nextPageUrl = null;
    isLoadingNextPage = false;
    closeQuickPeekDrawer();
    closeArchiveHelperModal();

    if (toolbar) toolbar.remove();
    if (gridContainer) gridContainer.remove();
    if (loader) loader.remove();
    if (backToTopBtn) backToTopBtn.remove();
    if (gridStyle) gridStyle.remove();
    if (originalTable) {
        originalTable.style.display = originalTable.dataset.exhGridOriginalDisplay || '';
        delete originalTable.dataset.exhGridOriginalDisplay;
    }
    if (bottomPagenator) {
        bottomPagenator.style.display = bottomPagenator.dataset.exhGridOriginalDisplay || '';
        delete bottomPagenator.dataset.exhGridOriginalDisplay;
    }
    isGridViewActive = false;
}

export async function initGridView() {
    if (hasInitializedGridView) {
        console.warn('[ExH] 網格視圖模組已初始化，跳過重複執行。');
        return;
    }
    await enableGridView();
}

/**
 * 依據最新的封鎖上傳者與標籤名單，同步隱藏或還原網格視圖中的畫廊卡片
 * @param {string[]} [uploaders] - 最新封鎖上傳者清單
 * @param {string[]} [blockedTags] - 最新封鎖標籤清單
 */
function syncGridBlockedState(uploaders, blockedTags) {
    const uploaderSet = Array.isArray(uploaders) ? new Set(uploaders) : null;
    const tagSet = Array.isArray(blockedTags) ? new Set(blockedTags) : null;

    const gridItems = document.querySelectorAll('.exh-grid-view .exh-grid-item');
    gridItems.forEach(item => {
        const uploader = item.dataset.uploader || '';
        let tags = [];
        try {
            tags = JSON.parse(item.dataset.tags || '[]');
        } catch (_) {}

        const blockedByUploader = uploader
            ? (uploaderSet ? uploaderSet.has(uploader) : isUploaderBlocked(uploader))
            : false;
        const blockedByTag = tags.some(t => (tagSet ? tagSet.has(t) : isTagBlocked(t)));

        item.classList.toggle('exh-grid-blocked-hidden', blockedByUploader || blockedByTag);
    });
}

browser.runtime.onMessage.addListener((message) => {
    if (!isGridViewActive) return;
    if (message.type === 'uploader_blocked') {
        const uploaderName = message.uploader;
        if (!uploaderName) return;

        const gridItems = document.querySelectorAll('.exh-grid-item[data-uploader]');
        gridItems.forEach(item => {
            if (item.dataset.uploader === uploaderName) {
                item.classList.add('exh-grid-blocked-hidden');
            }
        });
    } else if (message.type === 'tag_blocked') {
        const blockedTag = message.tag;
        if (!blockedTag) return;

        const gridItems = document.querySelectorAll('.exh-grid-item[data-tags]');
        gridItems.forEach(item => {
            try {
                const tags = JSON.parse(item.dataset.tags || '[]');
                if (tags.includes(blockedTag)) {
                    item.classList.add('exh-grid-blocked-hidden');
                }
            } catch (e) {
                // ignore JSON parse error
            }
        });
    }
});

browser.storage.onChanged.addListener((changes, area) => {
    if (!isGridViewActive || area !== 'local') return;
    if (changes.blockedUploaders || changes.blockedTags) {
        const uploaders = changes.blockedUploaders ? (changes.blockedUploaders.newValue || []) : undefined;
        const blockedTags = changes.blockedTags ? (changes.blockedTags.newValue || []) : undefined;
        syncGridBlockedState(uploaders, blockedTags);
    }
    if (changes.savedGalleries) {
        savedGalleryIdsSet.clear();
        const updatedList = Array.isArray(changes.savedGalleries.newValue) ? changes.savedGalleries.newValue : [];
        for (const g of updatedList) {
            const gid = g?.galleryId ? String(g.galleryId) : extractGalleryIdFromUrl(g?.url);
            if (gid) savedGalleryIdsSet.add(gid);
        }
        document.querySelectorAll('.exh-grid-view .exh-grid-item[data-gallery-id]').forEach(item => {
            const gid = item.dataset.galleryId;
            const favBtn = item.querySelector('.exh-grid-fav-btn');
            if (!favBtn || !gid) return;
            const isFav = savedGalleryIdsSet.has(String(gid));
            favBtn.classList.toggle('is-favorited', isFav);
            favBtn.textContent = isFav ? '★' : '☆';
            favBtn.title = isFav
                ? (i18n.favGalleryAdded || '★ 已收藏')
                : (i18n.favGalleryAdd || '⭐ 收藏畫廊');
        });
    }
});