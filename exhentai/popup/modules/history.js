// popup/modules/history.js
import { getMessage, clearElement, formatTimestamp24h, showConfirmationModal } from './ui.js';

const historyListContainer = document.getElementById('history-list');
const historySearchInput = document.getElementById('history-search-input');
const subtabRecentBtn = document.getElementById('history-subtab-recent');
const subtabFavoritesBtn = document.getElementById('history-subtab-favorites');
const subtabUnreadBtn = document.getElementById('history-subtab-unread');

let currentSubtab = 'recent';
let renderedItemsCache = [];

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
    renderHistory();
};

/**
 * 依據目前子分頁與搜尋關鍵字篩選並渲染歷史紀錄／收藏畫廊清單
 */
export const renderHistory = async () => {
    const [historyRes, savedRes] = await Promise.all([
        browser.runtime.sendMessage({ type: 'get_history' }).catch(() => ({ history: [] })),
        browser.runtime.sendMessage({ type: 'get_saved_galleries' }).catch(() => ({ galleries: [] }))
    ]);

    const history = historyRes?.history || [];
    const savedGalleries = savedRes?.galleries || [];

    const savedGidSet = new Set();
    const savedUrlSet = new Set();
    for (const g of savedGalleries) {
        const gid = g.galleryId ? String(g.galleryId) : extractGalleryId(g.url);
        if (gid) savedGidSet.add(gid);
        if (g.url) savedUrlSet.add(g.url);
    }

    let sourceItems = history;
    if (currentSubtab === 'favorites') {
        sourceItems = savedGalleries;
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
            return title.includes(searchTerm) || lang.includes(searchTerm);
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
    filteredItems.forEach((item, idx) => {
        const itemWrapper = document.createElement('div');
        itemWrapper.className = 'history-item';

        const a = document.createElement('a');
        a.className = 'history-item-link';
        a.href = item.url;
        a.target = '_blank';
        a.title = item.title;

        const img = document.createElement('img');
        img.className = 'history-item-thumbnail';
        img.src = item.thumbnailSrc || '';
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

        if (item.language) {
            const langDiv = document.createElement('div');
            langDiv.className = 'history-item-language';
            langDiv.textContent = item.language;
            badgesWrapper.appendChild(langDiv);
        }

        bottomRow.appendChild(badgesWrapper);

        infoDiv.appendChild(titleDiv);
        infoDiv.appendChild(bottomRow);

        a.appendChild(img);
        a.appendChild(infoDiv);

        itemWrapper.appendChild(a);

        if (item.lastPageUrl) {
            const resumeBtn = document.createElement('a');
            resumeBtn.className = 'history-item-resume-btn';
            resumeBtn.href = item.lastPageUrl;
            resumeBtn.target = '_blank';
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
        deleteBtn.closest('.history-item').remove();
        if (historyListContainer.children.length === 0) {
            renderHistory(); // 顯示空訊息
        }
    }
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

    historyListContainer.addEventListener('click', (e) => {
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

