/**
 * 標籤命名空間、前綴解析與顯示文字格式化模組（Firefox 專用共用核心）
 */

export const KNOWN_TAG_NAMESPACES = new Set([
    'artist',
    'group',
    'parody',
    'character',
    'language',
    'female',
    'male',
    'mixed',
    'other',
    'cosplay',
    'reclass',
    'temp',
]);

export const COLORED_TAG_TYPES = Object.freeze([
    'artist',
    'group',
    'parody',
    'character',
    'language',
    'female',
    'male',
    'mixed',
    'cosplay',
    'reclass',
]);

export const BOOKMARK_CATEGORY_ORDER = Object.freeze([
    'language',
    'parody',
    'group',
    'artist',
]);

/**
 * 將標籤字串拆分為命名空間前綴與純標籤名稱（例如 "language:chinese" -> { namespace: "language", value: "chinese", hasNamespace: true }）
 * @param {string} tagStr - 原始或顯示標籤字串
 * @returns {{namespace: string, value: string, hasNamespace: boolean}}
 */
export function splitTagNamespace(tagStr) {
    const raw = String(tagStr || '').trim();
    const colonIdx = raw.indexOf(':');
    if (colonIdx > -1) {
        return {
            namespace: raw.slice(0, colonIdx).trim(),
            value: raw.slice(colonIdx + 1).trim(),
            hasNamespace: true,
        };
    }
    return {
        namespace: '',
        value: raw,
        hasNamespace: false,
    };
}

/**
 * 擷取標籤字串中冒號後的純名稱（若無分類前綴則回傳修剪後的原字串）
 * @param {string} tagStr - 原始或顯示標籤字串
 * @returns {string}
 */
export function extractTagValue(tagStr) {
    return splitTagNamespace(tagStr).value;
}

/**
 * 將自訂翻譯顯示名稱（如 "language: 中文"）去除與原始標籤重複的命名空間前綴，取得純顯示標籤名稱
 * @param {string} originalTag - 原始標籤（例如 "language:chinese"）
 * @param {string} displayTag - 自訂顯示標籤（例如 "language: 中文"）
 * @returns {string}
 */
export function formatTranslatedTagDisplayValue(originalTag, displayTag) {
    const origParts = splitTagNamespace(originalTag);
    const dispParts = splitTagNamespace(displayTag);
    const origPrefix = origParts.namespace.toLowerCase();
    const dispPrefix = dispParts.namespace.toLowerCase();
    if (origPrefix && dispPrefix === origPrefix) {
        return dispParts.value;
    }
    return String(displayTag || '').trim();
}

/**
 * 依據標籤字串取得對應的配色分類名稱（若無匹配則回傳 'other'）
 * @param {string} tagKey - 標籤鍵值（支援開頭帶有 '-' 的排除標籤）
 * @returns {string}
 */
export function getTagColorType(tagKey) {
    const cleanKey = String(tagKey || '').replace(/^-/, '');
    const { namespace, hasNamespace } = splitTagNamespace(cleanKey);
    const candidate = hasNamespace ? namespace.toLowerCase() : cleanKey.toLowerCase();
    return COLORED_TAG_TYPES.includes(candidate) ? candidate : 'other';
}
