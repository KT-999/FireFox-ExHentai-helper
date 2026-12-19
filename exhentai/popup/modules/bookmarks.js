// popup/modules/bookmarks.js
import { getMessage, clearElement, showConfirmationModal } from './ui.js';

const tagListContainer = document.getElementById('tag-list');
const tagFilterSelect = document.getElementById('tag-filter-select');
const tagSearchInput = document.getElementById('tag-search-input');
const blockedUploadersListContainer = document.getElementById('blocked-uploaders-list');
const blockedTagsListContainer = document.getElementById('blocked-tags-list');
let savedTagsRenderGen = 0;
let blockedUploadersRenderGen = 0;
let blockedTagsRenderGen = 0;


export const renderSavedTags = async () => {
    const currentGen = ++savedTagsRenderGen;
    const { tags = [] } = (await browser.runtime.sendMessage({ type: 'get_saved_tags' }).catch(() => ({ tags: [] }))) || {};
    if (currentGen !== savedTagsRenderGen) return;

    const categoryOrder = ['language', 'parody', 'group', 'artist'];
    tags.sort((a, b) => {
        const typeA = a.original.split(':')[0];
        const typeB = b.original.split(':')[0];
        const indexA = categoryOrder.indexOf(typeA);
        const indexB = categoryOrder.indexOf(typeB);
        const orderA = indexA === -1 ? categoryOrder.length : indexA;
        const orderB = indexB === -1 ? categoryOrder.length : indexB;
        if (orderA !== orderB) return orderA - orderB;
        return a.original.localeCompare(b.original);
    });

    const getTagValue = (tagString) => {
        const colonIndex = tagString.indexOf(':');
        return colonIndex > -1 ? tagString.substring(colonIndex + 1).trim() : tagString;
    };

    let categoryFilter = tagFilterSelect.value || 'all';
    const searchTerm = tagSearchInput.value.toLowerCase().trim();

    if (searchTerm === '') {
        const categories = [...new Set(tags.map(t => (t.original.includes(':') ? t.original.split(':')[0] : 'other')))];
        categories.sort((a, b) => {
            const indexA = categoryOrder.indexOf(a);
            const indexB = categoryOrder.indexOf(b);
            const orderA = indexA === -1 ? categoryOrder.length : indexA;
            const orderB = indexB === -1 ? categoryOrder.length : indexB;
            if (orderA !== orderB) return orderA - orderB;
            return a.localeCompare(b);
        });

        const currentFilterValue = categoryFilter;
        clearElement(tagFilterSelect);

        const showAllOption = document.createElement('option');
        showAllOption.value = 'all';
        showAllOption.textContent = getMessage("filterShowAll");
        tagFilterSelect.appendChild(showAllOption);

        categories.forEach(cat => {
            const option = document.createElement('option');
            option.value = cat;
            option.textContent = cat;
            tagFilterSelect.appendChild(option);
        });
        const validFilterValues = new Set(['all', ...categories]);
        categoryFilter = validFilterValues.has(currentFilterValue) ? currentFilterValue : 'all';
        tagFilterSelect.value = categoryFilter;
    }

    const categoryFilteredTags = categoryFilter === 'all'
        ? tags
        : tags.filter(t => {
            if (t.original.includes(':')) {
                return t.original.startsWith(categoryFilter + ':');
            }
            return categoryFilter === 'other';
        });

    const finalFilteredTags = searchTerm === ''
        ? categoryFilteredTags
        : categoryFilteredTags.filter(t => {
            const originalValue = getTagValue(t.original).toLowerCase();
            const displayValue = getTagValue(t.display).toLowerCase();
            return originalValue.includes(searchTerm) || displayValue.includes(searchTerm);
        });

    clearElement(tagListContainer);
    if (!finalFilteredTags || finalFilteredTags.length === 0) {
        const p = document.createElement('p');
        p.className = 'empty-message';
        p.textContent = getMessage("bookmarksEmpty");
        tagListContainer.appendChild(p);
        return;
    }

    const fragment = document.createDocumentFragment();
    for (const tag of finalFilteredTags) {
        const tagItem = document.createElement('div');
        const type = tag.original.split(':')[0];
        const validTypes = ['artist', 'group', 'parody', 'character', 'language', 'female', 'male', 'mixed', 'cosplay', 'reclass'];
        const colorType = validTypes.includes(type) ? type : 'other';
        tagItem.className = `tag-item tag-item--${colorType}`;
        const namesWrapper = document.createElement('div');
        namesWrapper.className = 'tag-item-names';
        const originalLink = document.createElement('a');
        originalLink.className = 'tag-original-link';
        originalLink.href = `https://exhentai.org/tag/${encodeURIComponent(tag.original).replace(/%20/g, '+')}`;
        originalLink.target = '_blank';
        originalLink.title = getMessage('goToTagPageTitle', { tag: tag.original });
        originalLink.textContent = tag.original;
        namesWrapper.appendChild(originalLink);
        const displayWrapper = document.createElement('div');
        displayWrapper.className = 'tag-display-wrapper';
        if (tag.original !== tag.display) {
            const displayText = document.createElement('span');
            displayText.className = 'tag-display-text';
            const origColonIdx = tag.original.indexOf(':');
            const origPrefix = origColonIdx > -1 ? tag.original.slice(0, origColonIdx).trim().toLowerCase() : '';
            const dispColonIdx = tag.display.indexOf(':');
            const dispPrefix = dispColonIdx > -1 ? tag.display.slice(0, dispColonIdx).trim().toLowerCase() : '';
            const displayLabel = (origPrefix && dispPrefix === origPrefix)
                ? tag.display.slice(dispColonIdx + 1).trim()
                : tag.display.trim();
            displayText.textContent = `(${displayLabel})`;
            displayWrapper.appendChild(displayText);
        }
        namesWrapper.appendChild(displayWrapper);
        tagItem.appendChild(namesWrapper);
        const actionsWrapper = document.createElement('div');
        actionsWrapper.className = 'tag-item-actions';
        const editBtn = document.createElement('button');
        editBtn.className = 'tag-item-btn';
        editBtn.textContent = '✎';
        editBtn.title = getMessage('editDisplayNameTitle');
        editBtn.dataset.action = 'edit';
        editBtn.dataset.originalTag = tag.original;
        editBtn.dataset.currentDisplay = tag.display;
        actionsWrapper.appendChild(editBtn);
        const deleteBtn = document.createElement('button');
        deleteBtn.className = 'tag-item-btn';
        deleteBtn.textContent = '×';
        deleteBtn.title = getMessage('deleteTagTitle');
        deleteBtn.dataset.action = 'delete';
        deleteBtn.dataset.originalTag = tag.original;
        actionsWrapper.appendChild(deleteBtn);
        tagItem.appendChild(actionsWrapper);
        fragment.appendChild(tagItem);
    }
    tagListContainer.appendChild(fragment);
};

export const renderBlockedUploaders = async () => {
    const currentGen = ++blockedUploadersRenderGen;
    const { uploaders } = (await browser.runtime.sendMessage({ type: 'get_blocked_uploaders' }).catch(() => ({ uploaders: [] }))) || {};
    if (currentGen !== blockedUploadersRenderGen) return;
    clearElement(blockedUploadersListContainer);

    if (!uploaders || uploaders.length === 0) {
        const p = document.createElement('p');
        p.className = 'empty-message';
        p.textContent = getMessage("blockedUploadersEmpty") || "無被隱藏的上傳者";
        blockedUploadersListContainer.appendChild(p);
        return;
    }

    const fragment = document.createDocumentFragment();
    for (const uploader of uploaders) {
        const item = document.createElement('div');
        item.className = 'tag-item tag-item--other';
        
        const namesWrapper = document.createElement('div');
        namesWrapper.className = 'tag-item-names';
        const nameText = document.createElement('span');
        nameText.textContent = uploader;
        namesWrapper.appendChild(nameText);
        item.appendChild(namesWrapper);

        const actionsWrapper = document.createElement('div');
        actionsWrapper.className = 'tag-item-actions';
        const deleteBtn = document.createElement('button');
        deleteBtn.className = 'tag-item-btn';
        deleteBtn.textContent = '×';
        deleteBtn.title = getMessage("unblockButton") || '解除封鎖';
        deleteBtn.dataset.uploader = uploader;
        actionsWrapper.appendChild(deleteBtn);
        item.appendChild(actionsWrapper);

        fragment.appendChild(item);
    }
    blockedUploadersListContainer.appendChild(fragment);
};

/**
 * 渲染被封鎖的標籤清單
 */
export const renderBlockedTags = async () => {
    if (!blockedTagsListContainer) return;
    const currentGen = ++blockedTagsRenderGen;
    const { blockedTags } = (await browser.runtime.sendMessage({ type: 'get_blocked_tags' }).catch(() => ({ blockedTags: [] }))) || {};
    if (currentGen !== blockedTagsRenderGen) return;
    clearElement(blockedTagsListContainer);

    if (!blockedTags || blockedTags.length === 0) {
        const p = document.createElement('p');
        p.className = 'empty-message';
        p.textContent = getMessage("blockedTagsEmpty") || "無被封鎖的標籤。";
        blockedTagsListContainer.appendChild(p);
        return;
    }

    const fragment = document.createDocumentFragment();
    for (const tag of blockedTags) {
        const item = document.createElement('div');
        const type = tag.split(':')[0];
        const validTypes = ['artist', 'group', 'parody', 'character', 'language', 'female', 'male', 'mixed', 'cosplay', 'reclass'];
        const colorType = validTypes.includes(type) ? type : 'other';
        item.className = `tag-item tag-item--${colorType}`;

        const namesWrapper = document.createElement('div');
        namesWrapper.className = 'tag-item-names';
        const nameText = document.createElement('span');
        nameText.textContent = tag;
        namesWrapper.appendChild(nameText);
        item.appendChild(namesWrapper);

        const actionsWrapper = document.createElement('div');
        actionsWrapper.className = 'tag-item-actions';
        const deleteBtn = document.createElement('button');
        deleteBtn.className = 'tag-item-btn';
        deleteBtn.textContent = '×';
        deleteBtn.title = getMessage("unblockButton") || '解除封鎖';
        deleteBtn.dataset.blockedTag = tag;
        actionsWrapper.appendChild(deleteBtn);
        item.appendChild(actionsWrapper);

        fragment.appendChild(item);
    }
    blockedTagsListContainer.appendChild(fragment);
};

/**
 * 擷取標籤字串中冒號後的純名稱（若無分類前綴則回傳修剪後的原字串）
 * @param {string} tagStr - 原始或顯示標籤字串
 * @returns {string}
 */
const extractTagValue = (tagStr) => {
    const colonIdx = tagStr.indexOf(':');
    return colonIdx > -1 ? tagStr.slice(colonIdx + 1).trim() : tagStr.trim();
};

const handleEditTag = (editBtn) => {
    const namesWrapper = editBtn.closest('.tag-item').querySelector('.tag-item-names');
    const displayWrapper = namesWrapper.querySelector('.tag-display-wrapper');
    const originalTag = editBtn.dataset.originalTag;
    const currentDisplay = editBtn.dataset.currentDisplay;

    const defaultTagValue = extractTagValue(originalTag); // 例如 "language:chinese" -> "chinese"
    const hasNamespace = originalTag.includes(':');
    const currentText = (originalTag === currentDisplay)
        ? defaultTagValue
        : (hasNamespace ? extractTagValue(currentDisplay) : currentDisplay.trim());

    const input = document.createElement('input');
    input.type = 'text';
    input.value = currentText;
    input.className = 'tag-edit-input';

    clearElement(displayWrapper);
    displayWrapper.appendChild(input);
    input.focus();
    input.select();

    let isHandled = false;
    const saveEdit = async () => {
        if (isHandled) return;
        isHandled = true;

        const newName = input.value.trim();
        let finalDisplayName = originalTag;
        if (newName && newName !== defaultTagValue) {
            const colonIdx = originalTag.indexOf(':');
            if (colonIdx > -1) {
                const type = originalTag.slice(0, colonIdx);
                finalDisplayName = `${type}: ${newName}`;
            } else {
                finalDisplayName = newName;
            }
        }

        if (finalDisplayName !== currentDisplay) {
            await browser.runtime.sendMessage({
                type: 'update_saved_tag',
                tag: { original: originalTag, display: finalDisplayName }
            });
        }
        await renderSavedTags();
    };

    input.addEventListener('blur', saveEdit);
    input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            saveEdit();
        }
        if (e.key === 'Escape') {
            isHandled = true;
            renderSavedTags();
        }
    });
};

const handleDeleteTagItem = async (deleteBtn) => {
    const tagOriginalToDelete = deleteBtn.dataset.originalTag;
    if (tagOriginalToDelete) {
        await browser.runtime.sendMessage({ type: 'delete_saved_tag', tagOriginal: tagOriginalToDelete });
        await renderSavedTags();
    }
};

const handleUnblockUploader = async (deleteBtn) => {
    const uploader = deleteBtn.dataset.uploader;
    if (uploader) {
        await browser.runtime.sendMessage({ type: 'remove_blocked_uploader', uploader });
        await renderBlockedUploaders();
    }
};

const handleUnblockTag = async (deleteBtn) => {
    const tag = deleteBtn.dataset.blockedTag;
    if (tag) {
        await browser.runtime.sendMessage({ type: 'remove_blocked_tag', tag });
        await renderBlockedTags();
    }
};

const handleClearTags = async () => {
    const confirmed = await showConfirmationModal(
        getMessage('confirmClearBookmarksTitle'),
        getMessage('confirmClearBookmarksMessage')
    );
    if (confirmed) {
        await browser.runtime.sendMessage({ type: 'clear_saved_tags' });
        await renderSavedTags();
    }
};

const openIoPage = async () => {
    const ioUrl = browser.runtime.getURL('popup/tags_io.html');
    try {
        const [currentTab] = await browser.tabs.query({ active: true, currentWindow: true });
        browser.tabs.create({
            url: ioUrl,
            index: currentTab ? currentTab.index + 1 : undefined
        });
    } catch (error) {
        console.error("開啟分頁時發生錯誤:", error);
        browser.tabs.create({ url: ioUrl });
    }
};

export const initBookmarks = () => {
    tagFilterSelect.addEventListener('change', renderSavedTags);
    tagSearchInput.addEventListener('input', renderSavedTags);

    document.getElementById('clear-tags-button').addEventListener('click', handleClearTags);
    tagListContainer.addEventListener('click', (e) => {
        const editBtn = e.target.closest('.tag-item-btn[data-action="edit"]');
        const deleteBtn = e.target.closest('.tag-item-btn[data-action="delete"]');
        if (editBtn) {
            e.preventDefault(); e.stopPropagation();
            handleEditTag(editBtn);
        }
        if (deleteBtn) {
            e.preventDefault(); e.stopPropagation();
            handleDeleteTagItem(deleteBtn);
        }
    });

    blockedUploadersListContainer.addEventListener('click', (e) => {
        const deleteBtn = e.target.closest('.tag-item-btn');
        if (deleteBtn && deleteBtn.dataset.uploader) {
            e.preventDefault(); e.stopPropagation();
            handleUnblockUploader(deleteBtn);
        }
    });

    if (blockedTagsListContainer) {
        blockedTagsListContainer.addEventListener('click', (e) => {
            const deleteBtn = e.target.closest('.tag-item-btn');
            if (deleteBtn && deleteBtn.dataset.blockedTag) {
                e.preventDefault(); e.stopPropagation();
                handleUnblockTag(deleteBtn);
            }
        });
    }

    document.getElementById('manage-io-button').addEventListener('click', openIoPage);
    
    // 初始化渲染
    renderBlockedUploaders();
    renderBlockedTags();
};

