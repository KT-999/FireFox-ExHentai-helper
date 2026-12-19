/**
 * 處理選項頁面的邏輯 (v1.2.6)
 */
import { loadLocaleMessages, getMessage, applyTheme } from '../popup/modules/ui.js';

const defaultKeys = {
    keyPrev: 'a',
    keyNext: 'd',
    keyFit: 's',
    keyFullScreen: 'f',
    keyZoomIn: '=',
    keyZoomOut: '-',
    keyZoomReset: '0',
    keyReload: 'r',
    keyHide: 'q',
    keyExit: 'e',
    keyClear: 'w',
};

const KEY_BUTTON_BINDINGS = [
    { btnId: 'key-btn-prev', settingKey: 'keyPrev' },
    { btnId: 'key-btn-next', settingKey: 'keyNext' },
    { btnId: 'key-btn-fit', settingKey: 'keyFit' },
    { btnId: 'key-btn-fullscreen', settingKey: 'keyFullScreen' },
    { btnId: 'key-btn-zoom-in', settingKey: 'keyZoomIn' },
    { btnId: 'key-btn-zoom-out', settingKey: 'keyZoomOut' },
    { btnId: 'key-btn-zoom-reset', settingKey: 'keyZoomReset' },
    { btnId: 'key-btn-reload', settingKey: 'keyReload' },
    { btnId: 'key-btn-hide', settingKey: 'keyHide' },
    { btnId: 'key-btn-exit', settingKey: 'keyExit' },
    { btnId: 'key-btn-clear', settingKey: 'keyClear' },
];

/**
 * 檢查目前快捷鍵設定是否存在重複綁定，並標示衝突按鈕與提示訊息
 * @returns {boolean} 是否存在衝突
 */
function checkDuplicateHotkeys() {
    const keyCounts = new Map();
    const btns = KEY_BUTTON_BINDINGS
        .map(({ btnId }) => document.getElementById(btnId))
        .filter(Boolean);

    btns.forEach(btn => {
        const val = (btn.dataset.key || '').toLowerCase();
        if (!val) return;
        keyCounts.set(val, (keyCounts.get(val) || 0) + 1);
    });

    const duplicateKeys = new Set();
    btns.forEach(btn => {
        const val = (btn.dataset.key || '').toLowerCase();
        const isConflict = val && keyCounts.get(val) > 1;
        btn.classList.toggle('conflict', Boolean(isConflict));
        if (isConflict) duplicateKeys.add(formatKeyForDisplay(val));
    });

    const warningEl = document.getElementById('conflict-warning');
    if (warningEl) {
        if (duplicateKeys.size > 0) {
            warningEl.textContent = getMessage('hotkeyConflictWarning', {
                keys: Array.from(duplicateKeys).join(', ')
            });
        } else {
            warningEl.textContent = '';
        }
    }
    return duplicateKeys.size > 0;
}

/**
 * 將所有快捷鍵按鈕重設為預設按鍵並立即儲存
 */
function resetDefaultKeys() {
    KEY_BUTTON_BINDINGS.forEach(({ btnId, settingKey }) => {
        const btn = document.getElementById(btnId);
        if (!btn) return;
        const val = defaultKeys[settingKey];
        btn.dataset.key = val;
        btn.textContent = formatKeyForDisplay(val);
    });
    checkDuplicateHotkeys();
    saveKeySettings();
}

window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', e => {
    browser.storage.local.get({ themeMode: 'system' }).then(result => {
        if (result.themeMode === 'system') {
            applyTheme('system');
        }
    });
});

let statusTimerId = null;

function formatKeyForDisplay(key) {
    if (key === ' ') return 'Space';
    if (key === 'escape') return 'Esc';
    if (key === 'arrowleft') return 'ArrowLeft';
    if (key === 'arrowright') return 'ArrowRight';
    if (key === 'arrowup') return 'ArrowUp';
    if (key === 'arrowdown') return 'ArrowDown';
    return key.length === 1 ? key.toUpperCase() : key.charAt(0).toUpperCase() + key.slice(1);
}

function saveKeySettings() {
    if (checkDuplicateHotkeys()) {
        return;
    }
    const settings = {};
    KEY_BUTTON_BINDINGS.forEach(({ btnId, settingKey }) => {
        const btn = document.getElementById(btnId);
        settings[settingKey] = (btn && btn.dataset.key) ? btn.dataset.key : defaultKeys[settingKey];
    });

    browser.storage.local.set(settings).then(() => {
        const status = document.getElementById('status-message');
        if (statusTimerId) clearTimeout(statusTimerId);
        status.textContent = getMessage("saveSettingsSuccess");
        statusTimerId = setTimeout(() => { status.textContent = ''; }, 2000);
    }).catch(error => {
        console.error('儲存快捷鍵設定時發生錯誤:', error);
        const status = document.getElementById('status-message');
        if (statusTimerId) clearTimeout(statusTimerId);
        status.textContent = getMessage("saveSettingsError");
    });
}

async function loadSettings() {
    try {
        const result = await browser.storage.local.get({ ...defaultKeys, themeMode: 'system' });
        applyTheme(result.themeMode);
        KEY_BUTTON_BINDINGS.forEach(({ btnId, settingKey }) => {
            const btn = document.getElementById(btnId);
            if (!btn) return;
            const storedKey = result[settingKey] || defaultKeys[settingKey];
            btn.dataset.key = storedKey;
            btn.textContent = formatKeyForDisplay(storedKey);
        });
        checkDuplicateHotkeys();
    } catch (error) {
        console.error('讀取設定時發生錯誤:', error);
    }
}

function initKeyListeners() {
    const keyButtons = document.querySelectorAll('.key-input-btn');
    let listeningButton = null;

    function stopListening() {
        if (listeningButton) {
            listeningButton.classList.remove('listening');
            listeningButton.textContent = formatKeyForDisplay(listeningButton.dataset.key);
            listeningButton = null;
        }
    }

    const IGNORED_MODIFIER_KEYS = new Set(['control', 'shift', 'alt', 'meta']);

    const handleGlobalKeyDown = (event) => {
        if (listeningButton) {
            event.preventDefault();
            event.stopPropagation();
            const newKey = event.key.toLowerCase();
            if (IGNORED_MODIFIER_KEYS.has(newKey)) {
                return;
            }
            if (newKey === 'escape') {
                stopListening();
                return;
            }
            listeningButton.dataset.key = newKey;
            stopListening();
            checkDuplicateHotkeys();
        }
    };
    
    window.addEventListener('keydown', handleGlobalKeyDown, true);

    keyButtons.forEach(btn => {
        btn.addEventListener('click', (event) => {
            event.stopPropagation();
            if (listeningButton && listeningButton !== btn) {
                stopListening();
            }
            listeningButton = btn;
            btn.classList.add('listening');
            btn.textContent = '...';
        });
    });

    document.body.addEventListener('click', () => {
        if (listeningButton) {
            stopListening();
        }
    }, false);
}

document.addEventListener('DOMContentLoaded', async () => {
    await loadLocaleMessages();
    await loadSettings();
    initKeyListeners();
    document.getElementById('save-button')?.addEventListener('click', saveKeySettings);
    document.getElementById('reset-defaults-button')?.addEventListener('click', resetDefaultKeys);
    browser.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local') return;
        if (changes.uiLanguage) {
            loadLocaleMessages().then(() => checkDuplicateHotkeys()).catch(() => {});
        }
        if (changes.themeMode && changes.themeMode.newValue) {
            applyTheme(changes.themeMode.newValue);
        }
    });
});
