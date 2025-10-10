// OAuth tokens
let accessToken = null;
let tokenExpiryTime = null;

// Auto-pause configuration
let autoPauseEnabled = true;
let autoPauseInterval = getRandomInterval(5, 10);
let autoPauseRestTime = getRandomRestTime(10, 15);
let recordsScrapedSinceLastAutoPause = 0;
let autoPauseTimeout = null;
let isInAutoPause = false;

// Scraping state (single source of truth)
let scrapingState = "idle"; // idle, scraping, paused, auto-paused, completed
let isScrapingActive = false;
let isPaused = false;
let scrapingResults = [];
let currentProfileIndex = 0;
let totalProfiles = 0;
let profileUrls = [];
let activeTabId = null;
let sessionSheetId = null;
let sessionGid = null;

// Page load tracking
let pageLoadTimeout = null;
let pageReadinessTimeout = null;
let currentTabListener = null;

// Retry logic
let maxRetries = 2;
let currentRetryCount = 0;

// Auto-push configuration
let autoPushInterval = 10;
let lastPushIndex = 0;

// Daily limits
let maxScrapePerDay = 100;
let dailyScrapeCount = 0;
let lastScrapeDate = new Date().toDateString();

// Operation lock to prevent race conditions (FIXED: Now properly used)
let operationLock = false;

// Content script injection tracking (NEW: Prevent duplicate injections)
let isInitiatingProfileScraping = false;
let injectedTabs = new Set();
let lastInjectionTime = new Map();

// NEW: Safety timeout tracking
let currentSafetyTimeout = null;
let waitingForProfileResult = false;

let keepAliveInterval = null;

function startKeepAlive() {
    // Keep the service worker alive during active scraping
    if (keepAliveInterval) {
        clearInterval(keepAliveInterval);
    }

    console.log("🔥 Starting keep-alive mechanism");

    // Ping ourselves every 20 seconds to prevent service worker from sleeping
    keepAliveInterval = setInterval(() => {
        if (isScrapingActive && !isPaused) {
            console.log("💓 Keep-alive ping (scraping active)");
            chrome.runtime.getPlatformInfo().then(() => {
                // This ensures the service worker stays awake
            }).catch(() => { });
        } else if (!isScrapingActive && !isPaused) {
            console.log("⏹️ Scraping not active, stopping keep-alive");
            stopKeepAlive();
        }
    }, 20000); // Every 20 seconds
}

function stopKeepAlive() {
    if (keepAliveInterval) {
        console.log("🛑 Stopping keep-alive mechanism");
        clearInterval(keepAliveInterval);
        keepAliveInterval = null;
    }
}

function getRandomInterval(min, max) {
    return Math.floor(Math.random() * (max - min + 1)) + min;
}

function getRandomRestTime(minMinutes, maxMinutes) {
    const minutes = Math.random() * (maxMinutes - minMinutes) + minMinutes;
    return Math.floor(minutes * 60 * 1000);
}

async function persistScrapedResults() {
    try {
        await chrome.storage.local.set({
            scrapedResults: scrapingResults,
            lastPushIndex: lastPushIndex
        });
        console.log(`✅ Persisted ${scrapingResults.length} results to storage`);
    } catch (error) {
        console.error("Failed to persist scraped results:", error);
    }
}

async function loadScrapedResults() {
    try {
        const stored = await chrome.storage.local.get(['scrapedResults', 'lastPushIndex']);

        if (stored.scrapedResults && Array.isArray(stored.scrapedResults)) {
            scrapingResults = stored.scrapedResults;
            console.log(`✅ Loaded ${scrapingResults.length} results from storage`);
        }

        if (stored.lastPushIndex !== undefined) {
            lastPushIndex = stored.lastPushIndex;
        }
    } catch (error) {
        console.error("Failed to load scraped results:", error);
    }
}

async function clearPersistedResults() {
    try {
        await chrome.storage.local.remove(['scrapedResults', 'lastPushIndex']);
        console.log("✅ Cleared persisted results from storage");
    } catch (error) {
        console.error("Failed to clear persisted results:", error);
    }
}

// State persistence
async function persistState() {
    try {
        const state = {
            scrapingState,
            isScrapingActive,
            isPaused,
            isInAutoPause,
            currentProfileIndex,
            totalProfiles,
            profileUrls,
            activeTabId,
            lastPushIndex,
            scrapingResultsCount: scrapingResults.length,
            dailyScrapeCount,
            lastScrapeDate,
            sessionSheetId,
            sessionGid,
            timestamp: Date.now()
        };

        await chrome.storage.local.set({ backgroundState: state });
        await persistScrapedResults();

        console.log("State persisted");
    } catch (error) {
        console.warn("Could not persist state:", error);
    }
}

async function restoreState() {
    try {
        const stored = await chrome.storage.local.get(['backgroundState']);

        if (stored.backgroundState) {
            const state = stored.backgroundState;
            const age = Date.now() - (state.timestamp || 0);

            if (age < 7200000) {
                scrapingState = state.scrapingState || "idle";
                currentProfileIndex = state.currentProfileIndex || 0;
                totalProfiles = state.totalProfiles || 0;
                lastPushIndex = state.lastPushIndex || 0;
                dailyScrapeCount = state.dailyScrapeCount || 0;
                lastScrapeDate = state.lastScrapeDate || new Date().toDateString();
                sessionSheetId = state.sessionSheetId || null;
                sessionGid = state.sessionGid || null;

                if (state.profileUrls && Array.isArray(state.profileUrls)) {
                    profileUrls = state.profileUrls;
                }

                await loadScrapedResults();

                if (state.activeTabId) {
                    try {
                        const tab = await chrome.tabs.get(state.activeTabId);
                        if (tab && tab.url && tab.url.includes('linkedin.com')) {
                            activeTabId = state.activeTabId;
                            console.log(`✅ Restored valid tab: ${activeTabId}`);
                        } else {
                            console.log(`⚠️ Restored tab not on LinkedIn, clearing activeTabId`);
                            activeTabId = null;
                        }
                    } catch (error) {
                        console.log(`⚠️ Restored tab no longer exists, clearing activeTabId`);
                        activeTabId = null;
                    }
                }

                console.log(`State restored: ${scrapingState}, ${currentProfileIndex}/${totalProfiles}, ${scrapingResults.length} results`);

                // NEW: Restart keep-alive if scraping was active
                if (state.isScrapingActive && scrapingState === "scraping") {
                    console.log("🔥 Restarting keep-alive for restored scraping session");
                    isScrapingActive = true;
                    isPaused = false;
                    startKeepAlive();
                }

                if (state.isInAutoPause) {
                    await recoverAutoPauseState();
                }
            } else {
                console.log("Stored state too old, starting fresh");
            }
        }
    } catch (error) {
        console.error("Error restoring state:", error);
    }
}

async function authenticate() {
    return new Promise((resolve, reject) => {
        chrome.identity.launchWebAuthFlow(
            {
                url: `https://accounts.google.com/o/oauth2/auth?client_id=782044237037-47bhoo6r33grovhanh9u61bjuq6kbje8.apps.googleusercontent.com&response_type=token&redirect_uri=https://${chrome.runtime.id}.chromiumapp.org/&scope=https://www.googleapis.com/auth/spreadsheets`,
                interactive: true
            },
            (redirectUrl) => {
                if (chrome.runtime.lastError || !redirectUrl) {
                    reject(new Error(chrome.runtime.lastError?.message || "Authentication failed"));
                    return;
                }

                const urlParams = new URLSearchParams(new URL(redirectUrl).hash.substring(1));
                accessToken = urlParams.get("access_token");
                const expiresIn = urlParams.get("expires_in");
                tokenExpiryTime = Date.now() + (parseInt(expiresIn || "3600") * 1000);

                chrome.storage.local.set({ accessToken, tokenExpiryTime });
                resolve(accessToken);
            }
        );
    });
}

function isTokenValid(token, expiryTime) {
    if (!token || !expiryTime) return false;
    return Date.now() < (expiryTime - 300000);
}

async function getAccessToken() {
    if (accessToken && tokenExpiryTime && isTokenValid(accessToken, tokenExpiryTime)) {
        return accessToken;
    }

    const stored = await chrome.storage.local.get(["accessToken", "tokenExpiryTime"]);
    if (stored.accessToken && stored.tokenExpiryTime &&
        isTokenValid(stored.accessToken, stored.tokenExpiryTime)) {
        accessToken = stored.accessToken;
        tokenExpiryTime = stored.tokenExpiryTime;
        return accessToken;
    }

    return authenticate();
}

async function initializeDailyLimit() {
    const result = await chrome.storage.local.get(['dailyScrapeCount', 'lastScrapeDate', 'maxScrapePerDay']);
    const today = new Date().toDateString();

    if (result.lastScrapeDate === today) {
        dailyScrapeCount = result.dailyScrapeCount || 0;
    } else {
        dailyScrapeCount = 0;
        await chrome.storage.local.set({
            dailyScrapeCount: 0,
            lastScrapeDate: today
        });
    }

    maxScrapePerDay = result.maxScrapePerDay || 100;
    lastScrapeDate = today;
}

async function acquireLock(operation, timeout = 30000) {
    const startTime = Date.now();

    while (operationLock) {
        if (Date.now() - startTime > timeout) {
            console.error(`Lock timeout for operation: ${operation}`);
            return false;
        }
        await new Promise(resolve => setTimeout(resolve, 100));
    }

    operationLock = true;
    console.log(`🔒 Lock acquired for: ${operation}`);
    return true;
}

function releaseLock(operation) {
    operationLock = false;
    console.log(`🔓 Lock released for: ${operation}`);
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    console.log(`Message received: ${request.action}, state: ${scrapingState}, lock: ${operationLock}`);

    const handleAsync = async () => {
        try {
            switch (request.action) {
                case "pageReady":
                    console.log(`📍 pageReady received: paused=${isPaused}, operationLock=${operationLock}, state=${scrapingState}`);

                    if (isPaused || operationLock || scrapingState !== "scraping") {
                        console.log(`⏭️ Ignoring pageReady - not actively scraping`);
                        return { status: "ignored" };
                    }

                    if (pageReadinessTimeout) {
                        clearTimeout(pageReadinessTimeout);
                        pageReadinessTimeout = null;
                    }

                    if (isLinkedIn404Page(request.url)) {
                        handlePageLoadError("Profile not found (404)");
                        return { status: "404_detected" };
                    }

                    return { status: "acknowledged" };

                case "pauseScraping":
                    if (scrapingState !== "scraping") {
                        return { status: "not_scraping" };
                    }

                    const pauseLockAcquired = await acquireLock("pauseScraping", 5000);
                    if (!pauseLockAcquired) {
                        return { status: "error", message: "Could not acquire lock" };
                    }

                    try {
                        isPaused = true;
                        isScrapingActive = false;
                        scrapingState = "paused";
                        cleanupAllOperations();

                        // NEW: Stop keep-alive when paused
                        stopKeepAlive();

                        chrome.runtime.sendMessage({
                            action: "scrapingStopped",
                            completed: currentProfileIndex,
                            total: totalProfiles,
                            recordsSinceLastPush: scrapingResults.length - lastPushIndex
                        }).catch(() => { });

                        await persistState();
                        return { status: "paused", completed: currentProfileIndex };
                    } finally {
                        releaseLock("pauseScraping");
                    }

                case "resumeScraping":
                    if (scrapingState !== "paused" && scrapingState !== "auto-paused") {
                        return { status: "error", message: "No paused session to resume" };
                    }

                    if (currentProfileIndex >= totalProfiles) {
                        return { status: "completed", message: "All profiles completed" };
                    }

                    const resumeLockAcquired = await acquireLock("resumeScraping", 5000);
                    if (!resumeLockAcquired) {
                        return { status: "error", message: "Could not acquire lock" };
                    }

                    try {
                        const currentStorage = await chrome.storage.local.get(['sheetId', 'gid']);
                        if (!sessionSheetId || !sessionGid) {
                            return {
                                status: "error",
                                message: "Session data missing. Please start a new scraping session."
                            };
                        }

                        if (currentStorage.sheetId !== sessionSheetId || currentStorage.gid !== sessionGid) {
                            console.error("Sheet changed during pause:", {
                                session: `${sessionSheetId}/${sessionGid}`,
                                current: `${currentStorage.sheetId}/${currentStorage.gid}`
                            });

                            scrapingState = "idle";
                            isScrapingActive = false;
                            isPaused = false;
                            profileUrls = [];
                            currentProfileIndex = 0;
                            totalProfiles = 0;
                            sessionSheetId = null;
                            sessionGid = null;

                            await persistState();

                            return {
                                status: "session_invalid",
                                message: "Sheet changed. Please start a new scraping session.",
                                requiresRefresh: true
                            };
                        }

                        const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
                        if (tabs.length === 0) {
                            return { status: "error", message: "No active tab found" };
                        }

                        const tab = tabs[0];
                        if (!tab.url || !tab.url.includes('linkedin.com')) {
                            return { status: "error", message: "Active tab must be on LinkedIn" };
                        }

                        activeTabId = tabs[0].id;
                        isPaused = false;
                        isScrapingActive = true;
                        scrapingState = "scraping";

                        // NEW: Restart keep-alive when resuming
                        startKeepAlive();

                        if (isInAutoPause && autoPauseTimeout) {
                            clearTimeout(autoPauseTimeout);
                            autoPauseTimeout = null;
                            isInAutoPause = false;
                            currentProfileIndex++;
                        }

                        chrome.runtime.sendMessage({
                            action: "scrapingResumed",
                            currentIndex: currentProfileIndex,
                            total: totalProfiles,
                            recordsSinceLastPush: scrapingResults.length - lastPushIndex
                        }).catch(() => { });

                        await persistState();
                        setTimeout(() => scrapeNextProfile(), 1000);
                        return { status: "resumed", currentIndex: currentProfileIndex };
                    } finally {
                        releaseLock("resumeScraping");
                    }

                case "startScraping":
                    const startLockAcquired = await acquireLock("startScraping", 5000);
                    if (!startLockAcquired) {
                        return { status: "processing", message: "Already processing" };
                    }

                    try {
                        if (isScrapingActive && scrapingState === "scraping" && !isPaused) {
                            return { status: "already_running", message: "Already scraping" };
                        }

                        profileUrls = request.urls || [];
                        if (!profileUrls.length) {
                            return { status: "error", message: "No URLs provided" };
                        }

                        activeTabId = request.tabId;
                        if (!activeTabId) {
                            return { status: "error", message: "No tab ID provided" };
                        }

                        try {
                            const tab = await chrome.tabs.get(activeTabId);
                            if (!tab.url || (!tab.url.includes('linkedin.com') && !tab.url.startsWith('http'))) {
                                return { status: "error", message: "Invalid tab - must be able to navigate to LinkedIn" };
                            }
                        } catch (error) {
                            return { status: "error", message: "Invalid tab ID" };
                        }

                        const sheetStorage = await chrome.storage.local.get(['sheetId', 'gid']);
                        sessionSheetId = sheetStorage.sheetId;
                        sessionGid = sheetStorage.gid;

                        if (!sessionSheetId || !sessionGid) {
                            return { status: "error", message: "Sheet information missing" };
                        }

                        console.log(`Starting new session for sheet: ${sessionSheetId}/${sessionGid}`);

                        if (scrapingState !== "paused") {
                            scrapingResults = [];
                            currentProfileIndex = 0;
                            lastPushIndex = 0;
                            recordsScrapedSinceLastAutoPause = 0;
                        }

                        totalProfiles = profileUrls.length;
                        isPaused = false;
                        isScrapingActive = true;
                        scrapingState = "scraping";

                        // NEW: Start keep-alive when scraping starts
                        startKeepAlive();

                        await persistState();

                        setTimeout(() => scrapeNextProfile(), 100);

                        return {
                            status: "started",
                            totalProfiles: totalProfiles,
                            currentIndex: currentProfileIndex
                        };
                    } finally {
                        releaseLock("startScraping");
                    }

                case "profileScraped":
                    if (isPaused) {
                        return { status: "ignored" };
                    }

                    if (!waitingForProfileResult) {
                        console.warn("⚠️ Received late/duplicate profileScraped message, ignoring");
                        return { status: "ignored_late" };
                    }

                    handleProfileResult(request.profile, request.url);
                    return { status: "received" };

                case "cancelAutoPause":
                    if (!isInAutoPause) {
                        return { status: "not_in_auto_pause" };
                    }

                    if (autoPauseTimeout) {
                        clearTimeout(autoPauseTimeout);
                        autoPauseTimeout = null;
                    }

                    isInAutoPause = false;
                    await chrome.storage.local.remove(['autoPauseState']);

                    if (currentProfileIndex < totalProfiles) {
                        currentProfileIndex++;

                        if (currentProfileIndex < totalProfiles) {
                            isScrapingActive = true;
                            scrapingState = "scraping";

                            chrome.runtime.sendMessage({
                                action: "autoPauseEnded",
                                currentIndex: currentProfileIndex,
                                total: totalProfiles,
                                recordsSinceLastPush: scrapingResults.length - lastPushIndex,
                                naturalResume: false
                            }).catch(() => { });

                            await persistState();
                            setTimeout(() => scrapeNextProfile(), 1000);
                        } else {
                            finalizeScraping();
                        }
                    } else {
                        finalizeScraping();
                    }

                    return { status: "cancelled" };

                case "getScrapeStatus":
                    let autoPauseTimeRemaining = 0;
                    if (isInAutoPause) {
                        const stored = await chrome.storage.local.get(['autoPauseState']);
                        if (stored.autoPauseState) {
                            const elapsed = Date.now() - stored.autoPauseState.pauseStartTime;
                            autoPauseTimeRemaining = Math.max(0, Math.floor((stored.autoPauseState.restTime - elapsed) / 1000));
                        }
                    }

                    return {
                        status: scrapingState,
                        isActive: isScrapingActive,
                        currentIndex: currentProfileIndex,
                        total: totalProfiles,
                        isPaused: isPaused,
                        isInAutoPause: isInAutoPause,
                        autoPauseTimeRemaining: autoPauseTimeRemaining,
                        resultsCount: scrapingResults.length
                    };

                case "getScrapingResults":
                    return {
                        results: scrapingResults,
                        count: scrapingResults.length,
                        isActive: isScrapingActive,
                        currentIndex: currentProfileIndex,
                        total: totalProfiles,
                        state: scrapingState
                    };

                case "clearResults":
                    scrapingResults = [];
                    lastPushIndex = 0;
                    await clearPersistedResults();
                    await persistState();
                    return { status: "cleared" };

                case "pushToSheets":
                    const previousState = scrapingState;
                    try {
                        await pushDataToSheets();
                        lastPushIndex = scrapingResults.length;
                        await clearPersistedResults();
                        await persistState();

                        chrome.runtime.sendMessage({
                            action: "pushCompleted",
                            preservedState: previousState,
                            resultCount: scrapingResults.length
                        }).catch(() => { });

                        return { success: true };
                    } catch (error) {
                        return { success: false, error: error.message };
                    }

                case "setAutoPushInterval":
                    autoPushInterval = request.interval || 10;
                    return { status: "success", interval: autoPushInterval };

                case "setMaxScrapePerDay":
                    maxScrapePerDay = request.maxLimit || 100;
                    await chrome.storage.local.set({ maxScrapePerDay: maxScrapePerDay });
                    return { status: "success", maxLimit: maxScrapePerDay };

                case "getAccessToken":
                    try {
                        const token = await getAccessToken();
                        return { token: token };
                    } catch (error) {
                        return { token: null, error: error.message };
                    }

                case "resetSession":
                    profileUrls = [];
                    scrapingResults = [];
                    currentProfileIndex = 0;
                    totalProfiles = 0;
                    lastPushIndex = 0;
                    sessionSheetId = null;
                    sessionGid = null;
                    scrapingState = "idle";
                    isScrapingActive = false;
                    isPaused = false;
                    isInAutoPause = false;
                    recordsScrapedSinceLastAutoPause = 0;
                    operationLock = false;

                    cleanupAllOperations();

                    injectedTabs.clear();
                    lastInjectionTime.clear();

                    await chrome.storage.local.remove([
                        'scrapedResults',
                        'lastPushIndex',
                        'resultsTimestamp',
                        'backgroundState',
                        'autoPauseState',
                        'accessToken', 'gid', 'selectedPersonalColumn', 'sheetId', 'sheetUrl', 'tokenExpiryTime'
                    ]);

                    console.log("✅ Session reset completed");
                    return { status: "reset", message: "Session cleared successfully" };

                case "scrapeCompleted":
                    if (isPaused) {
                        return { status: "ignored" };
                    }

                    if (request.result && request.result.status === "success") {
                        console.log("✅ Scrape completed successfully from content script");
                        return { status: "acknowledged" };
                    }
                    return { status: "received" };

                case "scrapeError":
                    if (isPaused) {
                        return { status: "ignored" };
                    }

                    console.error("❌ Content script reported error:", request.error);
                    handlePageLoadError(`Content script error: ${request.error}`);
                    return { status: "acknowledged" };

                default:
                    return { status: "unknown_action" };
            }
        } catch (error) {
            console.error(`Error handling ${request.action}:`, error);
            return { status: "error", message: error.message };
        }
    };

    handleAsync().then(sendResponse);
    return true;
});

function cleanupAllOperations() {
    if (pageLoadTimeout) {
        clearTimeout(pageLoadTimeout);
        pageLoadTimeout = null;
    }

    if (pageReadinessTimeout) {
        clearTimeout(pageReadinessTimeout);
        pageReadinessTimeout = null;
    }

    if (autoPauseTimeout) {
        clearTimeout(autoPauseTimeout);
        autoPauseTimeout = null;
    }

    if (currentTabListener) {
        chrome.tabs.onUpdated.removeListener(currentTabListener);
        currentTabListener = null;
    }
    if (currentSafetyTimeout) {
        clearTimeout(currentSafetyTimeout);
        currentSafetyTimeout = null;
    }
    waitingForProfileResult = false;
}

function isLinkedIn404Page(url) {
    return url && (url.includes('/404/') || url.includes('linkedin.com/404') || url.endsWith('/404'));
}

function scrapeNextProfile() {
    if (!isScrapingActive || isPaused) {
        console.log("Scraping stopped");
        return;
    }

    if (currentProfileIndex >= profileUrls.length) {
        finalizeScraping();
        return;
    }

    currentRetryCount = 0;
    attemptProfileScraping();
}

function attemptProfileScraping() {
    if (isPaused || !isScrapingActive) {
        return;
    }

    cleanupPageLoadListeners();

    const url = getCurrentProfileUrl();
    if (!url) {
        console.error("Cannot get valid URL");
        currentProfileIndex++;
        if (currentProfileIndex < totalProfiles) {
            setTimeout(() => attemptProfileScraping(), 1000);
        } else {
            finalizeScraping();
        }
        return;
    }

    if (!url.includes('linkedin.com') || url.includes('/404')) {
        console.warn(`Invalid LinkedIn URL: ${url}`);
        handlePageLoadError("Invalid LinkedIn URL");
        return;
    }

    console.log(`Scraping profile ${currentProfileIndex + 1}/${totalProfiles}`);

    chrome.tabs.update(activeTabId, { url: url }, (tab) => {
        if (chrome.runtime.lastError) {
            console.error("Failed to navigate tab:", chrome.runtime.lastError);
            handleNavigationError();
            return;
        }
        setupEnhancedPageLoadDetection();
    });
}

function getCurrentProfileUrl() {
    if (!profileUrls || !Array.isArray(profileUrls) ||
        currentProfileIndex < 0 || currentProfileIndex >= profileUrls.length) {
        return null;
    }

    const url = profileUrls[currentProfileIndex];
    if (!url || typeof url !== 'string') {
        return null;
    }

    return url.trim();
}

function setupEnhancedPageLoadDetection() {
    if (isPaused) return;

    cleanupPageLoadListeners();

    let lastCompleteTime = 0;
    const DEBOUNCE_DELAY = 1500;
    let pageCompleteCount = 0;

    currentTabListener = (tabId, changeInfo, tab) => {
        if (isPaused) return;

        if (tabId === activeTabId && changeInfo.status === "complete") {
            const now = Date.now();

            if (now - lastCompleteTime < DEBOUNCE_DELAY) {
                console.log("⏭️ Ignoring duplicate 'complete' event (debounced)");
                return;
            }

            lastCompleteTime = now;
            pageCompleteCount++;

            if (pageLoadTimeout) {
                clearTimeout(pageLoadTimeout);
                pageLoadTimeout = null;
                console.log("✅ Timeout cancelled, page loaded naturally");
            }

            console.log("✅ Page complete, initiating profile scraping");
            initiateProfileScraping();
        }
    };

    chrome.tabs.onUpdated.addListener(currentTabListener);

    pageLoadTimeout = setTimeout(() => {
        if (isPaused) return;
        console.warn("⚠️ Page load timeout (10s)");
        initiateProfileScraping();
    }, 10000);
}

async function injectContentScriptIfNeeded(tabId) {
    const now = Date.now();
    const lastInjection = lastInjectionTime.get(tabId);

    if (lastInjection && (now - lastInjection) < 30000) {
        try {
            const pingResponse = await Promise.race([
                chrome.tabs.sendMessage(tabId, { action: "ping" }),
                new Promise((_, reject) => setTimeout(() => reject(new Error('Ping timeout')), 2000))
            ]);

            if (pingResponse && pingResponse.status === "ready") {
                console.log("✅ Content script already active, reusing");
                return true;
            }
        } catch (e) {
            console.log("⚠️ Existing content script not responding, will re-inject");
        }
    }

    try {
        await chrome.scripting.executeScript({
            target: { tabId: tabId },
            files: ['content.js']
        });

        injectedTabs.add(tabId);
        lastInjectionTime.set(tabId, now);
        console.log("✅ Content script injected");

        await new Promise(resolve => setTimeout(resolve, 2000));
        return true;
    } catch (error) {
        console.error("❌ Failed to inject content script:", error);
        return false;
    }
}

async function initiateProfileScraping() {
    if (isPaused) return;

    if (isInitiatingProfileScraping) {
        console.warn("⚠️ Already initiating, ignoring duplicate call");
        return;
    }

    if (currentSafetyTimeout) {
        clearTimeout(currentSafetyTimeout);
        console.warn("⚠️ Cleared stale safety timeout");
    }

    isInitiatingProfileScraping = true;


    const initialWait = 8000 + Math.floor(Math.random() * 4000);
    await new Promise(resolve => setTimeout(resolve, initialWait));
    try {
        cleanupPageLoadListeners();
        if (!activeTabId) throw new Error("No active tab ID");

        const tab = await chrome.tabs.get(activeTabId);
        if (!tab) throw new Error("Tab no longer exists");

        let waitAttempts = 0;
        while (tab.status !== 'complete' && waitAttempts < 20) {
            await new Promise(resolve => setTimeout(resolve, 500));
            waitAttempts++;
        }

        const spaWaitTime = 7000;
        console.log(`⏳ Waiting ${spaWaitTime / 1000}s for LinkedIn SPA...`);
        await new Promise(resolve => setTimeout(resolve, spaWaitTime));

        if (isPaused) return;

        const injected = await injectContentScriptIfNeeded(activeTabId);
        if (!injected) {
            throw new Error("Failed to inject content script");
        }

        let scriptReady = false;
        let pingAttempts = 0;
        const maxPingAttempts = 5;

        while (!scriptReady && pingAttempts < maxPingAttempts) {
            try {
                const backoffDelay = Math.min(1000 * Math.pow(1.5, pingAttempts), 5000);

                const pingResponse = await Promise.race([
                    chrome.tabs.sendMessage(activeTabId, { action: "ping" }),
                    new Promise((_, reject) =>
                        setTimeout(() => reject(new Error('Ping timeout')), 3000)
                    )
                ]);

                scriptReady = pingResponse && pingResponse.status === "ready";
                if (scriptReady) {
                    console.log(`✅ Content script ready (attempt ${pingAttempts + 1})`);
                    break;
                }
            } catch (pingError) {
                pingAttempts++;
                console.log(`⚠️ Ping attempt ${pingAttempts}/${maxPingAttempts} failed`);

                if (pingAttempts < maxPingAttempts) {
                    const backoffDelay = Math.min(1000 * Math.pow(1.5, pingAttempts), 5000);
                    await new Promise(resolve => setTimeout(resolve, backoffDelay));
                }
            }
        }

        if (!scriptReady) {
            throw new Error("Content script not ready after multiple attempts");
        }

        console.log("📤 Sending scrapeProfile command...");

        const ackResponse = await Promise.race([
            chrome.tabs.sendMessage(activeTabId, { action: "scrapeProfile" }),
            new Promise((_, reject) =>
                setTimeout(() => reject(new Error('Ack timeout')), 5000)
            )
        ]);

        if (ackResponse.status === "acknowledged") {
            console.log("✅ Scrape command acknowledged, waiting for results...");
            waitingForProfileResult = true;
            currentSafetyTimeout = setTimeout(() => {
                if (waitingForProfileResult && !isPaused) {
                    console.error("⚠️ Safety timeout: profile scraping took too long (5 min)");
                    waitingForProfileResult = false;
                    handlePageLoadError("Scraping safety timeout - may have crashed");
                }
            }, 300000); // 5 minutes
        } else if (ackResponse.status === "already_processing") {
            console.warn("⚠️ Content script already scraping");
        }

        console.log("✅ Scrape command acknowledged:", ackResponse);

    } catch (error) {
        console.error("❌ Failed to initiate scraping:", error);

        if (!isPaused) {
            if (error.message.includes("Could not establish connection") ||
                error.message.includes("message channel closed") ||
                error.message.includes("No tab with id") ||
                error.message.includes("Tab no longer exists")) {

                if (currentRetryCount < maxRetries) {
                    console.log(`🔄 Connection error, will retry (${currentRetryCount + 1}/${maxRetries})`);
                    handlePageLoadError("Page connection lost");
                } else {
                    console.error("❌ Max retries reached - connection repeatedly lost");
                    handlePageLoadError("Connection repeatedly lost");
                }
            } else if (currentRetryCount < maxRetries) {
                handlePageLoadError("Content script communication failed");
            } else {
                handlePageLoadError("Max retries reached");
            }
        }
    } finally {
        isInitiatingProfileScraping = false;
    }
}

function handlePageLoadError(errorReason) {
    if (isPaused) {
        return;
    }

    console.error(`Page load error: ${errorReason}`);

    const url = getCurrentProfileUrl();
    if (!url) {
        finalizeScraping();
        return;
    }

    if (errorReason.includes("404")) {
        currentProfileIndex++;
        currentRetryCount = 0;

        if (currentSafetyTimeout) {
            clearTimeout(currentSafetyTimeout);
            currentSafetyTimeout = null;
        }
        waitingForProfileResult = false;
        cleanupPageLoadListeners();

        chrome.runtime.sendMessage({
            action: "scrapingProgress",
            currentIndex: currentProfileIndex,
            total: totalProfiles,
            currentUrl: url,
            profile: null,
            recordsSinceLastPush: scrapingResults.length - lastPushIndex,
            validRecordsCount: scrapingResults.length,
            profileStatus: 'skipped_404'
        }).catch(() => { });

        continueToNextProfile();
        return;
    }

    if (currentRetryCount < maxRetries) {
        currentRetryCount++;
        console.log(`Retrying (${currentRetryCount}/${maxRetries})`);
        cleanupPageLoadListeners();
        setTimeout(() => attemptProfileScraping(), 2000);
        return;
    }

    console.error("Max retries exceeded");

    if (currentSafetyTimeout) {
        clearTimeout(currentSafetyTimeout);
        currentSafetyTimeout = null;
    }
    waitingForProfileResult = false;

    const errorProfile = {
        "Name": `ERROR: ${errorReason}`,
        "Designation": "",
        "Current Position": "",
        "Location": "",
        "City": "",
        "State": "",
        "Country": "",
        "Followers": "",
        "Connections": "",
        "Experience": "",
        "Education": "",
        "Skills": "",
        "Interests": "",
        "About": "",
        "Profile Url": url
    };

    currentRetryCount = 0;
    cleanupPageLoadListeners();
    handleProfileResult(errorProfile, url);
}

function handleNavigationError() {
    console.error("Navigation failed");
    if (!isPaused) {
        handlePageLoadError("Navigation failed");
    }
}

function cleanupPageLoadListeners() {
    if (currentTabListener) {
        chrome.tabs.onUpdated.removeListener(currentTabListener);
        currentTabListener = null;
    }

    if (pageLoadTimeout) {
        clearTimeout(pageLoadTimeout);
        pageLoadTimeout = null;
    }

    if (pageReadinessTimeout) {
        clearTimeout(pageReadinessTimeout);
        pageReadinessTimeout = null;
    }
}

async function handleProfileResult(profile, url) {
    if (isPaused) {
        return;
    }

    if (currentSafetyTimeout) {
        clearTimeout(currentSafetyTimeout);
        currentSafetyTimeout = null;
    }
    waitingForProfileResult = false;

    if (!url) {
        url = getCurrentProfileUrl() || "Unknown URL";
    }

    const is404 = profile.Name && profile.Name.includes('404');
    const hasValidData = profile.Name &&
        profile.Name.trim() &&
        !profile.Name.startsWith('ERROR:') &&
        profile.Name !== 'Unknown' &&
        profile.Name.length > 1 &&
        !is404;

    if (is404 || isLinkedIn404Page(url)) {
        currentProfileIndex++;
        currentRetryCount = 0;

        chrome.runtime.sendMessage({
            action: "scrapingProgress",
            currentIndex: currentProfileIndex,
            total: totalProfiles,
            currentUrl: url,
            profile: null,
            recordsSinceLastPush: scrapingResults.length - lastPushIndex,
            validRecordsCount: scrapingResults.length,
            profileStatus: 'skipped_404'
        }).catch(() => { });

        continueToNextProfile();
        return;
    }

    if (hasValidData) {
        scrapingResults.push(profile);
        recordsScrapedSinceLastAutoPause++;
        console.log(`✅ Added profile to results. Total: ${scrapingResults.length}, URL: ${profile["Profile Url"]}`);

        await persistScrapedResults();
        await persistState();
    } else {
        console.warn(`⚠️ Profile has no valid data, not adding to results. Name: ${profile.Name}`);
    }

    const recordsSinceLastPush = scrapingResults.length - lastPushIndex;

    if (autoPauseEnabled && hasValidData &&
        recordsScrapedSinceLastAutoPause >= autoPauseInterval &&
        !isInAutoPause) {
        console.log(`Auto-pause after ${recordsScrapedSinceLastAutoPause} records`);
        recordsScrapedSinceLastAutoPause = 0;
        currentRetryCount = 0;
        triggerAutoPause();
        return;
    }

    currentProfileIndex++;
    currentRetryCount = 0;

    if (hasValidData) {
        dailyScrapeCount++;
        const today = new Date().toDateString();
        await chrome.storage.local.set({
            dailyScrapeCount: dailyScrapeCount,
            lastScrapeDate: today
        });

        chrome.runtime.sendMessage({
            action: "dailyScrapeCountUpdated",
            count: dailyScrapeCount
        }).catch(() => { });

        if (dailyScrapeCount >= maxScrapePerDay) {
            console.log(`Daily limit reached: ${maxScrapePerDay}`);
            chrome.runtime.sendMessage({
                action: "dailyLimitReached",
                count: dailyScrapeCount,
                maxLimit: maxScrapePerDay
            }).catch(() => { });

            finalizeScraping();
            return;
        }
    }

    if (hasValidData && recordsSinceLastPush >= autoPushInterval) {
        chrome.runtime.sendMessage({
            action: "autoPushStarted",
            currentIndex: currentProfileIndex,
            total: totalProfiles,
            recordCount: scrapingResults.length
        }).catch(() => { });

        try {
            await pushDataToSheets();
            lastPushIndex = scrapingResults.length;
            await clearPersistedResults();

            chrome.runtime.sendMessage({
                action: "autoPushCompleted",
                currentIndex: currentProfileIndex,
                total: totalProfiles,
                recordCount: scrapingResults.length
            }).catch(() => { });
        } catch (error) {
            console.error("Auto-push failed:", error);
            chrome.runtime.sendMessage({
                action: "autoPushError",
                error: error.message,
                currentIndex: currentProfileIndex,
                total: totalProfiles
            }).catch(() => { });
        }

        continueToNextProfile();
    } else {
        chrome.runtime.sendMessage({
            action: "scrapingProgress",
            currentIndex: currentProfileIndex,
            total: totalProfiles,
            currentUrl: url,
            profile: hasValidData ? profile : null,
            recordsSinceLastPush: scrapingResults.length - lastPushIndex,
            validRecordsCount: scrapingResults.length,
            profileStatus: hasValidData ? 'success' : 'failed'
        }).catch(() => { });

        continueToNextProfile();
    }
}

function continueToNextProfile() {
    if (currentProfileIndex < totalProfiles && isScrapingActive && !isPaused) {
        const delay = Math.random() * 1000 + 1500;
        setTimeout(scrapeNextProfile, delay);
    } else {
        finalizeScraping();
    }
}

async function triggerAutoPause() {
    if (isInAutoPause) return;

    console.log(`Auto-pause at profile ${currentProfileIndex + 1}/${totalProfiles}`);

    isInAutoPause = true;
    isScrapingActive = false;
    scrapingState = "auto-paused";

    const currentRestTime = autoPauseRestTime;

    try {
        const stateToStore = {
            isInAutoPause: true,
            pauseStartTime: Date.now(),
            restTime: currentRestTime,
            currentIndex: currentProfileIndex,
            totalProfiles: totalProfiles,
            recordsScrapedSinceLastAutoPause: recordsScrapedSinceLastAutoPause,
            profileUrls: profileUrls,
            activeTabId: activeTabId,
            lastPushIndex: lastPushIndex,
            autoPushInterval: autoPushInterval
        };

        await chrome.storage.local.set({ autoPauseState: stateToStore });
        console.log("Auto-pause state stored");
    } catch (error) {
        console.error("Failed to store auto-pause state:", error);
    }

    autoPauseInterval = getRandomInterval(5, 10);
    autoPauseRestTime = getRandomRestTime(5, 10);

    chrome.runtime.sendMessage({
        action: "autoPauseStarted",
        currentIndex: currentProfileIndex + 1,
        total: totalProfiles,
        restTime: currentRestTime,
        recordsProcessed: recordsScrapedSinceLastAutoPause
    }).catch(() => { });

    autoPauseTimeout = setTimeout(() => {
        resumeFromAutoPause();
    }, currentRestTime);
}

async function resumeFromAutoPause() {
    if (!isInAutoPause) {
        return;
    }

    try {
        console.log(`Resuming from auto-pause at profile ${currentProfileIndex + 1}/${totalProfiles}`);

        if (autoPauseTimeout) {
            clearTimeout(autoPauseTimeout);
            autoPauseTimeout = null;
        }

        if (!profileUrls || profileUrls.length === 0) {
            console.error("No profile URLs to resume");
            finalizeScraping();
            return;
        }

        currentProfileIndex++;

        if (currentProfileIndex >= totalProfiles) {
            await chrome.storage.local.remove(['autoPauseState']);
            finalizeScraping();
            return;
        }

        let tabIsValid = false;
        if (activeTabId) {
            try {
                const tab = await chrome.tabs.get(activeTabId);
                if (tab && tab.url && tab.url.includes('linkedin.com')) {
                    tabIsValid = true;
                }
            } catch (error) {
                console.error("Tab no longer exists:", error);
                activeTabId = null;
            }
        }

        if (!tabIsValid) {
            console.error("No valid tab for resume");
            await chrome.storage.local.remove(['autoPauseState']);
            finalizeScraping();
            return;
        }

        const recordsSinceLastPush = scrapingResults.length - lastPushIndex;

        if (recordsSinceLastPush >= autoPushInterval) {
            isInAutoPause = false;
            isScrapingActive = false;
            scrapingState = "auto-paused";

            await chrome.storage.local.remove(['autoPauseState']);

            chrome.runtime.sendMessage({
                action: "autoPushStarted",
                currentIndex: currentProfileIndex,
                total: totalProfiles,
                recordCount: recordsSinceLastPush,
                isResumeAutoPush: true
            }).catch(() => { });

            try {
                await pushDataToSheets();
                lastPushIndex = scrapingResults.length;
                await clearPersistedResults();
                chrome.runtime.sendMessage({
                    action: "autoPushCompleted",
                    currentIndex: currentProfileIndex,
                    total: totalProfiles,
                    recordCount: scrapingResults.length,
                    isResumeAutoPush: true
                }).catch(() => { });

                isScrapingActive = true;
                scrapingState = "scraping";

                chrome.runtime.sendMessage({
                    action: "autoPauseEnded",
                    currentIndex: currentProfileIndex,
                    total: totalProfiles,
                    recordsSinceLastPush: 0,
                    naturalResume: true
                }).catch(() => { });

                await persistState();
                setTimeout(() => scrapeNextProfile(), 2000);

            } catch (error) {
                console.error("Resume auto-push failed:", error);

                chrome.runtime.sendMessage({
                    action: "autoPushError",
                    error: error.message,
                    currentIndex: currentProfileIndex,
                    total: totalProfiles,
                    isResumeAutoPush: true
                }).catch(() => { });

                isScrapingActive = true;
                scrapingState = "scraping";

                chrome.runtime.sendMessage({
                    action: "autoPauseEnded",
                    currentIndex: currentProfileIndex,
                    total: totalProfiles,
                    recordsSinceLastPush: recordsSinceLastPush,
                    naturalResume: true
                }).catch(() => { });

                await persistState();
                setTimeout(() => scrapeNextProfile(), 2000);
            }
        } else {
            isInAutoPause = false;
            isScrapingActive = true;
            scrapingState = "scraping";

            await chrome.storage.local.remove(['autoPauseState']);

            chrome.runtime.sendMessage({
                action: "autoPauseEnded",
                currentIndex: currentProfileIndex,
                total: totalProfiles,
                recordsSinceLastPush: recordsSinceLastPush,
                naturalResume: true
            }).catch(() => { });

            await persistState();
            setTimeout(() => scrapeNextProfile(), 2000);
        }

    } catch (error) {
        console.error("Error in resumeFromAutoPause:", error);

        isInAutoPause = false;
        if (autoPauseTimeout) {
            clearTimeout(autoPauseTimeout);
            autoPauseTimeout = null;
        }
        await chrome.storage.local.remove(['autoPauseState']);

        if (currentProfileIndex < totalProfiles && profileUrls && profileUrls.length > 0) {
            currentProfileIndex++;
            isScrapingActive = true;
            scrapingState = "scraping";
            setTimeout(() => scrapeNextProfile(), 3000);
        } else {
            finalizeScraping();
        }
    }
}

async function finalizeScraping() {
    isScrapingActive = false;
    isPaused = false;
    scrapingState = "completed";

    cleanupAllOperations();
    stopKeepAlive();
    const remainingRecords = scrapingResults.length - lastPushIndex;

    if (remainingRecords > 0) {
        chrome.runtime.sendMessage({
            action: "autoPushStarted",
            currentIndex: currentProfileIndex,
            total: totalProfiles,
            recordCount: remainingRecords,
            isFinalPush: true
        }).catch(() => { });

        try {
            await pushDataToSheets();
            lastPushIndex = scrapingResults.length;
            await clearPersistedResults();

            chrome.runtime.sendMessage({
                action: "autoPushCompleted",
                currentIndex: currentProfileIndex,
                total: totalProfiles,
                recordCount: scrapingResults.length,
                isFinalPush: true
            }).catch(() => { });

        } catch (error) {
            console.error("Final auto-push failed:", error);
            chrome.runtime.sendMessage({
                action: "autoPushError",
                error: error.message,
                isFinalPush: true,
                currentIndex: currentProfileIndex,
                total: totalProfiles
            }).catch(() => { });
        }
    }

    chrome.runtime.sendMessage({
        action: "scrapingCompleted",
        total: scrapingResults.length,
        results: scrapingResults
    }).catch(() => { });

    await persistState();
}

function normalizeUrl(url) {
    if (!url) return "";

    let normalized = url.toString().trim()
        .replace(/\/$/, "")
        .toLowerCase();

    normalized = normalized.replace(/^https?:\/\//, "");

    if (!normalized.includes('www.')) {
        normalized = normalized.replace('linkedin.com', 'www.linkedin.com');
    }

    return normalized;
}

async function pushDataToSheets() {
    if (scrapingResults.length === 0) {
        throw new Error("No scraped data to push");
    }

    console.log(`Pushing ${scrapingResults.length} results to sheets`);

    try {
        const token = await getAccessToken();
        if (!token) {
            throw new Error("Failed to get access token");
        }

        const { sheetId, gid } = await new Promise(resolve =>
            chrome.storage.local.get(["sheetId", "gid"], resolve)
        );

        if (!sheetId || !gid) {
            throw new Error("Missing sheet ID or GID");
        }

        const metadataResponse = await fetch(
            `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}?fields=sheets.properties`,
            {
                method: "GET",
                headers: {
                    Authorization: `Bearer ${token}`,
                    "Content-Type": "application/json"
                }
            }
        );

        if (!metadataResponse.ok) {
            throw new Error(`Failed to get spreadsheet metadata: ${metadataResponse.status}`);
        }

        const metadata = await metadataResponse.json();
        const targetSheet = metadata.sheets.find(
            sheet => sheet.properties.sheetId.toString() === gid.toString()
        );

        if (!targetSheet) {
            throw new Error(`Sheet with GID ${gid} not found`);
        }

        const workingSheetName = targetSheet.properties.title;
        console.log(`Working with sheet: ${workingSheetName}`);

        const sheetRange = `'${workingSheetName}'`;
        const sheetResponse = await fetch(
            `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}/values/${encodeURIComponent(sheetRange)}?majorDimension=ROWS`,
            {
                method: "GET",
                headers: {
                    Authorization: `Bearer ${token}`,
                    "Content-Type": "application/json"
                }
            }
        );

        if (!sheetResponse.ok) {
            throw new Error(`Failed to fetch sheet data: ${sheetResponse.status}`);
        }

        const sheetData = await sheetResponse.json();
        const rows = sheetData.values || [];

        if (rows.length === 0) {
            throw new Error("No data found in sheet");
        }

        let headerRow = rows[0];

        const requiredColumns = [
            "Person - Designation",
            "Person - Current Position",
            "Person - Location",
            "Person - City",
            "Person - State",
            "Person - Country",
            "Person - Followers",
            "Person - Connections",
            "Person - Experience",
            "Person - Education",
            "Person - Skills",
            "Person - Interests",
            "Person - About"
        ];

        const missingColumns = requiredColumns.filter(col => !headerRow.includes(col));

        if (missingColumns.length > 0) {
            console.log(`Adding ${missingColumns.length} missing columns`);
            headerRow = [...headerRow, ...missingColumns];

            const headerRange = `'${workingSheetName}'!A1:${columnToLetter(headerRow.length)}1`;
            await updateSheet(sheetId, headerRange, [headerRow]);
            await new Promise(resolve => setTimeout(resolve, 1000));
        }

        const urlIndex = headerRow.indexOf("Person - LinkedIn");
        if (urlIndex === -1) {
            throw new Error("'Person - LinkedIn' column not found");
        }

        console.log(`📍 LinkedIn URL column index: ${urlIndex}`);
        console.log(`📊 Sheet has ${rows.length - 1} data rows (excluding header)`);
        console.log(`📊 Scraped results: ${scrapingResults.length} profiles`);

        const fieldMapping = {
            "Designation": "Person - Designation",
            "Current Position": "Person - Current Position",
            "Location": "Person - Location",
            "City": "Person - City",
            "State": "Person - State",
            "Country": "Person - Country",
            "Followers": "Person - Followers",
            "Connections": "Person - Connections",
            "Experience": "Person - Experience",
            "Education": "Person - Education",
            "Skills": "Person - Skills",
            "Interests": "Person - Interests",
            "About": "Person - About"
        };

        let updatedCount = 0;
        let skippedCount = 0;
        let noMatchCount = 0;

        for (const profile of scrapingResults) {
            if (!profile["Profile Url"]) {
                console.warn(`⚠️ Profile missing URL, skipping`);
                skippedCount++;
                continue;
            }

            const profileUrl = normalizeUrl(profile["Profile Url"]);
            console.log(`🔍 Looking for match: ${profileUrl.substring(0, 50)}...`);

            const matchIndex = rows.findIndex((r, i) => {
                if (i === 0) return false;
                if (!r[urlIndex]) return false;

                const rowUrl = normalizeUrl(r[urlIndex]);
                const matches = rowUrl === profileUrl;

                if (matches) {
                    console.log(`  ✅ Found match at row ${i}`);
                }

                return matches;
            });

            if (matchIndex === -1) {
                console.warn(`❌ No matching row for: ${profile["Profile Url"]}`);
                noMatchCount++;
                continue;
            }

            let currentRow = [...rows[matchIndex]];

            while (currentRow.length < headerRow.length) {
                currentRow.push("");
            }

            let updatesCount = 0;

            headerRow.forEach((header, colIndex) => {
                if (requiredColumns.includes(header)) {
                    const scrapedDataKey = Object.keys(fieldMapping).find(key =>
                        fieldMapping[key] === header
                    );

                    if (scrapedDataKey && profile[scrapedDataKey]) {
                        const newValue = profile[scrapedDataKey];
                        const currentValue = currentRow[colIndex] || "";

                        if (currentValue !== newValue &&
                            newValue.trim() &&
                            !newValue.startsWith("ERROR:") &&
                            newValue !== "Unknown") {
                            currentRow[colIndex] = newValue;
                            updatesCount++;
                        }
                    }
                }
            });

            if (updatesCount > 0) {
                console.log(`  📝 Updating row ${matchIndex + 1} with ${updatesCount} field changes`);

                try {
                    const lastCol = columnToLetter(currentRow.length);
                    const updateRange = `'${workingSheetName}'!A${matchIndex + 1}:${lastCol}${matchIndex + 1}`;

                    await updateSheet(sheetId, updateRange, [currentRow]);
                    updatedCount++;

                    await new Promise(resolve => setTimeout(resolve, 500));
                } catch (error) {
                    console.error(`Failed to update row ${matchIndex + 1}:`, error);
                    throw error;
                }
            } else {
                console.log(`  ⏭️ Skipping row ${matchIndex + 1} - no new data to add`);
            }
        }

        console.log(`Push completed. Updated ${updatedCount} rows`);
        console.log(`📊 Push summary: ${updatedCount} updated, ${skippedCount} skipped (no URL), ${noMatchCount} no match found`);

        if (noMatchCount > 0) {
            console.warn(`⚠️ WARNING: ${noMatchCount} profiles could not be matched to sheet rows!`);
        }

        await persistState();

    } catch (error) {
        console.error("Error in pushDataToSheets:", error);
        throw error;
    }
}

async function updateSheet(spreadsheetId, range, values) {
    const token = await getAccessToken();

    const response = await fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(range)}?valueInputOption=RAW`,
        {
            method: "PUT",
            headers: {
                Authorization: `Bearer ${token}`,
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ values })
        }
    );

    if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Google Sheets API error: ${response.status} - ${errText}`);
    }

    return await response.json();
}

function columnToLetter(column) {
    let temp, letter = '';
    while (column > 0) {
        temp = (column - 1) % 26;
        letter = String.fromCharCode(temp + 65) + letter;
        column = (column - temp - 1) / 26;
    }
    return letter;
}

async function recoverAutoPauseState() {
    try {
        const stored = await chrome.storage.local.get(['autoPauseState']);

        if (stored.autoPauseState && stored.autoPauseState.isInAutoPause) {
            console.log("Recovering auto-pause state");

            const pauseState = stored.autoPauseState;
            const elapsed = Date.now() - pauseState.pauseStartTime;
            const remaining = pauseState.restTime - elapsed;

            isInAutoPause = true;
            currentProfileIndex = pauseState.currentIndex || 0;
            totalProfiles = pauseState.totalProfiles || 0;
            recordsScrapedSinceLastAutoPause = pauseState.recordsScrapedSinceLastAutoPause || 0;
            scrapingState = "auto-paused";
            isScrapingActive = false;

            if (pauseState.profileUrls) profileUrls = pauseState.profileUrls;
            if (pauseState.activeTabId) {
                try {
                    const tab = await chrome.tabs.get(pauseState.activeTabId);
                    if (tab && tab.url && tab.url.includes('linkedin.com')) {
                        activeTabId = pauseState.activeTabId;
                    } else {
                        activeTabId = null;
                    }
                } catch (e) {
                    activeTabId = null;
                }
            }
            if (pauseState.lastPushIndex !== undefined) lastPushIndex = pauseState.lastPushIndex;
            if (pauseState.autoPushInterval) autoPushInterval = pauseState.autoPushInterval;

            if (currentProfileIndex >= totalProfiles) {
                await chrome.storage.local.remove(['autoPauseState']);
                finalizeScraping();
                return;
            }

            if (remaining > 1000) {
                console.log(`Resuming auto-pause timer with ${Math.floor(remaining / 1000)}s remaining`);
                autoPauseTimeout = setTimeout(() => resumeFromAutoPause(), remaining);
            } else {
                console.log("Auto-pause should have ended, resuming immediately");
                resumeFromAutoPause();
            }
        }
    } catch (error) {
        console.error("Error recovering auto-pause state:", error);
        await chrome.storage.local.remove(['autoPauseState']);
    }
}

setInterval(async () => {
    try {
        if (isInAutoPause && !autoPauseTimeout) {
            console.error("Auto-pause timeout missing, recovering");

            const stored = await chrome.storage.local.get(['autoPauseState']);
            if (stored.autoPauseState) {
                const elapsed = Date.now() - stored.autoPauseState.pauseStartTime;
                const remaining = stored.autoPauseState.restTime - elapsed;

                if (remaining > 1000) {
                    autoPauseTimeout = setTimeout(() => resumeFromAutoPause(), remaining);
                } else {
                    resumeFromAutoPause();
                }
            } else {
                isInAutoPause = false;
                if (currentProfileIndex < totalProfiles && profileUrls.length > 0) {
                    isScrapingActive = true;
                    scrapingState = "scraping";
                    scrapeNextProfile();
                }
            }
        }
    } catch (error) {
        console.error("Error in heartbeat:", error);
    }
}, 10000);

chrome.tabs.onRemoved.addListener((tabId) => {
    if (tabId === activeTabId) {
        console.log(`Active scraping tab ${tabId} was closed`);

        if (!isInAutoPause && isScrapingActive) {
            console.log("Stopping scraping due to tab closure");
            isScrapingActive = false;
            isPaused = true;
            scrapingState = "paused";
            cleanupAllOperations();

            chrome.runtime.sendMessage({
                action: "scrapingStopped",
                completed: currentProfileIndex,
                total: totalProfiles,
                recordsSinceLastPush: scrapingResults.length - lastPushIndex,
                reason: "tab_closed"
            }).catch(() => { });

            persistState();
        }

        activeTabId = null;
    }

    injectedTabs.delete(tabId);
    lastInjectionTime.delete(tabId);
});

chrome.runtime.onSuspend.addListener(() => {
    console.log("Extension suspending, persisting state...");
    cleanupAllOperations();
    persistState();
});

chrome.runtime.onStartup.addListener(async () => {
    console.log("Extension starting up...");
    await restoreState();
    await initializeDailyLimit();
    await recoverAutoPauseState();
});

chrome.runtime.onInstalled.addListener(async () => {
    console.log("Extension installed/updated...");
    await restoreState();
    await initializeDailyLimit();
    await recoverAutoPauseState();
});

(async () => {
    console.log("Background script initializing...");
    await restoreState();
    await initializeDailyLimit();
    await recoverAutoPauseState();
    console.log("Background script ready");
})();