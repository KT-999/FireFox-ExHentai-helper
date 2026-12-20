/**
 * 歷史紀錄功能模組 (v1.2 - 修正重複紀錄)
 * - 修正：防止因頁面載入或導覽觸發多次紀錄，導致歷史紀錄出現重複項目。
 * - 更新：標準化紀錄的 URL，移除查詢參數，確保同一本書只會有一筆紀錄。
 */
import { parseImageUrlFromStyle, getI18nMessages, sanitizeSafeGalleryUrl, extractGalleryIdFromUrl } from './utils.js';
import { startGalleryArchiveDownload } from './gallery_downloader.js';
import { openTorrentArchiverHelperModal } from './torrent_archiver_helper.js';

let hasRecorded = false; // 新增旗標，防止重複紀錄
let hasInitializedHistory = false;

function extractTotalPagesFromGallery() {
    const cells = document.querySelectorAll('#gdd td.gdt2');
    for (const td of cells) {
        const match = td.textContent.match(/(\d+)\s*pages/i);
        if (match) {
            return parseInt(match[1], 10);
        }
    }
    return 0;
}

/**
 * 在畫廊詳細頁面注入「繼續閱讀」橫幅按鈕
 * @param {string} galleryId 畫廊 ID
 * @param {number} detectedTotalPages 從頁面解析出的總頁數
 */
async function injectContinueReadingBanner(galleryId, detectedTotalPages) {
    if (!galleryId || document.getElementById('exh-continue-reading-bar')) return;

    try {
        const res = await browser.runtime.sendMessage({
            type: 'get_reading_progress',
            targetGalleryId: galleryId
        });
        const progress = res?.progress;
        const lastReadPage = progress?.lastReadPage ?? progress?.currentPage;
        const safeLastPageUrl = sanitizeSafeGalleryUrl(progress?.lastPageUrl);
        if (!progress || !safeLastPageUrl || !lastReadPage) return;

        const targetContainer = document.getElementById('gd2') || document.getElementById('gmid');
        if (!targetContainer || document.getElementById('exh-continue-reading-bar')) return;

        const total = progress.totalPages || detectedTotalPages || 0;
        const bar = document.createElement('div');
        bar.id = 'exh-continue-reading-bar';
        Object.assign(bar.style, {
            marginTop: '8px',
            padding: '6px 12px',
            backgroundColor: 'rgba(64, 158, 255, 0.15)',
            border: '1px solid rgba(64, 158, 255, 0.5)',
            borderRadius: '6px',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '12px',
            fontSize: '13px',
            color: '#eee'
        });

        const i18n = await getI18nMessages(['resumeReading', 'lastReadProgress', 'lastReadProgressSingle']);
        const textSpan = document.createElement('span');
        if (total > 0) {
            textSpan.textContent = i18n.lastReadProgress
                ? i18n.lastReadProgress.replace('{page}', lastReadPage).replace('{total}', total)
                : `📖 上次閱讀進度：第 ${lastReadPage} / ${total} 頁`;
        } else {
            textSpan.textContent = i18n.lastReadProgressSingle
                ? i18n.lastReadProgressSingle.replace('{page}', lastReadPage)
                : `📖 上次閱讀進度：第 ${lastReadPage} 頁`;
        }

        const resumeBtn = document.createElement('a');
        resumeBtn.href = safeLastPageUrl;
        resumeBtn.textContent = i18n.resumeReading || '繼續閱讀 →';
        Object.assign(resumeBtn.style, {
            backgroundColor: '#409eff',
            color: '#fff',
            padding: '4px 10px',
            borderRadius: '4px',
            textDecoration: 'none',
            fontWeight: 'bold',
            fontSize: '12px',
            transition: 'background-color 0.2s'
        });
        resumeBtn.addEventListener('mouseenter', () => {
            resumeBtn.style.backgroundColor = '#66b1ff';
        });
        resumeBtn.addEventListener('mouseleave', () => {
            resumeBtn.style.backgroundColor = '#409eff';
        });

        bar.appendChild(textSpan);
        bar.appendChild(resumeBtn);
        targetContainer.appendChild(bar);
    } catch (e) {
        console.warn('[ExH] 讀取畫廊閱讀進度失敗:', e);
    }
}

/**
 * 在畫廊詳細頁面注入本地收藏切換按鈕（⭐ 收藏畫廊 / ★ 已收藏）
 * @param {object} galleryInfo - 畫廊資訊 ({ galleryId, url, title, thumbnailSrc, language, totalPages })
 */
async function injectFavoriteGalleryButton(galleryInfo) {
    if (!galleryInfo || document.getElementById('exh-fav-gallery-btn')) return;

    const targetContainer = document.getElementById('gd2') || document.getElementById('gmid');
    if (!targetContainer) return;

    try {
        const [savedRes, i18n] = await Promise.all([
            browser.runtime.sendMessage({ type: 'get_saved_galleries' }).catch(() => ({ galleries: [] })),
            getI18nMessages(['favGalleryAdd', 'favGalleryAdded'])
        ]);
        if (document.getElementById('exh-fav-gallery-btn')) return;

        const galleries = savedRes?.galleries || [];
        let isFavorited = galleries.some(g =>
            (galleryInfo.galleryId && String(g.galleryId) === String(galleryInfo.galleryId)) ||
            (galleryInfo.url && g.url === galleryInfo.url)
        );

        const btn = document.createElement('button');
        btn.id = 'exh-fav-gallery-btn';
        btn.type = 'button';

        /**
         * 更新收藏按鈕的文字與外觀樣式
         * @param {boolean} favorited - 是否已收藏
         */
        const applyBtnState = (favorited) => {
            btn.textContent = favorited
                ? (i18n.favGalleryAdded || '★ 已收藏')
                : (i18n.favGalleryAdd || '⭐ 收藏畫廊');
            Object.assign(btn.style, {
                marginTop: '8px',
                marginRight: '8px',
                padding: '5px 12px',
                borderRadius: '6px',
                fontSize: '13px',
                fontWeight: 'bold',
                cursor: 'pointer',
                transition: 'all 0.2s ease',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px',
                backgroundColor: favorited ? 'rgba(255, 215, 0, 0.18)' : 'rgba(255, 255, 255, 0.08)',
                color: favorited ? '#ffd700' : '#eee',
                border: favorited ? '1px solid #ffd700' : '1px solid rgba(255, 255, 255, 0.3)',
            });
        };

        applyBtnState(isFavorited);

        btn.addEventListener('click', async () => {
            const res = await browser.runtime.sendMessage({
                type: 'toggle_saved_gallery',
                item: galleryInfo
            }).catch(() => null);
            if (res && typeof res.saved === 'boolean') {
                isFavorited = res.saved;
                applyBtnState(isFavorited);
            }
        });

        browser.storage.onChanged.addListener((changes, area) => {
            if (area === 'local' && changes.savedGalleries && btn.isConnected) {
                const updated = Array.isArray(changes.savedGalleries.newValue) ? changes.savedGalleries.newValue : [];
                isFavorited = updated.some(g =>
                    (galleryInfo.galleryId && String(g.galleryId) === String(galleryInfo.galleryId)) ||
                    (galleryInfo.url && g.url === galleryInfo.url)
                );
                applyBtnState(isFavorited);
            }
        });

        targetContainer.appendChild(btn);
    } catch (e) {
        console.warn('[ExH] 注入收藏畫廊按鈕失敗:', e);
    }
}

/**
 * 在畫廊詳細頁面注入 ExHentai ↔ E-Hentai 網址一鍵切換按鈕
 */
async function injectSwitchDomainButton() {
    if (document.getElementById('exh-switch-domain-btn')) return;
    const targetContainer = document.getElementById('gd2') || document.getElementById('gmid');
    if (!targetContainer) return;

    const host = window.location.hostname.toLowerCase();
    const isEx = host === 'exhentai.org' || host.endsWith('.exhentai.org');
    const targetHost = isEx ? 'e-hentai.org' : 'exhentai.org';
    const targetUrl = `https://${targetHost}${window.location.pathname}${window.location.search}${window.location.hash}`;

    const i18n = await getI18nMessages(['switchToEH', 'switchToExH']);
    if (document.getElementById('exh-switch-domain-btn')) return;

    const link = document.createElement('a');
    link.id = 'exh-switch-domain-btn';
    link.href = targetUrl;
    link.textContent = isEx
        ? (i18n.switchToEH || '⇄ 切換至 E-Hentai')
        : (i18n.switchToExH || '⇄ 切換至 ExHentai');
    Object.assign(link.style, {
        marginTop: '8px',
        marginRight: '8px',
        padding: '5px 10px',
        borderRadius: '6px',
        fontSize: '12px',
        fontWeight: 'bold',
        textDecoration: 'none',
        display: 'inline-flex',
        alignItems: 'center',
        backgroundColor: 'rgba(255, 255, 255, 0.08)',
        color: '#93c5fd',
        border: '1px solid rgba(147, 197, 253, 0.4)',
        transition: 'background-color 0.2s ease',
    });
    link.addEventListener('mouseenter', () => {
        link.style.backgroundColor = 'rgba(147, 197, 253, 0.2)';
    });
    link.addEventListener('mouseleave', () => {
        link.style.backgroundColor = 'rgba(255, 255, 255, 0.08)';
    });
    targetContainer.appendChild(link);
}

/**
 * 在畫廊詳細頁面注入整本畫廊打包下載按鈕（.cbz / .zip，含 ComicInfo.xml）
 * @param {string} galleryUrl - 乾淨的畫廊目錄網址
 */
async function injectGalleryArchiveDownloadButton(galleryUrl) {
    if (!galleryUrl || document.getElementById('exh-download-cbz-btn')) return;
    const targetContainer = document.getElementById('gd2') || document.getElementById('gmid');
    if (!targetContainer) return;

    const i18n = await getI18nMessages(['downloadGalleryCbzBtn', 'downloadGalleryCbzTitle']);
    if (document.getElementById('exh-download-cbz-btn')) return;

    const btn = document.createElement('button');
    btn.id = 'exh-download-cbz-btn';
    btn.type = 'button';
    btn.textContent = i18n.downloadGalleryCbzBtn || '📦 打包下載 (.cbz)';
    btn.title = i18n.downloadGalleryCbzTitle || '打包下載整本畫廊 (.cbz / .zip，含 ComicInfo.xml)';
    Object.assign(btn.style, {
        marginTop: '8px',
        marginRight: '8px',
        padding: '5px 12px',
        borderRadius: '6px',
        fontSize: '12px',
        fontWeight: 'bold',
        cursor: 'pointer',
        display: 'inline-flex',
        alignItems: 'center',
        gap: '4px',
        backgroundColor: 'rgba(16, 185, 129, 0.16)',
        color: '#6ee7b7',
        border: '1px solid rgba(52, 211, 153, 0.5)',
        transition: 'background-color 0.2s ease',
    });
    btn.addEventListener('mouseenter', () => {
        btn.style.backgroundColor = 'rgba(16, 185, 129, 0.28)';
    });
    btn.addEventListener('mouseleave', () => {
        btn.style.backgroundColor = 'rgba(16, 185, 129, 0.16)';
    });
    btn.addEventListener('click', () => {
        startGalleryArchiveDownload({ galleryUrl });
    });
    targetContainer.appendChild(btn);
}

/**
 * 在畫廊詳細頁面注入「種子 (.torrent) / H@H 歸檔 (archiver.php)」輔助面板按鈕
 * @param {string} galleryUrl - 乾淨的畫廊目錄網址
 */
async function injectTorrentArchiverHelperButton(galleryUrl) {
    if (!galleryUrl || document.getElementById('exh-archive-helper-btn')) return;
    const targetContainer = document.getElementById('gd2') || document.getElementById('gmid');
    if (!targetContainer) return;

    const i18n = await getI18nMessages(['archiveHelperBtn', 'archiveHelperBtnTitle']);
    if (document.getElementById('exh-archive-helper-btn')) return;

    const btn = document.createElement('button');
    btn.id = 'exh-archive-helper-btn';
    btn.type = 'button';
    btn.textContent = i18n.archiveHelperBtn || '🧲 種子 / H@H';
    btn.title = i18n.archiveHelperBtnTitle || '開啟種子 (.torrent) 與 H@H 歸檔下載輔助面板';
    Object.assign(btn.style, {
        marginTop: '8px',
        marginRight: '8px',
        padding: '5px 12px',
        borderRadius: '6px',
        fontSize: '12px',
        fontWeight: 'bold',
        cursor: 'pointer',
        display: 'inline-flex',
        alignItems: 'center',
        gap: '4px',
        backgroundColor: 'rgba(168, 85, 247, 0.16)',
        color: '#d8b4fe',
        border: '1px solid rgba(192, 132, 252, 0.5)',
        transition: 'background-color 0.2s ease',
    });
    btn.addEventListener('mouseenter', () => {
        btn.style.backgroundColor = 'rgba(168, 85, 247, 0.3)';
    });
    btn.addEventListener('mouseleave', () => {
        btn.style.backgroundColor = 'rgba(168, 85, 247, 0.16)';
    });
    btn.addEventListener('click', () => {
        openTorrentArchiverHelperModal(galleryUrl, document);
    });
    targetContainer.appendChild(btn);
}

function performRecordHistory(titleEl, thumbnailSrc, language) {
    if (hasRecorded) {
        return; // 如果已經紀錄過，就直接返回
    }
    hasRecorded = true; // 設定旗標為 true，表示已執行

    try {
        // 標準化 URL，移除所有查詢參數與 hash
        const cleanUrl = new URL(window.location.href);
        cleanUrl.search = '';
        cleanUrl.hash = '';

        const galleryId = extractGalleryIdFromUrl(cleanUrl.href);
        const totalPages = extractTotalPagesFromGallery();

        const historyItem = {
            url: cleanUrl.href, // 使用清理過的 URL
            title: titleEl.textContent,
            thumbnailSrc: thumbnailSrc,
            language: language,
            totalPages: totalPages || 0,
            timestamp: Date.now()
        };
        browser.runtime.sendMessage({ type: 'add_to_history', item: historyItem }).catch(() => {});
        console.log(`[ExH] 已成功紀錄歷史: ${historyItem.title} (${language || '無語言標籤'})`);

        injectFavoriteGalleryButton({
            galleryId,
            url: cleanUrl.href,
            title: titleEl.textContent,
            thumbnailSrc,
            language,
            totalPages: totalPages || 0,
        });
        injectSwitchDomainButton();
        injectGalleryArchiveDownloadButton(cleanUrl.href);
        injectTorrentArchiverHelperButton(cleanUrl.href);

        if (galleryId) {
            injectContinueReadingBanner(galleryId, totalPages);
        }
    } catch (error) {
        console.error('[ExH] 紀錄歷史時發生錯誤:', error);
    }
}

function setupHistoryRecording() {
    if (!window.location.pathname.match(/^\/g\/\d+\/[a-z0-9]+\/?$/)) {
        return;
    }

    const titleSelector = '#gn';
    const languageSelector = '#taglist div[id^="td_language:"]';
    const coverArtSelector = '#gd1 > div[style*="background"], #gd1 div[style*="background"]';
    const coverImgSelector = '#gd1 img[src]';
    const firstSpriteThumbSelector = '#gdt a div[style*="background"], #gdt .gdtm div[style*="background"], #gdt div[style*="background"]';
    const firstImgThumbSelector = '#gdt .gdtl img[src], #gdt img[src]';

    /**
     * 檢查圖片網址是否為空白或網站原生 1x1 透明佔位圖 blank.gif
     * @param {string} url - 圖片網址
     * @returns {boolean}
     */
    const isPlaceholderGif = (url) => !url || /\/blank\.gif(?:[?#]|$)/i.test(url);

    const checkAndRecord = (allowEmptyThumb = false) => {
        if (hasRecorded) {
            return true; // 如果已紀錄，通知 MutationObserver 停止觀察
        }
        const titleEl = document.querySelector(titleSelector);
        if (!titleEl) return false;

        let thumbnailSrc = '';

        const coverArtEl = document.querySelector(coverArtSelector);
        if (coverArtEl) {
            thumbnailSrc = parseImageUrlFromStyle(coverArtEl.style.backgroundImage) || '';
        }

        if (!thumbnailSrc) {
            const coverImgEl = document.querySelector(coverImgSelector);
            if (coverImgEl && !isPlaceholderGif(coverImgEl.src)) {
                thumbnailSrc = coverImgEl.src;
            }
        }

        if (!thumbnailSrc) {
            const spriteThumbEl = document.querySelector(firstSpriteThumbSelector);
            if (spriteThumbEl) {
                const parsedSprite = parseImageUrlFromStyle(spriteThumbEl.style.backgroundImage);
                if (parsedSprite && !isPlaceholderGif(parsedSprite)) {
                    thumbnailSrc = parsedSprite;
                }
            }
        }

        if (!thumbnailSrc) {
            const thumbImgs = document.querySelectorAll(firstImgThumbSelector);
            for (const imgEl of thumbImgs) {
                if (imgEl.src && !isPlaceholderGif(imgEl.src)) {
                    thumbnailSrc = imgEl.src;
                    break;
                }
            }
        }

        const languageEl = document.querySelector(languageSelector);
        const language = languageEl ? languageEl.textContent : null;

        if (titleEl && (thumbnailSrc || allowEmptyThumb)) {
            performRecordHistory(titleEl, thumbnailSrc, language);
            return true;
        }
        
        return false;
    };

    if (checkAndRecord(false)) {
        return;
    }

    const observer = new MutationObserver((mutations, obs) => {
        if (checkAndRecord(false)) {
            obs.disconnect();
        }
    });

    observer.observe(document.documentElement, {
        childList: true,
        subtree: true
    });

    setTimeout(() => {
        if (!hasRecorded) {
            checkAndRecord(true);
        }
        observer.disconnect();
    }, 3000);
}

export function initHistoryRecording() {
    if (hasInitializedHistory) {
        console.warn('[ExH] 歷史紀錄模組已初始化，跳過重複執行。');
        return;
    }
    hasInitializedHistory = true;
    setupHistoryRecording();
}