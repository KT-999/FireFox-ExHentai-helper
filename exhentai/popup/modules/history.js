// popup/modules/history.js
import { getMessage, clearElement, formatTimestamp24h, showConfirmationModal } from './ui.js';

const historyListContainer = document.getElementById('history-list');
const historySearchInput = document.getElementById('history-search-input');
const subtabRecentBtn = document.getElementById('history-subtab-recent');
const subtabFavoritesBtn = document.getElementById('history-subtab-favorites');
const subtabUnreadBtn = document.getElementById('history-subtab-unread');
const favCategoryFilterRow = document.getElementById('favorites-category-filter-row');
const favCategoryFilterSelect = document.getElementById('favorites-category-filter');

let currentSubtab = 'recent';
let renderedItemsCache = [];
let historyRenderGeneration = 0;

/**
 * 從畫廊網址中提取圖庫 ID (gid)
 * @param {string} url - 畫廊網址
 * @returns {string|null}
 */
const extractGalleryId = (url) => {
    if (!url) return null;
    const match = String(url).match(/\/g\/(\d+)\//);
    return match ? match[1] : null;
};

/**
 * 切換歷史紀錄頁籤的子分頁（最近瀏覽 / 收藏畫廊 / 續讀中）並重新渲染
 * @param {string} subtab - 目標子分頁 ('recent' | 'favorites' | 'unread')
 */
const switchHistorySubtab = (subtab) => {
    currentSubtab = subtab;
    [subtabRecentBtn, subtabFavoritesBtn, subtabUnreadBtn].forEach(btn => {
        if (!btn) return;
        btn.classList.toggle('active', btn.dataset.subtab === subtab);
    });
    const clearBtn = document.getElementById('clear-history-button');
    if (clearBtn) {
        clearBtn.style.display = subtab === 'favorites' ? 'none' : '';
    }
    renderHistory();
};

/**
 * 更新收藏畫廊分類下拉選單選項（依目前收藏中出現的自訂分類動態產生）
 * @param {Array<object>} savedGalleries - 所有收藏畫廊清單
 */
const syncFavoriteCategoryFilterOptions = (savedGalleries) => {
    if (!favCategoryFilterRow || !favCategoryFilterSelect) return;
    favCategoryFilterRow.style.display = currentSubtab === 'favorites' ? 'flex' : 'none';
    if (currentSubtab !== 'favorites') return;

    const currentVal = favCategoryFilterSelect.value || 'all';
    const categories = [...new Set(
        savedGalleries.map(g => (g.category || '').trim()).filter(Boolean)
    )].sort((a, b) => a.localeCompare(b));

    clearElement(favCategoryFilterSelect);
    const allOpt = document.createElement('option');
    allOpt.value = 'all';
    allOpt.textContent = getMessage('filterShowAll');
    favCategoryFilterSelect.appendChild(allOpt);

    const uncatOpt = document.createElement('option');
    uncatOpt.value = '__uncategorized__';
    uncatOpt.textContent = getMessage('favCategoryUncategorized');
    favCategoryFilterSelect.appendChild(uncatOpt);

    categories.forEach(cat => {
        const opt = document.createElement('option');
        opt.value = cat;
        opt.textContent = cat;
        favCategoryFilterSelect.appendChild(opt);
    });

    const validValues = new Set(['all', '__uncategorized__', ...categories]);
    favCategoryFilterSelect.value = validValues.has(currentVal) ? currentVal : 'all';
};

/**
 * 依據目前子分頁、自訂分類與搜尋關鍵字篩選並渲染歷史紀錄／收藏畫廊清單
 */
export const renderHistory = async () => {
    const currentGen = ++historyRenderGeneration;
    const [historyRes, savedRes] = await Promise.all([
        browser.runtime.sendMessage({ type: 'get_history' }).catch(() => ({ history: [] })),
        browser.runtime.sendMessage({ type: 'get_saved_galleries' }).catch(() => ({ galleries: [] }))
    ]);
    if (currentGen !== historyRenderGeneration) return;

    const history = historyRes?.history || [];
    const savedGalleries = savedRes?.galleries || [];
    syncFavoriteCategoryFilterOptions(savedGalleries);

    const savedGidSet = new Set();
    const savedUrlSet = new Set();
    for (const g of savedGalleries) {
        const gid = g.galleryId ? String(g.galleryId) : extractGalleryId(g.url);
        if (gid) savedGidSet.add(gid);
        if (g.url) savedUrlSet.add(g.url);
    }

    let sourceItems = history;
    if (currentSubtab === 'favorites') {
        const selectedCategory = favCategoryFilterSelect?.value || 'all';
        sourceItems = savedGalleries.filter(g => {
            const cat = (g.category || '').trim();
            if (selectedCategory === 'all') return true;
            if (selectedCategory === '__uncategorized__') return !cat;
            return cat === selectedCategory;
        });
    } else if (currentSubtab === 'unread') {
        sourceItems = history.filter(item => {
            if (!item.lastReadPage) return false;
            if (item.totalPages && item.totalPages > 0) {
                return item.lastReadPage < item.totalPages;
            }
            return true;
        });
    }

    const searchTerm = (historySearchInput?.value || '').toLowerCase().trim();
    const filteredItems = searchTerm
        ? sourceItems.filter(item => {
            const title = (item.title || '').toLowerCase();
            const lang = (item.language || '').toLowerCase();
            const cat = (item.category || '').toLowerCase();
            const note = (item.note || '').toLowerCase();
            return title.includes(searchTerm) || lang.includes(searchTerm) || cat.includes(searchTerm) || note.includes(searchTerm);
        })
        : sourceItems;

    renderedItemsCache = filteredItems;
    clearElement(historyListContainer);

    if (!filteredItems || filteredItems.length === 0) {
        const p = document.createElement('p');
        p.className = 'empty-message';
        p.textContent = getMessage("historyEmpty");
        historyListContainer.appendChild(p);
        return;
    }

    const fragment = document.createDocumentFragment();
    /**
     * 驗證 Popup 歷史／收藏項目中的畫廊連結是否為受信任的安全網址
     * @param {unknown} rawUrl - 原始網址
     * @returns {string}
     */
    const getSafePopupUrl = (rawUrl) => {
        if (typeof rawUrl !== 'string' || !rawUrl.trim()) return '';
        try {
            const parsed = new URL(rawUrl.trim());
            if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
            const host = parsed.hostname.toLowerCase();
            if (host === 'exhentai.org' || host.endsWith('.exhentai.org') ||
                host === 'e-hentai.org' || host.endsWith('.e-hentai.org') ||
                host === '127.0.0.1' || host === 'localhost') {
                return parsed.href;
            }
        } catch (_) {}
        return '';
    };

    /**
     * 驗證 Popup 縮圖來源是否為合法圖片網址或安全點陣圖 Data URI
     * @param {unknown} rawUrl - 原始縮圖網址
     * @returns {string}
     */
    const getSafePopupThumbUrl = (rawUrl) => {
        if (typeof rawUrl !== 'string' || !rawUrl.trim()) return '';
        const trimmed = rawUrl.trim();
        if (/^data:image\/(?:png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) {
            return trimmed;
        }
        try {
            const parsed = new URL(trimmed);
            if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
            const host = parsed.hostname.toLowerCase();
            if (host === 'exhentai.org' || host.endsWith('.exhentai.org') ||
                host === 'e-hentai.org' || host.endsWith('.e-hentai.org') ||
                host === 'ehgt.org' || host.endsWith('.ehgt.org') ||
                host.endsWith('.hath.network') ||
                host === '127.0.0.1' || host === 'localhost') {
                return parsed.href;
            }
        } catch (_) {}
        return '';
    };

    filteredItems.forEach((item, idx) => {
        const itemWrapper = document.createElement('div');
        itemWrapper.className = 'history-item';

        const safeUrl = getSafePopupUrl(item.url);
        const a = document.createElement('a');
        a.className = 'history-item-link';
        a.href = safeUrl || '#';
        if (safeUrl) {
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
        } else {
            a.addEventListener('click', (ev) => ev.preventDefault());
        }
        a.title = item.title;

        const img = document.createElement('img');
        img.className = 'history-item-thumbnail';
        img.src = getSafePopupThumbUrl(item.thumbnailSrc);
        img.alt = 'thumbnail';

        const infoDiv = document.createElement('div');
        infoDiv.className = 'history-item-info';

        const titleDiv = document.createElement('div');
        titleDiv.className = 'history-item-title';
        titleDiv.textContent = item.title;

        const bottomRow = document.createElement('div');
        bottomRow.className = 'history-item-bottom-row';

        const timeDiv = document.createElement('div');
        timeDiv.className = 'history-item-time';
        const displayTs = item.timestamp || item.addedAt;
        timeDiv.textContent = displayTs ? formatTimestamp24h(displayTs) : '';
        bottomRow.appendChild(timeDiv);

        const badgesWrapper = document.createElement('div');
        badgesWrapper.className = 'history-item-badges';

        if (item.lastReadPage) {
            const progBadge = document.createElement('span');
            progBadge.className = 'history-item-progress';
            const totalText = item.totalPages ? `/${item.totalPages}` : '';
            progBadge.textContent = `📖 ${item.lastReadPage}${totalText}p`;
            progBadge.title = getMessage('lastReadProgressSingle', { page: item.lastReadPage });
            badgesWrapper.appendChild(progBadge);
        }

        if (item.category) {
            const catBadge = document.createElement('span');
            catBadge.className = 'history-item-category-badge';
            catBadge.textContent = item.category;
            badgesWrapper.appendChild(catBadge);
        }

        if (item.language) {
            const langDiv = document.createElement('div');
            langDiv.className = 'history-item-language';
            langDiv.textContent = item.language;
            badgesWrapper.appendChild(langDiv);
        }

        bottomRow.appendChild(badgesWrapper);

        infoDiv.appendChild(titleDiv);
        if (item.note) {
            const noteDiv = document.createElement('div');
            noteDiv.className = 'history-item-note';
            noteDiv.textContent = `📝 ${item.note}`;
            noteDiv.title = item.note;
            infoDiv.appendChild(noteDiv);
        }
        infoDiv.appendChild(bottomRow);

        a.appendChild(img);
        a.appendChild(infoDiv);

        itemWrapper.appendChild(a);

        const safeLastPageUrl = getSafePopupUrl(item.lastPageUrl);
        if (safeLastPageUrl) {
            const resumeBtn = document.createElement('a');
            resumeBtn.className = 'history-item-resume-btn';
            resumeBtn.href = safeLastPageUrl;
            resumeBtn.target = '_blank';
            resumeBtn.rel = 'noopener noreferrer';
            resumeBtn.textContent = getMessage('resumeReadingShort');
            resumeBtn.title = getMessage('resumeReadingTooltip', { page: item.lastReadPage || 1 });
            itemWrapper.appendChild(resumeBtn);
        }

        const gid = item.galleryId ? String(item.galleryId) : extractGalleryId(item.url);
        const isFavorited = (gid && savedGidSet.has(gid)) || (item.url && savedUrlSet.has(item.url));

        const favBtn = document.createElement('button');
        favBtn.className = `history-item-fav-btn${isFavorited ? ' is-favorited' : ''}`;
        favBtn.textContent = isFavorited ? '★' : '☆';
        favBtn.title = isFavorited ? getMessage('favGalleryAdded') : getMessage('favGalleryAdd');
        favBtn.dataset.index = String(idx);
        itemWrapper.appendChild(favBtn);

        if (currentSubtab === 'favorites') {
            const metaBtn = document.createElement('button');
            metaBtn.className = 'history-item-meta-btn';
            metaBtn.textContent = '✎';
            metaBtn.title = getMessage('editFavMetaTitle');
            metaBtn.dataset.index = String(idx);
            itemWrapper.appendChild(metaBtn);
        }

        const deleteBtn = document.createElement('button');
        deleteBtn.className = 'history-item-delete-btn';
        deleteBtn.textContent = '×';
        deleteBtn.title = getMessage('deleteHistoryItemTitle');
        deleteBtn.dataset.url = item.url || '';
        deleteBtn.dataset.galleryId = gid || '';

        itemWrapper.appendChild(deleteBtn);
        fragment.appendChild(itemWrapper);
    });
    historyListContainer.appendChild(fragment);
};

const handleClearHistory = async () => {
    const confirmed = await showConfirmationModal(
        getMessage('confirmClearHistoryTitle'),
        getMessage('confirmClearHistoryMessage')
    );
    if (confirmed) {
        await browser.runtime.sendMessage({ type: 'clear_history' });
        await renderHistory();
    }
};

/**
 * 處理點擊清單項目的收藏星號按鈕，切換該畫廊的本地收藏狀態
 * @param {HTMLButtonElement} favBtn - 被點擊的收藏按鈕元素
 */
const handleToggleFavoriteItem = async (favBtn) => {
    const idx = parseInt(favBtn.dataset.index, 10);
    const item = renderedItemsCache[idx];
    if (!item) return;

    await browser.runtime.sendMessage({
        type: 'toggle_saved_gallery',
        item: {
            galleryId: item.galleryId || extractGalleryId(item.url),
            url: item.url,
            title: item.title,
            thumbnailSrc: item.thumbnailSrc,
            language: item.language || null,
            totalPages: item.totalPages || 0,
        }
    });
    await renderHistory();
};

const handleDeleteHistoryItem = async (deleteBtn) => {
    const urlToDelete = deleteBtn.dataset.url;
    const galleryIdToDelete = deleteBtn.dataset.galleryId;
    if (currentSubtab === 'favorites') {
        if (galleryIdToDelete || urlToDelete) {
            await browser.runtime.sendMessage({
                type: 'remove_saved_gallery',
                galleryId: galleryIdToDelete || null,
                url: urlToDelete || null,
            });
            await renderHistory();
        }
        return;
    }

    if (urlToDelete) {
        await browser.runtime.sendMessage({ type: 'delete_history_item', url: urlToDelete });
        await renderHistory();
    }
};

/**
 * 於指定收藏畫廊項目下方開啟行內分類與備註編輯器
 * @param {HTMLButtonElement} metaBtn - 被點擊的編輯按鈕
 */
const handleEditFavoriteMeta = (metaBtn) => {
    const idx = parseInt(metaBtn.dataset.index, 10);
    const item = renderedItemsCache[idx];
    const row = metaBtn.closest('.history-item');
    if (!item || !row) return;

    const existingEditor = historyListContainer.querySelector('.history-meta-editor');
    if (existingEditor) existingEditor.remove();

    const editor = document.createElement('div');
    editor.className = 'history-meta-editor';

    const catInput = document.createElement('input');
    catInput.type = 'text';
    catInput.className = 'history-meta-category-input';
    catInput.value = item.category || '';
    catInput.placeholder = getMessage('favCategoryPlaceholder');

    const noteInput = document.createElement('input');
    noteInput.type = 'text';
    noteInput.className = 'history-meta-note-input';
    noteInput.value = item.note || '';
    noteInput.placeholder = getMessage('favNotePlaceholder');

    const actions = document.createElement('div');
    actions.className = 'history-meta-editor-actions';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn-secondary btn-small';
    cancelBtn.textContent = getMessage('cancelButton');
    cancelBtn.addEventListener('click', () => editor.remove());

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'btn-small';
    saveBtn.textContent = getMessage('confirmButton');
    saveBtn.addEventListener('click', async () => {
        await browser.runtime.sendMessage({
            type: 'update_saved_gallery_meta',
            galleryId: item.galleryId || extractGalleryId(item.url),
            url: item.url,
            category: catInput.value.trim(),
            note: noteInput.value.trim(),
        }).catch(() => {});
        await renderHistory();
    });

    actions.appendChild(cancelBtn);
    actions.appendChild(saveBtn);
    editor.appendChild(catInput);
    editor.appendChild(noteInput);
    editor.appendChild(actions);

    row.insertAdjacentElement('afterend', editor);
    catInput.focus();
};

export const initHistory = () => {
    document.getElementById('clear-history-button').addEventListener('click', handleClearHistory);

    [subtabRecentBtn, subtabFavoritesBtn, subtabUnreadBtn].forEach(btn => {
        if (btn) {
            btn.addEventListener('click', () => switchHistorySubtab(btn.dataset.subtab));
        }
    });

    if (historySearchInput) {
        historySearchInput.addEventListener('input', () => renderHistory());
    }

    if (favCategoryFilterSelect) {
        favCategoryFilterSelect.addEventListener('change', () => renderHistory());
    }

    historyListContainer.addEventListener('click', (e) => {
        const metaBtn = e.target.closest('.history-item-meta-btn');
        if (metaBtn) {
            e.preventDefault();
            e.stopPropagation();
            handleEditFavoriteMeta(metaBtn);
            return;
        }
        const favBtn = e.target.closest('.history-item-fav-btn');
        if (favBtn) {
            e.preventDefault();
            e.stopPropagation();
            handleToggleFavoriteItem(favBtn);
            return;
        }
        const deleteBtn = e.target.closest('.history-item-delete-btn');
        if (deleteBtn) {
            e.preventDefault();
            e.stopPropagation();
            handleDeleteHistoryItem(deleteBtn);
        }
    });
};

