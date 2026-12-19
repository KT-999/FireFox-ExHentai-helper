/**
 * 搜尋增強器模組 (v1.3.6 - 最終修正重複選取與語法問題)
 * - 修正：重寫正規化函式，確保在任何情況下都能正確防止標籤被重複選取。
 * - 修正：確保為含空格標籤添加 '$' 時，該符號被正確放置在引號內部。
 * - 更新：[顯示/隱藏] 連結現在會同時控制搜尋框與標籤列表的可見性。
 * - 新增：為 reclass, male 標籤類別增加配色。
 * - 更新：將標籤搜尋框移至獨立的一行，以解決擁擠問題。
 */
import { getI18nMessages } from './utils.js';

let hasInitializedSearchEnhancer = false;
let hasBoundSearchEnhancerClick = false;
let searchExcludeHintText = '左鍵：加入搜尋 | Alt+左鍵：排除此標籤 (-tag)';

function injectCSS() {
    const styleId = 'exh-search-enhancer-style';
    if (document.getElementById(styleId)) return;

    const css = `
        /* 主容器，移入搜尋框內 */
        #exh-tags-bar {
            margin-top: 10px;
            padding-top: 10px;
            border-top: 1px solid #555;
        }
        .exh-tags-bar-header {
            display: flex;
            flex-wrap: wrap; /* 允許內部元素換行 */
            justify-content: space-between;
            align-items: center;
            margin-bottom: 8px;
            gap: 10px; /* 調整間距 */
        }
        /* 讓連結樣式與網站原生連結一致 */
        #exh-tags-bar-toggle {
            font-size: 10pt;
            color: #999;
            cursor: pointer;
            text-decoration: none;
            flex-shrink: 0; /* 防止切換按鈕被壓縮 */
        }
        #exh-tags-bar-toggle:hover {
            text-decoration: underline;
            color: #ccc;
        }
        .exh-tags-filter-container {
            display: flex;
            align-items: center;
            gap: 5px;
            font-size: 10pt;
            color: #999;
            flex-shrink: 0; /* 防止被壓縮 */
            margin-left: auto; /* 將篩選器推到右邊 */
        }
        /* 讓搜尋框容器佔滿整行，從而實現換行 */
        .exh-tags-search-container {
            flex-basis: 100%; /* 佔滿父容器的整個寬度 */
            order: 3; /* 確保它顯示在最後 */
        }
        #exh-tags-search-input {
            width: 100%;
            padding: 3px 6px;
            font-size: 12px;
            border-radius: 4px;
            border: 1px solid #555;
            background-color: #3a3a3a;
            color: #e0e0e0;
            box-sizing: border-box;
        }
        #exh-tags-search-input:focus {
            outline: none;
            border-color: #777;
        }
        #exh-tags-container {
            display: flex;
            flex-wrap: wrap;
            gap: 8px;
        }
        .exh-search-tag {
            display: inline-block;
            padding: 4px 8px;
            border-radius: 4px;
            font-size: 12px;
            font-weight: 500;
            cursor: pointer;
            transition: transform 0.1s ease-out;
        }
        .exh-search-tag:hover {
            transform: translateY(-1px);
        }
        /* 使用深色模式的標籤顏色 */
        .exh-search-tag--artist { background-color: #4c2a7e; color: #c084fc; }
        .exh-search-tag--group { background-color: #14532d; color: #86efac; }
        .exh-search-tag--parody { background-color: #7f1d1d; color: #fda4af; }
        .exh-search-tag--character { background-color: #1e3a8a; color: #93c5fd; }
        .exh-search-tag--language { background-color: #0c4a6e; color: #7dd3fc; }
        .exh-search-tag--other { background-color: #374151; color: #d1d5db; }
        .exh-search-tag--female { background-color: #831843; color: #f472b6; }
        .exh-search-tag--male { background-color: #164e63; color: #67e8f9; }
        .exh-search-tag--mixed { background-color: #312e81; color: #a5b4fc; }
        .exh-search-tag--cosplay { background-color: #134e4a; color: #5eead4; }
        .exh-search-tag--reclass { background-color: #78350f; color: #fcd34d; }
        .exh-presets-bar {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            gap: 6px;
            margin-bottom: 8px;
            width: 100%;
        }
        .exh-preset-chip {
            display: inline-flex;
            align-items: center;
            gap: 4px;
            padding: 2px 8px;
            border-radius: 999px;
            font-size: 11px;
            background: rgba(59, 130, 246, 0.18);
            border: 1px solid rgba(59, 130, 246, 0.5);
            color: #bfdbfe;
            cursor: pointer;
        }
        .exh-preset-chip:hover {
            background: rgba(59, 130, 246, 0.32);
            color: #fff;
        }
        .exh-preset-delete-btn {
            background: none;
            border: none;
            color: #93c5fd;
            cursor: pointer;
            padding: 0 2px;
            font-size: 12px;
            line-height: 1;
        }
        .exh-preset-delete-btn:hover { color: #f87171; }
        #exh-save-preset-btn {
            background: rgba(255, 255, 255, 0.08);
            color: #ddd;
            border: 1px solid #666;
            border-radius: 4px;
            padding: 2px 8px;
            font-size: 11px;
            cursor: pointer;
        }
        #exh-save-preset-btn:hover { background: rgba(255, 255, 255, 0.18); color: #fff; }
        #exh-preset-name-input {
            width: 140px;
            padding: 2px 6px;
            font-size: 11px;
            border-radius: 4px;
            border: 1px solid #3b82f6;
            background: #2b2b2b;
            color: #fff;
            outline: none;
        }
    `;
    const style = document.createElement('style');
    style.id = styleId;
    style.textContent = css;
    document.head.appendChild(style);
}

/**
 * 正規化標籤字串，移除引號與結尾 '$' 並保留開頭的反向排除負號 '-'
 * @param {string} tagString - 原始或搜尋欄中的標籤字串
 * @returns {string}
 */
function normalizeTag(tagString) {
    let cleaned = String(tagString || '').trim();
    const isExcluded = cleaned.startsWith('-');
    if (isExcluded) {
        cleaned = cleaned.slice(1).trim();
    }
    // 移除所有的引號
    cleaned = cleaned.replace(/"/g, '');
    // 移除結尾的 '$'
    if (cleaned.endsWith('$')) {
        cleaned = cleaned.slice(0, -1);
    }
    return isExcluded ? `-${cleaned}` : cleaned;
}

const VALID_TAG_TYPES = ['artist', 'group', 'parody', 'character', 'language', 'female', 'male', 'mixed', 'cosplay', 'reclass'];

function getTagColorClass(tagKey) {
    const baseKey = (tagKey || '').replace(/^-/, '');
    const type = baseKey.split(':')[0];
    const colorType = VALID_TAG_TYPES.includes(type) ? type : 'other';
    return `exh-search-tag--${colorType}`;
}

function renderTags(allTags, filter, searchTerm, container) {
    while (container.firstChild) {
        container.removeChild(container.firstChild);
    }

    const getTagValue = (tagString) => {
        const colonIndex = tagString.indexOf(':');
        return colonIndex > -1 ? tagString.substring(colonIndex + 1).trim() : tagString;
    };

    const categoryFilteredTags = filter === 'all'
        ? allTags
        : allTags.filter(t => t.original.startsWith(filter + ':'));

    const finalFilteredTags = searchTerm === ''
        ? categoryFilteredTags
        : categoryFilteredTags.filter(t => {
            const originalValue = getTagValue(t.original).toLowerCase();
            const displayValue = getTagValue(t.display).toLowerCase();
            return originalValue.includes(searchTerm) || displayValue.includes(searchTerm);
        });

    if (finalFilteredTags.length === 0) return;

    const fragment = document.createDocumentFragment();
    finalFilteredTags.forEach(tag => {
        const tagEl = document.createElement('span');
        tagEl.className = `exh-search-tag ${getTagColorClass(tag.original)}`;
        tagEl.textContent = tag.display;
        tagEl.dataset.tag = tag.original;
        tagEl.title = searchExcludeHintText;
        fragment.appendChild(tagEl);
    });
    container.appendChild(fragment);
}

const selectedSearchTags = new Set();

// 與現有書籤排序規則一致：language → parody → group → artist → 其他(字母序)
const BOOKMARK_CATEGORY_ORDER = ['language', 'parody', 'group', 'artist'];

function compareTagKeys(aKey, bKey) {
    const cleanA = (aKey || '').replace(/^-/, '');
    const cleanB = (bKey || '').replace(/^-/, '');
    const typeA = cleanA.split(':')[0];
    const typeB = cleanB.split(':')[0];

    const indexA = BOOKMARK_CATEGORY_ORDER.indexOf(typeA);
    const indexB = BOOKMARK_CATEGORY_ORDER.indexOf(typeB);

    const orderA = indexA === -1 ? BOOKMARK_CATEGORY_ORDER.length : indexA;
    const orderB = indexB === -1 ? BOOKMARK_CATEGORY_ORDER.length : indexB;

    if (orderA !== orderB) return orderA - orderB;
    return cleanA.localeCompare(cleanB);
}

function sortSelectedTagChips(selectedContainer) {
    if (!selectedContainer) return;

    const chips = Array.from(selectedContainer.querySelectorAll('.exh-selected-tag'));
    chips.sort((a, b) => compareTagKeys(a.dataset.tag, b.dataset.tag));

    for (const chip of chips) selectedContainer.appendChild(chip);
}

function injectSelectedTagCSS() {
    const styleId = 'exh-selected-tags-style';
    if (document.getElementById(styleId)) return;

    const style = document.createElement('style');
    style.id = styleId;
    style.textContent = `
        /* 讓拼圖區 + 搜尋框在同一欄，且靠左 */
        .exh-tags-search-container {
            display: flex;
            flex-direction: column;
            align-items: flex-start;
            gap: 6px; /* 拼圖區與 input 的距離 */
        }

        /* 拼圖容器 */
        .exh-selected-tags {
            display: flex;
            flex-wrap: wrap;
            gap: 6px;
            justify-content: flex-start;
            width: 100%;
            padding-top: 2px;
        }

        /* 拼圖本體 */
        .exh-selected-tag {
            position: relative;
            display: inline-flex;
            align-items: center;
            padding: 3px 10px 3px 12px;
            border-radius: 999px;
            font-size: 12px;
            font-weight: 600;
            cursor: pointer;
            user-select: none;
            line-height: 1.5;

            /* 不指定主色，避免蓋掉套用的 background/color */
            border: 1px solid rgba(0, 0, 0, 0.25);
            box-shadow: 0 1px 0 rgba(0,0,0,0.25);
            transition: transform 120ms ease, filter 120ms ease, box-shadow 120ms ease;
            will-change: transform;
        }

        /* 拼圖凹凸：左側小凸點（像拼圖扣件） */
        .exh-selected-tag::before {
            content: '';
            position: absolute;
            left: -6px;
            top: 50%;
            transform: translateY(-50%);
            width: 12px;
            height: 12px;
            border-radius: 999px;
            background: inherit; /* 跟拼圖同色 */
            box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.25);
        }

        /* 右側顯示 ✕（點擊整塊即可移除） */
        .exh-selected-tag::after {
            content: '✕';
            margin-left: 6px;
            font-size: 11px;
            opacity: 0.75;
        }

        .exh-selected-tag:hover {
            transform: translateY(-1px);
            filter: brightness(1.05);
            box-shadow: 0 6px 16px rgba(0,0,0,0.28);
        }

        .exh-selected-tag:hover::after {
            opacity: 1;
        }

        .exh-selected-tag:active {
            transform: translateY(0px) scale(0.99);
            filter: brightness(1.0);
            box-shadow: 0 2px 6px rgba(0,0,0,0.22);
        }

        .exh-selected-tag--excluded {
            border: 1.5px dashed #ef4444 !important;
            box-shadow: 0 0 0 1px rgba(239, 68, 68, 0.35);
        }

        .exh-selected-tag--excluded::before {
            box-shadow: inset 0 0 0 1.5px #ef4444;
        }
    `;
    document.head.appendChild(style);
}

function getFSearchInput() {
    return document.getElementById('f_search') || document.querySelector('input[name="f_search"]');
}

function parseSearchTerms(value) {
    const v = (value || '').trim();
    if (!v) return [];
    return v.match(/[-~]?[a-zA-Z0-9_]+:"[^"]+"\$?|[-~]?"[^"]+"\$?|[^\s"]+\$?/g) || [];
}

/**
 * 在容器內依據 data-tag 屬性精確尋找標籤元素，避免 CSS 選擇器字串注入或換行語法例外
 * @param {ParentNode} container - 搜尋範圍容器
 * @param {string} selectorClass - 目標元素 class 選擇器
 * @param {string} tagValue - 精確比對的 data-tag 值
 * @returns {HTMLElement|null}
 */
function findElementByDataTag(container, selectorClass, tagValue) {
    if (!container) return null;
    const nodes = container.querySelectorAll(selectorClass);
    for (const node of nodes) {
        if (node.dataset.tag === tagValue) return node;
    }
    return null;
}

/**
 * 將 f_search 的單一搜尋條件轉回正規 tagKey（支援反向排除前綴 '-'，例如 -female:"ntr$" -> -female:ntr）
 * @param {string} term - 搜尋框中的單一詞彙
 * @returns {string|null}
 */
function termToTagKey(term) {
    if (!term) return null;
    let t = term.trim();
    const isExcluded = t.startsWith('-');
    if (isExcluded) {
        t = t.slice(1).trim();
    }

    // 分離 type 與 value
    const colonIndex = t.indexOf(':');
    let type = null;
    let value = t;

    if (colonIndex > -1) {
        type = t.slice(0, colonIndex).trim();
        value = t.slice(colonIndex + 1).trim();
    }

    // 去掉引號
    if (value.startsWith('"') && value.endsWith('"')) {
        value = value.slice(1, -1);
    }

    // 去掉尾端 $
    if (value.endsWith('$')) value = value.slice(0, -1);

    // 再次清理殘留引號（保險）
    value = value.replace(/"/g, '').trim();

    if (!value) return null;
    const baseKey = type ? `${type}:${value}` : value;
    return isExcluded ? `-${baseKey}` : baseKey;
}

function ensureSelectedTagsContainer() {
    const searchContainer = document.querySelector('.exh-tags-search-container');
    if (!searchContainer) return null;

    let selectedTags = searchContainer.querySelector('.exh-selected-tags');
    if (selectedTags) return selectedTags;

    selectedTags = document.createElement('div');
    selectedTags.className = 'exh-selected-tags';

    // 插在 input 前面，避免影響外層結構
    searchContainer.prepend(selectedTags);

    return selectedTags;
}

function applyTagColorsFromSource(sourceEl, targetEl) {
    if (!sourceEl || !targetEl) return;
    try {
        const cs = getComputedStyle(sourceEl);
        targetEl.style.backgroundColor = cs.backgroundColor;
        targetEl.style.color = cs.color;
        targetEl.style.borderColor = cs.borderColor;
        if (cs.borderStyle && cs.borderStyle !== 'none') {
            targetEl.style.borderStyle = cs.borderStyle;
            targetEl.style.borderWidth = cs.borderWidth;
        }
    } catch (_) {}
}

/**
 * 建立並插入已選取標籤的拼圖元素（支援一般加入與反向排除模式）
 * @param {string} tagKey - 原始標籤鍵值
 * @param {string} displayText - 顯示文字
 * @param {HTMLElement|null} sourceEl - 來源標籤 DOM 元素（可選）
 * @param {boolean} [isExcluded=false] - 是否為反向排除標籤 (-tag)
 */
function createAndAppendSelectedChip(tagKey, displayText, sourceEl = null, isExcluded = false) {
    const selectedContainer = ensureSelectedTagsContainer();
    if (!selectedContainer || !tagKey) return;

    const baseTagKey = tagKey.replace(/^-/, '');
    const effectiveKey = isExcluded ? `-${baseTagKey}` : baseTagKey;
    const normKey = normalizeTag(effectiveKey);
    const oppositeKey = isExcluded ? baseTagKey : `-${baseTagKey}`;
    const oppositeNormKey = normalizeTag(oppositeKey);

    // 若同一標籤已以相反模式存在，先移除舊拼圖再切換至新模式
    if (selectedSearchTags.has(oppositeNormKey)) {
        selectedSearchTags.delete(oppositeNormKey);
        const oldChip = findElementByDataTag(selectedContainer, '.exh-selected-tag', oppositeKey);
        if (oldChip) oldChip.remove();
    }

    if (
        findElementByDataTag(selectedContainer, '.exh-selected-tag', effectiveKey) ||
        selectedSearchTags.has(normKey)
    ) {
        return;
    }

    const chip = document.createElement('span');
    chip.className = `exh-selected-tag ${getTagColorClass(baseTagKey)}${isExcluded ? ' exh-selected-tag--excluded' : ''}`;
    chip.dataset.tag = effectiveKey;
    chip.dataset.excluded = String(Boolean(isExcluded));
    const baseLabel = displayText || baseTagKey;
    chip.textContent = isExcluded ? `🚫 ${baseLabel}` : baseLabel;

    if (sourceEl) {
        applyTagColorsFromSource(sourceEl, chip);
    }

    selectedSearchTags.add(normKey);

    chip.addEventListener('click', (ev) => {
        ev.stopPropagation();
        selectedSearchTags.delete(normKey);
        chip.remove();
        removeTagFromFSearch(effectiveKey);
        sortSelectedTagChips(selectedContainer);
    });

    selectedContainer.appendChild(chip);
    sortSelectedTagChips(selectedContainer);
}

// 依 f_search 還原拼圖（只還原「已儲存標籤」中存在的 tag，並支援反向排除標籤）
function restoreSelectedChipsFromFSearch(savedTags) {
    const input = getFSearchInput();
    if (!input) return;

    const terms = parseSearchTerms(input.value);
    if (!terms.length) return;

    const savedMap = new Map(savedTags.map(t => [normalizeTag(t.original), t]));

    for (const term of terms) {
        const key = termToTagKey(term);
        if (!key) continue;

        const isExcluded = key.startsWith('-');
        const baseKey = isExcluded ? key.slice(1) : key;
        const normBaseKey = normalizeTag(baseKey);
        const savedTagObj = savedMap.get(normBaseKey);
        if (!savedTagObj) continue; // 只顯示「已儲存」的

        const source = findElementByDataTag(document, '.exh-search-tag', savedTagObj.original);

        createAndAppendSelectedChip(
            savedTagObj.original,
            source ? source.textContent : savedTagObj.display,
            source,
            isExcluded
        );
    }
}

function setFSearchValue(terms) {
    const input = getFSearchInput();
    if (!input) return;

    input.value = terms.join(' ').trim();
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
}

/**
 * 將指定標籤加入搜尋欄 f_search（支援一般與反向排除 -tag$ 模式）
 * @param {string} tagText - 原始標籤文字
 * @param {boolean} [isExcluded=false] - 是否以反向排除模式加入
 */
function addTagToFSearch(tagText, isExcluded = false) {
    const input = getFSearchInput();
    if (!input || !tagText) return;

    const baseTagText = tagText.replace(/^-/, '').trim();
    const targetTagWithSign = isExcluded ? `-${baseTagText}` : baseTagText;
    const oppositeTagWithSign = isExcluded ? baseTagText : `-${baseTagText}`;

    const currentSearchValue = input.value.trim();
    const normalizedTagToAdd = normalizeTag(targetTagWithSign);
    const normalizedOpposite = normalizeTag(oppositeTagWithSign);
    const searchTerms = parseSearchTerms(currentSearchValue);

    const exists = searchTerms.some(term => normalizeTag(term) === normalizedTagToAdd);
    if (exists) return;

    // 移除同一標籤相反模式的舊條件，避免搜尋欄同時出現 tag$ 與 -tag$
    const cleanedTerms = searchTerms.filter(term => normalizeTag(term) !== normalizedOpposite);

    const colonIndex = baseTagText.indexOf(':');
    const type = colonIndex > -1 ? baseTagText.substring(0, colonIndex).trim() : null;
    const value = colonIndex > -1 ? baseTagText.substring(colonIndex + 1).trim() : baseTagText.trim();
    const prefix = isExcluded ? '-' : '';

    let searchTermToAdd;
    if (/\s/.test(value)) {
        // $ 必須在引號內
        searchTermToAdd = type ? `${prefix}${type}:"${value}$"` : `${prefix}"${value}$"`;
    } else {
        searchTermToAdd = type ? `${prefix}${type}:${value}$` : `${prefix}${value}$`;
    }

    const nextTerms = cleanedTerms.length > 0 ? [...cleanedTerms, searchTermToAdd] : [searchTermToAdd];
    setFSearchValue(nextTerms);
}

function removeTagFromFSearch(tagText) {
    const input = getFSearchInput();
    if (!input || !tagText) return;

    const current = input.value.trim();
    const terms = parseSearchTerms(current);
    if (terms.length === 0) return;

    const normalizedToRemove = normalizeTag(tagText);
    const nextTerms = terms.filter(t => normalizeTag(t) !== normalizedToRemove);
    setFSearchValue(nextTerms);
}

/**
 * 渲染常用搜尋組合列，支援一鍵套用、新增儲存目前搜尋與刪除組合
 * @param {HTMLElement} presetsBar - 搜尋組合容器元素
 * @param {Array<object>} savedTags - 已儲存標籤清單（用於套用後同步拼圖）
 * @param {object} messages - 多語系文字物件
 */
async function renderSearchPresetsBar(presetsBar, savedTags, messages) {
    while (presetsBar.firstChild) presetsBar.removeChild(presetsBar.firstChild);

    const res = await browser.runtime.sendMessage({ type: 'get_search_presets' }).catch(() => ({ presets: [] }));
    const presets = res?.presets || [];

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.id = 'exh-save-preset-btn';
    saveBtn.textContent = messages.saveSearchPresetBtn || '💾 儲存目前搜尋';
    saveBtn.addEventListener('click', () => {
        const fSearch = getFSearchInput();
        const currentQuery = (fSearch?.value || '').trim();
        if (!currentQuery || presetsBar.querySelector('#exh-preset-name-input')) return;

        const nameInput = document.createElement('input');
        nameInput.type = 'text';
        nameInput.id = 'exh-preset-name-input';
        nameInput.placeholder = messages.searchPresetNamePlaceholder || '輸入組合名稱並按 Enter...';

        let done = false;
        const finish = async (shouldSave) => {
            if (done) return;
            done = true;
            const name = nameInput.value.trim();
            nameInput.remove();
            if (shouldSave && name) {
                await browser.runtime.sendMessage({
                    type: 'save_search_preset',
                    name,
                    query: currentQuery
                }).catch(() => {});
                await renderSearchPresetsBar(presetsBar, savedTags, messages);
            }
        };

        nameInput.addEventListener('keydown', (ev) => {
            ev.stopPropagation();
            if (ev.key === 'Enter') {
                ev.preventDefault();
                finish(true);
            } else if (ev.key === 'Escape') {
                finish(false);
            }
        });
        nameInput.addEventListener('blur', () => finish(false));
        saveBtn.insertAdjacentElement('afterend', nameInput);
        nameInput.focus();
    });
    presetsBar.appendChild(saveBtn);

    presets.forEach(preset => {
        const chip = document.createElement('span');
        chip.className = 'exh-preset-chip';
        chip.title = preset.query;

        const label = document.createElement('span');
        label.textContent = `📌 ${preset.name}`;
        chip.appendChild(label);

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'exh-preset-delete-btn';
        delBtn.textContent = '×';
        delBtn.title = messages.deleteSearchPresetTitle || '刪除此搜尋組合';
        delBtn.addEventListener('click', async (ev) => {
            ev.stopPropagation();
            await browser.runtime.sendMessage({ type: 'delete_search_preset', presetId: preset.id }).catch(() => {});
            await renderSearchPresetsBar(presetsBar, savedTags, messages);
        });
        chip.appendChild(delBtn);

        chip.addEventListener('click', () => {
            const input = getFSearchInput();
            if (!input) return;
            input.value = preset.query;
            input.dispatchEvent(new Event('input', { bubbles: true }));
            input.dispatchEvent(new Event('change', { bubbles: true }));

            selectedSearchTags.clear();
            const selContainer = document.querySelector('.exh-selected-tags');
            if (selContainer) selContainer.innerHTML = '';
            restoreSelectedChipsFromFSearch(savedTags);
        });

        presetsBar.appendChild(chip);
    });
}

async function createUI() {
    const searchInput = getFSearchInput();
    if (!searchInput || !searchInput.parentElement || document.getElementById('exh-tags-bar')) return;

    const messages = await getI18nMessages([
        'toggleSavedTags', 'filterByCategory', 'filterShowAll',
        'searchTagsPlaceholder', 'searchExcludeTagHint',
        'saveSearchPresetBtn', 'searchPresetNamePlaceholder', 'deleteSearchPresetTitle'
    ]);
    if (messages.searchExcludeTagHint) {
        searchExcludeHintText = messages.searchExcludeTagHint;
    }

    const tagsRes = await browser.runtime.sendMessage({ type: 'get_saved_tags' }).catch(() => ({ tags: [] }));
    const tags = tagsRes?.tags || [];

    if (!searchInput.isConnected || !searchInput.parentElement || document.getElementById('exh-tags-bar')) return;

    tags.sort((a, b) => compareTagKeys(a.original, b.original));

    const bar = document.createElement('div');
    bar.id = 'exh-tags-bar';

    const header = document.createElement('div');
    header.className = 'exh-tags-bar-header';

    const toggle = document.createElement('a');
    toggle.id = 'exh-tags-bar-toggle';
    toggle.href = '#';
    toggle.textContent = messages.toggleSavedTags || '[Show/Hide Saved Tags]';

    const filterContainer = document.createElement('div');
    filterContainer.className = 'exh-tags-filter-container';

    const filterLabel = document.createElement('label');
    filterLabel.htmlFor = 'exh-tags-filter-select';
    filterLabel.textContent = messages.filterByCategory || 'Filter by category:';

    const filterSelect = document.createElement('select');
    filterSelect.id = 'exh-tags-filter-select';

    const searchContainer = document.createElement('div');
    searchContainer.className = 'exh-tags-search-container';
    const tagSearchInput = document.createElement('input');
    tagSearchInput.type = 'search';
    tagSearchInput.id = 'exh-tags-search-input';
    tagSearchInput.placeholder = messages.searchTagsPlaceholder || 'Search tags...';
    searchContainer.appendChild(tagSearchInput);
    searchContainer.style.display = 'none';

    const container = document.createElement('div');
    container.id = 'exh-tags-container';
    container.style.display = 'none';

    toggle.addEventListener('click', (e) => {
        e.preventDefault();
        const isHidden = container.style.display === 'none';
        searchContainer.style.display = isHidden ? 'flex' : 'none';
        container.style.display = isHidden ? 'flex' : 'none';
        if (isHidden) {
            restoreSelectedChipsFromFSearch(tags);
        }
    });

    const categories = [...new Set(tags.map(t => t.original.split(':')[0]))];
    categories.sort((a, b) => compareTagKeys(a, b));

    const showAllOption = document.createElement('option');
    showAllOption.value = 'all';
    showAllOption.textContent = messages.filterShowAll || 'Show All';
    filterSelect.appendChild(showAllOption);
    categories.forEach(cat => {
        const option = document.createElement('option');
        option.value = cat;
        option.textContent = cat;
        filterSelect.appendChild(option);
    });

    const updateRender = () => {
        const category = filterSelect.value;
        const term = tagSearchInput.value.toLowerCase().trim();
        renderTags(tags, category, term, container);
    };

    filterSelect.addEventListener('change', updateRender);
    tagSearchInput.addEventListener('input', updateRender);

    // 使用者手動編輯搜尋欄時同步更新已選標籤拼圖，避免狀態不同步
    searchInput.addEventListener('input', () => {
        const selContainer = document.querySelector('.exh-selected-tags');
        if (!selContainer) return;
        const currentTerms = new Set(parseSearchTerms(searchInput.value).map(t => normalizeTag(t)));
        Array.from(selContainer.querySelectorAll('.exh-selected-tag')).forEach(chip => {
            const chipKey = chip.dataset.tag || '';
            const normChip = normalizeTag(chipKey);
            if (!currentTerms.has(normChip)) {
                selectedSearchTags.delete(normChip);
                chip.remove();
            }
        });
    });

    filterContainer.appendChild(filterLabel);
    filterContainer.appendChild(filterSelect);

    header.appendChild(toggle);
    header.appendChild(filterContainer);
    header.appendChild(searchContainer);

    const presetsBar = document.createElement('div');
    presetsBar.className = 'exh-presets-bar';

    bar.appendChild(header);
    bar.appendChild(presetsBar);
    bar.appendChild(container);

    searchInput.parentElement.insertAdjacentElement('afterend', bar);

    renderTags(tags, 'all', '', container);
    restoreSelectedChipsFromFSearch(tags);
    renderSearchPresetsBar(presetsBar, tags, messages || {});
}

/**
 * 處理搜尋增強器標籤的左鍵（加入）或 Alt+左鍵／右鍵（反向排除）點擊事件
 * @param {MouseEvent} e - 滑鼠事件物件
 */
function handleSearchTagClick(e) {
    const tagEl = e.target.closest('.exh-search-tag');
    if (!tagEl) return;

    const tagKey = tagEl.dataset.tag;
    if (!tagKey) return;

    const isExcluded = e.type === 'contextmenu' || e.altKey === true;
    if (isExcluded) {
        e.preventDefault();
    }

    addTagToFSearch(tagKey, isExcluded);
    createAndAppendSelectedChip(tagKey, tagEl.textContent, tagEl, isExcluded);
}

export function initSearchEnhancer() {
    if (hasInitializedSearchEnhancer) {
        console.warn('[ExH] 搜尋增強器模組已初始化，跳過重複執行。');
        return;
    }
    hasInitializedSearchEnhancer = true;
    injectCSS();
    injectSelectedTagCSS();
    createUI();
    if (!hasBoundSearchEnhancerClick) {
        document.addEventListener('click', handleSearchTagClick);
        document.addEventListener('contextmenu', handleSearchTagClick);
        hasBoundSearchEnhancerClick = true;
    }
}
