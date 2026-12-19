// popup/modules/settings.js
import { applyTheme, getMessage, loadLocaleMessages } from './ui.js';

let statusTimeout;
const VALID_UI_LANGUAGES = new Set(['auto', 'en', 'zh_TW', 'es', 'ja', 'ko', 'de', 'fr', 'pt_BR', 'ru']);

const toggleReaderModeSettings = (mode) => {
    const isHorizontal = mode === 'horizontal';
    const isCustomReader = mode === 'horizontal' || mode === 'vertical';
    const doublePageCheckbox = document.getElementById('double-page-mode');
    const isDoublePage = doublePageCheckbox ? doublePageCheckbox.checked : false;

    const fitRow = document.getElementById('fit-to-window')?.parentElement;
    if (fitRow) {
        fitRow.style.display = isCustomReader ? 'flex' : 'none';
    }

    const fullScreenRow = document.getElementById('full-screen-image')?.parentElement;
    if (fullScreenRow) {
        fullScreenRow.style.display = isCustomReader ? 'flex' : 'none';
    }

    const brightnessRow = document.getElementById('reader-brightness')?.parentElement;
    if (brightnessRow) {
        brightnessRow.style.display = isCustomReader ? 'flex' : 'none';
    }

    const hidePreviewRow = document.getElementById('hide-preview-bar')?.parentElement;
    if (hidePreviewRow) {
        hidePreviewRow.style.display = isCustomReader ? 'flex' : 'none';
    }

    const horizontalSettings = [
        document.getElementById('preload-count')?.parentElement,
        document.getElementById('double-page-mode')?.parentElement,
        document.getElementById('enable-wheel-flip')?.parentElement,
        document.getElementById('enable-click-flip')?.parentElement,
        document.getElementById('reverse-reading-direction')?.parentElement,
    ].filter(Boolean);

    horizontalSettings.forEach(el => {
        el.style.display = isHorizontal ? 'flex' : 'none';
    });

    const coverSingleSetting = document.getElementById('double-page-cover-setting');
    if (coverSingleSetting) {
        coverSingleSetting.style.display = (isHorizontal && isDoublePage) ? 'flex' : 'none';
    }

    const autoSpreadSetting = document.getElementById('double-page-auto-spread')?.parentElement;
    if (autoSpreadSetting) {
        autoSpreadSetting.style.display = (isHorizontal && isDoublePage) ? 'flex' : 'none';
    }
};

// 顯示儲存成功的回饋訊息
const showSaveFeedback = (isLanguageChange = false) => {
    const statusMessage = document.getElementById('status-message');
    clearTimeout(statusTimeout);

    const messageKey = isLanguageChange ? "saveSettingsSuccessLang" : "saveSettingsSuccess";
    statusMessage.textContent = getMessage(messageKey);
    statusMessage.style.color = '#28a745';

    statusTimeout = setTimeout(() => {
        statusMessage.textContent = '';
    }, 2500);
};

// 處理單一設定項的變更並立即儲存
const handleSettingChange = async (event) => {
    const element = event.target;
    const key = element.dataset.settingKey;
    if (!key) return;

    let value;
    switch (element.type) {
        case 'checkbox':
            value = element.checked;
            break;
        case 'number': {
            let parsed = parseInt(element.value, 10);
            const minVal = element.min !== '' ? parseInt(element.min, 10) : null;
            const maxVal = element.max !== '' ? parseInt(element.max, 10) : null;
            if (Number.isNaN(parsed)) {
                return;
            }
            if (minVal !== null && parsed < minVal) parsed = minVal;
            if (maxVal !== null && parsed > maxVal) parsed = maxVal;
            value = parsed;
            element.value = String(parsed);
            break;
        }
        default:
            value = element.value;
            break;
    }

    if (key === 'uiLanguage' && (!value || !VALID_UI_LANGUAGES.has(value))) {
        value = 'auto';
    }

    // 處理有連動關係的 UI
    if (key === 'enableGridView') {
        document.getElementById('grid-columns-setting').style.display = value ? 'flex' : 'none';
    }
    if (key === 'readerMode' || key === 'doublePageMode') {
        const currentMode = document.getElementById('reader-mode')?.value || 'horizontal';
        toggleReaderModeSettings(currentMode);
    }
    if (key === 'themeMode') {
        applyTheme(value);
    }

    try {
        await browser.storage.local.set({ [key]: value });
        const isLanguageChange = key === 'uiLanguage';

        if (isLanguageChange) {
            await loadLocaleMessages();
            document.dispatchEvent(new CustomEvent('languageChanged'));
        }
        showSaveFeedback(isLanguageChange);
    } catch (error) {
        console.error(`儲存設定 ${key} 時發生錯誤:`, error);
        const statusMessage = document.getElementById('status-message');
        clearTimeout(statusTimeout);
        statusMessage.textContent = getMessage("saveSettingsError");
        statusMessage.style.color = '#dc3545';
    }
};

const loadSettings = async () => {
    const result = await browser.storage.local.get({
        enableGridView: false,
        gridColumns: 5,
        readerMode: 'horizontal',
        preloadCount: 3,
        cacheSize: 50,
        maxHistoryCount: 200,
        fitToWindow: true,
        fullScreenImage: false,
        hidePreviewBar: false,
        doublePageMode: false,
        doublePageCoverSingle: true,
        doublePageAutoSpread: true,
        enableWheelFlip: true,
        enableClickFlip: false,
        readerBrightness: 100,
        reverseReadingDirection: false,
        themeMode: 'system',
        uiLanguage: 'auto'
    });

    if (!result.uiLanguage || !VALID_UI_LANGUAGES.has(result.uiLanguage)) {
        result.uiLanguage = 'auto';
        await browser.storage.local.set({ uiLanguage: 'auto' }).catch(() => {});
    }

    // 遍歷所有設定並填入 UI
    for (const key in result) {
        const element = document.querySelector(`[data-setting-key="${key}"]`);
        if (element) {
            switch (element.type) {
                case 'checkbox':
                    element.checked = result[key];
                    break;
                default:
                    element.value = result[key];
                    break;
            }
        }
    }

    // 初始化有連動關係的 UI 狀態
    document.getElementById('grid-columns-setting').style.display = result.enableGridView ? 'flex' : 'none';
    toggleReaderModeSettings(result.readerMode);
    applyTheme(result.themeMode);
};

export const initSettings = async () => {
    await loadSettings();

    // 為所有具備 data-setting-key 的元素綁定事件監聽器
    document.querySelectorAll('[data-setting-key]').forEach(element => {
        element.addEventListener('change', handleSettingChange);
    });

    document.getElementById('open-options-button').addEventListener('click', () => {
        browser.runtime.openOptionsPage();
    });

    document.getElementById('clear-cache-button').addEventListener('click', () => {
        browser.runtime.sendMessage({ type: 'clear_all_cache' }).then(response => {
            if (response && response.success) {
                const statusMessage = document.getElementById('status-message');
                clearTimeout(statusTimeout);
                statusMessage.textContent = getMessage('cacheClearedSuccess', { count: response.clearedCount });
                statusMessage.style.color = '#28a745';
                statusTimeout = setTimeout(() => { statusMessage.textContent = ''; }, 3000);
            }
        });
    });
};
