/**
 * 書籍頁面標籤翻譯與上傳者快捷封鎖模組 (v1.2)
 * - 功能：將書籍詳細頁面 (#taglist) 中的標籤替換為使用者自訂的顯示名稱，並高亮已收藏標籤。
 * - 新增：於書籍詳細頁面的上傳者 (#gdn) 旁提供一鍵封鎖/解除封鎖按鈕。
 */
import { getI18nMessages } from './utils.js';

let hasInitializedTagTranslator = false;

/**
 * 在畫廊詳細頁面的上傳者連結旁注入一鍵封鎖切換按鈕
 */
async function setupInlineUploaderBlockButton() {
    const gdn = document.getElementById('gdn');
    if (!gdn || document.getElementById('exh-inline-block-uploader')) return;

    const uploaderLink = gdn.querySelector('a[href*="/uploader/"]');
    if (!uploaderLink) return;

    const uploaderName = uploaderLink.textContent.trim();
    if (!uploaderName) return;

    let blockedSet = new Set();
    let i18n = {};
    try {
        const [res, msgs] = await Promise.all([
            browser.runtime.sendMessage({ type: 'get_blocked_uploaders' }),
            getI18nMessages(['uploaderBlockedBtn', 'uploaderUnblockBtnTitle', 'uploaderBlockBtn', 'uploaderBlockBtnTitle'])
        ]);
        if (res && Array.isArray(res.uploaders)) {
            blockedSet = new Set(res.uploaders);
        }
        i18n = msgs || {};
    } catch (e) {
        console.warn('[ExH] 無法讀取封鎖上傳者清單:', e);
    }

    if (document.getElementById('exh-inline-block-uploader')) return;

    const btn = document.createElement('button');
    btn.id = 'exh-inline-block-uploader';
    btn.type = 'button';
    Object.assign(btn.style, {
        marginLeft: '6px',
        padding: '1px 6px',
        fontSize: '11px',
        borderRadius: '3px',
        cursor: 'pointer',
        border: '1px solid #888',
        verticalAlign: 'middle'
    });

    const updateBtnState = (isBlocked) => {
        if (isBlocked) {
            btn.textContent = i18n.uploaderBlockedBtn || '✓ 已封鎖';
            btn.style.backgroundColor = '#f56c6c';
            btn.style.color = '#fff';
            btn.style.borderColor = '#f56c6c';
            btn.title = i18n.uploaderUnblockBtnTitle || '點擊解除封鎖此上傳者';
        } else {
            btn.textContent = i18n.uploaderBlockBtn || '🚫 封鎖';
            btn.style.backgroundColor = '#3c3c3c';
            btn.style.color = '#ccc';
            btn.style.borderColor = '#666';
            btn.title = i18n.uploaderBlockBtnTitle || '點擊封鎖此上傳者的所有畫廊';
        }
    };

    updateBtnState(blockedSet.has(uploaderName));

    btn.addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        try {
            const currentlyBlocked = blockedSet.has(uploaderName);
            if (currentlyBlocked) {
                const res = await browser.runtime.sendMessage({ type: 'remove_blocked_uploader', uploader: uploaderName });
                if (res?.success !== false) {
                    blockedSet.delete(uploaderName);
                    updateBtnState(false);
                }
            } else {
                const res = await browser.runtime.sendMessage({ type: 'add_blocked_uploader', uploader: uploaderName });
                if (res?.success !== false) {
                    blockedSet.add(uploaderName);
                    updateBtnState(true);
                }
            }
        } catch (err) {
            console.warn('[ExH] 切換上傳者封鎖狀態失敗:', err);
        }
    });

    browser.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && changes.blockedUploaders && btn.isConnected) {
            blockedSet = new Set(Array.isArray(changes.blockedUploaders.newValue) ? changes.blockedUploaders.newValue : []);
            updateBtnState(blockedSet.has(uploaderName));
        }
    });

    gdn.appendChild(btn);
}

/**
 * 注入畫廊內頁標籤 Hover 快捷收藏／封鎖按鈕的樣式
 */
function injectTagActionCSS() {
    if (document.getElementById('exh-tag-hover-actions-style')) return;
    const style = document.createElement('style');
    style.id = 'exh-tag-hover-actions-style';
    style.textContent = `
        #taglist .gt, #taglist .gtl, #taglist .gtw {
            position: relative;
        }
        .exh-tag-quick-actions {
            display: none;
            align-items: center;
            gap: 2px;
            margin-left: 4px;
            vertical-align: middle;
        }
        #taglist .gt:hover .exh-tag-quick-actions,
        #taglist .gtl:hover .exh-tag-quick-actions,
        #taglist .gtw:hover .exh-tag-quick-actions {
            display: inline-flex;
        }
        .exh-tag-quick-btn {
            background: rgba(30, 30, 30, 0.85);
            color: #ccc;
            border: 1px solid #666;
            border-radius: 3px;
            padding: 0 3px;
            font-size: 10px;
            line-height: 14px;
            cursor: pointer;
        }
        .exh-tag-quick-btn:hover {
            background: #444;
            color: #fff;
        }
        .exh-tag-quick-btn.is-active-fav {
            color: #ffd700;
            border-color: #ffd700;
        }
        .exh-tag-quick-btn.is-active-block {
            color: #ff8a8a;
            border-color: #ef4444;
            background: rgba(127, 29, 29, 0.85);
        }
    `;
    document.head.appendChild(style);
}

/**
 * 同步單一標籤 DOM 節點的收藏高亮外觀與文字星號
 * @param {HTMLAnchorElement} link - 標籤連結元素
 * @param {boolean} isSaved - 是否已收藏
 */
function applyTagBookmarkVisual(link, isSaved) {
    const parentDiv = link.closest('.gt, .gtl, .gtw');
    const cleanText = link.textContent.replace(/^★\s*/, '');
    if (isSaved) {
        link.dataset.exhBookmarked = 'true';
        link.textContent = `★ ${cleanText}`;
        if (parentDiv) {
            parentDiv.style.borderColor = '#ffd700';
            parentDiv.style.boxShadow = '0 0 4px rgba(255, 215, 0, 0.45)';
        }
    } else {
        delete link.dataset.exhBookmarked;
        link.textContent = cleanText;
        if (parentDiv) {
            parentDiv.style.borderColor = '';
            parentDiv.style.boxShadow = '';
        }
    }
}

async function runTranslation() {
    const taglist = document.getElementById('taglist');
    if (!taglist) return;

    injectTagActionCSS();

    // 1. 從背景腳本獲取所有已儲存標籤、封鎖標籤與多語系提示
    const [savedTagsRes, blockedTagsRes, i18n] = await Promise.all([
        browser.runtime.sendMessage({ type: 'get_saved_tags' }).catch(() => ({ tags: [] })),
        browser.runtime.sendMessage({ type: 'get_blocked_tags' }).catch(() => ({ blockedTags: [] })),
        getI18nMessages(['tagQuickFavTitle', 'tagQuickUnfavTitle', 'tagQuickBlockTitle', 'tagQuickUnblockTitle'])
    ]);
    const tags = savedTagsRes?.tags || [];
    const blockedTagSet = new Set(blockedTagsRes?.blockedTags || []);

    // 2. 建立查找映射表與已收藏集合
    const translationMap = new Map();
    const savedTagSet = new Set();
    for (const tag of tags) {
        savedTagSet.add(tag.original);
        if (tag.original !== tag.display) {
            translationMap.set(tag.original, tag.display);
        }
    }

    // 3. 選取頁面上所有的標籤連結
    const tagLinks = taglist.querySelectorAll('a[id^="ta_"]');
    const tagControlMap = new Map();

    // 4. 遍歷所有連結，替換文字內容、標記已收藏並注入 Hover 快捷收藏／封鎖按鈕
    tagLinks.forEach(link => {
        const onclickAttr = link.getAttribute('onclick');
        if (!onclickAttr) return;

        // 從 onclick 屬性中，透過正規表示式提取出原始標籤字串（支援跳脫單引號）
        // 例如：從 "return toggle_tagmenu(440446,'character:minato aqua',this)" 中提取 'character:minato aqua'
        const match = onclickAttr.match(/'((?:\\.|[^'\\])*)'/);
        if (!match || !match[1]) return;

        const originalTag = match[1].replace(/\\'/g, "'").replace(/\\\\/g, '\\');

        // 5. 如果這個原始標籤存在於我們的映射表中，就進行替換
        if (translationMap.has(originalTag)) {
            const displayTag = translationMap.get(originalTag);
            const origColonIdx = originalTag.indexOf(':');
            const origPrefix = origColonIdx > -1 ? originalTag.slice(0, origColonIdx).trim().toLowerCase() : '';
            const dispColonIdx = displayTag.indexOf(':');
            const dispPrefix = dispColonIdx > -1 ? displayTag.slice(0, dispColonIdx).trim().toLowerCase() : '';
            const displayValue = (origPrefix && dispPrefix === origPrefix)
                ? displayTag.substring(dispColonIdx + 1).trim()
                : displayTag.trim();
            if (displayValue) {
                link.textContent = displayValue;
            }
        }

        // 若為已收藏的標籤，加上星號與視覺高亮提示
        if (savedTagSet.has(originalTag)) {
            applyTagBookmarkVisual(link, true);
        }

        // 注入 Hover 快捷收藏／封鎖按鈕
        const parentDiv = link.closest('.gt, .gtl, .gtw');
        if (parentDiv && !parentDiv.querySelector('.exh-tag-quick-actions')) {
            const actionsSpan = document.createElement('span');
            actionsSpan.className = 'exh-tag-quick-actions';

            const favBtn = document.createElement('button');
            favBtn.type = 'button';
            favBtn.className = 'exh-tag-quick-btn';
            const syncFavBtn = (saved) => {
                favBtn.textContent = saved ? '★' : '☆';
                favBtn.classList.toggle('is-active-fav', saved);
                favBtn.title = saved
                    ? (i18n.tagQuickUnfavTitle || '取消收藏此標籤')
                    : (i18n.tagQuickFavTitle || '快速收藏此標籤');
            };
            syncFavBtn(savedTagSet.has(originalTag));

            favBtn.addEventListener('click', async (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (favBtn.disabled) return;
                favBtn.disabled = true;
                try {
                    if (savedTagSet.has(originalTag)) {
                        const res = await browser.runtime.sendMessage({ type: 'delete_saved_tag', tagOriginal: originalTag }).catch(() => null);
                        if (res?.success) {
                            savedTagSet.delete(originalTag);
                            syncFavBtn(false);
                            applyTagBookmarkVisual(link, false);
                        }
                    } else {
                        const res = await browser.runtime.sendMessage({ type: 'add_saved_tag', tag: originalTag }).catch(() => null);
                        if (res?.success) {
                            savedTagSet.add(originalTag);
                            syncFavBtn(true);
                            applyTagBookmarkVisual(link, true);
                        }
                    }
                } finally {
                    favBtn.disabled = false;
                }
            });

            const blockBtn = document.createElement('button');
            blockBtn.type = 'button';
            blockBtn.className = 'exh-tag-quick-btn';
            const syncBlockBtn = (blocked) => {
                blockBtn.textContent = blocked ? '✓🚫' : '🚫';
                blockBtn.classList.toggle('is-active-block', blocked);
                blockBtn.title = blocked
                    ? (i18n.tagQuickUnblockTitle || '解除封鎖此標籤')
                    : (i18n.tagQuickBlockTitle || '快速封鎖此標籤');
            };
            syncBlockBtn(blockedTagSet.has(originalTag));

            blockBtn.addEventListener('click', async (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (blockBtn.disabled) return;
                blockBtn.disabled = true;
                try {
                    if (blockedTagSet.has(originalTag)) {
                        const res = await browser.runtime.sendMessage({ type: 'remove_blocked_tag', tag: originalTag }).catch(() => null);
                        if (res?.success) {
                            blockedTagSet.delete(originalTag);
                            syncBlockBtn(false);
                        }
                    } else {
                        const res = await browser.runtime.sendMessage({ type: 'add_blocked_tag', tag: originalTag }).catch(() => null);
                        if (res?.success) {
                            blockedTagSet.add(originalTag);
                            syncBlockBtn(true);
                        }
                    }
                } finally {
                    blockBtn.disabled = false;
                }
            });

            actionsSpan.appendChild(favBtn);
            actionsSpan.appendChild(blockBtn);
            parentDiv.appendChild(actionsSpan);
            tagControlMap.set(originalTag, { link, syncFavBtn, syncBlockBtn });
        }
    });

    browser.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local') return;
        if (changes.savedTags) {
            savedTagSet.clear();
            const updatedTags = Array.isArray(changes.savedTags.newValue) ? changes.savedTags.newValue : [];
            for (const t of updatedTags) {
                if (t?.original) savedTagSet.add(t.original);
            }
            for (const [orig, ctrl] of tagControlMap.entries()) {
                if (!ctrl.link.isConnected) continue;
                const isSaved = savedTagSet.has(orig);
                ctrl.syncFavBtn(isSaved);
                applyTagBookmarkVisual(ctrl.link, isSaved);
            }
        }
        if (changes.blockedTags) {
            blockedTagSet.clear();
            const updatedBlocked = Array.isArray(changes.blockedTags.newValue) ? changes.blockedTags.newValue : [];
            for (const t of updatedBlocked) blockedTagSet.add(t);
            for (const [orig, ctrl] of tagControlMap.entries()) {
                if (!ctrl.link.isConnected) continue;
                ctrl.syncBlockBtn(blockedTagSet.has(orig));
            }
        }
    });

    console.log(`[ExH] 已完成 ${tagLinks.length} 個頁面標籤的自訂名稱、收藏標記與快捷操作初始化。`);
}

export function initTagTranslator() {
    if (hasInitializedTagTranslator) {
        console.warn('[ExH] 標籤翻譯模組已初始化，跳過重複執行。');
        return;
    }
    hasInitializedTagTranslator = true;
    runTranslation().catch(err => console.error('[ExH] 執行標籤翻譯時發生錯誤:', err));
    setupInlineUploaderBlockButton().catch(err => console.error('[ExH] 初始化上傳者封鎖按鈕時發生錯誤:', err));
}
