// ==UserScript==
// @name         Bilibili 使用时间统计
// @name:zh-CN   Bilibili 使用时间统计
// @name:zh-TW   Bilibili 使用時間統計
// @name:en      Bilibili Daily Watch Time Tracker
// @namespace    http://tampermonkey.net/
// @version      1.7.2
// @description  在 B 站自动统计每日使用时长，可拖拽移动位置，支持深色/浅色主题切换，历史数据支持翻页（默认30条/页）
// @description:zh-CN 在 B 站自动统计每日使用时长，可拖拽移动位置，支持深色/浅色主题切换，历史数据支持翻页（默认30条/页）
// @description:zh-TW 在 B 站自動統計每日使用時長，可拖曳移動位置，支援深色/淺色主題切換，歷史資料支援翻頁（預設30條/頁）
// @description:en  Automatically track daily watch time on Bilibili with a draggable overlay, dark/light theme toggle, and paginated history (30 rows/page default)
// @author       yahahahhh
// @license      MIT
// @match        *://*.bilibili.com/*
// @run-at       document-start
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_listValues
// ==/UserScript==

(function () {
    'use strict';

    const STORAGE_PREFIX = 'bili_timer:daily:';
    const VIDEO_COUNT_PREFIX = 'bili_timer:video_count:';
    const COLLAPSE_KEY = 'bili_timer:collapsed';
    const DRAG_TOP_KEY = 'bili_timer:drag_top';
    const DRAG_LEFT_KEY = 'bili_timer:drag_left';
    const THEME_KEY = 'bili_timer:theme';
    const PAGE_SIZE_KEY = 'bili_timer:page_size';
    const HISTORY_TOP_KEY = 'bili_timer:history_top';
    const HISTORY_LEFT_KEY = 'bili_timer:history_left';

    // 使用 GM_* 存储，跨 www/t 子域互通（Tampermonkey/Violentmonkey 脚本级存储）
    function storeGet(key, def) {
        try {
            if (typeof GM_getValue !== 'undefined') {
                const v = GM_getValue(key, def);
                return v !== undefined ? v : def;
            }
        } catch (e) {
            console.warn('[BiliTimer] 读取存储失败:', e);
        }
        return def;
    }

    function storeSet(key, value) {
        try {
            if (typeof GM_setValue !== 'undefined') {
                GM_setValue(key, value);
            }
        } catch (e) {
            console.warn('[BiliTimer] 写入存储失败:', e);
        }
    }

    let currentDateStr = getTodayStr();
    let lastTickTime = Date.now();
    let accumulatedMs = loadTodayMs(currentDateStr);
    let videoOpenCount = loadTodayVideoCount(currentDateStr);
    let lastRecordedVideoBv = '';  // 避免同一视频因 URL 参数变化（如 vd_source）重复计数
    let ticking = false;
    let timerId = null;
    let overlayEl = null;

    function getTodayStr() {
        const d = new Date();
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
    }

    function getStorageKey(dateStr) {
        return `${STORAGE_PREFIX}${dateStr}`;
    }

    function parseStoredTime(raw) {
        if (!raw) return 0;
        // 新格式：HH:MM:SS
        const m = String(raw).match(/^(\d{1,2}):(\d{2}):(\d{2})$/);
        if (m) {
            const h = parseInt(m[1], 10);
            const min = parseInt(m[2], 10);
            const s = parseInt(m[3], 10);
            return (h * 3600 + min * 60 + s) * 1000;
        }
        // 旧格式兼容：纯数字为毫秒
        const n = Number(raw);
        return Number.isFinite(n) && n >= 0 ? n : 0;
    }

    function loadTodayMs(dateStr) {
        const raw = storeGet(getStorageKey(dateStr), '');
        return parseStoredTime(raw);
    }

    function saveTodayMs(dateStr, ms) {
        storeSet(getStorageKey(dateStr), formatDuration(Math.max(0, Math.floor(ms))));
    }

    function loadTodayVideoCount(dateStr) {
        const raw = storeGet(VIDEO_COUNT_PREFIX + dateStr, '');
        if (!raw) return 0;
        const n = Number(raw);
        return Number.isFinite(n) && n >= 0 ? n : 0;
    }

    function saveTodayVideoCount(dateStr, count) {
        storeSet(VIDEO_COUNT_PREFIX + dateStr, String(Math.max(0, Math.floor(count))));
    }

    function isVideoPage() {
        return /\/video\/BV[\w]+\/?/.test(window.location.pathname);
    }

    function getCurrentVideoBv() {
        const m = window.location.pathname.match(/\/video\/(BV[\w]+)/);
        return m ? m[1] : '';
    }

    function recordVideoOpen() {
        if (!isVideoPage()) return;
        const bv = getCurrentVideoBv();
        if (!bv || bv === lastRecordedVideoBv) return;  // 同一视频只计一次，忽略 query 变化（如 vd_source）
        lastRecordedVideoBv = bv;
        const dateStr = getTodayStr();
        videoOpenCount = loadTodayVideoCount(dateStr) + 1;
        saveTodayVideoCount(dateStr, videoOpenCount);
        renderOverlay();
    }

    function getHistoryRows() {
        try {
            if (typeof GM_listValues === 'undefined') return [];
            const keys = GM_listValues();
            const daily = {};
            const videos = {};
            keys.forEach(k => {
                if (k.startsWith(STORAGE_PREFIX)) {
                    const d = k.slice(STORAGE_PREFIX.length);
                    daily[d] = storeGet(k, '');
                } else if (k.startsWith(VIDEO_COUNT_PREFIX)) {
                    const d = k.slice(VIDEO_COUNT_PREFIX.length);
                    videos[d] = storeGet(k, '0');
                }
            });
            const dates = [...new Set([...Object.keys(daily), ...Object.keys(videos)])].sort().reverse();
            return dates.map(d => ({ 日期: d, 时长: daily[d] || '00:00:00', 视频: videos[d] || '0' }));
        } catch (e) {
            return [];
        }
    }

    function exportHistoryToConsole() {
        const rows = getHistoryRows();
        if (rows.length) {
            console.table(rows);
            console.log('[BiliTimer] 历史数据已导出');
        } else {
            console.log('[BiliTimer] 暂无历史数据');
        }
    }

    function showHistoryPanel() {
        const existing = document.getElementById('bili-timer-history-panel');
        if (existing) {
            existing.remove();
            return;
        }

        const allRows = getHistoryRows();
        let pageSize = readPageSize();
        let currentPage = 1;

        const panel = document.createElement('div');
        panel.id = 'bili-timer-history-panel';
        if (readTheme() === 'light') {
            panel.classList.add('bili-timer-theme-light');
        }
        const savedHistoryTop = storeGet(HISTORY_TOP_KEY, '');
        const savedHistoryLeft = storeGet(HISTORY_LEFT_KEY, '');
        let top, left;
        if (savedHistoryTop && savedHistoryLeft) {
            top = savedHistoryTop;
            left = savedHistoryLeft;
        } else {
            const overlayRect = overlayEl ? overlayEl.getBoundingClientRect() : { bottom: 0, left: 0 };
            top = overlayRect.bottom + 8 + 'px';
            left = overlayRect.left + 'px';
        }
        panel.style.cssText = `
            position: fixed; top: ${top}; left: ${left}; z-index: 1000000;
            background: rgba(0,0,0,0.85); color: #fff; border-radius: 8px;
            padding: 10px 12px; font-size: 12px; max-height: 420px;
            overflow: auto; box-shadow: 0 4px 12px rgba(0,0,0,0.4);
            font-family: -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;
        `;

        function getTotalPages() {
            return allRows.length === 0 ? 1 : Math.ceil(allRows.length / pageSize);
        }

        function renderPage() {
            const totalPages = getTotalPages();
            if (currentPage > totalPages) currentPage = totalPages;
            const start = (currentPage - 1) * pageSize;
            const pageRows = allRows.slice(start, start + pageSize);

            let html = '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;">';
            html += '<span class="bili-timer-history-title" style="font-weight:600;cursor:grab;user-select:none;">📋 历史数据</span>';
            html += '<button data-close style="padding:2px 6px;font-size:10px;background:rgba(255,255,255,0.2);border:1px solid rgba(255,255,255,0.3);border-radius:4px;color:#fff;cursor:pointer;">✕</button>';
            html += '</div>';

            html += '<div style="margin-bottom:6px;">';
            html += '<span style="opacity:0.7;font-size:11px;margin-right:4px;">每页</span>';
            [30, 45, 60].forEach(function (s) {
                html += `<button class="bili-timer-size-btn${s === pageSize ? ' bili-timer-active' : ''}" data-page-size="${s}" style="margin-right:3px;padding:2px 6px;font-size:10px;background:${s === pageSize ? 'rgba(255,255,255,0.35)' : 'rgba(255,255,255,0.12)'};border:1px solid rgba(255,255,255,0.25);border-radius:3px;color:#fff;cursor:pointer;">${s}</button>`;
            });
            html += '</div>';

            if (allRows.length) {
                html += '<table style="width:100%;border-collapse:collapse;"><tr style="opacity:0.8"><th style="text-align:left;padding:4px 12px 4px 0;width:55%;">日期</th><th style="text-align:center;padding:4px 6px;">时长</th><th style="text-align:right;padding:4px 0 4px 6px;">视频</th></tr>';
                pageRows.forEach(function (r) {
                    html += `<tr><td style="padding:4px 12px 4px 0;white-space:nowrap;">${r.日期}</td><td style="text-align:center;padding:4px 6px;">${r.时长}</td><td style="text-align:right;padding:4px 0 4px 6px;">${r.视频}次</td></tr>`;
                });
                html += '</table>';

                html += '<div style="display:flex;align-items:center;justify-content:space-between;margin-top:8px;">';
                html += `<button class="bili-timer-page-btn" data-page="prev"${currentPage <= 1 ? ' disabled' : ''} style="padding:2px 8px;font-size:11px;background:rgba(255,255,255,0.12);border:1px solid rgba(255,255,255,0.2);border-radius:3px;color:#fff;${currentPage <= 1 ? 'opacity:0.35;cursor:default;' : 'cursor:pointer;'}">◀ 上一页</button>`;
                html += `<span style="font-size:11px;opacity:0.8;">${currentPage}/${totalPages}</span>`;
                html += `<button class="bili-timer-page-btn" data-page="next"${currentPage >= totalPages ? ' disabled' : ''} style="padding:2px 8px;font-size:11px;background:rgba(255,255,255,0.12);border:1px solid rgba(255,255,255,0.2);border-radius:3px;color:#fff;${currentPage >= totalPages ? 'opacity:0.35;cursor:default;' : 'cursor:pointer;'}">下一页 ▶</button>`;
                html += '</div>';
            } else {
                html += '<div style="opacity:0.7;">暂无记录</div>';
            }

            html += '';

            panel.innerHTML = html;
        }

        let historyDragInfo = null;

        panel.addEventListener('mousedown', function (e) {
            if (e.button !== 0) return;
            if (e.target.closest('button')) return;
            const rect = panel.getBoundingClientRect();
            historyDragInfo = {
                startX: e.clientX,
                startY: e.clientY,
                startTop: rect.top,
                startLeft: rect.left,
                dragged: false
            };
            const titleEl = panel.querySelector('.bili-timer-history-title');
            if (titleEl) titleEl.style.cursor = 'grabbing';

            const onMove = function (ev) {
                if (!historyDragInfo) return;
                const dx = ev.clientX - historyDragInfo.startX;
                const dy = ev.clientY - historyDragInfo.startY;
                if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
                    historyDragInfo.dragged = true;
                    panel.style.top = Math.max(0, historyDragInfo.startTop + dy) + 'px';
                    panel.style.left = Math.max(0, historyDragInfo.startLeft + dx) + 'px';
                }
            };

            const onUp = function () {
                document.removeEventListener('mousemove', onMove);
                document.removeEventListener('mouseup', onUp);
                if (titleEl) titleEl.style.cursor = 'grab';
                if (historyDragInfo && historyDragInfo.dragged) {
                    storeSet(HISTORY_TOP_KEY, panel.style.top);
                    storeSet(HISTORY_LEFT_KEY, panel.style.left);
                }
                historyDragInfo = null;
            };

            document.addEventListener('mousemove', onMove);
            document.addEventListener('mouseup', onUp);
        });

        panel.addEventListener('click', function (e) {
            const btn = e.target.closest('button');
            if (!btn) return;

            if (btn.hasAttribute('data-close')) {
                panel.remove();
                return;
            }

            if (btn.hasAttribute('data-page-size')) {
                pageSize = parseInt(btn.getAttribute('data-page-size'), 10);
                currentPage = 1;
                savePageSize(pageSize);
                renderPage();
                return;
            }

            if (btn.hasAttribute('data-page')) {
                const action = btn.getAttribute('data-page');
                if (action === 'prev' && currentPage > 1) {
                    currentPage--;
                    renderPage();
                } else if (action === 'next' && currentPage < getTotalPages()) {
                    currentPage++;
                    renderPage();
                }
                return;
            }
        });

        renderPage();
        document.body.appendChild(panel);
    }

    function formatDuration(ms) {
        const totalSeconds = Math.floor(ms / 1000);
        const h = Math.floor(totalSeconds / 3600);
        const m = Math.floor((totalSeconds % 3600) / 60);
        const s = totalSeconds % 60;
        const hh = String(h).padStart(2, '0');
        const mm = String(m).padStart(2, '0');
        const ss = String(s).padStart(2, '0');
        return `${hh}:${mm}:${ss}`;
    }

    function ensureOverlay() {
        if (overlayEl && document.body?.contains(overlayEl)) {
            return overlayEl;
        }

        const create = () => {
            if (overlayEl && document.body.contains(overlayEl)) return overlayEl;

            ensureThemeStyles();
            const savedTop = storeGet(DRAG_TOP_KEY, '10px');
            const savedLeft = storeGet(DRAG_LEFT_KEY, '10px');
            const currentTheme = readTheme();

            const div = document.createElement('div');
            div.id = 'bili-daily-timer-overlay';
            div.style.cssText = `
                position: fixed;
                top: ${savedTop};
                left: ${savedLeft};
                z-index: 999999;
                padding: 6px 10px;
                background: rgba(0, 0, 0, 0.65);
                color: #ffffff;
                border-radius: 6px;
                font-size: 12px;
                font-family: -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,'Noto Sans',sans-serif;
                line-height: 1.4;
                cursor: grab;
                user-select: none;
                white-space: nowrap;
                box-shadow: 0 2px 6px rgba(0, 0, 0, 0.35);
                backdrop-filter: blur(4px);
            `;

            div.title = '拖拽移动位置 | 单击折叠/展开 | 双击导出历史到控制台';

            const collapsed = readCollapsed();
            div.dataset.collapsed = collapsed ? '1' : '0';

            if (currentTheme === 'light') {
                div.classList.add('bili-timer-theme-light');
            }

            let dragInfo = null;

            div.addEventListener('mousedown', function (e) {
                if (e.button !== 0) return;
                if (e.target.closest('.bili-timer-history-btn') || e.target.closest('.bili-timer-theme-btn')) return;
                const rect = this.getBoundingClientRect();
                dragInfo = {
                    startX: e.clientX,
                    startY: e.clientY,
                    startTop: rect.top,
                    startLeft: rect.left,
                    dragged: false
                };
                this.style.cursor = 'grabbing';

                const onMove = (ev) => {
                    if (!dragInfo) return;
                    const dx = ev.clientX - dragInfo.startX;
                    const dy = ev.clientY - dragInfo.startY;
                    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
                        dragInfo.dragged = true;
                        this.style.top = Math.max(0, dragInfo.startTop + dy) + 'px';
                        this.style.left = Math.max(0, dragInfo.startLeft + dx) + 'px';
                    }
                };

                const onUp = () => {
                    document.removeEventListener('mousemove', onMove);
                    document.removeEventListener('mouseup', onUp);
                    this.style.cursor = 'grab';
                    if (dragInfo && dragInfo.dragged) {
                        storeSet(DRAG_TOP_KEY, this.style.top);
                        storeSet(DRAG_LEFT_KEY, this.style.left);
                    }
                };

                document.addEventListener('mousemove', onMove);
                document.addEventListener('mouseup', onUp);
            });

            div.addEventListener('click', function (e) {
                e.stopPropagation();
                if (dragInfo && dragInfo.dragged) {
                    dragInfo = null;
                    return;
                }
                dragInfo = null;
                if (e.target.closest('.bili-timer-theme-btn')) {
                    const newTheme = readTheme() === 'dark' ? 'light' : 'dark';
                    saveTheme(newTheme);
                    if (newTheme === 'light') {
                        this.classList.add('bili-timer-theme-light');
                    } else {
                        this.classList.remove('bili-timer-theme-light');
                    }
                    const historyPanel = document.getElementById('bili-timer-history-panel');
                    if (historyPanel) {
                        if (newTheme === 'light') {
                            historyPanel.classList.add('bili-timer-theme-light');
                        } else {
                            historyPanel.classList.remove('bili-timer-theme-light');
                        }
                    }
                    renderOverlay();
                    return;
                }
                if (e.target.closest('.bili-timer-history-btn')) {
                    showHistoryPanel();
                    return;
                }
                if (e.detail === 2) {
                    exportHistoryToConsole();
                    return;
                }
                const nowCollapsed = this.dataset.collapsed === '1' ? false : true;
                this.dataset.collapsed = nowCollapsed ? '1' : '0';
                saveCollapsed(nowCollapsed);
                if (nowCollapsed) {
                    const hp = document.getElementById('bili-timer-history-panel');
                    if (hp) hp.remove();
                }
                renderOverlay();
            });

            overlayEl = div;
            document.body.appendChild(div);
            renderOverlay();
            return div;
        };

        if (document.readyState === 'loading' || !document.body) {
            document.addEventListener('DOMContentLoaded', create, { once: true });
            return null;
        }
        return create();
    }

    function readCollapsed() {
        return storeGet(COLLAPSE_KEY, '0') === '1';
    }

    function saveCollapsed(v) {
        storeSet(COLLAPSE_KEY, v ? '1' : '0');
    }

    function readTheme() {
        return storeGet(THEME_KEY, 'dark');
    }

    function saveTheme(v) {
        storeSet(THEME_KEY, v);
    }

    function readPageSize() {
        const v = storeGet(PAGE_SIZE_KEY, 30);
        return [30, 45, 60].includes(v) ? v : 30;
    }

    function savePageSize(v) {
        storeSet(PAGE_SIZE_KEY, v);
    }

    function ensureThemeStyles() {
        if (document.getElementById('bili-timer-theme-styles')) return;
        const style = document.createElement('style');
        style.id = 'bili-timer-theme-styles';
        style.textContent = `
            #bili-daily-timer-overlay.bili-timer-theme-light {
                background: rgba(255, 255, 255, 0.88) !important;
                color: #333 !important;
                box-shadow: 0 2px 6px rgba(0, 0, 0, 0.12) !important;
            }
            .bili-timer-theme-light .bili-timer-history-btn,
            .bili-timer-theme-light .bili-timer-theme-btn {
                background: rgba(0, 0, 0, 0.06) !important;
                border-color: rgba(0, 0, 0, 0.18) !important;
                color: #333 !important;
            }
            #bili-timer-history-panel.bili-timer-theme-light {
                background: rgba(255, 255, 255, 0.92) !important;
                color: #333 !important;
                box-shadow: 0 4px 12px rgba(0, 0, 0, 0.12) !important;
            }
            #bili-timer-history-panel.bili-timer-theme-light button {
                background: rgba(0, 0, 0, 0.06) !important;
                border-color: rgba(0, 0, 0, 0.18) !important;
                color: #333 !important;
            }
            #bili-timer-history-panel.bili-timer-theme-light .bili-timer-active {
                background: rgba(0, 0, 0, 0.18) !important;
                border-color: rgba(0, 0, 0, 0.32) !important;
            }
        `;
        document.head.appendChild(style);
    }

    function renderOverlay() {
        const el = overlayEl || ensureOverlay();
        if (!el) return;

        const collapsed = el.dataset.collapsed === '1';
        const timeStr = formatDuration(accumulatedMs);
        const dateStr = currentDateStr;

        if (collapsed) {
            el.textContent = `⏱ ${timeStr} | 📺 ${videoOpenCount}次`;
        } else {
            el.innerHTML = `
                <div style="font-weight:600;margin-bottom:2px;">今日在 B 站</div>
                <div style="font-weight:700;font-size:13px;">${timeStr}</div>
                <div style="opacity:0.85;font-size:11px;">点开视频：${videoOpenCount} 次</div>
                <div style="opacity:0.75;font-size:11px;">日期：${dateStr}</div>
                <button class="bili-timer-history-btn" style="margin-top:6px;padding:3px 8px;font-size:11px;background:rgba(255,255,255,0.2);border:1px solid rgba(255,255,255,0.3);border-radius:4px;color:#fff;cursor:pointer;">查看历史数据</button>
                <button class="bili-timer-theme-btn" style="margin-top:6px;margin-left:4px;padding:3px 8px;font-size:11px;background:rgba(255,255,255,0.2);border:1px solid rgba(255,255,255,0.3);border-radius:4px;color:#fff;cursor:pointer;">${readTheme() === 'dark' ? '☀ 浅色' : '🌙 深色'}</button>
            `;
        }
    }

    function settleDelta(force) {
        const now = Date.now();
        const visible = document.visibilityState === 'visible';

        if (!visible && !force) {
            // 页面不可见且不是强制结算时，仍然更新 lastTickTime 防止长时间跨度
            lastTickTime = now;
            return;
        }

        let newDateStr = getTodayStr();
        if (newDateStr !== currentDateStr) {
            // 日期变更：切到新的一天，旧天不再继续加时
            currentDateStr = newDateStr;
            accumulatedMs = loadTodayMs(currentDateStr);
            videoOpenCount = loadTodayVideoCount(currentDateStr);
        } else {
            // 每秒与存储同步，解决多标签/动态与主页切换后显示不刷新的问题
            const storedMs = loadTodayMs(currentDateStr);
            const storedVideo = loadTodayVideoCount(currentDateStr);
            accumulatedMs = Math.max(accumulatedMs, storedMs);
            videoOpenCount = Math.max(videoOpenCount, storedVideo);
        }

        const delta = now - lastTickTime;
        if (delta > 0 && delta < 1000 * 60 * 60 * 24) {
            accumulatedMs += delta;
            saveTodayMs(currentDateStr, accumulatedMs);
        }
        saveTodayVideoCount(currentDateStr, videoOpenCount);  // 每次结算都写入，保证视频次数也持久化

        lastTickTime = now;
        renderOverlay();
    }

    function startTicking() {
        if (ticking) return;
        ticking = true;
        lastTickTime = Date.now();
        ensureOverlay();

        timerId = window.setInterval(() => {
            // 定时器只在页面可见时真正累计，避免后台节流造成巨大误差
            if (document.visibilityState === 'visible') {
                settleDelta(false);
            } else {
                lastTickTime = Date.now();
            }
        }, 1000);
    }

    function stopTicking() {
        if (!ticking) return;
        ticking = false;
        if (timerId != null) {
            clearInterval(timerId);
            timerId = null;
        }
    }

    function handleVisibilityChange() {
        if (document.visibilityState === 'hidden') {
            settleDelta(true);
        } else {
            // 切回可见时立即从存储同步并刷新显示，避免多标签/子域切换后显示滞后
            const dateStr = getTodayStr();
            accumulatedMs = Math.max(accumulatedMs, loadTodayMs(dateStr));
            videoOpenCount = Math.max(videoOpenCount, loadTodayVideoCount(dateStr));
            lastTickTime = Date.now();
            renderOverlay();
        }
    }

    function handlePageHide() {
        // 页面即将卸载时强制结算
        settleDelta(true);
        stopTicking();
    }

    function patchHistory() {
        try {
            const rawPush = history.pushState;
            const rawReplace = history.replaceState;

            function wrap(fn) {
                return function () {
                    const ret = fn.apply(this, arguments);
                    onRouteChange();
                    return ret;
                };
            }

            if (rawPush && !rawPush.__biliTimerWrapped) {
                history.pushState = wrap(rawPush);
                history.pushState.__biliTimerWrapped = true;
            }
            if (rawReplace && !rawReplace.__biliTimerWrapped) {
                history.replaceState = wrap(rawReplace);
                history.replaceState.__biliTimerWrapped = true;
            }

            window.addEventListener('hashchange', onRouteChange);
        } catch (e) {
            console.warn('[BiliTimer] patch history 失败:', e);
        }
    }

    function onRouteChange() {
        // B 站站内跳转时：先结算旧页时间，再开始新一轮
        settleDelta(true);
        lastTickTime = Date.now();
        ensureOverlay();
        recordVideoOpen();
    }

    function init() {
        // 如果不是主文档（如 iframe 内），可以按需筛掉，这里简单全部统计
        ensureOverlay();
        startTicking();
        recordVideoOpen();

        document.addEventListener('visibilitychange', handleVisibilityChange);
        window.addEventListener('pagehide', handlePageHide);
        window.addEventListener('beforeunload', handlePageHide);

        patchHistory();

        console.log('[BiliTimer] 已启动，当前日期:', currentDateStr, '已累计(ms):', accumulatedMs);
    }

    // 在尽量早的时机启动计时与事件监听
    if (document.readyState === 'complete' || document.readyState === 'interactive') {
        init();
    } else {
        document.addEventListener('DOMContentLoaded', init, { once: true });
    }
})();


